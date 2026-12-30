/**
 * extensions/island/services/salahExtensionService.js
 *
 * Optional decoupled bridge to Nomon Salah (`salah@nomon.local` / `org.nomon.Salah`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/salah/.
 * Completely inert when salah@nomon.local is not installed or active.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';
import {DbusCompanionBridge} from './dbusCompanionBridge.js';

export const SALAH_EXTENSION_UUID = 'salah@nomon.local';
export const SALAH_DBUS_NAME = 'org.nomon.Salah';
export const SALAH_DBUS_PATH = '/org/nomon/Salah';
export const SALAH_DBUS_INTERFACE = 'org.nomon.Salah';

const UNAVAILABLE_STATE = Object.freeze({
    available: false,
    experimental: true,
    configured: false,
    gregorianDate: '',
    hijriDate: '',
    methodId: '',
    nextPrayer: null,
    nextPrayerLabel: '',
    nextPrayerIn: '',
    qiblaBearingDeg: null,
    qiblaCardinal: '',
    prayers: Object.freeze([]),
});

export class SalahExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._state = {...UNAVAILABLE_STATE};
        this._disposed = false;

        this._bridge = new DbusCompanionBridge(tracker, {
            extensionUuid: SALAH_EXTENSION_UUID,
            dbusName: SALAH_DBUS_NAME,
            dbusPath: SALAH_DBUS_PATH,
            dbusInterface: SALAH_DBUS_INTERFACE,
            createDbusProxy,
            dbusCall,
            extensionManager,
            onAttached: async ({cancellable}) => {
                const reply = await this._bridge.call('GetState', {
                    replyType: '(s)',
                    cancellable,
                });
                if (this._disposed || cancellable.is_cancelled())
                    return;
                const [raw] = reply?.deepUnpack?.() ?? [];
                if (typeof raw === 'string')
                    this._applyRemoteState(JSON.parse(raw));
            },
            onSignal: (_sender, signalName, params) => {
                if (this._disposed || signalName !== 'StateChanged')
                    return;
                try {
                    const [raw] = params?.deepUnpack?.() ?? [];
                    if (typeof raw !== 'string')
                        return;
                    this._applyRemoteState(JSON.parse(raw));
                } catch {
                    // Ignore malformed payload
                }
            },
            onUnavailable: () => {
                if (!this._state.available)
                    return;
                this._state = {...UNAVAILABLE_STATE};
                this._emit();
            },
        });

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
        });

        this._emit();
    }

    _applyRemoteState(parsed) {
        if (!parsed || typeof parsed !== 'object')
            return;

        const rawBearing = parsed.qiblaBearingDeg;
        const qiblaBearingDeg = typeof rawBearing === 'number' && Number.isFinite(rawBearing)
            ? rawBearing
            : null;
        const qiblaCardinal = typeof parsed.qiblaCardinal === 'string'
            ? parsed.qiblaCardinal
            : '';

        this._state = {
            available: Boolean(parsed.available ?? true),
            experimental: Boolean(parsed.experimental ?? true),
            configured: Boolean(parsed.configured),
            gregorianDate: String(parsed.gregorianDate ?? ''),
            hijriDate: String(parsed.hijriDate ?? ''),
            methodId: String(parsed.methodId ?? ''),
            nextPrayer: parsed.nextPrayer ?? null,
            nextPrayerLabel: String(parsed.nextPrayerLabel ?? ''),
            nextPrayerIn: String(parsed.nextPrayerIn ?? ''),
            qiblaBearingDeg,
            qiblaCardinal,
            prayers: Array.isArray(parsed.prayers) ? parsed.prayers : [],
        };
        this._emit();
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this._state);
    }

    getState() {
        return this._state;
    }

    openPreferences() {
        if (this._disposed)
            return;
        this._bridge.invoke('OpenPreferences', {replyType: '(b)'});
    }
}
