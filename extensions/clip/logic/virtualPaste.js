/**
 * extensions/clip/logic/virtualPaste.js
 *
 * Pure logic for layout-aware virtual paste chords (Linux evdev physical
 * keycodes with keyval fallback for non-QWERTY Latin layouts),
 * VirtualInputDevice lifecycle orchestration, and user-facing auto-paste
 * backend status formatting.
 *
 * Zero GI / GNOME Shell imports so this module can be unit tested directly.
 */

// Linux evdev keycodes (<linux/input-event-codes.h>) used with
// Clutter.VirtualInputDevice.notify_key(timeUs, keycode, state).
// Physical keycodes work reliably for QWERTY and non-Latin layouts (Cyrillic,
// Greek, Arabic, etc.), while non-QWERTY Latin layouts that relocate the 'v'
// key (such as Turkish F, Dvorak, Workman, BÉPO, and Neo) use notify_keyval
// for the 'v' key when available.
export const EVDEV_KEY_LEFTCTRL = 29;
export const EVDEV_KEY_LEFTSHIFT = 42;
export const EVDEV_KEY_V = 47;

const NON_LATIN_XKB_LAYOUTS = new Set([
    'am',
    'ara',
    'bg',
    'by',
    'cn',
    'ge',
    'gr',
    'il',
    'in',
    'ir',
    'jp',
    'kr',
    'kz',
    'mk',
    'rs',
    'ru',
    'th',
    'ua',
]);

const NON_QWERTY_LATIN_LAYOUT_NAMES = new Set([
    'bepo',
    'dvorak',
    'neo',
    'workman',
]);

/**
 * Classifies whether an active GNOME Shell XKB input source identifier
 * (e.g. `tr+f`, `us+dvorak`, `us+workman`, `fr+bepo`, `de+neo`) is a
 * non-QWERTY Latin layout where physical evdev key 47 does not map to `v`.
 *
 * Returns `false` for QWERTY/QWERTZ/AZERTY, non-Latin scripts (Cyrillic,
 * Greek, Arabic, etc.), and empty or unknown layout identifiers so those
 * paths preserve physical `EVDEV_KEY_V` injection.
 *
 * @param {unknown} xkbId
 * @returns {boolean}
 */
export function isNonQwertyLatinLayout(xkbId) {
    if (typeof xkbId !== 'string')
        return false;

    const normalized = xkbId.trim().toLowerCase();
    if (!normalized)
        return false;

    const plusIdx = normalized.indexOf('+');
    const layout = plusIdx === -1 ? normalized : normalized.slice(0, plusIdx);
    const variant = plusIdx === -1 ? '' : normalized.slice(plusIdx + 1);

    if (NON_LATIN_XKB_LAYOUTS.has(layout))
        return false;

    if (NON_QWERTY_LATIN_LAYOUT_NAMES.has(layout))
        return true;

    if (layout === 'tr' && (variant === 'f' || variant.startsWith('f_') || variant.startsWith('f-')))
        return true;

    if (!variant)
        return false;

    if (variant.includes('dvorak') || variant.includes('workman') || variant.includes('bepo'))
        return true;

    if (variant === 'dvp' || /(?:^|[-_])dvp(?:$|[-_])/.test(variant))
        return true;

    if (variant === 'neo' || ((variant.startsWith('neo_') || variant.startsWith('neo-')) &&
        !variant.includes('qwerty') && !variant.includes('qwertz')))
        return true;

    return false;
}

/**
 * Resolves the active Clutter seat safely across GNOME Shell 50/51
 * (`stage.get_context()`, `stage.context`, `global.backend`) and older
 * shells (`Clutter.get_default_backend()`). Stops at the first valid seat
 * and catches errors thrown by any individual lookup step before falling
 * through to the next candidate.
 *
 * @param {{globalObj?: object|null, clutter?: object|null}|null} [env]
 * @returns {object|null}
 */
export function resolveDefaultSeat(env = {}) {
    const {globalObj = null, clutter = null} = env ?? {};
    const candidates = [
        () => globalObj?.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.(),
        () => globalObj?.stage?.context?.get_backend?.()?.get_default_seat?.(),
        () => globalObj?.backend?.get_default_seat?.(),
        () => clutter?.get_default_backend?.()?.get_default_seat?.(),
    ];

    for (const resolve of candidates) {
        try {
            const seat = resolve();
            if (seat)
                return seat;
        } catch {
            // Fall through to the next compositor seat lookup path
        }
    }

    return null;
}

/**
 * Safely reads the active XKB layout identifier from a GNOME Shell
 * `getInputSourceManager` provider. Returns an empty string when the
 * provider, input source manager, or current source is unavailable or throws.
 *
 * @param {(() => {currentSource?: {xkbId?: unknown}|null}|null)|null} [getInputSourceManager]
 * @returns {string}
 */
export function resolveActiveXkbLayout(getInputSourceManager) {
    if (typeof getInputSourceManager !== 'function')
        return '';

    try {
        const xkbId = getInputSourceManager()?.currentSource?.xkbId;
        return typeof xkbId === 'string' ? xkbId : '';
    } catch {
        return '';
    }
}

export const PASTE_DELAY_MS = 60;
export const PASTE_STEP_INTERVAL_US = 5000;
export const AUTO_PASTE_STATUS_KEY = 'auto-paste-status';

export const DEFAULT_AUTO_PASTE_SUBTITLE =
    'Disabled by default for safety. When enabled, sends Ctrl+V (or Ctrl+Shift+V in terminals) after closing the palette.';

const MAX_ERROR_LENGTH = 200;

/**
 * Builds an ordered sequence of key press/release events for `Ctrl+V` (or
 * `Ctrl+Shift+V` when `useShift` is true). Modifiers always use physical evdev
 * keycodes; when `useKeyval` is true and a valid `keyvalV` is supplied, the
 * `v` press/release events emit `keyval` instead of physical `EVDEV_KEY_V`.
 *
 * @param {number} startTimeUs Monotonic timestamp in microseconds.
 * @param {{useShift?: boolean, useKeyval?: boolean, keyvalV?: number|null}} [options]
 * @returns {Array<{timeUs: number, keycode?: number, keyval?: number, pressed: boolean}>}
 */
export function buildPasteKeySequence(startTimeUs, {useShift = false, useKeyval = false, keyvalV = null} = {}) {
    const t = Number.isFinite(startTimeUs) ? startTimeUs : 0;
    const step = PASTE_STEP_INTERVAL_US;
    const emitKeyvalV = Boolean(useKeyval) && Number.isInteger(keyvalV) && keyvalV > 0;
    const events = [
        {timeUs: t, keycode: EVDEV_KEY_LEFTCTRL, pressed: true},
    ];

    if (useShift)
        events.push({timeUs: t + step, keycode: EVDEV_KEY_LEFTSHIFT, pressed: true});

    if (emitKeyvalV) {
        events.push(
            {timeUs: t + step * 2, keyval: keyvalV, pressed: true},
            {timeUs: t + step * 3, keyval: keyvalV, pressed: false}
        );
    } else {
        events.push(
            {timeUs: t + step * 2, keycode: EVDEV_KEY_V, pressed: true},
            {timeUs: t + step * 3, keycode: EVDEV_KEY_V, pressed: false}
        );
    }

    if (useShift)
        events.push({timeUs: t + step * 4, keycode: EVDEV_KEY_LEFTSHIFT, pressed: false});

    events.push({timeUs: t + step * 5, keycode: EVDEV_KEY_LEFTCTRL, pressed: false});

    return events;
}

/**
 * Normalizes an error or reason into a single-line diagnostic string safe for
 * logging and GSettings persistence.
 *
 * @param {unknown} err
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeVirtualPasteError(err, fallback = 'Virtual keyboard input is unavailable on this backend.') {
    let message = '';
    if (typeof err === 'string')
        message = err;
    else if (err && typeof err === 'object' && typeof err.message === 'string')
        message = err.message;
    else if (err !== null && err !== undefined)
        message = String(err);

    const collapsed = message.replace(/\s+/g, ' ').trim();
    if (!collapsed)
        return fallback;
    if (collapsed.length > MAX_ERROR_LENGTH)
        return `${collapsed.slice(0, MAX_ERROR_LENGTH - 1)}…`;
    return collapsed;
}

/**
 * Formats the auto-paste preferences row subtitle and warning state based on
 * the persisted `auto-paste-status` GSettings string.
 *
 * @param {string|null|undefined} statusMessage
 * @returns {{unavailable: boolean, subtitle: string, tooltip: string}}
 */
export function formatAutoPasteStatus(statusMessage) {
    const trimmed = typeof statusMessage === 'string' ? statusMessage.trim() : '';
    if (!trimmed) {
        return {
            unavailable: false,
            subtitle: DEFAULT_AUTO_PASTE_SUBTITLE,
            tooltip: '',
        };
    }

    return {
        unavailable: true,
        subtitle: `Auto-paste unavailable on this backend: ${trimmed}`,
        tooltip: trimmed,
    };
}

/**
 * Formats a virtual paste failure into a concise user-facing notification
 * explaining that the item was copied to the clipboard and can be pasted
 * manually with Ctrl+V.
 *
 * @param {unknown} [errorMessage]
 * @returns {string}
 */
export function formatVirtualPasteErrorNotice(errorMessage) {
    const detail = normalizeVirtualPasteError(errorMessage);
    const suffix = /[.!?…]$/.test(detail) ? detail : `${detail}.`;
    return `Auto-paste unavailable: ${suffix} The item was copied to the clipboard — press Ctrl+V to paste.`;
}

/**
 * Dependency-injected virtual paste controller managing device creation,
 * evdev key injection, error persistence, and deterministic disposal.
 */
export class VirtualPasteController {
    /**
     * @param {object} deps
     * @param {object} deps.tracker ResourceTracker-compatible lifecycle tracker
     * @param {object|null} [deps.settings] GSettings-compatible settings store
     * @param {() => object|null} deps.getSeat Returns Clutter.Seat or null
     * @param {() => number} deps.getMonotonicTimeUs Returns monotonic time in microseconds
     * @param {() => string} deps.getFocusWmClass Returns active window WM_CLASS
     * @param {() => string} [deps.getActiveXkbLayout] Returns active XKB input source ID
     * @param {number|null} [deps.keyvalV] Clutter.KEY_v keyval for non-QWERTY Latin layouts
     * @param {(obj: unknown) => boolean} [deps.isObjectDisposed] Checks GObject disposal state
     * @param {number} deps.keyDeviceType Clutter.InputDeviceType.KEYBOARD_DEVICE
     * @param {{PRESSED: number, RELEASED: number}} deps.keyStates Clutter.KeyState enum
     * @param {(wmClass: string) => boolean} deps.isTerminalWmClass Terminal classifier
     * @param {(message: string) => void} [deps.logWarning] Diagnostic warning logger
     * @param {(message: string) => void} [deps.onError] Deduplicated user-facing error callback
     * @param {number} [deps.pasteDelayMs] Delay before injecting paste chord
     */
    constructor(deps) {
        this._tracker = deps.tracker;
        this._settings = deps.settings ?? null;
        this._getSeat = deps.getSeat;
        this._getMonotonicTimeUs = deps.getMonotonicTimeUs;
        this._getFocusWmClass = deps.getFocusWmClass;
        this._getActiveXkbLayout = typeof deps.getActiveXkbLayout === 'function'
            ? deps.getActiveXkbLayout
            : (() => '');
        this._keyvalV = Number.isInteger(deps.keyvalV) && deps.keyvalV > 0
            ? deps.keyvalV
            : null;
        this._isObjectDisposed = deps.isObjectDisposed ?? (() => false);
        this._keyDeviceType = deps.keyDeviceType;
        this._keyStates = deps.keyStates;
        this._isTerminalWmClass = deps.isTerminalWmClass;
        this._logWarning = deps.logWarning ?? (() => {});
        this._onError = typeof deps.onError === 'function' ? deps.onError : null;
        this._pasteDelayMs = deps.pasteDelayMs ?? PASTE_DELAY_MS;

        this._keyboard = null;
        this._pendingTimerId = 0;
        this._lastError = null;
        this._lastNotifiedError = null;
        this._disposed = false;

        this._tracker.addCleanup(() => this.dispose());
    }

    /**
     * Latest diagnostic error message, or null when no failure has occurred.
     *
     * @returns {string|null}
     */
    get lastError() {
        return this._lastError;
    }

    /**
     * False if the last device creation or key injection failed.
     *
     * @returns {boolean}
     */
    get isAvailable() {
        return this._lastError === null;
    }

    _persistStatus(statusText) {
        if (!this._settings)
            return;
        try {
            const current = this._settings.get_string(AUTO_PASTE_STATUS_KEY);
            if (current !== statusText)
                this._settings.set_string(AUTO_PASTE_STATUS_KEY, statusText);
        } catch {
            // Settings schema unavailable or read-only
        }
    }

    _recordError(message) {
        const normalized = normalizeVirtualPasteError(message);
        this._lastError = normalized;
        this._logWarning(`[Nomon Clip] Virtual paste unavailable: ${normalized}`);
        this._persistStatus(normalized);
        if (this._onError && this._lastNotifiedError !== normalized) {
            this._lastNotifiedError = normalized;
            try {
                this._onError(normalized);
            } catch {
                // Keep paste lifecycle resilient if notification callback throws
            }
        }
    }

    _clearError({resetNotification = false} = {}) {
        this._lastError = null;
        if (resetNotification)
            this._lastNotifiedError = null;
        this._persistStatus('');
    }

    /**
     * Resets per-session error notification deduplication so a subsequent
     * failure with the same message will surface a fresh notification.
     */
    resetNotificationState() {
        this._lastNotifiedError = null;
    }

    _clearPendingTimer() {
        if (this._pendingTimerId) {
            this._tracker.removeSource(this._pendingTimerId);
            this._pendingTimerId = 0;
        }
    }

    _ensureDevice() {
        if (this._disposed || this._tracker.disposed)
            return null;

        if (this._keyboard) {
            if (!this._isObjectDisposed(this._keyboard))
                return this._keyboard;
            this._keyboard = null;
        }

        let seat = null;
        try {
            seat = this._getSeat();
        } catch (err) {
            this._recordError(normalizeVirtualPasteError(err, 'Failed to query input seat backend.'));
            return null;
        }

        if (!seat || typeof seat.create_virtual_device !== 'function') {
            this._recordError('Clutter seat does not support virtual keyboard devices on this backend.');
            return null;
        }

        try {
            const device = seat.create_virtual_device(this._keyDeviceType);
            if (!device || typeof device.notify_key !== 'function') {
                this._recordError('Compositor returned no usable virtual keyboard device.');
                return null;
            }
            this._keyboard = device;
            this._clearError();
            return this._keyboard;
        } catch (err) {
            this._keyboard = null;
            this._recordError(normalizeVirtualPasteError(err, 'Failed to create virtual keyboard device.'));
            return null;
        }
    }

    /**
     * Probes whether the current compositor backend can create a virtual
     * keyboard device and persists the status to settings.
     *
     * @returns {boolean}
     */
    checkAvailability() {
        const available = this._ensureDevice() !== null;
        if (available)
            this._lastNotifiedError = null;
        return available;
    }

    /**
     * Schedules a synthetic physical-keycode paste chord (`Ctrl+V`, or
     * `Ctrl+Shift+V` in terminals) after the palette closes and focus returns.
     *
     * @returns {boolean} True if the paste timer was scheduled.
     */
    schedulePaste() {
        if (this._disposed || this._tracker.disposed)
            return false;

        this._clearPendingTimer();
        this._pendingTimerId = this._tracker.timeout(this._pasteDelayMs, () => {
            this._pendingTimerId = 0;
            if (this._disposed || this._tracker.disposed)
                return false;

            const device = this._ensureDevice();
            if (!device)
                return false;

            const wmClass = this._getFocusWmClass() ?? '';
            const useShift = this._isTerminalWmClass(wmClass);
            let activeXkbLayout = '';
            try {
                activeXkbLayout = this._getActiveXkbLayout() ?? '';
            } catch {
                activeXkbLayout = '';
            }
            const useKeyval = isNonQwertyLatinLayout(activeXkbLayout) &&
                this._keyvalV !== null &&
                typeof device.notify_keyval === 'function';
            const sequence = buildPasteKeySequence(this._getMonotonicTimeUs(), {
                useShift,
                useKeyval,
                keyvalV: this._keyvalV,
            });

            try {
                for (const event of sequence) {
                    const state = event.pressed
                        ? this._keyStates.PRESSED
                        : this._keyStates.RELEASED;
                    if (event.keyval !== undefined)
                        device.notify_keyval(event.timeUs, event.keyval, state);
                    else
                        device.notify_key(event.timeUs, event.keycode, state);
                }
                this._clearError({resetNotification: true});
            } catch (err) {
                this.releaseDevice();
                this._recordError(normalizeVirtualPasteError(err, 'Failed to inject virtual paste key events.'));
            }

            return false;
        });

        if (this._pendingTimerId === 0) {
            this._recordError('Failed to schedule virtual paste.');
            return false;
        }

        return true;
    }

    /**
     * Releases the active Clutter.VirtualInputDevice immediately so the seat
     * does not retain or accumulate stale virtual keyboards.
     */
    releaseDevice() {
        const device = this._keyboard;
        this._keyboard = null;
        if (!device)
            return;

        if (typeof device.run_dispose === 'function' && !this._isObjectDisposed(device)) {
            try {
                device.run_dispose();
            } catch {
                // Device already disposed
            }
        }
    }

    /**
     * Cancels any pending paste timer and disposes the virtual keyboard device.
     * Idempotent across disable() and screen-lock cycles.
     */
    dispose() {
        this._disposed = true;
        this._clearPendingTimer();
        this.releaseDevice();
    }
}
