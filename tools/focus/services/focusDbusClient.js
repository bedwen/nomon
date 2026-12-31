/**
 * tools/focus/services/focusDbusClient.js
 *
 * Asynchronous Session D-Bus client for `org.nomon.Focus` (`/org/nomon/Focus`).
 * Live-attaches when the focus@nomon.local Shell extension is active and
 * detaches gracefully when it is disabled or absent.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {createDbusProxy, dbusCall} from '../../../shared/async.js';

export const FOCUS_DBUS_NAME = 'org.nomon.Focus';
export const FOCUS_DBUS_PATH = '/org/nomon/Focus';
export const FOCUS_DBUS_INTERFACE = 'org.nomon.Focus';

export const MAX_DBUS_JSON_BYTES = 16 * 1024;
const MAX_TAG_LENGTH = 64;
const MAX_ISO_LENGTH = 64;
const MAX_SESSION_ID_LENGTH = 128;
const MAX_DURATION_SEC = 86400;
const MAX_COMPLETED_SESSIONS = 100000;
const VALID_PHASES = new Set(['focus', 'short_break', 'long_break']);
const VALID_STATUSES = new Set(['idle', 'running', 'paused']);
const CONTROL_CHARS_RE = /[\x00-\x1F\x7F-\x9F]/g;

function sanitizeBoundedString(value, maxLen, fallback = '') {
    if (typeof value !== 'string')
        return fallback;
    const cleaned = value.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
    return cleaned || fallback;
}

/**
 * Validates and sanitizes an incoming Focus D-Bus timer state JSON payload.
 * Returns a clean bounded state object, or `null` if the payload exceeds size
 * bounds or fails schema/type/range checks.
 *
 * @param {unknown} rawJson
 * @returns {object|null}
 */
export function validateFocusDbusStatePayload(rawJson) {
    if (typeof rawJson !== 'string' || rawJson.length === 0 || rawJson.length > MAX_DBUS_JSON_BYTES)
        return null;

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return null;

    if (typeof parsed.status !== 'string' || !VALID_STATUSES.has(parsed.status))
        return null;
    if (typeof parsed.phase !== 'string' || !VALID_PHASES.has(parsed.phase))
        return null;

    if (
        typeof parsed.remainingSec !== 'number' ||
        !Number.isFinite(parsed.remainingSec) ||
        parsed.remainingSec < 0 ||
        parsed.remainingSec > MAX_DURATION_SEC
    ) {
        return null;
    }

    let totalSec = Math.max(parsed.remainingSec, 1);
    if (parsed.totalSec !== undefined) {
        if (
            typeof parsed.totalSec !== 'number' ||
            !Number.isFinite(parsed.totalSec) ||
            parsed.totalSec < 0 ||
            parsed.totalSec > MAX_DURATION_SEC
        ) {
            return null;
        }
        totalSec = parsed.totalSec;
    }

    let completedSessions = 0;
    if (parsed.completedSessions !== undefined) {
        if (
            typeof parsed.completedSessions !== 'number' ||
            !Number.isFinite(parsed.completedSessions) ||
            parsed.completedSessions < 0 ||
            parsed.completedSessions > MAX_COMPLETED_SESSIONS
        ) {
            return null;
        }
        completedSessions = Math.floor(parsed.completedSessions);
    }

    let sessionsBeforeLongBreak = 4;
    if (parsed.sessionsBeforeLongBreak !== undefined) {
        if (
            typeof parsed.sessionsBeforeLongBreak !== 'number' ||
            !Number.isFinite(parsed.sessionsBeforeLongBreak) ||
            parsed.sessionsBeforeLongBreak < 1 ||
            parsed.sessionsBeforeLongBreak > 12
        ) {
            return null;
        }
        sessionsBeforeLongBreak = Math.round(parsed.sessionsBeforeLongBreak);
    }

    const sanitized = {
        phase: parsed.phase,
        status: parsed.status,
        remainingSec: parsed.remainingSec,
        totalSec,
        completedSessions,
        sessionsBeforeLongBreak,
        tag: sanitizeBoundedString(parsed.tag, MAX_TAG_LENGTH, 'Deep Work'),
        startedAtIso: typeof parsed.startedAtIso === 'string'
            ? sanitizeBoundedString(parsed.startedAtIso, MAX_ISO_LENGTH, null)
            : null,
    };

    if (typeof parsed.autoStartBreaks === 'boolean')
        sanitized.autoStartBreaks = parsed.autoStartBreaks;
    if (typeof parsed.autoStartFocus === 'boolean')
        sanitized.autoStartFocus = parsed.autoStartFocus;
    if (typeof parsed.soundEnabled === 'boolean')
        sanitized.soundEnabled = parsed.soundEnabled;

    return sanitized;
}

/**
 * Validates and sanitizes an incoming Focus D-Bus SessionCompleted JSON payload.
 * Returns a clean bounded session object, or `null` if invalid or oversized.
 *
 * @param {unknown} rawJson
 * @returns {object|null}
 */
export function validateFocusSessionPayload(rawJson) {
    if (typeof rawJson !== 'string' || rawJson.length === 0 || rawJson.length > MAX_DBUS_JSON_BYTES)
        return null;

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return null;

    if (typeof parsed.phase !== 'string' || !VALID_PHASES.has(parsed.phase))
        return null;

    if (
        typeof parsed.durationSec !== 'number' ||
        !Number.isFinite(parsed.durationSec) ||
        parsed.durationSec < 0 ||
        parsed.durationSec > MAX_DURATION_SEC
    ) {
        return null;
    }

    return {
        id: sanitizeBoundedString(parsed.id, MAX_SESSION_ID_LENGTH, ''),
        phase: parsed.phase,
        durationSec: Math.round(parsed.durationSec),
        tag: sanitizeBoundedString(parsed.tag, MAX_TAG_LENGTH, 'Deep Work'),
        startedAt: sanitizeBoundedString(parsed.startedAt, MAX_ISO_LENGTH, ''),
        endedAt: sanitizeBoundedString(parsed.endedAt, MAX_ISO_LENGTH, ''),
        completed: Boolean(parsed.completed),
    };
}

export class FocusDbusClient {
    constructor(tracker, {
        onConnectionChanged = null,
        onStateChanged = null,
        onSessionCompleted = null,
    } = {}) {
        this._tracker = tracker;
        this._onConnectionChanged = onConnectionChanged;
        this._onStateChanged = onStateChanged;
        this._onSessionCompleted = onSessionCompleted;
        this._proxy = null;
        this._proxySignalIds = [];
        this._watchId = 0;
        this._connected = false;
        this._disposed = false;
        this._connectScope = null;

        this._watchName();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            if (this._watchId) {
                try {
                    Gio.bus_unwatch_name(this._watchId);
                } catch {
                    // Already unwatched
                }
                this._watchId = 0;
            }
            this._connectScope?.dispose();
            this._connectScope = null;
            this._clearProxy();
            this._onConnectionChanged = null;
            this._onStateChanged = null;
            this._onSessionCompleted = null;
        });
    }

    get isConnected() {
        return this._connected;
    }

    _watchName() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                FOCUS_DBUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => this._attach().catch(() => {}),
                () => this._detach()
            );
        } catch (err) {
            console.warn('[Nomon Focus App] Failed to watch D-Bus name:', err);
        }
    }

    async _attach() {
        if (this._disposed)
            return;

        this._connectScope?.dispose();
        const scope = this._tracker.createScope();
        this._connectScope = scope;
        const cancellable = scope.createCancellable();

        try {
            const proxy = await createDbusProxy(
                FOCUS_DBUS_NAME,
                FOCUS_DBUS_PATH,
                FOCUS_DBUS_INTERFACE,
                {
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            this._clearProxy();
            this._proxy = proxy;
            const sigId = proxy.connect('g-signal', (_p, _sender, signalName, params) => {
                if (this._disposed)
                    return;
                try {
                    const unpacked = params?.deepUnpack?.() ?? [];
                    const jsonStr = unpacked[0];
                    if (typeof jsonStr !== 'string')
                        return;
                    if (signalName === 'StateChanged') {
                        const state = validateFocusDbusStatePayload(jsonStr);
                        if (state)
                            this._onStateChanged?.(state);
                    } else if (signalName === 'SessionCompleted') {
                        const session = validateFocusSessionPayload(jsonStr);
                        if (session)
                            this._onSessionCompleted?.(session);
                    }
                } catch {
                    // Malformed signal payload
                }
            });
            this._proxySignalIds.push(sigId);

            this._setConnected(true);
            const state = await this.getState(cancellable);
            if (state && !this._disposed && !scope.disposed)
                this._onStateChanged?.(state);
        } catch {
            if (!this._disposed && !scope.disposed)
                this._detach();
        }
    }

    _detach() {
        this._connectScope?.dispose();
        this._connectScope = null;
        this._clearProxy();
        this._setConnected(false);
    }

    _clearProxy() {
        if (this._proxy) {
            for (const id of this._proxySignalIds) {
                try {
                    this._proxy.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
            this._proxySignalIds.length = 0;
            this._proxy = null;
        }
    }

    _setConnected(connected) {
        if (this._connected === connected)
            return;
        this._connected = connected;
        this._onConnectionChanged?.(connected);
    }

    async getState(cancellable = null) {
        if (!this._connected)
            return null;
        const reply = await dbusCall(
            FOCUS_DBUS_NAME,
            FOCUS_DBUS_PATH,
            FOCUS_DBUS_INTERFACE,
            'GetState',
            {replyType: '(s)', timeoutMs: 2000, cancellable}
        );
        const [raw] = reply?.deepUnpack?.() ?? [''];
        return validateFocusDbusStatePayload(raw);
    }

    async _callBool(methodName, parameters = null) {
        if (!this._connected)
            return false;
        try {
            const reply = await dbusCall(
                FOCUS_DBUS_NAME,
                FOCUS_DBUS_PATH,
                FOCUS_DBUS_INTERFACE,
                methodName,
                {parameters, replyType: '(b)', timeoutMs: 2000}
            );
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    start(tag = '') {
        return this._callBool('Start', new GLib.Variant('(s)', [String(tag ?? '')]));
    }

    startWithDurationMinutes(minutes, tag = '') {
        const safeMinutes = Number.isFinite(minutes) ? Math.max(1, Math.min(180, Math.round(minutes))) : 25;
        return this._callBool('StartWithDuration', new GLib.Variant('(is)', [safeMinutes, String(tag ?? '')]));
    }

    pause() {
        return this._callBool('Pause');
    }

    toggle() {
        return this._callBool('Toggle');
    }

    stop() {
        return this._callBool('Stop');
    }

    skip() {
        return this._callBool('Skip');
    }

    extend(deltaSec = 300) {
        const sec = Number.isFinite(deltaSec) ? Math.round(deltaSec) : 300;
        return this._callBool('Extend', new GLib.Variant('(i)', [sec]));
    }

    setTag(tag) {
        return this._callBool('SetTag', new GLib.Variant('(s)', [String(tag ?? '')]));
    }

    setPhase(phase) {
        return this._callBool('SetPhase', new GLib.Variant('(s)', [String(phase ?? 'focus')]));
    }

    setSoundEnabled(enabled) {
        return this._callBool('SetSoundEnabled', new GLib.Variant('(b)', [Boolean(enabled)]));
    }
}
