/**
 * extensions/file/services/dbusTriggerService.js
 *
 * Exports the session D-Bus service `org.nomon.File` at `/org/nomon/File`
 * so the optional file manager helper script (and visual tests) can open the
 * radial wheel directly at the cursor without touching the clipboard.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DBUS_NAME = 'org.nomon.File';
const DBUS_PATH = '/org/nomon/File';

export const MAX_DBUS_URIS = 64;
export const MAX_DBUS_URI_LENGTH = 4096;
export const MAX_DBUS_OPTIONS_LENGTH = 4096;
export const OPEN_FOR_URIS_COOLDOWN_MS = 250;

/**
 * Safely parses JSON options passed to `OpenForUrisWithOptions`.
 * Returns only explicitly allowlisted boolean options.
 *
 * @param {unknown} rawOptionsJson
 * @returns {{stageBackToShelf: boolean}}
 */
export function parseOpenForUrisOptions(rawOptionsJson) {
    if (typeof rawOptionsJson !== 'string')
        return {stageBackToShelf: false};
    const trimmed = rawOptionsJson.trim();
    if (!trimmed || trimmed.length > MAX_DBUS_OPTIONS_LENGTH)
        return {stageBackToShelf: false};
    try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            return {stageBackToShelf: false};
        return {
            stageBackToShelf: parsed.stageBackToShelf === true,
        };
    } catch {
        return {stageBackToShelf: false};
    }
}

/**
 * Validates and caps an incoming D-Bus URI array from `OpenForUris`.
 * Inspects at most `MAX_DBUS_URIS` entries and retains only non-empty strings
 * within `MAX_DBUS_URI_LENGTH`.
 *
 * @param {unknown} uris
 * @returns {string[]}
 */
export function sanitizeDbusUris(uris) {
    if (!Array.isArray(uris))
        return [];

    const limit = Math.min(uris.length, MAX_DBUS_URIS);
    const valid = [];
    for (let i = 0; i < limit; i++) {
        const entry = uris[i];
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (!trimmed || trimmed.length > MAX_DBUS_URI_LENGTH)
            continue;
        valid.push(trimmed);
    }
    return valid;
}

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.File">
    <method name="OpenForUris">
      <arg type="as" direction="in" name="uris"/>
    </method>
    <method name="OpenForUrisWithOptions">
      <arg type="as" direction="in" name="uris"/>
      <arg type="s" direction="in" name="optionsJson"/>
    </method>
    <method name="OpenForUrisWithStatus">
      <arg type="as" direction="in" name="uris"/>
      <arg type="s" direction="out" name="resultJson"/>
    </method>
    <method name="Close"/>
  </interface>
</node>
`;

export class DbusTriggerService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(uris: string[], options?: {stageBackToShelf?: boolean}) => void} callbacks.onOpenForUris
     * @param {() => void} callbacks.onClose
     * @param {boolean} [callbacks.autoExport=true]
     * @param {number} [callbacks.cooldownMs=OPEN_FOR_URIS_COOLDOWN_MS]
     * @param {() => number} [callbacks.nowFn]
     * @param {() => (string|null)} [callbacks.getLocalUniqueName]
     */
    constructor(tracker, {
        onOpenForUris,
        onClose,
        autoExport = true,
        cooldownMs = OPEN_FOR_URIS_COOLDOWN_MS,
        nowFn = () => Math.floor(GLib.get_monotonic_time() / 1000),
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    }) {
        this._tracker = tracker;
        this._onOpenForUris = onOpenForUris;
        this._onClose = onClose;
        this._cooldownMs = Number.isFinite(cooldownMs) && cooldownMs >= 0
            ? cooldownMs
            : OPEN_FOR_URIS_COOLDOWN_MS;
        this._nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
        this._getLocalUniqueName = typeof getLocalUniqueName === 'function'
            ? getLocalUniqueName
            : () => Gio.DBus.session?.get_unique_name?.() ?? null;
        this._lastOpenAtMs = -Infinity;
        this._dbusImpl = null;
        this._ownerId = 0;

        if (autoExport)
            this._export();
        this._tracker.addCleanup(() => this._unexport());
    }

    _isLocalShellSender(invocation) {
        if (!invocation || typeof invocation.get_sender !== 'function')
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

    _dispatchOpenForUris(uris, options) {
        const now = typeof this._nowFn === 'function'
            ? this._nowFn()
            : Math.floor(GLib.get_monotonic_time() / 1000);
        const cooldownMs = typeof this._cooldownMs === 'number'
            ? this._cooldownMs
            : OPEN_FOR_URIS_COOLDOWN_MS;
        const lastOpenAtMs = typeof this._lastOpenAtMs === 'number'
            ? this._lastOpenAtMs
            : -Infinity;
        if (cooldownMs > 0 && (now - lastOpenAtMs) < cooldownMs)
            return;
        const safeUris = sanitizeDbusUris(uris);
        if (safeUris.length === 0)
            return;
        this._lastOpenAtMs = now;
        this._onOpenForUris?.(safeUris, options);
    }

    OpenForUris(uris) {
        this._dispatchOpenForUris(uris, {stageBackToShelf: false});
    }

    OpenForUrisWithOptions(uris, optionsJson) {
        const options = parseOpenForUrisOptions(optionsJson);
        this._dispatchOpenForUris(uris, options);
    }

    OpenForUrisWithOptionsAsync([uris, optionsJson], invocation) {
        const parsed = parseOpenForUrisOptions(optionsJson);
        const options = {
            stageBackToShelf: parsed.stageBackToShelf && this._isLocalShellSender(invocation),
        };
        this._dispatchOpenForUris(uris, options);
        try {
            invocation?.return_value?.(null);
        } catch {
            // Invocation already settled
        }
    }

    OpenForUrisWithStatusAsync([uris], invocation) {
        const settle = payload => {
            try {
                const json = JSON.stringify(payload);
                invocation?.return_value?.(new GLib.Variant('(s)', [json]));
            } catch {
                // Invocation already settled
            }
        };

        const now = typeof this._nowFn === 'function'
            ? this._nowFn()
            : Math.floor(GLib.get_monotonic_time() / 1000);
        const cooldownMs = typeof this._cooldownMs === 'number'
            ? this._cooldownMs
            : OPEN_FOR_URIS_COOLDOWN_MS;
        const lastOpenAtMs = typeof this._lastOpenAtMs === 'number'
            ? this._lastOpenAtMs
            : -Infinity;
        if (cooldownMs > 0 && (now - lastOpenAtMs) < cooldownMs) {
            settle({ok: false, reason: 'cooldown'});
            return;
        }

        const safeUris = sanitizeDbusUris(uris);
        if (safeUris.length === 0) {
            settle({ok: false, reason: 'no-files'});
            return;
        }

        this._lastOpenAtMs = now;
        Promise.resolve(this._onOpenForUris?.(safeUris, {
            stageBackToShelf: false,
            suppressEmptyNotification: true,
        }))
            .then(result => {
                if (result && typeof result === 'object' && typeof result.ok === 'boolean') {
                    settle({
                        ok: result.ok,
                        reason: typeof result.reason === 'string' ? result.reason : '',
                    });
                } else {
                    settle({ok: true, reason: ''});
                }
            })
            .catch(() => {
                settle({ok: false, reason: 'file-unavailable'});
            });
    }

    Close() {
        this._onClose?.();
    }

    _export() {
        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this);
            this._dbusImpl.export(Gio.DBus.session, DBUS_PATH);
            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch (err) {
            console.error('[Nomon File] Failed to export D-Bus service:', err);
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
