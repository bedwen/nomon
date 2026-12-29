/**
 * shared/shellThemeService.js
 *
 * GNOME Shell runtime theme synchronizer.
 * Observes the shared Nomon theme config (`theme.json`) and GNOME desktop
 * `color-scheme` / `accent-color` / `high-contrast` preferences, writes scoped
 * `.nomon-<slug>-*` CSS overrides asynchronously to alternating cache files
 * `$XDG_CACHE_HOME/nomon/theme-<slug>-{a,b}.css` (so St.Theme never serves a
 * stale cached stylesheet for the same GFile URI), and attaches/detaches them
 * cleanly via `St.Theme.load_stylesheet()` / `unload_stylesheet()`.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {
    deleteFileNoFollowAsync,
    ensureDirectoryAsync,
    isRealDirectoryAsync,
    writeTextFile,
} from './async.js';
import {buildExtensionThemeOverrideCss} from './shellThemeCssLogic.js';
import {ThemeConfigService} from './themeConfigService.js';

const OWNER_DIR_MODE = 0o700;

function resolveDefaultCacheDir() {
    const cacheHome = GLib.get_user_cache_dir();
    return GLib.build_filenamev([cacheHome, 'nomon']);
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
        this._stSettings = stSettings !== undefined ? stSettings : (St.Settings?.get?.() ?? null);
        this._preferLightEnum = preferLightEnum ?? (St.SystemColorScheme?.PREFER_LIGHT ?? null);
        this._getThemeContext = getThemeContext ?? (() => {
            try {
                return global?.stage ? St.ThemeContext?.get_for_stage?.(global.stage) ?? null : null;
            } catch {
                return null;
            }
        });

        this._cancellable = tracker.createCancellable();
        this._cssQueue = Promise.resolve();
        this._lastCss = null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;
        this._applyingStylesheet = false;
        this._currentTheme = null;
        this._disposed = false;

        this._configService = new ThemeConfigService(tracker, {
            baseDir: configBaseDir,
            interfaceSettings,
            a11ySettings,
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
            this._tracker.connect(this._stSettings, 'notify::color-scheme', () => {
                this._configService?.notifyIfChanged();
            });
            this._tracker.connect(this._stSettings, 'notify::high-contrast', () => {
                this._configService?.notifyIfChanged();
            });
        }

        const themeContext = this._getThemeContext();
        if (themeContext && typeof themeContext.connect === 'function') {
            this._tracker.connect(themeContext, 'changed', () => {
                this._reattachIfThemeReplaced();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unloadCurrentStylesheet();
            for (const slotPath of this._slotPaths)
                deleteFileNoFollowAsync(slotPath).catch(() => {});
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
        return this._loadedPath ?? this._cssPath;
    }

    async reload() {
        if (this._disposed || !this._configService)
            return null;
        await this._configService.reload();
        return this.currentTheme;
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

        const task = this._cssQueue.then(() => this._applyCss(css));
        this._cssQueue = task.catch(() => {});
    }

    _findLoadedFiles(theme, targetPath) {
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

    _isPathLoadedOn(theme, targetPath) {
        return this._findLoadedFiles(theme, targetPath).length > 0;
    }

    _unloadAllSlotsFrom(theme) {
        if (!theme || typeof theme.unload_stylesheet !== 'function')
            return;
        for (const slotPath of this._slotPaths) {
            const matches = typeof theme.get_custom_stylesheets === 'function'
                ? this._findLoadedFiles(theme, slotPath)
                : [Gio.File.new_for_path(slotPath)];
            for (const file of matches) {
                try {
                    theme.unload_stylesheet(file);
                } catch {
                    // Slot was not loaded on this theme instance
                }
            }
        }
    }

    _reattachIfThemeReplaced() {
        if (this._disposed || this._applyingStylesheet || !this._loadedFile)
            return;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || theme === this._attachedTheme)
            return;

        this._applyingStylesheet = true;
        try {
            for (const slotPath of this._slotPaths) {
                if (slotPath !== this._loadedPath && this._isPathLoadedOn(theme, slotPath)) {
                    for (const staleFile of this._findLoadedFiles(theme, slotPath)) {
                        try {
                            theme.unload_stylesheet(staleFile);
                        } catch {
                            // Slot not loaded on replacement theme
                        }
                    }
                }
            }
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
        const currentTheme = this._getThemeContext?.()?.get_theme?.() ?? null;
        this._loadedFile = null;
        this._loadedPath = null;
        this._attachedTheme = null;

        this._applyingStylesheet = true;
        try {
            if (prevTheme)
                this._unloadAllSlotsFrom(prevTheme);
            if (currentTheme && currentTheme !== prevTheme)
                this._unloadAllSlotsFrom(currentTheme);
        } finally {
            this._applyingStylesheet = false;
        }

        for (const slotPath of this._slotPaths)
            deleteFileNoFollowAsync(slotPath).catch(() => {});
    }

    async _applyCss(css) {
        if (this._disposed)
            return;

        if (!css) {
            this._unloadCurrentStylesheet();
            return;
        }

        const nextSlot = this._slotIndex % this._slotPaths.length;
        this._slotIndex = (this._slotIndex + 1) % this._slotPaths.length;
        const nextPath = this._slotPaths[nextSlot];
        const prevPath = this._loadedPath;

        try {
            await ensureDirectoryAsync(this._cacheDir, this._cancellable, OWNER_DIR_MODE);
            const dirSafe = await isRealDirectoryAsync(this._cacheDir, this._cancellable);
            if (!dirSafe || this._disposed)
                return;

            await writeTextFile(nextPath, css, {
                cancellable: this._cancellable,
                privateOnly: true,
            });
        } catch (err) {
            if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`[Nomon ${this._slug}] Failed to write theme CSS: ${err?.message ?? err}`);
            return;
        }

        if (this._disposed) {
            deleteFileNoFollowAsync(nextPath).catch(() => {});
            return;
        }

        // Re-read current theme AFTER awaiting disk I/O so we never unload
        // from a stale St.Theme replaced by Main.loadTheme() on color-scheme changes.
        const attachedTheme = this._attachedTheme;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || typeof theme.load_stylesheet !== 'function')
            return;

        const nextFile = Gio.File.new_for_path(nextPath);
        this._applyingStylesheet = true;
        try {
            if (attachedTheme && attachedTheme !== theme)
                this._unloadAllSlotsFrom(attachedTheme);
            this._unloadAllSlotsFrom(theme);
            if (!this._isPathLoadedOn(theme, nextPath))
                theme.load_stylesheet(nextFile);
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
