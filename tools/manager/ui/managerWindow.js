/**
 * tools/manager/ui/managerWindow.js
 *
 * GTK 4 + Libadwaita (Adw) split-view window for Nomon Manager.
 * Pure UI layer: receives view-model snapshots and dispatches user actions
 * through injected callbacks, with zero direct D-Bus or filesystem imports.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';

import {resolveThemeState} from '../../../shared/designTokens.js';
import {getDependenciesForExtension} from '../../../shared/packageUpdatesLogic.js';
import {
    formatManagerDisplayName,
    resolveExtensionSecurityNotice,
    resolvePrefsAvailability,
    shouldShowStatusPill,
} from '../logic/extensionModel.js';
import {PreviewCard} from './previewCard.js';
import {buildManagerCssForTheme} from './styles.js';

const DEFAULT_APP_ICON_NAME = 'local.nomon.Manager';

const PILL_TONE_CLASSES = [
    'nomon-manager-pill-error',
    'nomon-manager-pill-warning',
    'nomon-manager-pill-neutral',
];

function getExtensionDisplayName(ext) {
    if (!ext)
        return '';
    return ext.displayName || formatManagerDisplayName(ext.name) || ext.name || '';
}

function setLabelIfChanged(label, nextText) {
    if (!label)
        return;
    if (typeof label.get_label === 'function' && label.get_label() === nextText)
        return;
    label.set_label(nextText);
}

function applyBadgePill(label, badgeLabel) {
    if (!label)
        return;
    const text = typeof badgeLabel === 'string' ? badgeLabel.trim() : '';
    const visible = text.length > 0;
    if (label.visible !== visible)
        label.visible = visible;
    if (visible)
        setLabelIfChanged(label, text);
}

function applyStatusPill(label, status) {
    const visible = shouldShowStatusPill(status);
    if (label.visible !== visible)
        label.visible = visible;
    if (!visible)
        return;

    setLabelIfChanged(label, status.label);

    const targetClass = `nomon-manager-pill-${status.tone}`;
    if (label._nomonToneClass === targetClass)
        return;

    for (const cls of PILL_TONE_CLASSES) {
        if (cls === targetClass)
            continue;
        if (typeof label.has_css_class !== 'function' || label.has_css_class(cls))
            label.remove_css_class(cls);
    }
    if (typeof label.has_css_class !== 'function' || !label.has_css_class(targetClass))
        label.add_css_class(targetClass);
    label._nomonToneClass = targetClass;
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
    constructor({application, tracker, previewRegistry, iconSearchPath = null, wordmarkPath = null, callbacks}) {
        this._app = application;
        this._tracker = tracker;
        this._callbacks = callbacks;
        this._iconSearchPath = iconSearchPath;
        this._wordmarkPath = wordmarkPath;
        this._listScope = this._tracker.createScope();
        this._rowMap = new Map();
        this._buttonState = new WeakMap();
        this._perExtButtonState = new WeakMap();
        this._extensionBusyActions = new Map();
        this._suppressSidebarSelect = false;
        this._suppressDetailSwitch = false;
        this._extensions = [];
        this._selectedUuid = null;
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

        this._iconName = application?.application_id || DEFAULT_APP_ICON_NAME;
        this._styleManager = Adw.StyleManager.get_default();
        this._themeState = resolveThemeState(this._styleManager);
        this._cssProvider = null;
        this._wordmarkLabel = null;
        this._registerAppIcon();
        this._installCss();
        this._buildWindow(previewRegistry);
        this._bindStyleManager();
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

    _createBrandHeaderWidget() {
        const brandBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            halign: Gtk.Align.START,
            valign: Gtk.Align.CENTER,
            spacing: 5,
            margin_start: 10,
        });

        this._wordmarkLabel = new Gtk.Label({
            label: 'nomon',
            css_classes: ['nomon-manager-brand-wordmark'],
            valign: Gtk.Align.CENTER,
        });
        brandBox.append(this._wordmarkLabel);

        brandBox.append(new Gtk.Label({
            label: 'manager',
            css_classes: ['nomon-manager-brand-suffix'],
            valign: Gtk.Align.CENTER,
        }));

        return brandBox;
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
     * @param {'install'|'uninstall'|'prefs'} actionKey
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
        if (this._detailStack)
            this._syncSelectedDetail();
    }

    present() {
        this._window.present();
    }

    showToast(message, timeout = 3) {
        if (!this._toastOverlay || this._tracker.disposed)
            return;
        this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout, use_markup: false}));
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
                if (entry?.quickSwitch && this._isDescendantOf(focusWidget, entry.quickSwitch)) {
                    this._pendingToggleFocus.set(uuid, 'sidebar-switch');
                } else if (
                    uuid === this._selectedUuid &&
                    this._enableSwitchRow &&
                    this._isDescendantOf(focusWidget, this._enableSwitchRow)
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
                this._isDescendantOf(currentFocus, entry.row)
            ) {
                if (currentFocus !== entry.quickSwitch)
                    entry.quickSwitch.grab_focus?.();
            }
            return;
        }

        if (savedTarget === 'detail-switch') {
            if (uuid !== this._selectedUuid || !this._enableSwitchRow?.sensitive)
                return;
            if (!currentFocus || this._isDescendantOf(currentFocus, this._enableSwitchRow)) {
                if (currentFocus !== this._enableSwitchRow)
                    this._enableSwitchRow.grab_focus?.();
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
            this._syncSelectedDetail();
        } finally {
            if (isInitialRender) {
                this._sidebarStack?.set_transition_type?.(Gtk.StackTransitionType.CROSSFADE);
                this._detailStack?.set_transition_type?.(Gtk.StackTransitionType.CROSSFADE);
            }
        }
    }

    async withActionLoading(actionKey, fn, loadingLabel = null, {uuid = null} = {}) {
        const isPerExtensionAction =
            actionKey === 'install' || actionKey === 'uninstall' || actionKey === 'prefs';
        if (uuid && isPerExtensionAction) {
            this.setExtensionActionBusy(uuid, actionKey, true, loadingLabel);
            try {
                return await fn();
            } finally {
                this.setExtensionActionBusy(uuid, actionKey, false);
            }
        }

        const button = this._getActionButton(actionKey);
        if (!button)
            return fn();

        this._setButtonLoading(button, true, loadingLabel);
        try {
            return await fn();
        } finally {
            this._setButtonLoading(button, false);
        }
    }

    confirmUninstall(displayName, uuid, {inRepo = true} = {}) {
        return new Promise(resolve => {
            const heading = `Uninstall "${displayName}"?`;
            const body = inRepo
                ? `This will remove ${uuid} from your local GNOME Shell extensions directory. ` +
                  'Source files in this repository will not be deleted.'
                : `This will remove ${uuid} from your local GNOME Shell extensions directory. ` +
                  'This extension is not in the current repository and cannot be reinstalled from here.';

            if (Adw.AlertDialog) {
                const dialog = new Adw.AlertDialog({heading, body});
                dialog.add_response('cancel', 'Cancel');
                dialog.add_response('uninstall', 'Uninstall');
                dialog.set_response_appearance('uninstall', Adw.ResponseAppearance.DESTRUCTIVE);
                dialog.set_default_response('cancel');
                dialog.set_close_response('cancel');
                dialog.connect('response', (_dlg, response) => {
                    resolve(response === 'uninstall');
                });
                dialog.present(this._window);
                return;
            }

            const dialog = new Adw.MessageDialog({
                transient_for: this._window,
                modal: true,
                heading,
                body,
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('uninstall', 'Uninstall');
            dialog.set_response_appearance('uninstall', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_dlg, response) => {
                resolve(response === 'uninstall');
            });
            dialog.present();
        });
    }

    showCheckFailureDialog(output) {
        const text = output.trim() || 'Quality checks exited with a non-zero status.';
        const buffer = new Gtk.TextBuffer();
        buffer.set_text(text, -1);

        const textView = new Gtk.TextView({
            buffer,
            editable: false,
            cursor_visible: false,
            monospace: true,
            wrap_mode: Gtk.WrapMode.WORD_CHAR,
            top_margin: 8,
            bottom_margin: 8,
            left_margin: 8,
            right_margin: 8,
        });

        const scrolled = new Gtk.ScrolledWindow({
            min_content_width: 560,
            min_content_height: 260,
            hexpand: true,
            vexpand: true,
            has_frame: true,
            child: textView,
        });

        if (Adw.AlertDialog) {
            const dialog = new Adw.AlertDialog({
                heading: 'Quality Checks Failed',
                body: 'Review the output from scripts/check.sh below:',
                extra_child: scrolled,
            });
            dialog.add_response('close', 'Close');
            dialog.set_default_response('close');
            dialog.set_close_response('close');
            dialog.present(this._window);
            return;
        }

        const dialog = new Adw.MessageDialog({
            transient_for: this._window,
            modal: true,
            heading: 'Quality Checks Failed',
            body: 'Review the output from scripts/check.sh below:',
            extra_child: scrolled,
        });
        dialog.add_response('close', 'Close');
        dialog.set_default_response('close');
        dialog.set_close_response('close');
        dialog.present();
    }

    _installCss() {
        const display = Gdk.Display.get_default();
        if (!display)
            return;

        const provider = new Gtk.CssProvider();
        provider.load_from_string(buildManagerCssForTheme(this._themeState));
        Gtk.StyleContext.add_provider_for_display(
            display,
            provider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );
        this._cssProvider = provider;

        this._tracker.addCleanup(() => {
            this._cssProvider = null;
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

        this._tracker.connect(this._styleManager, 'notify::dark', () => this._syncTheme());
        this._tracker.connect(this._styleManager, 'notify::high-contrast', () => this._syncTheme());
    }

    _syncTheme() {
        const nextTheme = resolveThemeState(this._styleManager);
        this._themeState = nextTheme;
        this._applyThemeClasses(nextTheme);
        if (this._cssProvider)
            this._cssProvider.load_from_string(buildManagerCssForTheme(nextTheme));
        this._previewCard?.setTheme(nextTheme);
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

        this._splitView = new Adw.NavigationSplitView({
            min_sidebar_width: 280,
            max_sidebar_width: 340,
            sidebar_width_fraction: 0.34,
            css_classes: ['nomon-manager-split-view'],
        });
        this._toastOverlay.set_child(this._splitView);

        // Responsive collapse on narrow windows
        if (Adw.Breakpoint && Adw.BreakpointCondition) {
            const breakpoint = new Adw.Breakpoint({
                condition: Adw.BreakpointCondition.parse('max-width: 680sp'),
            });
            breakpoint.add_setter(this._splitView, 'collapsed', true);
            this._window.add_breakpoint(breakpoint);
        }

        this._splitView.set_sidebar(this._buildSidebarPage());
        this._splitView.set_content(this._buildDetailPage(previewRegistry));

        this._tracker.connect(this._splitView, 'notify::show-content', () => {
            this._handleSplitViewShowContentChanged();
        });

        this._installShortcuts();

        this._tracker.addCleanup(() => {
            this._rowMap?.clear();
            this._extensionBusyActions?.clear();
            this._pendingToggleFocus?.clear();
            this._depCheckingUuids?.clear();
            this._depRowEntries?.clear();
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
        addShortcut('<Control>q|<Control>w', 'close');
        addShortcut('Escape|<Alt>Left', 'back');

        this._window.add_controller(controller);
    }

    _handleShortcutAction(action) {
        if (this._tracker?.disposed)
            return false;

        switch (action) {
        case 'refresh':
            this._callbacks?.onRefresh?.();
            return true;
        case 'close':
            this._window?.close?.();
            return true;
        case 'back':
            return this.navigateBack();
        default:
            return false;
        }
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

    _focusDetailPane() {
        const candidates = [
            this._enableSwitchRow?.sensitive ? this._enableSwitchRow : null,
            this._openPrefsBtn?.sensitive ? this._openPrefsBtn : null,
            this._repoGroup?.visible && this._installRow?.visible !== false && this._installBtn?.sensitive
                ? this._installBtn
                : null,
            this._repoGroup?.visible && this._uninstallRow?.visible && this._uninstallBtn?.sensitive
                ? this._uninstallBtn
                : null,
            this._depsGroup?.visible && this._depsRefreshBtn?.sensitive ? this._depsRefreshBtn : null,
            this._detailStack ?? null,
        ];
        const target = candidates.find(Boolean) ?? null;
        if (target && this._window?.get_focus?.() !== target)
            target.grab_focus?.();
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

    _buildSidebarPage() {
        const toolbarView = new Adw.ToolbarView({
            top_bar_style: Adw.ToolbarStyle.FLAT,
            css_classes: ['nomon-manager-sidebar-pane'],
        });

        const header = new Adw.HeaderBar({
            css_classes: ['nomon-manager-headerbar'],
        });
        header.pack_start(this._createBrandHeaderWidget());
        header.set_title_widget(new Gtk.Box());

        this._refreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Refresh extensions (Ctrl+R)',
            css_classes: ['flat', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._refreshBtn, 'clicked', () => {
            this._callbacks.onRefresh?.();
        });
        header.pack_end(this._refreshBtn);

        this._checkBtn = new Gtk.Button({
            icon_name: 'object-select-symbolic',
            tooltip_text: 'Run quality checks',
            css_classes: ['flat', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._checkBtn, 'clicked', () => {
            this._callbacks.onRunCheck?.();
        });
        header.pack_end(this._checkBtn);

        this._installAllBtn = new Gtk.Button({
            icon_name: 'folder-download-symbolic',
            tooltip_text: 'Install all extensions',
            css_classes: ['flat', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._installAllBtn, 'clicked', () => {
            this._callbacks.onInstallAll?.();
        });
        header.pack_end(this._installAllBtn);

        toolbarView.add_top_bar(header);

        this._sidebarStack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            vexpand: true,
        });

        this._listBox = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.SINGLE,
            activate_on_single_click: true,
            css_classes: ['nomon-manager-sidebar-list'],
        });
        this._tracker.connect(this._listBox, 'row-selected', (_box, row) => {
            this._handleSidebarRowSelect(row);
        });
        this._tracker.connect(this._listBox, 'row-activated', (_box, row) => {
            this._handleSidebarRowActivate(row);
        });

        const scrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
            child: this._listBox,
        });
        this._sidebarStack.add_named(scrolled, 'list');

        const sidebarEmpty = new Adw.StatusPage({
            icon_name: 'application-x-addon-symbolic',
            title: 'No Extensions',
            description: 'No @nomon.local extensions discovered yet.',
        });
        this._sidebarStack.add_named(sidebarEmpty, 'empty');

        toolbarView.set_content(this._sidebarStack);

        return new Adw.NavigationPage({
            title: 'Nomon Manager',
            tag: 'sidebar',
            child: toolbarView,
        });
    }

    _buildDetailPage(previewRegistry) {
        const toolbarView = new Adw.ToolbarView({
            top_bar_style: Adw.ToolbarStyle.FLAT,
            css_classes: ['nomon-manager-detail-pane'],
        });

        const header = new Adw.HeaderBar({
            show_title: false,
            css_classes: ['nomon-manager-headerbar'],
        });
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

        const prefsPage = new Adw.PreferencesPage();

        // 1. Mini GNOME Desktop Vector Preview Card
        const previewGroup = new Adw.PreferencesGroup();
        this._previewCard = new PreviewCard(previewRegistry, this._themeState);
        previewGroup.add(this._previewCard.widget);
        prefsPage.add(previewGroup);

        // 2. Hero Metadata & Error Details Card
        const heroGroup = new Adw.PreferencesGroup();
        const heroBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['nomon-manager-hero-card'],
        });

        const heroHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });
        this._heroName = new Gtk.Label({
            label: '',
            xalign: 0,
            hexpand: true,
            ellipsize: Pango.EllipsizeMode.END,
            css_classes: ['nomon-manager-hero-title'],
        });
        this._heroBadgePill = new Gtk.Label({
            visible: false,
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-manager-badge-pill'],
        });
        this._heroVersionPill = new Gtk.Label({
            label: 'v1',
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-manager-version-pill'],
        });
        this._heroStatusPill = new Gtk.Label({
            visible: false,
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-manager-pill'],
        });
        heroHeader.append(this._heroName);
        heroHeader.append(this._heroBadgePill);
        heroHeader.append(this._heroVersionPill);
        heroHeader.append(this._heroStatusPill);
        heroBox.append(heroHeader);

        this._heroUuid = new Gtk.Label({
            label: '',
            xalign: 0,
            selectable: true,
            css_classes: ['nomon-manager-hero-uuid'],
        });
        heroBox.append(this._heroUuid);

        this._heroDescription = new Gtk.Label({
            label: '',
            xalign: 0,
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
            css_classes: ['nomon-manager-hero-description'],
        });
        heroBox.append(this._heroDescription);

        this._heroStatusDetail = new Gtk.Label({
            label: '',
            xalign: 0,
            wrap: true,
            css_classes: ['nomon-manager-row-meta'],
        });
        heroBox.append(this._heroStatusDetail);

        // Error card shown when GNOME Shell reports an extension error
        this._errorBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            visible: false,
            margin_top: 4,
            css_classes: ['nomon-manager-error-card'],
        });
        this._errorBox.append(new Gtk.Label({
            label: 'GNOME Shell Error Details',
            xalign: 0,
            css_classes: ['nomon-manager-error-title'],
        }));
        this._errorBody = new Gtk.Label({
            label: '',
            xalign: 0,
            wrap: true,
            selectable: true,
            css_classes: ['nomon-manager-error-body'],
        });
        this._errorBox.append(this._errorBody);
        heroBox.append(this._errorBox);

        heroGroup.add(heroBox);
        prefsPage.add(heroGroup);

        // 3. Extension Controls Group (Enable/Disable + Open Preferences)
        const controlsGroup = new Adw.PreferencesGroup();

        this._enableSwitchRow = new Adw.SwitchRow({
            title: 'Enabled',
            use_markup: false,
        });
        this._tracker.connect(this._enableSwitchRow, 'notify::active', () => {
            if (this._suppressDetailSwitch)
                return;
            const ext = this._getSelectedExtension();
            if (!ext)
                return;
            this._callbacks.onToggleExtension?.(ext, this._enableSwitchRow.active);
        });
        controlsGroup.add(this._enableSwitchRow);

        this._prefsRow = new Adw.ActionRow({
            title: 'Preferences',
        });
        this._openPrefsBtn = new Gtk.Button({
            label: 'Open',
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-manager-action-btn'],
        });
        this._tracker.connect(this._openPrefsBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (ext)
                this._callbacks.onOpenPrefs?.(ext);
        });
        this._prefsRow.add_suffix(this._openPrefsBtn);
        this._prefsRow.set_activatable_widget(this._openPrefsBtn);
        controlsGroup.add(this._prefsRow);

        prefsPage.add(controlsGroup);

        // 4. Repository Package Group (Install/Update + Uninstall when in repo)
        this._repoGroup = new Adw.PreferencesGroup({
            title: 'Repository Package',
        });

        this._installRow = new Adw.ActionRow({
            title: 'Install from Repository',
            subtitle: '',
            use_markup: false,
        });
        this._installBtn = new Gtk.Button({
            label: 'Install',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._installBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (ext)
                this._callbacks.onInstallExtension?.(ext);
        });
        this._installRow.add_suffix(this._installBtn);
        this._repoGroup.add(this._installRow);

        this._uninstallRow = new Adw.ActionRow({
            title: 'Uninstall Extension',
            subtitle: 'Removes installed files from your local GNOME Shell extensions folder.',
        });
        this._uninstallBtn = new Gtk.Button({
            label: 'Uninstall',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._uninstallBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (ext)
                this._callbacks.onUninstallExtension?.(ext);
        });
        this._uninstallRow.add_suffix(this._uninstallBtn);
        this._repoGroup.add(this._uninstallRow);

        prefsPage.add(this._repoGroup);

        // 5. Offline CLI Dependencies & Security Updates Group (shown for extensions declaring CLI tools)
        this._depsGroup = new Adw.PreferencesGroup({
            title: 'CLI Dependencies &amp; Security Updates',
            description: 'Checked offline from your local package cache without network access.',
            visible: false,
        });

        const depsHeaderBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        this._depsUpdatesBtn = new Gtk.Button({
            label: 'Software Updates',
            valign: Gtk.Align.CENTER,
            visible: false,
            css_classes: ['suggested-action', 'nomon-manager-action-btn'],
        });
        this._tracker.connect(this._depsUpdatesBtn, 'clicked', () => {
            this._callbacks.onOpenSoftwareUpdates?.();
        });
        depsHeaderBox.append(this._depsUpdatesBtn);

        this._depsRefreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Re-check local package cache for CLI tool updates',
            css_classes: ['flat'],
        });
        this._tracker.connect(this._depsRefreshBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (ext)
                this._callbacks.onRefreshDependencies?.(ext.uuid);
        });
        depsHeaderBox.append(this._depsRefreshBtn);
        this._depsGroup.set_header_suffix(depsHeaderBox);

        prefsPage.add(this._depsGroup);

        // 6. Optional Architecture & Permissions Disclosure Group
        this._securityNoticeRows = [];
        this._securityNoticeGroup = new Adw.PreferencesGroup({
            title: 'Architecture &amp; Permissions',
            visible: false,
        });
        prefsPage.add(this._securityNoticeGroup);

        this._detailStack.add_named(prefsPage, 'detail');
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

    _isDescendantOf(widget, ancestor) {
        let cursor = widget;
        while (cursor) {
            if (cursor === ancestor)
                return true;
            cursor = cursor.get_parent?.() ?? null;
        }
        return false;
    }

    _captureSidebarFocus() {
        const focusWidget = this._window?.get_focus?.() ?? null;
        if (!focusWidget || !this._listBox)
            return null;

        let cursor = focusWidget;
        let focusedUuid = null;
        let insideListBox = false;
        while (cursor) {
            if (cursor === this._listBox) {
                insideListBox = true;
                break;
            }
            if (!focusedUuid && cursor._nomonUuid)
                focusedUuid = cursor._nomonUuid;
            cursor = cursor.get_parent?.() ?? null;
        }

        if (!insideListBox)
            return null;

        const entry = focusedUuid ? this._rowMap?.get(focusedUuid) : null;
        const isSwitch = Boolean(
            entry?.quickSwitch && this._isDescendantOf(focusWidget, entry.quickSwitch)
        );
        return {uuid: focusedUuid, isSwitch};
    }

    _restoreSidebarFocus(focusState, fallbackRow) {
        if (!focusState)
            return;

        const currentFocus = this._window?.get_focus?.() ?? null;
        const entry = focusState.uuid ? this._rowMap?.get(focusState.uuid) : null;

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

    _removeSidebarRow(uuid) {
        const entry = this._rowMap.get(uuid);
        if (!entry)
            return;

        entry.scope?.dispose();
        if (entry.row?.get_parent?.() === this._listBox)
            this._listBox.remove(entry.row);
        this._rowMap.delete(uuid);
    }

    _reconcileSidebarRows() {
        if (!this._listScope || this._listScope.disposed)
            this._listScope = this._tracker.createScope();
        if (!this._rowMap)
            this._rowMap = new Map();

        const focusState = this._captureSidebarFocus();
        let rowToSelect = null;

        this._suppressSidebarSelect = true;
        try {
            if (this._extensions.length === 0) {
                for (const uuid of Array.from(this._rowMap.keys()))
                    this._removeSidebarRow(uuid);
                this._sidebarStack.set_visible_child_name('empty');
                return;
            }

            this._sidebarStack.set_visible_child_name('list');

            const nextUuids = new Set(this._extensions.map(ext => ext.uuid));
            for (const uuid of Array.from(this._rowMap.keys())) {
                if (!nextUuids.has(uuid))
                    this._removeSidebarRow(uuid);
            }

            for (const ext of this._extensions) {
                const existing = this._rowMap.get(ext.uuid);
                if (existing) {
                    this._updateSidebarRow(existing, ext);
                } else {
                    const entry = this._createSidebarRow(ext);
                    this._rowMap.set(ext.uuid, entry);
                }
            }

            // Reconcile ListBox child order with minimal widget tree mutations
            let currentChild = this._listBox.get_first_child?.() ?? null;
            for (let i = 0; i < this._extensions.length; i++) {
                const ext = this._extensions[i];
                const entry = this._rowMap.get(ext.uuid);
                const desiredRow = entry.row;

                if (currentChild === desiredRow) {
                    currentChild = currentChild.get_next_sibling?.() ?? null;
                } else {
                    if (desiredRow.get_parent?.() === this._listBox)
                        this._listBox.remove(desiredRow);
                    this._listBox.insert(desiredRow, i);
                }

                if (ext.uuid === this._selectedUuid)
                    rowToSelect = desiredRow;
            }

            const currentSelected = this._listBox.get_selected_row?.() ?? null;
            if (rowToSelect && currentSelected !== rowToSelect)
                this._listBox.select_row(rowToSelect);
            else if (!rowToSelect && currentSelected)
                this._listBox.select_row(null);
        } finally {
            this._suppressSidebarSelect = false;
        }

        this._restoreSidebarFocus(focusState, rowToSelect);
    }

    _updateSidebarRow(entry, ext) {
        entry.ext = ext;
        const displayName = getExtensionDisplayName(ext);

        if (entry.titleLabel.get_label?.() !== displayName)
            entry.titleLabel.set_label(displayName);

        applyStatusPill(entry.statusPill, ext.status);
        applyBadgePill(entry.badgePill, ext.badgeLabel);

        if (entry.versionLabel.get_label?.() !== ext.versionLabel)
            entry.versionLabel.set_label(ext.versionLabel);

        const isPending = this._pendingToggles.has(ext.uuid);
        const busyActions = this._extensionBusyActions?.get(ext.uuid);
        const isPackageBusy = Boolean(busyActions?.has('install') || busyActions?.has('uninstall'));
        const hasPendingTarget = isPending && this._pendingToggleTargets?.has(ext.uuid);
        const targetActive = hasPendingTarget
            ? this._pendingToggleTargets.get(ext.uuid)
            : ext.status.isActive;
        const canInteract = this._shellConnected && ext.status.canToggle;
        const nextSensitive = canInteract && !isPending && !isPackageBusy;
        const nextTooltip = canInteract
            ? `Toggle ${displayName}`
            : (this._shellConnected ? ext.status.detail : 'GNOME Shell is unavailable.');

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
        if (entry._lastSwitchTooltip !== nextTooltip) {
            entry._lastSwitchTooltip = nextTooltip;
            if (typeof entry.quickSwitch.set_tooltip_text === 'function')
                entry.quickSwitch.set_tooltip_text(nextTooltip);
            else
                entry.quickSwitch.tooltip_text = nextTooltip;
        }
    }

    _createSidebarRow(ext) {
        const rowScope = this._listScope.createScope();
        const row = new Gtk.ListBoxRow({
            css_classes: ['nomon-manager-ext-row'],
        });
        row._nomonUuid = ext.uuid;

        const root = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            hexpand: true,
        });

        const textCol = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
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
        textCol.append(titleLabel);

        const metaRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
        });

        const statusPill = new Gtk.Label({
            visible: false,
            css_classes: ['nomon-manager-pill'],
        });
        applyStatusPill(statusPill, ext.status);
        metaRow.append(statusPill);

        const badgePill = new Gtk.Label({
            visible: false,
            css_classes: ['nomon-manager-badge-pill'],
        });
        applyBadgePill(badgePill, ext.badgeLabel);
        metaRow.append(badgePill);

        const versionLabel = new Gtk.Label({
            label: ext.versionLabel,
            css_classes: ['nomon-manager-row-meta'],
        });
        metaRow.append(versionLabel);

        textCol.append(metaRow);
        root.append(textCol);

        const quickSwitch = new Gtk.Switch({
            active: ext.status.isActive,
            state: ext.status.isActive,
            sensitive: ext.status.canToggle && !this._pendingToggles.has(ext.uuid),
            valign: Gtk.Align.CENTER,
            tooltip_text: ext.status.canToggle
                ? `Toggle ${displayName}`
                : ext.status.detail,
        });

        const entry = {
            uuid: ext.uuid,
            row,
            scope: rowScope,
            titleLabel,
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
            this._callbacks.onToggleExtension?.(entry.ext, desired);
            // Return true so GTK waits for the async GNOME Shell state update
            return true;
        });

        root.append(quickSwitch);
        row.set_child(root);
        return entry;
    }

    _syncSidebarRowSensitivity(uuid) {
        const entry = this._rowMap?.get(uuid);
        const ext = this._extensions.find(item => item.uuid === uuid);
        if (!entry?.quickSwitch || !ext)
            return;

        const isPending = this._pendingToggles.has(uuid);
        const busyActions = this._extensionBusyActions?.get(uuid);
        const isPackageBusy = Boolean(busyActions?.has('install') || busyActions?.has('uninstall'));
        const hasPendingTarget = isPending && this._pendingToggleTargets?.has(uuid);
        const targetActive = hasPendingTarget
            ? this._pendingToggleTargets.get(uuid)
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

        const nextSensitive = this._shellConnected && ext.status.canToggle && !isPending && !isPackageBusy;
        if (entry.quickSwitch.sensitive !== nextSensitive)
            entry.quickSwitch.sensitive = nextSensitive;
    }

    _getSelectedExtension() {
        if (!this._selectedUuid)
            return null;
        return this._extensions.find(ext => ext.uuid === this._selectedUuid) ?? null;
    }

    _syncSelectedDetail() {
        const ext = this._getSelectedExtension();
        if (!ext) {
            if (this._hasInitialRender === false)
                return;
            this._emptyDetailPage.description = this._shellConnected
                ? 'Install a @nomon.local extension or run "make new NAME=sample" to scaffold one.'
                : 'GNOME Shell D-Bus is unavailable and no local repository extensions were found.';
            this._detailStack.set_visible_child_name('empty');
            return;
        }

        this._detailStack.set_visible_child_name('detail');

        this._previewCard.setExtension(ext);

        const busyState = this.getExtensionBusyState(ext.uuid);
        const busyActions = this._extensionBusyActions?.get(ext.uuid);
        const isInstalling = Boolean(busyActions?.has('install'));
        const isUninstalling = Boolean(busyActions?.has('uninstall'));
        const isOpeningPrefs = Boolean(busyActions?.has('prefs'));
        const isPackageBusy = isInstalling || isUninstalling;

        setLabelIfChanged(this._heroName, getExtensionDisplayName(ext));
        applyBadgePill(this._heroBadgePill, ext.badgeLabel);
        setLabelIfChanged(this._heroVersionPill, ext.versionLabel);
        applyStatusPill(this._heroStatusPill, ext.status);
        setLabelIfChanged(this._heroUuid, ext.uuid);
        setLabelIfChanged(this._heroDescription, ext.description);
        setLabelIfChanged(this._heroStatusDetail, busyState ? busyState.detail : ext.status.detail);

        this._errorBox.visible = ext.status.hasError;
        if (ext.status.hasError)
            setLabelIfChanged(this._errorBody, ext.status.errorText);

        const isPending = this._pendingToggles.has(ext.uuid);
        const hasPendingTarget = isPending && this._pendingToggleTargets?.has(ext.uuid);
        const targetActive = hasPendingTarget
            ? this._pendingToggleTargets.get(ext.uuid)
            : ext.status.isActive;
        const nextSwitchSensitive = this._shellConnected && ext.status.canToggle && !isPending && !isPackageBusy;
        const nextSwitchSubtitle = busyState
            ? busyState.detail
            : (this._shellConnected
                ? ext.status.detail
                : 'Unavailable while disconnected from GNOME Shell.');

        this._suppressDetailSwitch = true;
        try {
            if (!isPending || hasPendingTarget) {
                if (this._enableSwitchRow.active !== targetActive)
                    this._enableSwitchRow.active = targetActive;
            }
            if (this._enableSwitchRow.sensitive !== nextSwitchSensitive)
                this._enableSwitchRow.sensitive = nextSwitchSensitive;
            if (this._enableSwitchRow.subtitle !== nextSwitchSubtitle)
                this._enableSwitchRow.subtitle = nextSwitchSubtitle;
        } finally {
            this._suppressDetailSwitch = false;
        }

        const prefsState = resolvePrefsAvailability(ext, {
            shellConnected: this._shellConnected,
        });
        const prefsSensitive = prefsState.sensitive && !isUninstalling;
        this._prefsRow.subtitle = prefsState.subtitle;
        this._prefsRow.sensitive = prefsSensitive;
        this._applyPerExtensionButtonState(this._openPrefsBtn, {
            busy: isOpeningPrefs,
            loadingLabel: isOpeningPrefs ? busyActions.get('prefs') : null,
            label: 'Open',
            sensitive: prefsSensitive,
        });

        const displayName = getExtensionDisplayName(ext);
        const showInstallRow = Boolean(ext.inRepo);
        const showUninstallRow = ext.status?.isInstalled !== undefined
            ? Boolean(ext.status.isInstalled)
            : Boolean(ext.installedOnDisk || ext.inShell);

        this._repoGroup.visible = showInstallRow || showUninstallRow;
        this._repoGroup.title = showInstallRow ? 'Repository Package' : 'Installed Extension';

        if (this._installRow)
            this._installRow.visible = showInstallRow;

        if (showInstallRow) {
            const installLabel = ext.installedOnDisk ? 'Update' : 'Install';
            this._installRow.title = ext.installedOnDisk
                ? 'Update from Repository'
                : 'Install from Repository';
            this._installRow.subtitle = `Source: extensions/${ext.slug}`;
            this._setButtonAccessibleLabel(this._installBtn, `${installLabel} ${displayName}`);
            this._applyPerExtensionButtonState(this._installBtn, {
                busy: isInstalling,
                loadingLabel: isInstalling ? busyActions.get('install') : null,
                label: installLabel,
                sensitive: !isUninstalling,
            });
        }

        this._uninstallRow.visible = showUninstallRow;
        if (showUninstallRow) {
            this._uninstallRow.subtitle = showInstallRow
                ? 'Removes installed files from your local GNOME Shell extensions folder.'
                : 'Not present in this repository. Removes installed files from your local GNOME Shell extensions folder.';
            if (this._uninstallBtn) {
                this._setButtonAccessibleLabel(this._uninstallBtn, `Uninstall ${displayName}`);
                this._applyPerExtensionButtonState(this._uninstallBtn, {
                    busy: isUninstalling,
                    loadingLabel: isUninstalling ? busyActions.get('uninstall') : null,
                    label: 'Uninstall',
                    sensitive: !isInstalling,
                });
            }
        }

        this._syncDependencyGroup(ext);
        this._syncSecurityNoticeGroup(ext);
    }

    _syncSecurityNoticeGroup(ext) {
        if (!this._securityNoticeGroup)
            return;

        for (const row of this._securityNoticeRows)
            this._securityNoticeGroup.remove(row);
        this._securityNoticeRows = [];

        const notice = resolveExtensionSecurityNotice(ext?.uuid);
        if (!notice) {
            this._securityNoticeGroup.visible = false;
            return;
        }

        this._securityNoticeGroup.title = notice.title;
        this._securityNoticeGroup.description = notice.description;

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
            this._securityNoticeGroup.add(row);
            this._securityNoticeRows.push(row);
        }

        this._securityNoticeGroup.visible = true;
    }

    _setButtonAccessibleLabel(button, labelText) {
        if (!button || !labelText)
            return;
        if (typeof button.set_tooltip_text === 'function')
            button.set_tooltip_text(labelText);
        if (typeof button.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined)
            button.update_property([Gtk.AccessibleProperty.LABEL], [labelText]);
    }

    _applyPerExtensionButtonState(button, {busy, loadingLabel = null, label = null, iconName = null, sensitive = true}) {
        if (!button)
            return;

        // Preserve legacy non-UUID withActionLoading callers
        const legacyState = this._buttonState?.get(button);
        if (legacyState) {
            if (label !== null)
                legacyState.label = label;
            legacyState.sensitive = sensitive;
            return;
        }

        if (!this._perExtButtonState)
            this._perExtButtonState = new WeakMap();

        const current = this._perExtButtonState.get(button);
        if (busy) {
            if (current && current.loadingLabel === loadingLabel) {
                if (button.sensitive !== false)
                    button.sensitive = false;
                return;
            }
            if (!this._isWidgetAttached(button))
                return;
            try {
                const loadingChild = this._createLoadingChild(loadingLabel);
                let restoreWidthRequest = current?.restoreWidthRequest;
                if (!current) {
                    const currentWidth = button.get_width?.() ?? 0;
                    const prevWidthRequest = typeof button.width_request === 'number'
                        ? button.width_request
                        : -1;
                    if (currentWidth > 0 && prevWidthRequest < currentWidth) {
                        button.width_request = currentWidth;
                        restoreWidthRequest = prevWidthRequest;
                    }
                }
                this._perExtButtonState.set(button, {
                    loadingLabel,
                    loadingChild,
                    restoreWidthRequest,
                });
                button.sensitive = false;
                button.set_child(loadingChild);
            } catch (err) {
                this._perExtButtonState.delete(button);
                console.warn('[Nomon Manager] Failed to set per-extension button busy state:', err);
            }
            return;
        }

        if (current) {
            this._perExtButtonState.delete(button);
            if (this._isWidgetAttached(button)) {
                try {
                    if (current.restoreWidthRequest !== undefined)
                        button.width_request = current.restoreWidthRequest;
                    if (button.get_child?.() === current.loadingChild) {
                        if (iconName)
                            button.set_icon_name(iconName);
                        else if (label !== null)
                            button.set_label(label);
                    }
                } catch (err) {
                    console.warn('[Nomon Manager] Failed to restore per-extension button:', err);
                }
            }
        } else if (iconName) {
            if (button.icon_name !== iconName)
                button.set_icon_name(iconName);
        } else if (label !== null && button.label !== label) {
            button.set_label(label);
        }

        if (button.sensitive !== sensitive)
            button.sensitive = sensitive;
    }

    _syncDepsRefreshButton(uuid) {
        if (!this._depsRefreshBtn)
            return;
        const isChecking = Boolean(uuid && this._depCheckingUuids?.has(uuid));
        this._applyPerExtensionButtonState(this._depsRefreshBtn, {
            busy: isChecking,
            loadingLabel: null,
            iconName: 'view-refresh-symbolic',
            sensitive: !isChecking,
        });
    }

    _createDependencyLoadingRow() {
        const loadingRow = new Adw.ActionRow({
            title: 'Scanning local CLI tools…',
            subtitle: 'Reading installed versions and local distro cache (offline).',
        });
        loadingRow.add_suffix(new Gtk.Spinner({spinning: true, valign: Gtk.Align.CENTER}));
        return loadingRow;
    }

    _createDependencyRow(item) {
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
        this._updateDependencyRow(entry, item);
        row.add_suffix(pill);
        return entry;
    }

    _updateDependencyRow(entry, item) {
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
        if (entry.toneClass !== targetClass) {
            for (const cls of PILL_TONE_CLASSES) {
                if (cls === targetClass)
                    continue;
                if (typeof pill.has_css_class !== 'function' || pill.has_css_class(cls))
                    pill.remove_css_class(cls);
            }
            if (typeof pill.has_css_class !== 'function' || !pill.has_css_class(targetClass))
                pill.add_css_class(targetClass);
            entry.toneClass = targetClass;
        }
    }

    _clearDependencyRows() {
        if (this._depLoadingRow) {
            this._depsGroup.remove(this._depLoadingRow);
            this._depLoadingRow = null;
        }
        if (this._depRows?.length) {
            for (const row of this._depRows)
                this._depsGroup.remove(row);
            this._depRows.length = 0;
        }
        this._depRowEntries?.clear();
        if (this._depRowOrder)
            this._depRowOrder.length = 0;
        this._depMode = 'none';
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

        const specs = ext ? getDependenciesForExtension(ext.uuid) : [];
        if (!ext || specs.length === 0) {
            this._depsGroup.visible = false;
            return;
        }

        this._depsGroup.visible = true;
        this._syncDepsRefreshButton(ext.uuid);

        const report = this._dependencyReports.get(ext.uuid);
        if (!report) {
            if (this._depsUpdatesBtn)
                this._depsUpdatesBtn.visible = false;
            const loadingDesc = 'Checking local package cache and tool versions…';
            if (this._lastDepsDescription !== loadingDesc) {
                this._lastDepsDescription = loadingDesc;
                this._depsGroup.description = loadingDesc;
            }
            if (this._depMode === 'loading' && this._depLoadingRow)
                return;

            this._clearDependencyRows();
            this._depLoadingRow = this._createDependencyLoadingRow();
            this._depsGroup.add(this._depLoadingRow);
            this._depMode = 'loading';
            return;
        }

        if (this._depsUpdatesBtn)
            this._depsUpdatesBtn.visible = report.pendingCount > 0;
        const sourceLabel = report.backend === 'local-only'
            ? 'local version baseline'
            : `${report.backend} local cache`;
        const nextDesc = report.pendingCount > 0
            ? `${report.pendingCount} CLI tool update(s) detected via ${sourceLabel} (offline).`
            : `All installed CLI tools are up to date via ${sourceLabel} (offline).`;
        if (this._lastDepsDescription !== nextDesc) {
            this._lastDepsDescription = nextDesc;
            this._depsGroup.description = nextDesc;
        }

        if (this._depLoadingRow) {
            this._depsGroup.remove(this._depLoadingRow);
            this._depLoadingRow = null;
        }

        const items = Array.isArray(report.reports) ? report.reports : [];
        const nextKeys = items.map((item, idx) => item.id || item.label || String(idx));
        const sameOrder =
            this._depMode === 'report' &&
            nextKeys.length === this._depRowOrder.length &&
            nextKeys.every((key, idx) => key === this._depRowOrder[idx]);

        if (sameOrder) {
            for (let i = 0; i < items.length; i++) {
                const entry = this._depRowEntries.get(nextKeys[i]);
                if (entry)
                    this._updateDependencyRow(entry, items[i]);
            }
            return;
        }

        this._clearDependencyRows();
        for (let i = 0; i < items.length; i++) {
            const key = nextKeys[i];
            const entry = this._createDependencyRow(items[i]);
            this._depsGroup.add(entry.row);
            this._depRows.push(entry.row);
            this._depRowEntries.set(key, entry);
            this._depRowOrder.push(key);
        }
        this._depMode = 'report';
    }

    _getActionButton(actionKey) {
        switch (actionKey) {
        case 'refresh':
            return this._refreshBtn;
        case 'installAll':
            return this._installAllBtn;
        case 'check':
            return this._checkBtn;
        case 'prefs':
            return this._openPrefsBtn;
        case 'install':
            return this._installBtn;
        case 'uninstall':
            return this._uninstallBtn;
        default:
            return null;
        }
    }

    _isWidgetAttached(widget) {
        if (!widget || this._tracker.disposed)
            return false;

        try {
            if (typeof widget.get_parent === 'function' && !widget.get_parent())
                return false;
            if (typeof widget.get_root === 'function' && !widget.get_root())
                return false;
            return true;
        } catch {
            return false;
        }
    }

    _createLoadingChild(loadingLabel = null) {
        const spinner = new Gtk.Spinner({spinning: true});
        if (!loadingLabel)
            return spinner;

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            halign: Gtk.Align.CENTER,
        });
        box.append(spinner);
        box.append(new Gtk.Label({label: loadingLabel}));
        return box;
    }

    _setButtonLoading(button, loading, loadingLabel = null) {
        if (!button)
            return;

        if (!loading) {
            const saved = this._buttonState.get(button);
            if (saved && saved.count > 1) {
                saved.count -= 1;
                return;
            }
            this._buttonState.delete(button);

            if (!this._isWidgetAttached(button))
                return;

            try {
                if (saved) {
                    if (saved.restoreWidthRequest !== undefined)
                        button.width_request = saved.restoreWidthRequest;

                    if (button.get_child?.() === saved.loadingChild) {
                        if (saved.iconName) {
                            button.set_icon_name(saved.iconName);
                        } else {
                            let nextLabel = saved.label;
                            if (button === this._installBtn) {
                                const selectedExt = this._getSelectedExtension?.();
                                if (selectedExt?.inRepo)
                                    nextLabel = selectedExt.installedOnDisk ? 'Update' : 'Install';
                            }
                            if (nextLabel !== null && nextLabel !== undefined)
                                button.set_label(nextLabel);
                        }
                    }
                    button.sensitive = saved.sensitive ?? true;
                } else {
                    button.sensitive = true;
                }
            } catch (err) {
                console.warn('[Nomon Manager] Skipping button restore for detached widget:', err);
            }
            return;
        }

        if (!this._isWidgetAttached(button))
            return;

        try {
            const loadingChild = this._createLoadingChild(loadingLabel);
            const existing = this._buttonState.get(button);
            if (existing) {
                existing.count += 1;
                existing.loadingChild = loadingChild;
            } else {
                const currentWidth = button.get_width?.() ?? 0;
                const prevWidthRequest = typeof button.width_request === 'number'
                    ? button.width_request
                    : -1;
                let restoreWidthRequest;
                if (currentWidth > 0 && prevWidthRequest < currentWidth) {
                    button.width_request = currentWidth;
                    restoreWidthRequest = prevWidthRequest;
                }

                this._buttonState.set(button, {
                    label: button.label,
                    iconName: button.icon_name,
                    sensitive: button.sensitive,
                    restoreWidthRequest,
                    loadingChild,
                    count: 1,
                });
            }

            button.sensitive = false;
            button.set_child(loadingChild);
        } catch (err) {
            this._buttonState.delete(button);
            console.warn('[Nomon Manager] Failed to set button loading state:', err);
        }
    }
}
