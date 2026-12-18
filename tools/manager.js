#!/usr/bin/env gjs -m
/**
 * tools/manager.js
 *
 * Native GTK 4 + Libadwaita extension manager with zero 3rd-party dependencies.
 * Scans extensions in this repository and communicates asynchronously with
 * GNOME Shell over D-Bus to build, install, enable/disable, configure, and
 * uninstall extensions without blocking the UI thread.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {execCommand, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';

Gio._promisify(Gio.DBusProxy.prototype, 'call', 'call_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

const SHELL_BUS_NAME = 'org.gnome.Shell.Extensions';
const SHELL_OBJECT_PATH = '/org/gnome/Shell/Extensions';
const SHELL_INTERFACE = 'org.gnome.Shell.Extensions';
const DBUS_TIMEOUT_MS = 5000;

const EXT_STATE = {
    ACTIVE: 1,
    INACTIVE: 2,
    ERROR: 3,
    OUT_OF_DATE: 4,
    DOWNLOADING: 5,
    INITIALIZED: 6,
    DEACTIVATING: 7,
    ACTIVATING: 8,
    UNINSTALLED: 99,
};

const INSTALL_BASE = GLib.build_filenamev([
    GLib.get_user_data_dir(),
    'gnome-shell',
    'extensions',
]);

/**
 * Creates a Gio.DBusProxy asynchronously without blocking the GTK main loop.
 */
function createBusProxyAsync(busType, flags, busName, objectPath, ifaceName, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.DBusProxy.new_for_bus(
            busType,
            flags,
            null,
            busName,
            objectPath,
            ifaceName,
            cancellable,
            (_source, res) => {
                try {
                    resolve(Gio.DBusProxy.new_for_bus_finish(res));
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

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
 * Single responsibility: asynchronous D-Bus client for org.gnome.Shell.Extensions.
 */
class ShellDbusClient {
    constructor(tracker) {
        this._tracker = tracker;
        this._proxyScope = null;
        this._proxy = null;
        this._lastError = null;
        this._onStateChanged = null;
        this._onConnectionChanged = null;
    }

    get isConnected() {
        return Boolean(this._proxy && this._proxy.g_name_owner);
    }

    get lastError() {
        return this._lastError;
    }

    async connect({onStateChanged = null, onConnectionChanged = null} = {}) {
        this._onStateChanged = onStateChanged ?? this._onStateChanged;
        this._onConnectionChanged = onConnectionChanged ?? this._onConnectionChanged;

        this._resetProxy();
        this._proxyScope = this._tracker.createScope();
        const cancellable = this._proxyScope.createCancellable();

        try {
            const proxy = await createBusProxyAsync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.DO_NOT_AUTO_START,
                SHELL_BUS_NAME,
                SHELL_OBJECT_PATH,
                SHELL_INTERFACE,
                cancellable
            );

            if (this._proxyScope.disposed)
                return false;

            this._proxy = proxy;

            this._proxyScope.connect(this._proxy, 'g-signal', (_p, _sender, signalName) => {
                if (signalName === 'ExtensionStateChanged')
                    this._onStateChanged?.();
            });

            this._proxyScope.connect(this._proxy, 'notify::g-name-owner', () => {
                if (this.isConnected)
                    this._lastError = null;
                else
                    this._lastError = 'GNOME Shell D-Bus service is not running.';
                this._onConnectionChanged?.(this.isConnected, this._lastError);
            });

            if (this.isConnected)
                this._lastError = null;
            else
                this._lastError = 'GNOME Shell D-Bus service is not running.';

            this._onConnectionChanged?.(this.isConnected, this._lastError);
            return this.isConnected;
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return false;

            this._proxy = null;
            this._lastError = err.message || 'Unable to connect to GNOME Shell D-Bus.';
            console.warn('[Nomon UI] Could not connect to GNOME Shell D-Bus:', this._lastError);
            this._onConnectionChanged?.(false, this._lastError);
            return false;
        }
    }

    async listExtensions(cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        try {
            const res = await this._proxy.call(
                'ListExtensions',
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_TIMEOUT_MS,
                cancellable
            );
            this._lastError = null;
            return res.deepUnpack()[0] ?? {};
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._lastError = err.message || 'Failed to query GNOME Shell extensions.';
            throw err;
        }
    }

    async enableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'EnableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async disableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'DisableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async openPrefs(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        await this._proxy.call(
            'OpenExtensionPrefs',
            new GLib.Variant('(ssa{sv})', [uuid, '', {}]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
    }

    _resetProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._proxy = null;
    }

    dispose() {
        this._resetProxy();
    }
}

/**
 * Single responsibility: GTK 4 + Libadwaita extension management UI.
 */
class NomonManagerApp {
    constructor(rootDir) {
        this._rootDir = rootDir;
        this._tracker = new ResourceTracker();
        this._shell = new ShellDbusClient(this._tracker);
        this._rows = [];
        this._refreshSeq = 0;
        this._refreshScope = null;
        this._buttonState = new WeakMap();

        this._app = new Adw.Application({
            application_id: 'local.nomon.Manager',
            flags: Gio.ApplicationFlags.NON_UNIQUE,
        });

        this._tracker.connect(this._app, 'activate', () => this._onActivate());
        this._tracker.connect(this._app, 'shutdown', () => this._onShutdown());
    }

    run() {
        return this._app.run([]);
    }

    _disposeRefreshScope() {
        this._refreshScope?.dispose();
        this._refreshScope = null;
    }

    _onShutdown() {
        this._disposeRefreshScope();
        this._shell.dispose();
        this._tracker.dispose();
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            return;
        }

        this._window = new Adw.ApplicationWindow({
            application: this._app,
            title: 'Nomon Manager',
            default_width: 720,
            default_height: 540,
        });

        this._toastOverlay = new Adw.ToastOverlay();
        this._window.set_content(this._toastOverlay);

        const toolbarView = new Adw.ToolbarView();
        this._toastOverlay.set_child(toolbarView);

        const header = new Adw.HeaderBar();
        toolbarView.add_top_bar(header);

        this._banner = new Adw.Banner({
            title: 'GNOME Shell is unavailable — enable/disable and preferences are disabled.',
            button_label: 'Retry',
            revealed: false,
        });
        this._tracker.connect(this._banner, 'button-clicked', () => {
            this._reconnectAndRefresh().catch(err =>
                this._handleActionError('reconnect to GNOME Shell', err));
        });
        toolbarView.add_top_bar(this._banner);

        this._installAllBtn = new Gtk.Button({
            label: 'Install All',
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
            tooltip_text: 'Refresh',
        });
        this._tracker.connect(this._refreshBtn, 'clicked', () => {
            this._refreshWithLoading().catch(err =>
                this._handleActionError('refresh extensions', err));
        });
        header.pack_end(this._refreshBtn);

        this._page = new Adw.PreferencesPage();
        toolbarView.set_content(this._page);

        this._group = new Adw.PreferencesGroup({
            title: 'Repository Extensions',
            description: `Source directory: ${this._rootDir}/extensions`,
        });
        this._page.add(this._group);

        this._emptyStatus = new Adw.StatusPage({
            icon_name: 'application-x-addon-symbolic',
            title: 'No extensions yet',
            description: 'Run "make new NAME=sample" in your terminal to scaffold your first extension.',
            visible: false,
        });
        this._group.add(this._emptyStatus);

        this._window.present();
        this._initializeConnection().catch(err =>
            this._handleActionError('initialize GNOME Shell connection', err));
    }

    async _initializeConnection() {
        await this._shell.connect({
            onStateChanged: () => this._refresh().catch(err =>
                this._handleActionError('refresh extensions', err)),
            onConnectionChanged: (connected, errorMessage) => {
                this._updateConnectionBanner(connected, errorMessage);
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
        if (!this._banner)
            return;

        if (connected) {
            this._banner.revealed = false;
            return;
        }

        const detail = errorMessage ? ` (${errorMessage})` : '';
        this._banner.title = `GNOME Shell is unavailable${detail}`;
        this._banner.revealed = true;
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
        console.error(`[Nomon UI] Failed to ${action}:`, err);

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
                console.warn('[Nomon UI] Skipping button restore for detached widget:', err);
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
            console.warn('[Nomon UI] Failed to set button loading state:', err);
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
                console.error(`[Nomon UI] Failed to read metadata.json (${slug}):`, err);
                continue;
            }

            try {
                const meta = JSON.parse(raw);
                const installedDir = GLib.build_filenamev([INSTALL_BASE, meta.uuid]);
                const installedOnDisk = await isDirectoryAsync(installedDir, cancellable);
                results.push({
                    slug,
                    meta,
                    installedOnDisk,
                });
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw err;
                console.error(`[Nomon UI] Failed to parse metadata.json (${slug}):`, err);
            }
        }

        results.sort((a, b) => a.slug.localeCompare(b.slug));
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
                console.error('[Nomon UI] Failed to scan repository extensions:', err);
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

            for (const row of this._rows)
                this._group.remove(row);
            this._rows = [];

            this._emptyStatus.visible = repoExts.length === 0;

            for (const item of repoExts) {
                const shellInfo = shellExts[item.meta.uuid] ?? null;
                const row = this._createExtensionRow(item, shellInfo);
                this._group.add(row);
                this._rows.push(row);
            }
        } finally {
            refreshScope.dispose();
            if (this._refreshScope === refreshScope)
                this._refreshScope = null;
        }
    }

    _formatStatus(installedOnDisk, shellInfo) {
        if (!installedOnDisk && !shellInfo)
            return 'Not installed';
        if (installedOnDisk && !shellInfo) {
            return this._shell.isConnected
                ? 'Installed (restart session to load)'
                : 'Installed on disk (GNOME Shell unavailable)';
        }

        const state = shellInfo.state?.unpack?.() ?? shellInfo.state;
        const error = shellInfo.error?.unpack?.() ?? shellInfo.error ?? '';

        switch (state) {
        case EXT_STATE.ACTIVE:
            return 'Enabled';
        case EXT_STATE.INACTIVE:
        case EXT_STATE.INITIALIZED:
            return 'Disabled';
        case EXT_STATE.ERROR:
            return error ? `Error: ${error}` : 'Error';
        case EXT_STATE.OUT_OF_DATE:
            return 'Incompatible GNOME Shell version';
        default:
            return 'Installed';
        }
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

    _createExtensionRow(item, shellInfo) {
        const {slug, meta, installedOnDisk} = item;
        const displayName = meta.name || slug;
        const statusText = this._formatStatus(installedOnDisk, shellInfo);
        const state = shellInfo ? (shellInfo.state?.unpack?.() ?? shellInfo.state) : null;
        const isActive = state === EXT_STATE.ACTIVE;
        const hasPrefs = Boolean(shellInfo?.hasPrefs?.unpack?.() ?? shellInfo?.hasPrefs);

        const row = new Adw.ActionRow({
            title: displayName,
            subtitle: `${meta.uuid} • ${statusText}`,
        });

        const controls = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const installBtn = new Gtk.Button({
            label: installedOnDisk ? 'Update' : 'Install',
        });
        installBtn.connect('clicked', () => {
            this._handleInstallClick(installBtn, slug, displayName, installedOnDisk).catch(err =>
                this._handleActionError(
                    `${installedOnDisk ? 'update' : 'install'} ${displayName}`,
                    err
                ));
        });
        controls.append(installBtn);

        if (hasPrefs && this._shell.isConnected) {
            const prefsBtn = new Gtk.Button({
                icon_name: 'preferences-system-symbolic',
                tooltip_text: 'Open extension preferences',
            });
            prefsBtn.connect('clicked', () => {
                this._handleOpenPrefsClick(prefsBtn, meta.uuid).catch(err =>
                    this._handleActionError(`open preferences for ${displayName}`, err));
            });
            controls.append(prefsBtn);
        }

        if (installedOnDisk) {
            const removeBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                tooltip_text: 'Uninstall extension',
            });
            removeBtn.connect('clicked', () => {
                this._handleUninstallClick(
                    removeBtn,
                    slug,
                    displayName,
                    meta.uuid,
                    isActive
                ).catch(err =>
                    this._handleActionError(`uninstall ${displayName}`, err));
            });
            controls.append(removeBtn);
        }

        const toggle = new Gtk.Switch({
            active: isActive,
            state: isActive,
            sensitive: this._shell.isConnected && Boolean(shellInfo),
            valign: Gtk.Align.CENTER,
        });

        let suppressToggle = false;
        toggle.connect('state-set', (sw, desired) => {
            if (suppressToggle)
                return false;

            sw.sensitive = false;
            const action = desired
                ? this._shell.enableExtension(meta.uuid)
                : this._shell.disableExtension(meta.uuid);

            action
                .then(async ok => {
                    if (ok) {
                        if (this._isWidgetAttached(sw)) {
                            suppressToggle = true;
                            sw.set_state(desired);
                            suppressToggle = false;
                        }
                        await this._refresh();
                    } else {
                        throw new Error('GNOME Shell rejected the state change.');
                    }
                })
                .catch(err => {
                    if (this._isWidgetAttached(sw)) {
                        suppressToggle = true;
                        sw.set_active(!desired);
                        sw.set_state(!desired);
                        suppressToggle = false;
                    }
                    this._handleActionError(
                        `${desired ? 'enable' : 'disable'} ${displayName}`,
                        err
                    );
                })
                .finally(() => {
                    if (this._isWidgetAttached(sw))
                        sw.sensitive = this._shell.isConnected && Boolean(shellInfo);
                });

            // Return true so GTK waits for sw.set_state(...) after the async D-Bus call finishes.
            return true;
        });
        controls.append(toggle);

        row.add_suffix(controls);
        return row;
    }

    async _handleInstallClick(button, slug, displayName, installedOnDisk) {
        await this._withButtonLoading(
            button,
            async () => {
                const res = await execCommand(
                    [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--install', slug],
                    {cwd: this._rootDir}
                );
                this._toast(res.ok ? `Installed ${displayName}` : `Install failed: ${res.stderr.trim()}`);
                await this._refresh();
            },
            installedOnDisk ? 'Updating…' : 'Installing…'
        );
    }

    async _handleOpenPrefsClick(button, uuid) {
        await this._withButtonLoading(button, async () => {
            try {
                await this._shell.openPrefs(uuid);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.error(`[Nomon UI] Failed to open preferences (${uuid}):`, err);
                this._toast(`Failed to open preferences: ${err.message}`);
            }
        });
    }

    async _handleUninstallClick(button, slug, displayName, uuid, isActive) {
        const confirmed = await this._confirmUninstall(displayName, uuid);
        if (!confirmed)
            return;

        await this._withButtonLoading(button, async () => {
            if (isActive && this._shell.isConnected) {
                try {
                    await this._shell.disableExtension(uuid);
                } catch {
                    // Still remove from disk if disable fails
                }
            }
            const res = await execCommand(
                [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--uninstall', slug],
                {cwd: this._rootDir}
            );
            this._toast(res.ok ? `Uninstalled ${displayName}` : `Uninstall failed: ${res.stderr.trim()}`);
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

const rootDir = ARGV[0] || GLib.get_current_dir();
const app = new NomonManagerApp(rootDir);
app.run();
