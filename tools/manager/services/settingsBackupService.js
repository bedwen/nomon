/**
 * tools/manager/services/settingsBackupService.js
 *
 * Asynchronous GSettings introspection, shortcut collection, and offline JSON
 * backup/restore service for Nomon Manager.
 *
 * Strictly scoped to installed @nomon.local extensions and their local
 * GSettings schemas (never reads or modifies system-wide keybinding schemas).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {mapWithConcurrency, readTextFile, writeTextFile} from '../../../shared/async.js';
import {ResourceTracker} from '../../../shared/lifecycle.js';
import {
    NOMON_SCHEMA_PREFIX,
    formatManagerDisplayName,
    isValidNomonSchemaId,
    isValidNomonUuid,
} from '../logic/extensionModel.js';
import {
    SUPPORTED_GSETTINGS_TYPES,
    buildBackupPayload,
    parseBackupJson,
    planSettingsRestore,
    serializeBackupPayload,
    updateContainsCustomCommand,
} from '../logic/settingsBackupModel.js';
import {
    buildShortcutOverview,
    isShortcutSchemaKey,
    normalizeAccelerator,
} from '../logic/shortcutsModel.js';
import {INSTALL_BASE} from './shellDbusService.js';

export const MAX_BACKUP_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap
export const DEFAULT_INSPECT_CONCURRENCY = 6;
export {NOMON_SCHEMA_PREFIX};

/**
 * Extracts a normalized range/enum constraint descriptor from a GSettings schema key.
 *
 * @param {Gio.SettingsSchemaKey} schemaKey
 * @returns {{kind: 'range', min: number, max: number}|{kind: 'enum', values: any[]}|null}
 */
function extractSchemaKeyRange(schemaKey) {
    if (!schemaKey || typeof schemaKey.get_range !== 'function')
        return null;

    try {
        const rangeVariant = schemaKey.get_range();
        if (!rangeVariant || typeof rangeVariant.get_child_value !== 'function')
            return null;

        const kindVariant = rangeVariant.get_child_value(0);
        const kind = typeof kindVariant.get_string === 'function'
            ? kindVariant.get_string()[0]
            : kindVariant.deepUnpack();

        const boxed = rangeVariant.get_child_value(1);
        const inner = typeof boxed.get_variant === 'function' ? boxed.get_variant() : boxed;
        const unpacked = typeof inner.deepUnpack === 'function' ? inner.deepUnpack() : inner;

        if (kind === 'range' && Array.isArray(unpacked) && unpacked.length === 2) {
            return {
                kind: 'range',
                min: unpacked[0],
                max: unpacked[1],
            };
        }

        if (kind === 'enum' && Array.isArray(unpacked)) {
            return {
                kind: 'enum',
                values: [...unpacked],
            };
        }

        return null;
    } catch {
        return null;
    }
}

/**
 * Safely unpacks a GLib.Variant into a plain JS value.
 *
 * @param {GLib.Variant|any} variant
 * @returns {any}
 */
function unpackVariantValue(variant) {
    if (variant === null || variant === undefined)
        return variant;
    if (typeof variant.recursiveUnpack === 'function')
        return variant.recursiveUnpack();
    if (typeof variant.deepUnpack === 'function')
        return variant.deepUnpack();
    if (typeof variant.unpack === 'function')
        return variant.unpack();
    return variant;
}

/**
 * Default local GSettings schema loader generalizing `Gio.SettingsSchemaSource.new_from_directory`.
 *
 * @param {string} schemaId
 * @param {string} schemaDir
 * @returns {{schema: Gio.SettingsSchema, settings: Gio.Settings}|null}
 */
export function loadLocalExtensionSchema(schemaId, schemaDir) {
    if (typeof schemaId !== 'string' || !schemaId.trim() || typeof schemaDir !== 'string' || !schemaDir.trim())
        return null;

    try {
        const source = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir,
            Gio.SettingsSchemaSource.get_default(),
            false
        );
        const schema = source.lookup(schemaId.trim(), false);
        if (!schema)
            return null;
        const settings = new Gio.Settings({settings_schema: schema});
        return {schema, settings};
    } catch {
        return null;
    }
}

/**
 * Service managing local @nomon.local GSettings inspection, shortcut discovery,
 * and asynchronous offline JSON backup/restore.
 */
export class SettingsBackupService {
    /**
     * @param {object} [options]
     * @param {string} [options.installBase=INSTALL_BASE]
     * @param {typeof readTextFile} [options.readTextFileFn=readTextFile]
     * @param {typeof writeTextFile} [options.writeTextFileFn=writeTextFile]
     * @param {typeof loadLocalExtensionSchema} [options.loadSchemaFn=loadLocalExtensionSchema]
     * @param {number} [options.maxImportBytes=MAX_BACKUP_FILE_BYTES]
     * @param {number} [options.inspectConcurrency=DEFAULT_INSPECT_CONCURRENCY]
     * @param {import('../../../shared/themeConfigService.js').ThemeConfigService|null} [options.themeConfigService=null]
     */
    constructor({
        installBase = INSTALL_BASE,
        readTextFileFn = readTextFile,
        writeTextFileFn = writeTextFile,
        loadSchemaFn = loadLocalExtensionSchema,
        maxImportBytes = MAX_BACKUP_FILE_BYTES,
        inspectConcurrency = DEFAULT_INSPECT_CONCURRENCY,
        themeConfigService = null,
    } = {}) {
        this._installBase = installBase;
        this._readTextFile = readTextFileFn;
        this._writeTextFile = writeTextFileFn;
        this._loadSchema = loadSchemaFn;
        this._maxImportBytes = maxImportBytes;
        this._inspectConcurrency = Number.isInteger(inspectConcurrency) && inspectConcurrency > 0
            ? inspectConcurrency
            : DEFAULT_INSPECT_CONCURRENCY;
        this._themeConfigService = themeConfigService;
    }

    async _readCurrentThemeConfig() {
        if (!this._themeConfigService)
            return null;
        if (typeof this._themeConfigService.load === 'function')
            return this._themeConfigService.load();
        if (typeof this._themeConfigService.getConfig === 'function')
            return this._themeConfigService.getConfig();
        return null;
    }

    /**
     * Returns the schemas directory path for an installed @nomon.local extension.
     *
     * @param {string} uuid
     * @returns {string|null}
     */
    getSchemaDir(uuid) {
        if (!isValidNomonUuid(uuid) || typeof this._installBase !== 'string' || !this._installBase.trim())
            return null;
        return GLib.build_filenamev([this._installBase, uuid, 'schemas']);
    }

    /**
     * Opens a local GSettings instance for a @nomon.local extension.
     *
     * @param {string} uuid
     * @param {string} schemaId
     * @returns {Gio.Settings|null}
     */
    openExtensionSettings(uuid, schemaId) {
        if (!isValidNomonUuid(uuid))
            return null;
        const schemaDir = this.getSchemaDir(uuid);
        if (!schemaDir)
            return null;
        const loaded = this._loadSchema(schemaId, schemaDir);
        return loaded?.settings ?? null;
    }

    /**
     * Resets all writable GSettings keys in a local `@nomon.local` extension schema
     * back to their schema defaults. Strictly rejects invalid UUIDs and non-Nomon
     * or system schemas, and batches writes asynchronously via `delay()` / `apply()`.
     *
     * @param {string} uuid
     * @param {string} schemaId
     * @returns {{ok: true, uuid: string, schemaId: string, resetCount: number, failedKeys: number}|{ok: false, error: string}}
     */
    resetExtensionSettings(uuid, schemaId) {
        if (!isValidNomonUuid(uuid))
            return {ok: false, error: 'Invalid extension UUID.'};

        const trimmedSchemaId = typeof schemaId === 'string' ? schemaId.trim() : '';
        if (!isValidNomonSchemaId(trimmedSchemaId))
            return {ok: false, error: 'Invalid extension schema ID.'};

        const schemaDir = this.getSchemaDir(uuid);
        if (!schemaDir)
            return {ok: false, error: 'Unable to locate local extension schema directory.'};

        const loaded = this._loadSchema(trimmedSchemaId, schemaDir);
        if (!loaded?.schema || !loaded?.settings)
            return {ok: false, error: 'Unable to load local extension schema.'};

        const {schema, settings} = loaded;
        if (typeof settings.reset !== 'function')
            return {ok: false, error: 'Extension settings instance does not support reset.'};

        const keys = typeof schema.list_keys === 'function' ? schema.list_keys() : [];
        let resetCount = 0;
        let failedKeys = 0;

        if (typeof settings.delay === 'function')
            settings.delay();

        for (const key of keys) {
            try {
                if (typeof settings.is_writable === 'function' && !settings.is_writable(key)) {
                    failedKeys += 1;
                    continue;
                }
                settings.reset(key);
                resetCount += 1;
            } catch {
                failedKeys += 1;
            }
        }

        if (resetCount > 0) {
            if (typeof settings.apply === 'function')
                settings.apply();
        } else if (typeof settings.revert === 'function') {
            settings.revert();
        }

        return {
            ok: true,
            uuid,
            schemaId: trimmedSchemaId,
            resetCount,
            failedKeys,
        };
    }

    /**
     * Resolves the declared GSettings schema ID for an installed @nomon.local extension.
     *
     * @param {object} ext
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async _resolveSchemaId(ext, cancellable = null) {
        if (!ext || !isValidNomonUuid(ext.uuid))
            return null;

        if (typeof ext.settingsSchema === 'string' && ext.settingsSchema.trim())
            return ext.settingsSchema.trim();

        const metaPath = GLib.build_filenamev([this._installBase, ext.uuid, 'metadata.json']);
        try {
            const raw = await this._readTextFile(metaPath, cancellable);
            const parsed = JSON.parse(raw);
            if (typeof parsed?.['settings-schema'] === 'string' && parsed['settings-schema'].trim())
                return parsed['settings-schema'].trim();
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            // Fall back to canonical naming convention below
        }

        const slug = ext.uuid.replace(/@nomon\.local$/i, '').toLowerCase();
        return `${NOMON_SCHEMA_PREFIX}${slug}`;
    }

    /**
     * Reads all keys, metadata, and current values from an installed extension's compiled schema.
     *
     * @param {object} ext
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{
     *   uuid: string,
     *   displayName: string,
     *   schemaId: string,
     *   hasPrefs: boolean,
     *   keys: Record<string, {type: string, range: object|null, currentValue: any, defaultValue: any, summary: string, description: string}>,
     *   settingsValues: Record<string, any>,
     * }|null>}
     */
    async _inspectExtension(ext, cancellable = null) {
        if (!ext?.installedOnDisk || !isValidNomonUuid(ext.uuid))
            return null;

        const schemaId = await this._resolveSchemaId(ext, cancellable);
        if (!schemaId || !schemaId.startsWith('org.gnome.shell.extensions.'))
            return null;

        const schemaDir = this.getSchemaDir(ext.uuid);
        if (!schemaDir)
            return null;

        const loaded = this._loadSchema(schemaId, schemaDir);
        if (!loaded?.schema || !loaded?.settings)
            return null;

        const {schema, settings} = loaded;
        const keyNames = typeof schema.list_keys === 'function' ? schema.list_keys() : [];
        const keys = {};
        const settingsValues = {};

        for (const keyName of keyNames) {
            try {
                const schemaKey = schema.get_key(keyName);
                const valueType = schemaKey.get_value_type().dup_string();
                if (!SUPPORTED_GSETTINGS_TYPES.has(valueType))
                    continue;

                const defaultValue = unpackVariantValue(schemaKey.get_default_value());
                const currentValue = unpackVariantValue(settings.get_value(keyName));
                const range = extractSchemaKeyRange(schemaKey);
                const summary = typeof schemaKey.get_summary === 'function'
                    ? (schemaKey.get_summary() ?? '')
                    : '';
                const description = typeof schemaKey.get_description === 'function'
                    ? (schemaKey.get_description() ?? '')
                    : '';

                keys[keyName] = {
                    type: valueType,
                    range,
                    currentValue,
                    defaultValue,
                    summary,
                    description,
                };
                settingsValues[keyName] = currentValue;
            } catch {
                // Skip keys that cannot be read cleanly
            }
        }

        const displayName = ext.displayName || formatManagerDisplayName(ext.name) || ext.name || ext.uuid;
        return {
            uuid: ext.uuid,
            displayName,
            schemaId,
            hasPrefs: Boolean(ext.hasPrefs),
            keys,
            settingsValues,
        };
    }

    /**
     * Inspects all installed @nomon.local extensions and returns a Map keyed by UUID.
     *
     * @param {Array<object>} extensions
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<Map<string, object>>}
     */
    async inspectInstalledSchemas(extensions = [], cancellable = null) {
        const map = new Map();
        if (!Array.isArray(extensions))
            return map;

        const results = await mapWithConcurrency(
            extensions,
            this._inspectConcurrency,
            (ext, _idx, workerCancellable) => this._inspectExtension(ext, workerCancellable),
            {cancellable}
        );

        for (const inspected of results) {
            if (inspected)
                map.set(inspected.uuid, inspected);
        }

        return map;
    }

    /**
     * Collects keyboard shortcuts across Nomon Manager and all installed @nomon.local
     * extensions and returns the normalized, conflict-checked overview model.
     *
     * @param {Array<object>} extensions
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<ReturnType<typeof buildShortcutOverview>>}
     */
    async collectShortcutOverview(extensions = [], cancellable = null) {
        const inspectedMap = await this.inspectInstalledSchemas(extensions, cancellable);
        const extensionEntries = [];

        for (const info of inspectedMap.values()) {
            const shortcuts = [];
            const keyNames = Object.keys(info.keys).sort((a, b) => a.localeCompare(b, 'en'));
            for (const key of keyNames) {
                const spec = info.keys[key];
                if (!isShortcutSchemaKey(key, {
                    valueType: spec.type,
                    defaultValue: spec.defaultValue,
                    currentValue: spec.currentValue,
                }))
                    continue;

                shortcuts.push({
                    key,
                    summary: spec.summary,
                    description: spec.description,
                    bindings: Array.isArray(spec.currentValue) ? spec.currentValue : [],
                    defaultBindings: Array.isArray(spec.defaultValue) ? spec.defaultValue : [],
                });
            }

            if (shortcuts.length > 0) {
                extensionEntries.push({
                    uuid: info.uuid,
                    displayName: info.displayName,
                    schemaId: info.schemaId,
                    hasPrefs: info.hasPrefs,
                    shortcuts,
                });
            }
        }

        return buildShortcutOverview({extensionEntries});
    }

    /**
     * Subscribes to `changed` signals on all readable local `@nomon.local` extension
     * GSettings schemas with debounce and automatic `ResourceTracker` cleanup.
     * Silently skips unreadable schemas so callers gracefully fall back to manual refresh.
     *
     * @param {Array<object>} [extensions=[]]
     * @param {() => void} [onChanged=null]
     * @param {object} [options]
     * @param {ResourceTracker|null} [options.tracker=null]
     * @param {number} [options.debounceMs=150]
     * @returns {{dispose: () => void, watchedCount: number}}
     */
    watchInstalledExtensionSettings(
        extensions = [],
        onChanged = null,
        {tracker = null, debounceMs = 150} = {}
    ) {
        const watchScope = tracker ? tracker.createScope() : new ResourceTracker();
        const retainedSettings = [];
        const delayMs = Number.isFinite(debounceMs) && debounceMs >= 0 ? debounceMs : 150;
        let debounceTimerId = 0;

        const clearDebounce = () => {
            if (debounceTimerId) {
                watchScope.removeSource(debounceTimerId);
                debounceTimerId = 0;
            }
        };

        const scheduleNotify = () => {
            if (watchScope.disposed || typeof onChanged !== 'function')
                return;
            clearDebounce();
            debounceTimerId = watchScope.timeout(delayMs, () => {
                debounceTimerId = 0;
                if (!watchScope.disposed)
                    onChanged();
                return false;
            });
        };

        if (Array.isArray(extensions)) {
            const seenSchemas = new Set();
            for (const ext of extensions) {
                if (!ext?.installedOnDisk || !isValidNomonUuid(ext.uuid))
                    continue;

                const slug = ext.uuid.replace(/@nomon\.local$/i, '').toLowerCase();
                const rawSchemaId =
                    (typeof ext.settingsSchema === 'string' && ext.settingsSchema.trim()) ||
                    (typeof ext.installedMeta?.['settings-schema'] === 'string' &&
                        ext.installedMeta['settings-schema'].trim()) ||
                    (typeof ext.repoMeta?.['settings-schema'] === 'string' &&
                        ext.repoMeta['settings-schema'].trim()) ||
                    `${NOMON_SCHEMA_PREFIX}${slug}`;

                if (!isValidNomonSchemaId(rawSchemaId))
                    continue;

                const dedupeKey = `${ext.uuid}\0${rawSchemaId}`;
                if (seenSchemas.has(dedupeKey))
                    continue;
                seenSchemas.add(dedupeKey);

                const schemaDir = this.getSchemaDir(ext.uuid);
                if (!schemaDir)
                    continue;

                try {
                    const loaded = this._loadSchema(rawSchemaId, schemaDir);
                    const settings = loaded?.settings ?? null;
                    if (!settings || typeof settings.connect !== 'function')
                        continue;

                    watchScope.connect(settings, 'changed', () => {
                        scheduleNotify();
                    });
                    retainedSettings.push(settings);
                } catch {
                    // Gracefully skip unreadable local schemas
                }
            }
        }

        watchScope.addCleanup(() => {
            clearDebounce();
            retainedSettings.length = 0;
        });

        return {
            dispose: () => watchScope.dispose(),
            watchedCount: retainedSettings.length,
        };
    }

    /**
     * Opens and strictly validates a local @nomon.local extension GSettings key
     * before any shortcut write or reset operation.
     *
     * Verifies:
     * 1. Valid `@nomon.local` UUID format
     * 2. Valid `org.gnome.shell.extensions.*` schema ID and non-empty key
     * 3. Accessible settings via `openExtensionSettings`
     * 4. Schema key exists, has GSettings type `as`, and satisfies `isShortcutSchemaKey`
     * 5. Key is writable
     *
     * @param {string} uuid
     * @param {string} schemaId
     * @param {string} key
     * @returns {{ok: true, settings: Gio.Settings, schema: Gio.SettingsSchema, defaultValue: any, currentValue: any}|{ok: false, error: string}}
     */
    _openValidatedShortcutSettings(uuid, schemaId, key) {
        if (!isValidNomonUuid(uuid))
            return {ok: false, error: 'Invalid extension UUID.'};

        const trimmedSchemaId = typeof schemaId === 'string' ? schemaId.trim() : '';
        if (!trimmedSchemaId || !trimmedSchemaId.startsWith('org.gnome.shell.extensions.'))
            return {ok: false, error: 'Invalid extension schema ID.'};

        const trimmedKey = typeof key === 'string' ? key.trim() : '';
        if (!trimmedKey)
            return {ok: false, error: 'Invalid shortcut key.'};

        const settings = this.openExtensionSettings(uuid, trimmedSchemaId);
        if (!settings)
            return {ok: false, error: 'Unable to open local extension settings.'};

        const schemaDir = this.getSchemaDir(uuid);
        const schema = settings.settings_schema ??
            (schemaDir ? this._loadSchema(trimmedSchemaId, schemaDir)?.schema : null) ??
            null;
        if (!schema)
            return {ok: false, error: 'Unable to load extension GSettings schema.'};

        if (typeof schema.has_key === 'function') {
            if (!schema.has_key(trimmedKey))
                return {ok: false, error: `Unknown schema key: ${trimmedKey}`};
        } else if (typeof schema.list_keys === 'function') {
            if (!schema.list_keys().includes(trimmedKey))
                return {ok: false, error: `Unknown schema key: ${trimmedKey}`};
        }

        let schemaKey;
        let valueType;
        let defaultValue;
        let currentValue;
        try {
            schemaKey = schema.get_key(trimmedKey);
            valueType = schemaKey?.get_value_type?.()?.dup_string?.() ?? '';
            if (valueType !== 'as')
                return {ok: false, error: `Schema key "${trimmedKey}" is not a string-array ("as") key.`};
            defaultValue = unpackVariantValue(schemaKey.get_default_value());
            currentValue = unpackVariantValue(settings.get_value(trimmedKey));
        } catch {
            return {ok: false, error: `Unable to inspect schema key: ${trimmedKey}`};
        }

        if (!isShortcutSchemaKey(trimmedKey, {valueType, defaultValue, currentValue}))
            return {ok: false, error: `Schema key "${trimmedKey}" is not a keyboard shortcut key.`};

        if (typeof settings.is_writable === 'function' && !settings.is_writable(trimmedKey))
            return {ok: false, error: `Shortcut key "${trimmedKey}" is not writable.`};

        return {
            ok: true,
            settings,
            schema,
            defaultValue,
            currentValue,
        };
    }

    /**
     * Writes a validated shortcut accelerator array (`[accelerator]` or `[]`) to
     * an installed `@nomon.local` extension's local GSettings key.
     *
     * @param {string} uuid
     * @param {string} schemaId
     * @param {string} key
     * @param {string|string[]|null|undefined} bindings
     * @returns {{ok: true, uuid: string, schemaId: string, key: string, bindings: string[]}|{ok: false, error: string}}
     */
    setShortcutBinding(uuid, schemaId, key, bindings) {
        let targetBindings = [];
        if (bindings === null || bindings === undefined || bindings === '') {
            targetBindings = [];
        } else if (typeof bindings === 'string') {
            const normalized = normalizeAccelerator(bindings);
            if (!normalized)
                return {ok: false, error: 'Invalid keyboard shortcut accelerator.'};
            targetBindings = [normalized.canonical];
        } else if (Array.isArray(bindings)) {
            const seen = new Set();
            for (const raw of bindings) {
                const normalized = normalizeAccelerator(raw);
                if (!normalized)
                    return {ok: false, error: 'Invalid keyboard shortcut accelerator.'};
                if (!seen.has(normalized.canonical)) {
                    seen.add(normalized.canonical);
                    targetBindings.push(normalized.canonical);
                }
            }
        } else {
            return {ok: false, error: 'Shortcut bindings must be an accelerator string, array, or empty.'};
        }

        const validated = this._openValidatedShortcutSettings(uuid, schemaId, key);
        if (!validated.ok)
            return validated;

        try {
            const trimmedKey = key.trim();
            const variant = new GLib.Variant('as', targetBindings);
            const wrote = validated.settings.set_value(trimmedKey, variant);
            if (wrote === false)
                return {ok: false, error: `Failed to write shortcut key "${trimmedKey}".`};
            return {
                ok: true,
                uuid,
                schemaId: schemaId.trim(),
                key: trimmedKey,
                bindings: targetBindings,
            };
        } catch (err) {
            return {
                ok: false,
                error: err?.message ? String(err.message) : 'Failed to write shortcut binding.',
            };
        }
    }

    /**
     * Resets a validated `@nomon.local` extension shortcut key to its schema default.
     *
     * @param {string} uuid
     * @param {string} schemaId
     * @param {string} key
     * @returns {{ok: true, uuid: string, schemaId: string, key: string, bindings: string[]}|{ok: false, error: string}}
     */
    resetShortcutBinding(uuid, schemaId, key) {
        const validated = this._openValidatedShortcutSettings(uuid, schemaId, key);
        if (!validated.ok)
            return validated;

        try {
            const trimmedKey = key.trim();
            if (typeof validated.settings.reset === 'function') {
                validated.settings.reset(trimmedKey);
            } else {
                const fallbackDefault = Array.isArray(validated.defaultValue)
                    ? validated.defaultValue.filter(v => typeof v === 'string')
                    : [];
                const wrote = validated.settings.set_value(
                    trimmedKey,
                    new GLib.Variant('as', fallbackDefault)
                );
                if (wrote === false)
                    return {ok: false, error: `Failed to reset shortcut key "${trimmedKey}".`};
            }

            let restoredBindings = Array.isArray(validated.defaultValue)
                ? [...validated.defaultValue]
                : [];
            try {
                const current = unpackVariantValue(validated.settings.get_value(trimmedKey));
                if (Array.isArray(current))
                    restoredBindings = current;
            } catch {
                // Keep defaultValue fallback
            }

            return {
                ok: true,
                uuid,
                schemaId: schemaId.trim(),
                key: trimmedKey,
                bindings: restoredBindings,
            };
        } catch (err) {
            return {
                ok: false,
                error: err?.message ? String(err.message) : 'Failed to reset shortcut binding.',
            };
        }
    }

    /**
     * Exports all installed @nomon.local extension GSettings values asynchronously
     * to a versioned JSON file.
     *
     * @param {string} filePath
     * @param {Array<object>} extensions
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{filePath: string, extensionCount: number, keyCount: number, payload: object}>}
     */
    async exportToFile(
        filePath,
        extensions = [],
        cancellable = null,
        {themeConfig = null, appearanceConfig = null, enabledExtensions = null} = {}
    ) {
        if (typeof filePath !== 'string' || !filePath.trim())
            throw new TypeError('Export file path must be a non-empty string.');

        const inspectedMap = await this.inspectInstalledSchemas(extensions, cancellable);
        const snapshots = [];
        let keyCount = 0;

        for (const info of inspectedMap.values()) {
            const keys = Object.keys(info.settingsValues);
            keyCount += keys.length;
            snapshots.push({
                uuid: info.uuid,
                schemaId: info.schemaId,
                settings: info.settingsValues,
            });
        }

        const effectiveTheme = appearanceConfig ?? themeConfig ?? (await this._readCurrentThemeConfig());
        const payload = buildBackupPayload(snapshots, {
            theme: effectiveTheme,
            appearance: effectiveTheme,
            enabledExtensions,
        });
        const serialized = serializeBackupPayload(payload);
        await this._writeTextFile(filePath, serialized, {cancellable, privateOnly: true});

        return {
            filePath,
            extensionCount: snapshots.length,
            keyCount,
            payload,
        };
    }

    /**
     * Reads and validates an imported JSON backup file asynchronously and computes
     * a non-throwing restore plan against currently installed @nomon.local schemas.
     *
     * @param {string} filePath
     * @param {Array<object>} extensions
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {boolean} [options.includeCustomCommands=false]
     * @returns {Promise<{ok: true, filePath: string, payload: object, installedSchemas: Map<string, object>, plan: object}|{ok: false, filePath: string, error: string}>}
     */
    async previewImportFromFile(
        filePath,
        extensions = [],
        cancellable = null,
        {includeCustomCommands = false, currentTheme = null, currentAppearance = null} = {}
    ) {
        if (typeof filePath !== 'string' || !filePath.trim())
            return {ok: false, filePath: '', error: 'Import file path is missing.'};

        let rawText;
        try {
            rawText = await this._readTextFile(filePath, {
                cancellable,
                maxBytes: this._maxImportBytes,
            });
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return {
                ok: false,
                filePath,
                error: err?.message ? String(err.message) : 'Failed to read backup file.',
            };
        }

        const parsed = parseBackupJson(rawText);
        if (!parsed.ok)
            return {ok: false, filePath, error: parsed.error};

        const installedSchemas = await this.inspectInstalledSchemas(extensions, cancellable);
        const effectiveCurrentTheme = currentAppearance ?? currentTheme ?? (await this._readCurrentThemeConfig());
        const plan = planSettingsRestore(parsed.payload, installedSchemas, {
            includeCustomCommands,
            currentTheme: effectiveCurrentTheme,
            currentAppearance: effectiveCurrentTheme,
            extensions,
        });

        return {
            ok: true,
            filePath,
            payload: parsed.payload,
            installedSchemas,
            plan,
        };
    }

    /**
     * Applies a validated restore plan to installed @nomon.local GSettings schemas.
     * Enforces a defense-in-depth guard blocking any `cmd:` action update unless
     * `includeCustomCommands: true` is explicitly set.
     *
     * @param {ReturnType<typeof planSettingsRestore>} plan
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {boolean} [options.includeCustomCommands]
     * @returns {Promise<{
     *   updatedExtensions: number,
     *   updatedKeys: number,
     *   failedKeys: number,
     *   blockedCommandKeys: number,
     *   skippedExtensionsCount: number,
     *   skippedKeysCount: number,
     * }>}
     */
    async applyRestorePlan(plan, cancellable = null, options = {}) {
        let updatedExtensions = 0;
        let updatedKeys = 0;
        let failedKeys = 0;
        let blockedCommandKeys = 0;

        const allowCustomCommands = options?.includeCustomCommands === true ||
            (options?.includeCustomCommands === undefined && plan?.includeCustomCommands === true);

        const applicable = Array.isArray(plan?.applicableExtensions)
            ? plan.applicableExtensions
            : [];

        for (const extPlan of applicable) {
            if (cancellable?.is_cancelled()) {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Settings import cancelled',
                });
            }

            if (!isValidNomonUuid(extPlan.uuid))
                continue;

            const changedUpdates = Array.isArray(extPlan.updates)
                ? extPlan.updates.filter(u => u.changed)
                : [];
            if (changedUpdates.length === 0)
                continue;

            const schemaDir = this.getSchemaDir(extPlan.uuid);
            const loaded = schemaDir ? this._loadSchema(extPlan.schemaId, schemaDir) : null;
            if (!loaded?.settings) {
                failedKeys += changedUpdates.length;
                continue;
            }

            const {settings} = loaded;
            let appliedForExt = 0;

            if (typeof settings.delay === 'function')
                settings.delay();

            for (const update of changedUpdates) {
                if (!allowCustomCommands && updateContainsCustomCommand(extPlan.uuid, update.key, update.value)) {
                    blockedCommandKeys += 1;
                    continue;
                }
                try {
                    if (typeof settings.is_writable === 'function' && !settings.is_writable(update.key)) {
                        failedKeys += 1;
                        continue;
                    }
                    const variant = new GLib.Variant(update.type, update.value);
                    const ok = settings.set_value(update.key, variant);
                    if (ok === false)
                        failedKeys += 1;
                    else
                        appliedForExt += 1;
                } catch {
                    failedKeys += 1;
                }
            }

            if (appliedForExt > 0) {
                if (typeof settings.apply === 'function')
                    settings.apply();
                updatedExtensions += 1;
                updatedKeys += appliedForExt;
            } else if (typeof settings.revert === 'function') {
                settings.revert();
            }
        }

        let themeApplied = false;
        const appearancePlan = plan?.appearanceUpdate ?? plan?.themeUpdate ?? null;
        if (appearancePlan?.changed) {
            const saveTheme = typeof options?.applyThemeFn === 'function'
                ? options.applyThemeFn
                : (typeof this._themeConfigService?.save === 'function'
                    ? nextTheme => this._themeConfigService.save(nextTheme)
                    : null);
            if (saveTheme) {
                try {
                    await saveTheme(appearancePlan.incoming);
                    themeApplied = true;
                } catch {
                    failedKeys += 1;
                }
            }
        }

        let enabledChangedCount = 0;
        let enabledFailedCount = 0;
        if (plan?.enabledExtensionsPlan?.changed && typeof options?.setExtensionEnabledFn === 'function') {
            for (const uuid of plan.enabledExtensionsPlan.toEnable ?? []) {
                try {
                    const ok = await options.setExtensionEnabledFn(uuid, true);
                    if (ok === false)
                        enabledFailedCount += 1;
                    else
                        enabledChangedCount += 1;
                } catch {
                    enabledFailedCount += 1;
                }
            }
            for (const uuid of plan.enabledExtensionsPlan.toDisable ?? []) {
                try {
                    const ok = await options.setExtensionEnabledFn(uuid, false);
                    if (ok === false)
                        enabledFailedCount += 1;
                    else
                        enabledChangedCount += 1;
                } catch {
                    enabledFailedCount += 1;
                }
            }
        }

        return {
            updatedExtensions,
            updatedKeys,
            failedKeys,
            blockedCommandKeys,
            themeApplied,
            appearanceApplied: themeApplied,
            enabledChangedCount,
            enabledFailedCount,
            skippedExtensionsCount: plan?.summary?.skippedExtensionsCount ?? 0,
            skippedKeysCount: (plan?.summary?.skippedKeysCount ?? 0) + blockedCommandKeys,
        };
    }
}
