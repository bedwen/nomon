/**
 * extensions/command/ui/commandController.js
 *
 * Thin UI orchestrator coordinating CommandPaletteView, PopupModalSession
 * (`Shell.ActionMode.POPUP`), debounced async query execution with generation
 * guards, and result activation.
 *
 * Zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PopupModalSession, getWorkAreaAtPointer} from '../lib/shared/popupModal.js';
import {CommandPaletteView} from './commandPaletteView.js';

const QUERY_DEBOUNCE_MS = 35;

export class CommandController {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} deps
     * @param {(query: string) => Promise<{parsed: object, results: Array<object>}>} deps.onQuery
     * @param {(item: object) => (void|Promise<void>)} deps.onExecute
     * @param {() => {showCategoryHints: boolean, compactMode: boolean}} [deps.getAppearance]
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._query = '';
        this._queryGeneration = 0;

        this._scheduleQuery = this._tracker.debounce(QUERY_DEBOUNCE_MS, () => {
            this._runQuery().catch(() => {});
        });

        this._view = new CommandPaletteView(tracker, {
            onQueryChanged: query => {
                this._query = query ?? '';
                this._scheduleQuery();
            },
            onExecuteItem: item => {
                this.close();
                if (item)
                    Promise.resolve(this._deps.onExecute?.(item)).catch(() => {});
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
            Clutter,
            actionMode: Shell.ActionMode.POPUP,
            dismissOnOutsidePress: true,
            dismissOnEscape: true,
            dismissOnFocusLoss: true,
        });

        this._tracker.addCleanup(() => {
            this._queryGeneration += 1;
            this._query = '';
        });
    }

    get isOpen() {
        return this._view.isVisible;
    }

    applyAppearance() {
        if (this._tracker.disposed)
            return;
        const appearance = this._deps.getAppearance?.() ?? {};
        this._view.setAppearance(appearance);
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._tracker.disposed)
            return;

        this.applyAppearance();
        this._query = '';
        this._view.clearQuery();
        this._view.setActiveCategory(null);

        const workArea = getWorkAreaAtPointer({
            getPointer: () => global.get_pointer(),
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });

        this._view.open(workArea);
        this._modal.acquire();
        this._runQuery().catch(() => {});
    }

    close() {
        if (!this.isOpen && !this._modal.isActive)
            return;
        this._queryGeneration += 1;
        this._modal.release();
        this._view.close();
    }

    async _runQuery() {
        if (this._tracker.disposed || !this.isOpen)
            return;

        const generation = ++this._queryGeneration;
        const activeQuery = this._query;

        const response = await this._deps.onQuery?.(activeQuery);
        if (this._tracker.disposed || !this.isOpen || generation !== this._queryGeneration)
            return;

        this._view.setActiveCategory(response?.parsed?.category ?? null);
        this._view.setResults(response?.results ?? [], {query: activeQuery});
    }
}
