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
const INITIAL_QUERY_PREPARE_TIMEOUT_MS = 60;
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
        this._lastCompletedQuery = null;
        this._queryGeneration = 0;
        this._executeGeneration = 0;
        this._activateGeneration = 0;
        this._openGeneration = 0;
        this._queryTimerId = 0;
        this._prepareTimerId = 0;
        this._autoCloseTimerId = 0;
        this._inFlightQueryPromise = null;
        this._inFlightQueryText = null;
        this._isOpening = false;
        this._activeCategories = null;

        this._view = new CommandPaletteView(tracker, {
            translator: this._deps.translator ?? null,
            onQueryChanged: query => {
                this._clearAutoCloseTimer();
                this._activateGeneration += 1;
                this._view.clearStatus();
                this._query = query ?? '';
                this._scheduleQuery();
            },
            onExecuteItem: item => {
                this._executeItem(item);
            },
            onActivate: currentEntryText => {
                this._handleActivate(currentEntryText).catch(() => {});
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
            dismissOnEscape: true,
            dismissOnFocusLoss: true,
            dismissOnOverview: true,
            dismissOnMonitorsChanged: true,
        });

        this._tracker.addCleanup(() => {
            this._clearAutoCloseTimer();
            this._cancelScheduledQuery();
            this._clearPrepareTimer();
            this._queryGeneration += 1;
            this._executeGeneration += 1;
            this._activateGeneration += 1;
            this._openGeneration += 1;
            this._isOpening = false;
            this._inFlightQueryPromise = null;
            this._inFlightQueryText = null;
            this._query = '';
            this._lastCompletedQuery = null;
            this._activeCategories = null;
        });
    }

    _clearAutoCloseTimer() {
        if (this._autoCloseTimerId) {
            this._tracker.removeSource(this._autoCloseTimerId);
            this._autoCloseTimerId = 0;
        }
    }

    _cancelScheduledQuery() {
        if (this._queryTimerId) {
            this._tracker.removeSource(this._queryTimerId);
            this._queryTimerId = 0;
        }
    }

    _clearPrepareTimer() {
        if (this._prepareTimerId) {
            this._tracker.removeSource(this._prepareTimerId);
            this._prepareTimerId = 0;
        }
    }

    _scheduleQuery() {
        this._cancelScheduledQuery();
        if (this._tracker.disposed)
            return;
        this._queryTimerId = this._tracker.timeout(QUERY_DEBOUNCE_MS, () => {
            this._queryTimerId = 0;
            this._runQuery().catch(() => {});
            return false;
        });
    }

    get isOpen() {
        return this._view.isVisible || this._isOpening;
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
        this._cancelScheduledQuery();
        this._clearPrepareTimer();
        const openGen = ++this._openGeneration;
        this._activateGeneration += 1;
        this._isOpening = true;

        this.applyAppearance();
        this._activeCategories = Array.isArray(this._deps.getActiveCategories?.())
            ? this._deps.getActiveCategories()
            : null;
        this._view.setAvailableCategories(this._activeCategories);
        this._view.clearStatus();
        this._query = '';
        this._lastCompletedQuery = null;
        this._view.clearQuery();
        this._view.setActiveCategory(null);

        const workArea = getWorkAreaAtPointer({
            getPointer: () => global.get_pointer(),
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });

        let settled = false;
        const finishOpen = () => {
            if (settled)
                return;
            settled = true;
            this._clearPrepareTimer();
            if (this._tracker.disposed || openGen !== this._openGeneration) {
                this._isOpening = false;
                return;
            }
            this._isOpening = false;
            this._view.open(workArea);
            if (!this._modal.acquire()) {
                this.close();
                return;
            }
        };

        const initialQuery = this._runQuery().catch(() => false);
        this._prepareTimerId = this._tracker.timeout(INITIAL_QUERY_PREPARE_TIMEOUT_MS, () => {
            this._prepareTimerId = 0;
            finishOpen();
            return false;
        });
        initialQuery.then(() => finishOpen(), () => finishOpen());
    }

    close() {
        this._clearAutoCloseTimer();
        this._cancelScheduledQuery();
        this._clearPrepareTimer();
        const wasOpening = this._isOpening;
        this._isOpening = false;
        this._openGeneration += 1;
        this._queryGeneration += 1;
        this._executeGeneration += 1;
        this._activateGeneration += 1;
        this._inFlightQueryPromise = null;
        this._inFlightQueryText = null;
        this._lastCompletedQuery = null;

        if (!this._view.isVisible && !this._modal.isActive && !wasOpening)
            return;

        this._view.clearStatus();
        this._modal.release();
        this._view.close();
    }

    async _handleActivate(currentEntryText) {
        if (this._tracker.disposed || !this.isOpen)
            return;

        const activateGen = ++this._activateGeneration;
        const latestQuery = typeof currentEntryText === 'string' ? currentEntryText : this._query;
        const hasPendingDebounce = this._queryTimerId !== 0;
        const queryChanged = latestQuery !== this._lastCompletedQuery;
        const hasInFlight = this._inFlightQueryPromise !== null;

        if (hasPendingDebounce || queryChanged || hasInFlight) {
            this._cancelScheduledQuery();
            this._query = latestQuery;

            const completed = (!hasPendingDebounce && !queryChanged && hasInFlight &&
                this._inFlightQueryText === latestQuery)
                ? await this._inFlightQueryPromise
                : await this._runQuery();

            if (!completed || this._tracker.disposed || !this.isOpen ||
                activateGen !== this._activateGeneration)
                return;

            const freshItem = this._view.getSelectedItem();
            if (freshItem)
                await this._executeItem(freshItem);
            return;
        }

        const selected = this._view.getSelectedItem();
        if (selected)
            await this._executeItem(selected);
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

    _runQuery() {
        if (this._tracker.disposed || !this.isOpen)
            return Promise.resolve(false);

        const generation = ++this._queryGeneration;
        const activeQuery = this._query;
        this._inFlightQueryText = activeQuery;

        const promise = (async () => {
            try {
                const response = await this._deps.onQuery?.(activeQuery);
                if (this._tracker.disposed || !this.isOpen || generation !== this._queryGeneration)
                    return false;

                this._lastCompletedQuery = activeQuery;
                this._view.setActiveCategory(response?.parsed?.category ?? null);
                this._view.setResults(response?.results ?? [], {
                    query: activeQuery,
                    parsed: response?.parsed ?? null,
                    activeCategories: this._activeCategories,
                });
                return true;
            } catch {
                return false;
            } finally {
                if (this._inFlightQueryPromise === promise) {
                    this._inFlightQueryPromise = null;
                    this._inFlightQueryText = null;
                }
            }
        })();

        this._inFlightQueryPromise = promise;
        return promise;
    }
}
