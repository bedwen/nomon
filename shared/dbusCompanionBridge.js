/**
 * shared/dbusCompanionBridge.js
 *
 * Reusable session D-Bus companion lifecycle bridge for optional Nomon
 * cross-extension integrations.
 *
 * Responsibilities:
 * - Observe Main.extensionManager (`extension-state-changed`) and automatically
 *   re-attach when the companion extension transitions to active.
 * - Watch the companion's well-known D-Bus name via Gio.bus_watch_name().
 * - Verify that the bus name owner matches the local GNOME Shell session-bus
 *   unique name (`Gio.DBus.session.get_unique_name()`) before attaching, via
 *   `GetNameOwner`, on `notify::g-name-owner`, and on every incoming `g-signal`
 *   sender (preventing external local bus-name spoofing).
 * - Manage scoped `createDbusProxy` and `Gio.Cancellable` lifecycles via
 *   ResourceTracker so teardown and reconnects never leak signals or requests.
 *
 * Zero static GNOME Shell (`resource:///`) imports so this module can be
 * bundled into any extension or directly unit-tested in standalone GJS.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const EXTENSION_STATE_ACTIVE = 1;

/**
 * Checks whether an incoming D-Bus method invocation originates from the local
 * GNOME Shell session-bus unique name.
 *
 * @param {object|null} invocation
 * @param {() => (string|null)} [getLocalUniqueName]
 * @returns {boolean}
 */
export function isLocalSessionSender(
    invocation,
    getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null
) {
    if (!invocation || typeof invocation.get_sender !== 'function')
        return false;

    let localUniqueName = null;
    try {
        localUniqueName = getLocalUniqueName?.() ?? null;
    } catch {
        return false;
    }

    if (typeof localUniqueName !== 'string' || !localUniqueName)
        return false;

    let sender = null;
    try {
        sender = invocation.get_sender();
    } catch {
        return false;
    }

    return typeof sender === 'string' && sender.length > 0 && sender === localUniqueName;
}

export class DbusCompanionBridge {
    /**
     * @param {import('./lifecycle.js').ResourceTracker} tracker
     * @param {object} config
     * @param {string} config.extensionUuid
     * @param {string} config.dbusName
     * @param {string} config.dbusPath
     * @param {string} config.dbusInterface
     * @param {Function} config.createDbusProxy
     * @param {Function} config.dbusCall
     * @param {object|null} [config.extensionManager=null]
     * @param {Function} [config.onAttached=null]
     * @param {Function} [config.onSignal=null]
     * @param {Function} [config.onUnavailable=null]
     * @param {Function} [config.watchBusName]
     * @param {Function} [config.unwatchBusName]
     * @param {Function} [config.getLocalUniqueName]
     */
    constructor(tracker, {
        extensionUuid,
        dbusName,
        dbusPath,
        dbusInterface,
        createDbusProxy,
        dbusCall,
        extensionManager = null,
        onAttached = null,
        onSignal = null,
        onUnavailable = null,
        watchBusName = Gio.bus_watch_name,
        unwatchBusName = Gio.bus_unwatch_name,
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    }) {
        this._tracker = tracker;
        this._extensionUuid = extensionUuid;
        this._dbusName = dbusName;
        this._dbusPath = dbusPath;
        this._dbusInterface = dbusInterface;
        this._createDbusProxy = createDbusProxy;
        this._dbusCall = dbusCall;
        this._extensionManager = extensionManager;
        this._onAttached = onAttached;
        this._onSignal = onSignal;
        this._onUnavailable = onUnavailable;
        this._watchBusNameFn = watchBusName;
        this._unwatchBusNameFn = unwatchBusName;
        this._getLocalUniqueName = getLocalUniqueName;

        this._proxy = null;
        this._proxyScope = null;
        this._callCancellable = null;
        this._pinnedBusName = null;
        this._connectScope = null;
        this._watchId = 0;
        this._busAvailable = false;
        this._disposed = false;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (extension && extension.uuid !== this._extensionUuid)
                        return;
                    if (this._isExtensionActive())
                        this._attach().catch(() => {});
                    else
                        this._setUnavailable();
                }
            );
        }

        this._watchBusName();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            if (this._watchId) {
                try {
                    this._unwatchBusNameFn(this._watchId);
                } catch {
                    // Already unwatched
                }
                this._watchId = 0;
            }
            this._connectScope?.dispose();
            this._connectScope = null;
            this._clearProxy();
            this._busAvailable = false;
            this._onAttached = null;
            this._onSignal = null;
            this._onUnavailable = null;
            this._extensionManager = null;
        });
    }

    get available() {
        return Boolean(!this._disposed && this._busAvailable && this._pinnedBusName);
    }

    get pinnedBusName() {
        return this._pinnedBusName;
    }

    get disposed() {
        return this._disposed;
    }

    _isExtensionActive() {
        try {
            const ext = this._extensionManager?.lookup?.(this._extensionUuid) ?? null;
            return Boolean(ext && ext.state === EXTENSION_STATE_ACTIVE);
        } catch {
            return false;
        }
    }

    _watchBusName() {
        try {
            this._watchId = this._watchBusNameFn(
                Gio.BusType.SESSION,
                this._dbusName,
                Gio.BusNameWatcherFlags.NONE,
                (_conn, _name, nameOwner) => {
                    const localUniqueName = this._getLocalUniqueName();
                    if (!localUniqueName || nameOwner !== localUniqueName) {
                        this._setUnavailable();
                        return;
                    }
                    this._attach().catch(() => {});
                },
                () => this._setUnavailable()
            );
        } catch {
            // Session D-Bus unavailable
        }
    }

    async _attach() {
        if (this._disposed)
            return;

        if (this._extensionManager && !this._isExtensionActive()) {
            this._setUnavailable();
            return;
        }

        this._connectScope?.dispose();
        const scope = this._tracker.createScope();
        this._connectScope = scope;
        const cancellable = scope.createCancellable();

        try {
            const localUniqueName = this._getLocalUniqueName();
            if (!localUniqueName) {
                this._setUnavailable();
                return;
            }

            const ownerReply = await this._dbusCall(
                'org.freedesktop.DBus',
                '/org/freedesktop/DBus',
                'org.freedesktop.DBus',
                'GetNameOwner',
                {
                    parameters: new GLib.Variant('(s)', [this._dbusName]),
                    replyType: '(s)',
                    timeoutMs: 2000,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            const [owner] = ownerReply?.deepUnpack?.() ?? [''];
            if (owner !== localUniqueName) {
                this._setUnavailable();
                return;
            }

            const proxy = await this._createDbusProxy(
                localUniqueName,
                this._dbusPath,
                this._dbusInterface,
                {
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            if (proxy.g_name_owner && proxy.g_name_owner !== localUniqueName) {
                this._setUnavailable();
                return;
            }

            this._clearProxy();
            this._proxy = proxy;
            this._pinnedBusName = localUniqueName;
            this._proxyScope = this._tracker.createScope();
            this._callCancellable = this._proxyScope.createCancellable();

            this._proxyScope.connect(proxy, 'notify::g-name-owner', () => {
                if (this._disposed)
                    return;
                const currentOwner = proxy.g_name_owner ?? '';
                if (!currentOwner || currentOwner !== this._pinnedBusName)
                    this._setUnavailable();
            });

            this._proxyScope.connect(proxy, 'g-signal', (_p, sender, signalName, params) => {
                if (this._disposed)
                    return;
                if (!this._pinnedBusName || sender !== this._pinnedBusName)
                    return;
                this._onSignal?.(sender, signalName, params);
            });

            this._busAvailable = true;

            if (this._onAttached) {
                await this._onAttached({
                    busName: localUniqueName,
                    cancellable,
                    proxy,
                });
            }
        } catch {
            if (!this._disposed && !scope.disposed)
                this._setUnavailable();
        }
    }

    _clearProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._callCancellable = null;
        this._pinnedBusName = null;
        this._proxy = null;
    }

    _setUnavailable() {
        this._connectScope?.dispose();
        this._connectScope = null;
        this._clearProxy();
        this._busAvailable = false;
        this._onUnavailable?.();
    }

    /**
     * Calls a D-Bus method pinned to the verified local unique bus name.
     * Returns null if the bridge is disposed or not currently attached.
     */
    call(methodName, options = {}) {
        if (!this.available)
            return null;

        return this._dbusCall(
            this._pinnedBusName,
            this._dbusPath,
            this._dbusInterface,
            methodName,
            {
                cancellable: this._callCancellable,
                ...options,
            }
        );
    }

    /**
     * Fire-and-forget D-Bus method call pinned to the verified local unique
     * bus name. Returns true if dispatched, false when unavailable/disposed.
     */
    invoke(methodName, options = {}) {
        const promise = this.call(methodName, options);
        if (!promise)
            return false;
        promise.catch(() => {});
        return true;
    }
}
