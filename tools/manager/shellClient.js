/**
 * tools/manager/shellClient.js
 *
 * Asynchronous GNOME Shell D-Bus client (`org.gnome.Shell.Extensions`) and
 * `org.gnome.shell` GSettings monitor (`disable-user-extensions`).
 * Stays 100% compatible with GNOME Extension Manager by using only official
 * GNOME Shell interfaces.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.DBusProxy.prototype, 'call', 'call_finish');

const SHELL_BUS_NAME = 'org.gnome.Shell.Extensions';
const SHELL_OBJECT_PATH = '/org/gnome/Shell/Extensions';
const SHELL_INTERFACE = 'org.gnome.Shell.Extensions';
const SHELL_SETTINGS_SCHEMA = 'org.gnome.shell';
const DISABLE_USER_EXTENSIONS_KEY = 'disable-user-extensions';
const DBUS_TIMEOUT_MS = 5000;

/**
 * Single responsibility: asynchronous D-Bus client for `org.gnome.Shell.Extensions`.
 */
export class ShellDbusClient {
    /**
     * @param {import('../../shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} deps
     * @param {Function} deps.createDbusProxy Async proxy factory from shared/async.js
     */
    constructor(tracker, {createDbusProxy}) {
        this._tracker = tracker;
        this._createDbusProxy = createDbusProxy;
        this._proxyScope = null;
        this._proxy = null;
        this._lastError = null;
        this._onStateChanged = null;
        this._onConnectionChanged = null;
    }

    get isConnected() {
        return Boolean(this._proxy && this._proxy.g_name_owner);
    }

    get lastError() {
        return this._lastError;
    }

    async connect({onStateChanged = null, onConnectionChanged = null} = {}) {
        this._onStateChanged = onStateChanged ?? this._onStateChanged;
        this._onConnectionChanged = onConnectionChanged ?? this._onConnectionChanged;

        this._resetProxy();
        this._proxyScope = this._tracker.createScope();
        const cancellable = this._proxyScope.createCancellable();

        try {
            const proxy = await this._createDbusProxy(
                SHELL_BUS_NAME,
                SHELL_OBJECT_PATH,
                SHELL_INTERFACE,
                {
                    busType: Gio.BusType.SESSION,
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START,
                    cancellable,
                }
            );

            if (this._proxyScope.disposed)
                return false;

            this._proxy = proxy;

            this._proxyScope.connect(this._proxy, 'g-signal', (_p, _sender, signalName, params) => {
                if (signalName === 'ExtensionStateChanged') {
                    let changedUuid = null;
                    try {
                        const unpacked = params?.deepUnpack?.();
                        if (Array.isArray(unpacked) && typeof unpacked[0] === 'string')
                            changedUuid = unpacked[0];
                    } catch {
                        // Best-effort UUID extraction
                    }
                    this._onStateChanged?.(changedUuid);
                }
            });

            this._proxyScope.connect(this._proxy, 'notify::g-name-owner', () => {
                if (this.isConnected)
                    this._lastError = null;
                else
                    this._lastError = 'GNOME Shell D-Bus service is not running.';
                this._onConnectionChanged?.(this.isConnected, this._lastError);
            });

            if (this.isConnected)
                this._lastError = null;
            else
                this._lastError = 'GNOME Shell D-Bus service is not running.';

            this._onConnectionChanged?.(this.isConnected, this._lastError);
            return this.isConnected;
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return false;

            this._proxy = null;
            this._lastError = err.message || 'Unable to connect to GNOME Shell D-Bus.';
            console.warn('[Nomon Manager] Could not connect to GNOME Shell D-Bus:', this._lastError);
            this._onConnectionChanged?.(false, this._lastError);
            return false;
        }
    }

    async listExtensions(cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        try {
            const res = await this._proxy.call(
                'ListExtensions',
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_TIMEOUT_MS,
                cancellable
            );
            this._lastError = null;
            return res.deepUnpack()[0] ?? {};
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._lastError = err.message || 'Failed to query GNOME Shell extensions.';
            throw err;
        }
    }

    async enableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'EnableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async disableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'DisableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async openPrefs(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        await this._proxy.call(
            'OpenExtensionPrefs',
            new GLib.Variant('(ssa{sv})', [uuid, '', {}]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
    }

    _resetProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._proxy = null;
    }

    dispose() {
        this._resetProxy();
    }
}

/**
 * Single responsibility: safely reads, observes, and updates GNOME Shell's
 * global `org.gnome.shell` `disable-user-extensions` GSettings key.
 * Gracefully degrades when the schema is absent (e.g. headless environments).
 */
export class UserExtensionsMonitor {
    constructor(tracker, {onChanged = null} = {}) {
        this._tracker = tracker;
        this._scope = tracker.createScope();
        this._onChanged = onChanged;
        this._settings = null;

        try {
            const source = Gio.SettingsSchemaSource.get_default();
            const schema = source?.lookup(SHELL_SETTINGS_SCHEMA, true);
            if (schema && schema.has_key(DISABLE_USER_EXTENSIONS_KEY)) {
                this._settings = new Gio.Settings({settings_schema: schema});
                this._scope.connect(
                    this._settings,
                    `changed::${DISABLE_USER_EXTENSIONS_KEY}`,
                    () => this._onChanged?.(this.isDisabled)
                );
            }
        } catch (err) {
            console.warn('[Nomon Manager] Could not observe org.gnome.shell settings:', err.message);
            this._settings = null;
        }
    }

    get isAvailable() {
        return Boolean(this._settings);
    }

    get isDisabled() {
        if (!this._settings)
            return false;
        try {
            return Boolean(this._settings.get_boolean(DISABLE_USER_EXTENSIONS_KEY));
        } catch {
            return false;
        }
    }

    setDisabled(disabled) {
        if (!this._settings)
            return false;
        try {
            this._settings.set_boolean(DISABLE_USER_EXTENSIONS_KEY, Boolean(disabled));
            return true;
        } catch (err) {
            console.warn('[Nomon Manager] Failed to update disable-user-extensions:', err.message);
            return false;
        }
    }

    dispose() {
        this._scope.dispose();
        this._settings = null;
    }
}
