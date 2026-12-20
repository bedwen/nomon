/**
 * extensions/file/services/dbusTriggerService.js
 *
 * Exports the session D-Bus service `org.nomon.File` at `/org/nomon/File`
 * so the optional file manager helper script (and visual tests) can open the
 * radial wheel directly at the cursor without touching the clipboard.
 */

import Gio from 'gi://Gio';

const DBUS_NAME = 'org.nomon.File';
const DBUS_PATH = '/org/nomon/File';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.File">
    <method name="OpenForUris">
      <arg type="as" direction="in" name="uris"/>
    </method>
    <method name="Close"/>
  </interface>
</node>
`;

export class DbusTriggerService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(uris: string[]) => void} callbacks.onOpenForUris
     * @param {() => void} callbacks.onClose
     */
    constructor(tracker, {onOpenForUris, onClose}) {
        this._tracker = tracker;
        this._onOpenForUris = onOpenForUris;
        this._onClose = onClose;
        this._dbusImpl = null;
        this._ownerId = 0;

        this._export();
        this._tracker.addCleanup(() => this._unexport());
    }

    OpenForUris(uris) {
        if (!Array.isArray(uris))
            return;
        this._onOpenForUris?.(uris);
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
