/**
 * extensions/clip/services/clipDbusService.js
 *
 * Exports `org.nomon.Clip` at `/org/nomon/Clip` on the session bus so
 * automation, visual tests, and future Nomon extensions can toggle the
 * clipboard palette cleanly.
 */

import Gio from 'gi://Gio';

const DBUS_NAME = 'org.nomon.Clip';
const DBUS_PATH = '/org/nomon/Clip';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Clip">
    <method name="Toggle"/>
    <method name="Open"/>
    <method name="Close"/>
  </interface>
</node>
`;

export class ClipDbusService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {() => void} callbacks.onToggle
     * @param {() => void} callbacks.onOpen
     * @param {() => void} callbacks.onClose
     */
    constructor(tracker, {onToggle, onOpen, onClose}) {
        this._tracker = tracker;
        this._onToggle = onToggle;
        this._onOpen = onOpen;
        this._onClose = onClose;
        this._dbusImpl = null;
        this._ownerId = 0;

        this._export();
        this._tracker.addCleanup(() => this._unexport());
    }

    Toggle() {
        this._onToggle?.();
    }

    Open() {
        this._onOpen?.();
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
