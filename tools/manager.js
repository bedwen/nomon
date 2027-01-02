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

import {createDbusProxy, execCommand, isSafeRegularFileAsync} from '../shared/async.js';
import {initGtkGettext, normalizeTranslator} from '../shared/gtkGettext.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {PackageUpdateService} from '../shared/packageUpdateService.js';
import {getDependenciesForExtension} from '../shared/packageUpdatesLogic.js';
import {ThemeConfigService} from '../shared/themeConfigService.js';
import {formatDiagnosticsReport} from './manager/logic/diagnosticsLogic.js';
import {
    EXTENSION_PRESETS,
    computePresetChangePlan,
    formatBulkUpdateSummary,
    formatManagerDisplayName,
    getUpdatableRepoExtensions,
    isValidExtensionSlug,
    isValidNomonSchemaId,
    isValidNomonUuid,
    mergeAndSortExtensions,
    parseManagerCliArgs,
    resolveSelection,
} from './manager/logic/extensionModel.js';
import {shouldShowOnboarding} from './manager/logic/onboardingLogic.js';
import {
    formatPillItemsSummary,
    sanitizePillItems,
} from './manager/logic/pillCustomizationModel.js';
import {
    formatRestoreResultToast,
    planSettingsRestore,
} from './manager/logic/settingsBackupModel.js';
import {SYNERGY_BRIDGES} from './manager/logic/synergyModel.js';
import {createNomonPreviewRegistry} from './manager/previews/desktopPreviews.js';
import {ExtensionInstallService} from './manager/services/extensionInstallService.js';
import {ManagerStateService} from './manager/services/managerStateService.js';
import {SettingsBackupService} from './manager/services/settingsBackupService.js';
import {
    RepoExtensionScanner,
    ShellDbusService,
    ShellSettingsService,
    removeInstalledExtensionDir,
} from './manager/services/shellDbusService.js';
import {SystemInfoService} from './manager/services/systemInfoService.js';
import {TouchpadDiagnosticsService} from './manager/services/touchpadDiagnosticsService.js';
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
    const {rootDirArg} = parseManagerCliArgs(argv);
    const explicit = typeof rootDirArg === 'string' ? rootDirArg.trim() : '';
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
        scanner = null,
        installService = null,
        removeExtensionDir = removeInstalledExtensionDir,
        packageUpdates = null,
        settingsBackup = null,
        systemInfo = null,
        touchpadDiagnostics = null,
        themeConfigService = null,
        managerStateService = null,
        initialExtensionUuid = null,
        autoShowOnboarding = true,
        commandTimeoutMs = COMMAND_TIMEOUT_MS,
        stateChangeDebounceMs = STATE_CHANGE_DEBOUNCE_MS,
        translator = null,
    } = {}) {
        this._rootDir = typeof rootDir === 'string' && rootDir.trim()
            ? rootDir.trim()
            : resolveManagerRootDir();
        this._i18n = translator
            ? normalizeTranslator(translator)
            : initGtkGettext({
                domain: 'nomon-manager',
                rootDir: this._rootDir,
                moduleUrl: import.meta.url,
            });
        this._t = this._i18n.t;
        this._tracker = new ResourceTracker();
        this._previewRegistry = previewRegistry;
        this._exec = exec;
        this._removeExtensionDir = removeExtensionDir;
        this._commandTimeoutMs = commandTimeoutMs;
        this._stateChangeDebounceMs = stateChangeDebounceMs;
        this._shell = new ShellDbusService(this._tracker, {createProxy});
        this._shellSettings = new ShellSettingsService(this._tracker);
        this._scanner = scanner ?? new RepoExtensionScanner(this._rootDir);
        this._installService = installService ?? new ExtensionInstallService(this._rootDir, {
            runCommand: (argv, opts) => this._runCommand(argv, opts),
        });
        this._packageUpdates = packageUpdates ?? new PackageUpdateService();
        this._settingsBackup = settingsBackup ?? new SettingsBackupService();
        this._systemInfo = systemInfo ?? new SystemInfoService({shellService: this._shell});
        this._touchpadDiagnostics = touchpadDiagnostics ?? new TouchpadDiagnosticsService({
            rootDir: this._rootDir,
        });
        this._themeConfigService = themeConfigService;
        this._managerState = managerStateService ?? new ManagerStateService();
        this._autoShowOnboarding = Boolean(autoShowOnboarding);
        this._initialExtensionUuid = isValidNomonUuid(initialExtensionUuid)
            ? initialExtensionUuid.toLowerCase()
            : null;
        this._initialExtensionApplied = false;
        this._onboardingChecked = false;
        this._settingsTransferBusy = false;
        this._shortcutsLoading = false;
        this._shortcutsDialogOpen = false;
        this._shortcutsHubActive = false;
        this._shortcutsWatchHandle = null;
        this._shortcutsRefreshInFlight = null;
        this._diagnosticsBusy = false;
        this._depCache = new Map();
        this._depCheckInFlight = new Map();
        this._depCheckSeq = new Map();
        this._activePackageActions = new Set();
        this._activeToggleActions = new Set();
        this._bulkPackageAction = null;
        this._presetInProgress = false;
        this._refreshInProgress = false;
        this._logsLoading = false;
        this._schemaSourceCache = new Map();
        this._extensionSettingsCache = new Map();
        this._extensions = [];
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

    _cancelDepCheck(uuid) {
        const entry = this._depCheckInFlight.get(uuid);
        if (!entry)
            return;
        this._depCheckInFlight.delete(uuid);
        entry.scope.dispose();
    }

    _disposeDepCheckScopes() {
        if (this._depCheckInFlight.size === 0)
            return;
        const entries = Array.from(this._depCheckInFlight.values());
        this._depCheckInFlight.clear();
        for (const entry of entries)
            entry.scope.dispose();
    }

    _formatErrorMessage(err) {
        const raw = err?.message ?? (err !== null && err !== undefined ? String(err) : '');
        const trimmed = typeof raw === 'string' ? raw.trim() : String(raw).trim();
        return trimmed || 'Unexpected error';
    }

    _formatCommandFailure(res) {
        const stderr = typeof res?.stderr === 'string' ? res.stderr.trim() : '';
        if (stderr)
            return stderr;
        const stdout = typeof res?.stdout === 'string' ? res.stdout.trim() : '';
        if (stdout)
            return stdout;
        if (typeof res?.exitStatus === 'number')
            return `process exited with status ${res.exitStatus}`;
        return 'command failed';
    }

    _clearExtensionSettingsCache() {
        this._extensionSettingsCache?.clear();
        this._schemaSourceCache?.clear();
    }

    _disposeShortcutsWatcher() {
        this._shortcutsWatchHandle?.dispose?.();
        this._shortcutsWatchHandle = null;
    }

    _syncShortcutsWatcher() {
        this._disposeShortcutsWatcher();
        if (this._tracker.disposed || (!this._shortcutsDialogOpen && !this._shortcutsHubActive))
            return;
        if (typeof this._settingsBackup?.watchInstalledExtensionSettings !== 'function')
            return;
        this._shortcutsWatchHandle = this._settingsBackup.watchInstalledExtensionSettings(
            this._extensions,
            () => {
                if (this._tracker.disposed || (!this._shortcutsDialogOpen && !this._shortcutsHubActive))
                    return;
                this._refreshShortcutsOverview().catch(() => {});
            },
            {tracker: this._tracker}
        );
    }

    async _detectDevTools() {
        if (this._tracker.disposed || !this._window || !this._rootDir)
            return false;
        if (GLib.getenv('NOMON_DEV_TOOLS') !== '1') {
            this._window.setDevToolsAvailable?.(false);
            return false;
        }
        const checkScriptPath = GLib.build_filenamev([this._rootDir, 'scripts', 'check.sh']);
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const exists = await isSafeRegularFileAsync(checkScriptPath, null, cancellable);
            if (!this._tracker.disposed && !scope.disposed)
                this._window?.setDevToolsAvailable?.(Boolean(exists));
            return Boolean(exists);
        } catch {
            if (!this._tracker.disposed && !scope.disposed)
                this._window?.setDevToolsAvailable?.(false);
            return false;
        } finally {
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    _onShutdown() {
        this._clearStateChangeTimer();
        this._disposeShortcutsWatcher();
        this._shortcutsDialogOpen = false;
        this._shortcutsHubActive = false;
        this._shortcutsRefreshInFlight = null;
        this._disposeRefreshScope();
        this._disposeDepCheckScopes();
        this._disposeCommandScopes();
        this._activePackageActions.clear();
        this._activeToggleActions.clear();
        this._bulkPackageAction = null;
        this._presetInProgress = false;
        this._refreshInProgress = false;
        this._logsLoading = false;
        this._diagnosticsBusy = false;
        this._clearExtensionSettingsCache();
        this._shellSettings.dispose();
        this._shell.dispose();
        this._tracker.dispose();
        this._window = null;
        this._themeConfigService = null;
    }

    _readAdwGnomeThemeExtras(styleManager) {
        if (!styleManager)
            return null;
        const extra = {};
        try {
            if (typeof styleManager.dark === 'boolean') {
                extra.dark = styleManager.dark;
            } else if (typeof styleManager.get_dark === 'function') {
                const dark = styleManager.get_dark();
                if (typeof dark === 'boolean')
                    extra.dark = dark;
            }
        } catch {
            // Dark theme state unavailable
        }
        try {
            if (typeof styleManager.high_contrast === 'boolean') {
                extra.highContrast = styleManager.high_contrast;
            } else if (typeof styleManager.get_high_contrast === 'function') {
                const highContrast = styleManager.get_high_contrast();
                if (typeof highContrast === 'boolean')
                    extra.highContrast = highContrast;
            }
        } catch {
            // High-contrast state unavailable
        }
        if (typeof styleManager.get_accent_color_rgba === 'function') {
            try {
                const rgba = styleManager.get_accent_color_rgba();
                if (rgba && typeof rgba.red === 'number') {
                    const hexByte = v => Math.min(255, Math.max(0, Math.round(v * 255)))
                        .toString(16)
                        .padStart(2, '0');
                    extra.accentRgbaHex = `#${hexByte(rgba.red)}${hexByte(rgba.green)}${hexByte(rgba.blue)}`;
                }
            } catch {
                // Accent color RGBA unavailable
            }
        }
        return extra;
    }

    _handleShowAppearance() {
        if (!this._window || this._tracker.disposed)
            return;

        const config = this._themeConfigService?.getConfig?.() ?? null;
        const gnomeTheme = this._themeConfigService?.getGnomeThemeState?.() ?? null;
        this._window.showAppearanceDialog?.({
            config,
            gnomeTheme,
            onUpdateConfig: nextConfig => {
                this._themeConfigService?.save?.(nextConfig).catch(err =>
                    this._handleActionError('save appearance settings', err));
            },
            onResetConfig: () => {
                this._themeConfigService?.reset?.()
                    .then(() => this._window?.showToast('Appearance reset to defaults'))
                    .catch(err => this._handleActionError('reset appearance settings', err));
            },
        });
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

        if (!this._themeConfigService) {
            this._themeConfigService = new ThemeConfigService(this._tracker, {
                getExtraGnomeTheme: () => this._readAdwGnomeThemeExtras(styleManager),
                onChange: (_resolved, config, gnomeTheme) => {
                    this._window?.setThemeConfig?.(config, gnomeTheme);
                },
            });
        }

        if (styleManager && typeof styleManager.connect === 'function') {
            this._tracker.connect(styleManager, 'notify::dark', () => {
                this._themeConfigService?.notifyIfChanged?.();
            });
            this._tracker.connect(styleManager, 'notify::high-contrast', () => {
                this._themeConfigService?.notifyIfChanged?.();
            });
        }

        this._window = new NomonManagerWindow({
            application: this._app,
            tracker: this._tracker,
            previewRegistry: this._previewRegistry,
            translator: this._i18n,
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
                        this._window?.showToast(this._t('GNOME Software not found — update via your system package manager'));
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
                onResetExtensionSettings: ext => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleResetExtensionSettings(ext).catch(err =>
                        this._handleActionError(`reset settings for ${label}`, err));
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
                onUpdateAll: () => {
                    this._runUpdateAll().catch(err =>
                        this._handleActionError('update installed extensions', err));
                },
                onShowLogs: ext => {
                    this._handleShowLogs(ext).catch(err =>
                        this._handleActionError('load extension logs', err));
                },
                onCopyDiagnostics: ext => {
                    this._handleCopyExtensionDiagnostics(ext).catch(err =>
                        this._handleActionError('copy extension diagnostics', err));
                },
                onDisableExtension: ext => {
                    const label = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
                    this._handleToggleExtension(ext, false).catch(err =>
                        this._handleActionError(`disable ${label}`, err));
                },
                onCopySystemDiagnostics: () => {
                    this._handleCopySystemDiagnostics().catch(err =>
                        this._handleActionError('copy system diagnostics', err));
                },
                onRunTouchpadDiagnostics: cancellable =>
                    this._handleRunTouchpadDiagnostics(cancellable),
                onCopyText: (text, toastMessage = 'Copied to clipboard') => {
                    const copied = this._window?.copyToClipboard?.(text);
                    this._window?.showToast(
                        copied ? toastMessage : 'Clipboard is unavailable'
                    );
                },
                onApplyPreset: presetId => {
                    this._handleApplyPreset(presetId).catch(err =>
                        this._handleActionError('apply preset', err));
                },
                onLogOut: () => {
                    this._runCommand(['gnome-session-quit', '--logout']).catch(() => {});
                },
                onGetQuickSettings: ext => this._readQuickSettingsSummary(ext),
                onGetExtensionSettings: ext => this._getExtensionSettingsForUi(ext),
                onGetPillSummary: ext => this._readPillItemsSummary(ext),
                onOpenPillEditor: ext => this._handleOpenPillEditor(ext),
                onOpenOnboarding: () => this._handleOpenOnboarding({force: true}),
                onToggleSynergyBridge: (bridgeId, desired) => this._handleToggleSynergyBridge(bridgeId, desired),
                onHubChanged: hubId => {
                    this._shortcutsHubActive = hubId === 'shortcuts';
                    this._syncShortcutsWatcher();
                    if (hubId === 'shortcuts') {
                        this._loadShortcutsHubOverview().catch(() => {});
                    } else if (hubId === 'synergy') {
                        this._window?.setSynergySchemaValues?.(this._readSynergySchemaValues());
                    }
                },
                onUpdateThemeConfig: nextConfig => {
                    this._themeConfigService?.save?.(nextConfig).catch(err =>
                        this._handleActionError('save appearance settings', err));
                },
                onResetThemeConfig: () => {
                    this._themeConfigService?.reset?.()
                        .then(() => this._window?.showToast('Appearance reset to defaults'))
                        .catch(err => this._handleActionError('reset appearance settings', err));
                },
                onShowShortcuts: () => {
                    this._handleShowShortcuts().catch(err =>
                        this._handleActionError('load keyboard shortcuts', err));
                },
                onRefreshShortcuts: () => this._refreshShortcutsOverview(),
                onShortcutsDialogClosed: () => {
                    this._shortcutsDialogOpen = false;
                    this._syncShortcutsWatcher();
                },
                onSetShortcut: req => this._handleSetShortcut(req),
                onResetShortcut: req => this._handleResetShortcut(req),
                onShowAppearance: () => {
                    this._handleShowAppearance();
                },
                onExportSettings: () => {
                    this._handleExportSettings().catch(err =>
                        this._handleActionError('export settings', err));
                },
                onImportSettings: () => {
                    this._handleImportSettings().catch(err =>
                        this._handleActionError('import settings', err));
                },
                onRunCheck: () => {
                    this._runCheck().catch(err =>
                        this._handleActionError('run quality checks', err));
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
        this._detectDevTools().catch(() => {});
        this._initializeConnection().catch(err =>
            this._handleActionError('initialize GNOME Shell connection', err));
        if (this._autoShowOnboarding && !this._onboardingChecked) {
            this._onboardingChecked = true;
            this._maybeShowFirstRunOnboarding().catch(() => {});
        }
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
        if (this._refreshInProgress)
            return;
        this._refreshInProgress = true;
        try {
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
        } finally {
            this._refreshInProgress = false;
        }
    }

    async _refreshWithLoading() {
        if (this._refreshInProgress)
            return;
        this._refreshInProgress = true;
        try {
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
        } finally {
            this._refreshInProgress = false;
        }
    }

    _ensureDependenciesChecked(uuid, {force = false} = {}) {
        if (!uuid || this._tracker.disposed)
            return null;

        if (getDependenciesForExtension(uuid).length === 0)
            return null;

        if (!force) {
            if (this._depCache.has(uuid)) {
                const cached = this._depCache.get(uuid);
                this._window?.setDependencyReport?.(uuid, cached);
                return Promise.resolve(cached);
            }
            const existing = this._depCheckInFlight.get(uuid);
            if (existing)
                return existing.promise;
        } else {
            this._cancelDepCheck(uuid);
        }

        const seq = (this._depCheckSeq.get(uuid) ?? 0) + 1;
        this._depCheckSeq.set(uuid, seq);

        const depScope = this._tracker.createScope();
        const cancellable = depScope.createCancellable();
        this._window?.setDependencyChecking?.(uuid, true);

        const entry = {scope: depScope, seq, promise: null};
        const promise = this._packageUpdates.checkForExtension(uuid, cancellable)
            .then(report => {
                if (this._tracker.disposed || depScope.disposed || this._depCheckSeq.get(uuid) !== seq)
                    return null;
                this._depCache.set(uuid, report);
                this._window?.setDependencyReport?.(uuid, report);
                if (force) {
                    this._window?.showToast(
                        report.pendingCount > 0
                            ? `${report.pendingCount} CLI update(s) found in local cache`
                            : 'All installed CLI tools are up to date'
                    );
                }
                return report;
            })
            .catch(err => {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return null;
                if (this._tracker.disposed || depScope.disposed || this._depCheckSeq.get(uuid) !== seq)
                    return null;
                console.warn('[Nomon Manager] Offline dependency check failed:', err);
                const errorMessage = this._formatErrorMessage(err);
                const errorReport = {
                    error: true,
                    errorMessage,
                    backend: 'local-only',
                    reports: [],
                    pendingCount: 0,
                    securityPendingCount: 0,
                };
                this._depCache.set(uuid, errorReport);
                this._window?.setDependencyReport?.(uuid, errorReport);
                if (force) {
                    this._window?.showToast(
                        `Failed to check CLI dependencies: ${errorMessage}`
                    );
                }
                return errorReport;
            })
            .finally(() => {
                depScope.dispose();
                if (this._depCheckInFlight.get(uuid)?.seq === seq) {
                    this._depCheckInFlight.delete(uuid);
                    this._window?.setDependencyChecking?.(uuid, false);
                }
            });

        entry.promise = promise;
        this._depCheckInFlight.set(uuid, entry);
        return promise;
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
            const isStale = () => seq !== this._refreshSeq || refreshScope.disposed || this._tracker.disposed;
            const isCancelled = err => Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));

            const repoPromise = (async () => {
                try {
                    return {ok: true, cancelled: false, data: await this._scanner.scan(cancellable)};
                } catch (err) {
                    if (isCancelled(err))
                        return {ok: false, cancelled: true, data: []};
                    return {ok: false, cancelled: false, error: err, data: []};
                }
            })();

            const installedPromise = (async () => {
                if (typeof this._scanner.scanInstalled !== 'function')
                    return {ok: true, cancelled: false, data: []};
                try {
                    return {ok: true, cancelled: false, data: await this._scanner.scanInstalled(cancellable)};
                } catch (err) {
                    if (isCancelled(err))
                        return {ok: false, cancelled: true, data: []};
                    return {ok: false, cancelled: false, error: err, data: []};
                }
            })();

            const shellConnectedAtStart = this._shell.isConnected;
            const shellPromise = (async () => {
                if (!shellConnectedAtStart) {
                    return {
                        connected: false,
                        cancelled: false,
                        data: {},
                        errorMessage: this._shell.lastError,
                    };
                }
                try {
                    const data = await this._shell.listExtensions(cancellable);
                    return {connected: true, cancelled: false, data, errorMessage: null};
                } catch (err) {
                    if (isCancelled(err))
                        return {connected: false, cancelled: true, data: {}, errorMessage: null};
                    return {connected: false, cancelled: false, data: {}, errorMessage: err.message};
                }
            })();

            const [repoResult, installedResult, shellResult] = await Promise.all([
                repoPromise,
                installedPromise,
                shellPromise,
            ]);

            if (isStale() || repoResult.cancelled || installedResult.cancelled || shellResult.cancelled)
                return;

            if (!repoResult.ok && repoResult.error) {
                console.error('[Nomon Manager] Failed to scan repository extensions:', repoResult.error);
                this._window?.showToast(`Failed to scan repository extensions: ${repoResult.error.message}`);
            }

            if (!installedResult.ok && installedResult.error)
                console.error('[Nomon Manager] Failed to scan installed extensions:', installedResult.error);

            if (shellResult.connected)
                this._window?.setConnectionBanner(true);
            else
                this._window?.setConnectionBanner(false, shellResult.errorMessage);

            const repoExts = repoResult.data;
            const installedExts = installedResult.data;
            const shellExts = shellResult.data;

            const userExtensionsDisabled = this._shellSettings.userExtensionsDisabled;
            this._window?.setUserExtensionsBanner(
                userExtensionsDisabled,
                this._shellSettings.isWritable
            );

            const merged = mergeAndSortExtensions(repoExts, shellExts, {
                shellConnected: this._shell.isConnected,
                userExtensionsDisabled,
                installedExtensions: installedExts,
            });

            this._extensions = merged;
            let openInitialSettings = false;
            if (this._initialExtensionUuid && !this._initialExtensionApplied) {
                const match = merged.find(item => item.uuid === this._initialExtensionUuid);
                if (match) {
                    this._selectedUuid = match.uuid;
                    this._initialExtensionApplied = true;
                    openInitialSettings = true;
                }
            }
            this._selectedUuid = resolveSelection(merged, this._selectedUuid);
            this._window?.setSynergySchemaValues?.(this._readSynergySchemaValues());
            this._window?.renderState(merged, this._selectedUuid, {
                shellConnected: this._shell.isConnected,
                userExtensionsDisabled,
            });
            if (openInitialSettings && this._selectedUuid)
                this._window?.openExtensionSettings?.(this._selectedUuid);
            this._ensureDependenciesChecked(this._selectedUuid);
            if (this._shortcutsDialogOpen || this._shortcutsHubActive) {
                this._syncShortcutsWatcher();
                this._refreshShortcutsOverview().catch(() => {});
            }
        } finally {
            refreshScope.dispose();
            if (this._refreshScope === refreshScope)
                this._refreshScope = null;
        }
    }

    async _handleToggleExtension(ext, desired) {
        if (
            !ext?.uuid ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        this._activeToggleActions.add(ext.uuid);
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
                this._activeToggleActions.delete(ext.uuid);
                this._window?.setTogglePending(ext.uuid, false);
            }
        }
    }

    async _handleOpenPrefs(ext) {
        if (!ext?.uuid)
            return;

        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name || ext.uuid;
        await this._window.withActionLoading(
            'prefs',
            async () => {
                try {
                    await this._shell.openPrefs(ext.uuid);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    console.error(`[Nomon Manager] Failed to open preferences (${ext.uuid}):`, err);
                    this._window?.showToast(
                        `Failed to open preferences for ${displayName}: ${this._formatErrorMessage(err)}`
                    );
                }
            },
            null,
            {uuid: ext.uuid}
        );
    }

    _hasActivePackageMutation() {
        return Boolean(
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.size > 0 ||
            this._activeToggleActions.size > 0
        );
    }

    async _handleInstallExtension(ext) {
        if (
            !ext?.slug ||
            !ext?.uuid ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        const isUpdate = Boolean(ext.installedOnDisk);
        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name;
        if (!isValidExtensionSlug(ext.slug)) {
            this._window?.showToast(`Invalid extension identifier for ${displayName}.`);
            return;
        }
        this._activePackageActions.add(ext.uuid);
        try {
            await this._window.withActionLoading(
                'install',
                async () => {
                    const res = await this._installService.installExtension(ext.slug);
                    if (this._tracker.disposed)
                        return;
                    this._window?.showToast(
                        res.ok
                            ? `${isUpdate ? 'Updated' : 'Installed'} ${displayName}`
                            : `${isUpdate ? 'Update' : 'Install'} failed for ${displayName}: ${this._formatCommandFailure(res)}`
                    );
                    if (res.ok) {
                        this._clearExtensionSettingsCache();
                        this._notifyWaylandRestartIfNeeded();
                    }
                    await this._refresh();
                },
                isUpdate ? 'Updating…' : 'Installing…',
                {uuid: ext.uuid}
            );
        } finally {
            this._activePackageActions.delete(ext.uuid);
        }
    }

    async _removeOrphanedExtension(ext) {
        const commandScope = this._tracker.createScope();
        this._commandScopes.add(commandScope);
        const cancellable = commandScope.createCancellable();

        let dbusUninstalled = false;
        let dbusError = null;
        let diskResult = {removed: false, existed: false};
        let diskError = null;

        try {
            if (this._shell.isConnected && ext.inShell && typeof this._shell.uninstallExtension === 'function') {
                try {
                    dbusUninstalled = await this._shell.uninstallExtension(ext.uuid, cancellable);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    dbusError = err;
                }
            }

            try {
                diskResult = await this._removeExtensionDir(ext.uuid, {cancellable});
            } catch (err) {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    throw err;
                diskError = err;
            }
        } finally {
            this._commandScopes.delete(commandScope);
            commandScope.dispose();
        }

        if (diskError && !dbusUninstalled)
            return {ok: false, error: diskError};

        if (!dbusUninstalled && dbusError && !diskResult?.removed && !diskResult?.existed)
            return {ok: false, error: dbusError};

        return {ok: true, error: null};
    }

    async _handleUninstallExtension(ext) {
        if (
            !ext?.uuid ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name || ext.uuid;
        if (!isValidNomonUuid(ext.uuid)) {
            this._window?.showToast(`Invalid extension identifier for ${displayName}.`);
            return;
        }

        const hasSlug = ext.slug !== null && ext.slug !== undefined && ext.slug !== '';
        const useRepoScript = hasSlug && ext.inRepo !== false;
        if (useRepoScript && !isValidExtensionSlug(ext.slug)) {
            this._window?.showToast(`Invalid extension identifier for ${displayName}.`);
            return;
        }

        const confirmed = await this._window.confirmUninstall(displayName, ext.uuid, {
            inRepo: useRepoScript,
        });
        if (
            !confirmed ||
            this._tracker.disposed ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        this._activePackageActions.add(ext.uuid);
        try {
            await this._window.withActionLoading(
                'uninstall',
                async () => {
                    if (ext.status?.isActive && this._shell.isConnected) {
                        try {
                            await this._shell.disableExtension(ext.uuid);
                        } catch {
                            // Still remove installed files if disable fails
                        }
                    }

                    if (useRepoScript) {
                        const res = await this._installService.uninstallExtension(ext.slug);
                        if (this._tracker.disposed)
                            return;
                        this._window?.showToast(
                            res.ok
                                ? `Uninstalled ${displayName}`
                                : `Uninstall failed for ${displayName}: ${this._formatCommandFailure(res)}`
                        );
                    } else {
                        const res = await this._removeOrphanedExtension(ext);
                        if (this._tracker.disposed)
                            return;
                        if (res.ok && ext.uuid === 'focus@nomon.local' &&
                            typeof this._installService?.uninstallFocusAppLauncher === 'function') {
                            await this._installService.uninstallFocusAppLauncher().catch(() => {});
                            if (this._tracker.disposed)
                                return;
                        }
                        this._window?.showToast(
                            res.ok
                                ? `Uninstalled ${displayName}`
                                : `Uninstall failed for ${displayName}: ${this._formatErrorMessage(res.error)}`
                        );
                    }

                    this._clearExtensionSettingsCache();
                    await this._refresh();
                },
                'Uninstalling…',
                {uuid: ext.uuid}
            );
        } finally {
            this._activePackageActions.delete(ext.uuid);
        }
    }

    async _handleResetExtensionSettings(ext) {
        if (
            !ext?.uuid ||
            this._tracker.disposed ||
            !this._window ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name || ext.uuid;
        if (!isValidNomonUuid(ext.uuid) || !isValidNomonSchemaId(ext.settingsSchema)) {
            this._window?.showToast(`Cannot reset settings for ${displayName}: no local Nomon schema found.`);
            return;
        }

        const confirmed = await this._window.confirmResetExtensionSettings(displayName, ext.uuid);
        if (
            !confirmed ||
            this._tracker.disposed ||
            this._bulkPackageAction ||
            this._presetInProgress ||
            this._activePackageActions.has(ext.uuid) ||
            this._activeToggleActions.has(ext.uuid)
        )
            return;

        this._activePackageActions.add(ext.uuid);
        const executeReset = async () => {
            const res = this._settingsBackup.resetExtensionSettings(ext.uuid, ext.settingsSchema);
            if (this._tracker.disposed)
                return;
            if (!res?.ok) {
                this._window?.showToast(
                    `Failed to reset settings for ${displayName}: ${res?.error || 'Unable to reset settings.'}`,
                    5
                );
                return;
            }

            this._clearExtensionSettingsCache();

            const resetCount = Number.isInteger(res.resetCount) ? res.resetCount : 0;
            const failedKeys = Number.isInteger(res.failedKeys) ? res.failedKeys : 0;
            const keyNoun = resetCount === 1 ? 'setting' : 'settings';
            if (resetCount === 0 && failedKeys === 0) {
                this._window?.showToast(`No settings keys found to reset for ${displayName}`);
            } else if (failedKeys > 0) {
                this._window?.showToast(
                    `Reset ${resetCount} ${keyNoun} to defaults for ${displayName} (${failedKeys} locked)`,
                    5
                );
            } else {
                this._window?.showToast(
                    `Reset ${resetCount} ${keyNoun} to defaults for ${displayName}`,
                    4
                );
            }

            await this._refresh();
        };

        try {
            if (typeof this._window?.withActionLoading === 'function') {
                await this._window.withActionLoading(
                    'resetSettings',
                    executeReset,
                    'Resetting…',
                    {uuid: ext.uuid}
                );
            } else {
                await executeReset();
            }
        } finally {
            this._activePackageActions.delete(ext.uuid);
        }
    }

    async _runInstallAll() {
        if (this._hasActivePackageMutation())
            return;

        this._bulkPackageAction = 'installAll';
        try {
            await this._window.withActionLoading('installAll', async () => {
                const res = await this._installService.installAll();
                if (this._tracker.disposed)
                    return;
                this._window?.showToast(
                    res.ok ? 'All extensions installed' : `Install all failed: ${this._formatCommandFailure(res)}`
                );
                if (res.ok) {
                    this._clearExtensionSettingsCache();
                    this._notifyWaylandRestartIfNeeded();
                }
                await this._refresh();
            });
        } finally {
            this._bulkPackageAction = null;
        }
    }

    async _runUpdateAll() {
        if (this._hasActivePackageMutation())
            return;

        const eligible = getUpdatableRepoExtensions(this._extensions);
        if (eligible.length === 0) {
            this._window?.showToast('No installed repository extensions to update');
            return;
        }

        this._bulkPackageAction = 'updateAll';
        try {
            await this._window.withActionLoading('updateAll', async () => {
                const outcome = await this._installService.updateInstalledExtensions(eligible);
                if (this._tracker.disposed)
                    return;
                if (outcome.skipped) {
                    this._window?.showToast('No installed repository extensions to update');
                    return;
                }
                if (outcome.ok) {
                    this._clearExtensionSettingsCache();
                    this._window?.showToast(formatBulkUpdateSummary(outcome.updatedCount), 6);
                    this._notifyWaylandRestartIfNeeded();
                } else {
                    this._window?.showToast(
                        `Update all failed: ${this._formatCommandFailure(outcome.result)}`
                    );
                }
                await this._refresh();
            });
        } finally {
            this._bulkPackageAction = null;
        }
    }

    _notifyWaylandRestartIfNeeded() {
        if (GLib.getenv('XDG_SESSION_TYPE') === 'wayland')
            this._window?.showWaylandRestartBanner?.();
    }

    async _fetchExtensionLogs(ext) {
        const slug = ext.uuid.replace(/@nomon\.local$/i, '');
        const res = await this._runCommand([
            'journalctl',
            '--user',
            '-n',
            '200',
            '--no-pager',
            '-o',
            'cat',
            '/usr/bin/gnome-shell',
        ]);
        if (!res?.ok)
            return {ok: false, text: '', res};

        const lines = String(res.stdout ?? '')
            .split('\n')
            .filter(line => {
                const lower = line.toLowerCase();
                return lower.includes(ext.uuid.toLowerCase()) ||
                    lower.includes(`nomon-${slug.toLowerCase()}`) ||
                    lower.includes(`/${slug.toLowerCase()}@`);
            });
        return {
            ok: true,
            text: lines.slice(-100).join('\n'),
            res,
        };
    }

    async _buildDiagnosticsReport({focusExtension = null, recentLogs = null, cancellable = null} = {}) {
        const info = await this._systemInfo.collect({
            extensions: this._extensions,
            focusExtension,
            recentLogs,
            cancellable,
        });
        return formatDiagnosticsReport(info);
    }

    async _handleCopySystemDiagnostics() {
        if (this._tracker.disposed || !this._window || this._diagnosticsBusy)
            return;

        this._diagnosticsBusy = true;
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const report = await this._buildDiagnosticsReport({cancellable});
            if (this._tracker.disposed || scope.disposed)
                return;
            const copied = Boolean(this._window?.copyToClipboard?.(report));
            this._window?.showToast(
                copied ? 'System diagnostics copied to clipboard' : 'Clipboard is unavailable'
            );
        } finally {
            this._diagnosticsBusy = false;
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleCopyExtensionDiagnostics(ext) {
        if (!ext?.uuid || this._tracker.disposed || !this._window || this._diagnosticsBusy)
            return;

        this._diagnosticsBusy = true;
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            let recentLogs = '';
            try {
                const logResult = await this._fetchExtensionLogs(ext);
                if (logResult.ok)
                    recentLogs = logResult.text;
            } catch (err) {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                // Still copy system summary + extension error even if journalctl is unavailable
            }
            if (this._tracker.disposed || scope.disposed)
                return;

            const report = await this._buildDiagnosticsReport({
                focusExtension: ext,
                recentLogs,
                cancellable,
            });
            if (this._tracker.disposed || scope.disposed)
                return;

            const copied = Boolean(this._window?.copyToClipboard?.(report));
            this._window?.showToast(
                copied ? 'Diagnostics report copied to clipboard' : 'Clipboard is unavailable'
            );
        } finally {
            this._diagnosticsBusy = false;
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleShowLogs(ext) {
        if (!ext?.uuid || this._logsLoading)
            return;

        this._logsLoading = true;
        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.uuid;

        const loadLogs = async () => {
            let logResult;
            try {
                logResult = await this._fetchExtensionLogs(ext);
            } catch (err) {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || this._tracker.disposed)
                    return;
                console.error(`[Nomon Manager] Failed to load logs (${ext.uuid}):`, err);
                this._window?.showToast(
                    `Failed to load logs for ${displayName}: ${this._formatErrorMessage(err)}`
                );
                return;
            }
            if (this._tracker.disposed)
                return;
            if (!logResult?.ok) {
                this._window?.showToast(
                    `Failed to load logs for ${displayName}: ${this._formatCommandFailure(logResult?.res)}`
                );
                return;
            }
            this._window?.showLogsDialog(`${displayName} Logs`, logResult.text, {
                homeDir: this._systemInfo.getHomeDir(),
                onCopyWithSystemInfo: logText => this._buildDiagnosticsReport({
                    focusExtension: ext,
                    recentLogs: logText,
                }),
            });
        };

        try {
            if (typeof this._window?.withActionLoading === 'function')
                await this._window.withActionLoading('logs', loadLogs, 'Loading…');
            else
                await loadLogs();
        } finally {
            this._logsLoading = false;
        }
    }

    async _maybeShowFirstRunOnboarding() {
        if (this._tracker.disposed || !this._window || !this._managerState)
            return;
        const state = await this._managerState.load();
        if (this._tracker.disposed || !this._window)
            return;
        if (shouldShowOnboarding(state))
            this._handleOpenOnboarding({force: false});
    }

    _handleOpenOnboarding({force = false} = {}) {
        if (this._tracker.disposed || !this._window)
            return;
        const needsRelogin = this._extensions.some(ext => ext?.installedOnDisk && !ext?.shellInfo);
        this._window.showOnboardingDialog?.({
            needsRelogin,
            onApplyProfile: presetId => this._handleApplyPreset(presetId, {skipConfirm: !force}),
            onUpdateThemeConfig: nextConfig => this._themeConfigService?.save?.(nextConfig),
            onComplete: async profileId => {
                await this._managerState?.markOnboardingCompleted?.(profileId);
                this._window?.showToast('Quick setup complete');
            },
            onDismiss: () => {
                this._managerState?.markOnboardingCompleted?.(null).catch(() => {});
            },
        });
    }

    _getExtensionSettingsForUi(ext) {
        if (!ext?.uuid)
            return null;
        const slug = ext.uuid.split('@')[0];
        const schemaId = ext.repoMeta?.['settings-schema'] ||
            ext.installedMeta?.['settings-schema'] ||
            `org.gnome.shell.extensions.nomon-${slug}`;
        const schemaDir = this._settingsBackup?.getSchemaDir?.(ext.uuid);
        if (!schemaDir)
            return null;
        return this._readExtensionSettings(schemaId, schemaDir);
    }

    async _loadShortcutsHubOverview() {
        return this._refreshShortcutsOverview();
    }

    async _refreshShortcutsOverview() {
        if (this._tracker.disposed || !this._window)
            return null;
        if (this._shortcutsRefreshInFlight)
            return this._shortcutsRefreshInFlight;

        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        const promise = (async () => {
            try {
                const overview = await this._settingsBackup.collectShortcutOverview(
                    this._extensions,
                    cancellable
                );
                if (this._tracker.disposed || scope.disposed)
                    return null;
                this._window?.setShortcutsOverview?.(overview);
                return overview;
            } finally {
                this._commandScopes.delete(scope);
                scope.dispose();
                if (this._shortcutsRefreshInFlight === promise)
                    this._shortcutsRefreshInFlight = null;
            }
        })();
        this._shortcutsRefreshInFlight = promise;
        return promise;
    }

    async _handleApplyPreset(presetId, {skipConfirm = false} = {}) {
        const preset = EXTENSION_PRESETS.find(p => p.id === presetId);
        if (!preset || this._hasActivePackageMutation())
            return;

        const plan = computePresetChangePlan(presetId, this._extensions);
        if (!skipConfirm && plan && plan.toDisable.length > 0 && typeof this._window?.confirmPresetApply === 'function') {
            const confirmed = await this._window.confirmPresetApply(plan);
            if (!confirmed || this._tracker.disposed)
                return;
        }

        this._presetInProgress = true;
        try {
            const targetSet = new Set(preset.uuids);
            let changed = 0;
            for (const ext of this._extensions) {
                if (this._tracker.disposed)
                    return;
                if (!ext?.installedOnDisk || !ext.uuid)
                    continue;
                const shouldEnable = targetSet.has(ext.uuid);
                const isActive = ext.status ? Boolean(ext.status.isActive) : Boolean(ext.enabled);
                if (isActive === shouldEnable)
                    continue;
                try {
                    const ok = shouldEnable
                        ? await this._shell.enableExtension(ext.uuid)
                        : await this._shell.disableExtension(ext.uuid);
                    if (ok !== false)
                        changed += 1;
                } catch {
                    // Best-effort per extension
                }
            }
            if (this._tracker.disposed)
                return;
            await this._refresh();
            if (this._tracker.disposed)
                return;
            this._window?.showToast(
                changed > 0
                    ? `Applied "${preset.label}" profile (${changed} updated)`
                    : `"${preset.label}" profile is already active`
            );
        } finally {
            this._presetInProgress = false;
        }
    }

    _readExtensionSettings(schemaId, schemaDir) {
        if (!schemaId || !schemaDir)
            return null;

        const cacheKey = `${schemaDir}\0${schemaId}`;
        if (this._extensionSettingsCache.has(cacheKey))
            return this._extensionSettingsCache.get(cacheKey);

        try {
            let source = this._schemaSourceCache.get(schemaDir);
            if (!source) {
                source = Gio.SettingsSchemaSource.new_from_directory(
                    schemaDir,
                    Gio.SettingsSchemaSource.get_default(),
                    false
                );
                this._schemaSourceCache.set(schemaDir, source);
            }
            const schema = source.lookup(schemaId, false);
            if (!schema) {
                this._extensionSettingsCache.set(cacheKey, null);
                return null;
            }
            const settings = new Gio.Settings({settings_schema: schema});
            this._extensionSettingsCache.set(cacheKey, settings);
            return settings;
        } catch {
            this._extensionSettingsCache.set(cacheKey, null);
            return null;
        }
    }

    _resolveBridgeSettings(bridge) {
        if (!bridge?.schemaId)
            return null;
        const primaryUuid = bridge.companions?.[0] ?? '';
        const slug = primaryUuid.split('@')[0] || '';
        const candidateDirs = [];
        if (primaryUuid) {
            candidateDirs.push(GLib.build_filenamev([
                GLib.get_home_dir(),
                '.local/share/gnome-shell/extensions',
                primaryUuid,
                'schemas',
            ]));
        }
        if (this._rootDir && primaryUuid) {
            candidateDirs.push(GLib.build_filenamev([this._rootDir, 'dist', primaryUuid, 'schemas']));
        }
        if (this._rootDir && slug) {
            candidateDirs.push(GLib.build_filenamev([this._rootDir, 'extensions', slug, 'schemas']));
        }

        for (const schemaDir of candidateDirs) {
            const settings = this._readExtensionSettings(bridge.schemaId, schemaDir);
            if (!settings)
                continue;
            const schema = settings.settings_schema;
            if (!schema || (typeof schema.has_key === 'function' && schema.has_key(bridge.schemaKey)))
                return settings;
        }
        return null;
    }

    _readSynergySchemaValues() {
        const values = {};
        for (const bridge of SYNERGY_BRIDGES) {
            const settings = this._resolveBridgeSettings(bridge);
            if (!settings)
                continue;
            try {
                if (!values[bridge.schemaId])
                    values[bridge.schemaId] = {};
                values[bridge.schemaId][bridge.schemaKey] = Boolean(settings.get_boolean(bridge.schemaKey));
            } catch {
                // Schema key unavailable
            }
        }
        return values;
    }

    _handleToggleSynergyBridge(bridgeId, desired) {
        const bridge = SYNERGY_BRIDGES.find(entry => entry.id === bridgeId);
        if (!bridge)
            return false;
        const settings = this._resolveBridgeSettings(bridge);
        if (!settings) {
            this._window?.showToast?.(`Could not update ${bridge.title}: schema unavailable.`);
            return false;
        }
        const nextValue = Boolean(desired);
        try {
            if (settings.get_boolean(bridge.schemaKey) !== nextValue)
                settings.set_boolean(bridge.schemaKey, nextValue);
            this._window?.setSynergySchemaValues?.(this._readSynergySchemaValues());
            this._window?.showToast?.(`${bridge.title} ${nextValue ? 'enabled' : 'disabled'}`);
            return true;
        } catch (err) {
            this._handleActionError(`toggle ${bridge.title}`, err);
            return false;
        }
    }

    _getIslandSettings(ext) {
        if (!ext?.installedOnDisk || ext.uuid !== 'island@nomon.local')
            return null;
        const home = GLib.get_home_dir();
        const schemaDir = GLib.build_filenamev([
            home,
            '.local/share/gnome-shell/extensions',
            ext.uuid,
            'schemas',
        ]);
        return this._readExtensionSettings('org.gnome.shell.extensions.nomon-island', schemaDir);
    }

    _readPillItemsSummary(ext) {
        const settings = this._getIslandSettings(ext);
        if (!settings)
            return null;
        return formatPillItemsSummary(settings.get_strv('pill-items'));
    }

    _handleOpenPillEditor(ext) {
        if (!this._window || this._tracker.disposed)
            return;
        const settings = this._getIslandSettings(ext);
        if (!settings) {
            this._window.showToast?.('Nomon Island settings schema could not be loaded.');
            return;
        }

        const writeItems = nextItems => {
            const cleaned = sanitizePillItems(nextItems);
            settings.set_strv('pill-items', cleaned);
            const wantWorkspace = cleaned.includes('workspace');
            if (settings.get_boolean('show-workspace-indicator') !== wantWorkspace)
                settings.set_boolean('show-workspace-indicator', wantWorkspace);
            const wantStats = cleaned.includes('stats');
            if (settings.get_boolean('show-system-stats') !== wantStats)
                settings.set_boolean('show-system-stats', wantStats);
            this._window?.updateState?.({extensions: this._extensions});
        };

        this._window.showPillEditorDialog?.({
            items: sanitizePillItems(settings.get_strv('pill-items')),
            onSaveItems: nextItems => writeItems(nextItems),
            onResetItems: () => {
                settings.reset('pill-items');
                settings.reset('show-workspace-indicator');
                settings.reset('show-system-stats');
                const resetItems = sanitizePillItems(settings.get_strv('pill-items'));
                this._window?.showToast?.('Compact pill layout reset to defaults');
                this._window?.updateState?.({extensions: this._extensions});
                return resetItems;
            },
        });
    }

    _readQuickSettingsSummary(ext) {
        if (!ext?.installedOnDisk || !ext?.uuid)
            return null;
        const home = GLib.get_home_dir();
        const schemaDir = GLib.build_filenamev([
            home,
            '.local/share/gnome-shell/extensions',
            ext.uuid,
            'schemas',
        ]);

        if (ext.uuid === 'island@nomon.local') {
            const settings = this._readExtensionSettings('org.gnome.shell.extensions.nomon-island', schemaDir);
            if (!settings)
                return null;
            const sections = settings.get_strv('expanded-sections');
            const shortcut = settings.get_strv('toggle-shelf-shortcut')?.[0] ?? 'disabled';
            return {
                title: 'Expanded Sections',
                subtitle: `${sections.length > 0 ? sections.join(', ') : 'none'} · Shelf shortcut: ${shortcut}`,
            };
        }

        if (ext.uuid === 'salah@nomon.local') {
            const settings = this._readExtensionSettings('org.gnome.shell.extensions.nomon-salah', schemaDir);
            if (!settings)
                return null;
            const configured = settings.get_boolean('location-configured');
            const method = settings.get_string('calculation-method');
            const lat = settings.get_double('latitude').toFixed(4);
            const lon = settings.get_double('longitude').toFixed(4);
            const hijriAdj = settings.get_int('hijri-adjustment');
            return {
                title: configured ? `Method: ${method} (${lat}, ${lon})` : 'Location not configured',
                subtitle: `Hijri adjustment: ${hijriAdj >= 0 ? `+${hijriAdj}` : hijriAdj} day`,
            };
        }

        return null;
    }

    async _handleShowShortcuts() {
        if (this._tracker.disposed || !this._window || this._shortcutsLoading)
            return;

        this._shortcutsLoading = true;
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const overview = await this._settingsBackup.collectShortcutOverview(
                this._extensions,
                cancellable
            );
            if (this._tracker.disposed || scope.disposed)
                return;
            this._window?.setShortcutsOverview?.(overview);
            this._window?.showShortcutsDialog?.(overview);
            this._shortcutsDialogOpen = true;
            this._syncShortcutsWatcher();
        } finally {
            this._shortcutsLoading = false;
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleSetShortcut({uuid, schemaId, key, accelerator = null, bindings = undefined} = {}) {
        if (this._tracker.disposed || !uuid || !schemaId || !key)
            return {ok: false, error: 'Invalid shortcut target.'};

        const targetBindings = bindings !== undefined
            ? bindings
            : (accelerator ? [accelerator] : []);
        const writeRes = this._settingsBackup.setShortcutBinding(uuid, schemaId, key, targetBindings);
        if (!writeRes?.ok) {
            const message = writeRes?.error || 'Could not update keyboard shortcut.';
            this._window?.showToast?.(`Failed to update shortcut: ${message}`);
            return {ok: false, error: message};
        }

        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const overview = await this._settingsBackup.collectShortcutOverview(
                this._extensions,
                cancellable
            );
            if (this._tracker.disposed || scope.disposed)
                return {ok: false, error: 'Cancelled'};
            this._window?.setShortcutsOverview?.(overview);
            return {ok: true, overview, bindings: writeRes.bindings};
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return {ok: false, error: 'Cancelled'};
            this._handleActionError('refresh keyboard shortcuts', err);
            return {ok: false, error: this._formatErrorMessage(err)};
        } finally {
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleResetShortcut({uuid, schemaId, key} = {}) {
        if (this._tracker.disposed || !uuid || !schemaId || !key)
            return {ok: false, error: 'Invalid shortcut target.'};

        const resetRes = this._settingsBackup.resetShortcutBinding(uuid, schemaId, key);
        if (!resetRes?.ok) {
            const message = resetRes?.error || 'Could not reset keyboard shortcut.';
            this._window?.showToast?.(`Failed to reset shortcut: ${message}`);
            return {ok: false, error: message};
        }

        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const overview = await this._settingsBackup.collectShortcutOverview(
                this._extensions,
                cancellable
            );
            if (this._tracker.disposed || scope.disposed)
                return {ok: false, error: 'Cancelled'};
            this._window?.setShortcutsOverview?.(overview);
            return {ok: true, overview, bindings: resetRes.bindings};
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return {ok: false, error: 'Cancelled'};
            this._handleActionError('refresh keyboard shortcuts', err);
            return {ok: false, error: this._formatErrorMessage(err)};
        } finally {
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleExportSettings() {
        if (this._tracker.disposed || !this._window || this._settingsTransferBusy)
            return;

        this._settingsTransferBusy = true;
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const filePath = await this._window.pickExportSettingsFile({cancellable});
            if (!filePath || this._tracker.disposed || scope.disposed)
                return;

            await this._window.withActionLoading('exportSettings', async () => {
                const themeConfig = this._themeConfigService?.getConfig?.() ?? null;
                const enabledExtensions = this._extensions
                    .filter(ext => ext?.uuid && ext?.installedOnDisk && (ext.status ? ext.status.isActive : ext.enabled))
                    .map(ext => ext.uuid);
                const res = await this._settingsBackup.exportToFile(
                    filePath,
                    this._extensions,
                    cancellable,
                    {themeConfig, enabledExtensions}
                );
                if (this._tracker.disposed || scope.disposed)
                    return;
                const fileName = GLib.path_get_basename(filePath);
                const extNoun = res.extensionCount === 1 ? 'extension' : 'extensions';
                this._window?.showToast(
                    res.extensionCount > 0
                        ? `Exported ${res.keyCount} settings (${res.extensionCount} ${extNoun}) to ${fileName}`
                        : `Exported empty backup to ${fileName} (no installed extension schemas found)`,
                    4
                );
            }, 'Exporting…');
        } finally {
            this._settingsTransferBusy = false;
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleImportSettings() {
        if (this._tracker.disposed || !this._window || this._settingsTransferBusy)
            return;

        this._settingsTransferBusy = true;
        const scope = this._tracker.createScope();
        this._commandScopes.add(scope);
        const cancellable = scope.createCancellable();
        try {
            const filePath = await this._window.pickImportSettingsFile({cancellable});
            if (!filePath || this._tracker.disposed || scope.disposed)
                return;

            const preview = await this._settingsBackup.previewImportFromFile(
                filePath,
                this._extensions,
                cancellable,
                {currentTheme: this._themeConfigService?.getConfig?.() ?? null}
            );
            if (this._tracker.disposed || scope.disposed)
                return;

            if (!preview.ok) {
                this._window?.showToast(`Cannot import settings: ${preview.error}`, 5);
                return;
            }

            const fileName = GLib.path_get_basename(filePath);
            const replan = preview.installedSchemas
                ? includeCustomCommands =>
                    planSettingsRestore(preview.payload, preview.installedSchemas, {
                        includeCustomCommands,
                        currentTheme: this._themeConfigService?.getConfig?.() ?? null,
                        extensions: this._extensions,
                    })
                : null;
            const confirmation = await this._window.confirmSettingsImport(preview.plan, {
                fileName,
                replan,
            });
            const confirmed = typeof confirmation === 'object' && confirmation !== null
                ? Boolean(confirmation.confirmed)
                : Boolean(confirmation);
            if (!confirmed || this._tracker.disposed || scope.disposed)
                return;

            const selectedPlan = (typeof confirmation === 'object' && confirmation !== null && confirmation.plan)
                ? confirmation.plan
                : (typeof confirmation === 'object' && confirmation !== null && confirmation.includeCustomCommands && replan
                    ? replan(true)
                    : preview.plan);

            await this._window.withActionLoading('importSettings', async () => {
                const result = await this._settingsBackup.applyRestorePlan(selectedPlan, cancellable, {
                    applyThemeFn: this._themeConfigService?.save
                        ? nextTheme => this._themeConfigService.save(nextTheme)
                        : null,
                    setExtensionEnabledFn: (uuid, desired) =>
                        desired ? this._shell.enableExtension(uuid) : this._shell.disableExtension(uuid),
                });
                if (this._tracker.disposed || scope.disposed)
                    return;
                this._window?.showToast(formatRestoreResultToast(result), 5);
                await this._refresh();
            }, 'Importing…');
        } finally {
            this._settingsTransferBusy = false;
            this._commandScopes.delete(scope);
            scope.dispose();
        }
    }

    async _handleRunTouchpadDiagnostics(cancellable = null) {
        if (this._tracker.disposed) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Manager disposed',
            });
        }
        return this._touchpadDiagnostics.diagnose({cancellable});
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
    const cliArgs = parseManagerCliArgs(ARGV);
    const rootDir = resolveManagerRootDir({argv: ARGV, moduleUrl: import.meta.url});
    const app = new NomonManagerApp(rootDir, {
        initialExtensionUuid: cliArgs.initialExtensionUuid,
    });
    app.run();
}
