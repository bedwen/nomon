/**
 * extensions/clip/services/virtualPasteService.js
 *
 * Wayland-safe optional auto-paste helper using Clutter.VirtualInputDevice.
 * Only invoked when `auto-paste` is explicitly enabled by the user (defaults
 * to false). Automatically uses Ctrl+Shift+V for known terminal emulators.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {isTerminalWmClass} from '../logic/privacyFilter.js';

const PASTE_DELAY_MS = 60;

export class VirtualPasteService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     */
    constructor(tracker) {
        this._tracker = tracker;
        this._keyboard = null;
    }

    _ensureDevice() {
        if (this._keyboard)
            return this._keyboard;

        try {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        } catch {
            this._keyboard = null;
        }
        return this._keyboard;
    }

    /**
     * Schedules a synthetic paste chord (`Ctrl+V`, or `Ctrl+Shift+V` in terminals)
     * after the palette closes and focus returns to the previous window.
     */
    schedulePaste() {
        if (this._tracker.disposed)
            return;

        this._tracker.timeout(PASTE_DELAY_MS, () => {
            if (this._tracker.disposed)
                return false;

            const device = this._ensureDevice();
            if (!device)
                return false;

            const wmClass = global.display?.focus_window?.get_wm_class?.() ?? '';
            const useShift = isTerminalWmClass(wmClass);
            const t = GLib.get_monotonic_time();

            try {
                device.notify_keyval(t, Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
                if (useShift)
                    device.notify_keyval(t + 5000, Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED);
                device.notify_keyval(t + 10000, Clutter.KEY_v, Clutter.KeyState.PRESSED);
                device.notify_keyval(t + 15000, Clutter.KEY_v, Clutter.KeyState.RELEASED);
                if (useShift)
                    device.notify_keyval(t + 20000, Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED);
                device.notify_keyval(t + 25000, Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
            } catch {
                // Best effort virtual input
            }

            return false;
        });
    }
}
