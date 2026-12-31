/**
 * tools/focus/services/salahFocusBridgeClient.js
 *
 * Lightweight async D-Bus client for querying `org.nomon.Salah.GetState()`
 * from the standalone Nomon Focus desktop app when Prayer-Aware Pomodoro
 * (`synergy-salah-aware`) is enabled.
 */

import {dbusCall} from '../../../shared/async.js';

export const SALAH_DBUS_NAME = 'org.nomon.Salah';
export const SALAH_DBUS_PATH = '/org/nomon/Salah';
export const SALAH_DBUS_INTERFACE = 'org.nomon.Salah';

/**
 * Asynchronously queries `org.nomon.Salah.GetState()` over the session bus.
 * Resolves to the raw JSON string, or `null` when unavailable or cancelled.
 *
 * @param {object} [options]
 * @param {import('gi://Gio').Cancellable|null} [options.cancellable=null]
 * @param {number} [options.timeoutMs=2000]
 * @param {Function} [options.callFn]
 * @returns {Promise<string|null>}
 */
export async function querySalahStateJson({
    cancellable = null,
    timeoutMs = 2000,
    callFn = dbusCall,
} = {}) {
    try {
        const reply = await callFn(
            SALAH_DBUS_NAME,
            SALAH_DBUS_PATH,
            SALAH_DBUS_INTERFACE,
            'GetState',
            {
                replyType: '(s)',
                timeoutMs,
                cancellable,
            }
        );
        const [raw] = reply?.deepUnpack?.() ?? [];
        return typeof raw === 'string' ? raw : null;
    } catch {
        return null;
    }
}
