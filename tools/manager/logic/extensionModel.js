/**
 * tools/manager/logic/extensionModel.js
 *
 * Pure, GTK-free domain logic for Nomon Manager:
 * - Filtering @nomon.local ecosystem extensions
 * - Merging repository metadata with GNOME Shell D-Bus state
 * - Resolving status pills, toggle eligibility, preferences availability, and sorting
 */

export const NOMON_UUID_SUFFIX = '@nomon.local';
export const NOMON_UUID_PATTERN = /^[a-z0-9][a-z0-9._-]*@nomon\.local$/i;
export const NOMON_SCHEMA_PREFIX = 'org.gnome.shell.extensions.nomon-';
export const NOMON_SCHEMA_ID_PATTERN = /^org\.gnome\.shell\.extensions\.nomon-[a-z0-9][a-z0-9._-]*$/i;
export const VALID_SLUG_PATTERN = /^[a-z][a-z0-9-]*$/;

export const SIDEBAR_FILTERS = Object.freeze([
    Object.freeze({id: 'all', label: 'All'}),
    Object.freeze({id: 'installed', label: 'Installed'}),
    Object.freeze({id: 'active', label: 'Active'}),
    Object.freeze({id: 'updates', label: 'Updates'}),
]);

export const EXTENSION_PRESETS = Object.freeze([
    Object.freeze({
        id: 'minimal',
        label: 'Minimal',
        description: 'A calm, streamlined desktop with just Nomon Island.',
        uuids: Object.freeze(['island@nomon.local']),
    }),
    Object.freeze({
        id: 'productivity',
        label: 'Productivity',
        description: 'Core daily workflow: Island, Command palette, Focus timer, Clipboard history, and Shelf.',
        uuids: Object.freeze([
            'island@nomon.local',
            'command@nomon.local',
            'focus@nomon.local',
            'clip@nomon.local',
            'shelf@nomon.local',
        ]),
    }),
    Object.freeze({
        id: 'full',
        label: 'Full Suite',
        description: 'Every Nomon extension enabled, including command palette, tiling, file actions, prayer times, and touchpad zones.',
        uuids: Object.freeze([
            'island@nomon.local',
            'command@nomon.local',
            'focus@nomon.local',
            'clip@nomon.local',
            'shelf@nomon.local',
            'inset@nomon.local',
            'file@nomon.local',
            'salah@nomon.local',
            'touchpad@nomon.local',
        ]),
    }),
]);

/**
 * Computes a preview plan of what changes when applying a starter profile preset.
 *
 * @param {string} presetId
 * @param {Array<object>} [extensions=[]]
 * @returns {{
 *   preset: object,
 *   toEnable: Array<{uuid: string, name: string, installedOnDisk: boolean, isActive: boolean}>,
 *   toDisable: Array<{uuid: string, name: string, installedOnDisk: boolean, isActive: boolean}>,
 *   missingToInstall: Array<{uuid: string, name: string, installedOnDisk: boolean, isActive: boolean}>,
 *   alreadyMatching: Array<{uuid: string, name: string, installedOnDisk: boolean, isActive: boolean}>,
 *   hasChanges: boolean,
 * }|null}
 */
export function computePresetChangePlan(presetId, extensions = []) {
    const preset = EXTENSION_PRESETS.find(item => item.id === presetId);
    if (!preset)
        return null;

    const targetUuids = new Set(preset.uuids);
    const byUuid = new Map();
    if (Array.isArray(extensions)) {
        for (const ext of extensions) {
            if (ext && typeof ext.uuid === 'string')
                byUuid.set(ext.uuid, ext);
        }
    }

    const toItem = (uuid, ext) => {
        const installedOnDisk = Boolean(ext?.installedOnDisk);
        const isActive = Boolean(
            ext?.status
                ? (ext.status.isActive || ext.status.state === EXT_STATE.ACTIVE)
                : (ext?.enabled || ext?.state === EXT_STATE.ACTIVE)
        );
        const rawName = ext?.name || formatManagerDisplayName(uuid);
        return {
            uuid,
            name: String(rawName),
            installedOnDisk,
            isActive,
        };
    };

    const toEnable = [];
    const toDisable = [];
    const missingToInstall = [];
    const alreadyMatching = [];

    for (const uuid of preset.uuids) {
        const ext = byUuid.get(uuid);
        const item = toItem(uuid, ext);
        if (!item.installedOnDisk)
            missingToInstall.push(item);
        else if (!item.isActive)
            toEnable.push(item);
        else
            alreadyMatching.push(item);
    }

    for (const [uuid, ext] of byUuid.entries()) {
        if (targetUuids.has(uuid))
            continue;
        const item = toItem(uuid, ext);
        if (item.installedOnDisk && item.isActive)
            toDisable.push(item);
        else
            alreadyMatching.push(item);
    }

    return {
        preset,
        toEnable,
        toDisable,
        missingToInstall,
        alreadyMatching,
        hasChanges: toEnable.length > 0 || toDisable.length > 0 || missingToInstall.length > 0,
    };
}

function compareVersionStrings(repoStr, installedStr) {
    const a = String(repoStr ?? '').trim().replace(/^v/i, '');
    const b = String(installedStr ?? '').trim().replace(/^v/i, '');
    if (!a || !b || a === b)
        return 0;

    const aParts = a.split('.');
    const bParts = b.split('.');
    const allNumeric =
        aParts.every(p => /^\d+$/.test(p)) &&
        bParts.every(p => /^\d+$/.test(p));

    if (allNumeric) {
        const len = Math.max(aParts.length, bParts.length);
        for (let i = 0; i < len; i++) {
            const av = i < aParts.length ? Number(aParts[i]) : 0;
            const bv = i < bParts.length ? Number(bParts[i]) : 0;
            if (av !== bv)
                return av > bv ? 1 : -1;
        }
        return 0;
    }

    return 1;
}

/**
 * Returns true when local repository metadata declares a newer version than
 * the installed metadata (or GNOME Shell runtime metadata).
 *
 * @param {object|null|undefined} repoMeta
 * @param {object|null|undefined} installedMeta
 * @param {object|null|undefined} [shellInfo=null]
 * @returns {boolean}
 */
export function hasRepoUpdate(repoMeta, installedMeta, shellInfo = null) {
    if (!repoMeta || typeof repoMeta !== 'object')
        return false;

    const shellVersion = shellInfo ? unpackVariant(shellInfo.version) : null;
    const shellVersionName = shellInfo ? unpackVariant(shellInfo['version-name']) : null;

    const repoVersionName = typeof repoMeta['version-name'] === 'string'
        ? repoMeta['version-name'].trim()
        : '';
    const installedVersionName =
        (typeof installedMeta?.['version-name'] === 'string' && installedMeta['version-name'].trim()) ||
        (typeof shellVersionName === 'string' && shellVersionName.trim()) ||
        '';

    if (repoVersionName && installedVersionName) {
        const cmp = compareVersionStrings(repoVersionName, installedVersionName);
        if (cmp !== 0)
            return cmp > 0;
    }

    const repoVersion = Number(repoMeta.version);
    const rawInstalledVersion = installedMeta?.version ?? shellVersion;
    const installedVersion = rawInstalledVersion !== null && rawInstalledVersion !== undefined && rawInstalledVersion !== ''
        ? Number(rawInstalledVersion)
        : Number.NaN;

    if (Number.isFinite(repoVersion) && Number.isFinite(installedVersion))
        return repoVersion > installedVersion;

    return false;
}

/**
 * Returns true when an extension model represents an installed repository
 * extension with an update available.
 *
 * @param {object|null|undefined} ext
 * @returns {boolean}
 */
export function hasExtensionUpdate(ext) {
    if (!ext || typeof ext !== 'object')
        return false;
    if (!ext.inRepo || !ext.installedOnDisk)
        return false;

    if (typeof ext.hasUpdate === 'boolean')
        return ext.hasUpdate;
    if (typeof ext.updateAvailable === 'boolean')
        return ext.updateAvailable;

    if (ext.repoMeta && (ext.installedMeta || ext.shellInfo))
        return hasRepoUpdate(ext.repoMeta, ext.installedMeta, ext.shellInfo);

    return false;
}

/**
 * Pure filter for the Nomon Manager sidebar list by search query and status chip.
 *
 * @param {Array<object>} extensions
 * @param {{query?: string, filter?: string}} [options]
 * @returns {Array<object>}
 */
export function filterExtensionsForSidebar(extensions, {query = '', filter = 'all'} = {}) {
    if (!Array.isArray(extensions))
        return [];

    const needle = String(query ?? '').trim().toLowerCase();
    const mode = String(filter ?? 'all').trim().toLowerCase();

    return extensions.filter(ext => {
        if (!ext || typeof ext !== 'object')
            return false;

        if (mode === 'installed' && !ext.installedOnDisk)
            return false;
        if (mode === 'active') {
            const isActive = ext.status
                ? Boolean(ext.status.isActive || ext.status.state === EXT_STATE.ACTIVE)
                : Boolean(ext.enabled || ext.state === EXT_STATE.ACTIVE);
            if (!isActive)
                return false;
        }
        if (mode === 'updates' && !hasExtensionUpdate(ext))
            return false;

        if (!needle)
            return true;

        const name = String(ext.name ?? '').toLowerCase();
        const uuid = String(ext.uuid ?? '').toLowerCase();
        const desc = String(ext.description ?? '').toLowerCase();
        return name.includes(needle) || uuid.includes(needle) || desc.includes(needle);
    });
}

export const EXT_STATE = Object.freeze({
    ACTIVE: 1,
    INACTIVE: 2,
    ERROR: 3,
    OUT_OF_DATE: 4,
    DOWNLOADING: 5,
    INITIALIZED: 6,
    DEACTIVATING: 7,
    ACTIVATING: 8,
    UNINSTALLED: 99,
});

/**
 * Safely unwraps a GLib.Variant-like object or returns plain JS values as-is.
 *
 * @param {any} value
 * @returns {any}
 */
export function unpackVariant(value) {
    if (value === null || value === undefined)
        return value;

    if (typeof value.recursiveUnpack === 'function')
        return value.recursiveUnpack();

    if (typeof value.deepUnpack === 'function')
        return value.deepUnpack();

    if (typeof value.unpack === 'function')
        return value.unpack();

    return value;
}

/**
 * Strictly validates an untrimmed @nomon.local extension UUID for filesystem
 * and D-Bus operations. Rejects whitespace, path separators, "..", control
 * characters, and non-@nomon.local domains.
 *
 * @param {string|null|undefined} uuid
 * @returns {boolean}
 */
export function isValidNomonUuid(uuid) {
    if (typeof uuid !== 'string')
        return false;

    return NOMON_UUID_PATTERN.test(uuid) && !uuid.includes('..');
}

/**
 * Returns true if the given UUID belongs to the Nomon ecosystem (@nomon.local).
 *
 * @param {string|null|undefined} uuid
 * @returns {boolean}
 */
export function isNomonUuid(uuid) {
    if (typeof uuid !== 'string')
        return false;

    return isValidNomonUuid(uuid.trim());
}

/**
 * Strictly validates a local Nomon extension GSettings schema ID.
 * Rejects system schemas, non-Nomon extension schemas, empty suffixes, and traversal sequences.
 *
 * @param {string|null|undefined} schemaId
 * @returns {boolean}
 */
export function isValidNomonSchemaId(schemaId) {
    if (typeof schemaId !== 'string')
        return false;

    const trimmed = schemaId.trim();
    if (!trimmed.startsWith(NOMON_SCHEMA_PREFIX) || trimmed.includes('..'))
        return false;

    return NOMON_SCHEMA_ID_PATTERN.test(trimmed);
}

/**
 * Formats an extension name for display inside Nomon Manager by stripping a
 * redundant leading "Nomon " prefix (case-insensitive) when non-empty
 * remainder text exists.
 *
 * External metadata (metadata.json) keeps the full extension name for GNOME
 * Extension Manager and other surfaces.
 *
 * @param {string|null|undefined} name
 * @returns {string}
 */
export function formatManagerDisplayName(name) {
    if (typeof name !== 'string')
        return '';

    const trimmed = name.trim();
    if (!trimmed)
        return '';

    const stripped = trimmed.replace(/^nomon\s+/i, '').trim();
    return stripped || trimmed;
}

/**
 * Formats a version value from metadata.json or GNOME Shell info into a display string.
 *
 * @param {number|string|null|undefined} version
 * @param {string|null|undefined} versionName
 * @returns {string}
 */
export function formatVersion(version, versionName = null) {
    const cleanName = typeof versionName === 'string' ? versionName.trim() : '';
    if (cleanName)
        return cleanName.startsWith('v') ? cleanName : `v${cleanName}`;

    if (version !== null && version !== undefined && version !== '') {
        const text = String(version).trim();
        if (text)
            return text.startsWith('v') ? text : `v${text}`;
    }

    return 'v1';
}

/**
 * Resolves an optional subtle release-channel badge label (e.g. "Beta",
 * "Experimental", or "Beta · Experimental") for an extension.
 *
 * @param {object|null|undefined} meta
 * @param {object|null|undefined} [shellInfo=null]
 * @returns {string|null}
 */
export function resolveExtensionBadge(meta = null, shellInfo = null) {
    const rawBeta = meta?.beta !== undefined
        ? meta.beta
        : (shellInfo ? unpackVariant(shellInfo.beta) : false);
    const rawExperimental = meta?.experimental !== undefined
        ? meta.experimental
        : (shellInfo ? unpackVariant(shellInfo.experimental) : false);

    if (rawBeta === true && rawExperimental === true)
        return 'Beta · Experimental';
    if (rawBeta === true)
        return 'Beta';
    if (rawExperimental === true)
        return 'Experimental';

    return null;
}

/**
 * Returns transparent architecture and permission disclosure rows for extensions
 * that optionally interact with system device rules or isolated helper processes.
 *
 * @param {string|null|undefined} uuid
 * @returns {{title: string, description: string, rows: Array<{icon: string, title: string, subtitle: string}>}|null}
 */
export function resolveExtensionSecurityNotice(uuid) {
    if (uuid !== 'touchpad@nomon.local')
        return null;

    return {
        title: 'Architecture &amp; Permissions',
        description: 'Zero-root Gesture mode works out of the box; Physical Surface mode uses an optional read-only udev rule.',
        rows: [
            {
                icon: 'preferences-system-details-symbolic',
                title: 'How it works',
                subtitle: 'Gesture mode runs directly inside GNOME Shell with zero root setup or device rules. Optional Physical Surface mode reads normalized [0..1] touchpad coordinates for edge sliders and center grid tiles.',
            },
            {
                icon: 'application-x-executable-symbolic',
                title: 'Helper process',
                subtitle: 'Runs python3 -I -u -B helpers/evdev_helper.py as your normal user (never root) with zero network access. Opens the touchpad read-only only while active, closes it on release, exits after 30 s idle, and stops on lock screen.',
            },
            {
                icon: 'system-users-symbolic',
                title: 'Dedicated group: nomon-touchpad',
                subtitle: 'The optional manual rule creates an empty unprivileged group named nomon-touchpad. Your user is never added to the input or root groups, preventing keyboard access or privilege escalation. Log out and back in once after installing.',
            },
            {
                icon: 'security-high-symbolic',
                title: 'Read-only permission (MODE="0640")',
                subtitle: 'Applies crw-r----- (owner read/write, group read-only, others none) to /dev/input/event[0-9]* touchpads only. Zero write or click-injection permission. Excludes keyboards, keypads, and touchscreens. Never executes sudo or pkexec automatically.',
            },
        ],
    };
}

/**
 * Resolves the UI status pill, detail message, and toggle eligibility for an extension.
 *
 * @param {object} params
 * @param {boolean} [params.installedOnDisk=false]
 * @param {object|null} [params.shellInfo=null]
 * @param {boolean} [params.shellConnected=false]
 * @param {boolean} [params.userExtensionsDisabled=false]
 * @returns {{
 *   key: string,
 *   label: string,
 *   tone: 'enabled'|'disabled'|'error'|'warning'|'neutral',
 *   detail: string,
 *   errorText: string,
 *   state: number|null,
 *   isActive: boolean,
 *   isInstalled: boolean,
 *   canToggle: boolean,
 *   hasError: boolean,
 * }}
 */
export function resolveExtensionStatus({
    installedOnDisk = false,
    shellInfo = null,
    shellConnected = false,
    userExtensionsDisabled = false,
} = {}) {
    const rawState = shellInfo ? unpackVariant(shellInfo.state) : null;
    const state = typeof rawState === 'number' ? rawState : null;
    const rawError = shellInfo ? unpackVariant(shellInfo.error) : '';
    const errorText = typeof rawError === 'string' ? rawError.trim() : '';
    const isInstalled = Boolean(installedOnDisk || (shellInfo && state !== EXT_STATE.UNINSTALLED));

    if (!installedOnDisk && !shellInfo) {
        return {
            key: 'not-installed',
            label: 'Not Installed',
            tone: 'neutral',
            detail: 'Build and install this extension to enable it in GNOME Shell.',
            errorText: '',
            state: null,
            isActive: false,
            isInstalled: false,
            canToggle: false,
            hasError: false,
        };
    }

    if (installedOnDisk && !shellInfo) {
        if (!shellConnected) {
            return {
                key: 'offline',
                label: 'Offline',
                tone: 'neutral',
                detail: 'Installed on disk. Connect to GNOME Shell to manage live state.',
                errorText: '',
                state: null,
                isActive: false,
                isInstalled: true,
                canToggle: false,
                hasError: false,
            };
        }

        return {
            key: 'restart-required',
            label: 'Restart Required',
            tone: 'warning',
            detail: 'Installed on disk. Restart your GNOME Shell session so Shell discovers it.',
            errorText: '',
            state: null,
            isActive: false,
            isInstalled: true,
            canToggle: false,
            hasError: false,
        };
    }

    if (state === EXT_STATE.ERROR) {
        return {
            key: 'error',
            label: 'Error',
            tone: 'error',
            detail: errorText || 'GNOME Shell reported an error loading this extension.',
            errorText: errorText || 'GNOME Shell reported an error loading this extension.',
            state,
            isActive: false,
            isInstalled: true,
            canToggle: Boolean(shellConnected && !userExtensionsDisabled),
            hasError: true,
        };
    }

    if (state === EXT_STATE.OUT_OF_DATE) {
        return {
            key: 'out-of-date',
            label: 'Out of Date',
            tone: 'warning',
            detail: 'This extension does not declare support for the running GNOME Shell version.',
            errorText: '',
            state,
            isActive: false,
            isInstalled: true,
            canToggle: false,
            hasError: false,
        };
    }

    if (state === EXT_STATE.ACTIVE || state === EXT_STATE.ACTIVATING) {
        return {
            key: 'enabled',
            label: 'Enabled',
            tone: 'enabled',
            detail: userExtensionsDisabled
                ? 'Active state will pause while user extensions are globally disabled.'
                : 'Active and running in GNOME Shell.',
            errorText: '',
            state,
            isActive: true,
            isInstalled: true,
            canToggle: Boolean(shellConnected && !userExtensionsDisabled),
            hasError: false,
        };
    }

    if (userExtensionsDisabled) {
        return {
            key: 'paused',
            label: 'Disabled',
            tone: 'warning',
            detail: 'User extensions are globally disabled in GNOME Shell settings.',
            errorText: '',
            state,
            isActive: false,
            isInstalled: true,
            canToggle: false,
            hasError: false,
        };
    }

    return {
        key: 'disabled',
        label: 'Disabled',
        tone: 'disabled',
        detail: shellConnected
            ? 'Installed in GNOME Shell and currently turned off.'
            : 'GNOME Shell is unavailable.',
        errorText: '',
        state,
        isActive: false,
        isInstalled: true,
        canToggle: Boolean(shellConnected),
        hasError: false,
    };
}

/**
 * Returns true when an extension's status warrants displaying a status pill.
 * Standard enabled/disabled states are already conveyed by the toggle switch,
 * so pills are reserved for non-trivial or actionable states (errors, warnings,
 * paused, offline, restart required, or not installed).
 *
 * @param {{key?: string}|null|undefined} status
 * @returns {boolean}
 */
export function shouldShowStatusPill(status) {
    const key = status?.key;
    if (!key)
        return false;

    return key !== 'enabled' && key !== 'disabled';
}

/**
 * Computes preferences row sensitivity and helper subtitle for an extension.
 *
 * @param {object} extension Normalized extension model.
 * @param {object} [options]
 * @param {boolean} [options.shellConnected=false]
 * @returns {{sensitive: boolean, subtitle: string}}
 */
export function resolvePrefsAvailability(extension, {shellConnected = false} = {}) {
    if (!extension?.status?.isInstalled) {
        return {
            sensitive: false,
            subtitle: 'Install this extension first to configure its preferences.',
        };
    }

    if (!shellConnected) {
        return {
            sensitive: false,
            subtitle: 'Unavailable while disconnected from GNOME Shell.',
        };
    }

    if (!extension.inShell) {
        return {
            sensitive: false,
            subtitle: 'Restart GNOME Shell so preferences can be opened.',
        };
    }

    if (!extension.hasPrefs) {
        return {
            sensitive: false,
            subtitle: 'This extension does not provide a preferences dialog.',
        };
    }

    return {
        sensitive: true,
        subtitle: 'Open the native GTK 4 preferences window via GNOME Shell.',
    };
}

/**
 * Computes "Reset Settings to Defaults" row sensitivity and helper subtitle for an extension.
 * Enabled only when the extension is installed on disk and has a valid local Nomon schema.
 *
 * @param {object} extension Normalized extension model.
 * @returns {{sensitive: boolean, subtitle: string}}
 */
export function resolveResetSettingsAvailability(extension) {
    if (!extension?.installedOnDisk) {
        return {
            sensitive: false,
            subtitle: 'Install this extension first to reset its settings.',
        };
    }

    if (!isValidNomonUuid(extension.uuid) || !isValidNomonSchemaId(extension.settingsSchema)) {
        return {
            sensitive: false,
            subtitle: 'This extension does not have a local Nomon settings schema.',
        };
    }

    return {
        sensitive: true,
        subtitle: 'Restore all local extension preferences to their default values.',
    };
}

/**
 * Merges repository extensions, on-disk installed @nomon.local extensions, and
 * GNOME Shell ListExtensions dictionary, keeping only @nomon.local extensions
 * and sorting them deterministically without duplicates.
 *
 * @param {Array<{slug: string, meta: object, installedOnDisk: boolean}>} repoExtensions
 * @param {Record<string, object>} shellExtensions
 * @param {object} [options]
 * @param {boolean} [options.shellConnected=false]
 * @param {boolean} [options.userExtensionsDisabled=false]
 * @param {Array<{uuid?: string, meta?: object, installedOnDisk?: boolean}>} [options.installedExtensions=[]]
 * @returns {Array<object>}
 */
export function mergeAndSortExtensions(
    repoExtensions = [],
    shellExtensions = {},
    {
        shellConnected = false,
        userExtensionsDisabled = false,
        installedExtensions = [],
    } = {}
) {
    const byUuid = new Map();

    for (const item of repoExtensions) {
        const meta = item?.meta ?? {};
        const uuid = typeof meta.uuid === 'string' ? meta.uuid.trim() : '';
        if (!isNomonUuid(uuid))
            continue;

        byUuid.set(uuid, {
            uuid,
            slug: item.slug ?? null,
            repoMeta: meta,
            installedMeta: null,
            installedOnDisk: Boolean(item.installedOnDisk),
            shellInfo: null,
        });
    }

    if (Array.isArray(installedExtensions)) {
        for (const item of installedExtensions) {
            const meta = item?.meta && typeof item.meta === 'object' ? item.meta : null;
            const rawUuid = typeof item?.uuid === 'string'
                ? item.uuid
                : (typeof meta?.uuid === 'string' ? meta.uuid : '');
            const uuid = rawUuid.trim();
            if (!isNomonUuid(uuid))
                continue;

            const isInstalled = item?.installedOnDisk !== false;
            const existing = byUuid.get(uuid);
            if (existing) {
                if (isInstalled)
                    existing.installedOnDisk = true;
                if (!existing.installedMeta && meta)
                    existing.installedMeta = meta;
            } else {
                byUuid.set(uuid, {
                    uuid,
                    slug: null,
                    repoMeta: null,
                    installedMeta: meta,
                    installedOnDisk: isInstalled,
                    shellInfo: null,
                });
            }
        }
    }

    if (shellExtensions && typeof shellExtensions === 'object') {
        for (const [rawUuid, info] of Object.entries(shellExtensions)) {
            const uuid = typeof rawUuid === 'string' ? rawUuid.trim() : '';
            if (!isNomonUuid(uuid))
                continue;

            const existing = byUuid.get(uuid);
            if (existing) {
                existing.shellInfo = info;
            } else {
                byUuid.set(uuid, {
                    uuid,
                    slug: null,
                    repoMeta: null,
                    installedMeta: null,
                    installedOnDisk: false,
                    shellInfo: info,
                });
            }
        }
    }

    const normalized = [];
    for (const entry of byUuid.values()) {
        const repoMeta = entry.repoMeta ?? null;
        const installedMeta = entry.installedMeta ?? null;
        const shellInfo = entry.shellInfo ?? null;

        const shellName = shellInfo ? unpackVariant(shellInfo.name) : null;
        const shellDesc = shellInfo ? unpackVariant(shellInfo.description) : null;
        const shellVersion = shellInfo ? unpackVariant(shellInfo.version) : null;
        const shellVersionName = shellInfo ? unpackVariant(shellInfo['version-name']) : null;
        const hasPrefs = Boolean(shellInfo ? unpackVariant(shellInfo.hasPrefs) : false);
        const shellEnabled = Boolean(shellInfo ? unpackVariant(shellInfo.enabled) : false);

        const name = (typeof repoMeta?.name === 'string' && repoMeta.name.trim()) ||
            (typeof shellName === 'string' && shellName.trim()) ||
            (typeof installedMeta?.name === 'string' && installedMeta.name.trim()) ||
            entry.slug ||
            entry.uuid;
        const displayName = formatManagerDisplayName(name) || name;

        const description = (typeof repoMeta?.description === 'string' && repoMeta.description.trim()) ||
            (typeof shellDesc === 'string' && shellDesc.trim()) ||
            (typeof installedMeta?.description === 'string' && installedMeta.description.trim()) ||
            'Nomon GNOME Shell extension.';

        const versionLabel = formatVersion(
            repoMeta?.version ?? shellVersion ?? installedMeta?.version,
            repoMeta?.['version-name'] ?? shellVersionName ?? installedMeta?.['version-name']
        );
        const badgeLabel = resolveExtensionBadge(repoMeta ?? installedMeta, shellInfo);
        const settingsSchema = (typeof installedMeta?.['settings-schema'] === 'string' && installedMeta['settings-schema'].trim()) ||
            (typeof repoMeta?.['settings-schema'] === 'string' && repoMeta['settings-schema'].trim()) ||
            null;

        const status = resolveExtensionStatus({
            installedOnDisk: entry.installedOnDisk,
            shellInfo,
            shellConnected,
            userExtensionsDisabled,
        });
        const hasUpdate = Boolean(
            repoMeta &&
            entry.installedOnDisk &&
            hasRepoUpdate(repoMeta, installedMeta, shellInfo)
        );

        normalized.push({
            uuid: entry.uuid,
            slug: entry.slug,
            name,
            displayName,
            description,
            versionLabel,
            badgeLabel,
            settingsSchema,
            inRepo: Boolean(repoMeta),
            inShell: Boolean(shellInfo),
            installedOnDisk: entry.installedOnDisk,
            hasUpdate,
            hasPrefs,
            enabled: Boolean(status.isActive || shellEnabled),
            status,
        });
    }

    normalized.sort((a, b) => {
        const nameCmp = a.displayName.localeCompare(b.displayName, 'en', {sensitivity: 'base'});
        if (nameCmp !== 0)
            return nameCmp;
        return a.uuid.localeCompare(b.uuid, 'en');
    });

    return normalized;
}

/**
 * Resolves which extension UUID should be selected after a list refresh.
 *
 * @param {Array<{uuid: string}>} extensions
 * @param {string|null|undefined} currentUuid
 * @returns {string|null}
 */
export function resolveSelection(extensions, currentUuid = null) {
    if (!Array.isArray(extensions) || extensions.length === 0)
        return null;

    if (currentUuid && extensions.some(ext => ext.uuid === currentUuid))
        return currentUuid;

    return extensions[0].uuid;
}

/**
 * Strictly validates a local repository extension slug for argv invocation.
 *
 * @param {string|null|undefined} slug
 * @returns {boolean}
 */
export function isValidExtensionSlug(slug) {
    return typeof slug === 'string' && VALID_SLUG_PATTERN.test(slug);
}

/**
 * Returns true when an extension is present in the local repository checkout,
 * has a valid slug, and is currently installed (on disk or reported installed).
 * Orphaned/legacy (!inRepo) and uninstalled extensions return false.
 *
 * @param {object|null|undefined} ext
 * @returns {boolean}
 */
export function isInstalledRepoExtension(ext) {
    if (!ext || ext.inRepo !== true)
        return false;

    if (!isValidExtensionSlug(ext.slug))
        return false;

    return Boolean(ext.installedOnDisk || ext.status?.isInstalled || ext.installed);
}

/**
 * Filters an extension list down to unique, currently installed repository
 * extensions eligible for offline local bulk update.
 *
 * @param {Array<object>|null|undefined} extensions
 * @returns {Array<object>}
 */
export function getUpdatableRepoExtensions(extensions = []) {
    if (!Array.isArray(extensions))
        return [];

    const seenSlugs = new Set();
    const eligible = [];
    for (const ext of extensions) {
        if (!isInstalledRepoExtension(ext))
            continue;
        if (seenSlugs.has(ext.slug))
            continue;
        seenSlugs.add(ext.slug);
        eligible.push(ext);
    }
    return eligible;
}

/**
 * Formats a concise user-facing summary for a completed local bulk update,
 * including the Wayland session reload note.
 *
 * @param {number} count
 * @returns {string}
 */
export function formatBulkUpdateSummary(count) {
    const safeCount = Number.isInteger(count) && count > 0 ? count : 0;
    if (safeCount === 0)
        return 'No installed repository extensions to update';

    const noun = safeCount === 1 ? 'extension' : 'extensions';
    return `Updated ${safeCount} ${noun} — log out and back in on Wayland to reload`;
}

/**
 * Parses Nomon Manager CLI arguments cleanly while rejecting invalid slugs/UUIDs.
 * Supports:
 * - optional positional `<rootDir>`
 * - `--extension <slug|uuid>`
 * - `--extension=<slug|uuid>`
 *
 * @param {string[]} [argv=[]]
 * @returns {{rootDirArg: string|null, initialExtensionUuid: string|null}}
 */
export function parseManagerCliArgs(argv = []) {
    const args = Array.isArray(argv) ? argv : [];
    let rootDirArg = null;
    let initialExtensionUuid = null;

    const parseTarget = raw => {
        if (typeof raw !== 'string')
            return null;
        const trimmed = raw.trim().toLowerCase();
        if (!trimmed)
            return null;
        if (trimmed.endsWith(NOMON_UUID_SUFFIX)) {
            const slugPart = trimmed.slice(0, -NOMON_UUID_SUFFIX.length);
            return VALID_SLUG_PATTERN.test(slugPart) ? trimmed : null;
        }
        return VALID_SLUG_PATTERN.test(trimmed) ? `${trimmed}${NOMON_UUID_SUFFIX}` : null;
    };

    for (let i = 0; i < args.length; i++) {
        const token = typeof args[i] === 'string' ? args[i].trim() : '';
        if (!token)
            continue;
        if (token === '--') {
            if (!rootDirArg && i + 1 < args.length && typeof args[i + 1] === 'string')
                rootDirArg = args[i + 1].trim() || null;
            break;
        }
        if (token === '--extension' || token === '-e') {
            const value = i + 1 < args.length ? args[i + 1] : '';
            const parsed = parseTarget(value);
            if (parsed)
                initialExtensionUuid = parsed;
            i += 1;
            continue;
        }
        if (token.startsWith('--extension=')) {
            const parsed = parseTarget(token.slice('--extension='.length));
            if (parsed)
                initialExtensionUuid = parsed;
            continue;
        }
        if (token.startsWith('-'))
            continue;
        if (!rootDirArg)
            rootDirArg = token;
    }

    return {rootDirArg, initialExtensionUuid};
}
