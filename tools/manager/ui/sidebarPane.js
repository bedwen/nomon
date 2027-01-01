/**
 * tools/manager/ui/sidebarPane.js
 *
 * Sidebar navigation page builder, extension list row builders/updaters,
 * in-place Gtk.ListBox reconciliation, and keyboard focus preservation.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {
    setAccessibleDescription,
    setAccessibleLabel,
    setAccessiblePressed,
} from '../../../shared/gtkA11y.js';
import {
    SIDEBAR_FILTERS,
    hasExtensionUpdate,
    shouldShowStatusPill,
} from '../logic/extensionModel.js';
import {
    applyBadgePill,
    applyStatusPill,
    getExtensionDisplayName,
    isWidgetDescendantOf,
    setButtonAccessibleLabel,
} from './uiHelpers.js';

/**
 * Builds the themed Nomon Manager brand header widget.
 *
 * @returns {{brandBox: Gtk.Box, wordmarkLabel: Gtk.Label}}
 */
export function createBrandHeaderWidget() {
    const brandBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        halign: Gtk.Align.START,
        valign: Gtk.Align.CENTER,
        spacing: 5,
        margin_start: 10,
    });

    const wordmarkLabel = new Gtk.Label({
        label: 'nomon',
        css_classes: ['nomon-manager-brand-wordmark'],
        valign: Gtk.Align.CENTER,
    });
    brandBox.append(wordmarkLabel);

    brandBox.append(new Gtk.Label({
        label: 'manager',
        css_classes: ['nomon-manager-brand-suffix'],
        valign: Gtk.Align.CENTER,
    }));

    return {brandBox, wordmarkLabel};
}

/**
 * Builds the sidebar Adw.NavigationPage including header toolbar actions and extension list.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} options.callbacks
 * @param {(row: Gtk.ListBoxRow|null) => void} options.onRowSelected
 * @param {(row: Gtk.ListBoxRow|null) => void} options.onRowActivated
 * @returns {object}
 */
export function buildSidebarPage({
    tracker,
    callbacks,
    onRowSelected,
    onRowActivated,
    onFilterChanged = null,
    showDevTools = false,
}) {
    const toolbarView = new Adw.ToolbarView({
        top_bar_style: Adw.ToolbarStyle.FLAT,
        css_classes: ['nomon-manager-sidebar-pane'],
    });

    const header = new Adw.HeaderBar({
        show_start_title_buttons: false,
        show_end_title_buttons: false,
        css_classes: ['nomon-manager-headerbar'],
    });
    const {brandBox, wordmarkLabel} = createBrandHeaderWidget();
    header.pack_start(brandBox);
    header.set_title_widget(new Gtk.Box());

    // Keep only Refresh + Update All + streamlined Overflow menu in the sidebar header bar
    const moreBtn = new Gtk.MenuButton({
        icon_name: 'view-more-symbolic',
        tooltip_text: 'More actions',
        css_classes: ['flat', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(moreBtn, 'More actions', 'Setup guide and troubleshooting actions');
    const morePopover = new Gtk.Popover();
    const moreBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 2,
        margin_top: 4,
        margin_bottom: 4,
        margin_start: 4,
        margin_end: 4,
    });

    const quickSetupBtn = new Gtk.Button({
        label: 'Quick Setup Guide…',
        tooltip_text: 'Open the 3-step first-run setup guide',
        halign: Gtk.Align.FILL,
        css_classes: ['flat', 'nomon-manager-menu-item'],
    });
    setButtonAccessibleLabel(quickSetupBtn, 'Quick Setup Guide', 'Open the 3-step setup guide');
    tracker.connect(quickSetupBtn, 'clicked', () => {
        morePopover.popdown();
        callbacks.onOpenOnboarding?.();
    });
    moreBox.append(quickSetupBtn);

    moreBox.append(new Gtk.Separator({
        margin_top: 4,
        margin_bottom: 4,
    }));
    moreBox.append(new Gtk.Label({
        label: 'Troubleshooting',
        xalign: 0,
        margin_start: 8,
        margin_bottom: 2,
        css_classes: ['dimmed', 'caption'],
    }));

    const copyDiagnosticsBtn = new Gtk.Button({
        label: 'Copy System Diagnostics',
        tooltip_text: 'Copy an OPSEC-safe system and extension diagnostics report to the clipboard',
        halign: Gtk.Align.FILL,
        css_classes: ['flat', 'nomon-manager-menu-item'],
    });
    setButtonAccessibleLabel(
        copyDiagnosticsBtn,
        'Copy System Diagnostics',
        'Copy system and extension diagnostics report to clipboard'
    );
    tracker.connect(copyDiagnosticsBtn, 'clicked', () => {
        morePopover.popdown();
        callbacks.onCopySystemDiagnostics?.();
    });
    moreBox.append(copyDiagnosticsBtn);

    const checkBtn = new Gtk.Button({
        label: 'Run Quality Checks',
        tooltip_text: 'Run repository quality checks',
        halign: Gtk.Align.FILL,
        visible: Boolean(showDevTools),
        css_classes: ['flat', 'nomon-manager-menu-item'],
    });
    setButtonAccessibleLabel(checkBtn, 'Run Quality Checks', 'Run repository quality checks');
    tracker.connect(checkBtn, 'clicked', () => {
        morePopover.popdown();
        callbacks.onRunCheck?.();
    });
    moreBox.append(checkBtn);

    const setDevToolsAvailable = available => {
        checkBtn.visible = Boolean(available);
    };

    morePopover.set_child(moreBox);
    moreBtn.set_popover(morePopover);
    header.pack_end(moreBtn);

    const refreshBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        tooltip_text: 'Refresh extensions (Ctrl+R)',
        css_classes: ['flat', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(refreshBtn, 'Refresh extensions', 'Refresh extensions (Ctrl+R)');
    tracker.connect(refreshBtn, 'clicked', () => {
        callbacks.onRefresh?.();
    });
    header.pack_end(refreshBtn);

    const updateAllBtn = new Gtk.Button({
        icon_name: 'software-update-available-symbolic',
        tooltip_text: 'No installed repository extensions to update',
        sensitive: false,
        css_classes: ['flat', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(
        updateAllBtn,
        'Update All',
        'No installed repository extensions to update'
    );
    tracker.connect(updateAllBtn, 'clicked', () => {
        callbacks.onUpdateAll?.();
    });
    header.pack_end(updateAllBtn);

    toolbarView.add_top_bar(header);

    // Search + status filter bar
    const filterBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
        margin_start: 10,
        margin_end: 10,
        margin_top: 4,
        margin_bottom: 6,
    });
    const searchEntry = new Gtk.SearchEntry({
        placeholder_text: 'Search extensions…',
        hexpand: true,
        css_classes: ['nomon-manager-search'],
    });
    filterBox.append(searchEntry);

    const chipsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 4,
    });
    const filterButtons = new Map();
    let activeFilter = 'all';
    const syncFilterChips = () => {
        for (const [id, btn] of filterButtons.entries()) {
            const isActive = id === activeFilter;
            if (isActive)
                btn.add_css_class('nomon-manager-filter-active');
            else
                btn.remove_css_class('nomon-manager-filter-active');
            setAccessiblePressed(btn, isActive);
        }
    };
    for (const f of SIDEBAR_FILTERS) {
        const chip = new Gtk.Button({
            label: f.label,
            hexpand: true,
            css_classes: ['flat', 'nomon-manager-filter-chip'],
        });
        tracker.connect(chip, 'clicked', () => {
            if (activeFilter === f.id)
                return;
            activeFilter = f.id;
            syncFilterChips();
            onFilterChanged?.({query: searchEntry.get_text(), filter: activeFilter});
        });
        chipsBox.append(chip);
        filterButtons.set(f.id, chip);
    }
    syncFilterChips();
    filterBox.append(chipsBox);

    tracker.connect(searchEntry, 'search-changed', () => {
        onFilterChanged?.({query: searchEntry.get_text(), filter: activeFilter});
    });
    toolbarView.add_top_bar(filterBox);

    const sidebarStack = new Gtk.Stack({
        transition_type: Gtk.StackTransitionType.CROSSFADE,
        vexpand: true,
    });

    const listBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.SINGLE,
        activate_on_single_click: true,
        css_classes: ['nomon-manager-sidebar-list'],
    });
    tracker.connect(listBox, 'row-selected', (_box, row) => {
        onRowSelected(row);
    });
    tracker.connect(listBox, 'row-activated', (_box, row) => {
        onRowActivated(row);
    });

    const scrolled = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vexpand: true,
        child: listBox,
    });
    sidebarStack.add_named(scrolled, 'list');

    const sidebarEmpty = new Adw.StatusPage({
        icon_name: 'application-x-addon-symbolic',
        title: 'No Extensions',
        description: 'No @nomon.local extensions match the current filter.',
    });
    sidebarStack.add_named(sidebarEmpty, 'empty');

    toolbarView.set_content(sidebarStack);

    const page = new Adw.NavigationPage({
        title: 'Nomon Manager',
        tag: 'sidebar',
        child: toolbarView,
    });

    return {
        page,
        wordmarkLabel,
        refreshBtn,
        checkBtn,
        quickSetupBtn,
        copyDiagnosticsBtn,
        updateAllBtn,
        moreBtn,
        setDevToolsAvailable,
        searchEntry,
        sidebarStack,
        listBox,
    };
}

/**
 * Captures which sidebar row or quickSwitch currently holds keyboard focus.
 *
 * @param {Gtk.Window|null|undefined} window
 * @param {Gtk.ListBox|null|undefined} listBox
 * @param {Map<string, object>|null|undefined} rowMap
 * @returns {{uuid: string|null, isSwitch: boolean}|null}
 */
export function captureSidebarFocus(window, listBox, rowMap) {
    const focusWidget = window?.get_focus?.() ?? null;
    if (!focusWidget || !listBox)
        return null;

    let cursor = focusWidget;
    let focusedUuid = null;
    let insideListBox = false;
    while (cursor) {
        if (cursor === listBox) {
            insideListBox = true;
            break;
        }
        if (!focusedUuid && cursor._nomonUuid)
            focusedUuid = cursor._nomonUuid;
        cursor = cursor.get_parent?.() ?? null;
    }

    if (!insideListBox)
        return null;

    const entry = focusedUuid ? rowMap?.get(focusedUuid) : null;
    const isSwitch = Boolean(
        entry?.quickSwitch && isWidgetDescendantOf(focusWidget, entry.quickSwitch)
    );
    return {uuid: focusedUuid, isSwitch};
}

/**
 * Restores keyboard focus after in-place sidebar row reconciliation.
 *
 * @param {Gtk.Window|null|undefined} window
 * @param {Map<string, object>|null|undefined} rowMap
 * @param {{uuid: string|null, isSwitch: boolean}|null} focusState
 * @param {Gtk.ListBoxRow|null} fallbackRow
 */
export function restoreSidebarFocus(window, rowMap, focusState, fallbackRow) {
    if (!focusState)
        return;

    const currentFocus = window?.get_focus?.() ?? null;
    const entry = focusState.uuid ? rowMap?.get(focusState.uuid) : null;

    let target = null;
    if (entry) {
        if (focusState.isSwitch && entry.quickSwitch?.sensitive)
            target = entry.quickSwitch;
        else
            target = entry.row;
    } else {
        target = fallbackRow ?? null;
    }

    if (target && currentFocus !== target)
        target.grab_focus?.();
}

/**
 * Removes a single sidebar row, disposing its scoped signal handlers.
 *
 * @param {Gtk.ListBox} listBox
 * @param {Map<string, object>} rowMap
 * @param {string} uuid
 */
export function removeSidebarRow(listBox, rowMap, uuid) {
    const entry = rowMap.get(uuid);
    if (!entry)
        return;

    entry.scope?.dispose();
    if (entry.row?.get_parent?.() === listBox)
        listBox.remove(entry.row);
    rowMap.delete(uuid);
}

const STATUS_DOT_TONE_CLASSES = [
    'nomon-manager-status-dot-error',
    'nomon-manager-status-dot-warning',
    'nomon-manager-status-dot-update',
    'nomon-manager-status-dot-neutral',
];

/**
 * Resolves the symbolic icon, CSS tone class, and accessible status text for a sidebar row.
 *
 * @param {object|null|undefined} status
 * @param {object|null|undefined} [ext=null]
 * @returns {{
 *   visible: boolean,
 *   kind: 'error'|'warning'|'update'|'neutral'|null,
 *   iconName: string|null,
 *   toneClass: string|null,
 *   label: string,
 *   tooltip: string,
 * }}
 */
export function resolveSidebarStatusIndicator(status, ext = null) {
    if (status?.hasError || status?.tone === 'error') {
        const label = status?.label || 'Error';
        const tooltip = status?.detail ? `${label} — ${status.detail}` : label;
        return {
            visible: true,
            kind: 'error',
            iconName: 'dialog-error-symbolic',
            toneClass: 'nomon-manager-status-dot-error',
            label,
            tooltip,
        };
    }

    if (status?.tone === 'warning') {
        const label = status?.label || 'Warning';
        const tooltip = status?.detail ? `${label} — ${status.detail}` : label;
        return {
            visible: true,
            kind: 'warning',
            iconName: 'dialog-warning-symbolic',
            toneClass: 'nomon-manager-status-dot-warning',
            label,
            tooltip,
        };
    }

    if (hasExtensionUpdate(ext)) {
        return {
            visible: true,
            kind: 'update',
            iconName: 'software-update-available-symbolic',
            toneClass: 'nomon-manager-status-dot-update',
            label: 'Update Available',
            tooltip: 'Update available from local repository',
        };
    }

    if (shouldShowStatusPill(status)) {
        const label = status?.label || 'Status';
        const tooltip = status?.detail ? `${label} — ${status.detail}` : label;
        return {
            visible: true,
            kind: 'neutral',
            iconName: status?.key === 'offline' ? 'network-offline-symbolic' : 'dialog-information-symbolic',
            toneClass: 'nomon-manager-status-dot-neutral',
            label,
            tooltip,
        };
    }

    return {
        visible: false,
        kind: null,
        iconName: null,
        toneClass: null,
        label: status?.label || '',
        tooltip: '',
    };
}

function syncSidebarRowAccessibility(row, displayName, status, ext = null) {
    if (!row || !displayName)
        return;
    const indicator = resolveSidebarStatusIndicator(status, ext);
    const statusParts = [];
    if (status?.label)
        statusParts.push(status.label);
    if (indicator.kind === 'update' && !statusParts.includes(indicator.label))
        statusParts.push(indicator.label);
    const statusSummary = statusParts.join(', ');
    const rowLabel = statusSummary ? `${displayName}, ${statusSummary}` : displayName;
    setAccessibleLabel(row, rowLabel);
    const description = indicator.tooltip || status?.detail || '';
    if (description)
        setAccessibleDescription(row, description);
}

export function syncStatusDot(dot, status, ext = null) {
    if (!dot)
        return;
    const indicator = resolveSidebarStatusIndicator(status, ext);
    if (dot.visible !== indicator.visible)
        dot.visible = indicator.visible;
    if (!indicator.visible)
        return;

    if (indicator.iconName && dot._nomonDotIcon !== indicator.iconName) {
        dot._nomonDotIcon = indicator.iconName;
        if (typeof dot.set_from_icon_name === 'function')
            dot.set_from_icon_name(indicator.iconName);
        else
            dot.icon_name = indicator.iconName;
    }

    const targetClass = indicator.toneClass;
    if (dot._nomonDotTone !== targetClass) {
        for (const cls of STATUS_DOT_TONE_CLASSES) {
            if (cls !== targetClass)
                dot.remove_css_class?.(cls);
        }
        dot.add_css_class?.(targetClass);
        dot._nomonDotTone = targetClass;
    }

    const tooltip = indicator.tooltip;
    if (dot._nomonDotTooltip !== tooltip) {
        dot._nomonDotTooltip = tooltip;
        if (typeof dot.set_tooltip_text === 'function')
            dot.set_tooltip_text(tooltip);
        else
            dot.tooltip_text = tooltip;
    }

    setAccessibleLabel(dot, tooltip || indicator.label);
}

/**
 * Creates a sidebar Gtk.ListBoxRow for an extension with scoped switch signal tracking.
 *
 * @param {object} ext
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.listScope
 * @param {Set<string>} options.pendingToggles
 * @param {(ext: object, desired: boolean) => void} [options.onToggleExtension]
 * @returns {object}
 */
export function createSidebarRow(ext, {listScope, pendingToggles, onToggleExtension}) {
    const rowScope = listScope.createScope();
    const row = new Gtk.ListBoxRow({
        css_classes: ['nomon-manager-ext-row'],
    });
    row._nomonUuid = ext.uuid;

    const root = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
        hexpand: true,
    });

    const titleRow = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        hexpand: true,
        valign: Gtk.Align.CENTER,
    });

    const displayName = getExtensionDisplayName(ext);

    const titleLabel = new Gtk.Label({
        label: displayName,
        xalign: 0,
        ellipsize: Pango.EllipsizeMode.END,
        css_classes: ['nomon-manager-row-title'],
    });
    titleRow.append(titleLabel);

    const badgePill = new Gtk.Label({
        visible: false,
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-badge-pill'],
    });
    applyBadgePill(badgePill, ext.badgeLabel);
    titleRow.append(badgePill);

    const statusDot = new Gtk.Image({
        pixel_size: 14,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        visible: false,
        accessible_role: Gtk.AccessibleRole.IMG,
        css_classes: ['nomon-manager-status-dot'],
    });
    syncStatusDot(statusDot, ext.status, ext);
    titleRow.append(statusDot);
    syncSidebarRowAccessibility(row, displayName, ext.status, ext);

    // Retained off-tree for status/version model parity without cluttering sidebar rows
    const statusPill = new Gtk.Label({
        visible: false,
        css_classes: ['nomon-manager-pill'],
    });
    applyStatusPill(statusPill, ext.status);

    const versionLabel = new Gtk.Label({
        label: ext.versionLabel,
        visible: false,
        css_classes: ['nomon-manager-row-meta'],
    });

    root.append(titleRow);

    const quickSwitch = new Gtk.Switch({
        active: ext.status.isActive,
        state: ext.status.isActive,
        sensitive: ext.status.canToggle && !pendingToggles.has(ext.uuid),
        valign: Gtk.Align.CENTER,
        tooltip_text: ext.status.canToggle
            ? `Toggle ${displayName}`
            : ext.status.detail,
    });
    setAccessibleLabel(quickSwitch, `Toggle ${displayName}`);

    const entry = {
        uuid: ext.uuid,
        row,
        scope: rowScope,
        titleLabel,
        statusDot,
        statusPill,
        badgePill,
        versionLabel,
        quickSwitch,
        ext,
        suppressSwitch: false,
    };

    rowScope.connect(quickSwitch, 'state-set', (_sw, desired) => {
        if (entry.suppressSwitch)
            return false;
        onToggleExtension?.(entry.ext, desired);
        // Return true so GTK waits for the async GNOME Shell state update
        return true;
    });

    root.append(quickSwitch);
    row.set_child(root);
    return entry;
}

/**
 * Updates an existing sidebar row entry in place.
 *
 * @param {object} entry
 * @param {object} ext
 * @param {object} state
 */
export function updateSidebarRow(entry, ext, {
    shellConnected,
    pendingToggles,
    pendingToggleTargets,
    extensionBusyActions,
    bulkPackageBusy = false,
}) {
    entry.ext = ext;
    const displayName = getExtensionDisplayName(ext);

    if (entry.titleLabel.get_label?.() !== displayName)
        entry.titleLabel.set_label(displayName);

    applyStatusPill(entry.statusPill, ext.status);
    syncStatusDot(entry.statusDot, ext.status, ext);
    syncSidebarRowAccessibility(entry.row, displayName, ext.status, ext);
    applyBadgePill(entry.badgePill, ext.badgeLabel);

    if (entry.versionLabel.get_label?.() !== ext.versionLabel)
        entry.versionLabel.set_label(ext.versionLabel);

    const isPending = pendingToggles.has(ext.uuid);
    const busyActions = extensionBusyActions?.get(ext.uuid);
    const isPackageBusy = Boolean(
        bulkPackageBusy || busyActions?.has('install') || busyActions?.has('uninstall')
    );
    const hasPendingTarget = isPending && pendingToggleTargets?.has(ext.uuid);
    const targetActive = hasPendingTarget
        ? pendingToggleTargets.get(ext.uuid)
        : ext.status.isActive;
    const canInteract = shellConnected && ext.status.canToggle;
    const nextSensitive = canInteract && !isPending && !isPackageBusy;
    const nextTooltip = canInteract
        ? `Toggle ${displayName}`
        : (shellConnected ? ext.status.detail : 'GNOME Shell is unavailable.');

    entry.suppressSwitch = true;
    try {
        if (!isPending || hasPendingTarget) {
            if (entry.quickSwitch.active !== targetActive)
                entry.quickSwitch.active = targetActive;
            if (entry.quickSwitch.state !== targetActive)
                entry.quickSwitch.state = targetActive;
        }
    } finally {
        entry.suppressSwitch = false;
    }

    if (entry.quickSwitch.sensitive !== nextSensitive)
        entry.quickSwitch.sensitive = nextSensitive;
    setAccessibleLabel(entry.quickSwitch, `Toggle ${displayName}`);
    if (entry._lastSwitchTooltip !== nextTooltip) {
        entry._lastSwitchTooltip = nextTooltip;
        if (typeof entry.quickSwitch.set_tooltip_text === 'function')
            entry.quickSwitch.set_tooltip_text(nextTooltip);
        else
            entry.quickSwitch.tooltip_text = nextTooltip;
    }
}

/**
 * Updates only the quickSwitch active/state/sensitivity of a single sidebar row.
 *
 * @param {object} entry
 * @param {object} ext
 * @param {object} state
 */
export function syncSidebarRowSwitch(entry, ext, {
    shellConnected,
    pendingToggles,
    pendingToggleTargets,
    extensionBusyActions,
    bulkPackageBusy = false,
}) {
    if (!entry?.quickSwitch || !ext)
        return;

    const uuid = ext.uuid;
    const isPending = pendingToggles.has(uuid);
    const busyActions = extensionBusyActions?.get(uuid);
    const isPackageBusy = Boolean(
        bulkPackageBusy || busyActions?.has('install') || busyActions?.has('uninstall')
    );
    const hasPendingTarget = isPending && pendingToggleTargets?.has(uuid);
    const targetActive = hasPendingTarget
        ? pendingToggleTargets.get(uuid)
        : ext.status.isActive;

    entry.suppressSwitch = true;
    try {
        if (!isPending || hasPendingTarget) {
            if (entry.quickSwitch.active !== targetActive)
                entry.quickSwitch.active = targetActive;
            if (entry.quickSwitch.state !== targetActive)
                entry.quickSwitch.state = targetActive;
        }
    } finally {
        entry.suppressSwitch = false;
    }

    const nextSensitive = shellConnected && ext.status.canToggle && !isPending && !isPackageBusy;
    if (entry.quickSwitch.sensitive !== nextSensitive)
        entry.quickSwitch.sensitive = nextSensitive;
}

/**
 * Reconciles sidebar ListBox rows in place with minimal widget mutations,
 * preserving selection and keyboard focus.
 *
 * @param {object} ctx
 */
export function reconcileSidebarRows({
    window,
    listBox,
    sidebarStack,
    rowMap,
    extensions,
    selectedUuid,
    setSuppressSelect,
    createRow,
    updateRow,
}) {
    const focusState = captureSidebarFocus(window, listBox, rowMap);
    let rowToSelect = null;

    setSuppressSelect(true);
    try {
        if (extensions.length === 0) {
            for (const uuid of Array.from(rowMap.keys()))
                removeSidebarRow(listBox, rowMap, uuid);
            sidebarStack.set_visible_child_name('empty');
            return;
        }

        sidebarStack.set_visible_child_name('list');

        const nextUuids = new Set(extensions.map(ext => ext.uuid));
        for (const uuid of Array.from(rowMap.keys())) {
            if (!nextUuids.has(uuid))
                removeSidebarRow(listBox, rowMap, uuid);
        }

        for (const ext of extensions) {
            const existing = rowMap.get(ext.uuid);
            if (existing) {
                updateRow(existing, ext);
            } else {
                const entry = createRow(ext);
                rowMap.set(ext.uuid, entry);
            }
        }

        // Reconcile ListBox child order with minimal widget tree mutations
        let currentChild = listBox.get_first_child?.() ?? null;
        for (let i = 0; i < extensions.length; i++) {
            const ext = extensions[i];
            const entry = rowMap.get(ext.uuid);
            const desiredRow = entry.row;

            if (currentChild === desiredRow) {
                currentChild = currentChild.get_next_sibling?.() ?? null;
            } else {
                if (desiredRow.get_parent?.() === listBox)
                    listBox.remove(desiredRow);
                listBox.insert(desiredRow, i);
            }

            if (ext.uuid === selectedUuid)
                rowToSelect = desiredRow;
        }

        const currentSelected = listBox.get_selected_row?.() ?? null;
        if (rowToSelect && currentSelected !== rowToSelect)
            listBox.select_row(rowToSelect);
        else if (!rowToSelect && currentSelected)
            listBox.select_row(null);
    } finally {
        setSuppressSelect(false);
    }

    restoreSidebarFocus(window, rowMap, focusState, rowToSelect);
}
