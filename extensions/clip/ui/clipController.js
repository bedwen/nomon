/**
 * extensions/clip/ui/clipController.js
 *
 * Thin UI orchestrator coordinating ClipPaletteView, filtering, modal grab
 * lifecycle (`Shell.ActionMode.POPUP`), and narrow injected callbacks.
 * Zero `../services/` imports.
 */

import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {filterClipItems} from '../logic/clipStore.js';
import {ClipPaletteView} from './clipPaletteView.js';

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
     * @param {() => void} deps.onToggleIncognito
     * @param {() => void} deps.onClearUnpinned
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._grab = null;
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
                this._deps.onSelectItem?.(item)?.catch?.(() => {});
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

        this._tracker.addCleanup(() => this._releaseGrab());
    }

    get isOpen() {
        return this._view.isVisible;
    }

    _getActiveWorkArea() {
        const [px, py] = global.get_pointer();
        const idx = Main.layoutManager.findMonitorIndexForRect?.(px, py, 1, 1)
            ?? Main.layoutManager.primaryIndex;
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
            global.stage.set_key_focus(this._view.searchEntry);
        } catch {
            // Headless safety
        }
    }

    _releaseGrab() {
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
        this._view.renderItems(filtered);
    }

    close() {
        this._releaseGrab();
        this._view.close();
    }
}
