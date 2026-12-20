/**
 * extensions/focus/services/focusDbusService.js
 *
 * Exports `org.nomon.Focus` at `/org/nomon/Focus` on the session bus so the
 * standalone Focus app, Nomon Island (optional), CLI, and visual tests can
 * synchronize and control the timer without tight coupling.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Focus">
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <method name="Start">
      <arg name="tag" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Pause">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Toggle">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Stop">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Skip">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="SetTag">
      <arg name="tag" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="SetPhase">
      <arg name="phase" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="OpenApp">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="ReportHostAnchor">
      <arg name="x" type="i" direction="in"/>
      <arg name="y" type="i" direction="in"/>
      <arg name="width" type="i" direction="in"/>
      <arg name="height" type="i" direction="in"/>
      <arg name="visible" type="b" direction="in"/>
      <arg name="expanded" type="b" direction="in"/>
    </method>
    <signal name="StateChanged">
      <arg name="stateJson" type="s"/>
    </signal>
    <signal name="SessionCompleted">
      <arg name="sessionJson" type="s"/>
    </signal>
  </interface>
</node>
`;

export class FocusDbusService {
    constructor(tracker, {
        getState,
        onStart,
        onPause,
        onToggle,
        onStop,
        onSkip,
        onSetTag,
        onSetPhase,
        onOpenApp,
        onHostAnchor,
    }) {
        this._tracker = tracker;
        this._getState = getState;
        this._onStart = onStart;
        this._onPause = onPause;
        this._onToggle = onToggle;
        this._onStop = onStop;
        this._onSkip = onSkip;
        this._onSetTag = onSetTag;
        this._onSetPhase = onSetPhase;
        this._onOpenApp = onOpenApp;
        this._onHostAnchor = onHostAnchor;
        this._dbusImpl = null;
        this._ownerId = 0;

        this._export();
        this._tracker.addCleanup(() => this._unexport());
    }

    GetState() {
        try {
            return JSON.stringify(this._getState?.() ?? {});
        } catch {
            return '{}';
        }
    }

    Start(tag) {
        return Boolean(this._onStart?.(tag));
    }

    Pause() {
        return Boolean(this._onPause?.());
    }

    Toggle() {
        return Boolean(this._onToggle?.());
    }

    Stop() {
        return Boolean(this._onStop?.());
    }

    Skip() {
        return Boolean(this._onSkip?.());
    }

    SetTag(tag) {
        return Boolean(this._onSetTag?.(tag));
    }

    SetPhase(phase) {
        return Boolean(this._onSetPhase?.(phase));
    }

    OpenApp() {
        return Boolean(this._onOpenApp?.());
    }

    ReportHostAnchor(x, y, width, height, visible, expanded) {
        this._onHostAnchor?.({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
            visible: Boolean(visible),
            expanded: Boolean(expanded),
        });
    }

    emitStateChanged(state) {
        if (!this._dbusImpl)
            return;
        try {
            this._dbusImpl.emit_signal(
                'StateChanged',
                new GLib.Variant('(s)', [JSON.stringify(state ?? {})])
            );
        } catch {
            // Unexported during teardown
        }
    }

    emitSessionCompleted(session) {
        if (!this._dbusImpl)
            return;
        try {
            this._dbusImpl.emit_signal(
                'SessionCompleted',
                new GLib.Variant('(s)', [JSON.stringify(session ?? {})])
            );
        } catch {
            // Unexported during teardown
        }
    }

    _export() {
        try {
            this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this);
            this._dbusImpl.export(Gio.DBus.session, FOCUS_DBUS_PATH);
            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                FOCUS_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch (err) {
            console.error('[Nomon Focus] Failed to export D-Bus service:', err);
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
