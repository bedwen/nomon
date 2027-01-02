/**
 * tools/manager/ui/managerWindow.js
 *
 * GTK 4 + Libadwaita (Adw) split-view window coordinator for Nomon Manager.
 * Pure UI layer: receives view-model snapshots and dispatches user actions
 * through injected callbacks, delegating section rendering, sidebar row
 * reconciliation, dialogs, and unified button loading to focused UI submodules.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {resolveThemeState} from '../../../shared/designTokens.js';
import {setAccessibleLabel} from '../../../shared/gtkA11y.js';
import {
    DEFAULT_THEME_CONFIG,
    getThemeFingerprint,
    resolveEffectiveTheme,
} from '../../../shared/themeLogic.js';
import {
    filterExtensionsForSidebar,
    getUpdatableRepoExtensions,
} from '../logic/extensionModel.js';
import {
    ButtonLoadingController,
    createLoadingChild,
} from './buttonLoading.js';
import {
    buildDependencySection,
    createDependencyErrorRow,
    createDependencyLoadingRow,
    createDependencyRow,
    syncDependencyGroup,
    updateDependencyRow,
} from './dependencySection.js';
import {
    buildControlsSection,
    buildHeroSection,
    buildLogsRow,
    buildQuickSettingsSection,
    buildRepoPackageSection,
    buildSecurityNoticeSection,
    syncControlsSection,
    syncHeroSection,
    syncQuickSettingsSection,
    syncRepoPackageSection,
    syncSecurityNoticeSection,
} from './detailSections.js';
import {
    confirmPresetApplyDialog,
    confirmResetExtensionSettingsDialog,
    confirmSettingsImportDialog,
    confirmUninstallDialog,
    copyTextToClipboard,
    pickExportSettingsFile,
    pickImportSettingsFile,
    showCheckFailureDialog,
    showLogsDialog,
    showToast,
} from './dialogs.js';
import {
    createAppearanceHubPage,
    createProfilesBackupHubPage,
    createShortcutsHubPage,
} from './hubPages.js';
import {showOnboardingDialog} from './onboardingDialog.js';
import {PreviewCard} from './previewCard.js';
import {showAppearanceDialog} from './appearanceDialog.js';
import {showPillEditorDialog} from './pillEditorDialog.js';
import {
    buildExtensionSettingsPage,
    hasEmbeddedSettingsPage,
} from './settings/index.js';
import {normalizeTranslator} from '../../../shared/gtkGettext.js';
import {showShortcutsDialog} from './shortcutsDialog.js';
import {createSynergyPage} from './synergyPage.js';
import {
    buildSidebarPage,
    createSidebarRow,
    reconcileSidebarRows,
    syncSidebarRowSwitch,
    updateSidebarRow,
} from './sidebarPane.js';
import {buildManagerCssForTheme} from './styles.js';
import {
    getExtensionDisplayName,
    isWidgetDescendantOf,
    setButtonAccessibleLabel,
} from './uiHelpers.js';

const DEFAULT_APP_ICON_NAME = 'local.nomon.Manager';

function normalizeSettingsSearchText(text) {
    if (typeof text !== 'string' || !text)
        return '';
    return text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .toLowerCase();
}

function disableNestedPreferencesScroll(widget) {
    if (!widget)
        return;
    if (widget instanceof Adw.PreferencesPage) {
        const innerScroll = widget.get_first_child?.();
        if (innerScroll && typeof innerScroll.set_policy === 'function') {
            innerScroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.NEVER);
            innerScroll.set_propagate_natural_height?.(true);
        }
        return;
    }
    let child = widget.get_first_child?.();
    while (child) {
        disableNestedPreferencesScroll(child);
        child = child.get_next_sibling?.();
    }
}

function collectExpanderChildRows(expanderRow) {
    const childRows = [];
    const walkRevealer = widget => {
        if (!widget)
            return;
        if (widget instanceof Adw.PreferencesRow) {
            childRows.push(widget);
            return;
        }
        let child = widget.get_first_child?.();
        while (child) {
            walkRevealer(child);
            child = child.get_next_sibling?.();
        }
    };
    const findRevealers = widget => {
        if (!widget)
            return;
        if (widget instanceof Gtk.Revealer) {
            walkRevealer(widget);
            return;
        }
        let child = widget.get_first_child?.();
        while (child) {
            findRevealers(child);
            child = child.get_next_sibling?.();
        }
    };
    findRevealers(expanderRow);
    return childRows;
}

function collectGroupRows(group) {
    const rows = [];
    const walk = widget => {
        if (!widget)
            return;
        if (widget instanceof Adw.ExpanderRow) {
            rows.push({
                row: widget,
                isExpander: true,
                childRows: collectExpanderChildRows(widget),
            });
            return;
        }
        if (widget instanceof Adw.PreferencesRow) {
            rows.push({
                row: widget,
                isExpander: false,
                childRows: [],
            });
            return;
        }
        let child = widget.get_first_child?.();
        while (child) {
            walk(child);
            child = child.get_next_sibling?.();
        }
    };
    let child = group.get_first_child?.();
    while (child) {
        walk(child);
        child = child.get_next_sibling?.();
    }
    return rows;
}

function collectPreferencesGroups(root) {
    const groups = [];
    const walk = widget => {
        if (!widget)
            return;
        if (widget instanceof Adw.PreferencesGroup) {
            groups.push({
                group: widget,
                rows: collectGroupRows(widget),
            });
            return;
        }
        let child = widget.get_first_child?.();
        while (child) {
            walk(child);
            child = child.get_next_sibling?.();
        }
    };
    walk(root);
    return groups;
}

function findFirstViewStack(root) {
    if (!root)
        return null;
    if (root instanceof Adw.ViewStack)
        return root;
    let child = root.get_first_child?.();
    while (child) {
        const found = findFirstViewStack(child);
        if (found)
            return found;
        child = child.get_next_sibling?.();
    }
    return null;
}

function collectSettingsTree(root) {
    const viewStack = findFirstViewStack(root);
    if (viewStack) {
        const tabs = [];
        let child = viewStack.get_first_child?.();
        while (child) {
            const page = viewStack.get_page?.(child) ?? null;
            const name = page?.name ?? page?.get_name?.() ?? null;
            tabs.push({
                child,
                name,
                page,
                groups: collectPreferencesGroups(child),
                matchCount: 0,
            });
            child = child.get_next_sibling?.();
        }
        return {viewStack, tabs};
    }
    return {
        viewStack: null,
        tabs: [{
            child: root,
            name: null,
            page: null,
            groups: collectPreferencesGroups(root),
            matchCount: 0,
        }],
    };
}

export class NomonManagerWindow {
    /**
     * @param {object} options
     * @param {Adw.Application} options.application
     * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
     * @param {import('../logic/previewRegistry.js').PreviewRegistry} options.previewRegistry
     * @param {string|null} [options.iconSearchPath]
     * @param {string|null} [options.wordmarkPath]
     * @param {object} options.callbacks
     */
    constructor({application, tracker, previewRegistry, translator = null, iconSearchPath = null, wordmarkPath = null, showDevTools = false, callbacks}) {
        this._app = application;
        this._tracker = tracker;
        this._translator = normalizeTranslator(translator);
        this._t = this._translator.t;
        this._callbacks = callbacks;
        this._iconSearchPath = iconSearchPath;
        this._wordmarkPath = wordmarkPath;
        this._showDevTools = Boolean(showDevTools);
        this._listScope = this._tracker.createScope();
        this._rowMap = new Map();
        this._buttonLoader = this._createButtonLoader();
        this._extensionBusyActions = new Map();
        this._bulkPackageAction = null;
        this._suppressSidebarSelect = false;
        this._suppressDetailSwitch = false;
        this._extensions = [];
        this._sidebarQuery = '';
        this._sidebarFilter = 'all';
        this._selectedUuid = null;
        this._detailScrolled = null;
        this._lastDetailScrollUuid = null;
        this._detailEnableSwitch = null;
        this._heroMorePopover = null;
        this._hasInitialRender = false;
        this._pendingToggles = new Set();
        this._pendingToggleTargets = new Map();
        this._pendingToggleFocus = new Map();
        this._shellConnected = false;
        this._userExtensionsDisabled = false;
        this._settingsAvailable = false;
        this._dependencyReports = new Map();
        this._depCheckingUuids = new Set();
        this._depRows = [];
        this._depRowEntries = new Map();
        this._depRowOrder = [];
        this._depLoadingRow = null;
        this._depMode = 'none';
        this._lastDepsDescription = null;
        this._securityNoticeRows = [];
        this._securityNoticeUuid = null;

        this._iconName = application?.application_id || DEFAULT_APP_ICON_NAME;
        this._styleManager = Adw.StyleManager.get_default();
        this._themeConfig = DEFAULT_THEME_CONFIG;
        this._gnomeTheme = null;
        this._appearanceDialog = null;
        this._shortcutsDialog = null;
        this._onboardingHandle = null;
        this._setDevToolsAvailable = null;
        this._synergySchemaValues = null;
        this._shortcutsOverview = null;
        this._activeHub = 'extensions';
        this._detailViewMode = 'overview';
        this._settingsPageScope = null;
        this._settingsPageUuid = null;
        this._settingsPageOnThemeChange = null;
        this._settingsSearchEntry = null;
        this._settingsSearchBox = null;
        this._settingsSearchEmptyLabel = null;
        this._settingsSearchWidget = null;
        this._settingsSearchActive = false;
        this._applyingSettingsSearch = false;
        this._settingsSearchBaseVisible = new Map();
        this._settingsSearchBaseExpanded = new Map();
        this._settingsSearchObserved = new Set();
        this._settingsSearchPreTabName = null;
        this._settingsSearchAutoSwitchedTab = false;
        this._themeState = resolveThemeState(this._styleManager);
        this._applyingColorScheme = false;
        this._lastAppliedCss = null;
        this._lastThemeFingerprint = getThemeFingerprint(this._themeState);
        this._cssProvider = null;
        this._wordmarkLabel = null;
        this._registerAppIcon();
        this._installCss();
        this._buildWindow(previewRegistry);
        this._bindStyleManager();
    }

    _createButtonLoader() {
        return new ButtonLoadingController({
            isDisposed: () => Boolean(this._tracker?.disposed),
            createChild: loadingLabel => this._createLoadingChild(loadingLabel),
        });
    }

    _getButtonLoader() {
        if (!this._buttonLoader)
            this._buttonLoader = this._createButtonLoader();
        return this._buttonLoader;
    }

    _createLoadingChild(loadingLabel = null) {
        return createLoadingChild(loadingLabel);
    }

    _registerAppIcon() {
        if (!this._iconSearchPath)
            return;

        try {
            const display = Gdk.Display.get_default();
            if (!display || !Gtk.IconTheme?.get_for_display)
                return;
            const theme = Gtk.IconTheme.get_for_display(display);
            theme.add_search_path(this._iconSearchPath);
            Gtk.Window.set_default_icon_name(this._iconName);
        } catch {
            // Optional icon path unavailable in headless environments
        }
    }

    get widget() {
        return this._window;
    }

    /**
     * Updates the cached offline CLI dependency & security update report for an extension.
     *
     * @param {string} uuid
     * @param {object|null} report
     */
    setDependencyReport(uuid, report) {
        if (!uuid)
            return;
        if (!this._dependencyReports)
            this._dependencyReports = new Map();
        this._dependencyReports.set(uuid, report);
        if (uuid === this._selectedUuid)
            this._syncDependencyGroup(this._getSelectedExtension());
    }

    /**
     * Tracks whether an offline CLI dependency check is currently in flight for a given extension.
     *
     * @param {string} uuid
     * @param {boolean} checking
     */
    setDependencyChecking(uuid, checking) {
        if (!uuid)
            return;
        if (!this._depCheckingUuids)
            this._depCheckingUuids = new Set();
        if (checking)
            this._depCheckingUuids.add(uuid);
        else
            this._depCheckingUuids.delete(uuid);

        if (uuid === this._selectedUuid)
            this._syncDepsRefreshButton(uuid);
    }

    /**
     * Returns the current per-extension async busy state descriptor, or null when idle.
     *
     * @param {string|null|undefined} uuid
     * @returns {{action: string, label: string, detail: string}|null}
     */
    getExtensionBusyState(uuid) {
        if (!uuid)
            return null;

        const actions = this._extensionBusyActions?.get(uuid);
        if (actions && actions.size > 0) {
            if (actions.has('install')) {
                const label = actions.get('install') || 'Installing…';
                const isUpdate = typeof label === 'string' && label.startsWith('Updating');
                return {
                    action: isUpdate ? 'update' : 'install',
                    label,
                    detail: isUpdate
                        ? 'Updating extension from repository…'
                        : 'Installing extension from repository…',
                };
            }
            if (actions.has('uninstall')) {
                const label = actions.get('uninstall') || 'Uninstalling…';
                return {
                    action: 'uninstall',
                    label,
                    detail: 'Uninstalling extension…',
                };
            }
            if (actions.has('prefs')) {
                const label = actions.get('prefs') || 'Opening…';
                return {
                    action: 'prefs',
                    label,
                    detail: 'Opening extension preferences…',
                };
            }
            if (actions.has('resetSettings')) {
                const label = actions.get('resetSettings') || 'Resetting…';
                return {
                    action: 'resetSettings',
                    label,
                    detail: 'Resetting extension settings to defaults…',
                };
            }
        }

        if (this._pendingToggles?.has(uuid)) {
            const desired = this._pendingToggleTargets?.get(uuid);
            const disabling = desired === false;
            return {
                action: disabling ? 'disabling' : 'enabling',
                label: disabling ? 'Disabling…' : 'Enabling…',
                detail: disabling ? 'Disabling extension…' : 'Enabling extension…',
            };
        }

        return null;
    }

    /**
     * Sets or clears a per-extension async action busy state and refreshes affected widgets.
     *
     * @param {string} uuid
     * @param {'install'|'uninstall'|'prefs'|'resetSettings'} actionKey
     * @param {boolean} busy
     * @param {string|null} [loadingLabel=null]
     */
    setExtensionActionBusy(uuid, actionKey, busy, loadingLabel = null) {
        if (!uuid || !actionKey)
            return;
        if (!this._extensionBusyActions)
            this._extensionBusyActions = new Map();

        if (busy) {
            let actions = this._extensionBusyActions.get(uuid);
            if (!actions) {
                actions = new Map();
                this._extensionBusyActions.set(uuid, actions);
            }
            actions.set(actionKey, loadingLabel);
        } else {
            const actions = this._extensionBusyActions.get(uuid);
            if (actions) {
                actions.delete(actionKey);
                if (actions.size === 0)
                    this._extensionBusyActions.delete(uuid);
            }
        }

        this._syncSidebarRowSensitivity(uuid);
        this._syncBulkActionButtons();
        if (this._detailStack)
            this._syncSelectedDetail();
    }

    present() {
        this._window.present();
    }

    showToast(message, timeout = 3) {
        showToast(this._toastOverlay, message, {
            timeout,
            disposed: Boolean(this._tracker?.disposed),
        });
    }

    setConnectionBanner(connected, errorMessage = null) {
        const nextConnected = Boolean(connected);
        const changed = this._shellConnected !== nextConnected;
        this._shellConnected = nextConnected;

        if (this._offlineBanner) {
            if (nextConnected) {
                this._offlineBanner.revealed = false;
                this._offlineBanner.set_tooltip_text(null);
            } else {
                this._offlineBanner.title = 'GNOME Shell is unavailable — live controls are disabled.';
                this._offlineBanner.set_tooltip_text(errorMessage || null);
                this._offlineBanner.revealed = true;
            }
        }

        if (changed) {
            if (this._rowMap) {
                for (const uuid of this._rowMap.keys())
                    this._syncSidebarRowSensitivity(uuid);
            }
            if (this._detailStack)
                this._syncSelectedDetail();
        }
    }

    setUserExtensionsBanner(disabled, canModify = false) {
        this._userExtensionsDisabled = Boolean(disabled);
        this._settingsAvailable = Boolean(canModify);
        if (!this._globalDisabledBanner)
            return;

        this._globalDisabledBanner.button_label = canModify ? 'Enable Extensions' : '';
        this._globalDisabledBanner.revealed = Boolean(disabled);
    }

    setTogglePending(uuid, pending, desired = null) {
        if (!this._pendingToggleTargets)
            this._pendingToggleTargets = new Map();
        if (!this._pendingToggleFocus)
            this._pendingToggleFocus = new Map();

        if (pending) {
            const focusWidget = this._window?.get_focus?.() ?? null;
            if (focusWidget) {
                const entry = this._rowMap?.get(uuid);
                if (entry?.quickSwitch && isWidgetDescendantOf(focusWidget, entry.quickSwitch)) {
                    this._pendingToggleFocus.set(uuid, 'sidebar-switch');
                } else if (
                    uuid === this._selectedUuid &&
                    this._detailEnableSwitch &&
                    isWidgetDescendantOf(focusWidget, this._detailEnableSwitch)
                ) {
                    this._pendingToggleFocus.set(uuid, 'detail-switch');
                }
            }
            this._pendingToggles.add(uuid);
            if (typeof desired === 'boolean')
                this._pendingToggleTargets.set(uuid, desired);
        } else {
            this._pendingToggles.delete(uuid);
            this._pendingToggleTargets.delete(uuid);
        }

        this._syncBulkActionButtons();
        this._syncSelectedDetail();
        this._syncSidebarRowSensitivity(uuid);

        if (!pending && this._pendingToggleFocus.has(uuid)) {
            const savedTarget = this._pendingToggleFocus.get(uuid);
            this._pendingToggleFocus.delete(uuid);
            this._restorePendingToggleFocus(uuid, savedTarget);
        }
    }

    _restorePendingToggleFocus(uuid, savedTarget) {
        const currentFocus = this._window?.get_focus?.() ?? null;

        if (savedTarget === 'sidebar-switch') {
            const entry = this._rowMap?.get(uuid);
            if (!entry?.quickSwitch?.sensitive)
                return;
            if (
                !currentFocus ||
                currentFocus === entry.row ||
                isWidgetDescendantOf(currentFocus, entry.row)
            ) {
                if (currentFocus !== entry.quickSwitch)
                    entry.quickSwitch.grab_focus?.();
            }
            return;
        }

        if (savedTarget === 'detail-switch') {
            if (uuid !== this._selectedUuid || !this._isLiveFocusable(this._detailEnableSwitch))
                return;
            if (!currentFocus || isWidgetDescendantOf(currentFocus, this._detailEnableSwitch)) {
                if (currentFocus !== this._detailEnableSwitch)
                    this._detailEnableSwitch.grab_focus?.();
            }
        }
    }

    /**
     * Renders the full extension list and updates the active detail view.
     *
     * @param {Array<object>} extensions
     * @param {string|null} selectedUuid
     * @param {object} [state]
     */
    renderState(extensions, selectedUuid, {shellConnected, userExtensionsDisabled} = {}) {
        if (this._tracker.disposed)
            return;

        if (shellConnected !== undefined)
            this._shellConnected = Boolean(shellConnected);
        if (userExtensionsDisabled !== undefined)
            this._userExtensionsDisabled = Boolean(userExtensionsDisabled);

        const isInitialRender = this._hasInitialRender === false;
        this._hasInitialRender = true;
        this._extensions = extensions;
        this._selectedUuid = selectedUuid;

        if (isInitialRender) {
            this._sidebarStack?.set_transition_type?.(Gtk.StackTransitionType.NONE);
            this._detailStack?.set_transition_type?.(Gtk.StackTransitionType.NONE);
        }

        try {
            this._reconcileSidebarRows();
            this._syncBulkActionButtons();
            this._syncSelectedDetail();
            this._synergyHub?.update(this._extensions, this._synergySchemaValues);
            this._settingsPageOnSynergyUpdate?.(this._extensions, this._synergySchemaValues);
            this._profilesHub?.update(this._extensions);
        } finally {
            if (isInitialRender) {
                this._sidebarStack?.set_transition_type?.(Gtk.StackTransitionType.CROSSFADE);
                this._detailStack?.set_transition_type?.(Gtk.StackTransitionType.CROSSFADE);
            }
        }
    }

    async withActionLoading(actionKey, fn, loadingLabel = null, {uuid = null} = {}) {
        const isPerExtensionAction =
            actionKey === 'install' ||
            actionKey === 'uninstall' ||
            actionKey === 'prefs' ||
            actionKey === 'resetSettings';
        if (uuid && isPerExtensionAction) {
            this.setExtensionActionBusy(uuid, actionKey, true, loadingLabel);
            try {
                return await fn();
            } finally {
                this.setExtensionActionBusy(uuid, actionKey, false);
            }
        }

        const button = this._getActionButton(actionKey);
        const isBulkPackageAction = actionKey === 'updateAll' || actionKey === 'installAll';
        if (isBulkPackageAction) {
            this._bulkPackageAction = actionKey;
            this._syncAllSidebarRowsSensitivity();
            if (this._detailStack)
                this._syncSelectedDetail();
            try {
                if (!button) {
                    this._syncBulkActionButtons();
                    return await fn();
                }
                return await this._getButtonLoader().withLoading(
                    button,
                    () => {
                        this._syncBulkActionButtons();
                        return fn();
                    },
                    {loadingLabel}
                );
            } finally {
                this._bulkPackageAction = null;
                this._syncBulkActionButtons();
                this._syncAllSidebarRowsSensitivity();
                if (this._detailStack)
                    this._syncSelectedDetail();
            }
        }

        if (!button)
            return fn();

        const resolveLabel = button === this._installBtn
            ? () => {
                const selectedExt = this._getSelectedExtension?.();
                if (selectedExt?.inRepo)
                    return selectedExt.installedOnDisk ? 'Update' : 'Install';
                return null;
            }
            : null;

        return this._getButtonLoader().withLoading(button, fn, {loadingLabel, resolveLabel});
    }

    confirmUninstall(displayName, uuid, {inRepo = true} = {}) {
        return confirmUninstallDialog(this._window, displayName, uuid, {inRepo});
    }

    confirmResetExtensionSettings(displayName, uuid) {
        return confirmResetExtensionSettingsDialog(this._window, displayName, uuid, {
            tracker: this._tracker,
        });
    }

    confirmPresetApply(plan) {
        return confirmPresetApplyDialog(this._window, plan, {
            tracker: this._tracker,
        });
    }

    setActiveHub(hubId) {
        if (!this._hubStack || typeof hubId !== 'string')
            return;
        const valid = ['extensions', 'synergy', 'appearance', 'shortcuts', 'profiles'];
        if (!valid.includes(hubId))
            return;
        this._activeHub = hubId;
        this._hubStack.set_visible_child_name(hubId);
        this._callbacks?.onHubChanged?.(hubId);
    }

    /**
     * Switches to the Extensions hub, selects the requested extension when
     * provided, and opens its embedded Settings view directly.
     *
     * @param {string|null} [uuid=null]
     * @returns {boolean}
     */
    openExtensionSettings(uuid = null) {
        this.setActiveHub('extensions');
        if (uuid) {
            const exists = this._extensions.some(ext => ext.uuid === uuid);
            if (!exists)
                return false;
            this._selectedUuid = uuid;
            this._callbacks?.onSelectExtension?.(uuid);
            this._reconcileSidebarRows();
        }
        const ext = this._getSelectedExtension();
        if (!ext || !hasEmbeddedSettingsPage(ext.uuid))
            return false;
        this._detailViewMode = 'settings';
        const mounted = this._mountEmbeddedSettingsPage(ext);
        if (this._embeddedSettingsContainer)
            this._embeddedSettingsContainer.visible = mounted;
        this._detailStack?.set_visible_child_name('detail');
        if (this._splitView?.collapsed)
            this._splitView.show_content = true;
        return true;
    }

    getActiveHub() {
        if (this._hubStack?.get_visible_child_name)
            return this._hubStack.get_visible_child_name() || this._activeHub;
        return this._activeHub;
    }

    setSynergySchemaValues(schemaValues) {
        this._synergySchemaValues = schemaValues ?? null;
        this._synergyHub?.update(this._extensions, this._synergySchemaValues);
        this._settingsPageOnSynergyUpdate?.(this._extensions, this._synergySchemaValues);
    }

    setShortcutsOverview(overview) {
        this._shortcutsOverview = overview ?? null;
        this._shortcutsHub?.update(this._shortcutsOverview);
        this._shortcutsDialog?.update?.(this._shortcutsOverview, {
            extensions: this._extensions,
            shellConnected: this._shellConnected,
        });
    }

    setDevToolsAvailable(available) {
        this._showDevTools = Boolean(available);
        this._setDevToolsAvailable?.(this._showDevTools);
    }

    showOnboardingDialog({needsRelogin = false, onApplyProfile, onUpdateThemeConfig, onComplete, onDismiss} = {}) {
        if (this._onboardingHandle?.dialog)
            return this._onboardingHandle;

        const handle = showOnboardingDialog(this._window, {
            tracker: this._tracker,
            extensions: this._extensions,
            themeConfig: this._themeConfig,
            needsRelogin,
            onApplyProfile,
            onUpdateThemeConfig,
            onComplete: async profileId => {
                this._onboardingHandle = null;
                await onComplete?.(profileId);
            },
            onDismiss: () => {
                this._onboardingHandle = null;
                onDismiss?.();
            },
        });
        this._onboardingHandle = handle;
        return handle;
    }

    showCheckFailureDialog(output) {
        showCheckFailureDialog(this._window, output);
    }

    showLogsDialog(title, output, options = {}) {
        showLogsDialog(this._window, title, output, {
            tracker: this._tracker,
            ...options,
        });
    }

    copyToClipboard(text) {
        return copyTextToClipboard(text);
    }

    showShortcutsDialog(overview, options = {}) {
        if (this._shortcutsDialog?.dialog) {
            this._shortcutsDialog.update?.(overview, {
                extensions: this._extensions,
                shellConnected: this._shellConnected,
            });
            if (!Adw.Dialog || !(this._shortcutsDialog.dialog instanceof Adw.Dialog))
                this._shortcutsDialog.dialog.present?.();
            return this._shortcutsDialog;
        }

        const userOnClose = options?.onClose;
        let handle = null;
        const clearIfSame = () => {
            if (this._shortcutsDialog === handle)
                this._shortcutsDialog = null;
        };

        handle = showShortcutsDialog(this._window, overview, {
            tracker: this._tracker,
            onOpenPrefs: ext => this._callbacks?.onOpenPrefs?.(ext),
            onSetShortcut: req => this._callbacks?.onSetShortcut?.(req),
            onResetShortcut: req => this._callbacks?.onResetShortcut?.(req),
            onRefresh: () => this._callbacks?.onRefreshShortcuts?.(),
            extensions: this._extensions,
            shellConnected: this._shellConnected,
            ...options,
            onClose: () => {
                clearIfSame();
                userOnClose?.();
                this._callbacks?.onShortcutsDialogClosed?.();
            },
        });
        this._shortcutsDialog = handle;
        return handle;
    }

    showPillEditorDialog({items = [], onSaveItems, onResetItems} = {}) {
        if (this._pillEditorDialog?.dialog) {
            this._pillEditorDialog.update(items);
            return this._pillEditorDialog;
        }

        const handle = showPillEditorDialog(this._window, {
            tracker: this._tracker,
            items,
            onSaveItems: nextItems => onSaveItems?.(nextItems),
            onResetItems: () => onResetItems?.(),
        });
        this._pillEditorDialog = handle;
        this._tracker.connect(handle.dialog, 'closed', () => {
            if (this._pillEditorDialog === handle)
                this._pillEditorDialog = null;
        });
        return handle;
    }

    showAppearanceDialog({config, gnomeTheme = null, onUpdateConfig, onResetConfig} = {}) {
        if (this._appearanceDialog?.dialog) {
            this._appearanceDialog.update(
                config ?? this._themeConfig,
                this._themeState,
                gnomeTheme ?? this._gnomeTheme
            );
            return this._appearanceDialog;
        }

        let handle = null;
        handle = showAppearanceDialog(this._window, {
            tracker: this._tracker,
            config: config ?? this._themeConfig,
            resolvedTheme: this._themeState,
            gnomeTheme: gnomeTheme ?? this._gnomeTheme,
            onUpdateConfig: nextCfg => onUpdateConfig?.(nextCfg),
            onResetConfig: () => onResetConfig?.(),
            onClosed: () => {
                if (this._appearanceDialog === handle)
                    this._appearanceDialog = null;
            },
        });
        this._appearanceDialog = handle;
        return handle;
    }

    setThemeConfig(themeConfig, gnomeTheme = null) {
        this._themeConfig = themeConfig ?? DEFAULT_THEME_CONFIG;
        if (gnomeTheme)
            this._gnomeTheme = gnomeTheme;
        this._applyingColorScheme = true;
        try {
            this._applyColorSchemeForConfig(this._themeConfig);
        } finally {
            this._applyingColorScheme = false;
        }
        this._syncTheme();
    }

    _applyColorSchemeForConfig(themeConfig) {
        if (!this._styleManager || typeof this._styleManager.set_color_scheme !== 'function')
            return;
        if (!Adw.ColorScheme)
            return;

        if (themeConfig?.syncGnomeTheme || !themeConfig?.mode || themeConfig.mode === 'system')
            this._styleManager.set_color_scheme(Adw.ColorScheme.DEFAULT);
        else if (themeConfig.mode === 'dark')
            this._styleManager.set_color_scheme(Adw.ColorScheme.FORCE_DARK);
        else if (themeConfig.mode === 'light')
            this._styleManager.set_color_scheme(Adw.ColorScheme.FORCE_LIGHT);
    }

    pickExportSettingsFile(options = {}) {
        return pickExportSettingsFile(this._window, options);
    }

    pickImportSettingsFile(options = {}) {
        return pickImportSettingsFile(this._window, options);
    }

    confirmSettingsImport(plan, {fileName = '', replan = null} = {}) {
        return confirmSettingsImportDialog(this._window, plan, {
            fileName,
            replan,
            tracker: this._tracker,
        });
    }

    showWaylandRestartBanner(message = 'Changes installed — log out and back in to reload your desktop session.') {
        if (!this._waylandBanner)
            return;
        this._waylandBanner.title = message;
        this._waylandBanner.revealed = true;
    }

    _installCss() {
        const display = Gdk.Display.get_default();
        if (!display)
            return;

        const provider = new Gtk.CssProvider();
        const initialCss = buildManagerCssForTheme(this._themeState);
        provider.load_from_string(initialCss);
        Gtk.StyleContext.add_provider_for_display(
            display,
            provider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );
        this._cssProvider = provider;
        this._lastAppliedCss = initialCss;
        this._lastThemeFingerprint = getThemeFingerprint(this._themeState);

        this._tracker.addCleanup(() => {
            this._cssProvider = null;
            this._lastAppliedCss = null;
            this._lastThemeFingerprint = null;
            try {
                Gtk.StyleContext.remove_provider_for_display(display, provider);
            } catch {
                // Display already closed
            }
        });
    }

    _applyThemeClasses(themeState) {
        if (!this._window)
            return;

        if (themeState.dark) {
            this._window.add_css_class('nomon-theme-dark');
            this._window.remove_css_class('nomon-theme-light');
        } else {
            this._window.add_css_class('nomon-theme-light');
            this._window.remove_css_class('nomon-theme-dark');
        }

        if (themeState.highContrast)
            this._window.add_css_class('nomon-high-contrast');
        else
            this._window.remove_css_class('nomon-high-contrast');
    }

    _bindStyleManager() {
        this._applyThemeClasses(this._themeState);
        if (!this._styleManager || !this._tracker)
            return;

        const onStyleChanged = () => {
            if (this._applyingColorScheme)
                return;
            this._syncTheme();
        };

        this._tracker.connect(this._styleManager, 'notify::dark', onStyleChanged);
        this._tracker.connect(this._styleManager, 'notify::high-contrast', onStyleChanged);
        if (this._styleManager.accent_color !== undefined)
            this._tracker.connect(this._styleManager, 'notify::accent-color', onStyleChanged);
    }

    _syncTheme() {
        const nextTheme = resolveEffectiveTheme({
            systemTheme: this._styleManager,
            themeConfig: this._themeConfig,
            gnomeTheme: this._gnomeTheme,
        });
        this._themeState = nextTheme;
        this._applyThemeClasses(nextTheme);
        if (this._cssProvider) {
            const nextCss = buildManagerCssForTheme(nextTheme);
            if (nextCss !== this._lastAppliedCss) {
                this._cssProvider.load_from_string(nextCss);
                this._lastAppliedCss = nextCss;
            }
        }
        const nextFingerprint = getThemeFingerprint(nextTheme);
        if (nextFingerprint !== this._lastThemeFingerprint) {
            this._lastThemeFingerprint = nextFingerprint;
            this._previewCard?.setTheme(nextTheme);
            this._settingsPageOnThemeChange?.(nextTheme);
        }
        this._appearanceDialog?.update?.(this._themeConfig, nextTheme, this._gnomeTheme);
        this._appearanceHub?.update?.(this._themeConfig, nextTheme, this._gnomeTheme);
    }

    _buildWindow(previewRegistry) {
        this._window = new Adw.ApplicationWindow({
            application: this._app,
            title: 'Nomon Manager',
            icon_name: this._iconName,
            default_width: 960,
            default_height: 660,
            width_request: 360,
            height_request: 480,
            css_classes: ['nomon-manager-window'],
        });

        this._toastOverlay = new Adw.ToastOverlay();
        this._window.set_content(this._toastOverlay);

        this._hubStack = new Adw.ViewStack({
            hexpand: true,
            vexpand: true,
        });

        this._splitView = new Adw.NavigationSplitView({
            min_sidebar_width: 280,
            max_sidebar_width: 340,
            sidebar_width_fraction: 0.34,
            css_classes: ['nomon-manager-split-view'],
        });

        // Responsive collapse on narrow windows
        let narrowBreakpoint = null;
        if (Adw.Breakpoint && Adw.BreakpointCondition) {
            narrowBreakpoint = new Adw.Breakpoint({
                condition: Adw.BreakpointCondition.parse('max-width: 680sp'),
            });
            narrowBreakpoint.add_setter(this._splitView, 'collapsed', true);
            this._window.add_breakpoint(narrowBreakpoint);
        }

        const sidebar = buildSidebarPage({
            tracker: this._tracker,
            callbacks: this._callbacks,
            showDevTools: this._showDevTools,
            onRowSelected: row => this._handleSidebarRowSelect(row),
            onRowActivated: row => this._handleSidebarRowActivate(row),
            onFilterChanged: ({query, filter}) => {
                this._sidebarQuery = query ?? '';
                this._sidebarFilter = filter ?? 'all';
                this._reconcileSidebarRows();
            },
        });
        this._wordmarkLabel = sidebar.wordmarkLabel;
        this._refreshBtn = sidebar.refreshBtn;
        this._checkBtn = sidebar.checkBtn;
        this._quickSetupBtn = sidebar.quickSetupBtn;
        this._copyDiagnosticsBtn = sidebar.copyDiagnosticsBtn;
        this._updateAllBtn = sidebar.updateAllBtn;
        this._setDevToolsAvailable = sidebar.setDevToolsAvailable;
        this._sidebarStack = sidebar.sidebarStack;
        this._listBox = sidebar.listBox;

        this._splitView.set_sidebar(sidebar.page);
        this._splitView.set_content(this._buildDetailPage(previewRegistry, narrowBreakpoint));

        this._hubStack.add_titled_with_icon(
            this._splitView,
            'extensions',
            'Extensions',
            'application-x-addon-symbolic'
        );

        this._synergyHub = createSynergyPage({
            tracker: this._tracker,
            callbacks: this._callbacks,
        });
        this._hubStack.add_titled_with_icon(
            this._synergyHub.widget,
            'synergy',
            'Integrations',
            'network-workgroup-symbolic'
        );

        this._appearanceHub = createAppearanceHubPage({
            tracker: this._tracker,
            callbacks: this._callbacks,
        });
        this._hubStack.add_titled_with_icon(
            this._appearanceHub.widget,
            'appearance',
            'Appearance',
            'preferences-desktop-appearance-symbolic'
        );

        this._shortcutsHub = createShortcutsHubPage({
            tracker: this._tracker,
            callbacks: this._callbacks,
        });
        this._hubStack.add_titled_with_icon(
            this._shortcutsHub.widget,
            'shortcuts',
            'Shortcuts',
            'preferences-desktop-keyboard-shortcuts-symbolic'
        );

        this._profilesHub = createProfilesBackupHubPage({
            tracker: this._tracker,
            callbacks: this._callbacks,
        });
        this._hubStack.add_titled_with_icon(
            this._profilesHub.widget,
            'profiles',
            'Profiles',
            'document-save-symbolic'
        );

        this._rootToolbarView = new Adw.ToolbarView({
            top_bar_style: Adw.ToolbarStyle.FLAT,
            css_classes: ['nomon-manager-root-view'],
        });
        const hubHeader = new Adw.HeaderBar({
            css_classes: ['nomon-manager-hub-headerbar'],
        });
        if (Adw.ViewSwitcher) {
            const switcher = new Adw.ViewSwitcher({
                stack: this._hubStack,
                policy: Adw.ViewSwitcherPolicy?.WIDE ?? 1,
            });
            hubHeader.set_title_widget(switcher);
        }
        this._rootToolbarView.add_top_bar(hubHeader);
        this._rootToolbarView.set_content(this._hubStack);

        if (Adw.ViewSwitcherBar) {
            this._hubSwitcherBar = new Adw.ViewSwitcherBar({
                stack: this._hubStack,
                reveal: false,
            });
            narrowBreakpoint?.add_setter?.(this._hubSwitcherBar, 'reveal', true);
            this._rootToolbarView.add_bottom_bar(this._hubSwitcherBar);
        }

        this._toastOverlay.set_child(this._rootToolbarView);

        this._tracker.connect(this._hubStack, 'notify::visible-child-name', () => {
            const nextHub = this._hubStack.get_visible_child_name?.() || 'extensions';
            if (nextHub !== this._activeHub) {
                this._activeHub = nextHub;
                this._callbacks?.onHubChanged?.(nextHub);
            }
        });

        this._tracker.connect(this._splitView, 'notify::show-content', () => {
            this._handleSplitViewShowContentChanged();
        });

        this._installShortcuts();

        this._tracker.addCleanup(() => {
            this._disposeSettingsPage();
            this._appearanceDialog = null;
            this._shortcutsDialog = null;
            this._onboardingHandle = null;
            this._setDevToolsAvailable = null;
            this._rowMap?.clear();
            this._extensionBusyActions?.clear();
            this._bulkPackageAction = null;
            this._pendingToggleFocus?.clear();
            this._depCheckingUuids?.clear();
            this._depRowEntries?.clear();
            this._securityNoticeUuid = null;
            this._listScope?.dispose();
            this._listScope = null;
            this._previewCard?.dispose();
        });
    }

    _installShortcuts() {
        if (!this._window || typeof Gtk.ShortcutController !== 'function')
            return;

        const controller = new Gtk.ShortcutController({
            scope: Gtk.ShortcutScope.LOCAL,
        });

        const addShortcut = (triggerStr, action) => {
            const trigger = Gtk.ShortcutTrigger.parse_string(triggerStr);
            if (!trigger)
                return;
            const callbackAction = Gtk.CallbackAction.new(() => this._handleShortcutAction(action));
            controller.add_shortcut(new Gtk.Shortcut({
                trigger,
                action: callbackAction,
            }));
        };

        addShortcut('<Control>r|F5', 'refresh');
        addShortcut('<Control>f', 'search-settings');
        addShortcut('<Control>question|F1', 'shortcuts');
        addShortcut('<Control>comma', 'appearance');
        addShortcut('<Control>q|<Control>w', 'close');
        addShortcut('Escape|<Alt>Left', 'back');

        this._window.add_controller(controller);
    }

    _handleShortcutAction(action) {
        if (this._tracker?.disposed)
            return false;

        switch (action) {
        case 'refresh':
            if (
                this._refreshBtn &&
                (this._getButtonLoader().isLoading(this._refreshBtn) || this._refreshBtn.sensitive === false)
            )
                return true;
            this._callbacks?.onRefresh?.();
            return true;
        case 'shortcuts':
            this._callbacks?.onShowShortcuts?.();
            return true;
        case 'appearance':
            this._callbacks?.onShowAppearance?.();
            return true;
        case 'close':
            this._window?.close?.();
            return true;
        case 'back':
            return this.navigateBack();
        case 'search-settings':
            return this.focusSettingsSearch();
        default:
            return false;
        }
    }

    /**
     * Focuses the in-page settings search entry when an embedded settings page
     * is currently visible in the Extensions hub.
     *
     * @returns {boolean} True when the settings search entry was focused.
     */
    focusSettingsSearch() {
        if (this._tracker?.disposed || !this._settingsSearchEntry || !this._settingsSearchBox?.visible)
            return false;
        if (this.getActiveHub() !== 'extensions')
            return false;
        this._settingsSearchEntry.grab_focus?.();
        this._settingsSearchEntry.select_region?.(0, -1);
        return true;
    }

    /**
     * Navigates back from the detail pane to the sidebar when in collapsed narrow layout.
     *
     * @returns {boolean} True when back navigation was handled.
     */
    navigateBack() {
        if (!this._splitView?.collapsed || !this._splitView.show_content)
            return false;

        this._splitView.show_content = false;
        this._focusSelectedSidebarRow();
        return true;
    }

    _handleSplitViewShowContentChanged() {
        if (!this._splitView?.collapsed)
            return;

        if (this._splitView.show_content)
            this._focusDetailPane();
        else
            this._focusSelectedSidebarRow();
    }

    _isLiveFocusable(widget) {
        if (!widget || typeof widget.grab_focus !== 'function')
            return false;
        if (widget === this._enableSwitchRow)
            return false;

        if (typeof widget.get_root === 'function') {
            if (!widget.get_root())
                return false;
        } else if (typeof widget.get_parent === 'function' && widget !== this._window) {
            if (!widget.get_parent())
                return false;
        }

        if (typeof widget.is_visible === 'function') {
            if (!widget.is_visible())
                return false;
        } else if (widget.visible === false || widget.get_visible?.() === false) {
            return false;
        }

        if (typeof widget.is_sensitive === 'function') {
            if (!widget.is_sensitive())
                return false;
        } else if (widget.sensitive === false || widget.get_sensitive?.() === false) {
            return false;
        }

        let cursor = widget;
        while (cursor) {
            const isPopover =
                cursor === this._heroMorePopover ||
                (typeof Gtk.Popover === 'function' && cursor instanceof Gtk.Popover);
            const cursorVisible = typeof cursor.get_visible === 'function'
                ? cursor.get_visible()
                : cursor.visible !== false;
            if (!cursorVisible)
                return false;
            if (isPopover && !cursorVisible)
                return false;
            const cursorSensitive = typeof cursor.get_sensitive === 'function'
                ? cursor.get_sensitive()
                : cursor.sensitive !== false;
            if (!cursorSensitive)
                return false;
            cursor = cursor.get_parent?.() ?? null;
        }

        return true;
    }

    _isInteractiveSettingsControl(widget) {
        if (!widget)
            return false;
        if (widget._focusable === true)
            return true;
        if (
            (typeof Gtk.Switch === 'function' && widget instanceof Gtk.Switch) ||
            (typeof Gtk.Button === 'function' && widget instanceof Gtk.Button) ||
            (typeof Gtk.ToggleButton === 'function' && widget instanceof Gtk.ToggleButton) ||
            (typeof Gtk.CheckButton === 'function' && widget instanceof Gtk.CheckButton) ||
            (typeof Gtk.Entry === 'function' && widget instanceof Gtk.Entry) ||
            (typeof Gtk.SearchEntry === 'function' && widget instanceof Gtk.SearchEntry) ||
            (typeof Gtk.SpinButton === 'function' && widget instanceof Gtk.SpinButton) ||
            (typeof Gtk.DropDown === 'function' && widget instanceof Gtk.DropDown) ||
            (typeof Gtk.Scale === 'function' && widget instanceof Gtk.Scale) ||
            (typeof Adw.SwitchRow === 'function' && widget instanceof Adw.SwitchRow) ||
            (typeof Adw.ComboRow === 'function' && widget instanceof Adw.ComboRow) ||
            (typeof Adw.EntryRow === 'function' && widget instanceof Adw.EntryRow) ||
            (typeof Adw.SpinRow === 'function' && widget instanceof Adw.SpinRow) ||
            (typeof Adw.ActionRow === 'function' && widget instanceof Adw.ActionRow && Boolean(widget.activatable))
        )
            return true;
        return Boolean(widget.can_focus === true && typeof widget.grab_focus === 'function');
    }

    _findFirstFocusableControl(root) {
        if (!root)
            return null;
        const rootVisible = typeof root.get_visible === 'function'
            ? root.get_visible()
            : root.visible !== false;
        if (!rootVisible)
            return null;

        let child = root.get_first_child?.() ?? null;
        while (child) {
            const isPopover =
                child === this._heroMorePopover ||
                (typeof Gtk.Popover === 'function' && child instanceof Gtk.Popover);
            const childVisible = typeof child.get_visible === 'function'
                ? child.get_visible()
                : child.visible !== false;
            if (childVisible && !isPopover) {
                if (this._isInteractiveSettingsControl(child) && this._isLiveFocusable(child))
                    return child;
                const nested = this._findFirstFocusableControl(child);
                if (nested)
                    return nested;
            }
            child = child.get_next_sibling?.() ?? null;
        }
        return null;
    }

    _focusDetailPane() {
        const candidates = [
            this._detailEnableSwitch,
            this._installBtn,
            this._heroMoreBtn,
            this._embeddedSettingsContainer?.visible !== false
                ? this._findFirstFocusableControl(this._embeddedSettingsContainer)
                : null,
            this._errorBox?.visible ? this._errorCopyDiagBtn : null,
            this._errorBox?.visible ? this._errorViewLogsBtn : null,
            this._errorBox?.visible ? this._errorDisableBtn : null,
            this._depsGroup?.visible ? this._depsUpdatesBtn : null,
            this._depsGroup?.visible ? this._depsRefreshBtn : null,
            this._logsRow,
            this._detailStack,
        ];
        const target = candidates.find(widget => this._isLiveFocusable(widget)) ?? null;
        if (target && this._window?.get_focus?.() !== target)
            target.grab_focus?.();
        return target;
    }

    _resetDetailScroll() {
        const vadj = this._detailScrolled?.get_vadjustment?.() ?? this._detailScrolled?.vadjustment ?? null;
        if (!vadj || typeof vadj.set_value !== 'function')
            return;
        const lower = typeof vadj.get_lower === 'function' ? vadj.get_lower() : (vadj.lower ?? 0);
        vadj.set_value(lower);
    }

    _focusSelectedSidebarRow() {
        const entry = this._selectedUuid ? this._rowMap?.get(this._selectedUuid) : null;
        const target = entry?.row ??
            this._listBox?.get_selected_row?.() ??
            this._listBox?.get_first_child?.() ??
            null;
        if (target && this._window?.get_focus?.() !== target)
            target.grab_focus?.();
    }

    _buildDetailPage(previewRegistry, narrowBreakpoint = null) {
        const toolbarView = new Adw.ToolbarView({
            top_bar_style: Adw.ToolbarStyle.FLAT,
            css_classes: ['nomon-manager-detail-pane'],
        });

        // Only reveal the detail HeaderBar in collapsed narrow mode (for the Back button)
        // so desktop view has a single unified top bar without stacked chrome.
        const header = new Adw.HeaderBar({
            show_start_title_buttons: false,
            show_end_title_buttons: false,
            visible: false,
            css_classes: ['nomon-manager-headerbar'],
        });
        narrowBreakpoint?.add_setter?.(header, 'visible', true);
        toolbarView.add_top_bar(header);

        this._offlineBanner = new Adw.Banner({
            title: 'GNOME Shell is unavailable — live toggles and preferences are disabled.',
            button_label: 'Retry',
            revealed: false,
        });
        this._tracker.connect(this._offlineBanner, 'button-clicked', () => {
            this._callbacks.onReconnect?.();
        });
        toolbarView.add_top_bar(this._offlineBanner);

        this._globalDisabledBanner = new Adw.Banner({
            title: 'User extensions are globally disabled in GNOME Shell settings.',
            button_label: 'Enable Extensions',
            revealed: false,
        });
        this._tracker.connect(this._globalDisabledBanner, 'button-clicked', () => {
            this._callbacks.onEnableUserExtensions?.();
        });
        toolbarView.add_top_bar(this._globalDisabledBanner);

        this._waylandBanner = new Adw.Banner({
            title: 'Changes installed — log out and back in to reload your desktop session.',
            button_label: 'Log Out',
            revealed: false,
        });
        this._tracker.connect(this._waylandBanner, 'button-clicked', () => {
            this._waylandBanner.revealed = false;
            this._callbacks.onLogOut?.();
        });
        toolbarView.add_top_bar(this._waylandBanner);

        this._detailStack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            vexpand: true,
        });

        // Centered spinner shown before the first renderState() completes so
        // startup never appears blank or flashes "No Nomon Extensions Found".
        const loadingBox = new Gtk.Box({
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            hexpand: true,
            vexpand: true,
        });
        const loadingSpinner = Adw.Spinner
            ? new Adw.Spinner({
                halign: Gtk.Align.CENTER,
                valign: Gtk.Align.CENTER,
                width_request: 32,
                height_request: 32,
            })
            : new Gtk.Spinner({
                spinning: true,
                halign: Gtk.Align.CENTER,
                valign: Gtk.Align.CENTER,
                width_request: 32,
                height_request: 32,
            });
        loadingBox.append(loadingSpinner);
        this._detailStack.add_named(loadingBox, 'loading');

        this._emptyDetailPage = new Adw.StatusPage({
            icon_name: 'application-x-addon-symbolic',
            title: 'No Nomon Extensions Found',
            description: 'Install a @nomon.local extension or run "make new NAME=sample" to scaffold one.',
        });
        this._detailStack.add_named(this._emptyDetailPage, 'empty');

        const detailContentBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 20,
            css_classes: ['nomon-manager-detail-content'],
        });
        const detailClamp = new Adw.Clamp({
            maximum_size: 680,
            tightening_threshold: 520,
            child: detailContentBox,
        });
        const detailScrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
            child: detailClamp,
        });
        this._detailScrolled = detailScrolled;
        const getSelectedExtension = () => this._getSelectedExtension();

        // Keep PreviewCard initialized for theme/lifecycle parity without crowding the top fold
        this._previewCard = new PreviewCard(previewRegistry, this._themeState);

        // 1. Clean Hero Metadata Header + inline primary action & overflow menu
        const hero = buildHeroSection({
            tracker: this._tracker,
            getSelectedExtension,
            onCopyDiagnostics: ext => this._callbacks.onCopyDiagnostics?.(ext),
            onShowLogs: ext => this._callbacks.onShowLogs?.(ext),
            onDisableExtension: ext => this._callbacks.onDisableExtension?.(ext),
        });
        this._heroName = hero.heroName;
        this._heroBadgePill = hero.heroBadgePill;
        this._heroVersionPill = hero.heroVersionPill;
        this._heroStatusPill = hero.heroStatusPill;
        this._heroUuid = hero.heroUuid;
        this._heroDescription = hero.heroDescription;
        this._heroStatusDetail = hero.heroStatusDetail;
        this._errorBox = hero.errorBox;
        this._errorBody = hero.errorBody;
        this._errorCopyDiagBtn = hero.errorCopyDiagBtn;
        this._errorViewLogsBtn = hero.errorViewLogsBtn;
        this._errorDisableBtn = hero.errorDisableBtn;

        // Compact enable switch shown only in collapsed narrow layout (< 680sp)
        this._detailEnableSwitch = new Gtk.Switch({
            valign: Gtk.Align.CENTER,
            visible: false,
            css_classes: ['nomon-manager-narrow-enable-switch'],
        });
        narrowBreakpoint?.add_setter?.(this._detailEnableSwitch, 'visible', true);
        this._tracker.connect(this._detailEnableSwitch, 'state-set', (_sw, desired) => {
            if (this._suppressDetailSwitch)
                return false;
            const ext = getSelectedExtension();
            if (!ext)
                return false;
            this._callbacks.onToggleExtension?.(ext, desired);
            // Return true so GTK waits for the async GNOME Shell state update
            return true;
        });
        hero.heroActionsBox.append(this._detailEnableSwitch);

        // Primary Install/Update button directly in the Hero header
        this._installBtn = new Gtk.Button({
            label: 'Install',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._installBtn, 'clicked', () => {
            const ext = getSelectedExtension();
            if (ext)
                this._callbacks.onInstallExtension?.(ext);
        });
        hero.heroActionsBox.append(this._installBtn);

        // Overflow menu (⋮) for secondary/destructive actions (Pill Editor, Reset, Uninstall)
        const heroMoreBtn = new Gtk.MenuButton({
            icon_name: 'view-more-symbolic',
            tooltip_text: 'Extension actions',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'nomon-manager-action-btn'],
        });
        setButtonAccessibleLabel(heroMoreBtn, 'Extension actions', 'More actions for this extension');
        const heroMorePopover = new Gtk.Popover();
        const heroMoreBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
            margin_top: 4,
            margin_bottom: 4,
            margin_start: 4,
            margin_end: 4,
        });

        this._pillEditorBtn = new Gtk.Button({
            label: 'Customize Compact Pill…',
            halign: Gtk.Align.FILL,
            visible: false,
            css_classes: ['flat', 'nomon-manager-menu-item'],
        });
        setButtonAccessibleLabel(
            this._pillEditorBtn,
            'Customize Compact Pill',
            'Reorder, add, or remove compact pill modules'
        );
        this._tracker.connect(this._pillEditorBtn, 'clicked', () => {
            heroMorePopover.popdown();
            const ext = getSelectedExtension();
            if (ext)
                this._callbacks.onOpenPillEditor?.(ext);
        });
        heroMoreBox.append(this._pillEditorBtn);

        this._openPrefsBtn = new Gtk.Button({
            label: 'Open Preferences…',
            halign: Gtk.Align.FILL,
            visible: false,
            css_classes: ['flat', 'nomon-manager-menu-item'],
        });
        setButtonAccessibleLabel(this._openPrefsBtn, 'Open Preferences', 'Open extension preferences');
        this._tracker.connect(this._openPrefsBtn, 'clicked', () => {
            heroMorePopover.popdown();
            const ext = getSelectedExtension();
            if (ext)
                this._callbacks.onOpenPrefs?.(ext);
        });
        heroMoreBox.append(this._openPrefsBtn);

        this._resetSettingsBtn = new Gtk.Button({
            label: 'Reset Settings to Defaults',
            halign: Gtk.Align.FILL,
            css_classes: ['flat', 'nomon-manager-menu-item'],
        });
        setButtonAccessibleLabel(
            this._resetSettingsBtn,
            'Reset Settings to Defaults',
            'Restore all local extension preferences to their default values'
        );
        this._tracker.connect(this._resetSettingsBtn, 'clicked', () => {
            heroMorePopover.popdown();
            const ext = getSelectedExtension();
            if (ext)
                this._callbacks.onResetExtensionSettings?.(ext);
        });
        heroMoreBox.append(this._resetSettingsBtn);

        this._uninstallBtn = new Gtk.Button({
            label: 'Uninstall',
            halign: Gtk.Align.FILL,
            css_classes: ['flat', 'nomon-manager-menu-item', 'nomon-manager-destructive-menu-item'],
        });
        setButtonAccessibleLabel(
            this._uninstallBtn,
            'Uninstall Extension',
            'Remove installed files from your local GNOME Shell extensions folder'
        );
        this._tracker.connect(this._uninstallBtn, 'clicked', () => {
            heroMorePopover.popdown();
            const ext = getSelectedExtension();
            if (ext)
                this._callbacks.onUninstallExtension?.(ext);
        });
        heroMoreBox.append(this._uninstallBtn);

        heroMorePopover.set_child(heroMoreBox);
        heroMoreBtn.set_popover(heroMorePopover);
        this._heroMorePopover = heroMorePopover;
        this._heroMoreBtn = heroMoreBtn;
        hero.heroActionsBox.append(heroMoreBtn);

        detailContentBox.append(hero.group);

        // Off-canvas state rows retained for Pango escaping & model-sync contracts
        // (toggle lives in the sidebar; primary/destructive actions live in the hero bar)
        this._enableSwitchRow = new Adw.SwitchRow({
            title: 'Enabled',
            use_markup: false,
        });
        const controls = buildControlsSection({
            tracker: this._tracker,
            getSelectedExtension,
            isDetailSwitchSuppressed: () => this._suppressDetailSwitch,
            onToggleExtension: (ext, active) => this._callbacks.onToggleExtension?.(ext, active),
            onOpenPrefs: ext => this._callbacks.onOpenPrefs?.(ext),
            onOpenPillEditor: ext => this._callbacks.onOpenPillEditor?.(ext),
            onResetSettings: ext => this._callbacks.onResetExtensionSettings?.(ext),
            enableSwitchRow: this._enableSwitchRow,
        });
        this._prefsRow = controls.prefsRow;
        this._pillEditorRow = controls.pillEditorRow;
        this._resetSettingsRow = controls.resetSettingsRow;

        this._installRow = new Adw.ActionRow({
            title: 'Install from Repository',
            subtitle: '',
            use_markup: false,
        });
        const repo = buildRepoPackageSection({
            tracker: this._tracker,
            getSelectedExtension,
            onInstallExtension: ext => this._callbacks.onInstallExtension?.(ext),
            onUninstallExtension: ext => this._callbacks.onUninstallExtension?.(ext),
            installRow: this._installRow,
        });
        this._repoGroup = repo.group;
        this._uninstallRow = repo.uninstallRow;

        // 2. Inline Embedded Preferences (replaces separate Overview | Settings tabs)
        this._settingsSearchBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            hexpand: true,
            visible: false,
            css_classes: ['nomon-manager-settings-search'],
        });
        this._settingsSearchEntry = new Gtk.SearchEntry({
            placeholder_text: 'Search settings… (Ctrl+F)',
            hexpand: true,
        });
        this._settingsSearchEmptyLabel = new Gtk.Label({
            label: 'No matching settings found.',
            halign: Gtk.Align.CENTER,
            margin_top: 12,
            margin_bottom: 12,
            visible: false,
            css_classes: ['dimmed'],
        });
        this._settingsSearchBox.append(this._settingsSearchEntry);
        this._settingsSearchBox.append(this._settingsSearchEmptyLabel);
        detailContentBox.append(this._settingsSearchBox);

        this._tracker.connect(this._settingsSearchEntry, 'search-changed', () => {
            if (this._tracker?.disposed)
                return;
            const text = typeof this._settingsSearchEntry.get_text === 'function'
                ? this._settingsSearchEntry.get_text()
                : String(this._settingsSearchEntry.text ?? '');
            this._applySettingsSearch(text);
        });
        this._tracker.connect(this._settingsSearchEntry, 'stop-search', () => {
            if (this._tracker?.disposed)
                return;
            if (typeof this._settingsSearchEntry.set_text === 'function')
                this._settingsSearchEntry.set_text('');
            else
                this._settingsSearchEntry.text = '';
        });

        this._embeddedSettingsContainer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            hexpand: true,
            visible: false,
            css_classes: ['nomon-manager-inline-settings'],
        });
        detailContentBox.append(this._embeddedSettingsContainer);

        // 3. Quick Settings preview group (Island & Salah highlights)
        const quickSettings = buildQuickSettingsSection();
        this._quickSettingsGroup = quickSettings.group;
        this._quickSettingsRow = quickSettings.row;
        detailContentBox.append(this._quickSettingsGroup);

        // 4. Offline CLI Dependencies & Security Updates Group
        const deps = buildDependencySection({
            tracker: this._tracker,
            getSelectedExtension,
            onOpenSoftwareUpdates: () => this._callbacks.onOpenSoftwareUpdates?.(),
            onRefreshDependencies: uuid => this._callbacks.onRefreshDependencies?.(uuid),
        });
        this._depsGroup = deps.group;
        this._depsUpdatesBtn = deps.updatesBtn;
        this._depsRefreshBtn = deps.refreshBtn;
        detailContentBox.append(deps.group);

        // 5. Optional Architecture & Permissions Disclosure Group
        const security = buildSecurityNoticeSection();
        this._securityNoticeGroup = security.group;
        detailContentBox.append(security.group);

        // 6. Quiet Diagnostics Section (single-line chevron row for Extension Logs)
        const diagnosticsGroup = new Adw.PreferencesGroup({
            title: 'Diagnostics',
        });
        const logs = buildLogsRow({
            tracker: this._tracker,
            getSelectedExtension,
            onShowLogs: ext => this._callbacks.onShowLogs?.(ext),
        });
        this._logsRow = logs.row;
        this._logsBtn = logs.button;
        diagnosticsGroup.add(this._logsRow);
        detailContentBox.append(diagnosticsGroup);

        this._detailStack.add_named(detailScrolled, 'detail');

        toolbarView.set_content(this._detailStack);

        return new Adw.NavigationPage({
            title: 'Details',
            tag: 'detail',
            child: toolbarView,
        });
    }

    _handleSidebarRowSelect(row) {
        if (this._suppressSidebarSelect || !row)
            return;
        const uuid = row._nomonUuid ?? null;
        if (!uuid)
            return;
        this._selectedUuid = uuid;
        this._callbacks.onSelectExtension?.(uuid);
        this._syncSelectedDetail();
    }

    _handleSidebarRowActivate(row) {
        if (this._suppressSidebarSelect || !row)
            return;
        const uuid = row._nomonUuid ?? null;
        if (!uuid)
            return;
        if (this._selectedUuid !== uuid) {
            this._selectedUuid = uuid;
            this._callbacks.onSelectExtension?.(uuid);
            this._syncSelectedDetail();
        }
        if (this._splitView?.collapsed) {
            const wasShown = Boolean(this._splitView.show_content);
            this._splitView.show_content = true;
            if (!wasShown)
                this._focusDetailPane();
        }
    }

    _reconcileSidebarRows() {
        if (!this._listScope || this._listScope.disposed)
            this._listScope = this._tracker.createScope();
        if (!this._rowMap)
            this._rowMap = new Map();

        const filtered = filterExtensionsForSidebar(this._extensions, {
            query: this._sidebarQuery,
            filter: this._sidebarFilter,
        });
        reconcileSidebarRows({
            window: this._window,
            listBox: this._listBox,
            sidebarStack: this._sidebarStack,
            rowMap: this._rowMap,
            extensions: filtered,
            selectedUuid: this._selectedUuid,
            setSuppressSelect: value => {
                this._suppressSidebarSelect = value;
            },
            createRow: ext => this._createSidebarRow(ext),
            updateRow: (entry, ext) => this._updateSidebarRow(entry, ext),
        });
    }

    _createSidebarRow(ext) {
        return createSidebarRow(ext, {
            listScope: this._listScope,
            pendingToggles: this._pendingToggles,
            onToggleExtension: (item, desired) => this._callbacks.onToggleExtension?.(item, desired),
        });
    }

    _hasPerExtensionPackageBusy() {
        if (!this._extensionBusyActions)
            return false;
        for (const actions of this._extensionBusyActions.values()) {
            if (actions?.has('install') || actions?.has('uninstall') || actions?.has('resetSettings'))
                return true;
        }
        return false;
    }

    _isBulkPackageBusy() {
        return Boolean(this._bulkPackageAction);
    }

    _syncAllSidebarRowsSensitivity() {
        if (!this._rowMap)
            return;
        for (const uuid of this._rowMap.keys())
            this._syncSidebarRowSensitivity(uuid);
    }

    _syncBulkActionButtons() {
        if (this._tracker?.disposed)
            return;

        const eligibleCount = getUpdatableRepoExtensions(this._extensions).length;
        const perExtBusy = this._hasPerExtensionPackageBusy();
        const toggleBusy = Boolean(this._pendingToggles && this._pendingToggles.size > 0);
        const isUpdatingAll = this._bulkPackageAction === 'updateAll';
        const isInstallingAll = this._bulkPackageAction === 'installAll';
        const hasOtherPackageBusy = isInstallingAll || perExtBusy || toggleBusy;

        if (this._updateAllBtn) {
            let tooltip;
            if (isUpdatingAll)
                tooltip = 'Updating installed repository extensions…';
            else if (hasOtherPackageBusy)
                tooltip = 'Wait for the current extension operation to finish';
            else if (eligibleCount === 0)
                tooltip = 'No installed repository extensions to update';
            else if (eligibleCount === 1)
                tooltip = 'Update 1 installed repository extension from local checkout';
            else
                tooltip = `Update all ${eligibleCount} installed repository extensions from local checkout`;

            setButtonAccessibleLabel(this._updateAllBtn, 'Update All', tooltip);
            this._getButtonLoader().syncState(this._updateAllBtn, {
                busy: false,
                iconName: 'software-update-available-symbolic',
                sensitive: eligibleCount > 0 && !isUpdatingAll && !hasOtherPackageBusy,
            });
        }

        if (this._installAllBtn) {
            const installAllSensitive = !isUpdatingAll && !isInstallingAll && !perExtBusy && !toggleBusy;
            setButtonAccessibleLabel(
                this._installAllBtn,
                'Install All Extensions',
                'Build and install all repository extensions'
            );
            const hasTextLabel = Boolean(
                typeof this._installAllBtn.get_label === 'function' &&
                this._installAllBtn.get_label()
            );
            this._getButtonLoader().syncState(
                this._installAllBtn,
                hasTextLabel
                    ? {
                        busy: false,
                        label: 'Install All Extensions',
                        sensitive: installAllSensitive,
                    }
                    : {
                        busy: false,
                        iconName: 'folder-download-symbolic',
                        sensitive: installAllSensitive,
                    }
            );
        }
    }

    _updateSidebarRow(entry, ext) {
        updateSidebarRow(entry, ext, {
            shellConnected: this._shellConnected,
            pendingToggles: this._pendingToggles,
            pendingToggleTargets: this._pendingToggleTargets,
            extensionBusyActions: this._extensionBusyActions,
            bulkPackageBusy: this._isBulkPackageBusy(),
        });
    }

    _syncSidebarRowSensitivity(uuid) {
        const entry = this._rowMap?.get(uuid);
        const ext = this._extensions.find(item => item.uuid === uuid);
        syncSidebarRowSwitch(entry, ext, {
            shellConnected: this._shellConnected,
            pendingToggles: this._pendingToggles,
            pendingToggleTargets: this._pendingToggleTargets,
            extensionBusyActions: this._extensionBusyActions,
            bulkPackageBusy: this._isBulkPackageBusy(),
        });
    }

    _getSelectedExtension() {
        if (!this._selectedUuid)
            return null;
        return this._extensions.find(ext => ext.uuid === this._selectedUuid) ?? null;
    }

    _resetSettingsSearchState() {
        this._settingsSearchActive = false;
        this._applyingSettingsSearch = false;
        this._settingsSearchWidget = null;
        this._settingsSearchBaseVisible?.clear();
        this._settingsSearchBaseExpanded?.clear();
        this._settingsSearchObserved?.clear();
        this._settingsSearchPreTabName = null;
        this._settingsSearchAutoSwitchedTab = false;
        if (this._settingsSearchEntry) {
            const current = typeof this._settingsSearchEntry.get_text === 'function'
                ? this._settingsSearchEntry.get_text()
                : String(this._settingsSearchEntry.text ?? '');
            if (current) {
                if (typeof this._settingsSearchEntry.set_text === 'function')
                    this._settingsSearchEntry.set_text('');
                else
                    this._settingsSearchEntry.text = '';
            }
        }
        if (this._settingsSearchEmptyLabel)
            this._settingsSearchEmptyLabel.visible = false;
        if (this._settingsSearchBox)
            this._settingsSearchBox.visible = false;
    }

    _ensureSettingsSearchObserved(widget) {
        if (!widget || this._settingsSearchObserved.has(widget))
            return;
        if (!this._settingsPageScope || this._settingsPageScope.disposed)
            return;
        this._settingsSearchObserved.add(widget);
        this._settingsPageScope.connect(widget, 'notify::visible', () => {
            if (this._applyingSettingsSearch || this._tracker?.disposed)
                return;
            if (!this._settingsSearchActive)
                return;
            this._settingsSearchBaseVisible.set(widget, Boolean(widget.visible));
            const text = typeof this._settingsSearchEntry?.get_text === 'function'
                ? this._settingsSearchEntry.get_text()
                : String(this._settingsSearchEntry?.text ?? '');
            this._applySettingsSearch(text);
        });
    }

    _applySettingsSearch(rawQuery) {
        if (!this._settingsSearchWidget || this._applyingSettingsSearch)
            return;

        const query = String(rawQuery ?? '').trim().toLowerCase();
        const tree = collectSettingsTree(this._settingsSearchWidget);

        if (!query) {
            if (this._settingsSearchActive) {
                this._applyingSettingsSearch = true;
                try {
                    for (const tab of tree.tabs) {
                        for (const groupEntry of tab.groups) {
                            for (const rowEntry of groupEntry.rows) {
                                if (this._settingsSearchBaseVisible.has(rowEntry.row))
                                    rowEntry.row.visible = this._settingsSearchBaseVisible.get(rowEntry.row);
                                if (rowEntry.isExpander) {
                                    for (const childRow of rowEntry.childRows) {
                                        if (this._settingsSearchBaseVisible.has(childRow))
                                            childRow.visible = this._settingsSearchBaseVisible.get(childRow);
                                    }
                                    if (this._settingsSearchBaseExpanded.has(rowEntry.row))
                                        rowEntry.row.expanded = this._settingsSearchBaseExpanded.get(rowEntry.row);
                                }
                            }
                            if (this._settingsSearchBaseVisible.has(groupEntry.group))
                                groupEntry.group.visible = this._settingsSearchBaseVisible.get(groupEntry.group);
                        }
                        if (tab.page) {
                            tab.page.visible = true;
                            if ('badge_number' in tab.page)
                                tab.page.badge_number = 0;
                        }
                    }
                    if (tree.viewStack && this._settingsSearchAutoSwitchedTab && this._settingsSearchPreTabName)
                        tree.viewStack.set_visible_child_name?.(this._settingsSearchPreTabName);
                    this._settingsSearchWidget.visible = true;
                } finally {
                    this._applyingSettingsSearch = false;
                    this._settingsSearchActive = false;
                    this._settingsSearchPreTabName = null;
                    this._settingsSearchAutoSwitchedTab = false;
                    this._settingsSearchBaseVisible.clear();
                    this._settingsSearchBaseExpanded.clear();
                }
            }
            if (this._settingsSearchEmptyLabel)
                this._settingsSearchEmptyLabel.visible = false;
            return;
        }

        if (!this._settingsSearchActive) {
            this._settingsSearchPreTabName = tree.viewStack?.get_visible_child_name?.() ?? null;
            this._settingsSearchAutoSwitchedTab = false;
            this._settingsSearchActive = true;
        }

        const recordBaseVisibility = widget => {
            if (!this._settingsSearchBaseVisible.has(widget))
                this._settingsSearchBaseVisible.set(widget, Boolean(widget.visible));
            this._ensureSettingsSearchObserved(widget);
        };

        for (const tab of tree.tabs) {
            for (const groupEntry of tab.groups) {
                recordBaseVisibility(groupEntry.group);
                for (const rowEntry of groupEntry.rows) {
                    recordBaseVisibility(rowEntry.row);
                    if (rowEntry.isExpander) {
                        if (!this._settingsSearchBaseExpanded.has(rowEntry.row))
                            this._settingsSearchBaseExpanded.set(rowEntry.row, Boolean(rowEntry.row.expanded));
                        for (const childRow of rowEntry.childRows)
                            recordBaseVisibility(childRow);
                    }
                }
            }
        }

        const rowMatches = row => {
            const title = normalizeSettingsSearchText(row.title);
            const subtitle = normalizeSettingsSearchText(row.subtitle);
            return title.includes(query) || subtitle.includes(query);
        };

        const groupMatchesQuery = group => {
            const title = normalizeSettingsSearchText(group.title);
            const description = normalizeSettingsSearchText(group.description);
            return title.includes(query) || description.includes(query);
        };

        this._applyingSettingsSearch = true;
        try {
            let totalMatches = 0;
            let firstMatchingTabName = null;

            for (const tab of tree.tabs) {
                let tabMatches = 0;
                for (const groupEntry of tab.groups) {
                    const groupBaseVisible = this._settingsSearchBaseVisible.get(groupEntry.group) ?? true;
                    const groupMatched = groupMatchesQuery(groupEntry.group);
                    let groupMatches = 0;

                    for (const rowEntry of groupEntry.rows) {
                        const rowBaseVisible = this._settingsSearchBaseVisible.get(rowEntry.row) ?? true;
                        if (!rowBaseVisible) {
                            rowEntry.row.visible = false;
                            continue;
                        }

                        if (rowEntry.isExpander) {
                            const directSelfMatches = rowMatches(rowEntry.row);
                            let matchedChildren = 0;
                            let directChildMatches = 0;
                            for (const childRow of rowEntry.childRows) {
                                const childBaseVisible = this._settingsSearchBaseVisible.get(childRow) ?? true;
                                const directChildMatch = childBaseVisible && rowMatches(childRow);
                                const childMatched = childBaseVisible && (groupMatched || directSelfMatches || directChildMatch);
                                childRow.visible = childMatched;
                                if (childMatched)
                                    matchedChildren += 1;
                                if (directChildMatch)
                                    directChildMatches += 1;
                            }
                            const expMatched = groupMatched || directSelfMatches || matchedChildren > 0;
                            rowEntry.row.visible = expMatched;
                            if (directChildMatches > 0 || (directSelfMatches && matchedChildren > 0))
                                rowEntry.row.expanded = true;
                            else if (this._settingsSearchBaseExpanded.has(rowEntry.row))
                                rowEntry.row.expanded = this._settingsSearchBaseExpanded.get(rowEntry.row);
                            if (expMatched)
                                groupMatches += (directChildMatches > 0 || directSelfMatches) ? Math.max(1, matchedChildren) : 1;
                        } else {
                            const matched = groupMatched || rowMatches(rowEntry.row);
                            rowEntry.row.visible = matched;
                            if (matched)
                                groupMatches += 1;
                        }
                    }

                    const showGroup = groupBaseVisible && groupMatches > 0;
                    groupEntry.group.visible = showGroup;
                    if (showGroup)
                        tabMatches += groupMatches;
                }

                tab.matchCount = tabMatches;
                totalMatches += tabMatches;
                if (tabMatches > 0 && firstMatchingTabName === null && tab.name)
                    firstMatchingTabName = tab.name;
            }

            if (tree.viewStack) {
                const currentTabName = tree.viewStack.get_visible_child_name?.() ?? null;
                for (const tab of tree.tabs) {
                    if (!tab.page)
                        continue;
                    tab.page.visible = totalMatches === 0 ? true : tab.matchCount > 0;
                    if ('badge_number' in tab.page)
                        tab.page.badge_number = tab.matchCount;
                }
                if (firstMatchingTabName) {
                    const currentTab = tree.tabs.find(t => t.name === currentTabName);
                    if (!currentTab || currentTab.matchCount === 0) {
                        tree.viewStack.set_visible_child_name?.(firstMatchingTabName);
                        this._settingsSearchAutoSwitchedTab = true;
                    }
                }
            }

            this._settingsSearchWidget.visible = totalMatches > 0;
            if (this._settingsSearchEmptyLabel)
                this._settingsSearchEmptyLabel.visible = totalMatches === 0;
        } finally {
            this._applyingSettingsSearch = false;
        }
    }

    _disposeSettingsPage() {
        this._resetSettingsSearchState();
        this._settingsPageScope?.dispose();
        this._settingsPageScope = null;
        this._settingsPageUuid = null;
        this._settingsPageOnThemeChange = null;
        this._settingsPageOnSynergyUpdate = null;
        if (this._embeddedSettingsContainer) {
            let child = this._embeddedSettingsContainer.get_first_child?.();
            while (child) {
                const next = child.get_next_sibling?.();
                this._embeddedSettingsContainer.remove(child);
                child = next;
            }
        }
    }

    _mountEmbeddedSettingsPage(ext) {
        if (!this._embeddedSettingsContainer)
            return false;
        if (!ext || !hasEmbeddedSettingsPage(ext.uuid)) {
            this._disposeSettingsPage();
            return false;
        }
        if (this._settingsPageUuid === ext.uuid && this._settingsPageScope && !this._settingsPageScope.disposed)
            return true;

        this._disposeSettingsPage();
        const scope = this._tracker.createScope();
        this._settingsPageScope = scope;
        this._settingsPageUuid = ext.uuid;

        const settings = this._callbacks?.onGetExtensionSettings?.(ext) ?? null;
        const settingsCallbacks = {
            ...this._callbacks,
            onOpenIntegrations: this._callbacks?.onOpenIntegrations ?? (() => this.setActiveHub('synergy')),
            onGetSynergySnapshot: this._callbacks?.onGetSynergySnapshot ?? (() => ({
                extensions: this._extensions,
                schemaValues: this._synergySchemaValues,
            })),
            onToast: this._callbacks?.onToast ?? (message => this.showToast(message)),
        };
        const built = buildExtensionSettingsPage({
            uuid: ext.uuid,
            extension: ext,
            settings,
            tracker: scope,
            callbacks: settingsCallbacks,
            themeState: this._themeState,
            translator: this._translator,
        });
        if (!built?.widget) {
            this._disposeSettingsPage();
            return false;
        }
        this._settingsPageOnThemeChange = typeof built.onThemeChange === 'function'
            ? built.onThemeChange
            : null;
        this._settingsPageOnSynergyUpdate = typeof built.onSynergyUpdate === 'function'
            ? built.onSynergyUpdate
            : null;
        // Disable nested scrolling so inline PreferencesPage expands inside the unified detail scroll
        disableNestedPreferencesScroll(built.widget);
        this._embeddedSettingsContainer.append(built.widget);
        this._settingsSearchWidget = built.widget;
        if (this._settingsSearchBox) {
            const tree = collectSettingsTree(built.widget);
            this._settingsSearchBox.visible = tree.tabs.some(tab => tab.groups.length > 0);
        }
        return true;
    }

    _syncDetailEnableSwitch(ext, busyActions) {
        if (!this._detailEnableSwitch || !ext)
            return;

        const displayName = getExtensionDisplayName(ext);
        const isPending = this._pendingToggles?.has(ext.uuid) ?? false;
        const hasPendingTarget = isPending && (this._pendingToggleTargets?.has(ext.uuid) ?? false);
        const targetActive = hasPendingTarget
            ? this._pendingToggleTargets.get(ext.uuid)
            : Boolean(ext.status?.isActive);
        const isPackageBusy = Boolean(
            this._isBulkPackageBusy() ||
            busyActions?.has('install') ||
            busyActions?.has('uninstall')
        );
        const canInteract = this._shellConnected && Boolean(ext.status?.canToggle);
        const nextSensitive = canInteract && !isPending && !isPackageBusy;
        const nextTooltip = canInteract
            ? `Toggle ${displayName}`
            : (this._shellConnected ? (ext.status?.detail || '') : 'GNOME Shell is unavailable.');

        this._suppressDetailSwitch = true;
        try {
            if (!isPending || hasPendingTarget) {
                if (this._detailEnableSwitch.active !== targetActive)
                    this._detailEnableSwitch.active = targetActive;
                if (this._detailEnableSwitch.state !== targetActive)
                    this._detailEnableSwitch.state = targetActive;
            }
            if (this._detailEnableSwitch.sensitive !== nextSensitive)
                this._detailEnableSwitch.sensitive = nextSensitive;
        } finally {
            this._suppressDetailSwitch = false;
        }

        if (this._lastDetailSwitchTooltip !== nextTooltip) {
            this._lastDetailSwitchTooltip = nextTooltip;
            if (typeof this._detailEnableSwitch.set_tooltip_text === 'function')
                this._detailEnableSwitch.set_tooltip_text(nextTooltip || null);
            else
                this._detailEnableSwitch.tooltip_text = nextTooltip;
        }
        setAccessibleLabel(this._detailEnableSwitch, `Toggle ${displayName}`);
    }

    _syncSelectedDetail() {
        const ext = this._getSelectedExtension();
        if (!ext) {
            this._lastDetailScrollUuid = null;
            this._disposeSettingsPage();
            if (this._embeddedSettingsContainer)
                this._embeddedSettingsContainer.visible = false;
            if (this._hasInitialRender === false)
                return;
            this._emptyDetailPage.description = this._shellConnected
                ? 'Install a @nomon.local extension or run "make new NAME=sample" to scaffold one.'
                : 'Desktop connection is unavailable and no local repository extensions were found.';
            this._detailStack.set_visible_child_name('empty');
            return;
        }

        const uuidChanged = this._lastDetailScrollUuid !== ext.uuid;
        this._lastDetailScrollUuid = ext.uuid;

        const hasSettings = hasEmbeddedSettingsPage(ext.uuid);
        if (hasSettings) {
            const mounted = this._mountEmbeddedSettingsPage(ext);
            if (this._embeddedSettingsContainer)
                this._embeddedSettingsContainer.visible = mounted;
        } else {
            this._disposeSettingsPage();
            if (this._embeddedSettingsContainer)
                this._embeddedSettingsContainer.visible = false;
        }
        this._detailStack.set_visible_child_name('detail');
        if (uuidChanged)
            this._resetDetailScroll();
        this._previewCard.setExtension(ext);

        syncQuickSettingsSection(
            {group: this._quickSettingsGroup, row: this._quickSettingsRow},
            this._callbacks?.onGetQuickSettings?.(ext) ?? null
        );

        const busyState = this.getExtensionBusyState(ext.uuid);
        const busyActions = this._extensionBusyActions?.get(ext.uuid);
        const syncButtonState = (button, opts) => this._getButtonLoader().syncState(button, opts);

        syncHeroSection({
            heroName: this._heroName,
            heroBadgePill: this._heroBadgePill,
            heroVersionPill: this._heroVersionPill,
            heroStatusPill: this._heroStatusPill,
            heroUuid: this._heroUuid,
            heroDescription: this._heroDescription,
            heroStatusDetail: this._heroStatusDetail,
            errorBox: this._errorBox,
            errorBody: this._errorBody,
            errorCopyDiagBtn: this._errorCopyDiagBtn,
            errorViewLogsBtn: this._errorViewLogsBtn,
            errorDisableBtn: this._errorDisableBtn,
        }, ext, busyState, {
            shellConnected: this._shellConnected,
            isPendingToggle: this._pendingToggles.has(ext.uuid),
            isPackageBusy: Boolean(
                this._isBulkPackageBusy() ||
                busyActions?.has('install') ||
                busyActions?.has('uninstall')
            ),
        });

        syncControlsSection({
            enableSwitchRow: this._enableSwitchRow,
            prefsRow: this._prefsRow,
            openPrefsBtn: this._openPrefsBtn,
            pillEditorRow: this._pillEditorRow,
            pillEditorBtn: this._pillEditorBtn,
            resetSettingsRow: this._resetSettingsRow,
            resetSettingsBtn: this._resetSettingsBtn,
        }, ext, {
            shellConnected: this._shellConnected,
            busyState,
            busyActions,
            pendingToggles: this._pendingToggles,
            pendingToggleTargets: this._pendingToggleTargets,
            setSuppressDetailSwitch: value => {
                this._suppressDetailSwitch = value;
            },
            syncButtonState,
            bulkPackageBusy: this._isBulkPackageBusy(),
            pillSummary: this._callbacks?.onGetPillSummary?.(ext) ?? null,
        });
        this._syncDetailEnableSwitch(ext, busyActions);

        syncRepoPackageSection({
            repoGroup: this._repoGroup,
            installRow: this._installRow,
            installBtn: this._installBtn,
            uninstallRow: this._uninstallRow,
            uninstallBtn: this._uninstallBtn,
        }, ext, {
            busyActions,
            syncButtonState,
            bulkPackageBusy: this._isBulkPackageBusy(),
            pendingToggle: this._pendingToggles.has(ext.uuid),
        });

        // Keep overflow menu item visibility aligned with inline settings & extension state
        if (this._openPrefsBtn)
            this._openPrefsBtn.visible = !hasSettings;
        if (this._pillEditorBtn)
            this._pillEditorBtn.visible = Boolean(this._pillEditorRow?.visible);
        if (this._resetSettingsBtn && !busyActions?.has('resetSettings'))
            this._resetSettingsBtn.set_label?.('Reset Settings to Defaults');

        this._syncDependencyGroup(ext);
        const nextSecurityUuid = ext?.uuid ?? null;
        this._securityNoticeRows = syncSecurityNoticeSection(
            this._securityNoticeGroup,
            this._securityNoticeRows ?? [],
            ext,
            this._securityNoticeUuid
        );
        this._securityNoticeUuid = nextSecurityUuid;
    }

    _syncDepsRefreshButton(uuid) {
        if (!this._depsRefreshBtn)
            return;
        const isChecking = Boolean(uuid && this._depCheckingUuids?.has(uuid));
        this._getButtonLoader().syncState(this._depsRefreshBtn, {
            busy: isChecking,
            loadingLabel: null,
            iconName: 'view-refresh-symbolic',
            sensitive: !isChecking,
        });
    }

    _createDependencyLoadingRow() {
        return createDependencyLoadingRow();
    }

    _createDependencyErrorRow(errorMessage) {
        return createDependencyErrorRow(errorMessage);
    }

    _createDependencyRow(item) {
        return createDependencyRow(item);
    }

    _updateDependencyRow(entry, item) {
        updateDependencyRow(entry, item);
    }

    _syncDependencyGroup(ext) {
        if (!this._depsGroup)
            return;

        if (!this._dependencyReports)
            this._dependencyReports = new Map();
        if (!this._depRows)
            this._depRows = [];
        if (!this._depRowEntries)
            this._depRowEntries = new Map();
        if (!this._depRowOrder)
            this._depRowOrder = [];

        const depState = {
            depsGroup: this._depsGroup,
            updatesBtn: this._depsUpdatesBtn,
            reports: this._dependencyReports,
            rows: this._depRows,
            rowEntries: this._depRowEntries,
            rowOrder: this._depRowOrder,
            loadingRow: this._depLoadingRow ?? null,
            mode: this._depMode ?? 'none',
            lastDescription: this._lastDepsDescription ?? null,
        };

        syncDependencyGroup(depState, ext, {
            syncRefreshButton: uuid => this._syncDepsRefreshButton(uuid),
            createLoadingRow: () => this._createDependencyLoadingRow(),
            createErrorRow: msg => this._createDependencyErrorRow(msg),
            createRow: item => this._createDependencyRow(item),
            updateRow: (entry, item) => this._updateDependencyRow(entry, item),
        });

        this._depLoadingRow = depState.loadingRow;
        this._depMode = depState.mode;
        this._lastDepsDescription = depState.lastDescription;
    }

    _getActionButton(actionKey) {
        switch (actionKey) {
        case 'refresh':
            return this._refreshBtn;
        case 'installAll':
            return this._installAllBtn;
        case 'updateAll':
            return this._updateAllBtn;
        case 'check':
            return this._checkBtn;
        case 'exportSettings':
            return this._exportSettingsBtn;
        case 'importSettings':
            return this._importSettingsBtn;
        case 'copyDiagnostics':
            return this._copyDiagnosticsBtn;
        case 'errorCopyDiagnostics':
            return this._errorCopyDiagBtn;
        case 'prefs':
            return this._openPrefsBtn;
        case 'resetSettings':
            return this._resetSettingsBtn;
        case 'install':
            return this._installBtn;
        case 'uninstall':
            return this._uninstallBtn;
        case 'logs':
            return this._logsBtn;
        default:
            return null;
        }
    }
}
