/**
 * services/pillSettingsCoordinator.js
 *
 * Single responsibility: own bidirectional GSettings synchronization between
 * `pill-items` and the legacy boolean toggles (`show-workspace-indicator`,
 * `show-system-stats`) with a re-entrancy guard and ResourceTracker lifecycle
 * management.
 */

import {
    DEFAULT_PILL_ITEMS,
    applyLegacyToggleToPillItems,
    arePillItemListsEqual,
    sanitizePillItems,
} from '../logic/pillCustomizationLogic.js';

const PILL_ITEMS_KEY = 'pill-items';
const SHOW_WORKSPACE_KEY = 'show-workspace-indicator';
const SHOW_STATS_KEY = 'show-system-stats';

export class PillSettingsCoordinator {
    constructor(tracker, settings, {onChange} = {}) {
        this._settings = settings;
        this._onChange = onChange ?? null;
        this._scope = tracker.createScope();
        this._syncing = false;
        this._destroyed = false;

        this._scope.connect(this._settings, `changed::${PILL_ITEMS_KEY}`, () => {
            this._handlePillItemsChanged();
        });
        this._scope.connect(this._settings, `changed::${SHOW_WORKSPACE_KEY}`, () => {
            this._handleLegacyToggleChanged('workspace', SHOW_WORKSPACE_KEY, 0);
        });
        this._scope.connect(this._settings, `changed::${SHOW_STATS_KEY}`, () => {
            this._handleLegacyToggleChanged('stats', SHOW_STATS_KEY, -1);
        });
        this._scope.addCleanup(() => {
            this._destroyed = true;
            this._onChange = null;
        });
    }

    /**
     * Reads and sanitizes the current `pill-items` list from GSettings.
     */
    getItems() {
        return sanitizePillItems(this._settings.get_strv(PILL_ITEMS_KEY));
    }

    /**
     * Returns whether the compact workspace indicator should be visible given
     * the active pill items and legacy toggle.
     */
    isWorkspaceIndicatorVisible(items = this.getItems()) {
        return items.includes('workspace') && this._settings.get_boolean(SHOW_WORKSPACE_KEY);
    }

    /**
     * Persists a sanitized `pill-items` list and synchronizes the legacy
     * boolean flags atomically under the re-entrancy guard.
     */
    setItems(nextItems, {source = 'editor'} = {}) {
        const sanitized = sanitizePillItems(nextItems);
        if (this._destroyed)
            return sanitized;

        let changed = false;
        this._withSyncGuard(() => {
            const current = this._settings.get_strv(PILL_ITEMS_KEY);
            if (!arePillItemListsEqual(current, sanitized)) {
                this._settings.set_strv(PILL_ITEMS_KEY, sanitized);
                changed = true;
            }
            if (this._syncLegacyFlagsFromItems(sanitized))
                changed = true;
        });

        if (changed || source === 'reset')
            this._notifyChange(sanitized, source);

        return sanitized;
    }

    /**
     * Restores `pill-items` and its synchronized legacy toggles to defaults.
     */
    resetItems() {
        return this.setItems(DEFAULT_PILL_ITEMS, {source: 'reset'});
    }

    /**
     * Disconnects all GSettings signal handlers cleanly. Idempotent.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._onChange = null;
        if (this._scope) {
            const scope = this._scope;
            this._scope = null;
            scope.dispose();
        }
    }

    _withSyncGuard(fn) {
        if (this._syncing)
            return false;

        this._syncing = true;
        try {
            fn();
            return true;
        } finally {
            this._syncing = false;
        }
    }

    _syncLegacyFlagsFromItems(items) {
        let changed = false;

        const wantWorkspace = items.includes('workspace');
        if (this._settings.get_boolean(SHOW_WORKSPACE_KEY) !== wantWorkspace) {
            this._settings.set_boolean(SHOW_WORKSPACE_KEY, wantWorkspace);
            changed = true;
        }

        const wantStats = items.includes('stats');
        if (this._settings.get_boolean(SHOW_STATS_KEY) !== wantStats) {
            this._settings.set_boolean(SHOW_STATS_KEY, wantStats);
            changed = true;
        }

        return changed;
    }

    _handlePillItemsChanged() {
        if (this._destroyed || this._syncing)
            return;

        let sanitized = null;
        this._withSyncGuard(() => {
            sanitized = this.getItems();
            this._syncLegacyFlagsFromItems(sanitized);
        });

        if (sanitized)
            this._notifyChange(sanitized, 'settings');
    }

    _handleLegacyToggleChanged(itemId, settingKey, insertIndex) {
        if (this._destroyed || this._syncing)
            return;

        let activeItems = null;
        this._withSyncGuard(() => {
            const enabled = this._settings.get_boolean(settingKey);
            const currentItems = this.getItems();
            const next = applyLegacyToggleToPillItems(currentItems, itemId, enabled, insertIndex);
            activeItems = next.items;
            if (next.changed)
                this._settings.set_strv(PILL_ITEMS_KEY, activeItems);
            this._syncLegacyFlagsFromItems(activeItems);
        });

        if (activeItems)
            this._notifyChange(activeItems, 'settings');
    }

    _notifyChange(items, source) {
        if (this._destroyed || typeof this._onChange !== 'function')
            return;

        this._onChange({
            items: [...items],
            showWorkspaceIndicator: this.isWorkspaceIndicatorVisible(items),
            showSystemStats: items.includes('stats') && this._settings.get_boolean(SHOW_STATS_KEY),
            source,
        });
    }
}
