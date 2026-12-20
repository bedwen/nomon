/**
 * extensions/island/services/salahExtensionService.js
 *
 * Optional decoupled bridge to Nomon Salah (`salah@nomon.local` / `org.nomon.Salah`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/salah/.
 * Completely inert when salah@nomon.local is not installed or active.
 */

import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';

export const SALAH_EXTENSION_UUID = 'salah@nomon.local';
export const SALAH_DBUS_NAME = 'org.nomon.Salah';
export const SALAH_DBUS_PATH = '/org/nomon/Salah';
export const SALAH_DBUS_INTERFACE = 'org.nomon.Salah';

const EXTENSION_STATE_ACTIVE = 1;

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
    prayers: Object.freeze([]),
});

export class SalahExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._extensionManager = extensionManager;
        this._state = {...UNAVAILABLE_STATE};
        this._proxy = null;
        this._proxyScope = null;
        this._connectScope = null;
        this._watchId = 0;
        this._busAvailable = false;
        this._disposed = false;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (extension && extension.uuid !== SALAH_EXTENSION_UUID)
                        return;
                    if (!this._isExtensionActive())
                        this._setUnavailable();
                }
            );
        }

        this._watchBusName();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            if (this._watchId) {
                try {
                    Gio.bus_unwatch_name(this._watchId);
                } catch {
                    // Already unwatched
                }
                this._watchId = 0;
            }
            this._connectScope?.dispose();
            this._connectScope = null;
            this._clearProxy();
            this._onChange = null;
            this._extensionManager = null;
        });

        this._emit();
    }

    _isExtensionActive() {
        try {
            const ext = this._extensionManager?.lookup?.(SALAH_EXTENSION_UUID) ?? null;
            return Boolean(ext && ext.state === EXTENSION_STATE_ACTIVE);
        } catch {
            return false;
        }
    }

    _watchBusName() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                SALAH_DBUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => this._attach().catch(() => {}),
                () => this._setUnavailable()
            );
        } catch {
            // Session D-Bus unavailable
        }
    }

    async _attach() {
        if (this._disposed)
            return;

        this._connectScope?.dispose();
        const scope = this._tracker.createScope();
        this._connectScope = scope;
        const cancellable = scope.createCancellable();

        try {
            const proxy = await createDbusProxy(
                SALAH_DBUS_NAME,
                SALAH_DBUS_PATH,
                SALAH_DBUS_INTERFACE,
                {
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            this._clearProxy();
            this._proxy = proxy;
            this._proxyScope = this._tracker.createScope();
            this._proxyScope.connect(proxy, 'g-signal', (_p, _sender, signalName, params) => {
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
            });

            this._busAvailable = true;

            const reply = await dbusCall(
                SALAH_DBUS_NAME,
                SALAH_DBUS_PATH,
                SALAH_DBUS_INTERFACE,
                'GetState',
                null,
                {replyType: '(s)', cancellable}
            );
            if (this._disposed || scope.disposed)
                return;

            const [raw] = reply?.deepUnpack?.() ?? [];
            if (typeof raw === 'string')
                this._applyRemoteState(JSON.parse(raw));
        } catch {
            if (!this._disposed)
                this._setUnavailable();
        }
    }

    _clearProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._proxy = null;
        this._busAvailable = false;
    }

    _setUnavailable() {
        this._clearProxy();
        if (!this._state.available)
            return;
        this._state = {...UNAVAILABLE_STATE};
        this._emit();
    }

    _applyRemoteState(parsed) {
        if (!parsed || typeof parsed !== 'object')
            return;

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
            prayers: Array.isArray(parsed.prayers) ? parsed.prayers : [],
        };
        this._emit();
    }

    _emit() {
        this._onChange?.(this._state);
    }

    getState() {
        return this._state;
    }

    openPreferences() {
        if (this._disposed || !this._busAvailable)
            return;
        dbusCall(
            SALAH_DBUS_NAME,
            SALAH_DBUS_PATH,
            SALAH_DBUS_INTERFACE,
            'OpenPreferences',
            null,
            {replyType: '(b)'}
        ).catch(() => {});
    }
}
