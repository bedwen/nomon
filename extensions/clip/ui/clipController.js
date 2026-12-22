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
import {filterClipItems} from '../logic/clipStore.js';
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
     * @param {(item: object) => Promise<void>} deps.onSelectItem
     * @param {(item: object) => void} deps.onTogglePin
     * @param {(item: object) => void} deps.onDeleteItem
     * @param {(item: object) => Promise<void>} deps.onSendToNomonFile
     * @param {(imageFile: string) => (string|null)} [deps.resolveImagePath]
     * @param {() => void} deps.onToggleIncognito
     * @param {() => void} deps.onClearUnpinned
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._grab = null;
        this._stageCaptureId = 0;
        this._pendingSelectTimerId = 0;
        this._query = '';
        this._tab = 'all';

        this._view = new ClipPaletteView(tracker, {
            onQueryChanged: query => {
                this._query = query ?? '';
                this.refresh();
            },
            onTabChanged: tab => {
                this._tab = tab;
                this._view.setActiveTab(tab);
                this.refresh();
            },
            onSelectItem: item => {
                this.close();
                this._clearPendingSelectTimer();
                if (this._deps.isAutoPasteEnabled?.()) {
                    this._pendingSelectTimerId = this._tracker.timeout(
                        AUTO_PASTE_CLOSE_DELAY_MS,
                        () => {
                            this._pendingSelectTimerId = 0;
                            if (!this._tracker.disposed)
                                this._deps.onSelectItem?.(item)?.catch?.(() => {});
                            return false;
                        }
                    );
                } else {
                    this._deps.onSelectItem?.(item)?.catch?.(() => {});
                }
            },
            onTogglePin: item => {
                this._deps.onTogglePin?.(item);
                this.refresh();
            },
            onDeleteItem: item => {
                this._deps.onDeleteItem?.(item);
                this.refresh();
            },
            onSendToNomonFile: item => {
                this.close();
                this._deps.onSendToNomonFile?.(item)?.catch?.(() => {});
            },
            resolveImagePath: imageFile => this._deps.resolveImagePath?.(imageFile) ?? null,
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

        this._tracker.addCleanup(() => {
            this._clearPendingSelectTimer();
            this._releaseGrab();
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
        const [px, py] = global.get_pointer();
        let idx = Main.layoutManager.primaryIndex;
        try {
            const rect = new Mtk.Rectangle({
                x: Math.round(px),
                y: Math.round(py),
                width: 1,
                height: 1,
            });
            const found = global.display?.get_monitor_index_for_rect?.(rect);
            if (Number.isInteger(found) && found >= 0)
                idx = found;
        } catch {
            idx = Main.layoutManager.primaryIndex;
        }
        return Main.layoutManager.getWorkAreaForMonitor(idx);
    }

    _acquireGrab() {
        this._releaseGrab();
        try {
            this._grab = Main.pushModal(this._view.actor, {
                actionMode: Shell.ActionMode.POPUP,
            });
        } catch {
            this._grab = null;
        }
        try {
            this._stageCaptureId = this._tracker.connect(
                global.stage,
                'captured-event',
                (_stage, event) => this._onStageCapturedEvent(event)
            );
        } catch {
            this._stageCaptureId = 0;
        }
        try {
            global.stage.set_key_focus(this._view.searchEntry);
        } catch {
            // Headless safety
        }
    }

    _onStageCapturedEvent(event) {
        if (!this._view.isVisible)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.TOUCH_BEGIN)
            return Clutter.EVENT_PROPAGATE;
        const [ex, ey] = event.get_coords();
        const [rx, ry] = this._view.actor.get_transformed_position();
        const [rw, rh] = this._view.actor.get_transformed_size();
        const inside = ex >= rx && ex <= rx + rw && ey >= ry && ey <= ry + rh;
        if (!inside) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _releaseGrab() {
        if (this._stageCaptureId) {
            this._tracker.disconnect(global.stage, this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        try {
            Main.popModal(grab);
        } catch {
            // Already popped
        }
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
        this._query = '';
        this._tab = 'all';
        this._view.setActiveTab(this._tab);
        this._view.open(this._getActiveWorkArea(), {
            incognito: this._deps.isIncognito(),
            autoPaste: this._deps.isAutoPasteEnabled(),
        });
        this.refresh();
        this._acquireGrab();
    }

    refresh() {
        if (!this._view.isVisible)
            return;
        const filtered = filterClipItems(this._deps.getItems(), {
            query: this._query,
            tab: this._tab,
        });
        this._view.renderItems(filtered, {
            query: this._query,
            tab: this._tab,
        });
    }

    close() {
        this._releaseGrab();
        this._view.close();
    }
}
