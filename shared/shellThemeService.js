/**
 * shared/shellThemeService.js
 *
 * GNOME Shell runtime theme synchronizer.
 * Observes the shared Nomon theme config (`theme.json`) and GNOME desktop
 * `color-scheme` / `accent-color` / `high-contrast` preferences, writes scoped
 * `.nomon-<slug>-*` CSS overrides asynchronously to alternating cache files
 * (so St.Theme never serves a stale cached stylesheet for the same GFile URI),
 * and attaches/detaches them cleanly via `St.Theme.load_stylesheet()` /
 * `unload_stylesheet()` using load-before-unload swapping.
 *
 * Extensions using the default shared cache and config directories register
 * with a version-compatible process-wide SharedStylesheetCoordinator on
 * `globalThis` so all active extensions coalesce into a single combined
 * stylesheet (`theme-combined-{a,b}.css`) per theme update.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    deleteFileNoFollowAsync,
    ensureDirectoryAsync,
    isRealDirectoryAsync,
    writeTextFile,
} from './async.js';
import {ResourceTracker} from './lifecycle.js';
import {buildExtensionThemeOverrideCss} from './shellThemeCssLogic.js';
import {ThemeConfigService} from './themeConfigService.js';

let cachedSt = undefined;
let stLoadPromise = null;

function loadStAsync() {
    if (cachedSt !== undefined)
        return Promise.resolve(cachedSt);
    if (!stLoadPromise) {
        stLoadPromise = import('gi://St')
            .then(m => {
                cachedSt = m.default ?? null;
                return cachedSt;
            })
            .catch(() => {
                cachedSt = null;
                return null;
            });
    }
    return stLoadPromise;
}

const OWNER_DIR_MODE = 0o700;
const COORDINATOR_VERSION = 1;
export const SHARED_COORDINATOR_SYMBOL = Symbol.for('nomon.shellThemeCoordinator.v1');

function resolveDefaultCacheDir() {
    const cacheHome = GLib.get_user_cache_dir();
    return GLib.build_filenamev([cacheHome, 'nomon']);
}

function defaultGetThemeContext() {
    try {
        return global?.stage && cachedSt
            ? cachedSt.ThemeContext?.get_for_stage?.(global.stage) ?? null
            : null;
    } catch {
        return null;
    }
}

function findLoadedFilesOnTheme(theme, targetPath) {
    if (!theme || !targetPath)
        return [];
    if (typeof theme.get_custom_stylesheets !== 'function')
        return [];
    try {
        const list = theme.get_custom_stylesheets();
        if (!Array.isArray(list))
            return [];
        return list.filter(f => {
            try {
                return Boolean(f && typeof f.get_path === 'function' && f.get_path() === targetPath);
            } catch {
                return false;
            }
        });
    } catch {
        return [];
    }
}

function unloadSlotsFromTheme(theme, slotPaths, excludePath = null, fallbackFile = null) {
    if (!theme || typeof theme.unload_stylesheet !== 'function')
        return;

    if (typeof theme.get_custom_stylesheets !== 'function') {
        if (fallbackFile) {
            try {
                theme.unload_stylesheet(fallbackFile);
            } catch {
                // Slot was not loaded on this theme instance
            }
        }
        return;
    }

    for (const slotPath of slotPaths) {
        if (excludePath && slotPath === excludePath)
            continue;
        const matches = findLoadedFilesOnTheme(theme, slotPath);
        for (const file of matches) {
            try {
                theme.unload_stylesheet(file);
            } catch {
                // Slot was not loaded on this theme instance
            }
        }
    }
}

function isCompatibleCoordinator(candidate) {
    return Boolean(
        candidate &&
        candidate.version === COORDINATOR_VERSION &&
        typeof candidate.register === 'function' &&
        typeof candidate.setFragment === 'function' &&
        typeof candidate.unregister === 'function' &&
        typeof candidate.getLoadedPath === 'function'
    );
}

/**
 * Process-wide stylesheet coordinator that merges `.nomon-<slug>-*` CSS
 * fragments from all registered extensions into alternating
 * `theme-combined-{a,b}.css` cache files and applies them with
 * load-before-unload swapping.
 */
export class SharedStylesheetCoordinator {
    /**
     * @param {object} [options]
     * @param {string|null} [options.cacheDir=null]
     * @param {(() => object|null)|null} [options.getThemeContext=null]
     * @param {typeof writeTextFile} [options.writeFile=writeTextFile]
     * @param {((coordinator: SharedStylesheetCoordinator) => void)|null} [options.onEmpty=null]
     */
    constructor({
        cacheDir = null,
        getThemeContext = null,
        writeFile = writeTextFile,
        onEmpty = null,
    } = {}) {
        this.version = COORDINATOR_VERSION;
        this._cacheDir = cacheDir || resolveDefaultCacheDir();
        this._slotPaths = [
            GLib.build_filenamev([this._cacheDir, 'theme-combined-a.css']),
            GLib.build_filenamev([this._cacheDir, 'theme-combined-b.css']),
        ];
        this._slotIndex = 0;
        this._getThemeContext = typeof getThemeContext === 'function'
            ? getThemeContext
            : defaultGetThemeContext;
        this._writeFile = typeof writeFile === 'function' ? writeFile : writeTextFile;
        this._onEmpty = onEmpty;

        this._clients = new Map();
        this._tracker = null;
        this._cancellable = null;
        this._flushSourceId = 0;
        this._applyQueue = Promise.resolve();
        this._latestDesiredCss = null;
        this._appliedCss = null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;
        this._applyingStylesheet = false;
    }

    get clientCount() {
        return this._clients.size;
    }

    get defaultCssPath() {
        return this._slotPaths[0];
    }

    getLoadedPath() {
        return this._loadedPath;
    }

    register(clientToken, slug) {
        if (!clientToken || this._clients.has(clientToken))
            return;

        const wasEmpty = this._clients.size === 0;
        this._clients.set(clientToken, {slug: String(slug ?? ''), css: ''});

        if (wasEmpty) {
            this._tracker = new ResourceTracker();
            this._cancellable = this._tracker.createCancellable();
            this._bindThemeContext();
        }
    }

    _bindThemeContext() {
        if (!this._tracker || this._tracker.disposed)
            return;
        const themeContext = this._getThemeContext?.() ?? null;
        if (themeContext && typeof themeContext.connect === 'function') {
            this._tracker.connect(themeContext, 'changed', () => {
                this._reattachIfThemeReplaced();
            });
            return;
        }
        if (this._getThemeContext === defaultGetThemeContext && cachedSt === undefined) {
            const tracker = this._tracker;
            loadStAsync().then(() => {
                if (this._tracker !== tracker || tracker.disposed || this._clients.size === 0)
                    return;
                const resolvedContext = this._getThemeContext?.() ?? null;
                if (resolvedContext && typeof resolvedContext.connect === 'function') {
                    tracker.connect(resolvedContext, 'changed', () => {
                        this._reattachIfThemeReplaced();
                    });
                }
            }).catch(() => {});
        }
    }

    setFragment(clientToken, css) {
        const entry = this._clients.get(clientToken);
        if (!entry)
            return;

        const normalizedCss = css || '';
        if (entry.css === normalizedCss)
            return;

        entry.css = normalizedCss;
        this._scheduleFlush();
    }

    unregister(clientToken) {
        const entry = this._clients.get(clientToken);
        if (!entry)
            return;

        this._clients.delete(clientToken);

        if (this._clients.size === 0) {
            this._flushSourceId = 0;
            if (this._tracker) {
                this._tracker.dispose();
                this._tracker = null;
            }
            this._cancellable = null;
            this._latestDesiredCss = '';
            this._appliedCss = null;
            this._unloadCurrentStylesheet();
            this._onEmpty?.(this);
            return;
        }

        if (entry.css !== '')
            this._scheduleFlush();
    }

    async whenIdle() {
        while (this._flushSourceId) {
            await new Promise(resolve => {
                GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });
        }
        await this._applyQueue;
    }

    _buildCombinedCss() {
        const fragments = [];
        const entries = Array.from(this._clients.values())
            .sort((a, b) => a.slug.localeCompare(b.slug));
        for (const entry of entries) {
            if (entry.css)
                fragments.push(entry.css);
        }
        return fragments.join('\n\n');
    }

    _scheduleFlush() {
        if (this._clients.size === 0 || !this._tracker || this._tracker.disposed)
            return;
        if (this._flushSourceId)
            return;

        this._flushSourceId = this._tracker.idle(() => {
            this._flushSourceId = 0;
            this._enqueueApply();
            return false;
        }, GLib.PRIORITY_DEFAULT_IDLE);
    }

    _enqueueApply() {
        if (this._clients.size === 0)
            return;

        const combined = this._buildCombinedCss();
        if (combined === this._latestDesiredCss)
            return;

        this._latestDesiredCss = combined;
        const task = this._applyQueue.then(() => this._applyCombinedCss(combined));
        this._applyQueue = task.catch(() => {});
    }

    _isPathLoadedOn(theme, targetPath) {
        return findLoadedFilesOnTheme(theme, targetPath).length > 0;
    }

    _reattachIfThemeReplaced() {
        if (this._clients.size === 0 || this._applyingStylesheet || !this._loadedFile)
            return;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || theme === this._attachedTheme)
            return;

        this._applyingStylesheet = true;
        try {
            unloadSlotsFromTheme(theme, this._slotPaths, this._loadedPath);
            // Main.loadTheme() copies existing custom_stylesheets onto the new
            // St.Theme. Calling load_stylesheet() again duplicates the entry in
            // libst and leaves an orphaned NULL slot on unload.
            if (this._isPathLoadedOn(theme, this._loadedPath)) {
                this._attachedTheme = theme;
                return;
            }
            theme.load_stylesheet(this._loadedFile);
            this._attachedTheme = theme;
        } catch (err) {
            console.warn(`[Nomon theme] Failed to reattach combined theme stylesheet: ${err?.message ?? err}`);
        } finally {
            this._applyingStylesheet = false;
        }
    }

    _unloadCurrentStylesheet() {
        const prevTheme = this._attachedTheme;
        const prevFile = this._loadedFile;
        const hadLoaded = Boolean(this._loadedPath || prevTheme);
        const currentTheme = this._getThemeContext?.()?.get_theme?.() ?? null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;

        if (hadLoaded) {
            this._applyingStylesheet = true;
            try {
                if (prevTheme)
                    unloadSlotsFromTheme(prevTheme, this._slotPaths, null, prevFile);
                if (currentTheme && currentTheme !== prevTheme)
                    unloadSlotsFromTheme(currentTheme, this._slotPaths, null, prevFile);
            } finally {
                this._applyingStylesheet = false;
            }
        }

        for (const slotPath of this._slotPaths)
            deleteFileNoFollowAsync(slotPath).catch(() => {});
    }

    async _applyCombinedCss(css) {
        if (this._clients.size === 0 || css !== this._latestDesiredCss)
            return;

        if (!css) {
            this._appliedCss = '';
            this._unloadCurrentStylesheet();
            return;
        }

        if (css === this._appliedCss && this._loadedPath) {
            const currentTheme = this._getThemeContext?.()?.get_theme?.() ?? null;
            if (
                currentTheme &&
                currentTheme === this._attachedTheme &&
                this._isPathLoadedOn(currentTheme, this._loadedPath)
            ) {
                return;
            }
        }

        const nextSlot = this._slotIndex % this._slotPaths.length;
        this._slotIndex = (this._slotIndex + 1) % this._slotPaths.length;
        const nextPath = this._slotPaths[nextSlot];
        const prevPath = this._loadedPath;
        const prevFile = this._loadedFile;

        try {
            await ensureDirectoryAsync(this._cacheDir, this._cancellable, OWNER_DIR_MODE);
            const dirSafe = await isRealDirectoryAsync(this._cacheDir, this._cancellable);
            if (!dirSafe || this._clients.size === 0 || css !== this._latestDesiredCss)
                return;

            await this._writeFile(nextPath, css, {
                cancellable: this._cancellable,
                privateOnly: true,
            });
        } catch (err) {
            if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`[Nomon theme] Failed to write combined theme CSS: ${err?.message ?? err}`);
            return;
        }

        if (this._clients.size === 0 || css !== this._latestDesiredCss) {
            deleteFileNoFollowAsync(nextPath).catch(() => {});
            return;
        }

        // Re-read current theme AFTER awaiting disk I/O so we never unload
        // from a stale St.Theme replaced by Main.loadTheme() on color-scheme changes.
        if (this._getThemeContext === defaultGetThemeContext && cachedSt === undefined)
            await loadStAsync();
        if (this._clients.size === 0 || css !== this._latestDesiredCss) {
            deleteFileNoFollowAsync(nextPath).catch(() => {});
            return;
        }
        const attachedTheme = this._attachedTheme;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || typeof theme.load_stylesheet !== 'function')
            return;

        const nextFile = Gio.File.new_for_path(nextPath);
        this._applyingStylesheet = true;
        try {
            if (!this._isPathLoadedOn(theme, nextPath))
                theme.load_stylesheet(nextFile);
            unloadSlotsFromTheme(
                theme,
                this._slotPaths,
                nextPath,
                prevPath && prevPath !== nextPath ? prevFile : null
            );
            if (attachedTheme && attachedTheme !== theme)
                unloadSlotsFromTheme(attachedTheme, this._slotPaths, null, prevFile);
            this._loadedFile = nextFile;
            this._loadedPath = nextPath;
            this._attachedTheme = theme;
            this._appliedCss = css;
        } catch (err) {
            this._loadedFile = null;
            this._loadedPath = null;
            this._attachedTheme = null;
            this._appliedCss = null;
            console.warn(`[Nomon theme] Failed to load theme stylesheet ${nextPath}: ${err?.message ?? err}`);
            return;
        } finally {
            this._applyingStylesheet = false;
        }

        if (prevPath && prevPath !== nextPath)
            deleteFileNoFollowAsync(prevPath).catch(() => {});
    }
}

function getOrCreateGlobalCoordinator() {
    const existing = globalThis[SHARED_COORDINATOR_SYMBOL];
    if (isCompatibleCoordinator(existing))
        return existing;

    const created = new SharedStylesheetCoordinator({
        onEmpty: coord => {
            if (globalThis[SHARED_COORDINATOR_SYMBOL] === coord)
                delete globalThis[SHARED_COORDINATOR_SYMBOL];
        },
    });
    globalThis[SHARED_COORDINATOR_SYMBOL] = created;
    return created;
}

export class ShellThemeService {
    /**
     * @param {import('./lifecycle.js').ResourceTracker} tracker
     * @param {string} slug Extension slug (e.g. `'island'`, `'clip'`, `'focus'`).
     * @param {object} [options]
     * @param {(resolved: object) => void} [options.onThemeChanged]
     * @param {string|null} [options.configBaseDir=null]
     * @param {string|null} [options.cacheBaseDir=null]
     * @param {object|null} [options.stSettings]
     * @param {number|null} [options.preferLightEnum=null]
     * @param {(() => object|null)|null} [options.getThemeContext=null]
     * @param {Gio.Settings|null} [options.interfaceSettings]
     * @param {Gio.Settings|null} [options.a11ySettings]
     * @param {SharedStylesheetCoordinator|null} [options.coordinator=null]
     * @param {typeof writeTextFile} [options.writeFile=writeTextFile]
     * @param {boolean} [options.autoLoad=true]
     * @param {boolean} [options.watchFile=true]
     */
    constructor(tracker, slug, {
        onThemeChanged = null,
        configBaseDir = null,
        cacheBaseDir = null,
        stSettings = undefined,
        preferLightEnum = null,
        getThemeContext = null,
        interfaceSettings = undefined,
        a11ySettings = undefined,
        coordinator = null,
        writeFile = writeTextFile,
        autoLoad = true,
        watchFile = true,
    } = {}) {
        this._tracker = tracker;
        this._slug = slug;
        this._onThemeChanged = onThemeChanged;
        this._cacheDir = cacheBaseDir || resolveDefaultCacheDir();
        this._slotPaths = [
            GLib.build_filenamev([this._cacheDir, `theme-${slug}-a.css`]),
            GLib.build_filenamev([this._cacheDir, `theme-${slug}-b.css`]),
        ];
        this._slotIndex = 0;
        this._cssPath = this._slotPaths[0];
        this._stSettings = stSettings !== undefined ? stSettings : (cachedSt?.Settings?.get?.() ?? null);
        this._preferLightEnum = preferLightEnum ?? (cachedSt?.SystemColorScheme?.PREFER_LIGHT ?? null);
        this._getThemeContext = getThemeContext ?? defaultGetThemeContext;
        this._writeFile = typeof writeFile === 'function' ? writeFile : writeTextFile;

        const useDefaultSharedCoordinator =
            coordinator === null &&
            cacheBaseDir === null &&
            configBaseDir === null &&
            getThemeContext === null;

        this._coordinator = coordinator !== null
            ? coordinator
            : (useDefaultSharedCoordinator ? getOrCreateGlobalCoordinator() : null);

        this._cancellable = tracker.createCancellable();
        this._cssQueue = Promise.resolve();
        this._lastCss = null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;
        this._applyingStylesheet = false;
        this._currentTheme = null;
        this._disposed = false;

        if (this._coordinator)
            this._coordinator.register(this, this._slug);

        this._configService = new ThemeConfigService(tracker, {
            baseDir: configBaseDir,
            interfaceSettings,
            a11ySettings,
            autoLoad,
            watchFile,
            getExtraGnomeTheme: () => {
                if (!this._stSettings)
                    return null;
                const extra = {};
                if (
                    this._stSettings.color_scheme !== undefined &&
                    this._preferLightEnum !== null &&
                    this._preferLightEnum !== undefined
                ) {
                    extra.dark = this._stSettings.color_scheme !== this._preferLightEnum;
                }
                if (typeof this._stSettings.high_contrast === 'boolean')
                    extra.highContrast = this._stSettings.high_contrast;
                return extra;
            },
            onChange: resolved => this._handleThemeUpdate(resolved),
        });

        if (this._stSettings && typeof this._stSettings.connect === 'function') {
            this._bindStSettings();
        } else if (stSettings === undefined && cachedSt === undefined) {
            loadStAsync().then(st => {
                if (this._disposed || !st)
                    return;
                this._stSettings = st.Settings?.get?.() ?? null;
                if (this._preferLightEnum === null)
                    this._preferLightEnum = st.SystemColorScheme?.PREFER_LIGHT ?? null;
                this._bindStSettings();
                this._configService?.notifyIfChanged();
            }).catch(() => {});
        }

        if (!this._coordinator) {
            const themeContext = this._getThemeContext();
            if (themeContext && typeof themeContext.connect === 'function') {
                this._tracker.connect(themeContext, 'changed', () => {
                    this._reattachIfThemeReplaced();
                });
            } else if (this._getThemeContext === defaultGetThemeContext && cachedSt === undefined) {
                loadStAsync().then(() => {
                    if (this._disposed)
                        return;
                    const resolvedContext = this._getThemeContext?.() ?? null;
                    if (resolvedContext && typeof resolvedContext.connect === 'function') {
                        this._tracker.connect(resolvedContext, 'changed', () => {
                            this._reattachIfThemeReplaced();
                        });
                    }
                }).catch(() => {});
            }
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            if (this._coordinator) {
                this._coordinator.unregister(this);
                this._coordinator = null;
            } else {
                this._unloadCurrentStylesheet();
                for (const slotPath of this._slotPaths)
                    deleteFileNoFollowAsync(slotPath).catch(() => {});
            }
            this._onThemeChanged = null;
            this._getThemeContext = null;
            this._stSettings = null;
            this._configService = null;
            this._currentTheme = null;
        });
    }

    get currentTheme() {
        return this._currentTheme ?? this._configService?.getResolvedTheme() ?? null;
    }

    get cssPath() {
        if (this._coordinator)
            return this._coordinator.getLoadedPath() ?? this._coordinator.defaultCssPath;
        return this._loadedPath ?? this._cssPath;
    }

    async reload() {
        if (this._disposed || !this._configService)
            return null;
        await this._configService.reload();
        return this.currentTheme;
    }

    async whenIdle() {
        if (this._coordinator) {
            await this._coordinator.whenIdle();
            return;
        }
        await this._cssQueue;
    }

    _bindStSettings() {
        if (!this._stSettings || typeof this._stSettings.connect !== 'function')
            return;
        this._tracker.connect(this._stSettings, 'notify::color-scheme', () => {
            this._configService?.notifyIfChanged();
        });
        this._tracker.connect(this._stSettings, 'notify::high-contrast', () => {
            this._configService?.notifyIfChanged();
        });
    }

    _handleThemeUpdate(resolvedTheme) {
        if (this._disposed || !resolvedTheme)
            return;

        this._currentTheme = resolvedTheme;
        this._onThemeChanged?.(resolvedTheme);

        const css = buildExtensionThemeOverrideCss(this._slug, resolvedTheme);
        if (css === this._lastCss)
            return;
        this._lastCss = css;

        if (this._coordinator) {
            this._coordinator.setFragment(this, css);
            return;
        }

        const task = this._cssQueue.then(() => this._applyCss(css));
        this._cssQueue = task.catch(() => {});
    }

    _isPathLoadedOn(theme, targetPath) {
        return findLoadedFilesOnTheme(theme, targetPath).length > 0;
    }

    _reattachIfThemeReplaced() {
        if (this._disposed || this._applyingStylesheet || !this._loadedFile)
            return;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || theme === this._attachedTheme)
            return;

        this._applyingStylesheet = true;
        try {
            unloadSlotsFromTheme(theme, this._slotPaths, this._loadedPath);
            // Main.loadTheme() copies existing custom_stylesheets onto the new
            // St.Theme. Calling load_stylesheet() again duplicates the entry in
            // libst and leaves an orphaned NULL slot on unload.
            if (this._isPathLoadedOn(theme, this._loadedPath)) {
                this._attachedTheme = theme;
                return;
            }
            theme.load_stylesheet(this._loadedFile);
            this._attachedTheme = theme;
        } catch (err) {
            console.warn(`[Nomon ${this._slug}] Failed to reattach theme stylesheet: ${err?.message ?? err}`);
        } finally {
            this._applyingStylesheet = false;
        }
    }

    _unloadCurrentStylesheet() {
        const prevTheme = this._attachedTheme;
        const prevFile = this._loadedFile;
        const hadLoaded = Boolean(this._loadedPath || prevTheme);
        const currentTheme = this._getThemeContext?.()?.get_theme?.() ?? null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;

        if (hadLoaded) {
            this._applyingStylesheet = true;
            try {
                if (prevTheme)
                    unloadSlotsFromTheme(prevTheme, this._slotPaths, null, prevFile);
                if (currentTheme && currentTheme !== prevTheme)
                    unloadSlotsFromTheme(currentTheme, this._slotPaths, null, prevFile);
            } finally {
                this._applyingStylesheet = false;
            }
        }

        for (const slotPath of this._slotPaths)
            deleteFileNoFollowAsync(slotPath).catch(() => {});
    }

    async _applyCss(css) {
        if (this._disposed || css !== this._lastCss)
            return;

        if (!css) {
            this._unloadCurrentStylesheet();
            return;
        }

        const nextSlot = this._slotIndex % this._slotPaths.length;
        this._slotIndex = (this._slotIndex + 1) % this._slotPaths.length;
        const nextPath = this._slotPaths[nextSlot];
        const prevPath = this._loadedPath;
        const prevFile = this._loadedFile;

        try {
            await ensureDirectoryAsync(this._cacheDir, this._cancellable, OWNER_DIR_MODE);
            const dirSafe = await isRealDirectoryAsync(this._cacheDir, this._cancellable);
            if (!dirSafe || this._disposed || css !== this._lastCss)
                return;

            await this._writeFile(nextPath, css, {
                cancellable: this._cancellable,
                privateOnly: true,
            });
        } catch (err) {
            if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`[Nomon ${this._slug}] Failed to write theme CSS: ${err?.message ?? err}`);
            return;
        }

        if (this._disposed || css !== this._lastCss) {
            deleteFileNoFollowAsync(nextPath).catch(() => {});
            return;
        }

        // Re-read current theme AFTER awaiting disk I/O so we never unload
        // from a stale St.Theme replaced by Main.loadTheme() on color-scheme changes.
        if (this._getThemeContext === defaultGetThemeContext && cachedSt === undefined)
            await loadStAsync();
        if (this._disposed || css !== this._lastCss) {
            deleteFileNoFollowAsync(nextPath).catch(() => {});
            return;
        }
        const attachedTheme = this._attachedTheme;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || typeof theme.load_stylesheet !== 'function')
            return;

        const nextFile = Gio.File.new_for_path(nextPath);
        this._applyingStylesheet = true;
        try {
            if (!this._isPathLoadedOn(theme, nextPath))
                theme.load_stylesheet(nextFile);
            unloadSlotsFromTheme(
                theme,
                this._slotPaths,
                nextPath,
                prevPath && prevPath !== nextPath ? prevFile : null
            );
            if (attachedTheme && attachedTheme !== theme)
                unloadSlotsFromTheme(attachedTheme, this._slotPaths, null, prevFile);
            this._loadedFile = nextFile;
            this._loadedPath = nextPath;
            this._cssPath = nextPath;
            this._attachedTheme = theme;
        } catch (err) {
            this._loadedFile = null;
            this._loadedPath = null;
            this._attachedTheme = null;
            console.warn(`[Nomon ${this._slug}] Failed to load theme stylesheet ${nextPath}: ${err?.message ?? err}`);
            return;
        } finally {
            this._applyingStylesheet = false;
        }

        if (prevPath && prevPath !== nextPath)
            deleteFileNoFollowAsync(prevPath).catch(() => {});
    }
}
