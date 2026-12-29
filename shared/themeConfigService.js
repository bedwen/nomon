/**
 * shared/themeConfigService.js
 *
 * Asynchronous reader/writer and file/GSettings observer for the shared
 * Nomon theme configuration (`$XDG_CONFIG_HOME/nomon/theme.json`).
 *
 * Works identically in GTK 4 / Libadwaita desktop tools and GNOME Shell
 * extensions with zero synchronous I/O and strict ResourceTracker cleanup.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    ensureDirectoryAsync,
    isRealDirectoryAsync,
    readTextFile,
    writeTextFile,
} from './async.js';
import {
    DEFAULT_THEME_CONFIG,
    normalizeThemeConfig,
    parseThemeConfigJson,
    resolveEffectiveTheme,
    serializeThemeConfig,
} from './themeLogic.js';

const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const COLOR_SCHEME_KEY = 'color-scheme';
const ACCENT_COLOR_KEY = 'accent-color';
const A11Y_INTERFACE_SCHEMA = 'org.gnome.desktop.a11y.interface';
const HIGH_CONTRAST_KEY = 'high-contrast';

const OWNER_DIR_MODE = 0o700;
const MAX_CONFIG_FILE_BYTES = 64 * 1024;
const MONITOR_DEBOUNCE_MS = 120;

function loadSchemaSettings(schemaId) {
    try {
        const source = Gio.SettingsSchemaSource.get_default();
        const schema = source?.lookup(schemaId, true);
        if (schema)
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // Schema unavailable in this environment
    }
    return null;
}

function safeReadString(settings, key, fallback = '') {
    if (!settings)
        return fallback;
    try {
        if (!settings.settings_schema || settings.settings_schema.has_key(key))
            return String(settings.get_string(key) ?? fallback);
    } catch {
        // Key unreadable in this environment
    }
    return fallback;
}

function safeReadBool(settings, key, fallback = false) {
    if (!settings)
        return fallback;
    try {
        if (!settings.settings_schema || settings.settings_schema.has_key(key))
            return Boolean(settings.get_boolean(key));
    } catch {
        // Key unreadable in this environment
    }
    return fallback;
}

function resolveDefaultConfigDir() {
    const configHome = GLib.get_user_config_dir();
    return GLib.build_filenamev([configHome, 'nomon']);
}

/**
 * Returns the canonical theme configuration file path.
 *
 * @param {string|null} [baseDir=null]
 * @returns {string}
 */
export function getThemeConfigPath(baseDir = null) {
    const dir = baseDir || resolveDefaultConfigDir();
    return GLib.build_filenamev([dir, 'theme.json']);
}

function buildStateFingerprint(resolvedTheme) {
    return JSON.stringify({
        variant: resolvedTheme.variant,
        hasCustomColors: resolvedTheme.hasCustomColors,
        surfaceHex: resolvedTheme.surfaceHex,
        accentHex: resolvedTheme.accentHex,
        config: resolvedTheme.config,
    });
}

export class ThemeConfigService {
    /**
     * @param {import('./lifecycle.js').ResourceTracker} tracker
     * @param {object} [options]
     * @param {(resolved: object, config: object, gnomeTheme: object) => void} [options.onChange]
     * @param {string|null} [options.baseDir=null]
     * @param {Gio.Settings|null} [options.interfaceSettings]
     * @param {Gio.Settings|null} [options.a11ySettings]
     * @param {(() => object|null)|null} [options.getExtraGnomeTheme=null]
     * @param {boolean} [options.autoLoad=true]
     * @param {boolean} [options.watchFile=true]
     */
    constructor(tracker, {
        onChange = null,
        baseDir = null,
        interfaceSettings = undefined,
        a11ySettings = undefined,
        getExtraGnomeTheme = null,
        autoLoad = true,
        watchFile = true,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._baseDir = baseDir || resolveDefaultConfigDir();
        this._configPath = getThemeConfigPath(this._baseDir);
        this._interfaceSettings = interfaceSettings !== undefined
            ? interfaceSettings
            : loadSchemaSettings(INTERFACE_SCHEMA);
        this._a11ySettings = a11ySettings !== undefined
            ? a11ySettings
            : loadSchemaSettings(A11Y_INTERFACE_SCHEMA);
        this._getExtraGnomeTheme = getExtraGnomeTheme;

        this._config = DEFAULT_THEME_CONFIG;
        this._writeQueue = Promise.resolve();
        this._cancellable = tracker.createCancellable();
        this._monitor = null;
        this._lastEmittedFingerprint = null;
        this._disposed = false;

        this._bindGnomeSettings();
        if (watchFile)
            this._startMonitor();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._getExtraGnomeTheme = null;
            this._interfaceSettings = null;
            this._a11ySettings = null;
            this._stopMonitor();
        });

        if (autoLoad)
            this.load().catch(() => {});
    }

    get path() {
        return this._configPath;
    }

    get baseDir() {
        return this._baseDir;
    }

    getConfig() {
        return this._config;
    }

    getGnomeThemeState() {
        const colorScheme = safeReadString(this._interfaceSettings, COLOR_SCHEME_KEY, 'default');
        const accentName = safeReadString(this._interfaceSettings, ACCENT_COLOR_KEY, 'blue');
        const gsettingsHc = safeReadBool(this._a11ySettings, HIGH_CONTRAST_KEY, false);
        const extra = typeof this._getExtraGnomeTheme === 'function'
            ? (this._getExtraGnomeTheme() ?? {})
            : {};

        const dark = typeof extra.dark === 'boolean'
            ? extra.dark
            : colorScheme.trim().toLowerCase() !== 'prefer-light';
        const highContrast = typeof extra.highContrast === 'boolean'
            ? extra.highContrast
            : gsettingsHc;

        return Object.freeze({
            colorScheme,
            dark,
            highContrast,
            accentName: (typeof extra.accentName === 'string' && extra.accentName.trim())
                ? extra.accentName.trim().toLowerCase()
                : (accentName || 'blue'),
            accentRgbaHex: extra.accentRgbaHex ?? null,
            surfaceHex: extra.surfaceHex ?? null,
        });
    }

    getResolvedTheme(systemThemeOverride = null) {
        const gnomeTheme = this.getGnomeThemeState();
        const systemTheme = systemThemeOverride ?? {
            dark: gnomeTheme.dark,
            highContrast: gnomeTheme.highContrast,
        };
        return resolveEffectiveTheme({
            systemTheme,
            themeConfig: this._config,
            gnomeTheme,
        });
    }

    _bindGnomeSettings() {
        if (this._interfaceSettings && typeof this._interfaceSettings.connect === 'function') {
            this._tracker.connect(this._interfaceSettings, `changed::${COLOR_SCHEME_KEY}`, () => {
                this.notifyIfChanged();
            });
            this._tracker.connect(this._interfaceSettings, `changed::${ACCENT_COLOR_KEY}`, () => {
                this.notifyIfChanged();
            });
        }

        if (this._a11ySettings && typeof this._a11ySettings.connect === 'function') {
            this._tracker.connect(this._a11ySettings, `changed::${HIGH_CONTRAST_KEY}`, () => {
                this.notifyIfChanged();
            });
        }
    }

    _startMonitor() {
        try {
            const file = Gio.File.new_for_path(this._configPath);
            this._monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            const scheduleReload = this._tracker.debounce(MONITOR_DEBOUNCE_MS, () => {
                if (!this._disposed)
                    this.reload().catch(() => {});
            });
            this._tracker.connect(this._monitor, 'changed', (_mon, _f, _other, eventType) => {
                if (
                    eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED ||
                    eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    eventType === Gio.FileMonitorEvent.DELETED ||
                    eventType === Gio.FileMonitorEvent.MOVED_IN
                ) {
                    scheduleReload();
                }
            });
        } catch {
            this._monitor = null;
        }
    }

    _stopMonitor() {
        if (!this._monitor)
            return;
        try {
            this._monitor.cancel();
        } catch {
            // Monitor already cancelled
        }
        this._monitor = null;
    }

    notifyIfChanged({force = false} = {}) {
        if (this._disposed)
            return null;
        const gnomeTheme = this.getGnomeThemeState();
        const resolved = resolveEffectiveTheme({
            systemTheme: {dark: gnomeTheme.dark, highContrast: gnomeTheme.highContrast},
            themeConfig: this._config,
            gnomeTheme,
        });
        const fingerprint = buildStateFingerprint(resolved);
        if (!force && this._lastEmittedFingerprint === fingerprint)
            return resolved;

        this._lastEmittedFingerprint = fingerprint;
        this._onChange?.(resolved, this._config, gnomeTheme);
        return resolved;
    }

    async load() {
        if (this._disposed)
            return this._config;

        let nextConfig = DEFAULT_THEME_CONFIG;
        try {
            const raw = await readTextFile(this._configPath, {
                cancellable: this._cancellable,
                noFollowSymlinks: true,
                maxBytes: MAX_CONFIG_FILE_BYTES,
            });
            nextConfig = parseThemeConfigJson(raw);
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return this._config;
            // Missing or unreadable file cleanly falls back to defaults
            nextConfig = DEFAULT_THEME_CONFIG;
        }

        if (this._disposed)
            return this._config;

        this._config = nextConfig;
        this.notifyIfChanged();
        return this._config;
    }

    async reload() {
        return this.load();
    }

    async save(nextConfig) {
        if (this._disposed)
            return this._config;

        const normalized = normalizeThemeConfig(nextConfig);
        this._config = normalized;
        this.notifyIfChanged();

        const payload = serializeThemeConfig(normalized);
        const task = this._writeQueue.then(async () => {
            if (this._disposed)
                return;
            await ensureDirectoryAsync(this._baseDir, this._cancellable, OWNER_DIR_MODE);
            const dirSafe = await isRealDirectoryAsync(this._baseDir, this._cancellable);
            if (!dirSafe) {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.PERMISSION_DENIED,
                    message: 'Refusing to write inside symlinked Nomon theme config directory',
                });
            }
            await writeTextFile(this._configPath, payload, {
                cancellable: this._cancellable,
                privateOnly: true,
            });
        });

        this._writeQueue = task.catch(() => {});
        await task;
        return normalized;
    }

    async reset() {
        return this.save(DEFAULT_THEME_CONFIG);
    }
}
