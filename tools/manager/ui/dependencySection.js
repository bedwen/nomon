/**
 * tools/manager/ui/dependencySection.js
 *
 * Offline CLI Dependencies & Security Updates PreferencesGroup builder
 * and in-place row reconciler for Nomon Manager.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {getDependenciesForExtension} from '../../../shared/packageUpdatesLogic.js';
import {applyToneClass, setButtonAccessibleLabel, setLabelIfChanged} from './uiHelpers.js';

/**
 * Builds the CLI Dependencies & Security Updates PreferencesGroup and its header buttons.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {() => object|null} options.getSelectedExtension
 * @param {() => void} [options.onOpenSoftwareUpdates]
 * @param {(uuid: string) => void} [options.onRefreshDependencies]
 * @returns {{group: Adw.PreferencesGroup, updatesBtn: Gtk.Button, refreshBtn: Gtk.Button}}
 */
export function buildDependencySection({
    tracker,
    getSelectedExtension,
    onOpenSoftwareUpdates,
    onRefreshDependencies,
}) {
    const group = new Adw.PreferencesGroup({
        title: 'CLI Dependencies &amp; Security Updates',
        description: 'Checked offline from your local package cache without network access.',
        visible: false,
    });

    const headerBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    const updatesBtn = new Gtk.Button({
        label: 'Software Updates',
        valign: Gtk.Align.CENTER,
        visible: false,
        css_classes: ['suggested-action', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(updatesBtn, 'Open Software Updates', 'Open system software updates');
    tracker.connect(updatesBtn, 'clicked', () => {
        onOpenSoftwareUpdates?.();
    });
    headerBox.append(updatesBtn);

    const refreshBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Re-check local package cache for CLI tool updates',
        css_classes: ['flat'],
    });
    setButtonAccessibleLabel(
        refreshBtn,
        'Refresh CLI dependencies',
        'Re-check local package cache for CLI tool updates'
    );
    tracker.connect(refreshBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onRefreshDependencies?.(ext.uuid);
    });
    headerBox.append(refreshBtn);
    group.set_header_suffix(headerBox);

    return {group, updatesBtn, refreshBtn};
}

/**
 * Creates a loading placeholder row shown while scanning local CLI tool versions.
 *
 * @returns {Adw.ActionRow}
 */
export function createDependencyLoadingRow() {
    const loadingRow = new Adw.ActionRow({
        title: 'Scanning local CLI tools…',
        subtitle: 'Reading installed versions and local distro cache (offline).',
        use_markup: false,
    });
    loadingRow.add_suffix(new Gtk.Spinner({spinning: true, valign: Gtk.Align.CENTER}));
    return loadingRow;
}

/**
 * Creates a Pango-safe error row shown when local CLI dependency detection fails.
 *
 * @param {string|null|undefined} errorMessage
 * @returns {Adw.ActionRow}
 */
export function createDependencyErrorRow(errorMessage = null) {
    const subtitle = typeof errorMessage === 'string' && errorMessage.trim()
        ? errorMessage.trim()
        : 'Local dependency detection failed. Click refresh to try again.';
    const row = new Adw.ActionRow({
        title: 'Unable to check CLI dependencies',
        subtitle,
        use_markup: false,
    });
    const pill = new Gtk.Label({
        label: 'Error',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-pill', 'nomon-manager-pill-error'],
    });
    row.add_suffix(pill);
    return row;
}

/**
 * Creates a Pango-safe dependency status row (`use_markup: false`) with a status pill.
 *
 * @param {object} item
 * @returns {{row: Adw.ActionRow, pill: Gtk.Label, toneClass: string|null}}
 */
export function createDependencyRow(item) {
    const row = new Adw.ActionRow({
        title: item.label,
        subtitle: item.summary,
        use_markup: false,
    });
    const pill = new Gtk.Label({
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-pill'],
    });
    const entry = {row, pill, toneClass: null};
    updateDependencyRow(entry, item);
    row.add_suffix(pill);
    return entry;
}

/**
 * Updates a dependency row and its status pill in place.
 *
 * @param {{row: Adw.ActionRow, pill: Gtk.Label, toneClass: string|null}} entry
 * @param {object} item
 */
export function updateDependencyRow(entry, item) {
    const {row, pill} = entry;
    if (row.title !== item.label)
        row.title = item.label;
    if (row.subtitle !== item.summary)
        row.subtitle = item.summary;

    let pillLabel;
    let targetClass;
    if (item.status === 'update-available') {
        pillLabel = 'Update';
        targetClass = 'nomon-manager-pill-warning';
    } else if (item.status === 'outdated-floor') {
        pillLabel = 'Outdated';
        targetClass = 'nomon-manager-pill-error';
    } else if (item.status === 'up-to-date') {
        pillLabel = 'Up to date';
        targetClass = 'nomon-manager-pill-neutral';
    } else {
        pillLabel = 'Missing';
        targetClass = 'nomon-manager-pill-neutral';
    }

    setLabelIfChanged(pill, pillLabel);
    entry.toneClass = applyToneClass(pill, targetClass, entry.toneClass);
}

/**
 * Removes all dependency rows and loading row from the group and resets state.
 *
 * @param {object} state
 */
export function clearDependencyRows(state) {
    if (state.loadingRow) {
        state.depsGroup.remove(state.loadingRow);
        state.loadingRow = null;
    }
    if (state.rows.length) {
        for (const row of state.rows)
            state.depsGroup.remove(row);
        state.rows.length = 0;
    }
    state.rowEntries.clear();
    state.rowOrder.length = 0;
    state.mode = 'none';
}

/**
 * Reconciles the CLI Dependencies & Security Updates PreferencesGroup for `ext`.
 *
 * @param {object} state
 * @param {object|null} ext
 * @param {object} callbacks
 * @param {(uuid: string) => void} callbacks.syncRefreshButton
 * @param {() => Adw.ActionRow} [callbacks.createLoadingRow]
 * @param {(item: object) => object} [callbacks.createRow]
 * @param {(entry: object, item: object) => void} [callbacks.updateRow]
 */
export function syncDependencyGroup(state, ext, {
    syncRefreshButton,
    createLoadingRow = createDependencyLoadingRow,
    createErrorRow = createDependencyErrorRow,
    createRow = createDependencyRow,
    updateRow = updateDependencyRow,
}) {
    if (!state.depsGroup)
        return;

    const specs = ext ? getDependenciesForExtension(ext.uuid) : [];
    if (!ext || specs.length === 0) {
        state.depsGroup.visible = false;
        return;
    }

    state.depsGroup.visible = true;
    syncRefreshButton(ext.uuid);

    const report = state.reports.get(ext.uuid);
    if (!report) {
        if (state.updatesBtn)
            state.updatesBtn.visible = false;
        const loadingDesc = 'Checking local package cache and tool versions…';
        if (state.lastDescription !== loadingDesc) {
            state.lastDescription = loadingDesc;
            state.depsGroup.description = loadingDesc;
        }
        if (state.mode === 'loading' && state.loadingRow)
            return;

        clearDependencyRows(state);
        state.loadingRow = createLoadingRow();
        state.depsGroup.add(state.loadingRow);
        state.mode = 'loading';
        return;
    }

    if (report.error) {
        if (state.updatesBtn)
            state.updatesBtn.visible = false;
        const errorDesc = 'Offline CLI dependency check failed. Use the refresh button to retry.';
        if (state.lastDescription !== errorDesc) {
            state.lastDescription = errorDesc;
            state.depsGroup.description = errorDesc;
        }
        const errorSubtitle = typeof report.errorMessage === 'string' && report.errorMessage.trim()
            ? report.errorMessage.trim()
            : 'Local dependency detection failed. Click refresh to try again.';
        if (state.mode === 'error' && state.rows.length === 1) {
            if (state.rows[0].subtitle !== errorSubtitle)
                state.rows[0].subtitle = errorSubtitle;
            return;
        }

        clearDependencyRows(state);
        const errorRow = createErrorRow(errorSubtitle);
        state.depsGroup.add(errorRow);
        state.rows.push(errorRow);
        state.mode = 'error';
        return;
    }

    if (state.updatesBtn)
        state.updatesBtn.visible = report.pendingCount > 0;
    const sourceLabel = report.backend === 'local-only'
        ? 'local version baseline'
        : `${report.backend} local cache`;
    const nextDesc = report.pendingCount > 0
        ? `${report.pendingCount} CLI tool update(s) detected via ${sourceLabel} (offline).`
        : `All installed CLI tools are up to date via ${sourceLabel} (offline).`;
    if (state.lastDescription !== nextDesc) {
        state.lastDescription = nextDesc;
        state.depsGroup.description = nextDesc;
    }

    if (state.loadingRow) {
        state.depsGroup.remove(state.loadingRow);
        state.loadingRow = null;
    }

    const items = Array.isArray(report.reports) ? report.reports : [];
    const nextKeys = items.map((item, idx) => item.id || item.label || String(idx));
    const sameOrder =
        state.mode === 'report' &&
        nextKeys.length === state.rowOrder.length &&
        nextKeys.every((key, idx) => key === state.rowOrder[idx]);

    if (sameOrder) {
        for (let i = 0; i < items.length; i++) {
            const entry = state.rowEntries.get(nextKeys[i]);
            if (entry)
                updateRow(entry, items[i]);
        }
        return;
    }

    clearDependencyRows(state);
    for (let i = 0; i < items.length; i++) {
        const key = nextKeys[i];
        const entry = createRow(items[i]);
        state.depsGroup.add(entry.row);
        state.rows.push(entry.row);
        state.rowEntries.set(key, entry);
        state.rowOrder.push(key);
    }
    state.mode = 'report';
}
