#!/usr/bin/env gjs -m
/**
 * tools/manager.js
 *
 * Native GTK 4 + Libadwaita Nomon Manager with zero 3rd-party dependencies.
 * Matches Nomon's dark glass/capsule aesthetic while staying 100% compatible
 * with GNOME Extension Manager via org.gnome.Shell.Extensions D-Bus and
 * org.gnome.shell GSettings.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {createDbusProxy, execCommand, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';

import {STATUS_KIND, mergeAndSortExtensions} from './manager/extensionModel.js';
import {defaultPreviewRegistry} from './manager/previewRegistry.js';
import {DesktopPreviewCard} from './manager/previewWidget.js';
import {ShellDbusClient, UserExtensionsMonitor} from './manager/shellClient.js';
import {installManagerStyles} from './manager/styles.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

const INSTALL_BASE = GLib.build_filenamev([
    GLib.get_user_data_dir(),
    'gnome-shell',
    'extensions',
]);

const PILL_VARIANT_CLASSES = [
    'nomon-manager-pill-enabled',
    'nomon-manager-pill-disabled',
    'nomon-manager-pill-error',
    'nomon-manager-pill-warning',
    'nomon-manager-pill-muted',
];

/**
 * Checks asynchronously whether a path exists and is a directory.
 */
async function isDirectoryAsync(path, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(path);
        const info = await file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return info.get_file_type() === Gio.FileType.DIRECTORY;
    } catch (err) {
        if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        return false;
    }
}

/**
 * Applies a semantic pill CSS class while clearing any previous variant class.
 */
function applyPillStyle(label, variantClass) {
    for (const cls of PILL_VARIANT_CLASSES)
        label.remove_css_class(cls);
    label.add_css_class('nomon-manager-pill');
    if (variantClass)
        label.add_css_class(variantClass);
}

/**
 * Native GTK 4 + Libadwaita Nomon Manager application.
 */
export class NomonManagerApp {
    constructor(rootDir, {previewRegistry = defaultPreviewRegistry} = {}) {
        this._rootDir = rootDir;
        this._previewRegistry = previewRegistry;
        this._tracker = new ResourceTracker();
        this._shell = new ShellDbusClient(this._tracker, {createDbusProxy});
        this._userExtMonitor = new UserExtensionsMonitor(this._tracker, {
            onChanged: () => {
                this._updateGlobalDisabledBanner();
                this._scheduleRefresh();
            },
        });

        this._extensions = [];
        this._selectedUuid = null;
        this._rowsByUuid = new Map();
        this._rowsScope = null;
        this._refreshSeq = 0;
        this._refreshScope = null;
        this._buttonState = new WeakMap();
        this._syncingDetailSwitch = false;
        this._syncingSidebarSelection = false;
        this._scheduleRefresh = this._tracker.debounce(80, () => {
            this._refresh().catch(err =>
                this._handleActionError('refresh extensions', err));
        });

        this._app = new Adw.Application({
            application_id: 'local.nomon.Manager',
            flags: Gio.ApplicationFlags.NON_UNIQUE,
        });

        this._tracker.connect(this._app, 'activate', () => this._onActivate());
        this._tracker.connect(this._app, 'shutdown', () => this._onShutdown());
    }

    run(argv = []) {
        return this._app.run(argv);
    }

    _disposeRefreshScope() {
        this._refreshScope?.dispose();
        this._refreshScope = null;
    }

    _disposeRowsScope() {
        this._rowsScope?.dispose();
        this._rowsScope = null;
    }

    _onShutdown() {
        this._disposeRefreshScope();
        this._disposeRowsScope();
        this._userExtMonitor.dispose();
        this._shell.dispose();
        this._tracker.dispose();
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            return;
        }

        // Prefer dark color scheme to match Nomon's obsidian glass aesthetic
        try {
            Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.PREFER_DARK);
        } catch {
            // Safe fallback if StyleManager is unavailable
        }
        installManagerStyles(this._tracker);

        this._window = new Adw.ApplicationWindow({
            application: this._app,
            title: 'Nomon Manager',
            default_width: 920,
            default_height: 640,
            width_request: 360,
            height_request: 294,
            css_classes: ['nomon-manager-window'],
        });

        this._toastOverlay = new Adw.ToastOverlay();
        this._window.set_content(this._toastOverlay);

        this._splitView = new Adw.NavigationSplitView({
            min_sidebar_width: 280,
            max_sidebar_width: 340,
            sidebar_width_fraction: 0.34,
        });
        this._toastOverlay.set_child(this._splitView);

        // Collapse split view cleanly on narrow screens
        if (Adw.Breakpoint && Adw.BreakpointCondition) {
            try {
                const condition = Adw.BreakpointCondition.parse('max-width: 680sp');
                const breakpoint = new Adw.Breakpoint({condition});
                breakpoint.add_setter(this._splitView, 'collapsed', true);
                this._window.add_breakpoint(breakpoint);
            } catch {
                // Keep non-collapsed layout if breakpoint parsing is unsupported
            }
        }

        this._splitView.set_sidebar(this._buildSidebarPage());
        this._splitView.set_content(this._buildContentPage());

        this._updateGlobalDisabledBanner();
        this._window.present();

        this._initializeConnection().catch(err =>
            this._handleActionError('initialize GNOME Shell connection', err));
    }

    _buildSidebarPage() {
        const toolbarView = new Adw.ToolbarView({
            css_classes: ['nomon-manager-sidebar'],
        });

        const header = new Adw.HeaderBar();
        toolbarView.add_top_bar(header);

        this._installAllBtn = new Gtk.Button({
            label: 'Install All',
            tooltip_text: 'Build and install all repository extensions',
            css_classes: ['suggested-action'],
        });
        this._tracker.connect(this._installAllBtn, 'clicked', () => {
            this._runInstallAll().catch(err =>
                this._handleActionError('install all extensions', err));
        });
        header.pack_start(this._installAllBtn);

        this._checkBtn = new Gtk.Button({
            icon_name: 'object-select-symbolic',
            tooltip_text: 'Run quality and compatibility checks (make check)',
        });
        this._tracker.connect(this._checkBtn, 'clicked', () => {
            this._runCheck().catch(err =>
                this._handleActionError('run quality checks', err));
        });
        header.pack_end(this._checkBtn);

        this._refreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Refresh extensions',
        });
        this._tracker.connect(this._refreshBtn, 'clicked', () => {
            this._refreshWithLoading().catch(err =>
                this._handleActionError('refresh extensions', err));
        });
        header.pack_end(this._refreshBtn);

        this._sidebarList = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.SINGLE,
            css_classes: ['nomon-manager-sidebar-list'],
        });
        this._tracker.connect(this._sidebarList, 'row-selected', (_list, row) => {
            if (this._syncingSidebarSelection || !row)
                return;
            const uuid = row._nomonUuid;
            if (!uuid)
                return;
            this._selectedUuid = uuid;
            this._renderDetailView();
            if (this._splitView.collapsed)
                this._splitView.show_content = true;
        });

        const scrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
            child: this._sidebarList,
        });
        toolbarView.set_content(scrolled);

        return new Adw.NavigationPage({
            title: 'Nomon',
            tag: 'sidebar',
            child: toolbarView,
        });
    }

    _buildContentPage() {
        const toolbarView = new Adw.ToolbarView();

        this._contentHeader = new Adw.HeaderBar();
        toolbarView.add_top_bar(this._contentHeader);

        this._shellBanner = new Adw.Banner({
            title: 'GNOME Shell D-Bus is unavailable — running in offline mode.',
            button_label: 'Retry',
            revealed: false,
        });
        this._tracker.connect(this._shellBanner, 'button-clicked', () => {
            this._reconnectAndRefresh().catch(err =>
                this._handleActionError('reconnect to GNOME Shell', err));
        });
        toolbarView.add_top_bar(this._shellBanner);

        this._globalDisabledBanner = new Adw.Banner({
            title: 'User extensions are globally disabled in GNOME Shell.',
            button_label: 'Enable Extensions',
            revealed: false,
        });
        this._tracker.connect(this._globalDisabledBanner, 'button-clicked', () => {
            const ok = this._userExtMonitor.setDisabled(false);
            if (ok) {
                this._toast('Enabled user extensions in GNOME Shell');
                this._updateGlobalDisabledBanner();
                this._scheduleRefresh();
            } else {
                this._toast('Could not update org.gnome.shell disable-user-extensions');
            }
        });
        toolbarView.add_top_bar(this._globalDisabledBanner);

        this._contentStack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE,
            transition_duration: 140,
        });

        this._emptyStatus = new Adw.StatusPage({
            icon_name: 'application-x-addon-symbolic',
            title: 'No Nomon Extensions Found',
            description: 'Run "make new NAME=sample" to scaffold an extension or install a @nomon.local extension in GNOME Shell.',
        });
        this._contentStack.add_named(this._emptyStatus, 'empty');

        this._detailPage = this._buildDetailPage();
        this._contentStack.add_named(this._detailPage, 'detail');
        this._contentStack.set_visible_child_name('empty');

        toolbarView.set_content(this._contentStack);

        this._contentNavPage = new Adw.NavigationPage({
            title: 'Extension Details',
            tag: 'detail',
            child: toolbarView,
        });
        return this._contentNavPage;
    }

    _buildDetailPage() {
        const page = new Adw.PreferencesPage();

        // 1. Mini GNOME Desktop Vector Preview group
        const previewGroup = new Adw.PreferencesGroup();
        this._previewCard = new DesktopPreviewCard(this._previewRegistry);
        previewGroup.add(this._previewCard.widget);
        page.add(previewGroup);

        // 2. Hero metadata card group
        const heroGroup = new Adw.PreferencesGroup();
        const heroCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['nomon-manager-hero-card'],
        });

        const titleRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
        });

        this._detailNameLabel = new Gtk.Label({
            xalign: 0,
            hexpand: true,
            css_classes: ['title-2'],
        });
        titleRow.append(this._detailNameLabel);

        this._detailVersionLabel = new Gtk.Label({
            css_classes: ['nomon-manager-pill', 'nomon-manager-pill-muted'],
            valign: Gtk.Align.CENTER,
            visible: false,
        });
        titleRow.append(this._detailVersionLabel);

        this._detailStatusPill = new Gtk.Label({
            css_classes: ['nomon-manager-pill'],
            valign: Gtk.Align.CENTER,
        });
        titleRow.append(this._detailStatusPill);
        heroCard.append(titleRow);

        this._detailUuidLabel = new Gtk.Label({
            xalign: 0,
            selectable: true,
            css_classes: ['nomon-manager-uuid'],
        });
        heroCard.append(this._detailUuidLabel);

        this._detailDescLabel = new Gtk.Label({
            xalign: 0,
            wrap: true,
            css_classes: ['body'],
        });
        heroCard.append(this._detailDescLabel);

        this._detailErrorBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            css_classes: ['nomon-manager-error-box'],
            visible: false,
            margin_top: 4,
        });
        this._detailErrorBox.append(new Gtk.Image({
            icon_name: 'dialog-error-symbolic',
            valign: Gtk.Align.START,
        }));
        this._detailErrorLabel = new Gtk.Label({
            xalign: 0,
            wrap: true,
            hexpand: true,
            selectable: true,
        });
        this._detailErrorBox.append(this._detailErrorLabel);
        heroCard.append(this._detailErrorBox);

        heroGroup.add(heroCard);
        page.add(heroGroup);

        // 3. GNOME Shell Controls group
        const controlsGroup = new Adw.PreferencesGroup({
            title: 'Extension Controls',
            description: 'Synced live with GNOME Shell and GNOME Extension Manager.',
        });

        this._detailEnableRow = new Adw.SwitchRow({
            title: 'Enable Extension',
            subtitle: 'Toggle this extension directly through GNOME Shell',
            use_markup: false,
        });
        this._tracker.connect(this._detailEnableRow, 'notify::active', row => {
            if (this._syncingDetailSwitch)
                return;
            const ext = this._getSelectedExtension();
            if (!ext)
                return;
            this._handleDetailSwitchToggle(row, ext, row.active);
        });
        controlsGroup.add(this._detailEnableRow);

        this._detailPrefsRow = new Adw.ActionRow({
            title: 'Preferences',
            subtitle: 'Configure extension settings in GNOME Shell',
            activatable: true,
            use_markup: false,
        });
        this._detailPrefsBtn = new Gtk.Button({
            icon_name: 'preferences-system-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Open extension preferences',
            css_classes: ['flat'],
        });
        this._tracker.connect(this._detailPrefsBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (ext?.status.canOpenPrefs) {
                this._handleOpenPrefsClick(this._detailPrefsBtn, ext.uuid, ext.name).catch(err =>
                    this._handleActionError(`open preferences for ${ext.name}`, err));
            }
        });
        this._tracker.connect(this._detailPrefsRow, 'activated', () => {
            const ext = this._getSelectedExtension();
            if (ext?.status.canOpenPrefs) {
                this._handleOpenPrefsClick(this._detailPrefsBtn, ext.uuid, ext.name).catch(err =>
                    this._handleActionError(`open preferences for ${ext.name}`, err));
            }
        });
        this._detailPrefsRow.add_suffix(this._detailPrefsBtn);
        controlsGroup.add(this._detailPrefsRow);

        page.add(controlsGroup);

        // 4. Repository Management group (shown for extensions present in this repo)
        this._repoGroup = new Adw.PreferencesGroup({
            title: 'Repository Actions',
            description: `Source: ${this._rootDir}/extensions`,
            visible: false,
        });

        this._installRow = new Adw.ActionRow({
            title: 'Build & Install',
            subtitle: 'Compile schemas, bundle shared modules, and install into GNOME Shell',
            use_markup: false,
        });
        this._installBtn = new Gtk.Button({
            label: 'Install',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        this._tracker.connect(this._installBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (!ext || !ext.inRepo)
                return;
            this._handleInstallClick(this._installBtn, ext).catch(err =>
                this._handleActionError(
                    `${ext.installedOnDisk ? 'update' : 'install'} ${ext.name}`,
                    err
                ));
        });
        this._installRow.add_suffix(this._installBtn);
        this._repoGroup.add(this._installRow);

        this._uninstallRow = new Adw.ActionRow({
            title: 'Uninstall Extension',
            subtitle: 'Remove from local GNOME Shell directory (repository source stays intact)',
            visible: false,
            use_markup: false,
        });
        this._uninstallBtn = new Gtk.Button({
            label: 'Uninstall',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        this._tracker.connect(this._uninstallBtn, 'clicked', () => {
            const ext = this._getSelectedExtension();
            if (!ext || !ext.inRepo || !ext.installedOnDisk)
                return;
            this._handleUninstallClick(this._uninstallBtn, ext).catch(err =>
                this._handleActionError(`uninstall ${ext.name}`, err));
        });
        this._uninstallRow.add_suffix(this._uninstallBtn);
        this._repoGroup.add(this._uninstallRow);

        page.add(this._repoGroup);
        return page;
    }

    async _initializeConnection() {
        await this._shell.connect({
            onStateChanged: () => this._scheduleRefresh(),
            onConnectionChanged: (connected, errorMessage) => {
                this._updateConnectionBanner(connected, errorMessage);
                this._scheduleRefresh();
            },
        });
        await this._refresh();
    }

    async _reconnectAndRefresh() {
        await this._withButtonLoading(this._refreshBtn, async () => {
            const connected = await this._shell.connect();
            if (connected)
                this._toast('Connected to GNOME Shell');
            else
                this._toast('GNOME Shell is still unavailable');
            await this._refresh();
        });
    }

    _updateConnectionBanner(connected, errorMessage = null) {
        if (!this._shellBanner)
            return;

        if (connected) {
            this._shellBanner.revealed = false;
            return;
        }

        const detail = errorMessage ? ` (${errorMessage})` : '';
        this._shellBanner.title = `GNOME Shell D-Bus unavailable${detail}`;
        this._shellBanner.revealed = true;
    }

    _updateGlobalDisabledBanner() {
        if (!this._globalDisabledBanner)
            return;
        this._globalDisabledBanner.revealed =
            this._userExtMonitor.isAvailable && this._userExtMonitor.isDisabled;
    }

    _toast(message, timeout = 3) {
        if (!this._toastOverlay)
            return;
        this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout}));
    }

    _handleActionError(action, err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            return;

        const message = err?.message || String(err);
        console.error(`[Nomon Manager] Failed to ${action}:`, err);

        if (this._tracker.disposed)
            return;

        this._toast(`Failed to ${action}: ${message}`);
        if (!this._shell.isConnected)
            this._updateConnectionBanner(false, this._shell.lastError || message);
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

    _setButtonLoading(button, loading, loadingLabel = null) {
        if (!button)
            return;

        if (!loading) {
            const saved = this._buttonState.get(button);
            this._buttonState.delete(button);

            if (!this._isWidgetAttached(button))
                return;

            try {
                if (saved) {
                    if (saved.iconName)
                        button.set_icon_name(saved.iconName);
                    else if (saved.label !== null && saved.label !== undefined)
                        button.set_label(saved.label);
                }
                button.sensitive = true;
            } catch (err) {
                console.warn('[Nomon Manager] Skipping button restore for detached widget:', err);
            }
            return;
        }

        if (!this._isWidgetAttached(button))
            return;

        try {
            if (!this._buttonState.has(button)) {
                this._buttonState.set(button, {
                    label: button.label,
                    iconName: button.icon_name,
                });
            }

            button.sensitive = false;

            const spinner = new Gtk.Spinner({spinning: true});
            if (loadingLabel) {
                const box = new Gtk.Box({
                    orientation: Gtk.Orientation.HORIZONTAL,
                    spacing: 6,
                    halign: Gtk.Align.CENTER,
                });
                box.append(spinner);
                box.append(new Gtk.Label({label: loadingLabel}));
                button.set_child(box);
            } else {
                button.set_child(spinner);
            }
        } catch (err) {
            this._buttonState.delete(button);
            console.warn('[Nomon Manager] Failed to set button loading state:', err);
        }
    }

    async _withButtonLoading(button, fn, loadingLabel = null) {
        this._setButtonLoading(button, true, loadingLabel);
        try {
            return await fn();
        } finally {
            if (this._isWidgetAttached(button))
                this._setButtonLoading(button, false);
            else if (button)
                this._buttonState.delete(button);
        }
    }

    async _refreshWithLoading() {
        await this._withButtonLoading(this._refreshBtn, async () => {
            if (!this._shell.isConnected)
                await this._shell.connect();
            await this._refresh();
        });
    }

    async _scanRepoExtensions(cancellable = null) {
        const extRoot = GLib.build_filenamev([this._rootDir, 'extensions']);
        const dir = Gio.File.new_for_path(extRoot);

        let enumerator;
        try {
            enumerator = await dir.enumerate_children_async(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return [];
            throw err;
        }

        const slugs = [];
        try {
            for (;;) {
                const infos = await enumerator.next_files_async(
                    64,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (infos.length === 0)
                    break;
                for (const info of infos) {
                    if (info.get_file_type() === Gio.FileType.DIRECTORY)
                        slugs.push(info.get_name());
                }
            }
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }

        const results = [];
        for (const slug of slugs) {
            const metaPath = GLib.build_filenamev([extRoot, slug, 'metadata.json']);
            let raw;
            try {
                raw = await readTextFile(metaPath, cancellable);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    continue;
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw err;
                console.error(`[Nomon Manager] Failed to read metadata.json (${slug}):`, err);
                continue;
            }

            try {
                const meta = JSON.parse(raw);
                const installedDir = GLib.build_filenamev([INSTALL_BASE, meta.uuid]);
                const installedOnDisk = await isDirectoryAsync(installedDir, cancellable);
                results.push({slug, meta, installedOnDisk});
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw err;
                console.error(`[Nomon Manager] Failed to parse metadata.json (${slug}):`, err);
            }
        }

        return results;
    }

    async _refresh() {
        if (this._tracker.disposed)
            return;

        const seq = ++this._refreshSeq;
        this._disposeRefreshScope();

        const refreshScope = this._tracker.createScope();
        this._refreshScope = refreshScope;
        const cancellable = refreshScope.createCancellable();

        try {
            let repoExts = [];
            try {
                repoExts = await this._scanRepoExtensions(cancellable);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.error('[Nomon Manager] Failed to scan repository extensions:', err);
                if (seq === this._refreshSeq && !refreshScope.disposed && !this._tracker.disposed)
                    this._toast(`Failed to scan extensions: ${err.message}`);
            }

            if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                return;

            let shellExts = {};
            if (this._shell.isConnected) {
                try {
                    shellExts = await this._shell.listExtensions(cancellable);
                    if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                        return;
                    this._updateConnectionBanner(true);
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                        return;
                    this._updateConnectionBanner(false, err.message);
                }
            } else {
                this._updateConnectionBanner(false, this._shell.lastError);
            }

            if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                return;

            this._updateGlobalDisabledBanner();

            this._extensions = mergeAndSortExtensions({
                repoExtensions: repoExts,
                shellExtensions: shellExts,
                shellConnected: this._shell.isConnected,
                userExtensionsDisabled: this._userExtMonitor.isDisabled,
            });

            const hasRepoExts = this._extensions.some(ext => ext.inRepo);
            if (this._installAllBtn)
                this._installAllBtn.visible = hasRepoExts;

            if (
                !this._selectedUuid ||
                !this._extensions.some(ext => ext.uuid === this._selectedUuid)
            ) {
                this._selectedUuid = this._extensions[0]?.uuid ?? null;
            }

            this._renderSidebarList();
            this._renderDetailView();
        } finally {
            refreshScope.dispose();
            if (this._refreshScope === refreshScope)
                this._refreshScope = null;
        }
    }

    _getSelectedExtension() {
        if (!this._selectedUuid)
            return null;
        return this._extensions.find(ext => ext.uuid === this._selectedUuid) ?? null;
    }

    _renderSidebarList() {
        this._disposeRowsScope();
        this._rowsScope = this._tracker.createScope();
        this._rowsByUuid.clear();

        this._syncingSidebarSelection = true;
        try {
            let child = this._sidebarList.get_first_child();
            while (child) {
                const next = child.get_next_sibling();
                this._sidebarList.remove(child);
                child = next;
            }

            for (const ext of this._extensions) {
                const row = this._createSidebarRow(ext);
                this._sidebarList.append(row);
                this._rowsByUuid.set(ext.uuid, row);
            }

            const selectedRow = this._selectedUuid ? this._rowsByUuid.get(this._selectedUuid) : null;
            if (selectedRow)
                this._sidebarList.select_row(selectedRow);
        } finally {
            this._syncingSidebarSelection = false;
        }
    }

    _createSidebarRow(ext) {
        const row = new Gtk.ListBoxRow({
            css_classes: ['nomon-manager-sidebar-row'],
        });
        row._nomonUuid = ext.uuid;

        const container = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            valign: Gtk.Align.CENTER,
        });

        const infoCol = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            hexpand: true,
        });

        const topLine = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
        });

        const nameLabel = new Gtk.Label({
            label: ext.name,
            xalign: 0,
            ellipsize: 3, // Pango.EllipsizeMode.END
            css_classes: ['nomon-manager-sidebar-title'],
        });
        topLine.append(nameLabel);

        if (ext.version) {
            const verLabel = new Gtk.Label({
                label: ext.version,
                css_classes: ['nomon-manager-sidebar-version'],
                valign: Gtk.Align.CENTER,
            });
            topLine.append(verLabel);
        }
        infoCol.append(topLine);

        const badgeRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
        });
        const pill = new Gtk.Label({
            label: ext.status.label,
            halign: Gtk.Align.START,
        });
        applyPillStyle(pill, ext.status.badgeCssClass);
        badgeRow.append(pill);
        infoCol.append(badgeRow);

        container.append(infoCol);

        const quickToggle = new Gtk.Switch({
            active: ext.status.isActive,
            state: ext.status.isActive,
            sensitive: ext.status.canToggle,
            valign: Gtk.Align.CENTER,
        });

        let suppressToggle = false;
        this._rowsScope.connect(quickToggle, 'state-set', (sw, desired) => {
            if (suppressToggle)
                return false;

            sw.sensitive = false;
            this._setExtensionEnabled(ext, desired)
                .then(async () => {
                    if (this._isWidgetAttached(sw)) {
                        suppressToggle = true;
                        sw.set_state(desired);
                        suppressToggle = false;
                    }
                    await this._refresh();
                })
                .catch(err => {
                    if (this._isWidgetAttached(sw)) {
                        suppressToggle = true;
                        sw.set_active(!desired);
                        sw.set_state(!desired);
                        suppressToggle = false;
                    }
                    this._handleActionError(
                        `${desired ? 'enable' : 'disable'} ${ext.name}`,
                        err
                    );
                })
                .finally(() => {
                    if (this._isWidgetAttached(sw))
                        sw.sensitive = ext.status.canToggle;
                });

            return true;
        });

        container.append(quickToggle);
        row.set_child(container);
        return row;
    }

    _renderDetailView() {
        const ext = this._getSelectedExtension();
        if (!ext) {
            this._contentNavPage.title = 'Extension Details';
            this._contentStack.set_visible_child_name('empty');
            return;
        }

        this._contentNavPage.title = ext.name;
        this._contentStack.set_visible_child_name('detail');

        // 1. Update Cairo desktop preview
        this._previewCard.setExtension(ext);

        // 2. Update hero metadata
        this._detailNameLabel.set_label(ext.name);
        this._detailUuidLabel.set_label(ext.uuid);
        this._detailDescLabel.set_label(ext.description);

        if (ext.version) {
            this._detailVersionLabel.set_label(ext.version);
            this._detailVersionLabel.visible = true;
        } else {
            this._detailVersionLabel.visible = false;
        }

        this._detailStatusPill.set_label(ext.status.label);
        applyPillStyle(this._detailStatusPill, ext.status.badgeCssClass);

        if (ext.status.errorMessage || ext.status.kind === STATUS_KIND.ERROR) {
            this._detailErrorLabel.set_label(
                ext.status.errorMessage || 'GNOME Shell reported an error loading this extension.'
            );
            this._detailErrorBox.visible = true;
        } else {
            this._detailErrorBox.visible = false;
        }

        // 3. Sync Enable / Disable switch without triggering feedback loop
        this._syncingDetailSwitch = true;
        try {
            this._detailEnableRow.active = ext.status.isActive;
            this._detailEnableRow.sensitive = ext.status.canToggle;
            if (!this._shell.isConnected)
                this._detailEnableRow.subtitle = 'Unavailable while GNOME Shell D-Bus is offline';
            else if (!ext.status.isLoadedInShell)
                this._detailEnableRow.subtitle = ext.installedOnDisk
                    ? 'Restart GNOME Shell to load this extension'
                    : 'Install this extension before enabling';
            else if (ext.status.kind === STATUS_KIND.OUT_OF_DATE)
                this._detailEnableRow.subtitle = 'Incompatible with the running GNOME Shell version';
            else if (this._userExtMonitor.isDisabled)
                this._detailEnableRow.subtitle = 'User extensions are globally disabled in GNOME Shell';
            else
                this._detailEnableRow.subtitle = 'Toggle this extension directly through GNOME Shell';
        } finally {
            this._syncingDetailSwitch = false;
        }

        // 4. Sync Preferences row
        this._detailPrefsRow.subtitle = ext.status.prefsSubtitle;
        this._detailPrefsRow.sensitive = ext.status.canOpenPrefs;
        this._detailPrefsRow.activatable = ext.status.canOpenPrefs;
        this._detailPrefsBtn.sensitive = ext.status.canOpenPrefs;

        // 5. Sync Repository Actions
        this._repoGroup.visible = ext.inRepo;
        if (ext.inRepo) {
            this._installRow.title = ext.installedOnDisk ? 'Rebuild & Update' : 'Build & Install';
            this._installBtn.set_label(ext.installedOnDisk ? 'Update' : 'Install');
            this._uninstallRow.visible = ext.installedOnDisk;
        }
    }

    async _setExtensionEnabled(ext, desired) {
        const ok = desired
            ? await this._shell.enableExtension(ext.uuid)
            : await this._shell.disableExtension(ext.uuid);

        if (!ok)
            throw new Error('GNOME Shell rejected the state change.');
    }

    _handleDetailSwitchToggle(row, ext, desired) {
        row.sensitive = false;
        this._setExtensionEnabled(ext, desired)
            .then(async () => {
                await this._refresh();
            })
            .catch(err => {
                if (this._isWidgetAttached(row)) {
                    this._syncingDetailSwitch = true;
                    row.active = !desired;
                    this._syncingDetailSwitch = false;
                }
                this._handleActionError(
                    `${desired ? 'enable' : 'disable'} ${ext.name}`,
                    err
                );
            })
            .finally(() => {
                if (this._isWidgetAttached(row)) {
                    const current = this._getSelectedExtension();
                    row.sensitive = Boolean(current?.status.canToggle);
                }
            });
    }

    _confirmUninstall(displayName, uuid) {
        return new Promise(resolve => {
            const heading = `Uninstall "${displayName}"?`;
            const body =
                `This will remove ${uuid} from your local GNOME Shell extensions directory. ` +
                'Source files in this repository will not be deleted.';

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

    _showCheckFailureDialog(output) {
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

    async _handleInstallClick(button, ext) {
        await this._withButtonLoading(
            button,
            async () => {
                const res = await execCommand(
                    [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--install', ext.slug],
                    {cwd: this._rootDir}
                );
                this._toast(res.ok ? `Installed ${ext.name}` : `Install failed: ${res.stderr.trim()}`);
                await this._refresh();
            },
            ext.installedOnDisk ? 'Updating…' : 'Installing…'
        );
    }

    async _handleOpenPrefsClick(button, uuid, displayName) {
        await this._withButtonLoading(button, async () => {
            try {
                await this._shell.openPrefs(uuid);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.error(`[Nomon Manager] Failed to open preferences (${uuid}):`, err);
                this._toast(`Failed to open preferences for ${displayName}: ${err.message}`);
            }
        });
    }

    async _handleUninstallClick(button, ext) {
        const confirmed = await this._confirmUninstall(ext.name, ext.uuid);
        if (!confirmed)
            return;

        await this._withButtonLoading(button, async () => {
            if (ext.status.isActive && this._shell.isConnected) {
                try {
                    await this._shell.disableExtension(ext.uuid);
                } catch {
                    // Still remove from disk if disable fails
                }
            }
            const res = await execCommand(
                [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--uninstall', ext.slug],
                {cwd: this._rootDir}
            );
            this._toast(res.ok ? `Uninstalled ${ext.name}` : `Uninstall failed: ${res.stderr.trim()}`);
            await this._refresh();
        });
    }

    async _runInstallAll() {
        await this._withButtonLoading(
            this._installAllBtn,
            async () => {
                const res = await execCommand(
                    [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--install'],
                    {cwd: this._rootDir}
                );
                this._toast(res.ok ? 'All extensions installed' : `Error: ${res.stderr.trim()}`);
                await this._refresh();
            },
            'Installing…'
        );
    }

    async _runCheck() {
        await this._withButtonLoading(this._checkBtn, async () => {
            const res = await execCommand(
                [GLib.build_filenamev([this._rootDir, 'scripts', 'check.sh'])],
                {cwd: this._rootDir}
            );
            if (res.ok) {
                this._toast('All quality checks passed!');
            } else {
                const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
                console.error(combined);
                this._toast('Quality checks failed — see details dialog');
                this._showCheckFailureDialog(combined);
            }
        });
    }
}

if (System.programInvocationName?.endsWith('manager.js')) {
    const rootDir = ARGV[0] || GLib.get_current_dir();
    const app = new NomonManagerApp(rootDir);
    app.run();
}
