/**
 * extensions/touchpad/services/modalSessionService.js
 *
 * Owns the GNOME Shell modal input grab (Main.pushModal), pointer cursor
 * visibility inhibition, pointer position save/restore, idle auto-exit timer,
 * and Layer 2 fallback pointer/scroll/keyboard event routing for an active
 * Nomon Touchpad HUD session.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    DEFAULT_MOTION_COALESCE_MS,
    MotionCoalescer,
} from '../logic/motionCoalescerLogic.js';

const IDLE_TIMEOUT_KEY = 'idle-timeout-seconds';
const TOUCHPAD_SETTINGS_SCHEMA = 'org.gnome.desktop.peripherals.touchpad';
const POINTER_RECENTER_MARGIN_PX = 48;
const IDLE_DEADLINE_EPSILON_MS = 250;
const MOTION_COALESCE_INTERVAL_MS = DEFAULT_MOTION_COALESCE_MS;

function primaryModifier(mask) {
    if (!mask)
        return 0;

    let primary = 1;
    let remaining = mask >>> 0;
    while (remaining > 1) {
        remaining >>>= 1;
        primary <<= 1;
    }
    return primary;
}

function isModifierKeyvalForMask(keyval, mask) {
    if (!keyval || !mask)
        return false;
    if (mask & (Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK)) {
        if (keyval === Clutter.KEY_Super_L || keyval === Clutter.KEY_Super_R)
            return true;
    }
    if (mask & Clutter.ModifierType.MOD1_MASK) {
        if (keyval === Clutter.KEY_Alt_L || keyval === Clutter.KEY_Alt_R)
            return true;
    }
    if (mask & Clutter.ModifierType.CONTROL_MASK) {
        if (keyval === Clutter.KEY_Control_L || keyval === Clutter.KEY_Control_R)
            return true;
    }
    if (mask & Clutter.ModifierType.SHIFT_MASK) {
        if (keyval === Clutter.KEY_Shift_L || keyval === Clutter.KEY_Shift_R)
            return true;
    }
    return false;
}

/**
 * Map top-row or keypad 1..9 key symbols to 0-based tile indices 0..8.
 * @param {number} keyval
 * @returns {number}
 */
function digitIndexFromKeyval(keyval) {
    if (keyval >= Clutter.KEY_1 && keyval <= Clutter.KEY_9)
        return keyval - Clutter.KEY_1;
    if (keyval >= Clutter.KEY_KP_1 && keyval <= Clutter.KEY_KP_9)
        return keyval - Clutter.KEY_KP_1;
    return -1;
}

/**
 * Resolve the active Clutter seat safely across GNOME Shell 50/51 (where
 * `Clutter.get_default_backend()` was removed) and older shells.
 *
 * @returns {object|null}
 */
function resolveDefaultSeat() {
    try {
        const seat = global.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.()
            ?? global.stage?.context?.get_backend?.()?.get_default_seat?.()
            ?? global.backend?.get_default_seat?.()
            ?? null;
        if (seat)
            return seat;
    } catch {
        // Stage context/backend unavailable
    }

    try {
        return Clutter.get_default_backend?.()?.get_default_seat?.() ?? null;
    } catch {
        return null;
    }
}

export class ModalSessionService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings|null} settings
     * @param {object} callbacks
     * @param {() => void} [callbacks.onTriggerRelease]
     * @param {() => void} [callbacks.onEscape]
     * @param {() => void} [callbacks.onIdleTimeout]
     * @param {(index: number) => void} [callbacks.onDigitShortcut]
     * @param {(dx: number, dy: number, time: number) => void} [callbacks.onLayer2Motion]
     * @param {(pressed: boolean, time: number) => void} [callbacks.onLayer2Click]
     * @param {(dx: number, dy: number, time: number) => void} [callbacks.onLayer2Scroll]
     * @param {(phase: string, fingers: number, dx: number, dy: number, time: number) => void} [callbacks.onLayer2Swipe]
     * @param {(phase: string, fingers: number, scale: number, time: number) => void} [callbacks.onLayer2Pinch]
     * @param {(held: boolean) => void} [callbacks.onShiftChanged]
     */
    constructor(
        tracker,
        settings,
        {
            onTriggerRelease = null,
            onEscape = null,
            onIdleTimeout = null,
            onDigitShortcut = null,
            onLayer2Motion = null,
            onLayer2Click = null,
            onLayer2Scroll = null,
            onLayer2Swipe = null,
            onLayer2Pinch = null,
            onShiftChanged = null,
        } = {}
    ) {
        this._tracker = tracker;
        this._settings = settings ?? null;
        this._onTriggerRelease = onTriggerRelease;
        this._onEscape = onEscape;
        this._onIdleTimeout = onIdleTimeout;
        this._onDigitShortcut = onDigitShortcut;
        this._onLayer2Motion = onLayer2Motion;
        this._onLayer2Click = onLayer2Click;
        this._onLayer2Scroll = onLayer2Scroll;
        this._onLayer2Swipe = onLayer2Swipe;
        this._onLayer2Pinch = onLayer2Pinch;
        this._onShiftChanged = onShiftChanged;
        this._touchpadSettings = this._openTouchpadSettings();

        this._grab = null;
        this._sessionScope = null;
        this._idleTimerId = 0;
        this._lastActivityMs = 0;
        this._reacquireTimerId = 0;
        this._motionCoalescer = null;
        this._cursorInhibited = false;
        this._hasSavedPointer = false;
        this._savedX = 0;
        this._savedY = 0;
        this._lastPointerX = null;
        this._lastPointerY = null;
        this._shiftHeld = false;
        this._hudActor = null;
        this._primaryMod = 0;
        this._virtualKeyboard = null;
        this._disposed = false;
        this._idleTimeoutSeconds = this._readIdleTimeoutSeconds();
        this._naturalScroll = this._readNaturalScrollEnabled();

        if (this._settings && typeof this._settings.connect === 'function') {
            this._tracker.connect(this._settings, `changed::${IDLE_TIMEOUT_KEY}`, () => {
                this._idleTimeoutSeconds = this._readIdleTimeoutSeconds();
                this._rearmIdleTimerForUpdatedSetting();
            });
        }

        if (this._touchpadSettings && typeof this._touchpadSettings.connect === 'function') {
            this._tracker.connect(this._touchpadSettings, 'changed::natural-scroll', () => {
                this._naturalScroll = this._readNaturalScrollEnabled();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this.close();
            this._onTriggerRelease = null;
            this._onEscape = null;
            this._onIdleTimeout = null;
            this._onDigitShortcut = null;
            this._onLayer2Motion = null;
            this._onLayer2Click = null;
            this._onLayer2Scroll = null;
            this._onLayer2Swipe = null;
            this._onLayer2Pinch = null;
            this._onShiftChanged = null;
            this._virtualKeyboard = null;
            this._touchpadSettings = null;
            this._settings = null;
        });
    }

    /**
     * @returns {boolean}
     */
    get isOpen() {
        return this._sessionScope !== null && !this._sessionScope.disposed;
    }

    /**
     * Acquire the modal grab on `hudActor`, inhibit cursor visibility, wire
     * modal keyboard/pointer/scroll handlers, and arm the idle timeout.
     *
     * @param {import('gi://Clutter').Actor} hudActor
     * @param {object} [options]
     * @param {number} [options.triggerKeyCode=0]
     * @param {number} [options.triggerKeyval=0]
     * @param {number} [options.bindingMask=0]
     * @returns {boolean}
     */
    open(hudActor, {triggerKeyCode = 0, triggerKeyval = 0, bindingMask = 0} = {}) {
        if (this._disposed || !hudActor)
            return false;

        if (this.isOpen)
            return true;

        if (Main.sessionMode?.isLocked)
            return false;

        const [savedX, savedY] = global.get_pointer();
        this._savedX = savedX;
        this._savedY = savedY;
        this._hasSavedPointer = true;
        this._lastPointerX = savedX;
        this._lastPointerY = savedY;

        let grab = null;
        try {
            grab = Main.pushModal(hudActor, {actionMode: Shell.ActionMode.POPUP});
        } catch {
            grab = null;
        }

        if (!grab) {
            this._hasSavedPointer = false;
            this._lastPointerX = null;
            this._lastPointerY = null;
            return false;
        }

        this._grab = grab;
        this._cursorInhibited = false;
        try {
            const cursorTracker = global.backend?.get_cursor_tracker?.();
            if (cursorTracker && typeof cursorTracker.inhibit_cursor_visibility === 'function') {
                cursorTracker.inhibit_cursor_visibility();
                this._cursorInhibited = true;
            }
        } catch {
            this._cursorInhibited = false;
        }

        const scope = this._tracker.createScope();
        this._sessionScope = scope;
        this._motionCoalescer = new MotionCoalescer({
            intervalMs: MOTION_COALESCE_INTERVAL_MS,
            scheduleTimeout: (ms, cb) => scope.timeout(ms, () => {
                cb();
                return false;
            }),
            removeSource: id => scope.removeSource(id),
            onFlush: (dx, dy, time) => {
                if (this.isOpen)
                    this._onLayer2Motion?.(dx, dy, time);
            },
        });

        const primaryMod = primaryModifier(bindingMask);
        this._hudActor = hudActor;
        this._primaryMod = primaryMod;
        this._shiftHeld = false;

        const handleKeyPress = event => {
            this.resetIdleTimer();
            const keyval = event?.get_key_symbol?.() ?? 0;
            if (keyval === Clutter.KEY_Escape) {
                this._onEscape?.();
                return Clutter.EVENT_STOP;
            }

            if ((keyval === Clutter.KEY_Shift_L || keyval === Clutter.KEY_Shift_R) &&
                !(primaryMod & Clutter.ModifierType.SHIFT_MASK) &&
                !this._shiftHeld) {
                this._shiftHeld = true;
                this._onShiftChanged?.(true);
                return Clutter.EVENT_STOP;
            }

            const digitIndex = digitIndexFromKeyval(keyval);
            if (digitIndex >= 0) {
                this._onDigitShortcut?.(digitIndex);
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_STOP;
        };

        const handleKeyRelease = event => {
            const keyCode = event?.get_key_code?.() ?? 0;
            const keyval = event?.get_key_symbol?.() ?? 0;
            const mods = global.get_pointer()[2] ?? 0;

            if ((keyval === Clutter.KEY_Shift_L || keyval === Clutter.KEY_Shift_R) && this._shiftHeld) {
                this._shiftHeld = false;
                this._onShiftChanged?.(false);
            }

            const released = primaryMod !== 0
                ? ((mods & primaryMod) === 0 || isModifierKeyvalForMask(keyval, primaryMod))
                : (
                    (triggerKeyCode !== 0 && keyCode === triggerKeyCode) ||
                    (triggerKeyval !== 0 && keyval === triggerKeyval)
                );

            if (released)
                this._onTriggerRelease?.();

            return Clutter.EVENT_STOP;
        };

        const handleMotion = event => {
            if (typeof event?.get_coords !== 'function')
                return Clutter.EVENT_STOP;

            const [x, y] = event.get_coords();
            if (this._lastPointerX !== null && this._lastPointerY !== null) {
                const dx = x - this._lastPointerX;
                const dy = y - this._lastPointerY;
                if (dx !== 0 || dy !== 0) {
                    this.resetIdleTimer();
                    this._motionCoalescer?.push(dx, dy, event.get_time?.() ?? 0);
                }
            }
            this._lastPointerX = x;
            this._lastPointerY = y;

            // Keep hidden pointer away from monitor edges so vertical/horizontal gesture slides stay unclamped
            const monitor = Main.layoutManager?.currentMonitor ?? Main.layoutManager?.primaryMonitor;
            if (monitor &&
                (x <= monitor.x + POINTER_RECENTER_MARGIN_PX ||
                    x >= monitor.x + monitor.width - POINTER_RECENTER_MARGIN_PX ||
                    y <= monitor.y + POINTER_RECENTER_MARGIN_PX ||
                    y >= monitor.y + monitor.height - POINTER_RECENTER_MARGIN_PX)) {
                const cx = Math.round(monitor.x + monitor.width / 2);
                const cy = Math.round(monitor.y + monitor.height / 2);
                try {
                    const seat = resolveDefaultSeat();
                    if (seat && typeof seat.warp_pointer === 'function') {
                        seat.warp_pointer(cx, cy);
                        this._lastPointerX = cx;
                        this._lastPointerY = cy;
                    }
                } catch {
                    // Pointer warp unavailable
                }
            }

            return Clutter.EVENT_STOP;
        };

        const handleButtonPress = event => {
            this.resetIdleTimer();
            this._motionCoalescer?.flush();
            const button = event?.get_button?.() ?? 0;
            const time = event?.get_time?.() ?? 0;
            if (button === 3)
                this._onEscape?.();
            else if (button === 1)
                this._onLayer2Click?.(true, time);
            return Clutter.EVENT_STOP;
        };

        const handleButtonRelease = event => {
            this._motionCoalescer?.flush();
            const button = event?.get_button?.() ?? 0;
            if (button === 1)
                this._onLayer2Click?.(false, event?.get_time?.() ?? 0);
            return Clutter.EVENT_STOP;
        };

        const handleScroll = event => {
            this.resetIdleTimer();
            this._motionCoalescer?.flush();
            const {dx, dy} = this._extractScrollDelta(event);
            if (dx !== 0 || dy !== 0)
                this._onLayer2Scroll?.(dx, dy, event?.get_time?.() ?? 0);
            return Clutter.EVENT_STOP;
        };

        const handleSwipe = event => {
            this._motionCoalescer?.flush();
            const phase = this._mapSwipePhase(event.get_gesture_phase?.());
            const fingers = event.get_touchpad_gesture_finger_count?.() ?? 3;
            const delta = event.get_gesture_motion_delta?.();
            const dx = Array.isArray(delta) && Number.isFinite(delta[0]) ? delta[0] : 0;
            const dy = Array.isArray(delta) && Number.isFinite(delta[1]) ? delta[1] : 0;

            this.resetIdleTimer();
            this._onLayer2Swipe?.(phase, fingers, dx, dy, event.get_time?.() ?? 0);
            return Clutter.EVENT_STOP;
        };

        const handlePinch = event => {
            this._motionCoalescer?.flush();
            const phase = this._mapSwipePhase(event.get_gesture_phase?.());
            const fingers = event.get_touchpad_gesture_finger_count?.() ?? 2;
            const rawScale = event.get_gesture_pinch_scale?.();
            const scale = Number.isFinite(rawScale) ? rawScale : 1.0;

            this.resetIdleTimer();
            this._onLayer2Pinch?.(phase, fingers, scale, event.get_time?.() ?? 0);
            return Clutter.EVENT_STOP;
        };

        // In Clutter 18, Main.pushModal(hudActor) (global.stage.grab) roots capture
        // at hudActor and bypasses global.stage's captured-event signal.
        scope.connect(hudActor, 'captured-event', (_actor, event) => {
            if (!event)
                return Clutter.EVENT_PROPAGATE;

            switch (event.type?.()) {
            case Clutter.EventType.KEY_PRESS:
                return handleKeyPress(event);
            case Clutter.EventType.KEY_RELEASE:
                return handleKeyRelease(event);
            case Clutter.EventType.MOTION:
                return handleMotion(event);
            case Clutter.EventType.BUTTON_PRESS:
                return handleButtonPress(event);
            case Clutter.EventType.BUTTON_RELEASE:
                return handleButtonRelease(event);
            case Clutter.EventType.SCROLL:
                return handleScroll(event);
            case Clutter.EventType.TOUCHPAD_SWIPE:
                return handleSwipe(event);
            case Clutter.EventType.TOUCHPAD_PINCH:
                return handlePinch(event);
            default:
                return Clutter.EVENT_PROPAGATE;
            }
        });

        if (Main.sessionMode && typeof Main.sessionMode.connect === 'function') {
            scope.connect(Main.sessionMode, 'updated', () => {
                if (Main.sessionMode.isLocked) {
                    this.close();
                    this._onEscape?.();
                }
            });
        }

        this.resetIdleTimer();

        // Guard against the modifier already being released before pushModal took effect
        if (primaryMod !== 0 && ((global.get_pointer()[2] ?? 0) & primaryMod) === 0) {
            scope.idle(() => {
                if (this.isOpen)
                    this._onTriggerRelease?.();
                return false;
            });
        }

        return true;
    }

    /**
     * Record recent input activity and arm the idle auto-exit timeout if a
     * session is currently open and `idle-timeout-seconds` is greater than zero.
     * Uses a monotonic deadline so high-frequency motion/scroll events never
     * tear down and recreate GLib timeout sources on every frame.
     */
    resetIdleTimer() {
        if (!this._sessionScope || this._sessionScope.disposed)
            return;

        this._lastActivityMs = GLib.get_monotonic_time() / 1000;

        const timeoutSeconds = this._idleTimeoutSeconds;
        if (timeoutSeconds <= 0) {
            if (this._idleTimerId) {
                this._sessionScope.removeSource(this._idleTimerId);
                this._idleTimerId = 0;
            }
            return;
        }

        if (this._idleTimerId)
            return;

        this._scheduleIdleCheck(timeoutSeconds);
    }

    _rearmIdleTimerForUpdatedSetting() {
        if (!this._sessionScope || this._sessionScope.disposed)
            return;
        if (this._idleTimerId) {
            this._sessionScope.removeSource(this._idleTimerId);
            this._idleTimerId = 0;
        }
        if (this._idleTimeoutSeconds > 0)
            this.resetIdleTimer();
    }

    _scheduleIdleCheck(delaySeconds) {
        if (!this._sessionScope || this._sessionScope.disposed)
            return;

        const safeSeconds = Math.max(1, Math.ceil(delaySeconds));
        this._idleTimerId = this._sessionScope.timeoutSeconds(safeSeconds, () => {
            this._idleTimerId = 0;
            if (!this._sessionScope || this._sessionScope.disposed || this._idleTimeoutSeconds <= 0)
                return false;

            const nowMs = GLib.get_monotonic_time() / 1000;
            const remainingMs = (this._idleTimeoutSeconds * 1000) - (nowMs - this._lastActivityMs);
            if (remainingMs <= IDLE_DEADLINE_EPSILON_MS) {
                this._onIdleTimeout?.();
                return false;
            }

            this._scheduleIdleCheck(remainingMs / 1000);
            return false;
        });
    }

    /**
     * Temporarily yield the modal grab, emit a layout-independent evdev key
     * chord to the focused window via a virtual keyboard device, and re-acquire
     * the modal grab cleanly.
     *
     * @param {Array<{timeUs: number, keycode: number, pressed: boolean}>} sequence
     * @returns {boolean}
     */
    dispatchKeyChord(sequence) {
        if (this._disposed || !this.isOpen || !this._hudActor || Main.sessionMode?.isLocked)
            return false;
        if (!Array.isArray(sequence) || sequence.length === 0)
            return false;

        if (!this._virtualKeyboard) {
            try {
                const seat = resolveDefaultSeat();
                if (seat && typeof seat.create_virtual_device === 'function')
                    this._virtualKeyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            } catch {
                this._virtualKeyboard = null;
            }
        }

        const vk = this._virtualKeyboard;
        if (!vk || typeof vk.notify_key !== 'function')
            return false;

        const oldGrab = this._grab;
        if (oldGrab) {
            this._grab = null;
            try {
                Main.popModal(oldGrab);
            } catch {
                // Grab already popped
            }
        }

        try {
            for (const step of sequence) {
                vk.notify_key(
                    step.timeUs,
                    step.keycode,
                    step.pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED
                );
            }
        } catch {
            // Virtual keyboard emit failed
        }

        const scope = this._sessionScope;
        const hudActor = this._hudActor;
        const primaryMod = this._primaryMod;
        if (scope && !scope.disposed && hudActor) {
            if (this._reacquireTimerId) {
                scope.removeSource(this._reacquireTimerId);
                this._reacquireTimerId = 0;
            }
            this._reacquireTimerId = scope.timeout(35, () => {
                this._reacquireTimerId = 0;
                if (this._disposed || !this._sessionScope || this._sessionScope !== scope || Main.sessionMode?.isLocked)
                    return false;
                try {
                    this._grab = Main.pushModal(hudActor, {actionMode: Shell.ActionMode.POPUP});
                } catch {
                    this._grab = null;
                }
                if (!this._grab) {
                    this.close();
                    this._onEscape?.();
                    return false;
                }
                if (primaryMod !== 0 && ((global.get_pointer()[2] ?? 0) & primaryMod) === 0)
                    this._onTriggerRelease?.();
                return false;
            });
        }
        return true;
    }

    /**
     * Idempotently release the modal grab, restore the cursor and saved pointer
     * coordinates once, and dispose session-scoped signals and timers.
     */
    close() {
        const grab = this._grab;
        const sessionScope = this._sessionScope;
        const motionCoalescer = this._motionCoalescer;
        const cursorInhibited = this._cursorInhibited;
        const hasSavedPointer = this._hasSavedPointer;
        const savedX = this._savedX;
        const savedY = this._savedY;

        this._grab = null;
        this._sessionScope = null;
        this._motionCoalescer = null;
        this._idleTimerId = 0;
        this._reacquireTimerId = 0;
        this._cursorInhibited = false;
        this._hasSavedPointer = false;
        this._lastPointerX = null;
        this._lastPointerY = null;
        this._shiftHeld = false;
        this._hudActor = null;
        this._primaryMod = 0;

        motionCoalescer?.cancel();

        if (sessionScope)
            sessionScope.dispose();

        if (hasSavedPointer) {
            try {
                resolveDefaultSeat()?.warp_pointer?.(savedX, savedY);
            } catch {
                // Pointer warp unavailable
            }
        }

        if (cursorInhibited) {
            try {
                global.backend?.get_cursor_tracker?.()?.uninhibit_cursor_visibility?.();
            } catch {
                // Cursor tracker unavailable
            }
        }

        if (grab) {
            try {
                Main.popModal(grab);
            } catch {
                // Modal grab already released
            }
        }
    }

    _readIdleTimeoutSeconds() {
        if (!this._settings)
            return 0;
        try {
            const val = this._settings.get_int(IDLE_TIMEOUT_KEY);
            return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
        } catch {
            return 0;
        }
    }

    _openTouchpadSettings() {
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            if (!source?.lookup(TOUCHPAD_SETTINGS_SCHEMA, true))
                return null;
            return new Gio.Settings({schema_id: TOUCHPAD_SETTINGS_SCHEMA});
        } catch {
            return null;
        }
    }

    _readNaturalScrollEnabled() {
        if (!this._touchpadSettings)
            return true;
        try {
            return this._touchpadSettings.get_boolean('natural-scroll');
        } catch {
            return true;
        }
    }

    _isNaturalScrollEnabled() {
        return this._naturalScroll;
    }

    _mapSwipePhase(phase) {
        if (phase === Clutter.TouchpadGesturePhase.BEGIN)
            return 'begin';
        if (phase === Clutter.TouchpadGesturePhase.UPDATE)
            return 'update';
        if (phase === Clutter.TouchpadGesturePhase.END)
            return 'end';
        if (phase === Clutter.TouchpadGesturePhase.CANCEL)
            return 'cancel';
        return 'update';
    }

    _extractScrollDelta(event) {
        if (!event)
            return {dx: 0, dy: 0};

        const direction = event.get_scroll_direction?.();
        if (
            direction === Clutter.ScrollDirection.SMOOTH &&
            typeof event.get_scroll_delta === 'function'
        ) {
            const [rawDx, rawDy] = event.get_scroll_delta();
            const dx = Number.isFinite(rawDx) ? rawDx : 0;
            const dy = Number.isFinite(rawDy) ? rawDy : 0;
            // Normalize so physical finger UP yields dy < 0 and RIGHT yields dx > 0
            const sign = this._isNaturalScrollEnabled() ? -1 : 1;
            return {dx: dx * sign, dy: dy * sign};
        }

        if (direction === Clutter.ScrollDirection.UP)
            return {dx: 0, dy: -1};
        if (direction === Clutter.ScrollDirection.DOWN)
            return {dx: 0, dy: 1};
        if (direction === Clutter.ScrollDirection.LEFT)
            return {dx: -1, dy: 0};
        if (direction === Clutter.ScrollDirection.RIGHT)
            return {dx: 1, dy: 0};

        return {dx: 0, dy: 0};
    }
}
