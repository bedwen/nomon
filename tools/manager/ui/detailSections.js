/**
 * tools/manager/ui/detailSections.js
 *
 * Detail pane section builders and view-model synchronizers:
 * - Hero metadata & GNOME Shell error details card
 * - Extension controls group (enable switch + preferences row)
 * - Repository / installed package group (install/update + uninstall)
 * - Architecture & permissions disclosure group
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {
    resolveExtensionSecurityNotice,
    resolvePrefsAvailability,
    resolveResetSettingsAvailability,
} from '../logic/extensionModel.js';
import {
    applyBadgePill,
    applyStatusPill,
    getExtensionDisplayName,
    setButtonAccessibleLabel,
    setLabelIfChanged,
} from './uiHelpers.js';

/**
 * Builds the Hero Metadata & Error Details PreferencesGroup.
 *
 * @param {object} [options]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @param {(() => object|null)|null} [options.getSelectedExtension=null]
 * @param {((ext: object) => void)|null} [options.onCopyDiagnostics=null]
 * @param {((ext: object) => void)|null} [options.onShowLogs=null]
 * @param {((ext: object) => void)|null} [options.onDisableExtension=null]
 * @returns {object}
 */
export function buildHeroSection({
    tracker = null,
    getSelectedExtension = null,
    onCopyDiagnostics = null,
    onShowLogs = null,
    onDisableExtension = null,
} = {}) {
    const heroGroup = new Adw.PreferencesGroup();
    const heroBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        css_classes: ['nomon-manager-hero-card'],
    });

    const heroHeader = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
    });
    const heroTitleGroup = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        hexpand: true,
        valign: Gtk.Align.CENTER,
    });
    const heroName = new Gtk.Label({
        label: '',
        xalign: 0,
        ellipsize: Pango.EllipsizeMode.END,
        css_classes: ['nomon-manager-hero-title'],
    });
    const heroVersionPill = new Gtk.Label({
        label: 'v1',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-version-pill'],
    });
    const heroBadgePill = new Gtk.Label({
        visible: false,
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-badge-pill'],
    });
    const heroStatusPill = new Gtk.Label({
        visible: false,
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-pill'],
    });
    heroTitleGroup.append(heroName);
    heroTitleGroup.append(heroVersionPill);
    heroTitleGroup.append(heroBadgePill);
    heroTitleGroup.append(heroStatusPill);

    const heroActionsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    heroHeader.append(heroTitleGroup);
    heroHeader.append(heroActionsBox);
    heroBox.append(heroHeader);

    const heroUuid = new Gtk.Label({
        label: '',
        xalign: 0,
        selectable: true,
        css_classes: ['nomon-manager-hero-uuid'],
    });
    heroBox.append(heroUuid);

    const heroDescription = new Gtk.Label({
        label: '',
        xalign: 0,
        wrap: true,
        wrap_mode: Pango.WrapMode.WORD_CHAR,
        css_classes: ['nomon-manager-hero-description'],
    });
    heroBox.append(heroDescription);

    const heroStatusDetail = new Gtk.Label({
        label: '',
        xalign: 0,
        wrap: true,
        visible: false,
        css_classes: ['nomon-manager-row-meta'],
    });
    heroBox.append(heroStatusDetail);

    const errorBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 4,
        visible: false,
        margin_top: 4,
        css_classes: ['nomon-manager-error-card'],
    });
    errorBox.append(new Gtk.Label({
        label: 'GNOME Shell Error Details',
        xalign: 0,
        css_classes: ['nomon-manager-error-title'],
    }));
    const errorBody = new Gtk.Label({
        label: '',
        xalign: 0,
        wrap: true,
        selectable: true,
        css_classes: ['nomon-manager-error-body'],
    });
    errorBox.append(errorBody);

    const connectClick = (button, handler) => {
        const callback = () => {
            const ext = getSelectedExtension?.();
            if (ext)
                handler?.(ext);
        };
        if (tracker)
            tracker.connect(button, 'clicked', callback);
        else
            button.connect('clicked', callback);
    };

    const errorActionsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        margin_top: 6,
        css_classes: ['nomon-manager-error-actions'],
    });

    const errorCopyDiagBtn = new Gtk.Button({
        label: 'Copy Diagnostics',
        tooltip_text: 'Copy system summary, extension error, and recent journal lines',
        css_classes: ['nomon-manager-action-btn', 'nomon-manager-error-action-btn'],
    });
    setButtonAccessibleLabel(
        errorCopyDiagBtn,
        'Copy Diagnostics',
        'Copy system summary, extension error, and recent journal lines'
    );
    connectClick(errorCopyDiagBtn, onCopyDiagnostics);
    errorActionsBox.append(errorCopyDiagBtn);

    const errorViewLogsBtn = new Gtk.Button({
        label: 'View Logs',
        tooltip_text: 'Open recent GNOME Shell journal entries for this extension',
        css_classes: ['nomon-manager-action-btn', 'nomon-manager-error-action-btn'],
    });
    setButtonAccessibleLabel(
        errorViewLogsBtn,
        'View Logs',
        'Open recent GNOME Shell journal entries for this extension'
    );
    connectClick(errorViewLogsBtn, onShowLogs);
    errorActionsBox.append(errorViewLogsBtn);

    const errorDisableBtn = new Gtk.Button({
        label: 'Disable Extension',
        tooltip_text: 'Disable this extension immediately to recover',
        visible: false,
        css_classes: ['destructive-action', 'nomon-manager-action-btn', 'nomon-manager-error-action-btn'],
    });
    setButtonAccessibleLabel(
        errorDisableBtn,
        'Disable Extension',
        'Disable this extension immediately to recover'
    );
    connectClick(errorDisableBtn, onDisableExtension);
    errorActionsBox.append(errorDisableBtn);

    errorBox.append(errorActionsBox);
    heroBox.append(errorBox);

    heroGroup.add(heroBox);

    return {
        group: heroGroup,
        heroActionsBox,
        heroName,
        heroBadgePill,
        heroVersionPill,
        heroStatusPill,
        heroUuid,
        heroDescription,
        heroStatusDetail,
        errorBox,
        errorBody,
        errorActionsBox,
        errorCopyDiagBtn,
        errorViewLogsBtn,
        errorDisableBtn,
    };
}

/**
 * Synchronizes hero metadata and GNOME Shell error card widgets.
 *
 * @param {object} widgets
 * @param {object} ext
 * @param {{action: string, label: string, detail: string}|null} busyState
 * @param {object} [options]
 * @param {boolean} [options.shellConnected=true]
 * @param {boolean} [options.isPendingToggle=false]
 * @param {boolean} [options.isPackageBusy=false]
 */
export function syncHeroSection(
    widgets,
    ext,
    busyState,
    {shellConnected = true, isPendingToggle = false, isPackageBusy = false} = {}
) {
    const displayName = getExtensionDisplayName(ext);
    setLabelIfChanged(widgets.heroName, displayName);
    applyBadgePill(widgets.heroBadgePill, ext.badgeLabel);
    setLabelIfChanged(widgets.heroVersionPill, ext.versionLabel);
    applyStatusPill(widgets.heroStatusPill, ext.status);
    if (widgets.heroStatusPill && !ext.status?.hasError)
        widgets.heroStatusPill.visible = false;
    setLabelIfChanged(widgets.heroUuid, ext.uuid);
    setLabelIfChanged(widgets.heroDescription, ext.description);
    setLabelIfChanged(widgets.heroStatusDetail, busyState ? busyState.detail : ext.status.detail);
    if (widgets.heroStatusDetail)
        widgets.heroStatusDetail.visible = Boolean(busyState);

    const hasError = Boolean(ext.status?.hasError);
    widgets.errorBox.visible = hasError;
    if (hasError)
        setLabelIfChanged(widgets.errorBody, ext.status.errorText);

    if (widgets.errorCopyDiagBtn) {
        setButtonAccessibleLabel(
            widgets.errorCopyDiagBtn,
            `Copy Diagnostics for ${displayName}`,
            'Copy system summary, extension error, and recent journal lines'
        );
    }
    if (widgets.errorViewLogsBtn) {
        setButtonAccessibleLabel(
            widgets.errorViewLogsBtn,
            `View Logs for ${displayName}`,
            'Open recent GNOME Shell journal entries for this extension'
        );
    }
    if (widgets.errorDisableBtn) {
        const isCurrentlyEnabled = Boolean(ext.status?.isActive || ext.enabled);
        widgets.errorDisableBtn.visible = hasError && isCurrentlyEnabled;
        widgets.errorDisableBtn.sensitive = Boolean(
            shellConnected && !isPendingToggle && !isPackageBusy
        );
        setButtonAccessibleLabel(
            widgets.errorDisableBtn,
            `Disable ${displayName}`,
            'Disable this extension immediately to recover'
        );
    }
}

/**
 * Builds the Extension Controls PreferencesGroup (Enable/Disable + Open Preferences).
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {() => object|null} options.getSelectedExtension
 * @param {() => boolean} options.isDetailSwitchSuppressed
 * @param {(ext: object, active: boolean) => void} [options.onToggleExtension]
 * @param {(ext: object) => void} [options.onOpenPrefs]
 * @param {(ext: object) => void} [options.onResetSettings]
 * @returns {object}
 */
export function buildControlsSection({
    tracker,
    getSelectedExtension,
    isDetailSwitchSuppressed,
    onToggleExtension,
    onOpenPrefs,
    onOpenPillEditor,
    onResetSettings,
    enableSwitchRow = null,
}) {
    const controlsGroup = new Adw.PreferencesGroup();

    const switchRow = enableSwitchRow ?? new Adw.SwitchRow({
        title: 'Enabled',
        use_markup: false,
    });
    tracker.connect(switchRow, 'notify::active', () => {
        if (isDetailSwitchSuppressed())
            return;
        const ext = getSelectedExtension();
        if (!ext)
            return;
        onToggleExtension?.(ext, switchRow.active);
    });
    controlsGroup.add(switchRow);

    const prefsRow = new Adw.ActionRow({
        title: 'Preferences',
    });
    const openPrefsBtn = new Gtk.Button({
        label: 'Open',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(openPrefsBtn, 'Open Preferences', 'Open extension preferences');
    tracker.connect(openPrefsBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onOpenPrefs?.(ext);
    });
    prefsRow.add_suffix(openPrefsBtn);
    prefsRow.set_activatable_widget(openPrefsBtn);
    controlsGroup.add(prefsRow);

    const pillEditorRow = new Adw.ActionRow({
        title: 'Customize Compact Pill',
        subtitle: 'Reorder, add, or remove compact pill modules.',
        use_markup: false,
        visible: false,
    });
    const pillEditorBtn = new Gtk.Button({
        label: 'Customize',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(
        pillEditorBtn,
        'Customize Compact Pill',
        'Reorder, add, or remove compact pill modules'
    );
    tracker.connect(pillEditorBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onOpenPillEditor?.(ext);
    });
    pillEditorRow.add_suffix(pillEditorBtn);
    pillEditorRow.set_activatable_widget(pillEditorBtn);
    controlsGroup.add(pillEditorRow);

    const resetSettingsRow = new Adw.ActionRow({
        title: 'Reset Settings to Defaults',
        subtitle: 'Restore all local extension preferences to their default values.',
        use_markup: false,
    });
    const resetSettingsBtn = new Gtk.Button({
        label: 'Reset',
        valign: Gtk.Align.CENTER,
        css_classes: ['destructive-action', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(
        resetSettingsBtn,
        'Reset Settings to Defaults',
        'Restore all local extension preferences to their default values'
    );
    tracker.connect(resetSettingsBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onResetSettings?.(ext);
    });
    resetSettingsRow.add_suffix(resetSettingsBtn);
    resetSettingsRow.set_activatable_widget(resetSettingsBtn);
    controlsGroup.add(resetSettingsRow);

    return {
        group: controlsGroup,
        enableSwitchRow: switchRow,
        prefsRow,
        openPrefsBtn,
        pillEditorRow,
        pillEditorBtn,
        resetSettingsRow,
        resetSettingsBtn,
    };
}

/**
 * Synchronizes the enable switch row and preferences row.
 *
 * @param {object} widgets
 * @param {object} ext
 * @param {object} state
 */
export function syncControlsSection(widgets, ext, {
    shellConnected,
    busyState,
    busyActions,
    pendingToggles,
    pendingToggleTargets,
    setSuppressDetailSwitch,
    syncButtonState,
    bulkPackageBusy = false,
    pillSummary = null,
}) {
    const isInstalling = Boolean(busyActions?.has('install'));
    const isUninstalling = Boolean(busyActions?.has('uninstall'));
    const isOpeningPrefs = Boolean(busyActions?.has('prefs'));
    const isPackageBusy = Boolean(bulkPackageBusy || isInstalling || isUninstalling);

    const isPending = pendingToggles.has(ext.uuid);
    const hasPendingTarget = isPending && pendingToggleTargets?.has(ext.uuid);
    const targetActive = hasPendingTarget
        ? pendingToggleTargets.get(ext.uuid)
        : ext.status.isActive;
    const nextSwitchSensitive = shellConnected && ext.status.canToggle && !isPending && !isPackageBusy;
    const nextSwitchSubtitle = busyState
        ? busyState.detail
        : (shellConnected
            ? ext.status.detail
            : 'Unavailable while disconnected from GNOME Shell.');

    setSuppressDetailSwitch(true);
    try {
        if (!isPending || hasPendingTarget) {
            if (widgets.enableSwitchRow.active !== targetActive)
                widgets.enableSwitchRow.active = targetActive;
        }
        if (widgets.enableSwitchRow.sensitive !== nextSwitchSensitive)
            widgets.enableSwitchRow.sensitive = nextSwitchSensitive;
        if (widgets.enableSwitchRow.subtitle !== nextSwitchSubtitle)
            widgets.enableSwitchRow.subtitle = nextSwitchSubtitle;
    } finally {
        setSuppressDetailSwitch(false);
    }

    const displayName = getExtensionDisplayName(ext);
    const prefsState = resolvePrefsAvailability(ext, {shellConnected});
    const prefsSensitive = prefsState.sensitive && !isUninstalling;
    widgets.prefsRow.subtitle = prefsState.subtitle;
    widgets.prefsRow.sensitive = prefsSensitive;
    setButtonAccessibleLabel(
        widgets.openPrefsBtn,
        displayName ? `Open Preferences for ${displayName}` : 'Open Preferences',
        prefsState.subtitle
    );
    syncButtonState(widgets.openPrefsBtn, {
        busy: isOpeningPrefs,
        loadingLabel: isOpeningPrefs ? busyActions.get('prefs') : null,
        label: 'Open',
        sensitive: prefsSensitive,
    });

    if (widgets.pillEditorRow && widgets.pillEditorBtn) {
        const showPillEditor = ext.uuid === 'island@nomon.local' && Boolean(ext.installedOnDisk);
        widgets.pillEditorRow.visible = showPillEditor;
        if (showPillEditor) {
            widgets.pillEditorRow.subtitle = pillSummary || 'Reorder, add, or remove compact pill modules.';
            const sensitive = !isPackageBusy;
            widgets.pillEditorRow.sensitive = sensitive;
            widgets.pillEditorBtn.sensitive = sensitive;
        }
    }

    if (widgets.resetSettingsRow && widgets.resetSettingsBtn) {
        const isResetting = Boolean(busyActions?.has('resetSettings'));
        const resetState = resolveResetSettingsAvailability(ext);
        const resetSensitive = resetState.sensitive && !isPackageBusy && !isResetting;
        widgets.resetSettingsRow.subtitle = resetState.subtitle;
        widgets.resetSettingsRow.sensitive = resetSensitive;
        setButtonAccessibleLabel(
            widgets.resetSettingsBtn,
            displayName ? `Reset Settings to Defaults for ${displayName}` : 'Reset Settings to Defaults',
            resetState.subtitle
        );
        syncButtonState(widgets.resetSettingsBtn, {
            busy: isResetting,
            loadingLabel: isResetting ? busyActions.get('resetSettings') : null,
            label: 'Reset',
            sensitive: resetSensitive,
        });
    }
}

/**
 * Builds the Repository Package PreferencesGroup (Install/Update + Uninstall).
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {() => object|null} options.getSelectedExtension
 * @param {(ext: object) => void} [options.onInstallExtension]
 * @param {(ext: object) => void} [options.onUninstallExtension]
 * @returns {object}
 */
export function buildRepoPackageSection({
    tracker,
    getSelectedExtension,
    onInstallExtension,
    onUninstallExtension,
    installRow = null,
}) {
    const repoGroup = new Adw.PreferencesGroup({
        title: 'Repository Package',
    });

    const resolvedInstallRow = installRow ?? new Adw.ActionRow({
        title: 'Install from Repository',
        subtitle: '',
        use_markup: false,
    });
    const installBtn = new Gtk.Button({
        label: 'Install',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action', 'nomon-manager-action-btn'],
    });
    tracker.connect(installBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onInstallExtension?.(ext);
    });
    resolvedInstallRow.add_suffix(installBtn);
    repoGroup.add(resolvedInstallRow);

    const uninstallRow = new Adw.ActionRow({
        title: 'Uninstall Extension',
        subtitle: 'Removes installed files from your local GNOME Shell extensions folder.',
    });
    const uninstallBtn = new Gtk.Button({
        label: 'Uninstall',
        valign: Gtk.Align.CENTER,
        css_classes: ['destructive-action', 'nomon-manager-action-btn'],
    });
    tracker.connect(uninstallBtn, 'clicked', () => {
        const ext = getSelectedExtension();
        if (ext)
            onUninstallExtension?.(ext);
    });
    uninstallRow.add_suffix(uninstallBtn);
    repoGroup.add(uninstallRow);

    return {
        group: repoGroup,
        installRow: resolvedInstallRow,
        installBtn,
        uninstallRow,
        uninstallBtn,
    };
}

/**
 * Synchronizes the Repository/Installed Package group rows and buttons.
 *
 * @param {object} widgets
 * @param {object} ext
 * @param {object} state
 */
export function syncRepoPackageSection(widgets, ext, {
    busyActions,
    syncButtonState,
    bulkPackageBusy = false,
    pendingToggle = false,
}) {
    const isInstalling = Boolean(busyActions?.has('install'));
    const isUninstalling = Boolean(busyActions?.has('uninstall'));
    const isPackageBlocked = Boolean(bulkPackageBusy || pendingToggle);
    const displayName = getExtensionDisplayName(ext);
    const showInstallRow = Boolean(ext.inRepo);
    const showUninstallRow = ext.status?.isInstalled !== undefined
        ? Boolean(ext.status.isInstalled)
        : Boolean(ext.installedOnDisk || ext.inShell);

    widgets.repoGroup.visible = showInstallRow || showUninstallRow;
    widgets.repoGroup.title = showInstallRow ? 'Repository Package' : 'Installed Extension';

    if (widgets.installRow)
        widgets.installRow.visible = showInstallRow;
    if (widgets.installBtn)
        widgets.installBtn.visible = showInstallRow;

    if (showInstallRow) {
        const installLabel = ext.installedOnDisk ? 'Update' : 'Install';
        widgets.installRow.title = ext.installedOnDisk
            ? 'Update from Repository'
            : 'Install from Repository';
        widgets.installRow.subtitle = `Source: extensions/${ext.slug}`;
        setButtonAccessibleLabel(widgets.installBtn, `${installLabel} ${displayName}`);
        syncButtonState(widgets.installBtn, {
            busy: isInstalling,
            loadingLabel: isInstalling ? busyActions.get('install') : null,
            label: installLabel,
            sensitive: !isUninstalling && !isPackageBlocked,
        });
    }

    widgets.uninstallRow.visible = showUninstallRow;
    if (widgets.uninstallBtn)
        widgets.uninstallBtn.visible = showUninstallRow;
    if (showUninstallRow) {
        widgets.uninstallRow.subtitle = showInstallRow
            ? 'Removes installed files from your local GNOME Shell extensions folder.'
            : 'Not present in this repository. Removes installed files from your local GNOME Shell extensions folder.';
        if (widgets.uninstallBtn) {
            setButtonAccessibleLabel(widgets.uninstallBtn, `Uninstall ${displayName}`);
            syncButtonState(widgets.uninstallBtn, {
                busy: isUninstalling,
                loadingLabel: isUninstalling ? busyActions.get('uninstall') : null,
                label: 'Uninstall',
                sensitive: !isInstalling && !isPackageBlocked,
            });
        }
    }
}

/**
 * Builds the optional Architecture & Permissions disclosure group.
 *
 * @returns {{group: Adw.PreferencesGroup}}
 */
export function buildSecurityNoticeSection() {
    const group = new Adw.PreferencesGroup({
        title: 'Architecture &amp; Permissions',
        visible: false,
    });
    return {group};
}

/**
 * Synchronizes the optional Architecture & Permissions disclosure rows.
 * Skips teardown/rebuild when the selected extension UUID has not changed.
 *
 * @param {Adw.PreferencesGroup|null|undefined} group
 * @param {Array<Adw.ActionRow>} existingRows
 * @param {object|null|undefined} ext
 * @param {string|null|undefined} [previousUuid=undefined]
 * @returns {Array<Adw.ActionRow>}
 */
export function syncSecurityNoticeSection(group, existingRows, ext, previousUuid = undefined) {
    if (!group)
        return existingRows;

    const nextUuid = ext?.uuid ?? null;
    if (previousUuid !== undefined && previousUuid === nextUuid)
        return existingRows;

    for (const row of existingRows)
        group.remove(row);

    const notice = resolveExtensionSecurityNotice(nextUuid);
    if (!notice) {
        group.visible = false;
        return [];
    }

    group.title = notice.title;
    group.description = notice.description;

    const nextRows = [];
    for (const item of notice.rows) {
        const row = new Adw.ActionRow({
            title: item.title,
            subtitle: item.subtitle,
            use_markup: false,
            title_lines: 2,
            subtitle_lines: 6,
        });
        if (item.icon) {
            row.add_prefix(new Gtk.Image({
                icon_name: item.icon,
                valign: Gtk.Align.CENTER,
            }));
        }
        group.add(row);
        nextRows.push(row);
    }

    group.visible = true;
    return nextRows;
}

/**
 * Builds the Extension Logs ActionRow wired to the injected callback.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {() => object|null} options.getSelectedExtension
 * @param {(ext: object) => void} [options.onShowLogs]
 * @returns {{row: Adw.ActionRow, button: Gtk.Button}}
 */
export function buildLogsRow({tracker, getSelectedExtension, onShowLogs}) {
    const row = new Adw.ActionRow({
        title: 'Extension Logs',
        activatable: true,
        use_markup: false,
    });
    const chevron = new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['dimmed'],
    });
    row.add_suffix(chevron);
    tracker.connect(row, 'activated', () => {
        const ext = getSelectedExtension?.();
        if (ext)
            onShowLogs?.(ext);
    });
    return {row, button: null};
}

/**
 * Builds the Quick Overview PreferencesGroup shown for extensions that expose
 * a compact read-only summary (e.g. Island, Salah).
 *
 * @returns {{group: Adw.PreferencesGroup, row: Adw.ActionRow}}
 */
export function buildQuickSettingsSection() {
    const group = new Adw.PreferencesGroup({
        title: 'Quick Overview',
        visible: false,
    });
    const row = new Adw.ActionRow({
        title: '',
        subtitle: '',
        use_markup: false,
    });
    group.add(row);
    return {group, row};
}

/**
 * Synchronizes the Quick Overview section with the given summary snapshot.
 *
 * @param {{group: Adw.PreferencesGroup|null, row: Adw.ActionRow|null}} widgets
 * @param {{title?: string, subtitle?: string}|null} summary
 */
export function syncQuickSettingsSection(widgets, summary) {
    if (!widgets?.group || !widgets?.row)
        return;

    if (summary && summary.title) {
        widgets.row.title = summary.title;
        widgets.row.subtitle = summary.subtitle || '';
        widgets.group.visible = true;
    } else {
        widgets.group.visible = false;
    }
}
