/**
 * tools/manager/extensionModel.js
 *
 * Pure logic for filtering, merging, sorting, and mapping status for
 * Nomon ecosystem GNOME Shell extensions (@nomon.local).
 * Zero gi:// dependencies so it can be unit-tested in complete isolation.
 */

export const NOMON_UUID_SUFFIX = '@nomon.local';

/**
 * Standard GNOME Shell ExtensionState numeric values.
 */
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
 * Normalized semantic status kinds for UI badges and controls.
 */
export const STATUS_KIND = Object.freeze({
    ENABLED: 'enabled',
    DISABLED: 'disabled',
    ERROR: 'error',
    OUT_OF_DATE: 'out-of-date',
    NOT_INSTALLED: 'not-installed',
    RESTART_REQUIRED: 'restart-required',
    OFFLINE: 'offline',
    INSTALLED: 'installed',
});

/**
 * Returns true if the given extension UUID belongs to the Nomon ecosystem.
 *
 * @param {unknown} uuid
 * @returns {boolean}
 */
export function isNomonExtension(uuid) {
    if (typeof uuid !== 'string')
        return false;
    const trimmed = uuid.trim();
    return trimmed.length > NOMON_UUID_SUFFIX.length && trimmed.endsWith(NOMON_UUID_SUFFIX);
}

/**
 * Safely unpacks a GLib.Variant-like object or returns the raw value as-is.
 *
 * @param {any} value
 * @returns {any}
 */
export function unpackValue(value) {
    if (value && typeof value.unpack === 'function')
        return value.unpack();
    if (value && typeof value.deepUnpack === 'function')
        return value.deepUnpack();
    return value;
}

/**
 * Extracts a normalized string field from a GNOME Shell extension info map.
 *
 * @param {object|null|undefined} shellInfo
 * @param {string} key
 * @param {string} [fallback='']
 * @returns {string}
 */
function readShellString(shellInfo, key, fallback = '') {
    if (!shellInfo || !(key in shellInfo))
        return fallback;
    const val = unpackValue(shellInfo[key]);
    if (val === null || val === undefined)
        return fallback;
    return String(val);
}

/**
 * Formats an extension version value into a display string (e.g. "v1") or empty string.
 *
 * @param {unknown} version
 * @returns {string}
 */
export function formatVersion(version) {
    const raw = unpackValue(version);
    if (raw === null || raw === undefined || raw === '')
        return '';
    const str = String(raw).trim();
    if (!str)
        return '';
    return str.startsWith('v') ? str : `v${str}`;
}

/**
 * Resolves the normalized UI status, badge styling, toggleability, and preferences
 * availability for an extension from its disk + GNOME Shell state.
 *
 * @param {object} params
 * @param {boolean} [params.installedOnDisk=false]
 * @param {object|null} [params.shellInfo=null]
 * @param {boolean} [params.shellConnected=false]
 * @param {boolean} [params.userExtensionsDisabled=false]
 * @returns {{
 *   kind: string,
 *   label: string,
 *   badgeCssClass: string,
 *   state: number|null,
 *   isActive: boolean,
 *   isLoadedInShell: boolean,
 *   canToggle: boolean,
 *   hasPrefs: boolean,
 *   canOpenPrefs: boolean,
 *   prefsSubtitle: string,
 *   errorMessage: string,
 * }}
 */
export function resolveExtensionStatus({
    installedOnDisk = false,
    shellInfo = null,
    shellConnected = false,
    userExtensionsDisabled = false,
} = {}) {
    const isLoadedInShell = Boolean(shellInfo);
    const state = isLoadedInShell ? Number(unpackValue(shellInfo.state)) : null;
    const errorMessage = readShellString(shellInfo, 'error', '').trim();
    const hasPrefs = Boolean(unpackValue(shellInfo?.hasPrefs));

    let kind = STATUS_KIND.NOT_INSTALLED;
    let label = 'Not Installed';
    let badgeCssClass = 'nomon-manager-pill-muted';
    let isActive = false;

    if (!installedOnDisk && !isLoadedInShell) {
        kind = STATUS_KIND.NOT_INSTALLED;
        label = 'Not Installed';
        badgeCssClass = 'nomon-manager-pill-muted';
    } else if (installedOnDisk && !isLoadedInShell) {
        if (shellConnected) {
            kind = STATUS_KIND.RESTART_REQUIRED;
            label = 'Restart Required';
            badgeCssClass = 'nomon-manager-pill-warning';
        } else {
            kind = STATUS_KIND.OFFLINE;
            label = 'Installed';
            badgeCssClass = 'nomon-manager-pill-muted';
        }
    } else {
        switch (state) {
        case EXT_STATE.ACTIVE:
            kind = STATUS_KIND.ENABLED;
            label = 'Enabled';
            badgeCssClass = 'nomon-manager-pill-enabled';
            isActive = true;
            break;
        case EXT_STATE.ACTIVATING:
            kind = STATUS_KIND.ENABLED;
            label = 'Enabling…';
            badgeCssClass = 'nomon-manager-pill-enabled';
            isActive = true;
            break;
        case EXT_STATE.INACTIVE:
        case EXT_STATE.INITIALIZED:
        case EXT_STATE.DEACTIVATING:
            kind = STATUS_KIND.DISABLED;
            label = 'Disabled';
            badgeCssClass = 'nomon-manager-pill-disabled';
            break;
        case EXT_STATE.ERROR:
            kind = STATUS_KIND.ERROR;
            label = 'Error';
            badgeCssClass = 'nomon-manager-pill-error';
            break;
        case EXT_STATE.OUT_OF_DATE:
            kind = STATUS_KIND.OUT_OF_DATE;
            label = 'Out of Date';
            badgeCssClass = 'nomon-manager-pill-warning';
            break;
        case EXT_STATE.UNINSTALLED:
            kind = STATUS_KIND.NOT_INSTALLED;
            label = 'Not Installed';
            badgeCssClass = 'nomon-manager-pill-muted';
            break;
        default:
            kind = STATUS_KIND.INSTALLED;
            label = 'Installed';
            badgeCssClass = 'nomon-manager-pill-disabled';
            break;
        }
    }

    const toggleableState =
        state !== EXT_STATE.OUT_OF_DATE &&
        state !== EXT_STATE.UNINSTALLED;

    const canToggle = Boolean(shellConnected && isLoadedInShell && toggleableState);
    const canOpenPrefs = Boolean(shellConnected && isLoadedInShell && hasPrefs);

    let prefsSubtitle = 'Configure extension settings in GNOME Shell';
    if (!installedOnDisk && !isLoadedInShell)
        prefsSubtitle = 'Install this extension to configure preferences';
    else if (!shellConnected)
        prefsSubtitle = 'Unavailable while GNOME Shell D-Bus is offline';
    else if (!isLoadedInShell)
        prefsSubtitle = 'Restart GNOME Shell to load this extension before opening preferences';
    else if (!hasPrefs)
        prefsSubtitle = 'This extension does not provide a preferences window';
    else if (userExtensionsDisabled)
        prefsSubtitle = 'Open settings (note: user extensions are globally paused)';

    return {
        kind,
        label,
        badgeCssClass,
        state,
        isActive,
        isLoadedInShell,
        canToggle,
        hasPrefs,
        canOpenPrefs,
        prefsSubtitle,
        errorMessage,
    };
}

/**
 * Merges repository-discovered extensions and GNOME Shell D-Bus extensions into
 * a single sorted list restricted strictly to `@nomon.local` extensions.
 *
 * @param {object} params
 * @param {Array<{slug: string, meta: object, installedOnDisk: boolean}>} [params.repoExtensions=[]]
 * @param {Record<string, object>} [params.shellExtensions={}]
 * @param {boolean} [params.shellConnected=false]
 * @param {boolean} [params.userExtensionsDisabled=false]
 * @returns {Array<object>}
 */
export function mergeAndSortExtensions({
    repoExtensions = [],
    shellExtensions = {},
    shellConnected = false,
    userExtensionsDisabled = false,
} = {}) {
    const byUuid = new Map();

    // 1. Seed with repository extensions matching @nomon.local
    for (const item of repoExtensions) {
        const uuid = item?.meta?.uuid;
        if (!isNomonExtension(uuid))
            continue;

        byUuid.set(uuid, {
            uuid,
            slug: item.slug || uuid.slice(0, -NOMON_UUID_SUFFIX.length),
            repoMeta: item.meta,
            installedOnDisk: Boolean(item.installedOnDisk),
            inRepo: true,
            shellInfo: null,
        });
    }

    // 2. Merge GNOME Shell installed @nomon.local extensions (including those outside this checkout)
    for (const [uuid, shellInfo] of Object.entries(shellExtensions ?? {})) {
        if (!isNomonExtension(uuid))
            continue;

        const existing = byUuid.get(uuid);
        if (existing) {
            existing.shellInfo = shellInfo;
            existing.installedOnDisk = true;
        } else {
            byUuid.set(uuid, {
                uuid,
                slug: uuid.slice(0, -NOMON_UUID_SUFFIX.length),
                repoMeta: null,
                installedOnDisk: true,
                inRepo: false,
                shellInfo,
            });
        }
    }

    // 3. Build normalized view models
    const models = [];
    for (const entry of byUuid.values()) {
        const {uuid, slug, repoMeta, shellInfo, installedOnDisk, inRepo} = entry;

        const name =
            (repoMeta?.name && String(repoMeta.name).trim()) ||
            readShellString(shellInfo, 'name', '').trim() ||
            slug;

        const description =
            (repoMeta?.description && String(repoMeta.description).trim()) ||
            readShellString(shellInfo, 'description', '').trim() ||
            'Nomon GNOME Shell extension.';

        const version = formatVersion(
            repoMeta?.version ?? unpackValue(shellInfo?.version) ?? ''
        );

        const status = resolveExtensionStatus({
            installedOnDisk,
            shellInfo,
            shellConnected,
            userExtensionsDisabled,
        });

        models.push({
            uuid,
            slug,
            name,
            description,
            version,
            inRepo,
            installedOnDisk,
            shellInfo,
            status,
        });
    }

    // 4. Deterministic alphabetical sort by display name, tie-breaking on UUID
    models.sort((a, b) => {
        const nameCmp = a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
        if (nameCmp !== 0)
            return nameCmp;
        return a.uuid.localeCompare(b.uuid);
    });

    return models;
}
