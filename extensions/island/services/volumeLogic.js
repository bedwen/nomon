/**
 * services/volumeLogic.js
 *
 * Pure coordination logic for safely attaching to GNOME Shell's singleton
 * Volume.getMixerControl() without racing QuickSettings._setupIndicators().
 *
 * During GNOME Shell startup, QuickSettings._setupIndicators() is async and
 * awaits dynamic imports (network.js / bluetooth.js) before constructing
 * OutputIndicator / OutputStreamSlider. If an extension calls
 * Volume.getMixerControl() synchronously in enable(), Gvc.MixerControl opens
 * and emits 'output-added' before OutputStreamSlider connects to it, leaving
 * OutputStreamSlider._deviceItems empty and hiding the audio output device
 * switcher arrow button next to the Quick Settings volume slider.
 *
 * Kept free of GNOME Shell and Clutter imports so it is directly unit-testable
 * in standalone GJS.
 */

import {
    DEFAULT_INPUT_ICON,
    buildInputDeviceList,
    resolveActiveInputSummary,
} from '../logic/audioInputLogic.js';
import {
    DEFAULT_OUTPUT_ICON,
    buildOutputDeviceList,
    resolveActiveOutputSummary,
} from '../logic/audioOutputLogic.js';

const QUICK_SETTINGS_POLL_INTERVAL_MS = 50;
const QUICK_SETTINGS_MAX_WAIT_ATTEMPTS = 60;

/**
 * Traverses a public Clutter actor subtree (e.g., QuickSettingsMenu.box) to
 * detect whether GNOME Shell has mounted at least one QuickSlider widget.
 * Uses only public Clutter.Actor.get_children() and St.Widget.has_style_class_name().
 */
export function hasQuickSettingsSlider(rootActor, {isDisposed = () => false} = {}) {
    if (!rootActor || isDisposed(rootActor))
        return false;

    const stack = [rootActor];
    const visited = new Set();

    while (stack.length > 0) {
        const actor = stack.pop();
        if (!actor || visited.has(actor) || isDisposed(actor))
            continue;
        visited.add(actor);

        try {
            if (actor.has_style_class_name?.('quick-slider'))
                return true;

            const children = actor.get_children?.();
            if (Array.isArray(children)) {
                for (const child of children)
                    stack.push(child);
            }
        } catch {
            // Skip actors disposed mid-traversal
        }
    }

    return false;
}

/**
 * Coordinates calling onReady() once Quick Settings has mounted its volume
 * slider (or immediately if already mounted), with a bounded fallback if
 * Quick Settings is absent in a custom session mode.
 */
export class VolumeMixerCoordinator {
    constructor(tracker, {
        isQuickSettingsReady,
        onReady,
        layoutManager = null,
        pollIntervalMs = QUICK_SETTINGS_POLL_INTERVAL_MS,
        maxWaitAttempts = QUICK_SETTINGS_MAX_WAIT_ATTEMPTS,
    }) {
        this._tracker = tracker;
        this._isQuickSettingsReady = isQuickSettingsReady;
        this._onReady = onReady;
        this._layoutManager = layoutManager;
        this._pollIntervalMs = Math.max(1, Math.trunc(pollIntervalMs));
        this._maxWaitAttempts = Math.max(1, Math.trunc(maxWaitAttempts));

        this._waitScope = null;
        this._attempts = 0;
        this._attached = false;
        this._disposed = false;

        this._tracker.addCleanup(() => this.dispose());
    }

    get attached() {
        return this._attached;
    }

    start() {
        if (this._disposed || this._attached)
            return;

        if (this._safeIsReady()) {
            this._completeAttachment();
            return;
        }

        this._waitScope = this._tracker.createScope();

        if (this._layoutManager && typeof this._layoutManager.connect === 'function') {
            this._waitScope.connect(this._layoutManager, 'startup-complete', () => {
                if (this._disposed || this._attached)
                    return;
                if (this._safeIsReady())
                    this._completeAttachment();
            });
        }

        this._waitScope.timeout(this._pollIntervalMs, () => {
            if (this._disposed || this._attached)
                return false;

            this._attempts += 1;
            if (this._safeIsReady() || this._attempts >= this._maxWaitAttempts) {
                this._completeAttachment();
                return false;
            }
            return true;
        });
    }

    _safeIsReady() {
        try {
            return Boolean(this._isQuickSettingsReady?.());
        } catch {
            return false;
        }
    }

    _completeAttachment() {
        if (this._disposed || this._attached)
            return;

        this._attached = true;
        this._disposeWaitScope();
        this._onReady?.();
    }

    _disposeWaitScope() {
        if (this._waitScope) {
            this._waitScope.dispose();
            this._waitScope = null;
        }
    }

    dispose() {
        if (this._disposed)
            return;

        this._disposed = true;
        this._disposeWaitScope();
        this._isQuickSettingsReady = null;
        this._onReady = null;
        this._layoutManager = null;
        this._tracker = null;
    }
}

function readDeviceDescriptor(device, fallbackId = null) {
    if (!device)
        return null;

    const rawId = typeof device.get_id === 'function' ? device.get_id() : device.id;
    const id = typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : fallbackId;
    if (typeof id !== 'number' || !Number.isFinite(id))
        return null;

    const description = typeof device.get_description === 'function'
        ? device.get_description()
        : (device.description ?? '');
    const origin = typeof device.get_origin === 'function'
        ? device.get_origin()
        : (device.origin ?? '');
    const iconName = typeof device.get_icon_name === 'function'
        ? device.get_icon_name()
        : (device.icon_name ?? device.iconName ?? '');

    return {id, description, origin, iconName};
}

function descriptorsEqual(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    return a.id === b.id &&
        a.description === b.description &&
        a.origin === b.origin &&
        a.iconName === b.iconName;
}

/**
 * Tracks Gvc.MixerControl audio output devices and active output selection
 * via a scoped ResourceTracker (zero polling, directly unit-testable in GJS).
 */
export class VolumeOutputTracker {
    constructor(control, controlScope, onChange, {isDisposed = () => false} = {}) {
        this._control = control;
        this._scope = controlScope;
        this._onChange = onChange;
        this._isDisposed = isDisposed;
        this._devices = new Map();
        this._activeOutputId = null;
        this._cachedSnapshot = null;

        if (!this._control || this._isDisposed(this._control) || !this._scope)
            return;

        this._scope.connect(this._control, 'output-added', (_ctrl, id) => {
            this._handleOutputAdded(id);
        });
        this._scope.connect(this._control, 'output-removed', (_ctrl, id) => {
            this._handleOutputRemoved(id);
        });
        this._scope.connect(this._control, 'active-output-update', (_ctrl, id) => {
            this._handleActiveOutputUpdate(id);
        });

        this._seedExistingOutputs();
    }

    _isControlAlive() {
        return Boolean(this._control) && !this._isDisposed(this._control) && !this._scope?.disposed;
    }

    _invalidateSnapshot() {
        this._cachedSnapshot = null;
    }

    _seedExistingOutputs() {
        if (!this._isControlAlive())
            return;

        this._invalidateSnapshot();

        try {
            const sinks = typeof this._control.get_sinks === 'function'
                ? this._control.get_sinks()
                : [];
            if (Array.isArray(sinks)) {
                for (const sink of sinks) {
                    if (!sink || this._isDisposed(sink))
                        continue;
                    const device = typeof this._control.lookup_device_from_stream === 'function'
                        ? this._control.lookup_device_from_stream(sink)
                        : null;
                    const descriptor = readDeviceDescriptor(device);
                    if (descriptor)
                        this._devices.set(descriptor.id, descriptor);
                }
            }

            const defaultSink = typeof this._control.get_default_sink === 'function'
                ? this._control.get_default_sink()
                : null;
            if (defaultSink && !this._isDisposed(defaultSink)) {
                const activeDevice = typeof this._control.lookup_device_from_stream === 'function'
                    ? this._control.lookup_device_from_stream(defaultSink)
                    : null;
                const descriptor = readDeviceDescriptor(activeDevice);
                if (descriptor) {
                    this._devices.set(descriptor.id, descriptor);
                    this._activeOutputId = descriptor.id;
                }
            }
        } catch {
            // Ignore transient mixer errors during startup
        }
    }

    _handleOutputAdded(id) {
        if (!this._isControlAlive())
            return;

        let device = null;
        try {
            device = typeof this._control.lookup_output_id === 'function'
                ? this._control.lookup_output_id(id)
                : null;
        } catch {
            return;
        }

        const descriptor = readDeviceDescriptor(device, id);
        if (!descriptor)
            return;

        this._devices.set(descriptor.id, descriptor);
        this._invalidateSnapshot();
        this._onChange?.();
    }

    _handleOutputRemoved(id) {
        if (!this._isControlAlive())
            return;

        if (!this._devices.delete(id))
            return;

        if (this._activeOutputId === id)
            this._activeOutputId = null;

        this._invalidateSnapshot();
        this._onChange?.();
    }

    _handleActiveOutputUpdate(id) {
        if (!this._isControlAlive())
            return;

        const nextId = typeof id === 'number' && Number.isFinite(id) ? id : null;
        if (nextId !== null && !this._devices.has(nextId)) {
            try {
                const device = typeof this._control.lookup_output_id === 'function'
                    ? this._control.lookup_output_id(nextId)
                    : null;
                const descriptor = readDeviceDescriptor(device, nextId);
                if (descriptor)
                    this._devices.set(descriptor.id, descriptor);
            } catch {
                // Device unavailable
            }
        }

        this._activeOutputId = nextId;
        this._invalidateSnapshot();
        this._onChange?.();
    }

    syncFromDefaultSink() {
        if (!this._isControlAlive())
            return;

        try {
            const defaultSink = typeof this._control.get_default_sink === 'function'
                ? this._control.get_default_sink()
                : null;
            if (!defaultSink || this._isDisposed(defaultSink))
                return;

            const activeDevice = typeof this._control.lookup_device_from_stream === 'function'
                ? this._control.lookup_device_from_stream(defaultSink)
                : null;
            const descriptor = readDeviceDescriptor(activeDevice);
            if (descriptor) {
                const existing = this._devices.get(descriptor.id);
                const descriptorChanged = !descriptorsEqual(existing, descriptor);
                const activeChanged = this._activeOutputId !== descriptor.id;
                if (descriptorChanged)
                    this._devices.set(descriptor.id, descriptor);
                if (activeChanged)
                    this._activeOutputId = descriptor.id;
                if (descriptorChanged || activeChanged)
                    this._invalidateSnapshot();
            }
        } catch {
            // Ignore transient lookup errors
        }
    }

    getSnapshot() {
        if (this._cachedSnapshot)
            return this._cachedSnapshot;

        const outputs = buildOutputDeviceList(this._devices.values(), this._activeOutputId);
        for (const item of outputs)
            Object.freeze(item);
        Object.freeze(outputs);

        const summary = resolveActiveOutputSummary(outputs, this._activeOutputId);
        this._cachedSnapshot = Object.freeze({
            activeOutputId: summary.activeOutputId,
            activeOutputName: summary.activeOutputName,
            activeOutputIcon: summary.activeOutputIcon || DEFAULT_OUTPUT_ICON,
            outputs,
        });
        return this._cachedSnapshot;
    }

    setOutputDevice(deviceId) {
        if (!this._isControlAlive())
            return false;
        if (typeof deviceId !== 'number' || !Number.isFinite(deviceId))
            return false;

        try {
            const device = typeof this._control.lookup_output_id === 'function'
                ? this._control.lookup_output_id(deviceId)
                : null;
            if (!device || this._isDisposed(device))
                return false;

            if (typeof this._control.change_output !== 'function')
                return false;

            this._control.change_output(device);
            return true;
        } catch {
            return false;
        }
    }
}

/**
 * Tracks Gvc.MixerControl audio input devices and active input selection
 * via a scoped ResourceTracker (zero polling, directly unit-testable in GJS).
 */
export class VolumeInputTracker {
    constructor(control, controlScope, onChange, {isDisposed = () => false} = {}) {
        this._control = control;
        this._scope = controlScope;
        this._onChange = onChange;
        this._isDisposed = isDisposed;
        this._devices = new Map();
        this._activeInputId = null;
        this._cachedSnapshot = null;

        if (!this._control || this._isDisposed(this._control) || !this._scope)
            return;

        this._scope.connect(this._control, 'input-added', (_ctrl, id) => {
            this._handleInputAdded(id);
        });
        this._scope.connect(this._control, 'input-removed', (_ctrl, id) => {
            this._handleInputRemoved(id);
        });
        this._scope.connect(this._control, 'active-input-update', (_ctrl, id) => {
            this._handleActiveInputUpdate(id);
        });

        this._seedExistingInputs();
    }

    _isControlAlive() {
        return Boolean(this._control) && !this._isDisposed(this._control) && !this._scope?.disposed;
    }

    _invalidateSnapshot() {
        this._cachedSnapshot = null;
    }

    _seedExistingInputs() {
        if (!this._isControlAlive())
            return;

        this._invalidateSnapshot();

        try {
            const sources = typeof this._control.get_sources === 'function'
                ? this._control.get_sources()
                : [];
            if (Array.isArray(sources)) {
                for (const source of sources) {
                    if (!source || this._isDisposed(source))
                        continue;
                    const device = typeof this._control.lookup_device_from_stream === 'function'
                        ? this._control.lookup_device_from_stream(source)
                        : null;
                    const descriptor = readDeviceDescriptor(device);
                    if (descriptor)
                        this._devices.set(descriptor.id, descriptor);
                }
            }

            const defaultSource = typeof this._control.get_default_source === 'function'
                ? this._control.get_default_source()
                : null;
            if (defaultSource && !this._isDisposed(defaultSource)) {
                const activeDevice = typeof this._control.lookup_device_from_stream === 'function'
                    ? this._control.lookup_device_from_stream(defaultSource)
                    : null;
                const descriptor = readDeviceDescriptor(activeDevice);
                if (descriptor) {
                    this._devices.set(descriptor.id, descriptor);
                    this._activeInputId = descriptor.id;
                }
            }
        } catch {
            // Ignore transient mixer errors during startup
        }
    }

    _handleInputAdded(id) {
        if (!this._isControlAlive())
            return;

        let device = null;
        try {
            device = typeof this._control.lookup_input_id === 'function'
                ? this._control.lookup_input_id(id)
                : null;
        } catch {
            return;
        }

        const descriptor = readDeviceDescriptor(device, id);
        if (!descriptor)
            return;

        this._devices.set(descriptor.id, descriptor);
        this._invalidateSnapshot();
        this._onChange?.();
    }

    _handleInputRemoved(id) {
        if (!this._isControlAlive())
            return;

        if (!this._devices.delete(id))
            return;

        if (this._activeInputId === id)
            this._activeInputId = null;

        this._invalidateSnapshot();
        this._onChange?.();
    }

    _handleActiveInputUpdate(id) {
        if (!this._isControlAlive())
            return;

        const nextId = typeof id === 'number' && Number.isFinite(id) ? id : null;
        if (nextId !== null && !this._devices.has(nextId)) {
            try {
                const device = typeof this._control.lookup_input_id === 'function'
                    ? this._control.lookup_input_id(nextId)
                    : null;
                const descriptor = readDeviceDescriptor(device, nextId);
                if (descriptor)
                    this._devices.set(descriptor.id, descriptor);
            } catch {
                // Device unavailable
            }
        }

        this._activeInputId = nextId;
        this._invalidateSnapshot();
        this._onChange?.();
    }

    syncFromDefaultSource() {
        if (!this._isControlAlive())
            return;

        try {
            const defaultSource = typeof this._control.get_default_source === 'function'
                ? this._control.get_default_source()
                : null;
            if (!defaultSource || this._isDisposed(defaultSource))
                return;

            const activeDevice = typeof this._control.lookup_device_from_stream === 'function'
                ? this._control.lookup_device_from_stream(defaultSource)
                : null;
            const descriptor = readDeviceDescriptor(activeDevice);
            if (descriptor) {
                const existing = this._devices.get(descriptor.id);
                const descriptorChanged = !descriptorsEqual(existing, descriptor);
                const activeChanged = this._activeInputId !== descriptor.id;
                if (descriptorChanged)
                    this._devices.set(descriptor.id, descriptor);
                if (activeChanged)
                    this._activeInputId = descriptor.id;
                if (descriptorChanged || activeChanged)
                    this._invalidateSnapshot();
            }
        } catch {
            // Ignore transient lookup errors
        }
    }

    getSnapshot() {
        if (this._cachedSnapshot)
            return this._cachedSnapshot;

        const inputs = buildInputDeviceList(this._devices.values(), this._activeInputId);
        for (const item of inputs)
            Object.freeze(item);
        Object.freeze(inputs);

        const summary = resolveActiveInputSummary(inputs, this._activeInputId);
        this._cachedSnapshot = Object.freeze({
            activeInputId: summary.activeInputId,
            activeInputName: summary.activeInputName,
            activeInputIcon: summary.activeInputIcon || DEFAULT_INPUT_ICON,
            inputs,
        });
        return this._cachedSnapshot;
    }

    setInputDevice(deviceId) {
        if (!this._isControlAlive())
            return false;
        if (typeof deviceId !== 'number' || !Number.isFinite(deviceId))
            return false;

        try {
            const device = typeof this._control.lookup_input_id === 'function'
                ? this._control.lookup_input_id(deviceId)
                : null;
            if (!device || this._isDisposed(device))
                return false;

            if (typeof this._control.change_input !== 'function')
                return false;

            this._control.change_input(device);
            return true;
        } catch {
            return false;
        }
    }
}
