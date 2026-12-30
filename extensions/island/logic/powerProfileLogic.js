/**
 * logic/powerProfileLogic.js
 *
 * Pure helpers for normalizing power profiles (`power-saver`, `balanced`,
 * `performance`), mapping GNOME symbolic icons, formatting degraded
 * performance status text, and building accessibility labels.
 * Zero GI, Shell, or UI imports.
 */

export const POWER_PROFILE_ORDER = Object.freeze([
    'power-saver',
    'balanced',
    'performance',
]);

export const DEFAULT_POWER_PROFILE_ICON = 'power-profile-balanced-symbolic';

const PROFILE_META = Object.freeze({
    'power-saver': Object.freeze({
        id: 'power-saver',
        label: 'Power Saver',
        iconName: 'power-profile-power-saver-symbolic',
    }),
    balanced: Object.freeze({
        id: 'balanced',
        label: 'Balanced',
        iconName: 'power-profile-balanced-symbolic',
    }),
    performance: Object.freeze({
        id: 'performance',
        label: 'Performance',
        iconName: 'power-profile-performance-symbolic',
    }),
});

const DEGRADED_REASON_LABELS = Object.freeze({
    'lap-detected': 'Performance degraded: lap detected',
    'high-operating-temperature': 'Performance degraded: high temperature',
    'performance-inhibited': 'Performance temporarily degraded',
});

/**
 * Normalizes a raw profile identifier (string or `{Profile: string}` entry)
 * to a canonical known profile ID, or '' if unsupported.
 *
 * @param {string|{Profile?: string, profile?: string, id?: string}|null|undefined} raw
 * @returns {string}
 */
export function normalizePowerProfileId(raw) {
    let candidate = '';
    if (typeof raw === 'string')
        candidate = raw;
    else if (raw && typeof raw === 'object')
        candidate = raw.Profile ?? raw.profile ?? raw.id ?? '';

    if (typeof candidate !== 'string')
        return '';
    const trimmed = candidate.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(PROFILE_META, trimmed) ? trimmed : '';
}

/**
 * Maps a power profile identifier to its GNOME symbolic icon name.
 *
 * @param {string|null|undefined} profile
 * @returns {string}
 */
export function resolvePowerProfileIcon(profile) {
    const id = normalizePowerProfileId(profile);
    return id ? PROFILE_META[id].iconName : DEFAULT_POWER_PROFILE_ICON;
}

/**
 * Maps a power profile identifier to its human-readable display label.
 *
 * @param {string|null|undefined} profile
 * @returns {string}
 */
export function resolvePowerProfileLabel(profile) {
    const id = normalizePowerProfileId(profile);
    return id ? PROFILE_META[id].label : 'Balanced';
}

/**
 * Formats the D-Bus `PerformanceDegraded` reason string into a short
 * user-facing status message, or '' when performance is not degraded.
 *
 * @param {string|null|undefined} reason
 * @returns {string}
 */
export function formatPerformanceDegradedReason(reason) {
    if (typeof reason !== 'string')
        return '';
    const key = reason.trim().toLowerCase();
    if (!key)
        return '';
    if (Object.prototype.hasOwnProperty.call(DEGRADED_REASON_LABELS, key))
        return DEGRADED_REASON_LABELS[key];
    return 'Performance degraded';
}

/**
 * Builds an accessibility label for the compact Power Profile drawer toggle button.
 *
 * @param {{activeProfile?: string, expanded?: boolean, degradedReason?: string}} [state]
 * @returns {string}
 */
export function buildPowerProfileToggleAccessibleName({
    activeProfile = '',
    expanded = false,
    degradedReason = '',
} = {}) {
    const action = expanded ? 'Hide' : 'Show';
    const label = resolvePowerProfileLabel(activeProfile);
    const degraded = formatPerformanceDegradedReason(degradedReason);
    if (degraded)
        return `${action} power profiles (current: ${label}, ${degraded.toLowerCase()})`;
    return `${action} power profiles (current: ${label})`;
}

/**
 * Builds an accessibility label for a single power profile option button.
 *
 * @param {{id?: string, label?: string, active?: boolean, pending?: boolean}} [item]
 * @returns {string}
 */
export function buildPowerProfileItemAccessibleName({
    id = '',
    label = '',
    active = false,
    pending = false,
} = {}) {
    const display = label || resolvePowerProfileLabel(id);
    if (pending)
        return `Switching power profile to ${display}`;
    if (active)
        return `${display} (active power profile)`;
    return `Switch power profile to ${display}`;
}

/**
 * Normalizes, deduplicates, filters unknown entries, and orders available
 * power profiles in canonical order (`power-saver`, `balanced`, `performance`).
 *
 * @param {Array<string|object>} [rawProfiles=[]]
 * @param {{activeProfile?: string, pendingProfile?: string}} [options]
 * @returns {Array<{id: string, label: string, iconName: string, active: boolean, pending: boolean, accessibleName: string}>}
 */
export function preparePowerProfiles(rawProfiles = [], {
    activeProfile = '',
    pendingProfile = '',
} = {}) {
    if (!Array.isArray(rawProfiles) || rawProfiles.length === 0)
        return [];

    const activeId = normalizePowerProfileId(activeProfile);
    const pendingId = normalizePowerProfileId(pendingProfile);
    const seen = new Set();

    for (const raw of rawProfiles) {
        const id = normalizePowerProfileId(raw);
        if (id)
            seen.add(id);
    }

    const result = [];
    for (const id of POWER_PROFILE_ORDER) {
        if (!seen.has(id))
            continue;
        const meta = PROFILE_META[id];
        const active = id === activeId;
        const pending = id === pendingId;
        result.push({
            id: meta.id,
            label: meta.label,
            iconName: meta.iconName,
            active,
            pending,
            accessibleName: buildPowerProfileItemAccessibleName({
                id: meta.id,
                label: meta.label,
                active,
                pending,
            }),
        });
    }

    return result;
}
