/**
 * extensions/inset/logic/workspaceProfileLogic.js
 *
 * Pure, dependency-free Workspace Profile registry, validator, serializer,
 * and workspace binding resolver for Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from gi://, resource:///, ../ui/, or ../services/.
 * - Supports built-in layout templates (`coding-65-35`, `equal-50-50`,
 *   `zen-focus`, `freeform`) plus user-defined BSP layout templates with
 *   safe JSON validation and workspace binding resolution.
 */

export const MAX_CUSTOM_PROFILES = 16;
export const MAX_PROFILE_NAME_LENGTH = 40;
export const MAX_GAP_OVERRIDE_PX = 128;
export const MAX_WORKSPACE_INDEX = 35;
export const DEFAULT_PRIMARY_RATIO = 0.5;
export const MIN_PROFILE_RATIO = 0.15;
export const MAX_PROFILE_RATIO = 0.85;

export const PROFILE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const PROFILE_KEYBINDING_KEYS = Object.freeze([
    Object.freeze({action: 'cycle-profile', key: 'cycle-workspace-profile', label: 'Cycle Workspace Profile'}),
    Object.freeze({action: 'apply-profile-1', key: 'apply-profile-1', label: 'Apply Profile 1'}),
    Object.freeze({action: 'apply-profile-2', key: 'apply-profile-2', label: 'Apply Profile 2'}),
    Object.freeze({action: 'apply-profile-3', key: 'apply-profile-3', label: 'Apply Profile 3'}),
    Object.freeze({action: 'apply-profile-4', key: 'apply-profile-4', label: 'Apply Profile 4'}),
]);

export const BUILT_IN_WORKSPACE_PROFILES = Object.freeze([
    Object.freeze({
        id: 'coding-65-35',
        name: 'Coding 65/35',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.65,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'equal-50-50',
        name: 'Equal 50/50',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.5,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'zen-focus',
        name: 'Zen Focus',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: true,
        primaryRatio: 0.62,
        gapsOverride: Object.freeze({
            topGap: 16,
            bottomGap: 16,
            sideGap: 16,
            innerGap: 12,
        }),
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'freeform',
        name: 'Freeform',
        builtIn: true,
        autoTile: false,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.5,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
]);

export const WORKSPACE_PROFILE_ALIASES = Object.freeze({
    coding: 'coding-65-35',
    zen: 'zen-focus',
});

const BUILT_IN_IDS = new Set(BUILT_IN_WORKSPACE_PROFILES.map(p => p.id));

function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

function stripControlChars(value) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Validates and normalizes a workspace profile identifier.
 *
 * @param {unknown} rawId
 * @returns {string|null}
 */
export function sanitizeProfileId(rawId) {
    if (typeof rawId !== 'string')
        return null;
    const id = rawId.trim().toLowerCase();
    if (!id || !PROFILE_ID_REGEX.test(id))
        return null;
    return id;
}

/**
 * Generates a safe profile ID slug from a human-readable profile name.
 *
 * @param {unknown} name
 * @returns {string}
 */
export function slugifyProfileName(name) {
    const base = stripControlChars(name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28);
    if (!base)
        return 'custom-profile';
    return /^[a-z0-9]/.test(base) ? base : `p-${base}`.slice(0, 32);
}

/**
 * Sanitizes an optional gaps override object (`topGap`, `bottomGap`, `sideGap`, `innerGap`).
 *
 * @param {unknown} raw
 * @returns {{topGap?: number, bottomGap?: number, sideGap?: number, innerGap?: number}|null}
 */
export function sanitizeGapsOverride(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;

    const out = {};
    let hasValue = false;
    for (const key of ['topGap', 'bottomGap', 'sideGap', 'innerGap']) {
        if (raw[key] === undefined || raw[key] === null)
            continue;
        const num = Number(raw[key]);
        if (!Number.isFinite(num))
            continue;
        out[key] = Math.round(clamp(num, 0, MAX_GAP_OVERRIDE_PX));
        hasValue = true;
    }

    return hasValue ? out : null;
}

/**
 * Sanitizes an array of 0-based workspace indices.
 *
 * @param {unknown} raw
 * @returns {number[]}
 */
export function sanitizePinnedWorkspaces(raw) {
    if (!Array.isArray(raw))
        return [];

    const unique = new Set();
    for (const entry of raw) {
        const idx = Number(entry);
        if (!Number.isInteger(idx) || idx < 0 || idx > MAX_WORKSPACE_INDEX)
            continue;
        unique.add(idx);
    }
    return Array.from(unique).sort((a, b) => a - b);
}

/**
 * Validates and normalizes a workspace profile record.
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {boolean} [options.builtIn=false]
 * @returns {object|null}
 */
export function sanitizeWorkspaceProfile(raw, {builtIn = false} = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;

    const id = sanitizeProfileId(raw.id);
    if (!id)
        return null;

    const name = stripControlChars(raw.name || id).slice(0, MAX_PROFILE_NAME_LENGTH).trim();
    if (!name)
        return null;

    const rawRatio = Number(raw.primaryRatio);
    const primaryRatio = Number.isFinite(rawRatio)
        ? Math.round(clamp(rawRatio, MIN_PROFILE_RATIO, MAX_PROFILE_RATIO) * 100) / 100
        : DEFAULT_PRIMARY_RATIO;

    const profile = {
        id,
        name,
        builtIn: Boolean(builtIn),
        autoTile: Boolean(raw.autoTile),
        insetEnabled: raw.insetEnabled === undefined ? true : Boolean(raw.insetEnabled),
        smartGaps: raw.smartGaps === undefined ? false : Boolean(raw.smartGaps),
        primaryRatio,
        gapsOverride: sanitizeGapsOverride(raw.gapsOverride),
        pinnedWorkspaces: sanitizePinnedWorkspaces(raw.pinnedWorkspaces),
    };

    return profile;
}

/**
 * Safely parses and sanitizes a JSON string containing custom profiles.
 * Rejects malformed entries, built-in ID collisions, and enforces capacity.
 *
 * @param {unknown} rawJson
 * @returns {object[]}
 */
export function parseCustomProfilesJson(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }

    if (!Array.isArray(parsed))
        return [];

    const result = [];
    const seen = new Set(BUILT_IN_IDS);
    for (const entry of parsed) {
        if (result.length >= MAX_CUSTOM_PROFILES)
            break;
        const profile = sanitizeWorkspaceProfile(entry, {builtIn: false});
        if (!profile || seen.has(profile.id))
            continue;
        seen.add(profile.id);
        result.push(profile);
    }
    return result;
}

/**
 * Serializes validated custom profiles (excluding built-ins) to JSON.
 *
 * @param {unknown} profiles
 * @returns {string}
 */
export function serializeCustomProfilesJson(profiles) {
    if (!Array.isArray(profiles))
        return '[]';

    const clean = [];
    const seen = new Set(BUILT_IN_IDS);
    for (const entry of profiles) {
        if (clean.length >= MAX_CUSTOM_PROFILES)
            break;
        const profile = sanitizeWorkspaceProfile(entry, {builtIn: false});
        if (!profile || seen.has(profile.id))
            continue;
        seen.add(profile.id);
        clean.push({
            id: profile.id,
            name: profile.name,
            autoTile: profile.autoTile,
            insetEnabled: profile.insetEnabled,
            smartGaps: profile.smartGaps,
            primaryRatio: profile.primaryRatio,
            gapsOverride: profile.gapsOverride,
            pinnedWorkspaces: profile.pinnedWorkspaces,
        });
    }
    return JSON.stringify(clean);
}

/**
 * Returns the full ordered list of built-in plus validated custom profiles.
 *
 * @param {string|object[]|null|undefined} rawCustom
 * @returns {object[]}
 */
export function getAllWorkspaceProfiles(rawCustom) {
    const customList = typeof rawCustom === 'string'
        ? parseCustomProfilesJson(rawCustom)
        : parseCustomProfilesJson(serializeCustomProfilesJson(rawCustom));

    return [
        ...BUILT_IN_WORKSPACE_PROFILES.map(p => ({
            ...p,
            gapsOverride: p.gapsOverride ? {...p.gapsOverride} : null,
            pinnedWorkspaces: [...p.pinnedWorkspaces],
        })),
        ...customList,
    ];
}

/**
 * Safely parses a JSON object mapping workspace index strings (`"0"`, `"1"`)
 * to profile IDs.
 *
 * @param {unknown} rawJson
 * @returns {Record<string, string>}
 */
export function parseWorkspaceProfileBindings(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return {};

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return {};
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return {};

    const clean = {};
    for (const [key, rawProfileId] of Object.entries(parsed)) {
        if (!/^\d+$/.test(key))
            continue;
        const wsIndex = Number(key);
        if (!Number.isInteger(wsIndex) || wsIndex < 0 || wsIndex > MAX_WORKSPACE_INDEX)
            continue;
        const profileId = sanitizeProfileId(rawProfileId);
        if (!profileId)
            continue;
        clean[String(wsIndex)] = profileId;
    }
    return clean;
}

/**
 * Serializes validated workspace-to-profile bindings to JSON.
 *
 * @param {unknown} bindings
 * @returns {string}
 */
export function serializeWorkspaceProfileBindings(bindings) {
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings))
        return '{}';

    const clean = {};
    for (const [key, rawProfileId] of Object.entries(bindings)) {
        if (!/^\d+$/.test(key))
            continue;
        const wsIndex = Number(key);
        if (!Number.isInteger(wsIndex) || wsIndex < 0 || wsIndex > MAX_WORKSPACE_INDEX)
            continue;
        const profileId = sanitizeProfileId(rawProfileId);
        if (!profileId)
            continue;
        clean[String(wsIndex)] = profileId;
    }
    return JSON.stringify(clean);
}

/**
 * Looks up a profile by ID (or compatibility alias) within `profiles`.
 *
 * @param {unknown} rawProfileId
 * @param {object[]} [profiles=BUILT_IN_WORKSPACE_PROFILES]
 * @returns {object|null}
 */
export function findProfileById(rawProfileId, profiles = BUILT_IN_WORKSPACE_PROFILES) {
    const id = sanitizeProfileId(rawProfileId);
    if (!id || !Array.isArray(profiles))
        return null;

    const exact = profiles.find(p => p && p.id === id);
    if (exact)
        return exact;

    const aliasTarget = WORKSPACE_PROFILE_ALIASES[id];
    if (aliasTarget)
        return profiles.find(p => p && p.id === aliasTarget) ?? null;

    return null;
}

/**
 * Resolves the workspace profile bound to `wsIndex`.
 * Explicit `bindings[String(wsIndex)]` takes precedence over `pinnedWorkspaces`
 * (custom profiles take precedence over built-ins when pinned to the same workspace).
 *
 * @param {number} wsIndex
 * @param {object} [options]
 * @param {object[]} [options.profiles=BUILT_IN_WORKSPACE_PROFILES]
 * @param {Record<string, string>} [options.bindings={}]
 * @returns {object|null}
 */
export function resolveProfileForWorkspace(
    wsIndex,
    {profiles = BUILT_IN_WORKSPACE_PROFILES, bindings = {}} = {}
) {
    if (!Number.isInteger(wsIndex) || wsIndex < 0 || wsIndex > MAX_WORKSPACE_INDEX)
        return null;
    if (!Array.isArray(profiles) || profiles.length === 0)
        return null;

    const key = String(wsIndex);
    if (bindings && typeof bindings === 'object' && Object.prototype.hasOwnProperty.call(bindings, key)) {
        const bound = findProfileById(bindings[key], profiles);
        if (bound)
            return bound;
    }

    // Check custom profiles first, then built-ins
    for (let i = profiles.length - 1; i >= 0; i--) {
        const profile = profiles[i];
        if (!profile || profile.builtIn)
            continue;
        if (Array.isArray(profile.pinnedWorkspaces) && profile.pinnedWorkspaces.includes(wsIndex))
            return profile;
    }
    for (const profile of profiles) {
        if (!profile || !profile.builtIn)
            continue;
        if (Array.isArray(profile.pinnedWorkspaces) && profile.pinnedWorkspaces.includes(wsIndex))
            return profile;
    }

    return null;
}

/**
 * Adds or updates a custom profile inside a custom-profile array.
 * Rejects attempts to overwrite built-in profile IDs.
 *
 * @param {object[]} customProfiles
 * @param {object} rawProfile
 * @returns {{ok: boolean, profiles: object[], profile: object|null, reason?: string}}
 */
export function upsertCustomProfile(customProfiles, rawProfile) {
    const existing = Array.isArray(customProfiles)
        ? parseCustomProfilesJson(serializeCustomProfilesJson(customProfiles))
        : [];
    const candidate = sanitizeWorkspaceProfile(rawProfile, {builtIn: false});
    if (!candidate)
        return {ok: false, profiles: existing, profile: null, reason: 'invalid-profile'};
    if (BUILT_IN_IDS.has(candidate.id))
        return {ok: false, profiles: existing, profile: null, reason: 'reserved-builtin-id'};

    const idx = existing.findIndex(p => p.id === candidate.id);
    if (idx >= 0) {
        const next = [...existing];
        next[idx] = candidate;
        return {ok: true, profiles: next, profile: candidate};
    }

    if (existing.length >= MAX_CUSTOM_PROFILES)
        return {ok: false, profiles: existing, profile: null, reason: 'capacity-exceeded'};

    return {ok: true, profiles: [...existing, candidate], profile: candidate};
}

/**
 * Removes a custom profile by ID. Built-in profiles cannot be deleted.
 *
 * @param {object[]} customProfiles
 * @param {unknown} rawProfileId
 * @returns {{ok: boolean, profiles: object[], removed: boolean}}
 */
export function deleteCustomProfile(customProfiles, rawProfileId) {
    const existing = Array.isArray(customProfiles)
        ? parseCustomProfilesJson(serializeCustomProfilesJson(customProfiles))
        : [];
    const id = sanitizeProfileId(rawProfileId);
    if (!id || BUILT_IN_IDS.has(id))
        return {ok: false, profiles: existing, removed: false};

    const next = existing.filter(p => p.id !== id);
    return {
        ok: true,
        profiles: next,
        removed: next.length !== existing.length,
    };
}

/**
 * Returns the next profile when cycling sequentially through `profiles`.
 *
 * @param {object[]} profiles
 * @param {string|null|undefined} currentProfileId
 * @returns {object|null}
 */
export function getNextCycleProfile(profiles, currentProfileId) {
    if (!Array.isArray(profiles) || profiles.length === 0)
        return null;

    const current = findProfileById(currentProfileId, profiles);
    if (!current)
        return profiles[0];

    const idx = profiles.findIndex(p => p && p.id === current.id);
    if (idx < 0)
        return profiles[0];
    return profiles[(idx + 1) % profiles.length];
}

/**
 * Applies a profile's optional `gapsOverride`, `insetEnabled`, and `smartGaps`
 * onto a base gaps object without mutating the input.
 *
 * @param {object} baseGaps
 * @param {object|null|undefined} profile
 * @returns {object}
 */
export function applyProfileGaps(baseGaps, profile) {
    if (!baseGaps || typeof baseGaps !== 'object' || !profile || typeof profile !== 'object')
        return baseGaps;

    const next = {...baseGaps};
    if (profile.gapsOverride && typeof profile.gapsOverride === 'object') {
        for (const key of ['topGap', 'bottomGap', 'sideGap', 'innerGap']) {
            if (Number.isFinite(profile.gapsOverride[key]))
                next[key] = profile.gapsOverride[key];
        }
    }
    if (typeof profile.insetEnabled === 'boolean')
        next.insetEnabled = profile.insetEnabled;
    if (typeof profile.smartGaps === 'boolean')
        next.smartGaps = profile.smartGaps;
    return next;
}
