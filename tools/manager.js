#!/usr/bin/env -S gjs -m
/**
 * tools/manager.js
 *
 * Native GTK 4 + Libadwaita Nomon Manager entrypoint with zero 3rd-party dependencies.
 * Orchestrates GNOME Shell D-Bus, org.gnome.shell GSettings, local repository discovery,
 * Cairo desktop vector previews, and the split-view Manager UI.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {createDbusProxy, execCommand} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {PackageUpdateService} from '../shared/packageUpdateService.js';
import {getDependenciesForExtension} from '../shared/packageUpdatesLogic.js';
import {
    formatManagerDisplayName,
    mergeAndSortExtensions,
    resolveSelection,
} from './manager/logic/extensionModel.js';
import {formatUpdateBannerState} from './manager/logic/selfUpdateModel.js';
import {createNomonPreviewRegistry} from './manager/previews/desktopPreviews.js';
import {SelfUpdateService} from './manager/services/selfUpdateService.js';
import {
    RepoExtensionScanner,
    ShellDbusService,
    ShellSettingsService,
} from './manager/services/shellDbusService.js';
import {NomonManagerWindow} from './manager/ui/managerWindow.js';

export const COMMAND_TIMEOUT_MS = 60_000;
export const STATE_CHANGE_DEBOUNCE_MS = 120;

/**
 * Resolves the Nomon repository root directory portably regardless of the
 * caller's current working directory:
 * 1. Explicit `argv[0]` argument (resolved relative to `cwd` if relative).
 * 2. Parent of the `tools/` directory derived from `moduleUrl` (`import.meta.url`).
 * 3. Fallback to `cwd` / `GLib.get_current_dir()` only when `moduleUrl` is not a local file URI.
 *
 * @param {object} [options]
 * @param {string[]} [options.argv]
 * @param {string} [options.moduleUrl]
 * @param {string|null} [options.cwd]
 * @returns {string}
 */
export function resolveManagerRootDir({
    argv = [],
    moduleUrl = import.meta.url,
    cwd = null,
} = {}) {
    const explicit = typeof argv?.[0] === 'string' ? argv[0].trim() : '';
    if (explicit) {
        if (GLib.path_is_absolute(explicit))
            return explicit;
        const baseDir = cwd || GLib.get_current_dir();
        return typeof GLib.canonicalize_filename === 'function'
            ? GLib.canonicalize_filename(explicit, baseDir)
            : GLib.build_filenamev([baseDir, explicit]);
    }

    if (typeof moduleUrl === 'string' && moduleUrl.startsWith('file://')) {
        try {
            const scriptPath = Gio.File.new_for_uri(moduleUrl).get_path();
            if (scriptPath) {
                const toolsDir = GLib.path_get_dirname(scriptPath);
                const repoRoot = GLib.path_get_dirname(toolsDir);
                if (repoRoot)
                    return repoRoot;
            }
        } catch {
            // Fall back to URI string decoding below
        }

        const rawPath = decodeURIComponent(moduleUrl.slice('file://'.length));
        if (rawPath) {
            const toolsDir = GLib.path_get_dirname(rawPath);
            const repoRoot = GLib.path_get_dirname(toolsDir);
            if (repoRoot)
                return repoRoot;
        }
    }

    return cwd || GLib.get_current_dir();
}

/**
 * Application orchestrator wiring services, pure logic, preview registry, and UI.
 */
export class NomonManagerApp {
    constructor(rootDir = resolveManagerRootDir(), {
        previewRegistry = createNomonPreviewRegistry(),
        createProxy = createDbusProxy,
        exec = execCommand,
        selfUpdateService = null,
        commandTimeoutMs = COMMAND_TIMEOUT_MS,
        stateChangeDebounceMs = STATE_CHANGE_DEBOUNCE_MS,
    } = {}) {
        this._rootDir = typeof rootDir === 'string' && rootDir.trim()
            ? rootDir.trim()
            : resolveManagerRootDir();
        this._tracker = new ResourceTracker();
        this._previewRegistry = previewRegistry;
        this._exec = exec;
        this._commandTimeoutMs = commandTimeoutMs;
        this._stateChangeDebounceMs = stateChangeDebounceMs;
        this._shell = new ShellDbusService(this._tracker, {createProxy});
        this._shellSettings = new ShellSettingsService(this._tracker);
        this._scanner = new RepoExtensionScanner(rootDir);
        this._packageUpdates = new PackageUpdateService();
        this._selfUpdate = selfUpdateService ?? new SelfUpdateService({
            rootDir: this._rootDir,
            exec,
            timeoutMs: commandTimeoutMs,
        });
        this._selfUpdateBusy = false;
        this._depCache = new Map();
        this._window = null;
        this._selectedUuid = null;
        this._refreshSeq = 0;
        this._refreshScope = null;
        this._stateChangeTimerId = 0;
        this._commandScopes = new Set();
        this._isConnecting = false;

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

    _clearStateChangeTimer() {
        if (this._stateChangeTimerId) {
            this._tracker.removeSource(this._stateChangeTimerId);
            this._stateChangeTimerId = 0;
        }
    }

    _scheduleStateChangeRefresh() {
        if (this._tracker.disposed || !this._window)
            return;

        this._clearStateChangeTimer();
        this._stateChangeTimerId = this._tracker.timeout(this._stateChangeDebounceMs, () => {
            this._stateChangeTimerId = 0;
            this._refresh().catch(err =>
                this._handleActionError('refresh extensions', err));
            return false;
        });
    }

    _disposeCommandScopes() {
        if (this._commandScopes.size === 0)
            return;

        const scopes = Array.from(this._commandScopes);
        this._commandScopes.clear();
        for (const scope of scopes)
            scope.dispose();
    }

    async _runCommand(argv, {timeoutMs = this._commandTimeoutMs} = {}) {
        const commandScope = this._tracker.createScope();
        this._commandScopes.add(commandScope);
        const cancellable = commandScope.createCancellable();

        try {
            return await this._exec(argv, {
                cwd: this._rootDir,
                cancellable,
                timeoutMs,
            });
        } finally {
            this._commandScopes.delete(commandScope);
            commandScope.dispose();
        }
    }

    _onShutdown() {
        this._clearStateChangeTimer();
        this._disposeRefreshScope();
        this._disposeCommandScopes();
        this._shellSettings.dispose();
        this._shell.dispose();
        this._tracker.dispose();
        this._window = null;
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            return;
        }

        // Follow system color scheme (light, dark, and High Contrast)
        const styleManager = Adw.StyleManager.get_default();
        if (styleManager)
            styleManager.set_color_scheme(Adw.ColorScheme.DEFAULT);

        this._window = new NomonManagerWindow({
            application: this._app,
            tracker: this._tracker,
            previewRegistry: this._previewRegistry,
            iconSearchPath: this._rootDir
                ? GLib.build_filenamev([this._rootDir, 'assets', 'icons'])
                : null,
            wordmarkPath: this._rootDir
                ? GLib.build_filenamev([this._rootDir, 'assets', 'nomon-wordmark-only.svg'])
                : null,
            callbacks: {
                onSelectExtension: uuid => {
                    this._selectedUuid = uuid;
                    this._ensureDependenciesChecked(uuid);
                },
                onRefreshDependencies: uuid => {
                    this._ensureDependenciesChecked(uuid, {force: true});
                },
                onOpenSoftwareUpdates: () => {
                    const opened = this._packageUpdates.openSoftwareUpdates();
                    if (!opened)
                        this._window?.showToast('GNOME Software not found — update via your system package manager');
                },
                onRefresh: () => {
                    this._refreshWithLoading().catch(err =>
                        this._handleActionError('refresh extensions', err));
                },
                onReconnect: () => {
                    this._reconnectAndRefresh().catch(err =>
                        this._handleActionError('reconnect to GNOME Shell', err));
                },
                onEnableUserExtensions: () => {
                    this._enableUserExtensions();
                },
                onToggleExtension: (ext, desired) => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleToggleExtension(ext, desired).catch(err =>
                        this._handleActionError(
                            `${desired ? 'enable' : 'disable'} ${label}`,
                            err
                        ));
                },
                onOpenPrefs: ext => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleOpenPrefs(ext).catch(err =>
                        this._handleActionError(`open preferences for ${label}`, err));
                },
                onInstallExtension: ext => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleInstallExtension(ext).catch(err =>
                        this._handleActionError(
                            `${ext.installedOnDisk ? 'update' : 'install'} ${label}`,
                            err
                        ));
                },
                onUninstallExtension: ext => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleUninstallExtension(ext).catch(err =>
                        this._handleActionError(`uninstall ${label}`, err));
                },
                onInstallAll: () => {
                    this._runInstallAll().catch(err =>
                        this._handleActionError('install all extensions', err));
                },
                onRunCheck: () => {
                    this._runCheck().catch(err =>
                        this._handleActionError('run quality checks', err));
                },
                onCheckUpdates: () => {
                    this._checkForUpdates().catch(err =>
                        this._handleActionError('check for Nomon updates', err));
                },
                onApplyUpdate: () => {
                    this._applySelfUpdate().catch(err =>
                        this._handleActionError('update Nomon', err));
                },
            },
        });

        this._window.setUserExtensionsBanner(
            this._shellSettings.userExtensionsDisabled,
            this._shellSettings.isWritable
        );

        this._shellSettings.watch(disabled => {
            this._window?.setUserExtensionsBanner(disabled, this._shellSettings.isWritable);
            this._refresh().catch(err =>
                this._handleActionError('refresh extensions', err));
        });

        this._window.present();
        this._initializeConnection().catch(err =>
            this._handleActionError('initialize GNOME Shell connection', err));
    }

    async _initializeConnection() {
        this._isConnecting = true;
        try {
            await this._shell.connect({
                onStateChanged: () => this._scheduleStateChangeRefresh(),
                onConnectionChanged: (connected, errorMessage) => {
                    this._window?.setConnectionBanner(connected, errorMessage);
                    if (!this._isConnecting && !this._tracker.disposed) {
                        this._refresh().catch(err =>
                            this._handleActionError('refresh extensions', err));
                    }
                },
            });
        } finally {
            this._isConnecting = false;
        }
        await this._refresh();
    }

    async _reconnectAndRefresh() {
        await this._window.withActionLoading('refresh', async () => {
            this._isConnecting = true;
            let connected = false;
            try {
                connected = await this._shell.connect();
            } finally {
                this._isConnecting = false;
            }
            if (connected)
                this._window?.showToast('Connected to GNOME Shell');
            else
                this._window?.showToast('GNOME Shell is still unavailable');
            await this._refresh();
        });
    }

    async _refreshWithLoading() {
        await this._window.withActionLoading('refresh', async () => {
            if (!this._shell.isConnected) {
                this._isConnecting = true;
                try {
                    await this._shell.connect();
                } finally {
                    this._isConnecting = false;
                }
            }
            await this._refresh();
        });
    }

    _ensureDependenciesChecked(uuid, {force = false} = {}) {
        if (!uuid || this._tracker.disposed)
            return;

        if (getDependenciesForExtension(uuid).length === 0)
            return;

        if (!force && this._depCache.has(uuid)) {
            this._window?.setDependencyReport(uuid, this._depCache.get(uuid));
            return;
        }

        if (force)
            this._window?.setDependencyReport(uuid, null);

        const cancellable = this._tracker.createCancellable();
        this._packageUpdates.checkForExtension(uuid, cancellable)
            .then(report => {
                if (this._tracker.disposed)
                    return;
                this._depCache.set(uuid, report);
                this._window?.setDependencyReport(uuid, report);
                if (force) {
                    this._window?.showToast(
                        report.pendingCount > 0
                            ? `${report.pendingCount} CLI update(s) found in local cache`
                            : 'All installed CLI tools are up to date'
                    );
                }
            })
            .catch(err => {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.warn('[Nomon Manager] Offline dependency check failed:', err);
            });
    }

    _enableUserExtensions() {
        if (!this._shellSettings.isWritable) {
            this._window?.showToast('org.gnome.shell settings are locked by system policy');
            this._window?.setUserExtensionsBanner(
                this._shellSettings.userExtensionsDisabled,
                false
            );
            return;
        }
        const updated = this._shellSettings.setUserExtensionsDisabled(false);
        if (updated) {
            this._window?.showToast('Enabled GNOME Shell user extensions');
            this._window?.setUserExtensionsBanner(false, this._shellSettings.isWritable);
            this._refresh().catch(err =>
                this._handleActionError('refresh extensions', err));
        } else {
            this._window?.showToast('Could not update org.gnome.shell settings');
        }
    }

    async _refresh() {
        if (this._tracker.disposed || !this._window)
            return;

        this._clearStateChangeTimer();
        const seq = ++this._refreshSeq;
        this._disposeRefreshScope();

        const refreshScope = this._tracker.createScope();
        this._refreshScope = refreshScope;
        const cancellable = refreshScope.createCancellable();

        try {
            let repoExts = [];
            try {
                repoExts = await this._scanner.scan(cancellable);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.error('[Nomon Manager] Failed to scan repository extensions:', err);
                if (seq === this._refreshSeq && !refreshScope.disposed && !this._tracker.disposed)
                    this._window?.showToast(`Failed to scan repository extensions: ${err.message}`);
            }

            if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                return;

            let shellExts = {};
            if (this._shell.isConnected) {
                try {
                    shellExts = await this._shell.listExtensions(cancellable);
                    if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                        return;
                    this._window?.setConnectionBanner(true);
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                        return;
                    this._window?.setConnectionBanner(false, err.message);
                }
            } else {
                this._window?.setConnectionBanner(false, this._shell.lastError);
            }

            if (seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed)
                return;

            const userExtensionsDisabled = this._shellSettings.userExtensionsDisabled;
            this._window?.setUserExtensionsBanner(
                userExtensionsDisabled,
                this._shellSettings.isWritable
            );

            const merged = mergeAndSortExtensions(repoExts, shellExts, {
                shellConnected: this._shell.isConnected,
                userExtensionsDisabled,
            });

            this._selectedUuid = resolveSelection(merged, this._selectedUuid);
            this._window?.renderState(merged, this._selectedUuid, {
                shellConnected: this._shell.isConnected,
                userExtensionsDisabled,
            });
            this._ensureDependenciesChecked(this._selectedUuid);
        } finally {
            refreshScope.dispose();
            if (this._refreshScope === refreshScope)
                this._refreshScope = null;
        }
    }

    async _handleToggleExtension(ext, desired) {
        this._window?.setTogglePending(ext.uuid, true, desired);
        try {
            const ok = desired
                ? await this._shell.enableExtension(ext.uuid)
                : await this._shell.disableExtension(ext.uuid);

            if (!ok)
                throw new Error('GNOME Shell rejected the state change.');
        } finally {
            try {
                await this._refresh();
            } finally {
                this._window?.setTogglePending(ext.uuid, false);
            }
        }
    }

    async _handleOpenPrefs(ext) {
        await this._window.withActionLoading('prefs', async () => {
            try {
                await this._shell.openPrefs(ext.uuid);
            } catch (err) {
                if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                console.error(`[Nomon Manager] Failed to open preferences (${ext.uuid}):`, err);
                this._window?.showToast(`Failed to open preferences: ${err.message}`);
            }
        });
    }

    async _handleInstallExtension(ext) {
        if (!ext.slug)
            return;

        await this._window.withActionLoading(
            'install',
            async () => {
                const res = await this._runCommand([
                    GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']),
                    '--install',
                    ext.slug,
                ]);
                if (this._tracker.disposed)
                    return;
                const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                this._window?.showToast(
                    res.ok ? `Installed ${displayName}` : `Install failed: ${res.stderr.trim()}`
                );
                await this._refresh();
            },
            ext.installedOnDisk ? 'Updating…' : 'Installing…'
        );
    }

    async _handleUninstallExtension(ext) {
        if (!ext.slug)
            return;

        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
        const confirmed = await this._window.confirmUninstall(displayName, ext.uuid);
        if (!confirmed || this._tracker.disposed)
            return;

        await this._window.withActionLoading(
            'uninstall',
            async () => {
                if (ext.status.isActive && this._shell.isConnected) {
                    try {
                        await this._shell.disableExtension(ext.uuid);
                    } catch {
                        // Still remove installed files if disable fails
                    }
                }
                const res = await this._runCommand([
                    GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']),
                    '--uninstall',
                    ext.slug,
                ]);
                if (this._tracker.disposed)
                    return;
                this._window?.showToast(
                    res.ok ? `Uninstalled ${displayName}` : `Uninstall failed: ${res.stderr.trim()}`
                );
                await this._refresh();
            },
            'Uninstalling…'
        );
    }

    async _runInstallAll() {
        await this._window.withActionLoading('installAll', async () => {
            const res = await this._runCommand([
                GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']),
                '--install',
            ]);
            if (this._tracker.disposed)
                return;
            this._window?.showToast(
                res.ok ? 'All extensions installed' : `Error: ${res.stderr.trim()}`
            );
            await this._refresh();
        });
    }

    async _runCheck() {
        await this._window.withActionLoading('check', async () => {
            const res = await this._runCommand([
                GLib.build_filenamev([this._rootDir, 'scripts', 'check.sh']),
            ]);
            if (this._tracker.disposed)
                return;
            if (res.ok) {
                this._window?.showToast('All quality checks passed!');
            } else {
                const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
                console.error(combined);
                this._window?.showToast('Quality checks failed — see details dialog');
                this._window?.showCheckFailureDialog(combined);
            }
        });
    }

    async _runSelfUpdateTask(loadingLabel, taskFn) {
        if (this._selfUpdateBusy || this._tracker.disposed)
            return null;

        this._selfUpdateBusy = true;
        this._window?.setUpdateBusy?.(true);

        const updateScope = this._tracker.createScope();
        this._commandScopes.add(updateScope);
        const cancellable = updateScope.createCancellable();

        const runWork = () => taskFn(cancellable);

        try {
            if (typeof this._window?.withActionLoading === 'function')
                return await this._window.withActionLoading('selfUpdate', runWork, loadingLabel);
            return await runWork();
        } finally {
            this._commandScopes.delete(updateScope);
            updateScope.dispose();
            this._selfUpdateBusy = false;
            if (!this._tracker.disposed)
                this._window?.setUpdateBusy?.(false);
        }
    }

    async _checkForUpdates() {
        const result = await this._runSelfUpdateTask('Checking…', cancellable =>
            this._selfUpdate.checkForUpdates(cancellable));

        if (!result || this._tracker.disposed)
            return null;

        this._window?.setUpdateBannerState?.(formatUpdateBannerState(result));
        this._window?.showToast?.(result.toastMessage || result.title);
        return result;
    }

    async _applySelfUpdate() {
        const result = await this._runSelfUpdateTask('Updating…', cancellable =>
            this._selfUpdate.applyUpdate(cancellable));

        if (!result || this._tracker.disposed)
            return null;

        if (result.ok) {
            this._window?.setUpdateBannerState?.(formatUpdateBannerState(null));
            this._window?.setReloadRequiredBanner?.(true);
            const toastText = result.focusAppWarning
                ? `${result.message} (${result.focusAppWarning})`
                : result.message;
            this._window?.showToast?.(toastText, 5);
            await this._refresh();
            return result;
        }

        if (result.stage === 'preflight') {
            this._window?.setUpdateBannerState?.(formatUpdateBannerState(result.checkResult));
            this._window?.showToast?.(result.message);
            return result;
        }

        if (result.pulled)
            this._window?.setUpdateBannerState?.(formatUpdateBannerState(null));

        this._window?.showToast?.(result.message, 5);
        if (result.details) {
            const heading = result.stage === 'install'
                ? 'Extension Reinstall Failed'
                : 'Nomon Update Failed';
            this._window?.showUpdateErrorDialog?.(heading, result.message, result.details);
        }

        if (result.pulled)
            await this._refresh();

        return result;
    }

    _handleActionError(action, err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            return;

        const message = err?.message || String(err);
        console.error(`[Nomon Manager] Failed to ${action}:`, err);

        if (this._tracker.disposed)
            return;

        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT)) {
            const seconds = Math.max(1, Math.round(this._commandTimeoutMs / 1000));
            this._window?.showToast(`Timed out trying to ${action} after ${seconds}s`);
            return;
        }

        this._window?.showToast(`Failed to ${action}: ${message}`);
        if (!this._shell.isConnected)
            this._window?.setConnectionBanner(false, this._shell.lastError || message);
    }
}

if (System.programInvocationName?.endsWith('tools/manager.js') ||
    System.programInvocationName?.endsWith('/manager.js') ||
    System.programInvocationName === 'manager.js') {
    const rootDir = resolveManagerRootDir({argv: ARGV, moduleUrl: import.meta.url});
    const app = new NomonManagerApp(rootDir);
    app.run();
}
