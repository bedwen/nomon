/**
 * extensions/inset/services/insetDbusService.js
 *
 * Hardened local session D-Bus service exporting `org.nomon.Inset` at
 * `/org/nomon/Inset` for opt-in cross-extension layout synergy (e.g.
 * Focus Layout Mode).
 *
 * Security invariants:
 * - Verifies `invocation.get_sender()` matches the local GNOME Shell unique
 *   bus name before executing mutating methods (`ApplyProfile`,
 *   `RestorePreviousProfile`).
 * - Validates profile IDs strictly against an explicit allowlist of built-in
 *   layout profiles.
 * - Rate-limits mutations and cleans up deterministically via ResourceTracker.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    BUILT_IN_WORKSPACE_PROFILES,
    findProfileById,
    sanitizeProfileId,
} from '../logic/workspaceProfileLogic.js';

export const INSET_DBUS_NAME = 'org.nomon.Inset';
export const INSET_DBUS_PATH = '/org/nomon/Inset';
export const INSET_DBUS_INTERFACE = 'org.nomon.Inset';

const DEFAULT_MAX_MUTATIONS_PER_WINDOW = 16;
const DEFAULT_RATE_WINDOW_MS = 1000;

export const INSET_FOCUS_PROFILES = Object.freeze({
    zen: Object.freeze({
        id: 'zen',
        insetEnabled: true,
        autoTile: true,
        smartGaps: true,
    }),
    coding: Object.freeze({
        id: 'coding',
        insetEnabled: true,
        autoTile: true,
        smartGaps: false,
    }),
    freeform: Object.freeze({
        id: 'freeform',
        insetEnabled: true,
        autoTile: false,
    }),
    'edge-to-edge': Object.freeze({
        id: 'edge-to-edge',
        insetEnabled: false,
        autoTile: true,
        smartGaps: true,
    }),
});

/**
 * Validates and resolves a requested Inset profile ID against built-in Focus
 * compatibility profiles, built-in workspace profiles, and optional custom
 * user profiles.
 *
 * @param {unknown} rawProfileId
 * @param {object[]|null} [customProfiles=null]
 * @returns {object|null}
 */
export function resolveInsetProfile(rawProfileId, customProfiles = null) {
    const id = sanitizeProfileId(rawProfileId);
    if (!id)
        return null;
    if (Object.prototype.hasOwnProperty.call(INSET_FOCUS_PROFILES, id))
        return INSET_FOCUS_PROFILES[id];

    const pool = Array.isArray(customProfiles) && customProfiles.length > 0
        ? customProfiles
        : BUILT_IN_WORKSPACE_PROFILES;
    return findProfileById(id, pool);
}

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Inset">
    <method name="ApplyProfile">
      <arg name="profileId" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="RestorePreviousProfile">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <signal name="StateChanged">
      <arg name="stateJson" type="s"/>
    </signal>
  </interface>
</node>
`;

export class InsetDbusService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} config
     * @param {() => object} config.getState
     * @param {(profileId: string, profile: object) => boolean} config.onApplyProfile
     * @param {() => boolean} config.onRestorePreviousProfile
     * @param {() => object[]} [config.getProfiles]
     * @param {() => Record<string, string>} [config.getBindings]
     * @param {object|null} [config.exported=null]
     * @param {boolean} [config.autoExport=true]
     * @param {number} [config.maxMutationsPerWindow=DEFAULT_MAX_MUTATIONS_PER_WINDOW]
     * @param {number} [config.rateWindowMs=DEFAULT_RATE_WINDOW_MS]
     * @param {() => number} [config.nowMs]
     * @param {() => (string|null)} [config.getLocalUniqueName]
     */
    constructor(tracker, {
        getState,
        onApplyProfile,
        onRestorePreviousProfile,
        getProfiles = () => [],
        getBindings = () => ({}),
        exported = null,
        autoExport = true,
        maxMutationsPerWindow = DEFAULT_MAX_MUTATIONS_PER_WINDOW,
        rateWindowMs = DEFAULT_RATE_WINDOW_MS,
        nowMs = () => GLib.get_monotonic_time() / 1000,
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    } = {}) {
        this._tracker = tracker;
        this._getState = getState;
        this._onApplyProfile = onApplyProfile;
        this._onRestorePreviousProfile = onRestorePreviousProfile;
        this._getProfiles = typeof getProfiles === 'function' ? getProfiles : () => [];
        this._getBindings = typeof getBindings === 'function' ? getBindings : () => ({});
        this._exported = exported;
        this._ownerId = 0;
        this._lastEmittedJson = null;
        this._maxMutationsPerWindow = Number.isInteger(maxMutationsPerWindow) && maxMutationsPerWindow > 0
            ? maxMutationsPerWindow
            : DEFAULT_MAX_MUTATIONS_PER_WINDOW;
        this._rateWindowMs = Number.isFinite(rateWindowMs) && rateWindowMs > 0
            ? rateWindowMs
            : DEFAULT_RATE_WINDOW_MS;
        this._nowMs = typeof nowMs === 'function' ? nowMs : () => GLib.get_monotonic_time() / 1000;
        this._getLocalUniqueName = typeof getLocalUniqueName === 'function'
            ? getLocalUniqueName
            : () => Gio.DBus.session?.get_unique_name?.() ?? null;
        this._mutationTimestamps = [];
        this._impl = this._createDbusImpl();
        this._disposed = false;

        if (!this._exported && autoExport)
            this._export();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._lastEmittedJson = null;
            this._mutationTimestamps = [];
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
            this._getState = null;
            this._onApplyProfile = null;
            this._onRestorePreviousProfile = null;
            this._getProfiles = null;
            this._getBindings = null;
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

    _buildStateObject() {
        const raw = this._getState?.() ?? {};
        const profiles = this._getProfiles?.() ?? [];
        const bindings = this._getBindings?.() ?? {};
        const availableSet = new Set([
            ...Object.keys(INSET_FOCUS_PROFILES),
            ...BUILT_IN_WORKSPACE_PROFILES.map(p => p.id),
            ...profiles.map(p => p?.id).filter(Boolean),
        ]);
        return {
            available: true,
            activeProfile: typeof raw.activeProfile === 'string' ? raw.activeProfile : null,
            previousProfileActive: Boolean(raw.previousProfileActive),
            insetEnabled: Boolean(raw.insetEnabled),
            autoTile: Boolean(raw.autoTile),
            smartGaps: Boolean(raw.smartGaps),
            availableProfiles: Array.from(availableSet),
            workspaceProfiles: profiles,
            workspaceBindings: bindings,
        };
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
            ApplyProfileAsync: ([profileId], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                if (!this._consumeMutationSlot()) {
                    this._replyBool(invocation, false);
                    return;
                }
                const profile = resolveInsetProfile(profileId, this._getProfiles?.() ?? null);
                if (!profile) {
                    this._replyBool(invocation, false);
                    return;
                }
                let ok = false;
                try {
                    ok = Boolean(this._onApplyProfile?.(profile.id, profile));
                } catch {
                    ok = false;
                }
                this._replyBool(invocation, ok);
                if (ok)
                    this.emitStateChanged();
            },
            RestorePreviousProfileAsync: (_params, invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                if (!this._consumeMutationSlot()) {
                    this._replyBool(invocation, false);
                    return;
                }
                let ok = false;
                try {
                    ok = Boolean(this._onRestorePreviousProfile?.());
                } catch {
                    ok = false;
                }
                this._replyBool(invocation, ok);
                if (ok)
                    this.emitStateChanged();
            },
        };
    }

    _export() {
        try {
            this._exported = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this._impl);
            this._exported.export(Gio.DBus.session, INSET_DBUS_PATH);

            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                INSET_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch {
            // Session bus unavailable (e.g. isolated unit test)
        }
    }

    emitStateChanged() {
        if (this._disposed || !this._exported)
            return false;

        let json;
        try {
            json = JSON.stringify(this._buildStateObject());
        } catch {
            return false;
        }
        if (json === this._lastEmittedJson)
            return false;

        try {
            this._exported.emit_signal(
                'StateChanged',
                new GLib.Variant('(s)', [json])
            );
            this._lastEmittedJson = json;
            return true;
        } catch {
            return false;
        }
    }
}
