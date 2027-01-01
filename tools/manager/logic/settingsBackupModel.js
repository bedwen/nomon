/**
 * tools/manager/logic/settingsBackupModel.js
 *
 * Pure, GI-free domain logic for offline versioned JSON settings backup & restore:
 * - Building deterministic versioned backup payloads for @nomon.local extensions
 * - Parsing and validating imported backup JSON structure safely
 * - Validating individual values against installed GSettings schema key types & ranges
 * - Computing non-throwing partial-match restore plans and user-facing summaries
 */

import {normalizeThemeConfig} from '../../../shared/themeLogic.js';
import {EXT_STATE, isValidNomonUuid} from './extensionModel.js';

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

export const TOUCHPAD_EXTENSION_UUID = 'touchpad@nomon.local';
export const TOUCHPAD_CUSTOM_COMMAND_PREFIX = 'cmd:';
export const TOUCHPAD_DIRECT_COMMAND_KEYS = Object.freeze(new Set([
    'layer2-swipe-up-action',
    'layer2-swipe-down-action',
    'layer2-four-finger-swipe-up-action',
    'layer2-four-finger-swipe-down-action',
    'layer2-pinch-in-action',
    'layer2-pinch-out-action',
    'left-edge-click-action',
    'right-edge-click-action',
    'top-edge-click-action',
    'bottom-edge-click-action',
]));
export const TOUCHPAD_ARRAY_COMMAND_KEYS = Object.freeze(new Set([
    'grid-actions',
    'secondary-grid-actions',
]));
export const TOUCHPAD_APP_PROFILES_KEY = 'app-profiles';
const SAFE_FALLBACK_GRID_ACTION = 'none';

/**
 * Returns true if a setting value is a `cmd:` custom shell command action.
 *
 * @param {any} value
 * @returns {boolean}
 */
export function isCustomCommandAction(value) {
    return typeof value === 'string' && value.startsWith(TOUCHPAD_CUSTOM_COMMAND_PREFIX);
}

/**
 * Extracts the trimmed command string following the `cmd:` prefix.
 *
 * @param {string} actionValue
 * @returns {string}
 */
function extractCommandString(actionValue) {
    if (!isCustomCommandAction(actionValue))
        return '';
    return actionValue.slice(TOUCHPAD_CUSTOM_COMMAND_PREFIX.length).trim();
}

/**
 * Recursively scans a parsed `app-profiles` JSON value for `cmd:` actions,
 * recording detected entries and optionally stripping them when
 * `includeCustomCommands` is false.
 *
 * @param {any} value
 * @param {string} pathPrefix
 * @param {Array<{uuid: string, key: string, location: string, command: string, rawValue: string}>} detected
 * @param {{includeCustomCommands: boolean, uuid: string, key: string}} context
 * @returns {any}
 */
function scanAndSanitizeAppProfilesValue(value, pathPrefix, detected, context) {
    if (Array.isArray(value)) {
        const out = [];
        for (let i = 0; i < value.length; i++) {
            const item = value[i];
            if (isCustomCommandAction(item)) {
                detected.push({
                    uuid: context.uuid,
                    key: context.key,
                    location: `${pathPrefix}[${i}]`,
                    command: extractCommandString(item),
                    rawValue: item,
                });
                if (context.includeCustomCommands)
                    out.push(item);
                continue;
            }

            let itemPath = `${pathPrefix}[${i}]`;
            if (pathPrefix === TOUCHPAD_APP_PROFILES_KEY && isPlainObject(item)) {
                const label = (typeof item.name === 'string' && item.name.trim())
                    ? item.name.trim()
                    : ((typeof item.id === 'string' && item.id.trim()) ? item.id.trim() : String(i));
                itemPath = `${pathPrefix}[${label}]`;
            }
            out.push(scanAndSanitizeAppProfilesValue(item, itemPath, detected, context));
        }
        return out;
    }

    if (isPlainObject(value)) {
        const out = {};
        for (const prop of Object.keys(value)) {
            if (FORBIDDEN_OBJECT_KEYS.has(prop))
                continue;
            const propVal = value[prop];
            const propPath = `${pathPrefix}.${prop}`;
            if (isCustomCommandAction(propVal)) {
                detected.push({
                    uuid: context.uuid,
                    key: context.key,
                    location: propPath,
                    command: extractCommandString(propVal),
                    rawValue: propVal,
                });
                if (context.includeCustomCommands)
                    out[prop] = propVal;
            } else {
                out[prop] = scanAndSanitizeAppProfilesValue(propVal, propPath, detected, context);
            }
        }
        return out;
    }

    return value;
}

/**
 * Inspects a single validated `touchpad@nomon.local` setting for `cmd:` actions
 * and optionally sanitizes or excludes them when `includeCustomCommands` is false.
 *
 * @param {string} key
 * @param {any} incomingValue
 * @param {{type: string, currentValue?: any, defaultValue?: any}} keySpec
 * @param {{includeCustomCommands?: boolean, uuid?: string}} [options]
 * @returns {{
 *   detected: Array<{uuid: string, key: string, location: string, command: string, rawValue: string}>,
 *   skip: boolean,
 *   skipReason?: string,
 *   invalidType?: boolean,
 *   blockedCustomCommand?: boolean,
 *   value: any,
 * }}
 */
export function inspectTouchpadSettingForCommands(
    key,
    incomingValue,
    keySpec,
    {includeCustomCommands = false, uuid = TOUCHPAD_EXTENSION_UUID} = {}
) {
    const detected = [];

    if (TOUCHPAD_DIRECT_COMMAND_KEYS.has(key)) {
        if (isCustomCommandAction(incomingValue)) {
            detected.push({
                uuid,
                key,
                location: key,
                command: extractCommandString(incomingValue),
                rawValue: incomingValue,
            });
            if (!includeCustomCommands) {
                return {
                    detected,
                    skip: true,
                    skipReason: 'Custom command (cmd:) excluded by default.',
                    invalidType: false,
                    blockedCustomCommand: true,
                    value: incomingValue,
                };
            }
        }
        return {detected, skip: false, value: incomingValue};
    }

    if (TOUCHPAD_ARRAY_COMMAND_KEYS.has(key) && Array.isArray(incomingValue)) {
        const sanitized = [];
        const currentArr = Array.isArray(keySpec?.currentValue) ? keySpec.currentValue : null;
        const defaultArr = Array.isArray(keySpec?.defaultValue) ? keySpec.defaultValue : null;

        for (let i = 0; i < incomingValue.length; i++) {
            const item = incomingValue[i];
            if (isCustomCommandAction(item)) {
                detected.push({
                    uuid,
                    key,
                    location: `${key}[${i}]`,
                    command: extractCommandString(item),
                    rawValue: item,
                });
                if (includeCustomCommands) {
                    sanitized.push(item);
                } else if (currentArr && typeof currentArr[i] === 'string' && !isCustomCommandAction(currentArr[i])) {
                    sanitized.push(currentArr[i]);
                } else if (defaultArr && typeof defaultArr[i] === 'string' && !isCustomCommandAction(defaultArr[i])) {
                    sanitized.push(defaultArr[i]);
                } else {
                    sanitized.push(SAFE_FALLBACK_GRID_ACTION);
                }
            } else {
                sanitized.push(item);
            }
        }

        return {
            detected,
            skip: false,
            value: detected.length > 0 && !includeCustomCommands ? sanitized : incomingValue,
        };
    }

    if (key === TOUCHPAD_APP_PROFILES_KEY && typeof incomingValue === 'string') {
        const trimmed = incomingValue.trim();
        if (trimmed.length === 0)
            return {detected, skip: false, value: incomingValue};

        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            const hasCmd = trimmed.includes(TOUCHPAD_CUSTOM_COMMAND_PREFIX);
            return {
                detected,
                skip: true,
                skipReason: hasCmd
                    ? 'Malformed app-profiles JSON containing custom command syntax.'
                    : 'Malformed JSON in app-profiles.',
                invalidType: true,
                blockedCustomCommand: hasCmd,
                value: incomingValue,
            };
        }

        const sanitized = scanAndSanitizeAppProfilesValue(parsed, TOUCHPAD_APP_PROFILES_KEY, detected, {
            includeCustomCommands,
            uuid,
            key,
        });

        if (detected.length > 0 && !includeCustomCommands) {
            return {
                detected,
                skip: false,
                value: JSON.stringify(sanitized),
            };
        }

        return {detected, skip: false, value: incomingValue};
    }

    if (typeof incomingValue === 'string') {
        if (isCustomCommandAction(incomingValue)) {
            detected.push({
                uuid,
                key,
                location: key,
                command: extractCommandString(incomingValue),
                rawValue: incomingValue,
            });
            if (!includeCustomCommands) {
                return {
                    detected,
                    skip: true,
                    skipReason: 'Custom command (cmd:) excluded by default.',
                    invalidType: false,
                    blockedCustomCommand: true,
                    value: incomingValue,
                };
            }
        }
        return {detected, skip: false, value: incomingValue};
    }

    if (Array.isArray(incomingValue)) {
        for (let i = 0; i < incomingValue.length; i++) {
            const item = incomingValue[i];
            if (isCustomCommandAction(item)) {
                detected.push({
                    uuid,
                    key,
                    location: `${key}[${i}]`,
                    command: extractCommandString(item),
                    rawValue: item,
                });
            }
        }
        if (detected.length > 0 && !includeCustomCommands) {
            return {
                detected,
                skip: true,
                skipReason: 'Custom command (cmd:) excluded by default.',
                invalidType: false,
                blockedCustomCommand: true,
                value: incomingValue,
            };
        }
        return {detected, skip: false, value: incomingValue};
    }

    return {detected, skip: false, value: incomingValue};
}

/**
 * Defense-in-depth check returning true if a planned update for a given extension
 * contains any `cmd:` custom command value (direct string, array element, or
 * `app-profiles` JSON entry).
 *
 * @param {string} uuid
 * @param {string} key
 * @param {any} value
 * @returns {boolean}
 */
export function updateContainsCustomCommand(uuid, key, value) {
    if (uuid !== TOUCHPAD_EXTENSION_UUID)
        return false;

    if (typeof value === 'string') {
        if (isCustomCommandAction(value))
            return true;

        if (key === TOUCHPAD_APP_PROFILES_KEY) {
            const trimmed = value.trim();
            if (!trimmed)
                return false;
            try {
                const parsed = JSON.parse(trimmed);
                const detected = [];
                scanAndSanitizeAppProfilesValue(parsed, TOUCHPAD_APP_PROFILES_KEY, detected, {
                    includeCustomCommands: true,
                    uuid,
                    key,
                });
                return detected.length > 0;
            } catch {
                return trimmed.includes(TOUCHPAD_CUSTOM_COMMAND_PREFIX);
            }
        }
        return false;
    }

    if (Array.isArray(value))
        return value.some(item => isCustomCommandAction(item));

    return false;
}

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
    {exportedAt = new Date().toISOString(), theme = null, appearance = null, enabledExtensions = null} = {}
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

    const payload = {
        formatVersion: BACKUP_FORMAT_VERSION,
        app: BACKUP_APP_ID,
        exportedAt: typeof exportedAt === 'string' && exportedAt.trim()
            ? exportedAt.trim()
            : new Date().toISOString(),
        extensions,
    };

    const rawAppearance = isPlainObject(appearance)
        ? appearance
        : (isPlainObject(theme) ? theme : null);
    if (rawAppearance) {
        const normalizedAppearance = normalizeThemeConfig(rawAppearance);
        payload.appearance = normalizedAppearance;
        payload.theme = normalizedAppearance;
    }

    if (Array.isArray(enabledExtensions)) {
        payload.enabledExtensions = [...new Set(
            enabledExtensions.filter(uuid => isValidNomonUuid(uuid))
        )].sort((a, b) => a.localeCompare(b, 'en'));
    }

    return payload;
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

    const payload = {
        formatVersion: version,
        app: typeof parsed.app === 'string' ? parsed.app : BACKUP_APP_ID,
        exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
        extensions: cleanExtensions,
    };

    const rawAppearance = isPlainObject(parsed.appearance)
        ? parsed.appearance
        : (isPlainObject(parsed.theme) ? parsed.theme : null);
    if (rawAppearance) {
        const normalizedAppearance = normalizeThemeConfig(rawAppearance);
        payload.appearance = normalizedAppearance;
        payload.theme = normalizedAppearance;
    } else if (parsed.appearance === null || parsed.theme === null) {
        payload.appearance = null;
        payload.theme = null;
    }

    if (Array.isArray(parsed.enabledExtensions)) {
        payload.enabledExtensions = [...new Set(
            parsed.enabledExtensions.filter(uuid => isValidNomonUuid(uuid))
        )].sort((a, b) => a.localeCompare(b, 'en'));
    } else if (parsed.enabledExtensions === null) {
        payload.enabledExtensions = null;
    }

    return {
        ok: true,
        payload,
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
 * @param {Map<string, {uuid: string, displayName?: string, schemaId: string, keys: Record<string, {type: string, range?: object|null, currentValue?: any, defaultValue?: any}>}>|Record<string, object>} installedSchemas
 * @param {object} [options]
 * @param {boolean} [options.includeCustomCommands=false]
 * @returns {{
 *   includeCustomCommands: boolean,
 *   detectedCommands: Array<{uuid: string, key: string, location: string, command: string, rawValue: string}>,
 *   applicableExtensions: Array<{
 *     uuid: string,
 *     displayName: string,
 *     schemaId: string,
 *     updates: Array<{key: string, type: string, value: any, previousValue: any, changed: boolean}>,
 *     changedCount: number,
 *     unchangedCount: number,
 *     skippedKeys: Array<{key: string, reason: string, invalidType: boolean, blockedCustomCommand?: boolean}>,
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
 *     detectedCommandsCount: number,
 *   },
 * }}
 */
export function planSettingsRestore(
    payload,
    installedSchemas,
    {includeCustomCommands = false, currentTheme = null, currentAppearance = null, extensions = null} = {}
) {
    const allowCustomCommands = includeCustomCommands === true;
    const schemaMap = toSchemaMap(installedSchemas);
    const backupExtensions = isPlainObject(payload?.extensions) ? payload.extensions : {};
    const uuids = Object.keys(backupExtensions).sort((a, b) => a.localeCompare(b, 'en'));

    const applicableExtensions = [];
    const skippedExtensions = [];
    const detectedCommands = [];

    let keysToUpdate = 0;
    let unchangedKeys = 0;
    let skippedKeysCount = 0;
    let blockedCommandKeysCount = 0;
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

            let effectiveValue = incomingValue;
            if (uuid === TOUCHPAD_EXTENSION_UUID) {
                const inspection = inspectTouchpadSettingForCommands(key, incomingValue, keySpec, {
                    includeCustomCommands: allowCustomCommands,
                    uuid,
                });
                if (inspection.detected.length > 0)
                    detectedCommands.push(...inspection.detected);

                if (inspection.skip) {
                    skippedKeys.push({
                        key,
                        reason: inspection.skipReason || 'Custom command (cmd:) excluded by default.',
                        invalidType: Boolean(inspection.invalidType),
                        blockedCustomCommand: Boolean(inspection.blockedCustomCommand),
                    });
                    skippedKeysCount += 1;
                    if (inspection.blockedCustomCommand && !inspection.invalidType)
                        blockedCommandKeysCount += 1;
                    if (inspection.invalidType)
                        invalidValueCount += 1;
                    continue;
                }
                effectiveValue = inspection.value;
            }

            const hasCurrent = Object.prototype.hasOwnProperty.call(keySpec, 'currentValue');
            const previousValue = hasCurrent ? keySpec.currentValue : undefined;
            const changed = !hasCurrent || !areSettingValuesEqual(previousValue, effectiveValue);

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
                value: cloneSettingValue(effectiveValue),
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

    let themeUpdate = null;
    const rawIncomingAppearance = isPlainObject(payload?.appearance)
        ? payload.appearance
        : (isPlainObject(payload?.theme) ? payload.theme : null);
    const rawCurrentAppearance = isPlainObject(currentAppearance)
        ? currentAppearance
        : (isPlainObject(currentTheme) ? currentTheme : null);
    if (rawIncomingAppearance) {
        const incoming = normalizeThemeConfig(rawIncomingAppearance);
        const current = rawCurrentAppearance ? normalizeThemeConfig(rawCurrentAppearance) : null;
        const changed = current === null || JSON.stringify(current) !== JSON.stringify(incoming);
        themeUpdate = {current, incoming, changed};
    }

    let enabledExtensionsPlan = null;
    if (Array.isArray(payload?.enabledExtensions) && Array.isArray(extensions)) {
        const desiredSet = new Set(payload.enabledExtensions.filter(uuid => isValidNomonUuid(uuid)));
        const byUuid = new Map();
        for (const ext of extensions) {
            if (ext && typeof ext.uuid === 'string')
                byUuid.set(ext.uuid, ext);
        }

        const isActiveExt = ext => Boolean(
            ext?.status
                ? (ext.status.isActive || ext.status.state === EXT_STATE.ACTIVE)
                : (ext?.enabled || ext?.state === EXT_STATE.ACTIVE)
        );

        const toEnable = [];
        const toDisable = [];
        const missing = [];

        for (const uuid of [...desiredSet].sort((a, b) => a.localeCompare(b, 'en'))) {
            const ext = byUuid.get(uuid);
            if (!ext?.installedOnDisk)
                missing.push(uuid);
            else if (!isActiveExt(ext))
                toEnable.push(uuid);
        }

        for (const [uuid, ext] of byUuid.entries()) {
            if (desiredSet.has(uuid))
                continue;
            if (ext?.installedOnDisk && isActiveExt(ext))
                toDisable.push(uuid);
        }
        toDisable.sort((a, b) => a.localeCompare(b, 'en'));

        enabledExtensionsPlan = {
            toEnable,
            toDisable,
            missing,
            changed: toEnable.length > 0 || toDisable.length > 0,
        };
    }

    return {
        includeCustomCommands: allowCustomCommands,
        detectedCommands,
        applicableExtensions,
        skippedExtensions,
        themeUpdate,
        appearanceUpdate: themeUpdate,
        enabledExtensionsPlan,
        summary: {
            totalInBackup: uuids.length,
            matchingExtensions: applicableExtensions.length,
            extensionsWithChanges,
            keysToUpdate,
            unchangedKeys,
            skippedExtensionsCount: skippedExtensions.length,
            skippedKeysCount,
            blockedCommandKeysCount,
            invalidValueCount,
            detectedCommandsCount: detectedCommands.length,
            themeChanged: Boolean(themeUpdate?.changed),
            appearanceChanged: Boolean(themeUpdate?.changed),
            enabledToEnableCount: enabledExtensionsPlan?.toEnable?.length ?? 0,
            enabledToDisableCount: enabledExtensionsPlan?.toDisable?.length ?? 0,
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
    const blockedCommandKeys = s.blockedCommandKeysCount ?? 0;
    const otherSkippedKeys = Math.max(0, skippedKeys - blockedCommandKeys);
    const detectedCommandsCount = s.detectedCommandsCount ?? (
        Array.isArray(plan?.detectedCommands) ? plan.detectedCommands.length : 0
    );
    const includeCustomCommands = plan?.includeCustomCommands === true;

    const lines = [];
    if (keyCount > 0) {
        const extNoun = extCount === 1 ? 'extension' : 'extensions';
        const keyNoun = keyCount === 1 ? 'setting' : 'settings';
        lines.push(`Ready to update ${keyCount} ${keyNoun} across ${extCount} installed ${extNoun}.`);
    } else if ((s.matchingExtensions ?? 0) > 0) {
        if (detectedCommandsCount > 0 && !includeCustomCommands)
            lines.push('No non-command settings need to be updated.');
        else
            lines.push('All matching installed extension settings already match this backup.');
    } else {
        lines.push('No installed @nomon.local extensions match this backup file.');
    }

    if (detectedCommandsCount > 0) {
        const cmdNoun = detectedCommandsCount === 1 ? 'command' : 'commands';
        if (includeCustomCommands) {
            lines.push(
                `Warning: ${detectedCommandsCount} custom ${cmdNoun} (cmd:) will be imported and can run on your system.`
            );
        } else {
            lines.push(
                `Security notice: ${detectedCommandsCount} custom ${cmdNoun} (cmd:) detected and skipped by default.`
            );
        }
    }

    const notes = [];
    if (unchanged > 0)
        notes.push(`${unchanged} already up to date`);
    if (skippedExts > 0)
        notes.push(`${skippedExts} uninstalled or mismatched ${skippedExts === 1 ? 'extension' : 'extensions'} skipped`);
    if (otherSkippedKeys > 0)
        notes.push(`${otherSkippedKeys} unknown or incompatible ${otherSkippedKeys === 1 ? 'key' : 'keys'} skipped`);

    if (plan?.appearanceUpdate?.changed || plan?.themeUpdate?.changed)
        lines.push('Appearance theme configuration will be updated.');

    if (plan?.enabledExtensionsPlan?.changed) {
        const enableCount = plan.enabledExtensionsPlan.toEnable.length;
        const disableCount = plan.enabledExtensionsPlan.toDisable.length;
        const stateParts = [];
        if (enableCount > 0)
            stateParts.push(`enable ${enableCount}`);
        if (disableCount > 0)
            stateParts.push(`disable ${disableCount}`);
        lines.push(`Active extensions: ${stateParts.join(', ')}.`);
    }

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
    const themeApplied = result?.themeApplied === true || result?.appearanceApplied === true;
    const enabledChangedCount = result?.enabledChangedCount ?? 0;
    const skippedTotal = (result?.skippedExtensionsCount ?? 0) + (result?.skippedKeysCount ?? 0);
    const failedKeys = (result?.failedKeys ?? 0) + (result?.enabledFailedCount ?? 0);

    if (updatedKeys === 0 && !themeApplied && enabledChangedCount === 0 && failedKeys === 0)
        return 'No settings needed to be updated';

    const parts = [];
    if (updatedKeys > 0) {
        const extNoun = updatedExts === 1 ? 'extension' : 'extensions';
        const keyNoun = updatedKeys === 1 ? 'setting' : 'settings';
        parts.push(`Imported ${updatedKeys} ${keyNoun} across ${updatedExts} ${extNoun}`);
    } else {
        parts.push('Imported backup');
    }
    if (themeApplied)
        parts.push('theme updated');
    if (enabledChangedCount > 0)
        parts.push(`${enabledChangedCount} extension state${enabledChangedCount === 1 ? '' : 's'} updated`);
    if (skippedTotal > 0)
        parts.push(`${skippedTotal} skipped`);
    if (failedKeys > 0)
        parts.push(`${failedKeys} failed`);

    return parts.join(' · ');
}
