/**
 * extensions/command/services/commandDbusService.js
 *
 * Exports `org.nomon.Command` at `/org/nomon/Command` on the session bus so
 * automation and visual tests can toggle, open, or close the command palette.
 */

import Gio from 'gi://Gio';

export const COMMAND_DBUS_NAME = 'org.nomon.Command';
export const COMMAND_DBUS_PATH = '/org/nomon/Command';
export const COMMAND_DBUS_INTERFACE = 'org.nomon.Command';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Command">
    <method name="Toggle"/>
    <method name="Open"/>
    <method name="Close"/>
  </interface>
</node>
`;

export class CommandDbusService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {() => void} callbacks.onToggle
     * @param {() => void} callbacks.onOpen
     * @param {() => void} callbacks.onClose
     * @param {boolean} [callbacks.autoExport=true]
     */
    constructor(tracker, {onToggle, onOpen, onClose, autoExport = true}) {
        this._tracker = tracker;
        this._onToggle = onToggle;
        this._onOpen = onOpen;
        this._onClose = onClose;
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
        });
    }

    Toggle() {
        if (!this._disposed)
            this._onToggle?.();
    }

    Open() {
        if (!this._disposed)
            this._onOpen?.();
    }

    Close() {
        if (!this._disposed)
            this._onClose?.();
    }

    _export() {
        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this);
            this._dbusImpl.export(Gio.DBus.session, COMMAND_DBUS_PATH);
            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                COMMAND_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch (err) {
            console.error('[Nomon Command] Failed to export D-Bus service:', err);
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
