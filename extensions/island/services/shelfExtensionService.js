/**
 * extensions/island/services/shelfExtensionService.js
 *
 * Optional decoupled bridge to Nomon Shelf (`shelf@nomon.local` / `org.nomon.Shelf`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/shelf/.
 * Completely inert when shelf@nomon.local is not installed or active.
 */

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';
import {
    DEFAULT_SHELF_SLOTS,
    normalizeShelfRemoteState,
} from '../logic/shelfDropLogic.js';
import {DbusCompanionBridge} from './dbusCompanionBridge.js';

export {normalizeShelfRemoteState};

export const SHELF_EXTENSION_UUID = 'shelf@nomon.local';
export const SHELF_DBUS_NAME = 'org.nomon.Shelf';
export const SHELF_DBUS_PATH = '/org/nomon/Shelf';
export const SHELF_DBUS_INTERFACE = 'org.nomon.Shelf';

const UNAVAILABLE_STATE = Object.freeze({
    available: false,
    slotCount: DEFAULT_SHELF_SLOTS,
    overflowPolicy: 'fifo',
    removeOnDragOut: true,
    usedSlots: 0,
    isFull: false,
    items: [],
});

export class ShelfExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._state = {...UNAVAILABLE_STATE, items: []};
        this._pinnedBusName = null;
        this._disposed = false;

        this._bridge = new DbusCompanionBridge(tracker, {
            extensionUuid: SHELF_EXTENSION_UUID,
            dbusName: SHELF_DBUS_NAME,
            dbusPath: SHELF_DBUS_PATH,
            dbusInterface: SHELF_DBUS_INTERFACE,
            createDbusProxy,
            dbusCall,
            extensionManager,
            onAttached: async ({busName: localUniqueName, cancellable}) => {
                this._pinnedBusName = localUniqueName;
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
            onSignal: (sender, signalName, params) => {
                if (this._disposed || signalName !== 'StateChanged')
                    return;
                if (!this._pinnedBusName || sender !== this._pinnedBusName)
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
                this._pinnedBusName = null;
                this._state = {...UNAVAILABLE_STATE, items: []};
                this._emit();
            },
        });

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._pinnedBusName = null;
            this._onChange = null;
        });

        this._emit();
    }

    _applyRemoteState(parsed) {
        if (!parsed || typeof parsed !== 'object')
            return;
        this._state = normalizeShelfRemoteState(parsed);
        this._emit();
    }

    getState() {
        return {
            ...this._state,
            items: this._state.items.map(item => ({...item})),
        };
    }

    isAvailable() {
        return Boolean(this._bridge.available && this._state.available);
    }

    _invokeBool(methodName, parameters = null) {
        if (this._disposed)
            return false;
        return this._bridge.invoke(methodName, {
            parameters,
            replyType: '(b)',
            timeoutMs: 2500,
        });
    }

    addFileUri(uri, slotIndex = -1) {
        if (this._disposed || typeof uri !== 'string' || !uri)
            return false;
        return this._bridge.invoke('AddFileUri', {
            parameters: new GLib.Variant('(si)', [uri, Number.isInteger(slotIndex) ? slotIndex : -1]),
            replyType: '(s)',
            timeoutMs: 3000,
        });
    }

    addText(text, slotIndex = -1) {
        if (this._disposed || typeof text !== 'string' || !text.trim())
            return false;
        return this._bridge.invoke('AddText', {
            parameters: new GLib.Variant('(si)', [text, Number.isInteger(slotIndex) ? slotIndex : -1]),
            replyType: '(s)',
            timeoutMs: 2500,
        });
    }

    addImageBase64(mimeType, base64Data, label = '', slotIndex = -1) {
        if (this._disposed || typeof base64Data !== 'string' || !base64Data)
            return false;
        return this._bridge.invoke('AddImageBase64', {
            parameters: new GLib.Variant('(sssi)', [
                String(mimeType || 'image/png'),
                base64Data,
                String(label || ''),
                Number.isInteger(slotIndex) ? slotIndex : -1,
            ]),
            replyType: '(s)',
            timeoutMs: 4000,
        });
    }

    removeItem(id) {
        if (typeof id !== 'string' || !id)
            return false;
        return this._invokeBool('RemoveItem', new GLib.Variant('(s)', [id]));
    }

    togglePin(id) {
        if (typeof id !== 'string' || !id)
            return false;
        return this._invokeBool('TogglePin', new GLib.Variant('(s)', [id]));
    }

    moveItem(id, slotIndex = -1) {
        if (typeof id !== 'string' || !id)
            return false;
        return this._invokeBool(
            'MoveItem',
            new GLib.Variant('(si)', [id, Number.isInteger(slotIndex) ? slotIndex : -1])
        );
    }

    clear() {
        return this._invokeBool('Clear');
    }

    async activateItem(id) {
        if (this._disposed || typeof id !== 'string' || !id)
            return false;
        try {
            const reply = await this._bridge.call('ActivateItem', {
                parameters: new GLib.Variant('(s)', [id]),
                replyType: '(b)',
                timeoutMs: 2500,
            });
            const [ok] = reply?.deepUnpack?.() ?? [false];
            return Boolean(ok);
        } catch {
            return false;
        }
    }

    refreshFileStatus() {
        return this._invokeBool('RefreshFileStatus');
    }

    openPreferences() {
        return this._invokeBool('OpenPreferences');
    }

    async sendAllToFile() {
        if (this._disposed)
            return {ok: false, count: 0, skippedCount: 0, reason: 'disposed'};
        try {
            const reply = await this._bridge.call('SendAllToFile', {
                replyType: '(s)',
                timeoutMs: 3500,
            });
            const [raw] = reply?.deepUnpack?.() ?? ['{}'];
            const parsed = JSON.parse(raw || '{}');
            return {
                ok: Boolean(parsed?.ok),
                count: Number.isInteger(parsed?.count) ? parsed.count : 0,
                skippedCount: Number.isInteger(parsed?.skippedCount) && parsed.skippedCount > 0
                    ? parsed.skippedCount
                    : 0,
                reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
            };
        } catch {
            return {ok: false, count: 0, skippedCount: 0, reason: 'unavailable'};
        }
    }

    async addFromClipboard(slotIndex = -1) {
        if (this._disposed || !this.isAvailable())
            return {ok: false, count: 0, skippedCount: 0, reason: this._disposed ? 'disposed' : 'unavailable'};
        try {
            const reply = await this._bridge.call('AddFromClipboard', {
                parameters: new GLib.Variant('(i)', [Number.isInteger(slotIndex) ? slotIndex : -1]),
                replyType: '(s)',
                timeoutMs: 4000,
            });
            const [raw] = reply?.deepUnpack?.() ?? ['{}'];
            const parsed = JSON.parse(raw || '{}');
            return {
                ok: Boolean(parsed?.ok),
                count: Number.isInteger(parsed?.count) ? parsed.count : 0,
                skippedCount: Number.isInteger(parsed?.skippedCount) && parsed.skippedCount > 0
                    ? parsed.skippedCount
                    : 0,
                reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
            };
        } catch {
            return {ok: false, count: 0, skippedCount: 0, reason: 'unavailable'};
        }
    }

    async copyAll() {
        if (this._disposed)
            return {ok: false, count: 0, skippedCount: 0, reason: 'disposed'};
        try {
            const reply = await this._bridge.call('CopyAll', {
                replyType: '(s)',
                timeoutMs: 3500,
            });
            const [raw] = reply?.deepUnpack?.() ?? ['{}'];
            const parsed = JSON.parse(raw || '{}');
            return {
                ok: Boolean(parsed?.ok),
                count: Number.isInteger(parsed?.count) ? parsed.count : 0,
                skippedCount: Number.isInteger(parsed?.skippedCount) && parsed.skippedCount > 0
                    ? parsed.skippedCount
                    : 0,
                reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
            };
        } catch {
            return {ok: false, count: 0, skippedCount: 0, reason: 'unavailable'};
        }
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
