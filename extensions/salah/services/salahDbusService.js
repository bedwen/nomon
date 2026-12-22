/**
 * extensions/salah/services/salahDbusService.js
 *
 * Exports `org.nomon.Salah` at `/org/nomon/Salah` on the session bus so
 * Nomon Island (optional) can display the fixed daily prayer times and Hijri
 * calendar card without coupling to extensions/salah/ internals.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {serializeIfChanged} from '../logic/salahStateLogic.js';

export const SALAH_DBUS_NAME = 'org.nomon.Salah';
export const SALAH_DBUS_PATH = '/org/nomon/Salah';
export const SALAH_DBUS_INTERFACE = 'org.nomon.Salah';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Salah">
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <method name="OpenPreferences">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <signal name="StateChanged">
      <arg name="stateJson" type="s"/>
    </signal>
  </interface>
</node>
`;

export class SalahDbusService {
    constructor(tracker, {getState, onOpenPreferences, exported = null, autoExport = true} = {}) {
        this._tracker = tracker;
        this._getState = getState;
        this._onOpenPreferences = onOpenPreferences;
        this._exported = exported;
        this._ownerId = 0;
        this._lastEmittedJson = null;
        this._disposed = false;

        if (!this._exported && autoExport)
            this._export();

        this._tracker.addCleanup(() => {
            this._disposed = true;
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
            this._getState = null;
            this._onOpenPreferences = null;
        });
    }

    _export() {
        try {
            const impl = {
                GetState: () => JSON.stringify(this._getState?.() ?? {}),
                OpenPreferences: () => {
                    try {
                        this._onOpenPreferences?.();
                        return true;
                    } catch {
                        return false;
                    }
                },
            };

            this._exported = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, impl);
            this._exported.export(Gio.DBus.session, SALAH_DBUS_PATH);

            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                SALAH_DBUS_NAME,
                Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch {
            // Session bus unavailable (e.g., isolated unit test)
        }
    }

    emitStateChanged(state) {
        if (this._disposed || !this._exported)
            return false;

        const {changed, json} = serializeIfChanged(this._lastEmittedJson, state);
        if (!changed)
            return false;

        try {
            this._exported.emit_signal(
                'StateChanged',
                new GLib.Variant('(s)', [json])
            );
            this._lastEmittedJson = json;
            return true;
        } catch {
            // Ignore emit errors during teardown
            return false;
        }
    }
}
