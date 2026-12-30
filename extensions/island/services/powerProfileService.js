/**
 * services/powerProfileService.js
 *
 * Single responsibility: event-driven power-profiles-daemon D-Bus service.
 * Watches org.freedesktop.UPower.PowerProfiles (/org/freedesktop/UPower/PowerProfiles)
 * first and falls back to net.hadess.PowerProfiles (/net/hadess/PowerProfiles).
 * Emits ActiveProfile, Profiles, and PerformanceDegraded updates reactively with
 * zero polling, zero sync I/O, and deterministic ResourceTracker cleanup.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    normalizePowerProfileId,
    preparePowerProfiles,
} from '../logic/powerProfileLogic.js';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/powerProfile.test.js).
let createDbusProxyFn = null;
let asyncLoaderPromise = null;

function ensureCreateDbusProxy() {
    if (createDbusProxyFn)
        return Promise.resolve(createDbusProxyFn);

    if (!asyncLoaderPromise) {
        asyncLoaderPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'))
            .then(mod => {
                createDbusProxyFn = mod.createDbusProxy;
                return createDbusProxyFn;
            });
    }

    return asyncLoaderPromise;
}

const UPOWER_PROFILES_TARGET = Object.freeze({
    busName: 'org.freedesktop.UPower.PowerProfiles',
    objectPath: '/org/freedesktop/UPower/PowerProfiles',
    interfaceName: 'org.freedesktop.UPower.PowerProfiles',
});

const HADESS_PROFILES_TARGET = Object.freeze({
    busName: 'net.hadess.PowerProfiles',
    objectPath: '/net/hadess/PowerProfiles',
    interfaceName: 'net.hadess.PowerProfiles',
});

const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';
const DBUS_WRITE_TIMEOUT_MS = 10000;

function unwrapVariant(value) {
    let current = value;
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
        if (typeof current.recursiveUnpack === 'function') {
            try {
                current = current.recursiveUnpack();
                continue;
            } catch {
                // Fall through to deepUnpack / unpack
            }
        }
        if (typeof current.deepUnpack === 'function') {
            try {
                const next = current.deepUnpack();
                if (next === current)
                    break;
                current = next;
                continue;
            } catch {
                // Fall through to unpack
            }
        }
        if (typeof current.unpack === 'function') {
            try {
                const next = current.unpack();
                if (next === current)
                    break;
                current = next;
                continue;
            } catch {
                break;
            }
        }
        break;
    }
    return current;
}

export class PowerProfileService {
    constructor(tracker, onChange, {
        bus = null,
        proxyFactory = null,
        watchName = null,
        unwatchName = null,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._bus = bus;
        this._proxyFactory = typeof proxyFactory === 'function' ? proxyFactory : null;
        this._watchNameFn = typeof watchName === 'function' ? watchName : Gio.bus_watch_name;
        this._unwatchNameFn = typeof unwatchName === 'function' ? unwatchName : Gio.bus_unwatch_name;
        this._cancellable = tracker.createCancellable();

        this._upowerAvailable = false;
        this._hadessAvailable = false;
        this._activeTarget = null;
        this._proxy = null;
        this._proxyScope = null;
        this._watchIds = [];
        this._generation = 0;

        this._available = false;
        this._activeProfile = '';
        this._profiles = [];
        this._performanceDegraded = '';
        this._pendingProfile = '';
        this._lastEmitKey = '';
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._generation += 1;
            this._unwatchAll();
            this._disposeProxy();
            this._available = false;
            this._activeProfile = '';
            this._profiles = [];
            this._performanceDegraded = '';
            this._pendingProfile = '';
            this._lastEmitKey = '';
            this._bus = null;
            this._proxyFactory = null;
            this._watchNameFn = null;
            this._unwatchNameFn = null;
            this._onChange = null;
        });

        this._init();
    }

    _unwatchAll() {
        for (const id of this._watchIds) {
            if (!id)
                continue;
            try {
                this._unwatchNameFn?.(id);
            } catch {
                // Already unwatched
            }
        }
        this._watchIds = [];
    }

    _disposeProxy() {
        if (this._proxyScope) {
            this._proxyScope.dispose();
            this._proxyScope = null;
        }
        this._proxy = null;
        this._activeTarget = null;
    }

    _init() {
        try {
            const upowerWatch = this._watchNameFn(
                Gio.BusType.SYSTEM,
                UPOWER_PROFILES_TARGET.busName,
                Gio.BusNameWatcherFlags.NONE,
                () => {
                    if (this._disposed)
                        return;
                    this._upowerAvailable = true;
                    this._syncTarget();
                },
                () => {
                    if (this._disposed)
                        return;
                    this._upowerAvailable = false;
                    this._syncTarget();
                }
            ) || 0;
            if (upowerWatch)
                this._watchIds.push(upowerWatch);

            const hadessWatch = this._watchNameFn(
                Gio.BusType.SYSTEM,
                HADESS_PROFILES_TARGET.busName,
                Gio.BusNameWatcherFlags.NONE,
                () => {
                    if (this._disposed)
                        return;
                    this._hadessAvailable = true;
                    this._syncTarget();
                },
                () => {
                    if (this._disposed)
                        return;
                    this._hadessAvailable = false;
                    this._syncTarget();
                }
            ) || 0;
            if (hadessWatch)
                this._watchIds.push(hadessWatch);
        } catch {
            this._available = false;
            this._emit();
        }
    }

    _syncTarget() {
        if (this._disposed)
            return;

        const desired = this._upowerAvailable
            ? UPOWER_PROFILES_TARGET
            : (this._hadessAvailable ? HADESS_PROFILES_TARGET : null);

        if (!desired) {
            this._generation += 1;
            this._disposeProxy();
            this._available = false;
            this._activeProfile = '';
            this._profiles = [];
            this._performanceDegraded = '';
            this._pendingProfile = '';
            this._emit();
            return;
        }

        if (this._activeTarget?.busName === desired.busName)
            return;

        this._connectTarget(desired);
    }

    async _connectTarget(target) {
        const generation = ++this._generation;
        this._disposeProxy();
        this._activeTarget = target;

        let proxy;
        try {
            const options = {
                busType: Gio.BusType.SYSTEM,
                flags: Gio.DBusProxyFlags.NONE,
                cancellable: this._cancellable,
            };
            proxy = this._proxyFactory
                ? await this._proxyFactory(
                    target.busName,
                    target.objectPath,
                    target.interfaceName,
                    options
                )
                : await (await ensureCreateDbusProxy())(
                    target.busName,
                    target.objectPath,
                    target.interfaceName,
                    options
                );
        } catch {
            if (this._disposed || generation !== this._generation)
                return;
            this._activeTarget = null;
            this._available = false;
            this._activeProfile = '';
            this._profiles = [];
            this._performanceDegraded = '';
            this._pendingProfile = '';
            this._emit();
            return;
        }

        if (this._disposed || this._cancellable.is_cancelled() || generation !== this._generation)
            return;

        this._proxy = proxy;
        this._proxyScope = this._tracker.createScope();
        this._proxyScope.connect(proxy, 'g-properties-changed', () => {
            if (this._disposed || generation !== this._generation)
                return;
            this._readFromProxy();
        });
        this._readFromProxy();
    }

    _readFromProxy() {
        if (this._disposed || !this._proxy)
            return;

        const activeRaw = unwrapVariant(this._proxy.get_cached_property('ActiveProfile'));
        const profilesRaw = unwrapVariant(this._proxy.get_cached_property('Profiles'));
        const degradedRaw = unwrapVariant(this._proxy.get_cached_property('PerformanceDegraded'));

        const activeProfile = normalizePowerProfileId(activeRaw);
        const normalizedProfiles = preparePowerProfiles(
            Array.isArray(profilesRaw) ? profilesRaw : [],
            {activeProfile}
        );
        const performanceDegraded = typeof degradedRaw === 'string' ? degradedRaw.trim() : '';

        this._available = normalizedProfiles.length > 0;
        this._activeProfile = activeProfile || (normalizedProfiles[0]?.id ?? '');
        this._profiles = normalizedProfiles.map(p => p.id);
        this._performanceDegraded = performanceDegraded;
        this._emit();
    }

    getState() {
        return {
            available: Boolean(this._available),
            activeProfile: this._activeProfile,
            profiles: [...this._profiles],
            performanceDegraded: this._performanceDegraded,
            pendingProfile: this._pendingProfile,
        };
    }

    _resolveCallBus() {
        if (this._bus)
            return this._bus;
        if (this._proxy && typeof this._proxy.get_connection === 'function') {
            try {
                const conn = this._proxy.get_connection();
                if (conn)
                    return conn;
            } catch {
                // Fall through to Gio.DBus.system
            }
        }
        try {
            return Gio.DBus.system ?? null;
        } catch {
            return null;
        }
    }

    setProfile(profile) {
        if (this._disposed || this._cancellable.is_cancelled())
            return false;
        if (!this._available || !this._activeTarget || this._pendingProfile)
            return false;

        const targetProfile = normalizePowerProfileId(profile);
        if (!targetProfile || !this._profiles.includes(targetProfile))
            return false;
        if (targetProfile === this._activeProfile)
            return false;

        const bus = this._resolveCallBus();
        if (!bus)
            return false;

        const target = this._activeTarget;
        this._pendingProfile = targetProfile;
        this._emit();

        try {
            bus.call(
                target.busName,
                target.objectPath,
                PROPERTIES_IFACE,
                'Set',
                new GLib.Variant('(ssv)', [
                    target.interfaceName,
                    'ActiveProfile',
                    new GLib.Variant('s', targetProfile),
                ]),
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_WRITE_TIMEOUT_MS,
                this._cancellable,
                (conn, res) => {
                    this._pendingProfile = '';
                    if (this._disposed || this._cancellable.is_cancelled())
                        return;
                    try {
                        conn.call_finish(res);
                        this._activeProfile = targetProfile;
                    } catch {
                        // Roll back to last known ActiveProfile by leaving _activeProfile unchanged
                    }
                    this._emit();
                }
            );
            return true;
        } catch {
            this._pendingProfile = '';
            this._emit();
            return false;
        }
    }

    _emit() {
        if (this._disposed || typeof this._onChange !== 'function')
            return;
        const state = this.getState();
        const key = `${state.available ? 1 : 0}|${state.activeProfile}|` +
            `${state.profiles.join(',')}|${state.performanceDegraded}|${state.pendingProfile}`;
        if (key === this._lastEmitKey)
            return;
        this._lastEmitKey = key;
        this._onChange(state);
    }
}
