/**
 * tools/focus/services/focusDbusClient.js
 *
 * Asynchronous Session D-Bus client for `org.nomon.Focus` (`/org/nomon/Focus`).
 * Live-attaches when the focus@nomon.local Shell extension is active and
 * detaches gracefully when it is disabled or absent.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {createDbusProxy, dbusCall} from '../../../shared/async.js';

export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';

export class FocusDbusClient {
    constructor(tracker, {
        onConnectionChanged = null,
        onStateChanged = null,
        onSessionCompleted = null,
    } = {}) {
        this._tracker = tracker;
        this._onConnectionChanged = onConnectionChanged;
        this._onStateChanged = onStateChanged;
        this._onSessionCompleted = onSessionCompleted;
        this._proxy = null;
        this._proxySignalIds = [];
        this._watchId = 0;
        this._connected = false;
        this._disposed = false;
        this._connectScope = null;

        this._watchName();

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
            this._onConnectionChanged = null;
            this._onStateChanged = null;
            this._onSessionCompleted = null;
        });
    }

    get isConnected() {
        return this._connected;
    }

    _watchName() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                FOCUS_DBUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => this._attach().catch(() => {}),
                () => this._detach()
            );
        } catch (err) {
            console.warn('[Nomon Focus App] Failed to watch D-Bus name:', err);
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
                FOCUS_DBUS_NAME,
                FOCUS_DBUS_PATH,
                FOCUS_DBUS_INTERFACE,
                {
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            this._clearProxy();
            this._proxy = proxy;
            const sigId = proxy.connect('g-signal', (_p, _sender, signalName, params) => {
                if (this._disposed)
                    return;
                try {
                    const unpacked = params?.deepUnpack?.() ?? [];
                    const jsonStr = unpacked[0];
                    if (typeof jsonStr !== 'string')
                        return;
                    const payload = JSON.parse(jsonStr);
                    if (signalName === 'StateChanged')
                        this._onStateChanged?.(payload);
                    else if (signalName === 'SessionCompleted')
                        this._onSessionCompleted?.(payload);
                } catch {
                    // Malformed signal payload
                }
            });
            this._proxySignalIds.push(sigId);

            this._setConnected(true);
            const state = await this.getState(cancellable);
            if (state && !this._disposed && !scope.disposed)
                this._onStateChanged?.(state);
        } catch {
            if (!this._disposed && !scope.disposed)
                this._detach();
        }
    }

    _detach() {
        this._connectScope?.dispose();
        this._connectScope = null;
        this._clearProxy();
        this._setConnected(false);
    }

    _clearProxy() {
        if (this._proxy) {
            for (const id of this._proxySignalIds) {
                try {
                    this._proxy.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
            this._proxySignalIds.length = 0;
            this._proxy = null;
        }
    }

    _setConnected(connected) {
        if (this._connected === connected)
            return;
        this._connected = connected;
        this._onConnectionChanged?.(connected);
    }

    async getState(cancellable = null) {
        if (!this._connected)
            return null;
        const reply = await dbusCall(
            FOCUS_DBUS_NAME,
            FOCUS_DBUS_PATH,
            FOCUS_DBUS_INTERFACE,
            'GetState',
            {replyType: '(s)', timeoutMs: 2000, cancellable}
        );
        const [raw] = reply?.deepUnpack?.() ?? ['{}'];
        return JSON.parse(raw || '{}');
    }

    async _callBool(methodName, parameters = null) {
        if (!this._connected)
            return false;
        try {
            const reply = await dbusCall(
                FOCUS_DBUS_NAME,
                FOCUS_DBUS_PATH,
                FOCUS_DBUS_INTERFACE,
                methodName,
                {parameters, replyType: '(b)', timeoutMs: 2000}
            );
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    start(tag = '') {
        return this._callBool('Start', new GLib.Variant('(s)', [String(tag ?? '')]));
    }

    pause() {
        return this._callBool('Pause');
    }

    toggle() {
        return this._callBool('Toggle');
    }

    stop() {
        return this._callBool('Stop');
    }

    skip() {
        return this._callBool('Skip');
    }

    setTag(tag) {
        return this._callBool('SetTag', new GLib.Variant('(s)', [String(tag ?? '')]));
    }

    setPhase(phase) {
        return this._callBool('SetPhase', new GLib.Variant('(s)', [String(phase ?? 'focus')]));
    }
}
