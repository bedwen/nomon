/**
 * extensions/island/services/focusExtensionService.js
 *
 * Optional decoupled bridge to Nomon Focus (`focus@nomon.local` / `org.nomon.Focus`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/focus/.
 * Completely inert when focus@nomon.local is not installed or active.
 */

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';
import {DbusCompanionBridge} from './dbusCompanionBridge.js';

export const FOCUS_EXTENSION_UUID = 'focus@nomon.local';
export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';

const UNAVAILABLE_STATE = Object.freeze({
    available: false,
    status: 'idle',
    phase: 'focus',
    remainingSec: 0,
    totalSec: 0,
    displayMode: 'companion',
    tag: 'Deep Work',
    running: false,
});

export class FocusExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._state = {...UNAVAILABLE_STATE};
        this._lastAnchorKey = '';
        this._disposed = false;

        this._bridge = new DbusCompanionBridge(tracker, {
            extensionUuid: FOCUS_EXTENSION_UUID,
            dbusName: FOCUS_DBUS_NAME,
            dbusPath: FOCUS_DBUS_PATH,
            dbusInterface: FOCUS_DBUS_INTERFACE,
            createDbusProxy,
            dbusCall,
            extensionManager,
            onAttached: async ({cancellable}) => {
                this._lastAnchorKey = '';
                const reply = await this._bridge.call('GetState', {
                    replyType: '(s)',
                    timeoutMs: 2000,
                    cancellable,
                });
                if (this._disposed || cancellable.is_cancelled())
                    return;
                const [raw] = reply?.deepUnpack?.() ?? ['{}'];
                this._applyRemoteState(JSON.parse(raw || '{}'));
            },
            onSignal: (_sender, signalName, params) => {
                if (this._disposed || signalName !== 'StateChanged')
                    return;
                try {
                    const [raw] = params?.deepUnpack?.() ?? [];
                    if (typeof raw !== 'string')
                        return;
                    this._applyRemoteState(JSON.parse(raw));
                } catch {
                    // Malformed signal payload
                }
            },
            onUnavailable: () => {
                this._lastAnchorKey = '';
                this._state = {...UNAVAILABLE_STATE};
                this._emit();
            },
        });

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
        });

        this._emit();
    }

    _applyRemoteState(parsed) {
        if (!parsed || typeof parsed !== 'object')
            return;
        this._state = {
            available: true,
            status: parsed.status ?? 'idle',
            phase: parsed.phase ?? 'focus',
            remainingSec: Number.isFinite(parsed.remainingSec) ? parsed.remainingSec : 0,
            totalSec: Number.isFinite(parsed.totalSec) ? parsed.totalSec : 0,
            displayMode: parsed.displayMode === 'integrated' ? 'integrated' : 'companion',
            tag: typeof parsed.tag === 'string' ? parsed.tag : 'Deep Work',
            running: parsed.status === 'running',
        };
        this._emit();
    }

    getState() {
        return {...this._state};
    }

    _invokeBool(methodName) {
        if (this._disposed)
            return false;
        return this._bridge.invoke(methodName, {replyType: '(b)', timeoutMs: 2000});
    }

    toggle() {
        return this._invokeBool('Toggle');
    }

    skip() {
        return this._invokeBool('Skip');
    }

    extend(deltaSec = 300) {
        if (this._disposed)
            return false;
        const sec = Number.isFinite(deltaSec) ? Math.round(deltaSec) : 300;
        return this._bridge.invoke('Extend', {
            parameters: new GLib.Variant('(i)', [sec]),
            replyType: '(b)',
            timeoutMs: 2000,
        });
    }

    stop() {
        return this._invokeBool('Stop');
    }

    openApp() {
        return this._invokeBool('OpenApp');
    }

    reportHostAnchor(rect) {
        if (this._disposed || !this._bridge.available || !rect)
            return;

        const x = Math.round(rect.x ?? 0);
        const y = Math.round(rect.y ?? 0);
        const width = Math.round(rect.width ?? 0);
        const height = Math.round(rect.height ?? 0);
        const visible = Boolean(rect.visible);
        const expanded = Boolean(rect.expanded);

        if (width <= 0 || height <= 0)
            return;

        const key = `${x},${y},${width},${height},${visible ? 1 : 0},${expanded ? 1 : 0}`;
        if (key === this._lastAnchorKey)
            return;
        this._lastAnchorKey = key;

        this._bridge.invoke('ReportHostAnchor', {
            parameters: new GLib.Variant('(iiiibb)', [x, y, width, height, visible, expanded]),
            timeoutMs: 1500,
        });
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
