/**
 * extensions/touchpad/services/mprisPlayerCache.js
 *
 * Event-driven MPRIS2 player target cache and single-flight Seek coalescer
 * for Nomon Touchpad. Lazily subscribes to `NameOwnerChanged` and per-player
 * `PropertiesChanged` signals on first media command, eliminating per-gesture
 * `ListNames` + sequential `PlaybackStatus` D-Bus waterfalls.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/touchpadExtension.test.js).
let sharedAsyncPromise = null;

function loadSharedAsync() {
    if (!sharedAsyncPromise) {
        sharedAsyncPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'));
    }
    return sharedAsyncPromise;
}

const DBUS_BUS_NAME = 'org.freedesktop.DBus';
const DBUS_OBJECT_PATH = '/org/freedesktop/DBus';
const DBUS_INTERFACE = 'org.freedesktop.DBus';
const DBUS_PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties';
const MPRIS_NAMESPACE = 'org.mpris.MediaPlayer2';
const MPRIS_PREFIX = `${MPRIS_NAMESPACE}.`;
const MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_INTERFACE = 'org.mpris.MediaPlayer2.Player';
const DEFAULT_MPRIS_TIMEOUT_MS = 1500;
const DEFAULT_SEEK_THROTTLE_MS = 80;

function unwrapVariant(value) {
    return value && typeof value.deepUnpack === 'function' ? value.deepUnpack() : value;
}

export class MprisPlayerCache {
    /**
     * @param {object} options
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} options.tracker
     * @param {Gio.DBusConnection|null} [options.bus=null]
     * @param {Function|null} [options.call=null]
     * @param {Function|null} [options.getProperty=null]
     * @param {number} [options.timeoutMs=DEFAULT_MPRIS_TIMEOUT_MS]
     * @param {number} [options.seekThrottleMs=DEFAULT_SEEK_THROTTLE_MS]
     */
    constructor({
        tracker,
        bus = null,
        call = null,
        getProperty = null,
        timeoutMs = DEFAULT_MPRIS_TIMEOUT_MS,
        seekThrottleMs = DEFAULT_SEEK_THROTTLE_MS,
    }) {
        this._tracker = tracker;
        this._injectedBus = bus;
        this._bus = null;
        this._call = call;
        this._getProperty = getProperty;
        this._timeoutMs = timeoutMs;
        this._disposed = false;

        this._nameOwnerSubId = 0;
        this._players = new Map();
        this._discovered = false;
        this._discoveryPromise = null;

        this._pendingSeekUs = 0;
        this._seekInFlight = false;

        this._flushSeekThrottled = tracker.throttle(seekThrottleMs, () => {
            this._drainSeek();
        });

        this._tracker.addCleanup(() => this.dispose());
    }

    async _resolveHelpers() {
        if (this._call && this._getProperty)
            return {call: this._call, getProperty: this._getProperty};

        const mod = await loadSharedAsync();
        if (!this._call)
            this._call = mod.dbusCall;
        if (!this._getProperty)
            this._getProperty = mod.dbusGetProperty;
        return {call: this._call, getProperty: this._getProperty};
    }

    _getBus() {
        if (this._bus)
            return this._bus;
        this._bus = this._injectedBus ?? Gio.DBus.session ?? null;
        return this._bus;
    }

    _ensureSubscribed() {
        if (this._disposed)
            return false;

        const bus = this._getBus();
        if (!bus)
            return false;

        if (this._nameOwnerSubId)
            return true;

        this._nameOwnerSubId = bus.signal_subscribe(
            DBUS_BUS_NAME,
            DBUS_INTERFACE,
            'NameOwnerChanged',
            DBUS_OBJECT_PATH,
            MPRIS_NAMESPACE,
            Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (typeof name !== 'string' || !name.startsWith(MPRIS_PREFIX))
                    return;

                if (newOwner && !oldOwner) {
                    this._addPlayer(name);
                    this._refreshPlayerStatus(name).catch(() => {});
                    this._refreshUnknownStatuses();
                } else if (!newOwner && oldOwner) {
                    this._removePlayer(name);
                } else if (newOwner && oldOwner && newOwner !== oldOwner) {
                    this._removePlayer(name);
                    this._addPlayer(name);
                    this._refreshPlayerStatus(name).catch(() => {});
                    this._refreshUnknownStatuses();
                }
            }
        );

        return true;
    }

    _addPlayer(busName) {
        if (this._disposed || this._players.has(busName))
            return;

        const bus = this._getBus();
        if (!bus)
            return;

        const scope = this._tracker.createScope();
        const entry = {
            busName,
            scope,
            propSubId: 0,
            status: null,
        };

        entry.propSubId = bus.signal_subscribe(
            busName,
            DBUS_PROPERTIES_INTERFACE,
            'PropertiesChanged',
            MPRIS_OBJECT_PATH,
            MPRIS_PLAYER_INTERFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed || scope.disposed)
                    return;

                const [ifaceName, changedProps, invalidatedProps] = params.deepUnpack();
                if (ifaceName !== MPRIS_PLAYER_INTERFACE)
                    return;

                if (changedProps && Object.prototype.hasOwnProperty.call(changedProps, 'PlaybackStatus')) {
                    const status = unwrapVariant(changedProps.PlaybackStatus);
                    if (typeof status === 'string')
                        entry.status = status;
                } else if (Array.isArray(invalidatedProps) && invalidatedProps.includes('PlaybackStatus')) {
                    this._refreshPlayerStatus(busName).catch(() => {});
                }
            }
        );

        scope.addCleanup(() => {
            if (entry.propSubId) {
                try {
                    bus.signal_unsubscribe(entry.propSubId);
                } catch {
                    // Already unsubscribed
                }
                entry.propSubId = 0;
            }
        });

        this._players.set(busName, entry);
    }

    _removePlayer(busName) {
        const entry = this._players.get(busName);
        if (!entry)
            return;
        this._players.delete(busName);
        entry.scope.dispose();
    }

    _disposeAllPlayers() {
        for (const entry of this._players.values())
            entry.scope.dispose();
        this._players.clear();
    }

    async _refreshPlayerStatus(busName) {
        const entry = this._players.get(busName);
        if (!entry || this._disposed || entry.scope.disposed)
            return;

        const bus = this._getBus();
        if (!bus)
            return;

        const {getProperty} = await this._resolveHelpers();
        if (this._disposed || entry.scope.disposed)
            return;

        const cancellable = entry.scope.createCancellable();
        try {
            const status = await getProperty(
                busName,
                MPRIS_OBJECT_PATH,
                MPRIS_PLAYER_INTERFACE,
                'PlaybackStatus',
                {
                    bus,
                    timeoutMs: this._timeoutMs,
                    cancellable,
                }
            );
            if (!this._disposed && !entry.scope.disposed && typeof status === 'string')
                entry.status = status;
        } catch {
            // Player may have disappeared or timed out
        } finally {
            entry.scope.releaseCancellable?.(cancellable);
        }
    }

    _refreshUnknownStatuses() {
        if (this._players.size <= 1)
            return;
        for (const [busName, entry] of this._players) {
            if (entry.status === null)
                this._refreshPlayerStatus(busName).catch(() => {});
        }
    }

    async _ensureDiscovered() {
        if (this._disposed)
            return;

        if (!this._ensureSubscribed())
            return;

        if (this._discovered)
            return;

        if (this._discoveryPromise) {
            await this._discoveryPromise;
            return;
        }

        const bus = this._getBus();
        const {call} = await this._resolveHelpers();
        if (this._disposed || !bus)
            return;

        const discoveryTask = (async () => {
            const cancellable = this._tracker.createCancellable();
            try {
                const reply = await call(
                    DBUS_BUS_NAME,
                    DBUS_OBJECT_PATH,
                    DBUS_INTERFACE,
                    'ListNames',
                    {
                        bus,
                        replyType: '(as)',
                        timeoutMs: this._timeoutMs,
                        cancellable,
                    }
                );

                if (this._disposed || cancellable.is_cancelled())
                    return;

                const unpacked = reply?.deepUnpack?.() ?? [];
                const names = Array.isArray(unpacked[0]) ? unpacked[0] : [];
                const players = names.filter(
                    name => typeof name === 'string' && name.startsWith(MPRIS_PREFIX)
                );

                for (const name of players)
                    this._addPlayer(name);

                if (players.length > 1) {
                    await Promise.all(
                        players.map(name => this._refreshPlayerStatus(name))
                    );
                }

                if (!this._disposed)
                    this._discovered = true;
            } finally {
                this._tracker.releaseCancellable?.(cancellable);
                if (this._discoveryPromise === discoveryTask)
                    this._discoveryPromise = null;
            }
        })();

        this._discoveryPromise = discoveryTask;
        await discoveryTask;
    }

    _invalidateCache() {
        this._discovered = false;
        this._discoveryPromise = null;
        this._disposeAllPlayers();
    }

    /**
     * Selects the active MPRIS target player following existing preference:
     * none -> null; single -> that player; multiple -> first `Playing` player,
     * falling back to the first player in discovery order.
     *
     * @returns {string|null}
     */
    selectTargetPlayer() {
        if (this._players.size === 0)
            return null;

        let first = null;
        for (const [busName, entry] of this._players) {
            if (first === null)
                first = busName;
            if (this._players.size === 1)
                return busName;
            if (entry.status === 'Playing')
                return busName;
        }
        return first;
    }

    /**
     * Dispatches an MPRIS2 player method asynchronously using the cached target.
     * Invalidates and resynchronizes the cache if the target call fails.
     *
     * @param {string} method
     * @param {GLib.Variant|null} [parameters=null]
     * @returns {Promise<boolean>}
     */
    async invoke(method, parameters = null) {
        if (this._disposed)
            return false;

        await this._ensureDiscovered();
        if (this._disposed)
            return false;

        const target = this.selectTargetPlayer();
        if (!target)
            return false;

        const bus = this._getBus();
        const {call} = await this._resolveHelpers();
        if (this._disposed || !bus)
            return false;

        const cancellable = this._tracker.createCancellable();
        try {
            await call(
                target,
                MPRIS_OBJECT_PATH,
                MPRIS_PLAYER_INTERFACE,
                method,
                {
                    bus,
                    parameters,
                    timeoutMs: this._timeoutMs,
                    cancellable,
                }
            );
            return true;
        } catch (err) {
            if (!this._disposed && !cancellable.is_cancelled() &&
                !err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                this._invalidateCache();
                this._ensureDiscovered().catch(() => {});
            }
            return false;
        } finally {
            this._tracker.releaseCancellable?.(cancellable);
        }
    }

    /**
     * Queues a relative seek offset in microseconds, coalescing rapid updates
     * and ensuring at most one `Seek` D-Bus call is in flight at any time.
     *
     * @param {number} offsetUs
     */
    queueSeek(offsetUs) {
        if (this._disposed || !Number.isFinite(offsetUs) || offsetUs === 0)
            return;

        this._pendingSeekUs += offsetUs;
        this._flushSeekThrottled();
    }

    _drainSeek() {
        if (this._disposed || this._seekInFlight || this._pendingSeekUs === 0)
            return;

        const offsetUs = this._pendingSeekUs;
        this._pendingSeekUs = 0;
        this._seekInFlight = true;

        this.invoke('Seek', new GLib.Variant('(x)', [offsetUs]))
            .catch(() => {})
            .finally(() => {
                this._seekInFlight = false;
                if (!this._disposed && this._pendingSeekUs !== 0)
                    this._drainSeek();
            });
    }

    dispose() {
        if (this._disposed)
            return;
        this._disposed = true;
        this._pendingSeekUs = 0;
        this._seekInFlight = false;
        this._discovered = false;
        this._discoveryPromise = null;

        if (this._nameOwnerSubId && this._bus) {
            try {
                this._bus.signal_unsubscribe(this._nameOwnerSubId);
            } catch {
                // Already unsubscribed
            }
            this._nameOwnerSubId = 0;
        }

        this._disposeAllPlayers();
    }
}
