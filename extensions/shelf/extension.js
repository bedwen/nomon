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

import {dbusCall} from './lib/shared/async.js';
import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {ShelfDbusService} from './services/shelfDbusService.js';
import {ShelfManagerService} from './services/shelfManagerService.js';
import {ShelfStorageService} from './services/shelfStorageService.js';

export default class NomonShelfExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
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

        const setClipboardImage = (mimeType, bytes) => {
            if (!mimeType || !bytes || isObjectDisposed(clipboard))
                return;
            try {
                clipboard.set_content(St.ClipboardType.CLIPBOARD, mimeType, bytes);
            } catch {
                // Ignore clipboard errors during session teardown
            }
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

        const openInNomonFile = async (uris, cancellable = null) => {
            if (!Array.isArray(uris) || uris.length === 0)
                return {ok: false, reason: 'no-files'};
            try {
                await dbusCall('org.nomon.File', '/org/nomon/File', 'org.nomon.File', 'OpenForUris', {
                    parameters: new GLib.Variant('(as)', [uris]),
                    timeoutMs: 3000,
                    cancellable,
                });
                return {ok: true, count: uris.length, reason: ''};
            } catch {
                try {
                    Main.notify('Nomon Shelf', 'Nomon File is unavailable. Enable Nomon File to process shelf files.');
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
            setClipboardImage,
            openLocalUri,
            openInNomonFile,
        });

        dbusService = new ShelfDbusService(this._tracker, {
            getState: () => this._manager?.getState() ?? {},
            onAddFileUri: (uri, slotIndex) => this._manager?.addFileUri(uri, slotIndex),
            onAddText: (text, slotIndex) => this._manager?.addText(text, slotIndex),
            onAddImageBase64: (mimeType, base64Data, label, slotIndex) =>
                this._manager?.addImageBase64(mimeType, base64Data, label, slotIndex),
            onRemoveItem: id => this._manager?.removeItem(id),
            onTogglePin: id => this._manager?.togglePin(id),
            onMoveItem: (id, slotIndex) => this._manager?.moveItem(id, slotIndex),
            onClear: () => this._manager?.clear(),
            onActivateItem: id => this._manager?.activateItem(id),
            onRefreshFileStatus: () => this._manager?.refreshFileStatus(),
            onOpenPreferences: () => this.openPreferences(),
            onSendAllToFile: () => this._manager?.sendAllToNomonFile(),
            onCopyAll: () => this._manager?.copyAll(),
        });
        this._dbus = dbusService;
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._dbus = null;
        this._manager = null;
        this._storage = null;
        this._settings = null;
    }
}
