/**
 * extensions/clip/ui/clipController.js
 *
 * Thin UI orchestrator coordinating ClipPaletteView, filtering, modal grab
 * lifecycle (`Shell.ActionMode.POPUP`), and narrow injected callbacks.
 * Zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {PopupModalSession, getWorkAreaAtPointer} from '../lib/shared/popupModal.js';
import {ClipSearchCache} from '../logic/clipStore.js';
import {resolveSelectBehavior} from '../logic/textTransformLogic.js';
import {ClipPaletteView} from './clipPaletteView.js';

// Wait past the palette close animation (NOMON_MOTION.microMs = 120 ms) before
// triggering auto-paste so the previous window reliably regains focus first.
const AUTO_PASTE_CLOSE_DELAY_MS = NOMON_MOTION.microMs + 20;

export class ClipController {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} deps
     * @param {() => Array<object>} deps.getItems
     * @param {() => boolean} deps.isIncognito
     * @param {() => boolean} deps.isAutoPasteEnabled
     * @param {() => boolean} [deps.isAutoPasteAvailable]
     * @param {() => number} [deps.getMaxTextBytes]
     * @param {(item: object, options?: {autoPaste?: boolean, invertAutoPaste?: boolean}) => Promise<void>} deps.onSelectItem
     * @param {(text: string) => Promise<boolean>} [deps.onCopyText]
     * @param {(item: object) => void} deps.onTogglePin
     * @param {(item: object, nextText: string) => object} [deps.onUpdateItemText]
     * @param {(item: object) => void} deps.onDeleteItem
     * @param {(item: object) => Promise<void>} deps.onSendToNomonFile
     * @param {(item: object) => Promise<void>} [deps.onSendToShelf]
     * @param {() => boolean} [deps.isShelfBridgeAvailable]
     * @param {(imageFile: string) => (string|null)} [deps.resolveImagePath]
     * @param {(imageFile: string) => (string|null)} [deps.resolveThumbPath]
     * @param {(imageFile: string, cancellable?: Gio.Cancellable|null) => Promise<string|null>} [deps.ensureThumbnail]
     * @param {() => void} deps.onToggleIncognito
     * @param {() => void} deps.onClearUnpinned
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._pendingSelectTimerId = 0;
        this._query = '';
        this._tab = 'all';
        this._searchCache = new ClipSearchCache();

        this._view = new ClipPaletteView(tracker, {
            translator: this._deps.translator ?? null,
            onQueryChanged: query => {
                this._query = query ?? '';
                this.refresh();
            },
            onTabChanged: tab => {
                this._tab = tab;
                this._view.setActiveTab(tab);
                this.refresh();
            },
            onSelectItem: (item, options = {}) => {
                this.close();
                this._clearPendingSelectTimer();
                const behavior = resolveSelectBehavior({
                    autoPaste: this._deps.isAutoPasteEnabled?.(),
                    shiftPressed: Boolean(options?.invertAutoPaste),
                });
                const selectOptions = {
                    autoPaste: behavior.autoPaste,
                    invertAutoPaste: behavior.inverted,
                };
                if (behavior.autoPaste) {
                    this._pendingSelectTimerId = this._tracker.timeout(
                        AUTO_PASTE_CLOSE_DELAY_MS,
                        () => {
                            this._pendingSelectTimerId = 0;
                            if (!this._tracker.disposed)
                                this._deps.onSelectItem?.(item, selectOptions)?.catch?.(() => {});
                            return false;
                        }
                    );
                } else {
                    this._deps.onSelectItem?.(item, selectOptions)?.catch?.(() => {});
                }
            },
            getMaxTextBytes: () => this._deps.getMaxTextBytes?.(),
            onCopyText: text => this._deps.onCopyText?.(text),
            onTogglePin: item => {
                this._deps.onTogglePin?.(item);
                this.refresh();
            },
            onUpdateItemText: (item, nextText) => {
                const result = this._deps.onUpdateItemText?.(item, nextText) ?? {
                    updated: false,
                    merged: false,
                    item: null,
                    reason: 'not-found',
                };
                if (result.updated) {
                    this._searchCache.reset();
                    this.refresh();
                }
                return result;
            },
            onDeleteItem: item => {
                this._deps.onDeleteItem?.(item);
                this.refresh();
            },
            onSendToNomonFile: item => {
                this.close();
                this._deps.onSendToNomonFile?.(item)?.catch?.(() => {});
            },
            onSendToShelf: item => {
                this._deps.onSendToShelf?.(item)?.catch?.(() => {});
            },
            resolveImagePath: imageFile => this._deps.resolveImagePath?.(imageFile) ?? null,
            resolveThumbPath: imageFile => this._deps.resolveThumbPath?.(imageFile) ?? null,
            ensureThumbnail: typeof this._deps.ensureThumbnail === 'function'
                ? (imageFile, cancellable) => this._deps.ensureThumbnail(imageFile, cancellable)
                : null,
            onToggleIncognito: () => {
                this._deps.onToggleIncognito?.();
                this._view.setIncognito(this._deps.isIncognito());
            },
            onClearUnpinned: () => {
                this._deps.onClearUnpinned?.();
                this.refresh();
            },
            onDismiss: () => this.close(),
        });

        this._modal = new PopupModalSession(tracker, {
            getActor: () => this._view.actor,
            getFocusActor: () => this._view.searchEntry,
            isVisible: () => this._view.isVisible,
            onDismiss: () => this.close(),
            pushModal: (actor, params) => Main.pushModal(actor, params),
            popModal: grab => Main.popModal(grab),
            stage: global.stage,
            overview: Main.overview,
            layoutManager: Main.layoutManager,
            Clutter,
            actionMode: Shell.ActionMode.POPUP,
            dismissOnOutsidePress: true,
            dismissOnEscape: false,
            dismissOnFocusLoss: true,
            dismissOnOverview: true,
            dismissOnMonitorsChanged: true,
        });

        this._tracker.addCleanup(() => {
            this._clearPendingSelectTimer();
            this._searchCache.reset();
        });
    }

    _clearPendingSelectTimer() {
        if (this._pendingSelectTimerId) {
            this._tracker.removeSource(this._pendingSelectTimerId);
            this._pendingSelectTimerId = 0;
        }
    }

    get isOpen() {
        return this._view.isVisible;
    }

    _getActiveWorkArea() {
        return getWorkAreaAtPointer({
            getPointer: () => global.get_pointer(),
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });
    }

    toggle() {
        if (this._view.isVisible)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._tracker.disposed)
            return;

        this._clearPendingSelectTimer();
        this._searchCache.reset();
        this._query = '';
        this._tab = 'all';
        this._view.setActiveTab(this._tab);
        this._view.open(this._getActiveWorkArea(), {
            incognito: this._deps.isIncognito(),
            autoPaste: this._deps.isAutoPasteEnabled(),
            autoPasteAvailable: typeof this._deps.isAutoPasteAvailable === 'function'
                ? Boolean(this._deps.isAutoPasteAvailable())
                : true,
            shelfBridgeAvailable: Boolean(this._deps.isShelfBridgeAvailable?.()),
        });
        this.refresh();
        if (!this._modal.acquire()) {
            this.close();
            return;
        }
    }

    setAutoPasteState(autoPaste, autoPasteAvailable = true) {
        this._view?.setAutoPasteLabel?.(autoPaste, autoPasteAvailable);
    }

    setShelfBridgeAvailable(available) {
        this._view?.setShelfBridgeAvailable?.(Boolean(available));
    }

    refresh() {
        if (!this._view.isVisible)
            return;
        const filtered = this._searchCache.filter(this._deps.getItems(), {
            query: this._query,
            tab: this._tab,
        });
        this._view.renderItems(filtered, {
            query: this._query,
            tab: this._tab,
        });
    }

    close() {
        this._searchCache.reset();
        this._modal.release();
        this._view.close();
    }
}
