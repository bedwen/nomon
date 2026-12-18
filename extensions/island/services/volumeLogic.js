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

export const QUICK_SETTINGS_POLL_INTERVAL_MS = 50;
export const QUICK_SETTINGS_MAX_WAIT_ATTEMPTS = 60;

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
