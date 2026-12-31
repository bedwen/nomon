/**
 * extensions/clip/services/clipDbusService.js
 *
 * Exports `org.nomon.Clip` at `/org/nomon/Clip` on the session bus so
 * automation, visual tests, and companion Nomon extensions (such as Nomon
 * Command) can toggle the palette, search history (read-only), and activate
 * clipboard entries cleanly.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const CLIP_DBUS_NAME = 'org.nomon.Clip';
export const CLIP_DBUS_PATH = '/org/nomon/Clip';
export const CLIP_DBUS_INTERFACE = 'org.nomon.Clip';

export const MAX_SEARCH_QUERY_LENGTH = 256;
export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 50;
export const MAX_ENTRY_ID_LENGTH = 128;
export const MAX_PREVIEW_LENGTH = 160;

// Load from bundled extension path (dist/<uuid>/lib/shared/dbusCompanionBridge.js)
// with repository-tree fallback for direct GJS unit tests.
let companionBridgeMod = null;
let companionBridgePromise = null;

function ensureCompanionBridge() {
    if (companionBridgeMod)
        return Promise.resolve(companionBridgeMod);
    if (!companionBridgePromise) {
        companionBridgePromise = import('../lib/shared/dbusCompanionBridge.js')
            .catch(() => import('../../../shared/dbusCompanionBridge.js'))
            .then(mod => {
                companionBridgeMod = mod;
                return companionBridgeMod;
            });
    }
    return companionBridgePromise;
}

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Clip">
    <method name="Toggle"/>
    <method name="Open"/>
    <method name="Close"/>
    <method name="SearchHistory">
      <arg name="query" type="s" direction="in"/>
      <arg name="limit" type="i" direction="in"/>
      <arg name="resultsJson" type="s" direction="out"/>
    </method>
    <method name="ActivateEntry">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
  </interface>
</node>
`;

/**
 * Sanitizes a raw D-Bus search query string.
 *
 * @param {unknown} query
 * @returns {string}
 */
export function sanitizeClipSearchQuery(query) {
    if (typeof query !== 'string')
        return '';
    return query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
}

/**
 * Clamps a requested history search limit into `[1, MAX_SEARCH_LIMIT]`.
 *
 * @param {unknown} limit
 * @returns {number}
 */
export function clampClipSearchLimit(limit) {
    if (typeof limit !== 'number' || !Number.isFinite(limit))
        return DEFAULT_SEARCH_LIMIT;
    const rounded = Math.floor(limit);
    if (rounded < 1)
        return 1;
    return Math.min(rounded, MAX_SEARCH_LIMIT);
}

/**
 * Projects a clipboard store entry into a safe, bounded read-only summary
 * suitable for local session D-Bus consumers.
 *
 * @param {object|null|undefined} item
 * @returns {object|null}
 */
export function projectClipDbusEntry(item) {
    if (!item || typeof item !== 'object')
        return null;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, MAX_ENTRY_ID_LENGTH) : '';
    if (!id)
        return null;

    const rawPreview = typeof item.preview === 'string' && item.preview.trim()
        ? item.preview
        : (typeof item.text === 'string' ? item.text : '');
    const preview = rawPreview.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_PREVIEW_LENGTH);

    return {
        id,
        kind: typeof item.kind === 'string' ? item.kind : 'text',
        preview,
        pinned: Boolean(item.pinned),
        colorValue: typeof item.colorValue === 'string' ? item.colorValue.slice(0, 32) : null,
        host: typeof item.host === 'string' ? item.host.slice(0, 128) : null,
        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
        urisCount: Array.isArray(item.uris) ? item.uris.length : 0,
    };
}

export class ClipDbusService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {() => void} callbacks.onToggle
     * @param {() => void} callbacks.onOpen
     * @param {() => void} callbacks.onClose
     * @param {(query: string, limit: number) => Array<object>} [callbacks.onSearchHistory]
     * @param {(id: string) => (boolean|Promise<boolean>)} [callbacks.onActivateEntry]
     * @param {boolean} [callbacks.autoExport=true]
     * @param {() => (string|null)} [callbacks.getLocalUniqueName]
     */
    constructor(tracker, {
        onToggle,
        onOpen,
        onClose,
        onSearchHistory = null,
        onActivateEntry = null,
        autoExport = true,
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    }) {
        this._tracker = tracker;
        this._onToggle = onToggle;
        this._onOpen = onOpen;
        this._onClose = onClose;
        this._onSearchHistory = typeof onSearchHistory === 'function' ? onSearchHistory : null;
        this._onActivateEntry = typeof onActivateEntry === 'function' ? onActivateEntry : null;
        this._getLocalUniqueName = typeof getLocalUniqueName === 'function'
            ? getLocalUniqueName
            : () => Gio.DBus.session?.get_unique_name?.() ?? null;
        this._dbusImpl = null;
        this._ownerId = 0;
        this._disposed = false;

        if (autoExport)
            this._export();
        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unexport();
            this._onToggle = null;
            this._onOpen = null;
            this._onClose = null;
            this._onSearchHistory = null;
            this._onActivateEntry = null;
        });
    }

    Toggle() {
        if (this._disposed)
            return;
        this._onToggle?.();
    }

    Open() {
        if (this._disposed)
            return;
        this._onOpen?.();
    }

    Close() {
        if (this._disposed)
            return;
        this._onClose?.();
    }

    _replyJson(invocation, payload) {
        try {
            invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(payload)]));
        } catch {
            // Invocation already settled
        }
    }

    _replyBool(invocation, value) {
        try {
            invocation.return_value(new GLib.Variant('(b)', [Boolean(value)]));
        } catch {
            // Invocation already settled
        }
    }

    async _checkLocalSender(invocation) {
        if (this._disposed)
            return false;
        try {
            const {isLocalSessionSender} = await ensureCompanionBridge();
            return isLocalSessionSender(invocation, this._getLocalUniqueName);
        } catch {
            return false;
        }
    }

    async SearchHistoryAsync(params, invocation) {
        if (this._disposed) {
            this._replyJson(invocation, {ok: false, reason: 'disposed', entries: []});
            return;
        }
        const authorized = await this._checkLocalSender(invocation);
        if (!authorized) {
            this._replyJson(invocation, {ok: false, reason: 'unauthorized', entries: []});
            return;
        }
        if (this._disposed || !this._onSearchHistory) {
            this._replyJson(invocation, {ok: false, reason: 'unavailable', entries: []});
            return;
        }

        const [rawQuery, rawLimit] = Array.isArray(params) ? params : ['', DEFAULT_SEARCH_LIMIT];
        const query = sanitizeClipSearchQuery(rawQuery);
        const limit = clampClipSearchLimit(rawLimit);

        try {
            const rawItems = await this._onSearchHistory(query, limit);
            const entries = Array.isArray(rawItems)
                ? rawItems.slice(0, limit).map(projectClipDbusEntry).filter(Boolean)
                : [];
            this._replyJson(invocation, {ok: true, entries});
        } catch {
            this._replyJson(invocation, {ok: false, reason: 'error', entries: []});
        }
    }

    async ActivateEntryAsync(params, invocation) {
        if (this._disposed) {
            this._replyBool(invocation, false);
            return;
        }
        const authorized = await this._checkLocalSender(invocation);
        if (!authorized) {
            this._replyBool(invocation, false);
            return;
        }
        if (this._disposed || !this._onActivateEntry) {
            this._replyBool(invocation, false);
            return;
        }

        const [rawId] = Array.isArray(params) ? params : [''];
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || id.length > MAX_ENTRY_ID_LENGTH) {
            this._replyBool(invocation, false);
            return;
        }

        try {
            const ok = await this._onActivateEntry(id);
            this._replyBool(invocation, Boolean(ok));
        } catch {
            this._replyBool(invocation, false);
        }
    }

    _export() {
        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this);
            this._dbusImpl.export(Gio.DBus.session, CLIP_DBUS_PATH);
            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                CLIP_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch (err) {
            console.error('[Nomon Clip] Failed to export D-Bus service:', err);
        }
    }

    _unexport() {
        if (this._ownerId) {
            try {
                Gio.bus_unown_name(this._ownerId);
            } catch {
                // Already unowned
            }
            this._ownerId = 0;
        }
        if (this._dbusImpl) {
            try {
                this._dbusImpl.unexport();
            } catch {
                // Already unexported
            }
            this._dbusImpl = null;
        }
    }
}
