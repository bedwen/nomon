#!/usr/bin/env gjs -m
/**
 * tools/manager.js
 *
 * Native GTK 4 + Libadwaita extension manager with zero 3rd-party dependencies.
 * Scans extensions in this repository and communicates with GNOME Shell over
 * D-Bus to build, install, enable/disable, configure, and uninstall extensions.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {execCommand, readTextFile} from '../shared/async.js';

const SHELL_BUS_NAME = 'org.gnome.Shell.Extensions';
const SHELL_OBJECT_PATH = '/org/gnome/Shell/Extensions';
const SHELL_INTERFACE = 'org.gnome.Shell.Extensions';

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

class ShellDbusClient {
    constructor() {
        this._proxy = null;
        this._signalId = 0;
    }

    init(onStateChanged) {
        try {
            this._proxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                SHELL_BUS_NAME,
                SHELL_OBJECT_PATH,
                SHELL_INTERFACE,
                null
            );

            if (onStateChanged) {
                this._signalId = this._proxy.connect('g-signal', (_p, _sender, signalName) => {
                    if (signalName === 'ExtensionStateChanged')
                        onStateChanged();
                });
            }
        } catch (err) {
            console.warn('[Nomon UI] Could not connect to GNOME Shell D-Bus:', err.message);
            this._proxy = null;
        }
    }

    listExtensions() {
        if (!this._proxy)
            return {};
        try {
            const res = this._proxy.call_sync(
                'ListExtensions',
                null,
                Gio.DBusCallFlags.NONE,
                3000,
                null
            );
            return res.deepUnpack()[0] ?? {};
        } catch {
            return {};
        }
    }

    enableExtension(uuid) {
        if (!this._proxy)
            return false;
        const res = this._proxy.call_sync(
            'EnableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            3000,
            null
        );
        return Boolean(res.deepUnpack()[0]);
    }

    disableExtension(uuid) {
        if (!this._proxy)
            return false;
        const res = this._proxy.call_sync(
            'DisableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            3000,
            null
        );
        return Boolean(res.deepUnpack()[0]);
    }

    openPrefs(uuid) {
        if (!this._proxy)
            return;
        this._proxy.call_sync(
            'OpenExtensionPrefs',
            new GLib.Variant('(ssa{sv})', [uuid, '', {}]),
            Gio.DBusCallFlags.NONE,
            3000,
            null
        );
    }

    dispose() {
        if (this._proxy && this._signalId) {
            this._proxy.disconnect(this._signalId);
            this._signalId = 0;
        }
        this._proxy = null;
    }
}

class NomonManagerApp {
    constructor(rootDir) {
        this._rootDir = rootDir;
        this._shell = new ShellDbusClient();
        this._rows = [];
        this._app = new Adw.Application({
            application_id: 'local.nomon.Manager',
            flags: Gio.ApplicationFlags.NON_UNIQUE,
        });

        this._app.connect('activate', () => this._onActivate());
        this._app.connect('shutdown', () => this._shell.dispose());
    }

    run() {
        return this._app.run([]);
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            return;
        }

        this._shell.init(() => this._refresh().catch(console.error));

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

        const installAllBtn = new Gtk.Button({
            label: 'Install All',
            css_classes: ['suggested-action'],
        });
        installAllBtn.connect('clicked', () => this._runInstallAll());
        header.pack_start(installAllBtn);

        const checkBtn = new Gtk.Button({
            icon_name: 'object-select-symbolic',
            tooltip_text: 'Run quality and compatibility checks (make check)',
        });
        checkBtn.connect('clicked', () => this._runCheck());
        header.pack_end(checkBtn);

        const refreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Refresh',
        });
        refreshBtn.connect('clicked', () => this._refresh().catch(console.error));
        header.pack_end(refreshBtn);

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
        this._refresh().catch(console.error);
    }

    _toast(message) {
        this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout: 3}));
    }

    async _scanRepoExtensions() {
        const extRoot = GLib.build_filenamev([this._rootDir, 'extensions']);
        const dir = Gio.File.new_for_path(extRoot);
        if (!dir.query_exists(null))
            return [];

        const results = [];
        const enumerator = dir.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NONE,
            null
        );

        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                continue;

            const slug = info.get_name();
            const metaPath = GLib.build_filenamev([extRoot, slug, 'metadata.json']);
            if (!GLib.file_test(metaPath, GLib.FileTest.EXISTS))
                continue;

            try {
                const raw = await readTextFile(metaPath);
                const meta = JSON.parse(raw);
                const installedDir = GLib.build_filenamev([INSTALL_BASE, meta.uuid]);
                results.push({
                    slug,
                    meta,
                    installedOnDisk: GLib.file_test(installedDir, GLib.FileTest.IS_DIR),
                });
            } catch (err) {
                console.error(`[Nomon UI] Failed to read metadata.json (${slug}):`, err);
            }
        }
        enumerator.close(null);

        results.sort((a, b) => a.slug.localeCompare(b.slug));
        return results;
    }

    async _refresh() {
        for (const row of this._rows)
            this._group.remove(row);
        this._rows = [];

        const repoExts = await this._scanRepoExtensions();
        const shellExts = this._shell.listExtensions();

        this._emptyStatus.visible = repoExts.length === 0;

        for (const item of repoExts) {
            const shellInfo = shellExts[item.meta.uuid] ?? null;
            const row = this._createExtensionRow(item, shellInfo);
            this._group.add(row);
            this._rows.push(row);
        }
    }

    _formatStatus(installedOnDisk, shellInfo) {
        if (!installedOnDisk && !shellInfo)
            return 'Not installed';
        if (installedOnDisk && !shellInfo)
            return 'Installed (restart session to load)';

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

    _createExtensionRow(item, shellInfo) {
        const {slug, meta, installedOnDisk} = item;
        const statusText = this._formatStatus(installedOnDisk, shellInfo);
        const state = shellInfo ? (shellInfo.state?.unpack?.() ?? shellInfo.state) : null;
        const isActive = state === EXT_STATE.ACTIVE;
        const hasPrefs = Boolean(shellInfo?.hasPrefs?.unpack?.() ?? shellInfo?.hasPrefs);

        const row = new Adw.ActionRow({
            title: meta.name || slug,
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
        installBtn.connect('clicked', async () => {
            installBtn.sensitive = false;
            const res = await execCommand(
                [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--install', slug],
                {cwd: this._rootDir}
            );
            installBtn.sensitive = true;
            this._toast(res.ok ? `Installed ${meta.name}` : `Install failed: ${res.stderr.trim()}`);
            await this._refresh();
        });
        controls.append(installBtn);

        if (hasPrefs) {
            const prefsBtn = new Gtk.Button({
                icon_name: 'preferences-system-symbolic',
                tooltip_text: 'Open extension preferences',
            });
            prefsBtn.connect('clicked', () => {
                try {
                    this._shell.openPrefs(meta.uuid);
                } catch (err) {
                    this._toast(`Failed to open preferences: ${err.message}`);
                }
            });
            controls.append(prefsBtn);
        }

        if (installedOnDisk) {
            const removeBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                tooltip_text: 'Uninstall extension',
            });
            removeBtn.connect('clicked', async () => {
                if (isActive) {
                    try {
                        this._shell.disableExtension(meta.uuid);
                    } catch {
                        // Still remove from disk if disable fails
                    }
                }
                const res = await execCommand(
                    [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--uninstall', slug],
                    {cwd: this._rootDir}
                );
                this._toast(res.ok ? `Uninstalled ${meta.name}` : `Uninstall failed: ${res.stderr.trim()}`);
                await this._refresh();
            });
            controls.append(removeBtn);
        }

        const toggle = new Gtk.Switch({
            active: isActive,
            sensitive: Boolean(shellInfo),
            valign: Gtk.Align.CENTER,
        });
        toggle.connect('state-set', (_sw, desired) => {
            try {
                if (desired)
                    this._shell.enableExtension(meta.uuid);
                else
                    this._shell.disableExtension(meta.uuid);
            } catch (err) {
                this._toast(`Failed to toggle state: ${err.message}`);
            }
            return false;
        });
        controls.append(toggle);

        row.add_suffix(controls);
        return row;
    }

    async _runInstallAll() {
        const res = await execCommand(
            [GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']), '--install'],
            {cwd: this._rootDir}
        );
        this._toast(res.ok ? 'All extensions installed' : `Error: ${res.stderr.trim()}`);
        await this._refresh();
    }

    async _runCheck() {
        const res = await execCommand(
            [GLib.build_filenamev([this._rootDir, 'scripts', 'check.sh'])],
            {cwd: this._rootDir}
        );
        this._toast(res.ok ? 'All quality checks passed!' : 'Checks failed (see terminal output)');
        if (!res.ok)
            console.error(res.stdout, res.stderr);
    }
}

const rootDir = ARGV[0] || GLib.get_current_dir();
const app = new NomonManagerApp(rootDir);
app.run();
