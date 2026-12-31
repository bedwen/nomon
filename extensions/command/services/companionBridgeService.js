/**
 * extensions/command/services/companionBridgeService.js
 *
 * Optional local-session D-Bus companion bridges for Nomon Command using
 * `shared/dbusCompanionBridge.js` (`DbusCompanionBridge`):
 * - `org.nomon.Focus` (`Start`, `StartWithDuration`, `Toggle`, `Stop`, `Skip`)
 * - `org.nomon.Shelf` (`GetState`, `ActivateItem`, `AddFromClipboard`)
 * - `org.nomon.File` (`OpenForUris`)
 * - `org.nomon.Clip` (`SearchHistory`, `ActivateEntry`)
 *
 * Gracefully omitted / no-op whenever a companion extension is not installed,
 * disabled, or turned off in Nomon Command settings.
 */

import GLib from 'gi://GLib';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';
import {DbusCompanionBridge} from '../lib/shared/dbusCompanionBridge.js';

export const FOCUS_COMPANION = Object.freeze({
    uuid: 'focus@nomon.local',
    dbusName: 'org.nomon.Focus',
    dbusPath: '/org/nomon/Focus',
    dbusInterface: 'org.nomon.Focus',
    settingKey: 'synergy-focus-bridge',
});

export const SHELF_COMPANION = Object.freeze({
    uuid: 'shelf@nomon.local',
    dbusName: 'org.nomon.Shelf',
    dbusPath: '/org/nomon/Shelf',
    dbusInterface: 'org.nomon.Shelf',
    settingKey: 'synergy-shelf-bridge',
});

export const FILE_COMPANION = Object.freeze({
    uuid: 'file@nomon.local',
    dbusName: 'org.nomon.File',
    dbusPath: '/org/nomon/File',
    dbusInterface: 'org.nomon.File',
    settingKey: 'synergy-file-bridge',
});

export const CLIP_COMPANION = Object.freeze({
    uuid: 'clip@nomon.local',
    dbusName: 'org.nomon.Clip',
    dbusPath: '/org/nomon/Clip',
    dbusInterface: 'org.nomon.Clip',
    settingKey: 'synergy-clip-bridge',
});

/**
 * Converts a local absolute path or `file://` URI string into a valid
 * `file://` URI without using `Gio.File.new_for_uri()`.
 *
 * @param {string} rawInput
 * @returns {string|null}
 */
export function normalizeLocalFileUri(rawInput) {
    if (typeof rawInput !== 'string')
        return null;
    const trimmed = rawInput.trim();
    if (!trimmed || trimmed.length > 4096)
        return null;

    if (trimmed.startsWith('file://'))
        return trimmed;

    let path = trimmed;
    if (path.startsWith('~/')) {
        const home = GLib.get_home_dir();
        if (!home)
            return null;
        path = `${home}${path.slice(1)}`;
    }

    if (!path.startsWith('/'))
        return null;

    try {
        return GLib.filename_to_uri(path, null);
    } catch {
        return null;
    }
}

export class CompanionBridgeService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} [options]
     * @param {object|null} [options.extensionManager=null]
     * @param {Function} [options.createProxyFn]
     * @param {Function} [options.dbusCallFn]
     */
    constructor(tracker, settings, {
        extensionManager = null,
        createProxyFn = createDbusProxy,
        dbusCallFn = dbusCall,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._disposed = false;

        const makeBridge = spec => new DbusCompanionBridge(tracker, {
            extensionUuid: spec.uuid,
            dbusName: spec.dbusName,
            dbusPath: spec.dbusPath,
            dbusInterface: spec.dbusInterface,
            createDbusProxy: createProxyFn,
            dbusCall: dbusCallFn,
            extensionManager,
        });

        this._focusBridge = makeBridge(FOCUS_COMPANION);
        this._shelfBridge = makeBridge(SHELF_COMPANION);
        this._fileBridge = makeBridge(FILE_COMPANION);
        this._clipBridge = makeBridge(CLIP_COMPANION);

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._settings = null;
        });
    }

    _isSettingEnabled(key) {
        if (this._disposed || !this._settings)
            return false;
        try {
            return Boolean(this._settings.get_boolean(key));
        } catch {
            return false;
        }
    }

    isFocusAvailable() {
        return this._isSettingEnabled(FOCUS_COMPANION.settingKey) && this._focusBridge.available;
    }

    isShelfAvailable() {
        return this._isSettingEnabled(SHELF_COMPANION.settingKey) && this._shelfBridge.available;
    }

    isFileAvailable() {
        return this._isSettingEnabled(FILE_COMPANION.settingKey) && this._fileBridge.available;
    }

    isClipAvailable() {
        return this._isSettingEnabled(CLIP_COMPANION.settingKey) && this._clipBridge.available;
    }

    // ---- Focus Bridge (org.nomon.Focus) ----

    async focusStart(tag = '') {
        if (!this.isFocusAvailable())
            return false;
        try {
            const reply = await this._focusBridge.call('Start', {
                parameters: new GLib.Variant('(s)', [String(tag ?? '')]),
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async focusStartWithDuration(minutes, tag = '') {
        if (!this.isFocusAvailable())
            return false;
        const clamped = Math.min(Math.max(Math.round(Number(minutes) || 25), 1), 180);
        try {
            const reply = await this._focusBridge.call('StartWithDuration', {
                parameters: new GLib.Variant('(is)', [clamped, String(tag ?? '')]),
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async focusToggle() {
        if (!this.isFocusAvailable())
            return false;
        try {
            const reply = await this._focusBridge.call('Toggle', {
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async focusStop() {
        if (!this.isFocusAvailable())
            return false;
        try {
            const reply = await this._focusBridge.call('Stop', {
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async focusSkip() {
        if (!this.isFocusAvailable())
            return false;
        try {
            const reply = await this._focusBridge.call('Skip', {
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    // ---- Shelf Bridge (org.nomon.Shelf) ----

    async shelfGetState() {
        if (!this.isShelfAvailable())
            return null;
        try {
            const reply = await this._shelfBridge.call('GetState', {
                replyType: '(s)',
                timeoutMs: 2000,
            });
            const [raw] = reply?.deepUnpack?.() ?? [''];
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    }

    async shelfActivateItem(id) {
        if (!this.isShelfAvailable() || typeof id !== 'string' || !id.trim())
            return false;
        try {
            const reply = await this._shelfBridge.call('ActivateItem', {
                parameters: new GLib.Variant('(s)', [id.trim()]),
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    async shelfAddFromClipboard(slotIndex = -1) {
        if (!this.isShelfAvailable())
            return false;
        try {
            const reply = await this._shelfBridge.call('AddFromClipboard', {
                parameters: new GLib.Variant('(i)', [Number.isInteger(slotIndex) ? slotIndex : -1]),
                replyType: '(s)',
                timeoutMs: 2000,
            });
            const [raw] = reply?.deepUnpack?.() ?? [''];
            const parsed = raw ? JSON.parse(raw) : null;
            return Boolean(parsed?.ok);
        } catch {
            return false;
        }
    }

    // ---- File Bridge (org.nomon.File) ----

    async fileOpenForUris(uris) {
        if (!this.isFileAvailable() || !Array.isArray(uris) || uris.length === 0)
            return false;
        const normalized = uris.map(normalizeLocalFileUri).filter(Boolean);
        if (normalized.length === 0)
            return false;
        try {
            await this._fileBridge.call('OpenForUris', {
                parameters: new GLib.Variant('(as)', [normalized]),
                timeoutMs: 2000,
            });
            return true;
        } catch {
            return false;
        }
    }

    // ---- Clip Bridge (org.nomon.Clip) ----

    async clipSearchHistory(query = '', limit = 8) {
        if (!this.isClipAvailable())
            return [];
        const safeLimit = Math.min(Math.max(Math.floor(Number(limit) || 8), 1), 20);
        try {
            const reply = await this._clipBridge.call('SearchHistory', {
                parameters: new GLib.Variant('(si)', [String(query ?? ''), safeLimit]),
                replyType: '(s)',
                timeoutMs: 2000,
            });
            const [raw] = reply?.deepUnpack?.() ?? [''];
            const parsed = raw ? JSON.parse(raw) : null;
            if (!parsed?.ok || !Array.isArray(parsed.entries))
                return [];
            return parsed.entries;
        } catch {
            return [];
        }
    }

    async clipActivateEntry(id) {
        if (!this.isClipAvailable() || typeof id !== 'string' || !id.trim())
            return false;
        try {
            const reply = await this._clipBridge.call('ActivateEntry', {
                parameters: new GLib.Variant('(s)', [id.trim()]),
                replyType: '(b)',
                timeoutMs: 2000,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }
}
