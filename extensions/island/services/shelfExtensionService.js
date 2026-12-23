/**
 * extensions/island/services/shelfExtensionService.js
 *
 * Optional decoupled bridge to Nomon Shelf (`shelf@nomon.local` / `org.nomon.Shelf`).
 * Uses only Session D-Bus and Main.extensionManager — zero imports from extensions/shelf/.
 * Completely inert when shelf@nomon.local is not installed or active.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from '../lib/shared/async.js';
import {clampShelfSlotCount, DEFAULT_SHELF_SLOTS} from '../logic/shelfDropLogic.js';

export const SHELF_EXTENSION_UUID = 'shelf@nomon.local';
export const SHELF_DBUS_NAME = 'org.nomon.Shelf';
export const SHELF_DBUS_PATH = '/org/nomon/Shelf';
export const SHELF_DBUS_INTERFACE = 'org.nomon.Shelf';

const EXTENSION_STATE_ACTIVE = 1;

const UNAVAILABLE_STATE = Object.freeze({
    available: false,
    slotCount: DEFAULT_SHELF_SLOTS,
    overflowPolicy: 'fifo',
    removeOnDragOut: true,
    usedSlots: 0,
    isFull: false,
    items: [],
});

export function normalizeShelfRemoteState(parsed) {
    if (!parsed || typeof parsed !== 'object')
        return {...UNAVAILABLE_STATE, items: []};

    const slotCount = clampShelfSlotCount(parsed.slotCount);
    const items = Array.isArray(parsed.items)
        ? parsed.items
            .filter(item => item && typeof item === 'object' && typeof item.id === 'string')
            .map(item => {
                const rawKind = item.kind ?? item.type;
                const kind = rawKind === 'file' || rawKind === 'image' ? rawKind : 'text';
                return {
                    id: item.id,
                    kind,
                    type: kind,
                    label: typeof item.label === 'string' ? item.label : '',
                    subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
                    preview: typeof item.preview === 'string'
                        ? item.preview
                        : (typeof item.label === 'string' ? item.label : ''),
                    iconName: typeof item.iconName === 'string' ? item.iconName : null,
                    uri: typeof item.uri === 'string' ? item.uri : null,
                    path: typeof item.path === 'string' ? item.path : null,
                    text: typeof item.text === 'string' ? item.text : null,
                    isLink: Boolean(item.isLink),
                    mimeType: typeof item.mimeType === 'string' ? item.mimeType : null,
                    imageFile: typeof item.imageFile === 'string' ? item.imageFile : null,
                    missing: Boolean(item.missing),
                    pinned: Boolean(item.pinned),
                    createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
                };
            })
        : [];

    return {
        available: true,
        slotCount,
        overflowPolicy: parsed.overflowPolicy === 'reject' ? 'reject' : 'fifo',
        removeOnDragOut: parsed.removeOnDragOut !== false,
        usedSlots: items.length,
        isFull: items.length >= slotCount,
        items,
    };
}

export class ShelfExtensionService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._extensionManager = extensionManager;
        this._state = {...UNAVAILABLE_STATE, items: []};
        this._proxy = null;
        this._proxyScope = null;
        this._callCancellable = null;
        this._watchId = 0;
        this._busAvailable = false;
        this._connectScope = null;
        this._disposed = false;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (extension && extension.uuid !== SHELF_EXTENSION_UUID)
                        return;
                    if (this._isExtensionActive())
                        this._attach().catch(() => {});
                    else
                        this._setUnavailable();
                }
            );
        }

        this._watchBusName();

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
            this._onChange = null;
            this._extensionManager = null;
        });

        this._emit();
    }

    _isExtensionActive() {
        try {
            const ext = this._extensionManager?.lookup?.(SHELF_EXTENSION_UUID) ?? null;
            return Boolean(ext && ext.state === EXTENSION_STATE_ACTIVE);
        } catch {
            return false;
        }
    }

    _watchBusName() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SESSION,
                SHELF_DBUS_NAME,
                Gio.BusNameWatcherFlags.NONE,
                () => this._attach().catch(() => {}),
                () => this._setUnavailable()
            );
        } catch {
            // D-Bus unavailable
        }
    }

    async _attach() {
        if (this._disposed)
            return;

        if (this._extensionManager && !this._isExtensionActive()) {
            this._setUnavailable();
            return;
        }

        this._connectScope?.dispose();
        const scope = this._tracker.createScope();
        this._connectScope = scope;
        const cancellable = scope.createCancellable();

        try {
            const localUniqueName = Gio.DBus.session?.get_unique_name?.() ?? null;
            if (localUniqueName) {
                const ownerReply = await dbusCall(
                    'org.freedesktop.DBus',
                    '/org/freedesktop/DBus',
                    'org.freedesktop.DBus',
                    'GetNameOwner',
                    {
                        parameters: new GLib.Variant('(s)', [SHELF_DBUS_NAME]),
                        replyType: '(s)',
                        timeoutMs: 2000,
                        cancellable,
                    }
                );
                if (this._disposed || scope.disposed)
                    return;
                const [owner] = ownerReply?.deepUnpack?.() ?? [''];
                if (owner !== localUniqueName) {
                    this._setUnavailable();
                    return;
                }
            }

            const proxy = await createDbusProxy(
                SHELF_DBUS_NAME,
                SHELF_DBUS_PATH,
                SHELF_DBUS_INTERFACE,
                {
                    flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );
            if (this._disposed || scope.disposed)
                return;

            if (localUniqueName && proxy.g_name_owner && proxy.g_name_owner !== localUniqueName) {
                this._setUnavailable();
                return;
            }

            this._clearProxy();
            this._proxy = proxy;
            this._proxyScope = this._tracker.createScope();
            this._callCancellable = this._proxyScope.createCancellable();
            this._proxyScope.connect(proxy, 'g-signal', (_p, _sender, signalName, params) => {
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
            });

            this._busAvailable = true;

            const reply = await dbusCall(
                SHELF_DBUS_NAME,
                SHELF_DBUS_PATH,
                SHELF_DBUS_INTERFACE,
                'GetState',
                {replyType: '(s)', timeoutMs: 2000, cancellable}
            );
            if (this._disposed || scope.disposed)
                return;
            const [raw] = reply?.deepUnpack?.() ?? ['{}'];
            this._applyRemoteState(JSON.parse(raw || '{}'));
        } catch {
            if (!this._disposed && !scope.disposed)
                this._setUnavailable();
        }
    }

    _clearProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._callCancellable = null;
        this._proxy = null;
    }

    _setUnavailable() {
        this._connectScope?.dispose();
        this._connectScope = null;
        this._clearProxy();
        this._busAvailable = false;
        this._state = {...UNAVAILABLE_STATE, items: []};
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
        return Boolean(this._busAvailable && this._state.available);
    }

    _invokeBool(methodName, parameters = null) {
        if (this._disposed || !this._busAvailable)
            return false;
        dbusCall(
            SHELF_DBUS_NAME,
            SHELF_DBUS_PATH,
            SHELF_DBUS_INTERFACE,
            methodName,
            {parameters, replyType: '(b)', timeoutMs: 2500, cancellable: this._callCancellable}
        ).catch(() => {});
        return true;
    }

    addFileUri(uri, slotIndex = -1) {
        if (this._disposed || !this._busAvailable || typeof uri !== 'string' || !uri)
            return false;
        dbusCall(
            SHELF_DBUS_NAME,
            SHELF_DBUS_PATH,
            SHELF_DBUS_INTERFACE,
            'AddFileUri',
            {
                parameters: new GLib.Variant('(si)', [uri, Number.isInteger(slotIndex) ? slotIndex : -1]),
                replyType: '(s)',
                timeoutMs: 3000,
                cancellable: this._callCancellable,
            }
        ).catch(() => {});
        return true;
    }

    addText(text, slotIndex = -1) {
        if (this._disposed || !this._busAvailable || typeof text !== 'string' || !text.trim())
            return false;
        dbusCall(
            SHELF_DBUS_NAME,
            SHELF_DBUS_PATH,
            SHELF_DBUS_INTERFACE,
            'AddText',
            {
                parameters: new GLib.Variant('(si)', [text, Number.isInteger(slotIndex) ? slotIndex : -1]),
                replyType: '(s)',
                timeoutMs: 2500,
                cancellable: this._callCancellable,
            }
        ).catch(() => {});
        return true;
    }

    addImageBase64(mimeType, base64Data, label = '', slotIndex = -1) {
        if (this._disposed || !this._busAvailable || typeof base64Data !== 'string' || !base64Data)
            return false;
        dbusCall(
            SHELF_DBUS_NAME,
            SHELF_DBUS_PATH,
            SHELF_DBUS_INTERFACE,
            'AddImageBase64',
            {
                parameters: new GLib.Variant('(sssi)', [
                    String(mimeType || 'image/png'),
                    base64Data,
                    String(label || ''),
                    Number.isInteger(slotIndex) ? slotIndex : -1,
                ]),
                replyType: '(s)',
                timeoutMs: 4000,
                cancellable: this._callCancellable,
            }
        ).catch(() => {});
        return true;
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

    clear() {
        return this._invokeBool('Clear');
    }

    activateItem(id) {
        if (typeof id !== 'string' || !id)
            return false;
        return this._invokeBool('ActivateItem', new GLib.Variant('(s)', [id]));
    }

    refreshFileStatus() {
        return this._invokeBool('RefreshFileStatus');
    }

    openPreferences() {
        return this._invokeBool('OpenPreferences');
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
