/**
 * extensions/shelf/extension.js
 *
 * Thin composition root for Nomon Shelf (shelf@nomon.local).
 * Wires ResourceTracker, GSettings, ShelfStorageService, ShelfManagerService,
 * and Session D-Bus service `org.nomon.Shelf` with deterministic disable().
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {createDbusProxy, dbusCall} from './lib/shared/async.js';
import {DbusCompanionBridge} from './lib/shared/dbusCompanionBridge.js';
import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {
    DEFAULT_MAX_IMAGE_BYTES,
    MAX_TEXT_BYTES,
    parseUriList,
} from './logic/shelfItemLogic.js';
import {formatGnomeCopiedFilesPayload} from './logic/shelfStoreLogic.js';
import {ShelfDbusService} from './services/shelfDbusService.js';
import {ShelfManagerService} from './services/shelfManagerService.js';
import {ShelfStorageService} from './services/shelfStorageService.js';

const CLIPBOARD_READ_TIMEOUT_MS = 2000;
const FILE_CLIPBOARD_MIMES = Object.freeze([
    'x-special/gnome-copied-files',
    'text/uri-list',
]);
const IMAGE_CLIPBOARD_MIMES = Object.freeze([
    'image/png',
    'image/jpeg',
]);
const TEXT_CLIPBOARD_MIMES = Object.freeze([
    'text/plain;charset=utf-8',
    'UTF8_STRING',
    'text/plain',
]);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

export default class NomonShelfExtension extends Extension {
    enable() {
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'shelf');
        this._storage = new ShelfStorageService();

        let dbusService = null;
        const clipboard = St.Clipboard.get_default();

        const setClipboardText = text => {
            if (!text || isObjectDisposed(clipboard))
                return;
            try {
                clipboard.set_text(St.ClipboardType.CLIPBOARD, String(text));
            } catch {
                // Ignore clipboard errors during session teardown
            }
        };

        const setClipboardFiles = uris => {
            if (isObjectDisposed(clipboard))
                return false;
            const payload = formatGnomeCopiedFilesPayload(uris);
            if (!payload)
                return false;

            if (typeof clipboard.set_content === 'function') {
                try {
                    const bytes = new GLib.Bytes(textEncoder.encode(payload));
                    clipboard.set_content(
                        St.ClipboardType.CLIPBOARD,
                        'x-special/gnome-copied-files',
                        bytes
                    );
                    return true;
                } catch {
                    // Fall back to plain-text URI list below
                }
            }

            if (typeof clipboard.set_text === 'function') {
                try {
                    const fallbackText = payload.split('\n').slice(1).join('\n');
                    if (!fallbackText)
                        return false;
                    clipboard.set_text(St.ClipboardType.CLIPBOARD, fallbackText);
                    return true;
                } catch {
                    // Ignore clipboard errors during session teardown
                }
            }

            return false;
        };

        const setClipboardImage = (mimeType, bytes) => {
            if (!mimeType || !bytes || isObjectDisposed(clipboard))
                return;
            try {
                clipboard.set_content(St.ClipboardType.CLIPBOARD, mimeType, bytes);
            } catch {
                // Ignore clipboard errors during session teardown
            }
        };

        const getClipboardContentAsync = (mimeType, maxBytes, cancellable = null) => new Promise(resolve => {
            if (
                !this._tracker ||
                this._tracker.disposed ||
                isObjectDisposed(clipboard) ||
                cancellable?.is_cancelled?.() ||
                typeof clipboard.get_content !== 'function'
            ) {
                resolve({bytes: null, exceeded: false});
                return;
            }

            let settled = false;
            let timeoutId = 0;
            let cancelId = 0;

            const settle = result => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    this._tracker?.removeSource(timeoutId);
                    timeoutId = 0;
                }
                if (cancelId && cancellable) {
                    try {
                        cancellable.disconnect(cancelId);
                    } catch {
                        // Already disconnected
                    }
                    cancelId = 0;
                }
                resolve(result);
            };

            if (cancellable && typeof cancellable.connect === 'function')
                cancelId = cancellable.connect('cancelled', () => settle({bytes: null, exceeded: false}));

            timeoutId = this._tracker.timeout(CLIPBOARD_READ_TIMEOUT_MS, () => {
                timeoutId = 0;
                settle({bytes: null, exceeded: false});
                return false;
            });

            try {
                clipboard.get_content(St.ClipboardType.CLIPBOARD, mimeType, (_cb, bytes) => {
                    if (!bytes || this._tracker?.disposed || cancellable?.is_cancelled?.()) {
                        settle({bytes: null, exceeded: false});
                        return;
                    }
                    try {
                        const size = bytes.get_size?.() ?? 0;
                        if (size <= 0) {
                            settle({bytes: null, exceeded: false});
                            return;
                        }
                        if (Number.isFinite(maxBytes) && maxBytes > 0 && size > maxBytes) {
                            settle({bytes: null, exceeded: true});
                            return;
                        }
                        const raw = bytes.get_data();
                        settle({
                            bytes: raw ? new Uint8Array(raw) : null,
                            exceeded: false,
                        });
                    } catch {
                        settle({bytes: null, exceeded: false});
                    }
                });
            } catch {
                settle({bytes: null, exceeded: false});
            }
        });

        const getClipboardTextAsync = (cancellable = null) => new Promise(resolve => {
            if (
                !this._tracker ||
                this._tracker.disposed ||
                isObjectDisposed(clipboard) ||
                cancellable?.is_cancelled?.() ||
                typeof clipboard.get_text !== 'function'
            ) {
                resolve(null);
                return;
            }

            let settled = false;
            let timeoutId = 0;
            let cancelId = 0;

            const settle = value => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    this._tracker?.removeSource(timeoutId);
                    timeoutId = 0;
                }
                if (cancelId && cancellable) {
                    try {
                        cancellable.disconnect(cancelId);
                    } catch {
                        // Already disconnected
                    }
                    cancelId = 0;
                }
                resolve(value);
            };

            if (cancellable && typeof cancellable.connect === 'function')
                cancelId = cancellable.connect('cancelled', () => settle(null));

            timeoutId = this._tracker.timeout(CLIPBOARD_READ_TIMEOUT_MS, () => {
                timeoutId = 0;
                settle(null);
                return false;
            });

            try {
                clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                    if (this._tracker?.disposed || cancellable?.is_cancelled?.()) {
                        settle(null);
                        return;
                    }
                    settle(typeof text === 'string' ? text : null);
                });
            } catch {
                settle(null);
            }
        });

        const readClipboardPayloadAsync = async (
            cancellable = null,
            {maxImageBytes = DEFAULT_MAX_IMAGE_BYTES, maxTextBytes = MAX_TEXT_BYTES} = {}
        ) => {
            if (this._tracker?.disposed || isObjectDisposed(clipboard) || cancellable?.is_cancelled?.())
                return {kind: 'empty'};

            let mimeTypes = [];
            try {
                if (typeof clipboard.get_mimetypes === 'function')
                    mimeTypes = clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
            } catch {
                mimeTypes = [];
            }
            const hasMimeList = Array.isArray(mimeTypes) && mimeTypes.length > 0;

            // 1. Native copied file URIs (`x-special/gnome-copied-files`, `text/uri-list`)
            for (const mime of FILE_CLIPBOARD_MIMES) {
                if (cancellable?.is_cancelled?.() || this._tracker?.disposed)
                    return {kind: 'empty'};
                if (hasMimeList && !mimeTypes.includes(mime))
                    continue;
                const {bytes} = await getClipboardContentAsync(mime, maxTextBytes, cancellable);
                if (!bytes || bytes.length === 0)
                    continue;
                const parsed = parseUriList(textDecoder.decode(bytes));
                if (parsed.length > 0)
                    return {kind: 'files', uris: parsed.map(entry => entry.uri)};
            }

            // 2. Clipboard images (`image/png`, `image/jpeg`)
            for (const mime of IMAGE_CLIPBOARD_MIMES) {
                if (cancellable?.is_cancelled?.() || this._tracker?.disposed)
                    return {kind: 'empty'};
                if (hasMimeList && !mimeTypes.includes(mime))
                    continue;
                const {bytes, exceeded} = await getClipboardContentAsync(mime, maxImageBytes, cancellable);
                if (exceeded)
                    return {kind: 'image-too-large'};
                if (bytes && bytes.length > 0)
                    return {kind: 'image', mimeType: mime, bytes};
            }

            // 3. Bounded UTF-8 plain text
            for (const mime of TEXT_CLIPBOARD_MIMES) {
                if (cancellable?.is_cancelled?.() || this._tracker?.disposed)
                    return {kind: 'empty'};
                if (hasMimeList && !mimeTypes.includes(mime))
                    continue;
                const {bytes, exceeded} = await getClipboardContentAsync(mime, maxTextBytes, cancellable);
                if (exceeded)
                    return {kind: 'text-too-large'};
                if (!bytes || bytes.length === 0)
                    continue;
                const decoded = textDecoder.decode(bytes);
                if (decoded.trim())
                    return {kind: 'text', text: decoded};
            }

            if (cancellable?.is_cancelled?.() || this._tracker?.disposed)
                return {kind: 'empty'};

            const fallbackText = await getClipboardTextAsync(cancellable);
            if (typeof fallbackText === 'string' && fallbackText.trim()) {
                if (
                    fallbackText.length > maxTextBytes ||
                    textEncoder.encode(fallbackText).length > maxTextBytes
                )
                    return {kind: 'text-too-large'};
                return {kind: 'text', text: fallbackText};
            }

            return {kind: 'empty'};
        };

        const openLocalUri = uri => {
            if (typeof uri !== 'string' || !uri.startsWith('file:///'))
                return;
            const cancellable = this._tracker?.createCancellable();
            try {
                Gio.AppInfo.launch_default_for_uri_async(uri, null, cancellable, (_src, res) => {
                    try {
                        Gio.AppInfo.launch_default_for_uri_finish(res);
                    } catch {
                        // Best-effort local open; path is already copied to clipboard
                    } finally {
                        this._tracker?.releaseCancellable(cancellable);
                    }
                });
            } catch {
                this._tracker?.releaseCancellable(cancellable);
            }
        };

        const onDropRejected = ({title, message} = {}) => {
            if (!message)
                return;
            try {
                Main.notify(title || 'Nomon Shelf', String(message));
            } catch {
                // Ignore notification errors during session teardown
            }
        };

        const fileBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: 'file@nomon.local',
            dbusName: 'org.nomon.File',
            dbusPath: '/org/nomon/File',
            dbusInterface: 'org.nomon.File',
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
        });

        const openInNomonFile = async (uris, cancellable = null, options = {}) => {
            if (!Array.isArray(uris) || uris.length === 0)
                return {ok: false, reason: 'no-files'};
            const stageBackToShelf = typeof options?.stageBackToShelf === 'boolean'
                ? options.stageBackToShelf
                : Boolean(this._settings?.get_boolean?.('synergy-file-auto-stage-output'));
            const payloadJson = JSON.stringify({stageBackToShelf});
            const callMethod = (methodName, parameters) => (
                fileBridge.available
                    ? fileBridge.call(methodName, {parameters, timeoutMs: 3000, cancellable})
                    : dbusCall('org.nomon.File', '/org/nomon/File', 'org.nomon.File', methodName, {
                        parameters,
                        timeoutMs: 3000,
                        cancellable,
                    })
            );
            try {
                try {
                    await callMethod('OpenForUrisWithOptions', new GLib.Variant('(ass)', [uris, payloadJson]));
                } catch (err) {
                    const msg = String(err?.message ?? err ?? '');
                    if (/UnknownMethod|no such method/i.test(msg)) {
                        await callMethod('OpenForUris', new GLib.Variant('(as)', [uris]));
                    } else {
                        throw err;
                    }
                }
                return {ok: true, count: uris.length, reason: ''};
            } catch {
                try {
                    Main.notify(
                        this._translator.t('Nomon Shelf'),
                        this._translator.t('Nomon File is unavailable. Enable Nomon File to process shelf files.')
                    );
                } catch {
                    // Ignore notification errors during session teardown
                }
                return {ok: false, count: 0, reason: 'file-unavailable'};
            }
        };

        this._manager = new ShelfManagerService(this._tracker, this._settings, this._storage, {
            onStateChanged: state => dbusService?.emitStateChanged(state),
            onDropRejected,
            setClipboardText,
            setClipboardFiles,
            setClipboardImage,
            readClipboardPayload: readClipboardPayloadAsync,
            openLocalUri,
            openInNomonFile,
        });

        dbusService = new ShelfDbusService(this._tracker, {
            getState: () => this._manager?.getState() ?? {},
            onAddFileUri: (uri, slotIndex) => this._manager?.addFileUri(uri, slotIndex),
            onAddText: (text, slotIndex) => this._manager?.addText(text, slotIndex),
            onAddImageBase64: (mimeType, base64Data, label, slotIndex) =>
                this._manager?.addImageBase64(mimeType, base64Data, label, slotIndex),
            onAddFromClipboard: slotIndex => this._manager?.stageFromClipboard(slotIndex),
            onRemoveItem: id => this._manager?.removeItem(id),
            onTogglePin: id => this._manager?.togglePin(id),
            onMoveItem: (id, slotIndex) => this._manager?.moveItem(id, slotIndex),
            onClear: () => this._manager?.clear(),
            onActivateItem: id => this._manager?.activateItem(id),
            onRefreshFileStatus: () => this._manager?.refreshFileStatus(),
            onOpenPreferences: () => this.openPreferences(),
            onSendItemToFile: id => this._manager?.sendItemToNomonFile(id),
            onSendAllToFile: () => this._manager?.sendAllToNomonFile(),
            onCopyAll: () => this._manager?.copyAll(),
        });
        this._dbus = dbusService;
    }

    disable() {
        const isScreenLocked = Boolean(
            Main.sessionMode?.isLocked ||
            Main.sessionMode?.currentMode === 'unlock-dialog'
        );
        if (!isScreenLocked)
            this._manager?.clearUnpinnedOnLogout?.().catch?.(() => {});
        this._tracker?.dispose();
        this._tracker = null;
        this._dbus = null;
        this._manager = null;
        this._storage = null;
        this._settings = null;
    }
}
