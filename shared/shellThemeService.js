/**
 * shared/shellThemeService.js
 *
 * GNOME Shell runtime theme synchronizer.
 * Observes the shared Nomon theme config (`theme.json`) and GNOME desktop
 * `color-scheme` / `accent-color` / `high-contrast` preferences, writes scoped
 * `.nomon-<slug>-*` CSS overrides asynchronously to
 * `$XDG_CACHE_HOME/nomon/theme-<slug>.css`, and attaches/detaches them cleanly
 * via `St.Theme.load_stylesheet()` / `unload_stylesheet()`.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {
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
        this._cssPath = GLib.build_filenamev([this._cacheDir, `theme-${slug}.css`]);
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
        return this._cssPath;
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

    _reattachIfThemeReplaced() {
        if (this._disposed || this._applyingStylesheet || !this._loadedFile)
            return;
        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || theme === this._attachedTheme)
            return;

        this._applyingStylesheet = true;
        try {
            theme.load_stylesheet(this._loadedFile);
            this._attachedTheme = theme;
        } catch {
            // Theme object unavailable or rejected stylesheet
        } finally {
            this._applyingStylesheet = false;
        }
    }

    _unloadCurrentStylesheet() {
        const file = this._loadedFile;
        const theme = this._attachedTheme;
        this._loadedFile = null;
        this._attachedTheme = null;

        if (!file || !theme)
            return;

        this._applyingStylesheet = true;
        try {
            theme.unload_stylesheet(file);
        } catch {
            // Already unloaded or theme disposed
        } finally {
            this._applyingStylesheet = false;
        }
    }

    async _applyCss(css) {
        if (this._disposed)
            return;

        if (!css) {
            this._unloadCurrentStylesheet();
            return;
        }

        try {
            await ensureDirectoryAsync(this._cacheDir, this._cancellable, OWNER_DIR_MODE);
            const dirSafe = await isRealDirectoryAsync(this._cacheDir, this._cancellable);
            if (!dirSafe || this._disposed)
                return;

            await writeTextFile(this._cssPath, css, {
                cancellable: this._cancellable,
                privateOnly: true,
            });
        } catch {
            return;
        }

        if (this._disposed)
            return;

        const theme = this._getThemeContext?.()?.get_theme?.() ?? null;
        if (!theme || typeof theme.load_stylesheet !== 'function')
            return;

        const nextFile = Gio.File.new_for_path(this._cssPath);
        this._applyingStylesheet = true;
        try {
            if (this._loadedFile && this._attachedTheme) {
                try {
                    this._attachedTheme.unload_stylesheet(this._loadedFile);
                } catch {
                    // Previous stylesheet already unloaded
                }
            }
            theme.load_stylesheet(nextFile);
            this._loadedFile = nextFile;
            this._attachedTheme = theme;
        } catch {
            this._loadedFile = null;
            this._attachedTheme = null;
        } finally {
            this._applyingStylesheet = false;
        }
    }
}
