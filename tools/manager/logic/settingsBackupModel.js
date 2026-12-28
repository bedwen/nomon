/**
 * tools/manager/logic/settingsBackupModel.js
 *
 * Pure, GI-free domain logic for offline versioned JSON settings backup & restore:
 * - Building deterministic versioned backup payloads for @nomon.local extensions
 * - Parsing and validating imported backup JSON structure safely
 * - Validating individual values against installed GSettings schema key types & ranges
 * - Computing non-throwing partial-match restore plans and user-facing summaries
 */

import {isValidNomonUuid} from './extensionModel.js';

export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_APP_ID = 'nomon-manager';

export const SUPPORTED_GSETTINGS_TYPES = Object.freeze(new Set([
    'b',
    'i',
    'u',
    'x',
    't',
    'd',
    's',
    'as',
    'ai',
    'ad',
    'ab',
]));

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const UINT32_MAX = 4294967295;

/**
 * Returns true if value is a plain non-array object.
 *
 * @param {any} value
 * @returns {boolean}
 */
function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Deeply compares two JSON-compatible GSettings values for equality.
 *
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function areSettingValuesEqual(a, b) {
    if (Object.is(a, b))
        return true;

    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length)
            return false;
        for (let i = 0; i < a.length; i++) {
            if (!areSettingValuesEqual(a[i], b[i]))
                return false;
        }
        return true;
    }

    return false;
}

/**
 * Clones a supported GSettings JSON value (primitives and flat arrays).
 *
 * @param {any} value
 * @returns {any}
 */
function cloneSettingValue(value) {
    if (Array.isArray(value))
        return [...value];
    return value;
}

/**
 * Builds a deterministic, versioned JSON backup payload from installed
 * `@nomon.local` extension settings snapshots.
 *
 * @param {Array<{uuid: string, schemaId: string, settings: Record<string, any>}>} extensionSnapshots
 * @param {object} [options]
 * @param {string} [options.exportedAt]
 * @returns {{formatVersion: number, app: string, exportedAt: string, extensions: Record<string, {schemaId: string, settings: Record<string, any>}>}}
 */
export function buildBackupPayload(
    extensionSnapshots = [],
    {exportedAt = new Date().toISOString()} = {}
) {
    const sorted = Array.isArray(extensionSnapshots)
        ? [...extensionSnapshots]
            .filter(item =>
                item &&
                typeof item === 'object' &&
                isValidNomonUuid(item.uuid) &&
                typeof item.schemaId === 'string' &&
                item.schemaId.trim().length > 0 &&
                isPlainObject(item.settings)
            )
            .sort((a, b) => a.uuid.localeCompare(b.uuid, 'en'))
        : [];

    const extensions = {};
    for (const item of sorted) {
        const sortedSettings = {};
        const keys = Object.keys(item.settings)
            .filter(k => !FORBIDDEN_OBJECT_KEYS.has(k))
            .sort((a, b) => a.localeCompare(b, 'en'));
        for (const key of keys)
            sortedSettings[key] = cloneSettingValue(item.settings[key]);

        extensions[item.uuid] = {
            schemaId: item.schemaId.trim(),
            settings: sortedSettings,
        };
    }

    return {
        formatVersion: BACKUP_FORMAT_VERSION,
        app: BACKUP_APP_ID,
        exportedAt: typeof exportedAt === 'string' && exportedAt.trim()
            ? exportedAt.trim()
            : new Date().toISOString(),
        extensions,
    };
}

/**
 * Serializes a backup payload to formatted UTF-8 JSON text with trailing newline.
 *
 * @param {object} payload
 * @returns {string}
 */
export function serializeBackupPayload(payload) {
    return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * Safely parses and structurally validates a raw JSON backup string.
 * Never throws; returns `{ok: true, payload}` or `{ok: false, error}`.
 *
 * @param {string} rawText
 * @returns {{ok: true, payload: object}|{ok: false, error: string}}
 */
export function parseBackupJson(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim())
        return {ok: false, error: 'Backup file is empty.'};

    let parsed;
    try {
        parsed = JSON.parse(rawText);
    } catch (err) {
        const msg = err?.message ? String(err.message) : 'Invalid JSON syntax';
        return {ok: false, error: `Invalid JSON file: ${msg}`};
    }

    if (!isPlainObject(parsed))
        return {ok: false, error: 'Backup root must be a JSON object.'};

    const version = parsed.formatVersion;
    if (!Number.isInteger(version))
        return {ok: false, error: 'Backup file is missing a valid integer "formatVersion" field.'};

    if (version !== BACKUP_FORMAT_VERSION) {
        return {
            ok: false,
            error: `Unsupported backup format version (${version}). Expected version ${BACKUP_FORMAT_VERSION}.`,
        };
    }

    if (!isPlainObject(parsed.extensions))
        return {ok: false, error: 'Backup file is missing a valid "extensions" object.'};

    // Strip prototype-pollution keys safely by copying into null-prototype/clean objects
    const cleanExtensions = {};
    for (const uuid of Object.keys(parsed.extensions)) {
        if (FORBIDDEN_OBJECT_KEYS.has(uuid))
            continue;
        cleanExtensions[uuid] = parsed.extensions[uuid];
    }

    return {
        ok: true,
        payload: {
            formatVersion: version,
            app: typeof parsed.app === 'string' ? parsed.app : BACKUP_APP_ID,
            exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
            extensions: cleanExtensions,
        },
    };
}

/**
 * Validates a JS value against a GSettings key specification (type string + optional range/enum).
 *
 * @param {any} value
 * @param {{type: string, range?: {kind: string, min?: number, max?: number, values?: any[]}|null}} keySpec
 * @returns {{valid: true}|{valid: false, reason: string}}
 */
export function validateValueForSchemaKey(value, keySpec) {
    if (!keySpec || typeof keySpec.type !== 'string')
        return {valid: false, reason: 'Missing schema key type.'};

    const type = keySpec.type;
    if (!SUPPORTED_GSETTINGS_TYPES.has(type))
        return {valid: false, reason: `Unsupported GSettings type "${type}".`};

    switch (type) {
    case 'b':
        if (typeof value !== 'boolean')
            return {valid: false, reason: 'Expected boolean value.'};
        break;
    case 'i':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX)
            return {valid: false, reason: 'Expected 32-bit signed integer value.'};
        break;
    case 'u':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > UINT32_MAX)
            return {valid: false, reason: 'Expected 32-bit unsigned integer value.'};
        break;
    case 'x':
        if (typeof value !== 'number' || !Number.isSafeInteger(value))
            return {valid: false, reason: 'Expected integer value.'};
        break;
    case 't':
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
            return {valid: false, reason: 'Expected non-negative integer value.'};
        break;
    case 'd':
        if (typeof value !== 'number' || !Number.isFinite(value))
            return {valid: false, reason: 'Expected finite number value.'};
        break;
    case 's':
        if (typeof value !== 'string')
            return {valid: false, reason: 'Expected string value.'};
        break;
    case 'as':
        if (!Array.isArray(value) || !value.every(item => typeof item === 'string'))
            return {valid: false, reason: 'Expected array of strings.'};
        break;
    case 'ai':
        if (
            !Array.isArray(value) ||
            !value.every(item => typeof item === 'number' && Number.isInteger(item) && item >= INT32_MIN && item <= INT32_MAX)
        )
            return {valid: false, reason: 'Expected array of 32-bit integers.'};
        break;
    case 'ad':
        if (!Array.isArray(value) || !value.every(item => typeof item === 'number' && Number.isFinite(item)))
            return {valid: false, reason: 'Expected array of numbers.'};
        break;
    case 'ab':
        if (!Array.isArray(value) || !value.every(item => typeof item === 'boolean'))
            return {valid: false, reason: 'Expected array of booleans.'};
        break;
    default:
        return {valid: false, reason: `Unsupported GSettings type "${type}".`};
    }

    const range = keySpec.range;
    if (range && typeof range === 'object') {
        if (range.kind === 'range') {
            if (typeof range.min === 'number' && value < range.min)
                return {valid: false, reason: `Value ${value} is below minimum ${range.min}.`};
            if (typeof range.max === 'number' && value > range.max)
                return {valid: false, reason: `Value ${value} exceeds maximum ${range.max}.`};
        } else if (range.kind === 'enum' && Array.isArray(range.values)) {
            if (!range.values.includes(value))
                return {valid: false, reason: `Value "${String(value)}" is not an allowed choice.`};
        }
    }

    return {valid: true};
}

/**
 * Normalizes installed schema lookup input (Map or plain object) into a Map<uuid, schemaInfo>.
 *
 * @param {Map<string, object>|Record<string, object>|null|undefined} installedSchemas
 * @returns {Map<string, object>}
 */
function toSchemaMap(installedSchemas) {
    if (installedSchemas instanceof Map)
        return installedSchemas;

    const map = new Map();
    if (isPlainObject(installedSchemas)) {
        for (const [uuid, info] of Object.entries(installedSchemas))
            map.set(uuid, info);
    }
    return map;
}

/**
 * Computes a non-throwing restore plan by validating an imported backup payload
 * against currently installed `@nomon.local` extension schemas.
 *
 * Uninstalled extensions, schema mismatches, unknown keys, and invalid value types
 * are recorded in skipped lists without throwing.
 *
 * @param {object} payload Parsed backup payload from {@link parseBackupJson}.
 * @param {Map<string, {uuid: string, displayName?: string, schemaId: string, keys: Record<string, {type: string, range?: object|null, currentValue?: any}>}>|Record<string, object>} installedSchemas
 * @returns {{
 *   applicableExtensions: Array<{
 *     uuid: string,
 *     displayName: string,
 *     schemaId: string,
 *     updates: Array<{key: string, type: string, value: any, previousValue: any, changed: boolean}>,
 *     changedCount: number,
 *     unchangedCount: number,
 *     skippedKeys: Array<{key: string, reason: string, invalidType: boolean}>,
 *   }>,
 *   skippedExtensions: Array<{uuid: string, reason: string}>,
 *   summary: {
 *     totalInBackup: number,
 *     matchingExtensions: number,
 *     extensionsWithChanges: number,
 *     keysToUpdate: number,
 *     unchangedKeys: number,
 *     skippedExtensionsCount: number,
 *     skippedKeysCount: number,
 *     invalidValueCount: number,
 *   },
 * }}
 */
export function planSettingsRestore(payload, installedSchemas) {
    const schemaMap = toSchemaMap(installedSchemas);
    const backupExtensions = isPlainObject(payload?.extensions) ? payload.extensions : {};
    const uuids = Object.keys(backupExtensions).sort((a, b) => a.localeCompare(b, 'en'));

    const applicableExtensions = [];
    const skippedExtensions = [];

    let keysToUpdate = 0;
    let unchangedKeys = 0;
    let skippedKeysCount = 0;
    let invalidValueCount = 0;
    let extensionsWithChanges = 0;

    for (const uuid of uuids) {
        if (FORBIDDEN_OBJECT_KEYS.has(uuid))
            continue;

        if (!isValidNomonUuid(uuid)) {
            skippedExtensions.push({uuid, reason: 'Not a @nomon.local extension UUID.'});
            continue;
        }

        const entry = backupExtensions[uuid];
        if (!isPlainObject(entry) || !isPlainObject(entry.settings)) {
            skippedExtensions.push({uuid, reason: 'Invalid extension entry format in backup.'});
            continue;
        }

        const installed = schemaMap.get(uuid);
        if (!installed || !isPlainObject(installed.keys)) {
            skippedExtensions.push({uuid, reason: 'Extension is not installed or has no schema.'});
            continue;
        }

        if (
            typeof entry.schemaId === 'string' &&
            entry.schemaId.trim() &&
            installed.schemaId &&
            entry.schemaId.trim() !== installed.schemaId
        ) {
            skippedExtensions.push({
                uuid,
                reason: `Schema mismatch (backup: ${entry.schemaId.trim()}, installed: ${installed.schemaId}).`,
            });
            continue;
        }

        const updates = [];
        const skippedKeys = [];
        let extChanged = 0;
        let extUnchanged = 0;

        const settingKeys = Object.keys(entry.settings).sort((a, b) => a.localeCompare(b, 'en'));
        for (const key of settingKeys) {
            if (FORBIDDEN_OBJECT_KEYS.has(key))
                continue;

            if (!Object.prototype.hasOwnProperty.call(installed.keys, key)) {
                skippedKeys.push({key, reason: 'Unknown key in installed schema.', invalidType: false});
                skippedKeysCount += 1;
                continue;
            }

            const keySpec = installed.keys[key];
            const incomingValue = entry.settings[key];
            const validation = validateValueForSchemaKey(incomingValue, keySpec);
            if (!validation.valid) {
                skippedKeys.push({key, reason: validation.reason, invalidType: true});
                skippedKeysCount += 1;
                invalidValueCount += 1;
                continue;
            }

            const hasCurrent = Object.prototype.hasOwnProperty.call(keySpec, 'currentValue');
            const previousValue = hasCurrent ? keySpec.currentValue : undefined;
            const changed = !hasCurrent || !areSettingValuesEqual(previousValue, incomingValue);

            if (changed) {
                extChanged += 1;
                keysToUpdate += 1;
            } else {
                extUnchanged += 1;
                unchangedKeys += 1;
            }

            updates.push({
                key,
                type: keySpec.type,
                value: cloneSettingValue(incomingValue),
                previousValue: cloneSettingValue(previousValue),
                changed,
            });
        }

        if (extChanged > 0)
            extensionsWithChanges += 1;

        applicableExtensions.push({
            uuid,
            displayName: (typeof installed.displayName === 'string' && installed.displayName.trim())
                ? installed.displayName.trim()
                : uuid,
            schemaId: installed.schemaId,
            updates,
            changedCount: extChanged,
            unchangedCount: extUnchanged,
            skippedKeys,
        });
    }

    return {
        applicableExtensions,
        skippedExtensions,
        summary: {
            totalInBackup: uuids.length,
            matchingExtensions: applicableExtensions.length,
            extensionsWithChanges,
            keysToUpdate,
            unchangedKeys,
            skippedExtensionsCount: skippedExtensions.length,
            skippedKeysCount,
            invalidValueCount,
        },
    };
}

/**
 * Formats a concise plain-text preview summary for the import confirmation dialog.
 *
 * @param {ReturnType<typeof planSettingsRestore>} plan
 * @returns {string}
 */
export function formatRestorePreviewSummary(plan) {
    const s = plan?.summary ?? {};
    const extCount = s.extensionsWithChanges ?? 0;
    const keyCount = s.keysToUpdate ?? 0;
    const unchanged = s.unchangedKeys ?? 0;
    const skippedExts = s.skippedExtensionsCount ?? 0;
    const skippedKeys = s.skippedKeysCount ?? 0;

    const lines = [];
    if (keyCount > 0) {
        const extNoun = extCount === 1 ? 'extension' : 'extensions';
        const keyNoun = keyCount === 1 ? 'setting' : 'settings';
        lines.push(`Ready to update ${keyCount} ${keyNoun} across ${extCount} installed ${extNoun}.`);
    } else if ((s.matchingExtensions ?? 0) > 0) {
        lines.push('All matching installed extension settings already match this backup.');
    } else {
        lines.push('No installed @nomon.local extensions match this backup file.');
    }

    const notes = [];
    if (unchanged > 0)
        notes.push(`${unchanged} already up to date`);
    if (skippedExts > 0)
        notes.push(`${skippedExts} uninstalled or mismatched ${skippedExts === 1 ? 'extension' : 'extensions'} skipped`);
    if (skippedKeys > 0)
        notes.push(`${skippedKeys} unknown or incompatible ${skippedKeys === 1 ? 'key' : 'keys'} skipped`);

    if (notes.length > 0)
        lines.push(`Skipped / unchanged: ${notes.join(', ')}.`);

    return lines.join('\n');
}

/**
 * Formats a concise plain-text toast summary after applying a restore plan.
 *
 * @param {object} result
 * @returns {string}
 */
export function formatRestoreResultToast(result) {
    const updatedKeys = result?.updatedKeys ?? 0;
    const updatedExts = result?.updatedExtensions ?? 0;
    const skippedTotal = (result?.skippedExtensionsCount ?? 0) + (result?.skippedKeysCount ?? 0);
    const failedKeys = result?.failedKeys ?? 0;

    if (updatedKeys === 0 && failedKeys === 0)
        return 'No settings needed to be updated';

    const extNoun = updatedExts === 1 ? 'extension' : 'extensions';
    const keyNoun = updatedKeys === 1 ? 'setting' : 'settings';
    const parts = [`Imported ${updatedKeys} ${keyNoun} across ${updatedExts} ${extNoun}`];
    if (skippedTotal > 0)
        parts.push(`${skippedTotal} skipped`);
    if (failedKeys > 0)
        parts.push(`${failedKeys} failed`);

    return parts.join(' · ');
}
