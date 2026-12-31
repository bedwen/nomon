/**
 * extensions/focus/services/focusDbusService.js
 *
 * Exports `org.nomon.Focus` at `/org/nomon/Focus` on the session bus so the
 * standalone Focus app, Nomon Island (optional), CLI, and visual tests can
 * synchronize and control the timer without tight coupling.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    sanitizeDbusTag,
    serializeTimerState,
    validateDbusPhase,
    validateHostAnchor,
} from '../logic/focusValidationLogic.js';

export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';
export const OPEN_APP_COOLDOWN_MS = 1500;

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
    <method name="StartWithDuration">
      <arg name="minutes" type="i" direction="in"/>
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
    <method name="Extend">
      <arg name="delta_sec" type="i" direction="in"/>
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
    <method name="SetSoundEnabled">
      <arg name="enabled" type="b" direction="in"/>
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
        onStartWithDuration,
        onPause,
        onToggle,
        onStop,
        onSkip,
        onExtend,
        onSetTag,
        onSetPhase,
        onSetSoundEnabled,
        onOpenApp,
        onHostAnchor,
        autoExport = true,
        openAppCooldownMs = OPEN_APP_COOLDOWN_MS,
        nowFn = () => Math.floor(GLib.get_monotonic_time() / 1000),
    }) {
        this._tracker = tracker;
        this._getState = getState;
        this._onStart = onStart;
        this._onStartWithDuration = onStartWithDuration;
        this._onPause = onPause;
        this._onToggle = onToggle;
        this._onStop = onStop;
        this._onSkip = onSkip;
        this._onExtend = onExtend;
        this._onSetTag = onSetTag;
        this._onSetPhase = onSetPhase;
        this._onSetSoundEnabled = onSetSoundEnabled;
        this._onOpenApp = onOpenApp;
        this._onHostAnchor = onHostAnchor;
        this._openAppCooldownMs = Number.isFinite(openAppCooldownMs) && openAppCooldownMs >= 0
            ? openAppCooldownMs
            : OPEN_APP_COOLDOWN_MS;
        this._nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
        this._lastOpenAppAtMs = -Infinity;
        this._dbusImpl = null;
        this._ownerId = 0;
        this._lastEmittedStateJson = null;

        if (autoExport)
            this._export();
        this._tracker.addCleanup(() => this._unexport());
    }

    GetState() {
        return serializeTimerState(this._getState?.());
    }

    Start(tag) {
        const cleanTag = sanitizeDbusTag(tag);
        return Boolean(this._onStart?.(cleanTag));
    }

    Pause() {
        return Boolean(this._onPause?.());
    }

    Toggle() {
        return Boolean(this._onToggle?.());
    }

    StartWithDuration(minutes, tag) {
        if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 1 || minutes > 180)
            return false;
        const cleanTag = sanitizeDbusTag(tag) || undefined;
        return Boolean(this._onStartWithDuration?.(Math.round(minutes), cleanTag));
    }

    Stop() {
        return Boolean(this._onStop?.());
    }

    Skip() {
        return Boolean(this._onSkip?.());
    }

    Extend(deltaSec) {
        if (typeof deltaSec !== 'number' || !Number.isFinite(deltaSec))
            return false;
        return Boolean(this._onExtend?.(Math.round(deltaSec)));
    }

    SetTag(tag) {
        const cleanTag = sanitizeDbusTag(tag);
        if (!cleanTag)
            return false;
        return Boolean(this._onSetTag?.(cleanTag));
    }

    SetPhase(phase) {
        const validPhase = validateDbusPhase(phase);
        if (!validPhase)
            return false;
        return Boolean(this._onSetPhase?.(validPhase));
    }

    SetSoundEnabled(enabled) {
        return Boolean(this._onSetSoundEnabled?.(Boolean(enabled)));
    }

    OpenApp() {
        const now = typeof this._nowFn === 'function'
            ? this._nowFn()
            : Math.floor(GLib.get_monotonic_time() / 1000);
        const cooldownMs = typeof this._openAppCooldownMs === 'number'
            ? this._openAppCooldownMs
            : OPEN_APP_COOLDOWN_MS;
        const lastOpenAppAtMs = typeof this._lastOpenAppAtMs === 'number'
            ? this._lastOpenAppAtMs
            : -Infinity;
        if (cooldownMs > 0 && (now - lastOpenAppAtMs) < cooldownMs)
            return false;
        this._lastOpenAppAtMs = now;
        return Boolean(this._onOpenApp?.());
    }

    ReportHostAnchor(x, y, width, height, visible, expanded) {
        const anchor = validateHostAnchor(x, y, width, height, visible, expanded);
        if (!anchor)
            return;
        this._onHostAnchor?.(anchor);
    }

    emitStateChanged(state) {
        if (!this._dbusImpl)
            return false;
        const payload = serializeTimerState(state);
        if (payload === this._lastEmittedStateJson)
            return false;
        this._lastEmittedStateJson = payload;
        try {
            this._dbusImpl.emit_signal(
                'StateChanged',
                new GLib.Variant('(s)', [payload])
            );
            return true;
        } catch {
            // Unexported during teardown
            return false;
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
