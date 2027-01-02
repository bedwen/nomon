/**
 * extensions/clip/extension.js
 *
 * Thin composition root for Nomon Clip.
 * Zero subprocesses, zero synchronous I/O, strict ResourceTracker lifecycle.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createDbusProxy, dbusCall} from './lib/shared/async.js';
import {DbusCompanionBridge} from './lib/shared/dbusCompanionBridge.js';
import {ResourceTracker} from './lib/shared/lifecycle.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {
    formatNomonFileHandoffNotice,
    formatShelfHandoffNotice,
} from './logic/clipClassifier.js';
import {
    addClipItem,
    clearUnpinnedItems,
    filterClipItems,
    removeClipItem,
    togglePinItem,
    updateClipItemText,
} from './logic/clipStore.js';
import {resolveSelectBehavior} from './logic/textTransformLogic.js';
import {
    AUTO_PASTE_STATUS_KEY,
    formatVirtualPasteErrorNotice,
} from './logic/virtualPaste.js';
import {ClipDbusService} from './services/clipDbusService.js';
import {ClipKeybindingService} from './services/clipKeybindingService.js';
import {
    ClipShelfBridgeService,
    SHELF_DBUS_INTERFACE,
    SHELF_DBUS_NAME,
    SHELF_DBUS_PATH,
    SHELF_EXTENSION_UUID,
} from './services/clipShelfBridgeService.js';
import {ClipStorageService} from './services/clipStorageService.js';
import {ClipboardMonitorService} from './services/clipboardMonitorService.js';
import {VirtualPasteService} from './services/virtualPasteService.js';
import {ClipController} from './ui/clipController.js';

export default class NomonClipExtension extends Extension {
    enable() {
        this.initTranslations();
        const _ = s => this.gettext(s);
        this._translator = {
            t: _,
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'clip');
        this._items = [];

        const storage = new ClipStorageService();
        const virtualPaste = new VirtualPasteService(this._tracker, this._settings, {
            onError: message => {
                if (!this._tracker?.disposed)
                    Main.notify(_('Nomon Clip'), formatVirtualPasteErrorNotice(message));
            },
        });
        this._virtualPaste = virtualPaste;

        const isAutoPasteAvailable = () => {
            if (!this._virtualPaste?.isAvailable)
                return false;
            try {
                const status = this._settings?.get_string?.(AUTO_PASTE_STATUS_KEY) ?? '';
                return status.trim().length === 0;
            } catch {
                return Boolean(this._virtualPaste?.isAvailable);
            }
        };

        const syncAutoPasteState = () => {
            this._controller?.setAutoPasteState(
                this._settings.get_boolean('auto-paste'),
                isAutoPasteAvailable()
            );
        };

        this._tracker.connect(this._settings, 'changed::auto-paste', () => {
            const enabled = this._settings.get_boolean('auto-paste');
            this._virtualPaste?.resetNotificationState();
            if (enabled)
                this._virtualPaste?.checkAvailability();
            else
                this._virtualPaste?.releaseDevice();
            syncAutoPasteState();
        });

        this._tracker.connect(this._settings, `changed::${AUTO_PASTE_STATUS_KEY}`, () => {
            syncAutoPasteState();
        });

        const storageCancellable = this._tracker.createCancellable();

        const persistDebounced = this._tracker.debounce(250, () => {
            if (!this._settings.get_boolean('persist-history'))
                return;
            storage.saveHistory(this._items, storageCancellable).catch(() => {});
        });

        const cleanupOrphansDebounced = this._tracker.debounce(500, () => {
            if (this._tracker.disposed)
                return;
            storage.cleanupOrphanImages(this._items, storageCancellable).catch(() => {});
        });

        const deleteImagesIfUnused = filenames => {
            if (!filenames || filenames.length === 0)
                return;
            const active = new Set(this._items.map(i => i.imageFile).filter(Boolean));
            const stale = filenames.filter(name => !active.has(name));
            if (stale.length > 0)
                storage.deleteImages(stale, storageCancellable).catch(() => {});
            cleanupOrphansDebounced();
        };

        const monitor = new ClipboardMonitorService(this._tracker, this._settings, storage, {
            onItemCaptured: candidate => {
                const maxHistory = this._settings.get_int('max-history-items');
                const {items, evictedImageFiles} = addClipItem(this._items, candidate, {maxHistory});
                this._items = items;
                deleteImagesIfUnused(evictedImageFiles);
                persistDebounced();
                this._controller?.refresh();
            },
        });

        let shelfBridgeService = null;
        const shelfDbusBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: SHELF_EXTENSION_UUID,
            dbusName: SHELF_DBUS_NAME,
            dbusPath: SHELF_DBUS_PATH,
            dbusInterface: SHELF_DBUS_INTERFACE,
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
            onAttached: () => shelfBridgeService?.notifyAvailabilityChanged(),
            onUnavailable: () => shelfBridgeService?.notifyAvailabilityChanged(),
        });

        shelfBridgeService = new ClipShelfBridgeService(this._tracker, this._settings, {
            resolveImagePath: imageFile => storage.getImagePath(imageFile),
            bridge: shelfDbusBridge,
            onAvailabilityChanged: available => {
                this._controller?.setShelfBridgeAvailable(available);
            },
        });

        const controller = new ClipController(this._tracker, {
            translator: this._translator,
            getItems: () => this._items,
            isIncognito: () => this._settings.get_boolean('incognito-mode'),
            isAutoPasteEnabled: () => this._settings.get_boolean('auto-paste'),
            isAutoPasteAvailable,
            getMaxTextBytes: () => this._settings.get_int('max-text-bytes'),
            onSelectItem: async (item, options = {}) => {
                const stripTrailingNewline = this._settings.get_boolean('strip-trailing-newline');
                const restored = await monitor.restoreToClipboard(item, {stripTrailingNewline});
                if (!restored) {
                    Main.notifyError('Nomon Clip', 'Failed to restore clipboard entry.');
                    return;
                }
                const shouldAutoPaste = typeof options?.autoPaste === 'boolean'
                    ? options.autoPaste
                    : resolveSelectBehavior({
                        autoPaste: this._settings.get_boolean('auto-paste'),
                        shiftPressed: Boolean(options?.invertAutoPaste),
                    }).autoPaste;
                if (shouldAutoPaste)
                    virtualPaste.schedulePaste();
            },
            onCopyText: async text => monitor.restoreToClipboard(
                {kind: 'text', text},
                {stripTrailingNewline: false}
            ),
            onTogglePin: item => {
                this._items = togglePinItem(this._items, item.id);
                persistDebounced();
            },
            onUpdateItemText: (item, nextText) => {
                const result = updateClipItemText(this._items, item.id, nextText);
                if (result.updated) {
                    this._items = result.items;
                    persistDebounced();
                }
                return result;
            },
            onDeleteItem: item => {
                const {items, removedImageFile} = removeClipItem(this._items, item.id);
                this._items = items;
                if (removedImageFile)
                    deleteImagesIfUnused([removedImageFile]);
                else
                    cleanupOrphansDebounced();
                persistDebounced();
            },
            onSendToNomonFile: async item => {
                const res = await monitor.openInNomonFile(item, storageCancellable);
                if (!res?.ok)
                    Main.notify('Nomon Clip', formatNomonFileHandoffNotice(res?.reason));
            },
            isShelfBridgeAvailable: () => Boolean(shelfBridgeService?.isAvailable()),
            onSendToShelf: async item => {
                const res = await shelfBridgeService?.sendItem(item, storageCancellable);
                if (res?.ok)
                    Main.notify('Nomon Clip', 'Sent item to Nomon Shelf.');
                else if (res?.reason !== 'disposed')
                    Main.notify('Nomon Clip', formatShelfHandoffNotice(res?.reason));
            },
            resolveImagePath: imageFile => storage.getImagePath(imageFile),
            resolveThumbPath: imageFile => storage.getThumbPath(imageFile),
            ensureThumbnail: (imageFile, cancellable) => storage.ensureThumbnail(imageFile, cancellable, {
                maxImageBytes: this._settings.get_int('max-image-bytes'),
            }),
            onToggleIncognito: () => {
                const next = !this._settings.get_boolean('incognito-mode');
                this._settings.set_boolean('incognito-mode', next);
            },
            onClearUnpinned: () => {
                const {items, removedImageFiles} = clearUnpinnedItems(this._items);
                this._items = items;
                if (removedImageFiles.length > 0)
                    deleteImagesIfUnused(removedImageFiles);
                else
                    cleanupOrphansDebounced();
                persistDebounced();
            },
        });
        this._controller = controller;

        new ClipKeybindingService(this._tracker, this._settings, {
            onToggle: () => controller.toggle(),
        });

        new ClipDbusService(this._tracker, {
            onToggle: () => controller.toggle(),
            onOpen: () => controller.open(),
            onClose: () => controller.close(),
            onSearchHistory: (query, limit) => filterClipItems(this._items, {query, tab: 'all'}).slice(0, limit),
            onActivateEntry: async id => {
                const entry = this._items.find(item => item && item.id === id);
                if (!entry)
                    return false;
                const stripTrailingNewline = this._settings.get_boolean('strip-trailing-newline');
                return monitor.restoreToClipboard(entry, {stripTrailingNewline});
            },
        });

        // Load persisted history asynchronously without blocking enable()
        if (this._settings.get_boolean('persist-history')) {
            storage.loadHistory(storageCancellable).then(loaded => {
                if (this._tracker.disposed)
                    return;
                if (loaded.length > 0) {
                    let merged = loaded;
                    for (const live of this._items) {
                        merged = addClipItem(merged, live, {
                            maxHistory: this._settings.get_int('max-history-items'),
                        }).items;
                    }
                    this._items = merged;
                    controller.refresh();
                }
                storage.cleanupOrphanImages(this._items, storageCancellable).catch(() => {});
            }).catch(() => {});
        }
    }

    disable() {
        this._controller?.close();
        this._controller = null;
        this._virtualPaste?.dispose();
        this._virtualPaste = null;
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
        this._items = [];
    }
}
