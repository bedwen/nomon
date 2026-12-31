/**
 * services/inhibitService.js
 *
 * Single responsibility: manage an ephemeral per-session Keep-Awake inhibition
 * via GNOME's standard org.gnome.SessionManager D-Bus Inhibit / Uninhibit API.
 *
 * - Watches org.gnome.SessionManager on the session bus so UI degrades cleanly
 *   when unavailable.
 * - Uses async D-Bus calls protected by Gio.Cancellable and ResourceTracker.
 * - Reconciles rapid toggle races (toggle OFF during in-flight Inhibit, toggle
 *   ON during in-flight Uninhibit) without leaking cookies.
 * - Guarantees Uninhibit on destroy(), extension disable(), and screen lock.
 * - Never persists Keep-Awake state in GSettings.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests.
let dbusCallHelper = null;
let asyncLoaderPromise = null;

function ensureDbusCall() {
    if (dbusCallHelper)
        return Promise.resolve(dbusCallHelper);

    if (!asyncLoaderPromise) {
        asyncLoaderPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'))
            .then(mod => {
                dbusCallHelper = mod.dbusCall;
                return dbusCallHelper;
            });
    }

    return asyncLoaderPromise;
}

export const SESSION_MANAGER_BUS_NAME = 'org.gnome.SessionManager';
export const SESSION_MANAGER_OBJECT_PATH = '/org/gnome/SessionManager';
export const SESSION_MANAGER_INTERFACE = 'org.gnome.SessionManager';

// org.gnome.SessionManager.Inhibit flags
export const INHIBIT_SUSPEND = 4;
export const INHIBIT_IDLE = 8;
export const KEEP_AWAKE_INHIBIT_FLAGS = INHIBIT_SUSPEND | INHIBIT_IDLE;

export const DEFAULT_INHIBIT_APP_ID = 'island@nomon.local';
export const DEFAULT_INHIBIT_REASON = 'Keep Awake enabled in Nomon Island';

const DBUS_CALL_TIMEOUT_MS = 10000;

function extractCookie(reply) {
    if (typeof reply === 'number')
        return Number.isInteger(reply) && reply > 0 ? reply : 0;

    let unpacked = reply;
    if (unpacked && typeof unpacked.deepUnpack === 'function') {
        try {
            unpacked = unpacked.deepUnpack();
        } catch {
            return 0;
        }
    } else if (unpacked && typeof unpacked.unpack === 'function') {
        try {
            unpacked = unpacked.unpack();
        } catch {
            return 0;
        }
    }

    const raw = Array.isArray(unpacked) ? unpacked[0] : unpacked;
    const cookie = Number(raw);
    return Number.isInteger(cookie) && cookie > 0 ? cookie : 0;
}

export class InhibitService {
    constructor(tracker, onChange, {
        bus = null,
        watchName = null,
        unwatchName = null,
        dbusCallFn = null,
        screenShield = null,
        appId = DEFAULT_INHIBIT_APP_ID,
        reason = DEFAULT_INHIBIT_REASON,
        flags = KEEP_AWAKE_INHIBIT_FLAGS,
        timeoutMs = DBUS_CALL_TIMEOUT_MS,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._bus = bus;
        this._watchNameFn = typeof watchName === 'function' ? watchName : Gio.bus_watch_name;
        this._unwatchNameFn = typeof unwatchName === 'function' ? unwatchName : Gio.bus_unwatch_name;
        this._dbusCallFn = typeof dbusCallFn === 'function' ? dbusCallFn : null;
        this._screenShield = screenShield;
        this._appId = typeof appId === 'string' && appId.length > 0 ? appId : DEFAULT_INHIBIT_APP_ID;
        this._reason = typeof reason === 'string' && reason.length > 0 ? reason : DEFAULT_INHIBIT_REASON;
        this._flags = Number.isInteger(flags) && flags > 0 ? flags : KEEP_AWAKE_INHIBIT_FLAGS;
        this._timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DBUS_CALL_TIMEOUT_MS;

        this._cancellable = tracker.createCancellable();
        this._watchId = 0;

        this._available = false;
        this._enabled = false;
        this._desiredEnabled = false;
        this._cookie = 0;
        this._inFlight = 'none'; // 'none' | 'inhibiting' | 'uninhibiting'
        this._generation = 0;
        this._lastEmitKey = '';
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this.destroy();
        });

        this._initScreenShield();
        this._initBusWatch();
        this._emit();
    }

    _initScreenShield() {
        if (!this._screenShield || typeof this._screenShield.connect !== 'function')
            return;

        const onLockState = () => {
            if (this._disposed)
                return;
            if (Boolean(this._screenShield?.locked) || Boolean(this._screenShield?.active))
                this.setEnabled(false);
        };

        try {
            this._tracker.connect(this._screenShield, 'active-changed', onLockState);
        } catch {
            // ScreenShield signal unavailable in this environment
        }
    }

    _initBusWatch() {
        try {
            this._watchId = this._watchNameFn(
                Gio.BusType.SESSION,
                SESSION_MANAGER_BUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => {
                    if (this._disposed)
                        return;
                    this._available = true;
                    this._emit();
                },
                () => {
                    if (this._disposed)
                        return;
                    this._generation += 1;
                    this._available = false;
                    this._enabled = false;
                    this._desiredEnabled = false;
                    this._cookie = 0;
                    this._inFlight = 'none';
                    this._emit();
                }
            ) || 0;
        } catch {
            this._available = false;
        }
    }

    _unwatchBus() {
        if (!this._watchId)
            return;
        const id = this._watchId;
        this._watchId = 0;
        try {
            this._unwatchNameFn?.(id);
        } catch {
            // Already unwatched
        }
    }

    _resolveCallBus() {
        if (this._bus)
            return this._bus;
        try {
            return Gio.DBus.session ?? null;
        } catch {
            return null;
        }
    }

    async _invokeDbus(methodName, parameters, replyType, {bus, dbusCallFn, cancellable}) {
        if (typeof dbusCallFn === 'function') {
            return dbusCallFn(
                SESSION_MANAGER_BUS_NAME,
                SESSION_MANAGER_OBJECT_PATH,
                SESSION_MANAGER_INTERFACE,
                methodName,
                {
                    bus,
                    parameters,
                    replyType,
                    timeoutMs: this._timeoutMs,
                    cancellable,
                }
            );
        }

        const callFn = await ensureDbusCall();
        return callFn(
            SESSION_MANAGER_BUS_NAME,
            SESSION_MANAGER_OBJECT_PATH,
            SESSION_MANAGER_INTERFACE,
            methodName,
            {
                bus,
                parameters,
                replyType,
                timeoutMs: this._timeoutMs,
                cancellable,
            }
        );
    }

    getState() {
        if (this._disposed) {
            return {
                available: false,
                enabled: false,
                pending: false,
            };
        }

        return {
            available: Boolean(this._available),
            enabled: Boolean(this._available && this._enabled),
            pending: this._inFlight !== 'none',
        };
    }

    toggle() {
        if (this._disposed || !this._available)
            return false;

        return this.setEnabled(!this._desiredEnabled);
    }

    setEnabled(enabled) {
        if (this._disposed || !this._available)
            return false;

        const target = Boolean(enabled);
        if (this._desiredEnabled === target && this._inFlight === 'none' && this._enabled === target)
            return true;

        this._desiredEnabled = target;
        if (this._inFlight === 'none')
            this._reconcile();
        else
            this._emit();

        return true;
    }

    _reconcile() {
        if (this._disposed || !this._available || this._inFlight !== 'none')
            return;

        if (this._desiredEnabled && !this._enabled && this._cookie === 0) {
            this._startInhibit();
            return;
        }

        if (!this._desiredEnabled && this._cookie > 0) {
            this._startUninhibit(this._cookie);
            return;
        }

        if (!this._desiredEnabled && this._enabled) {
            this._enabled = false;
            this._emit();
        }
    }

    _startInhibit() {
        const bus = this._resolveCallBus();
        const dbusCallFn = this._dbusCallFn;
        if (!bus && !dbusCallFn) {
            this._desiredEnabled = false;
            this._enabled = false;
            this._cookie = 0;
            this._emit();
            return;
        }

        const generation = ++this._generation;
        this._inFlight = 'inhibiting';
        this._emit();

        const params = new GLib.Variant('(susu)', [
            this._appId,
            0,
            this._reason,
            this._flags,
        ]);

        this._invokeDbus('Inhibit', params, '(u)', {
            bus,
            dbusCallFn,
            cancellable: this._cancellable,
        }).then(
            reply => {
                const cookie = extractCookie(reply);
                const stale =
                    this._disposed ||
                    !this._available ||
                    generation !== this._generation;

                if (stale) {
                    if (cookie > 0)
                        this._dispatchBestEffortUninhibit(cookie, {bus, dbusCallFn});
                    return;
                }

                this._inFlight = 'none';

                if (cookie <= 0) {
                    this._desiredEnabled = false;
                    this._enabled = false;
                    this._cookie = 0;
                    this._emit();
                    return;
                }

                // If user toggled OFF while Inhibit was in flight, release the cookie immediately
                if (!this._desiredEnabled) {
                    this._cookie = cookie;
                    this._enabled = false;
                    this._startUninhibit(cookie);
                    return;
                }

                this._cookie = cookie;
                this._enabled = true;
                this._emit();
            },
            () => {
                if (this._disposed || generation !== this._generation)
                    return;
                this._inFlight = 'none';
                this._desiredEnabled = false;
                this._enabled = false;
                this._cookie = 0;
                this._emit();
            }
        );
    }

    _startUninhibit(cookie) {
        const bus = this._resolveCallBus();
        const dbusCallFn = this._dbusCallFn;
        this._cookie = 0;
        this._enabled = false;

        if (!cookie || (!bus && !dbusCallFn)) {
            this._inFlight = 'none';
            this._emit();
            this._reconcile();
            return;
        }

        const generation = ++this._generation;
        this._inFlight = 'uninhibiting';
        this._emit();

        const params = new GLib.Variant('(u)', [cookie]);

        this._invokeDbus('Uninhibit', params, null, {
            bus,
            dbusCallFn,
            cancellable: this._cancellable,
        }).then(
            () => {
                if (this._disposed || generation !== this._generation)
                    return;
                this._inFlight = 'none';
                this._emit();
                this._reconcile();
            },
            () => {
                if (this._disposed || generation !== this._generation)
                    return;
                this._inFlight = 'none';
                this._emit();
                this._reconcile();
            }
        );
    }

    _dispatchBestEffortUninhibit(cookie, {bus, dbusCallFn}) {
        if (!cookie || (!bus && !dbusCallFn))
            return;

        try {
            const params = new GLib.Variant('(u)', [cookie]);
            this._invokeDbus('Uninhibit', params, null, {
                bus,
                dbusCallFn,
                cancellable: null,
            }).catch(() => {
                // Best-effort release during teardown or race cancellation
            });
        } catch {
            // Best-effort release
        }
    }

    destroy() {
        if (this._disposed)
            return;

        const activeCookie = this._cookie;
        const bus = this._resolveCallBus();
        const dbusCallFn = this._dbusCallFn;

        this._disposed = true;
        this._generation += 1;
        this._available = false;
        this._enabled = false;
        this._desiredEnabled = false;
        this._cookie = 0;
        this._inFlight = 'none';

        this._unwatchBus();

        if (this._cancellable && !this._cancellable.is_cancelled()) {
            try {
                this._cancellable.cancel();
            } catch {
                // Already cancelled
            }
        }

        if (activeCookie > 0)
            this._dispatchBestEffortUninhibit(activeCookie, {bus, dbusCallFn});

        this._bus = null;
        this._dbusCallFn = null;
        this._watchNameFn = null;
        this._unwatchNameFn = null;
        this._screenShield = null;
        this._onChange = null;
        this._tracker = null;
    }

    _emit() {
        if (this._disposed || typeof this._onChange !== 'function')
            return;

        const state = this.getState();
        const key = `${state.available ? 1 : 0}|${state.enabled ? 1 : 0}|${state.pending ? 1 : 0}`;
        if (key === this._lastEmitKey)
            return;

        this._lastEmitKey = key;
        this._onChange(state);
    }
}
