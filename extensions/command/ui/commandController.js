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
import {normalizeExecutionResult} from '../logic/providerRegistryLogic.js';
import {CommandPaletteView} from './commandPaletteView.js';

const QUERY_DEBOUNCE_MS = 35;
const AUTO_CLOSE_FEEDBACK_MS = 650;

export class CommandController {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} deps
     * @param {(query: string) => Promise<{parsed: object, results: Array<object>}>} deps.onQuery
     * @param {(item: object) => (object|boolean|void|Promise<object|boolean|void>)} deps.onExecute
     * @param {() => {showCategoryHints: boolean, compactMode: boolean}} [deps.getAppearance]
     * @param {() => string[]} [deps.getActiveCategories]
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._query = '';
        this._queryGeneration = 0;
        this._executeGeneration = 0;
        this._autoCloseTimerId = 0;
        this._activeCategories = null;

        this._scheduleQuery = this._tracker.debounce(QUERY_DEBOUNCE_MS, () => {
            this._runQuery().catch(() => {});
        });

        this._view = new CommandPaletteView(tracker, {
            onQueryChanged: query => {
                this._clearAutoCloseTimer();
                this._view.clearStatus();
                this._query = query ?? '';
                this._scheduleQuery();
            },
            onExecuteItem: item => {
                this._executeItem(item);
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
            this._clearAutoCloseTimer();
            this._queryGeneration += 1;
            this._executeGeneration += 1;
            this._query = '';
            this._activeCategories = null;
        });
    }

    _clearAutoCloseTimer() {
        if (this._autoCloseTimerId) {
            this._tracker.removeSource(this._autoCloseTimerId);
            this._autoCloseTimerId = 0;
        }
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

    syncActiveCategories() {
        if (this._tracker.disposed)
            return;
        const categories = this._deps.getActiveCategories?.();
        this._activeCategories = Array.isArray(categories) ? categories : null;
        this._view.setAvailableCategories(this._activeCategories);
        if (this.isOpen)
            this._runQuery().catch(() => {});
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

        this._clearAutoCloseTimer();
        this.applyAppearance();
        this._activeCategories = Array.isArray(this._deps.getActiveCategories?.())
            ? this._deps.getActiveCategories()
            : null;
        this._view.setAvailableCategories(this._activeCategories);
        this._view.clearStatus();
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
        this._clearAutoCloseTimer();
        if (!this.isOpen && !this._modal.isActive)
            return;
        this._queryGeneration += 1;
        this._executeGeneration += 1;
        this._view.clearStatus();
        this._modal.release();
        this._view.close();
    }

    async _executeItem(item) {
        if (this._tracker.disposed || !this.isOpen || !item)
            return;

        this._clearAutoCloseTimer();
        const generation = ++this._executeGeneration;
        let rawResult;
        try {
            rawResult = await this._deps.onExecute?.(item);
        } catch (err) {
            rawResult = {
                ok: false,
                message: err?.message ? String(err.message) : `Failed to run "${item.title || 'action'}"`,
                keepOpen: true,
            };
        }

        if (this._tracker.disposed || !this.isOpen || generation !== this._executeGeneration)
            return;

        const result = normalizeExecutionResult(rawResult, `Failed to run "${item.title || 'action'}"`);
        if (!result.ok) {
            this._view.showStatus({
                ok: false,
                message: result.message || 'Action failed',
            });
            return;
        }

        if (result.keepOpen && result.message) {
            this._view.showStatus({
                ok: true,
                message: result.message,
            });
            this._autoCloseTimerId = this._tracker.timeout(AUTO_CLOSE_FEEDBACK_MS, () => {
                this._autoCloseTimerId = 0;
                this.close();
                return false;
            });
            return;
        }

        this.close();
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
        this._view.setResults(response?.results ?? [], {
            query: activeQuery,
            parsed: response?.parsed ?? null,
            activeCategories: this._activeCategories,
        });
    }
}
