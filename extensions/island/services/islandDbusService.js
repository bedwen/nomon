/**
 * extensions/island/services/islandDbusService.js
 *
 * Hardened local session D-Bus service exporting `org.nomon.Island` at
 * `/org/nomon/Island` for local Live Activity progress capsules.
 *
 * Security & lifecycle invariants:
 * - Verifies `invocation.get_sender()` matches the local GNOME Shell unique
 *   bus name before executing mutating methods (`SetActivity`, `ClearActivity`).
 * - Rejects oversized payloads, sanitizes fields via LiveActivityStore, enforces
 *   bounded active capacity and sliding-window rate limiting.
 * - Schedules a single coalesced TTL expiration timer tracked via
 *   ResourceTracker so stale activities never remain stuck.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    LiveActivityStore,
    MAX_ACTIVE_ACTIVITIES,
    MAX_PAYLOAD_BYTES,
} from '../logic/liveActivityLogic.js';

export const ISLAND_DBUS_NAME = 'org.nomon.Island';
export const ISLAND_DBUS_PATH = '/org/nomon/Island';
export const ISLAND_DBUS_INTERFACE = 'org.nomon.Island';

const DEFAULT_MAX_MUTATIONS_PER_WINDOW = 32;
const DEFAULT_RATE_WINDOW_MS = 1000;

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Island">
    <method name="SetActivity">
      <arg name="payloadJson" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="ClearActivity">
      <arg name="activityId" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <signal name="ActivityChanged">
      <arg name="stateJson" type="s"/>
    </signal>
  </interface>
</node>
`;

export class IslandDbusService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} [options]
     * @param {(active: object|null, snapshot: object) => void} [options.onActivityChanged]
     * @param {object|null} [options.exported=null]
     * @param {boolean} [options.autoExport=true]
     * @param {number} [options.maxActivities=MAX_ACTIVE_ACTIVITIES]
     * @param {number} [options.maxMutationsPerWindow=DEFAULT_MAX_MUTATIONS_PER_WINDOW]
     * @param {number} [options.rateWindowMs=DEFAULT_RATE_WINDOW_MS]
     * @param {() => number} [options.nowMs]
     * @param {() => (string|null)} [options.getLocalUniqueName]
     */
    constructor(tracker, {
        onActivityChanged = null,
        exported = null,
        autoExport = true,
        maxActivities = MAX_ACTIVE_ACTIVITIES,
        maxMutationsPerWindow = DEFAULT_MAX_MUTATIONS_PER_WINDOW,
        rateWindowMs = DEFAULT_RATE_WINDOW_MS,
        nowMs = () => GLib.get_monotonic_time() / 1000,
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    } = {}) {
        this._tracker = tracker;
        this._onActivityChanged = typeof onActivityChanged === 'function' ? onActivityChanged : null;
        this._exported = exported;
        this._ownerId = 0;
        this._expiryTimerId = 0;
        this._lastEmittedJson = null;
        this._nowMs = typeof nowMs === 'function' ? nowMs : () => GLib.get_monotonic_time() / 1000;
        this._getLocalUniqueName = typeof getLocalUniqueName === 'function'
            ? getLocalUniqueName
            : () => Gio.DBus.session?.get_unique_name?.() ?? null;
        this._maxMutationsPerWindow = Number.isInteger(maxMutationsPerWindow) && maxMutationsPerWindow > 0
            ? maxMutationsPerWindow
            : DEFAULT_MAX_MUTATIONS_PER_WINDOW;
        this._rateWindowMs = Number.isFinite(rateWindowMs) && rateWindowMs > 0
            ? rateWindowMs
            : DEFAULT_RATE_WINDOW_MS;
        this._mutationTimestamps = [];
        this._store = new LiveActivityStore({
            maxActivities,
            nowMs: this._nowMs,
        });
        this._impl = this._createDbusImpl();
        this._disposed = false;

        if (!this._exported && autoExport)
            this._export();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._cancelExpiryTimer();
            this._store.clearAll();
            this._mutationTimestamps = [];
            this._lastEmittedJson = null;
            if (this._ownerId) {
                try {
                    Gio.bus_unown_name(this._ownerId);
                } catch {
                    // Already unowned
                }
                this._ownerId = 0;
            }
            if (this._exported) {
                try {
                    this._exported.unexport?.();
                } catch {
                    // Already unexported
                }
                this._exported = null;
            }
            this._onActivityChanged = null;
        });
    }

    _replyBool(invocation, value) {
        try {
            invocation?.return_value?.(new GLib.Variant('(b)', [Boolean(value)]));
        } catch {
            // Invocation already settled
        }
    }

    _isLocalShellSender(invocation) {
        if (this._disposed || !invocation || typeof invocation.get_sender !== 'function')
            return false;

        let localUniqueName = null;
        try {
            localUniqueName = this._getLocalUniqueName?.() ?? null;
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

    _consumeMutationSlot() {
        if (this._disposed)
            return false;
        const now = this._nowMs();
        const cutoff = now - this._rateWindowMs;
        while (this._mutationTimestamps.length > 0 && this._mutationTimestamps[0] <= cutoff)
            this._mutationTimestamps.shift();
        if (this._mutationTimestamps.length >= this._maxMutationsPerWindow)
            return false;
        this._mutationTimestamps.push(now);
        return true;
    }

    _cancelExpiryTimer() {
        if (this._expiryTimerId) {
            this._tracker?.removeSource?.(this._expiryTimerId);
            this._expiryTimerId = 0;
        }
    }

    _scheduleNextExpiry() {
        this._cancelExpiryTimer();
        if (this._disposed)
            return;

        const nextMs = this._store.getNextExpiryMs(this._nowMs());
        if (nextMs === null)
            return;

        const delayMs = Math.max(50, Math.min(nextMs, 300_000));
        this._expiryTimerId = this._tracker.timeout(delayMs, () => {
            this._expiryTimerId = 0;
            if (this._disposed)
                return false;
            this.pruneExpired();
            return false;
        });
    }

    _buildStateObject() {
        const snapshot = this._store.getSnapshot(this._nowMs());
        return {
            available: true,
            count: snapshot.count,
            active: snapshot.active,
            items: snapshot.items,
        };
    }

    _notifyChanged(snapshot) {
        if (this._disposed)
            return;

        try {
            this._onActivityChanged?.(snapshot.active, snapshot);
        } catch {
            // Keep service resilient to UI callback errors
        }

        if (!this._exported)
            return;

        let json;
        try {
            json = JSON.stringify({
                available: true,
                count: snapshot.count,
                active: snapshot.active,
                items: snapshot.items,
            });
        } catch {
            return;
        }

        if (json === this._lastEmittedJson)
            return;

        try {
            this._exported.emit_signal(
                'ActivityChanged',
                new GLib.Variant('(s)', [json])
            );
            this._lastEmittedJson = json;
        } catch {
            // Signal emit best-effort
        }
    }

    setActivity(rawPayload) {
        if (this._disposed)
            return false;
        if (typeof rawPayload === 'string' && rawPayload.length > MAX_PAYLOAD_BYTES)
            return false;

        const result = this._store.upsert(rawPayload, this._nowMs());
        if (!result.ok)
            return false;

        this._scheduleNextExpiry();
        const snapshot = this._store.getSnapshot(this._nowMs());
        this._notifyChanged(snapshot);
        return true;
    }

    clearActivity(rawId) {
        if (this._disposed)
            return false;

        const result = this._store.clear(rawId, this._nowMs());
        if (!result.ok)
            return false;

        this._scheduleNextExpiry();
        if (result.changed)
            this._notifyChanged(this._store.getSnapshot(this._nowMs()));
        return true;
    }

    pruneExpired() {
        if (this._disposed)
            return {removedIds: [], count: 0};

        const result = this._store.pruneExpired(this._nowMs());
        this._scheduleNextExpiry();
        if (result.changed)
            this._notifyChanged(this._store.getSnapshot(this._nowMs()));
        return {
            removedIds: result.removedIds,
            count: result.count,
        };
    }

    getState() {
        if (this._disposed)
            return {available: false, count: 0, active: null, items: []};
        return this._buildStateObject();
    }

    _createDbusImpl() {
        return {
            GetState: () => {
                try {
                    return JSON.stringify(this._buildStateObject());
                } catch {
                    return '{}';
                }
            },
            SetActivityAsync: ([payloadJson], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                if (!this._consumeMutationSlot()) {
                    this._replyBool(invocation, false);
                    return;
                }
                this._replyBool(invocation, this.setActivity(payloadJson));
            },
            ClearActivityAsync: ([activityId], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                if (!this._consumeMutationSlot()) {
                    this._replyBool(invocation, false);
                    return;
                }
                this._replyBool(invocation, this.clearActivity(activityId));
            },
        };
    }

    _export() {
        try {
            this._exported = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this._impl);
            this._exported.export(Gio.DBus.session, ISLAND_DBUS_PATH);

            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                ISLAND_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch {
            // Session bus unavailable (e.g. isolated unit test)
        }
    }
}
