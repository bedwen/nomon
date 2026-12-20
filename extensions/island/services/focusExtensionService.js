/**
 * extensions/island/services/focusExtensionService.js
 *
 * Optional decoupled bridge to Nomon Focus (`focus@nomon.local` / `org.nomon.Focus`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/focus/.
 * Completely inert when focus@nomon.local is not installed or active.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';

export const FOCUS_EXTENSION_UUID = 'focus@nomon.local';
export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';

const EXTENSION_STATE_ACTIVE = 1;

const UNAVAILABLE_STATE = Object.freeze({
    available: false,
    status: 'idle',
    phase: 'focus',
    remainingSec: 0,
    totalSec: 0,
    displayMode: 'companion',
    tag: 'Deep Work',
    running: false,
});

export class FocusExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._extensionManager = extensionManager;
        this._state = {...UNAVAILABLE_STATE};
        this._proxy = null;
        this._proxySignalIds = [];
        this._watchId = 0;
        this._busAvailable = false;
        this._connectScope = null;
        this._lastAnchorKey = '';
        this._disposed = false;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (extension && extension.uuid !== FOCUS_EXTENSION_UUID)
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
            const ext = this._extensionManager?.lookup?.(FOCUS_EXTENSION_UUID) ?? null;
            return Boolean(ext && ext.state === EXTENSION_STATE_ACTIVE);
        } catch {
            return false;
        }
    }

    _watchBusName() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                FOCUS_DBUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => this._attach().catch(() => {}),
                () => this._setUnavailable()
            );
        } catch {
            // D-Bus unavailable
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
                if (this._disposed || signalName !== 'StateChanged')
                    return;
                try {
                    const [raw] = params?.deepUnpack?.() ?? [];
                    if (typeof raw !== 'string')
                        return;
                    const parsed = JSON.parse(raw);
                    this._applyRemoteState(parsed);
                } catch {
                    // Malformed signal payload
                }
            });
            this._proxySignalIds.push(sigId);

            this._busAvailable = true;
            this._lastAnchorKey = '';

            const reply = await dbusCall(
                FOCUS_DBUS_NAME,
                FOCUS_DBUS_PATH,
                FOCUS_DBUS_INTERFACE,
                'GetState',
                {replyType: '(s)', timeoutMs: 2000, cancellable}
            );
            if (this._disposed || scope.disposed)
                return;
            const [raw] = reply?.deepUnpack?.() ?? ['{}'];
            this._applyRemoteState(JSON.parse(raw || '{}'));
        } catch {
            if (!this._disposed && !scope.disposed)
                this._setUnavailable();
        }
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

    _setUnavailable() {
        this._connectScope?.dispose();
        this._connectScope = null;
        this._clearProxy();
        this._busAvailable = false;
        this._lastAnchorKey = '';
        this._state = {...UNAVAILABLE_STATE};
        this._emit();
    }

    _applyRemoteState(parsed) {
        if (!parsed || typeof parsed !== 'object')
            return;
        this._state = {
            available: true,
            status: parsed.status ?? 'idle',
            phase: parsed.phase ?? 'focus',
            remainingSec: Number.isFinite(parsed.remainingSec) ? parsed.remainingSec : 0,
            totalSec: Number.isFinite(parsed.totalSec) ? parsed.totalSec : 0,
            displayMode: parsed.displayMode === 'integrated' ? 'integrated' : 'companion',
            tag: typeof parsed.tag === 'string' ? parsed.tag : 'Deep Work',
            running: parsed.status === 'running',
        };
        this._emit();
    }

    getState() {
        return {...this._state};
    }

    _invokeBool(methodName) {
        if (this._disposed || !this._busAvailable)
            return false;
        dbusCall(
            FOCUS_DBUS_NAME,
            FOCUS_DBUS_PATH,
            FOCUS_DBUS_INTERFACE,
            methodName,
            {replyType: '(b)', timeoutMs: 2000}
        ).catch(() => {});
        return true;
    }

    toggle() {
        return this._invokeBool('Toggle');
    }

    skip() {
        return this._invokeBool('Skip');
    }

    stop() {
        return this._invokeBool('Stop');
    }

    openApp() {
        return this._invokeBool('OpenApp');
    }

    reportHostAnchor(rect) {
        if (this._disposed || !this._busAvailable || !rect)
            return;

        const x = Math.round(rect.x ?? 0);
        const y = Math.round(rect.y ?? 0);
        const width = Math.round(rect.width ?? 0);
        const height = Math.round(rect.height ?? 0);
        const visible = Boolean(rect.visible);
        const expanded = Boolean(rect.expanded);

        if (width <= 0 || height <= 0)
            return;

        const key = `${x},${y},${width},${height},${visible ? 1 : 0},${expanded ? 1 : 0}`;
        if (key === this._lastAnchorKey)
            return;
        this._lastAnchorKey = key;

        dbusCall(
            FOCUS_DBUS_NAME,
            FOCUS_DBUS_PATH,
            FOCUS_DBUS_INTERFACE,
            'ReportHostAnchor',
            {
                parameters: new GLib.Variant('(iiiibb)', [x, y, width, height, visible, expanded]),
                timeoutMs: 1500,
            }
        ).catch(() => {});
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
