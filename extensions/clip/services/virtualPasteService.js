/**
 * extensions/clip/services/virtualPasteService.js
 *
 * Wayland-safe optional auto-paste helper using Clutter.VirtualInputDevice.
 * Only invoked when `auto-paste` is explicitly enabled by the user (defaults
 * to false). Uses physical Linux evdev keycodes via `notify_key` so Ctrl+V
 * (and Ctrl+Shift+V in terminals) works regardless of active XKB layout.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {getInputSourceManager} from 'resource:///org/gnome/shell/ui/status/keyboard.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {isTerminalWmClass} from '../logic/privacyFilter.js';
import {
    PASTE_DELAY_MS,
    VirtualPasteController,
    resolveActiveXkbLayout,
    resolveDefaultSeat,
} from '../logic/virtualPaste.js';

export class VirtualPasteService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings|null} [settings]
     * @param {{onError?: ((message: string) => void)|null}} [options]
     */
    constructor(tracker, settings = null, {onError = null} = {}) {
        this._controller = new VirtualPasteController({
            tracker,
            settings,
            getSeat: () => resolveDefaultSeat({globalObj: global, clutter: Clutter}),
            getMonotonicTimeUs: () => GLib.get_monotonic_time(),
            getFocusWmClass: () => global.display?.focus_window?.get_wm_class?.() ?? '',
            getActiveXkbLayout: () => resolveActiveXkbLayout(getInputSourceManager),
            keyvalV: Clutter.KEY_v,
            isObjectDisposed,
            keyDeviceType: Clutter.InputDeviceType.KEYBOARD_DEVICE,
            keyStates: Clutter.KeyState,
            isTerminalWmClass,
            logWarning: message => console.warn(message),
            onError,
            pasteDelayMs: PASTE_DELAY_MS,
        });
    }

    get lastError() {
        return this._controller.lastError;
    }

    get isAvailable() {
        return this._controller.isAvailable;
    }

    /**
     * Probes virtual keyboard availability on the current compositor backend.
     *
     * @returns {boolean}
     */
    checkAvailability() {
        return this._controller.checkAvailability();
    }

    /**
     * Schedules a synthetic paste chord (`Ctrl+V`, or `Ctrl+Shift+V` in terminals)
     * after the palette closes and focus returns to the previous window.
     *
     * @returns {boolean}
     */
    schedulePaste() {
        return this._controller.schedulePaste();
    }

    /**
     * Resets error notification deduplication state so a subsequent failure
     * triggers a fresh user notification.
     */
    resetNotificationState() {
        this._controller.resetNotificationState();
    }

    /**
     * Releases the underlying Clutter.VirtualInputDevice without marking the
     * service permanently disposed (e.g. when auto-paste is toggled off).
     */
    releaseDevice() {
        this._controller.releaseDevice();
    }

    /**
     * Cancels pending paste timers and disposes the virtual keyboard device.
     */
    dispose() {
        this._controller.dispose();
    }
}
