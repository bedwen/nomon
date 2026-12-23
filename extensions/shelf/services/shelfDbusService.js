/**
 * extensions/shelf/services/shelfDbusService.js
 *
 * Exports `org.nomon.Shelf` at `/org/nomon/Shelf` on the Session D-Bus so
 * Nomon Island (optional) and tests can read and manipulate shelf slots
 * without any cross-extension imports.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {serializeStateIfChanged} from '../logic/shelfStoreLogic.js';

export const SHELF_DBUS_NAME = 'org.nomon.Shelf';
export const SHELF_DBUS_PATH = '/org/nomon/Shelf';
export const SHELF_DBUS_INTERFACE = 'org.nomon.Shelf';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Shelf">
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <method name="AddFileUri">
      <arg name="uri" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="AddText">
      <arg name="text" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="AddImageBase64">
      <arg name="mimeType" type="s" direction="in"/>
      <arg name="base64Data" type="s" direction="in"/>
      <arg name="label" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="RemoveItem">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="TogglePin">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Clear">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="ActivateItem">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="RefreshFileStatus">
      <arg name="ok" type="b" direction="out"/>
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

export class ShelfDbusService {
    constructor(tracker, {
        getState,
        onAddFileUri,
        onAddText,
        onAddImageBase64,
        onRemoveItem,
        onTogglePin,
        onClear,
        onActivateItem,
        onRefreshFileStatus,
        onOpenPreferences,
        exported = null,
        autoExport = true,
    } = {}) {
        this._tracker = tracker;
        this._getState = getState;
        this._onAddFileUri = onAddFileUri;
        this._onAddText = onAddText;
        this._onAddImageBase64 = onAddImageBase64;
        this._onRemoveItem = onRemoveItem;
        this._onTogglePin = onTogglePin;
        this._onClear = onClear;
        this._onActivateItem = onActivateItem;
        this._onRefreshFileStatus = onRefreshFileStatus;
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
            this._onAddFileUri = null;
            this._onAddText = null;
            this._onAddImageBase64 = null;
            this._onRemoveItem = null;
            this._onTogglePin = null;
            this._onClear = null;
            this._onActivateItem = null;
            this._onRefreshFileStatus = null;
            this._onOpenPreferences = null;
        });
    }

    _replyJson(invocation, result) {
        try {
            invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(result ?? {ok: false})]));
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

    _export() {
        try {
            const impl = {
                GetState: () => {
                    try {
                        return JSON.stringify(this._getState?.() ?? {});
                    } catch {
                        return '{}';
                    }
                },
                AddFileUriAsync: ([uri, slotIndex], invocation) => {
                    Promise.resolve()
                        .then(() => this._onAddFileUri?.(uri, slotIndex))
                        .then(res => this._replyJson(invocation, res))
                        .catch(() => this._replyJson(invocation, {ok: false, reason: 'error'}));
                },
                AddText: (text, slotIndex) => {
                    try {
                        return JSON.stringify(this._onAddText?.(text, slotIndex) ?? {ok: false});
                    } catch {
                        return JSON.stringify({ok: false, reason: 'error'});
                    }
                },
                AddImageBase64Async: ([mimeType, base64Data, label, slotIndex], invocation) => {
                    Promise.resolve()
                        .then(() => this._onAddImageBase64?.(mimeType, base64Data, label, slotIndex))
                        .then(res => this._replyJson(invocation, res))
                        .catch(() => this._replyJson(invocation, {ok: false, reason: 'error'}));
                },
                RemoveItem: id => {
                    try {
                        return Boolean(this._onRemoveItem?.(id));
                    } catch {
                        return false;
                    }
                },
                TogglePin: id => {
                    try {
                        return Boolean(this._onTogglePin?.(id));
                    } catch {
                        return false;
                    }
                },
                Clear: () => {
                    try {
                        return Boolean(this._onClear?.());
                    } catch {
                        return false;
                    }
                },
                ActivateItemAsync: ([id], invocation) => {
                    Promise.resolve()
                        .then(() => this._onActivateItem?.(id))
                        .then(ok => this._replyBool(invocation, ok))
                        .catch(() => this._replyBool(invocation, false));
                },
                RefreshFileStatusAsync: (_params, invocation) => {
                    Promise.resolve()
                        .then(() => this._onRefreshFileStatus?.())
                        .then(ok => this._replyBool(invocation, ok))
                        .catch(() => this._replyBool(invocation, false));
                },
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
            this._exported.export(Gio.DBus.session, SHELF_DBUS_PATH);

            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                SHELF_DBUS_NAME,
                Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch {
            // Session bus unavailable (e.g. isolated unit test)
        }
    }

    emitStateChanged(state) {
        if (this._disposed || !this._exported)
            return false;

        const {changed, json} = serializeStateIfChanged(this._lastEmittedJson, state);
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
            return false;
        }
    }
}
