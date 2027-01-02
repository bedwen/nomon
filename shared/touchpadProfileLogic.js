/**
 * shared/touchpadProfileLogic.js
 *
 * Pure policy helpers for contextual touchpad profiles (Shift secondary layer,
 * user-configurable per-application WM_CLASS profiles, browser tab-switching
 * top-edge fallback), startup Layer 1/2 handshake gating, and physical-aspect-ratio
 * HiDPI HUD surface sizing.
 * Zero GI, Shell, or UI imports.
 */

import {parseCommandAction, parseKeyAction} from './touchpadCustomActionLogic.js';

export const DEFAULT_ASPECT_RATIO = 1.625;
export const MIN_ASPECT_RATIO = 1.15;
export const MAX_ASPECT_RATIO = 2.2;
export const BASE_HUD_SURFACE_HEIGHT = 192;

export const MAX_APP_PROFILES = 32;
export const MAX_PROFILE_JSON_BYTES = 32768;
export const MAX_PROFILE_ID_LENGTH = 64;
export const MAX_PROFILE_NAME_LENGTH = 48;
export const MAX_PROFILE_BADGE_LENGTH = 24;
export const MAX_MATCH_CLASSES_PER_PROFILE = 16;
export const MAX_CLASS_TOKEN_LENGTH = 64;
export const MAX_GRID_TILE_SLOTS = 9;

export const TOUCHPAD_EDGE_ACTION_IDS = Object.freeze([
    'none',
    'volume',
    'brightness',
    'mic-volume',
    'workspace',
    'media-track',
    'media-seek',
    'browser-tab',
]);

export const TOUCHPAD_GRID_ACTION_IDS = Object.freeze([
    'none',
    'mic-mute',
    'volume-mute',
    'media-play-pause',
    'media-next',
    'media-prev',
    'screenshot',
    'night-light',
    'dnd-toggle',
    'dark-style',
    'overview',
    'lock-screen',
    'window-maximize',
    'window-fullscreen',
    'window-minimize',
    'window-above',
    'window-close',
    'inset-tile-left',
    'inset-tile-right',
    'inset-tile-fill',
    'inset-toggle',
    'inset-auto-tile',
    'focus-toggle',
    'focus-skip',
    'clip-toggle',
    'island-toggle',
]);

const EDGE_OVERRIDE_KEYS = Object.freeze(['left', 'right', 'top', 'bottom']);
const EDGE_CONFIG_KEY_MAP = Object.freeze({
    left: 'leftEdgeAction',
    right: 'rightEdgeAction',
    top: 'topEdgeAction',
    bottom: 'bottomEdgeAction',
});

const VALID_EDGE_ACTION_IDS = new Set(TOUCHPAD_EDGE_ACTION_IDS);
const VALID_GRID_ACTION_IDS = new Set(TOUCHPAD_GRID_ACTION_IDS);

export const APP_PROFILE_TEMPLATES = Object.freeze([
    Object.freeze({
        id: 'preset-browser',
        name: 'Browser',
        matchClasses: Object.freeze(['browser', 'org.example.Browser']),
        enabled: true,
        edgeOverrides: Object.freeze({
            top: 'browser-tab',
        }),
        gridOverrides: Object.freeze({}),
    }),
    Object.freeze({
        id: 'preset-code-editor',
        name: 'Code Editor',
        matchClasses: Object.freeze(['editor', 'ide', 'org.example.Editor']),
        enabled: true,
        edgeOverrides: Object.freeze({
            top: 'workspace',
        }),
        gridOverrides: Object.freeze({
            0: 'inset-tile-left',
            1: 'inset-tile-right',
        }),
    }),
    Object.freeze({
        id: 'preset-terminal',
        name: 'Terminal',
        matchClasses: Object.freeze(['terminal', 'org.example.Terminal']),
        enabled: true,
        edgeOverrides: Object.freeze({
            top: 'workspace',
        }),
        gridOverrides: Object.freeze({
            0: 'clip-toggle',
            1: 'inset-tile-fill',
        }),
    }),
    Object.freeze({
        id: 'preset-media-player',
        name: 'Media Player',
        matchClasses: Object.freeze(['media-player', 'org.example.MediaPlayer']),
        enabled: true,
        edgeOverrides: Object.freeze({
            top: 'media-seek',
            bottom: 'media-track',
        }),
        gridOverrides: Object.freeze({
            0: 'media-play-pause',
            1: 'volume-mute',
        }),
    }),
]);

export const BROWSER_WM_CLASS_TOKENS = Object.freeze([
    'firefox',
    'chromium',
    'google-chrome',
    'chrome',
    'brave',
    'vivaldi',
    'zen',
    'microsoft-edge',
    'msedge',
    'epiphany',
    'org.gnome.epiphany',
    'opera',
    'librewolf',
    'floorp',
    'waterfox',
    'thorium',
    'helium',
]);

function clampRange(value, min, max, fallback) {
    if (!Number.isFinite(value))
        return fallback;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

function sanitizeText(value, maxLength) {
    if (typeof value !== 'string')
        return '';
    const cleaned = value.replace(/[\x00-\x1f\x7f]/g, '').trim();
    if (cleaned.length === 0)
        return '';
    return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

function isValidEdgeActionId(actionId) {
    return typeof actionId === 'string' && VALID_EDGE_ACTION_IDS.has(actionId);
}

function isValidGridActionId(actionId) {
    if (typeof actionId !== 'string' || actionId.length === 0)
        return false;
    if (VALID_GRID_ACTION_IDS.has(actionId))
        return true;
    if (actionId.startsWith('app:') && actionId.length <= 128) {
        const desktopId = actionId.slice(4);
        if (desktopId.length === 0 || /[\x00-\x1f\x7f/\\]/.test(desktopId) || desktopId.includes('..'))
            return false;
        return true;
    }
    if (actionId.startsWith('key:'))
        return parseKeyAction(actionId).ok;
    if (actionId.startsWith('cmd:'))
        return parseCommandAction(actionId).ok;
    return false;
}

function sanitizeEdgeOverrides(rawOverrides) {
    const out = {};
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides))
        return out;

    for (const key of EDGE_OVERRIDE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(rawOverrides, key))
            continue;
        const val = rawOverrides[key];
        if (isValidEdgeActionId(val))
            out[key] = val;
    }
    return out;
}

function sanitizeGridOverrides(rawOverrides) {
    const out = {};
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides))
        return out;

    for (const [rawKey, val] of Object.entries(rawOverrides)) {
        if (!/^[0-8]$/.test(rawKey))
            continue;
        if (isValidGridActionId(val))
            out[rawKey] = val;
    }
    return out;
}

function sanitizeMatchClasses(rawClasses) {
    if (!Array.isArray(rawClasses))
        return [];

    const out = [];
    const seenLower = new Set();
    for (const item of rawClasses) {
        if (out.length >= MAX_MATCH_CLASSES_PER_PROFILE)
            break;
        const token = sanitizeText(item, MAX_CLASS_TOKEN_LENGTH);
        if (!token)
            continue;
        const lower = token.toLowerCase();
        if (seenLower.has(lower))
            continue;
        seenLower.add(lower);
        out.push(token);
    }
    return out;
}

function normalizeProfileList(rawList) {
    if (!Array.isArray(rawList))
        return [];

    const profiles = [];
    const seenIds = new Set();

    for (let i = 0; i < rawList.length && profiles.length < MAX_APP_PROFILES; i++) {
        const entry = rawList[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            continue;

        const name = sanitizeText(entry.name, MAX_PROFILE_NAME_LENGTH);
        if (!name)
            continue;

        const matchClasses = sanitizeMatchClasses(entry.matchClasses);
        if (matchClasses.length === 0)
            continue;

        let id = sanitizeText(entry.id, MAX_PROFILE_ID_LENGTH);
        if (!id)
            id = `profile-${profiles.length + 1}`;
        if (seenIds.has(id)) {
            let suffix = 2;
            while (seenIds.has(`${id}-${suffix}`))
                suffix++;
            id = `${id}-${suffix}`;
        }
        seenIds.add(id);

        const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;
        const edgeOverrides = sanitizeEdgeOverrides(entry.edgeOverrides);
        const gridOverrides = sanitizeGridOverrides(entry.gridOverrides);

        profiles.push({
            id,
            name,
            matchClasses,
            enabled,
            edgeOverrides,
            gridOverrides,
        });
    }

    return profiles;
}

/**
 * Parse, validate, sanitize, and bound a JSON string of per-application profiles.
 * Resilient to malformed JSON, invalid types, unknown action IDs, and oversized payloads.
 *
 * @param {string|null|undefined} rawJson
 * @returns {Array<{id: string, name: string, matchClasses: string[], enabled: boolean, edgeOverrides: Record<string, string>, gridOverrides: Record<string, string>}>}
 */
export function parseAppProfiles(rawJson) {
    if (typeof rawJson !== 'string')
        return [];

    const trimmed = rawJson.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_PROFILE_JSON_BYTES)
        return [];

    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return [];
    }

    return normalizeProfileList(parsed);
}

/**
 * Normalize and serialize a list of per-application profile objects into compact JSON.
 *
 * @param {Array<object>} profiles
 * @returns {string}
 */
export function serializeAppProfiles(profiles) {
    return JSON.stringify(normalizeProfileList(profiles));
}

/**
 * Format a profile into a concise subtitle summary for settings UI rows.
 *
 * @param {{matchClasses?: string[], edgeOverrides?: object, gridOverrides?: object}} profile
 * @returns {string}
 */
export function formatProfileSummary(profile) {
    const tokens = Array.isArray(profile?.matchClasses) ? profile.matchClasses.join(', ') : '';
    const edgeCount = Object.keys(profile?.edgeOverrides ?? {}).length;
    const gridCount = Object.keys(profile?.gridOverrides ?? {}).length;

    const parts = [];
    if (tokens)
        parts.push(`WM_CLASS: ${tokens}`);
    if (edgeCount > 0)
        parts.push(`${edgeCount} edge ${edgeCount === 1 ? 'override' : 'overrides'}`);
    if (gridCount > 0)
        parts.push(`${gridCount} grid ${gridCount === 1 ? 'override' : 'overrides'}`);
    if (edgeCount === 0 && gridCount === 0)
        parts.push('No overrides');

    return parts.join(' · ');
}

/**
 * Generate a unique slug identifier for a new app profile.
 *
 * @param {string} name
 * @param {Array<{id: string}>} [existingProfiles=[]]
 * @returns {string}
 */
export function generateProfileId(name, existingProfiles = []) {
    const slug = String(name ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'profile';

    const existingIds = new Set(
        Array.isArray(existingProfiles) ? existingProfiles.map(p => p?.id).filter(Boolean) : []
    );
    if (!existingIds.has(slug))
        return slug;

    let suffix = 2;
    while (existingIds.has(`${slug}-${suffix}`))
        suffix++;
    return `${slug}-${suffix}`;
}

/**
 * Parse a comma-separated list of WM_CLASS tokens entered by the user.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseTokenInput(text) {
    return String(text ?? '')
        .split(',')
        .map(token => token.trim())
        .filter(token => token.length > 0);
}

/**
 * Format an active custom profile object into a concise HUD badge string.
 *
 * @param {{name?: string}|null|undefined} profile
 * @returns {string}
 */
export function formatActiveProfileBadge(profile) {
    if (!profile || typeof profile !== 'object')
        return '';

    const clean = sanitizeText(profile.name, MAX_PROFILE_NAME_LENGTH);
    if (!clean)
        return '';

    if (clean.length > MAX_PROFILE_BADGE_LENGTH)
        return `${clean.slice(0, MAX_PROFILE_BADGE_LENGTH - 1).trimEnd()}…`;

    return clean;
}

/**
 * Find the first enabled custom profile matching a focused window WM_CLASS
 * using case-insensitive token matching.
 *
 * @param {Array<object>|string|null|undefined} appProfiles
 * @param {string|null|undefined} focusedWmClass
 * @returns {object|null}
 */
function findMatchingAppProfile(appProfiles, focusedWmClass) {
    if (typeof focusedWmClass !== 'string' || focusedWmClass.trim().length === 0)
        return null;

    const profiles = typeof appProfiles === 'string'
        ? parseAppProfiles(appProfiles)
        : (Array.isArray(appProfiles) ? appProfiles : []);

    if (profiles.length === 0)
        return null;

    const normalizedWmClass = focusedWmClass.trim().toLowerCase();

    for (const profile of profiles) {
        if (!profile || typeof profile !== 'object' || profile.enabled === false)
            continue;
        if (!Array.isArray(profile.matchClasses) || profile.matchClasses.length === 0)
            continue;

        const matched = profile.matchClasses.some(token => {
            if (typeof token !== 'string')
                return false;
            const normalizedToken = token.trim().toLowerCase();
            return normalizedToken.length > 0 && normalizedWmClass.includes(normalizedToken);
        });

        if (matched)
            return profile;
    }

    return null;
}

/**
 * Returns true if a window WM_CLASS string matches a known web browser.
 *
 * @param {string|null|undefined} wmClass
 * @returns {boolean}
 */
export function isBrowserWmClass(wmClass) {
    if (typeof wmClass !== 'string' || wmClass.length === 0)
        return false;

    const normalized = wmClass.toLowerCase();
    return BROWSER_WM_CLASS_TOKENS.some(token => normalized.includes(token));
}

/**
 * Resolve effective touchpad surface configuration given transient Shift state,
 * user-configured per-application WM_CLASS profiles, and optional built-in
 * browser top-edge fallback.
 *
 * @param {object} baseConfig
 * @param {object} [context]
 * @param {boolean} [context.shiftActive=false]
 * @param {string} [context.focusedWmClass='']
 * @param {boolean} [context.contextBrowserTopEdge=false]
 * @param {Array<object>|string} [context.appProfiles=[]]
 * @returns {{config: object, contextTag: string, shiftActive: boolean, browserContextActive: boolean, activeProfile: object|null}}
 */
export function resolveEffectiveProfile(
    baseConfig,
    {
        shiftActive = false,
        focusedWmClass = '',
        contextBrowserTopEdge = false,
        appProfiles = [],
    } = {}
) {
    const config = {
        ...(baseConfig ?? {}),
    };
    if (Array.isArray(baseConfig?.gridActions))
        config.gridActions = [...baseConfig.gridActions];

    const tags = [];
    const activeShift = Boolean(shiftActive);
    const matchedProfile = findMatchingAppProfile(appProfiles, focusedWmClass);

    let browserContextActive = false;
    let activeProfile = null;

    if (matchedProfile) {
        activeProfile = matchedProfile;

        const edgeOverrides = sanitizeEdgeOverrides(matchedProfile.edgeOverrides);
        for (const [edgeKey, actionId] of Object.entries(edgeOverrides)) {
            const configKey = EDGE_CONFIG_KEY_MAP[edgeKey];
            if (configKey)
                config[configKey] = actionId;
        }

        const gridOverrides = sanitizeGridOverrides(matchedProfile.gridOverrides);
        const gridEntries = Object.entries(gridOverrides);
        if (gridEntries.length > 0) {
            const mergedGrid = Array.isArray(config.gridActions) ? [...config.gridActions] : [];
            for (const [slotKey, actionId] of gridEntries) {
                const idx = Number(slotKey);
                if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_GRID_TILE_SLOTS)
                    continue;
                while (mergedGrid.length <= idx)
                    mergedGrid.push('none');
                mergedGrid[idx] = actionId;
            }
            config.gridActions = mergedGrid;
        }
    } else {
        browserContextActive = Boolean(contextBrowserTopEdge && isBrowserWmClass(focusedWmClass));
        if (browserContextActive)
            config.topEdgeAction = 'browser-tab';
    }

    if (activeShift) {
        const secondary = Array.isArray(config.secondaryGridActions)
            ? config.secondaryGridActions
            : [];
        const hasAnySecondaryAction = secondary.some(
            action => typeof action === 'string' && action.length > 0 && action !== 'none'
        );
        if (hasAnySecondaryAction)
            config.gridActions = [...secondary];
        tags.push('Shift');
    }

    if (activeProfile) {
        const badge = formatActiveProfileBadge(activeProfile);
        if (badge)
            tags.push(badge);
    } else if (browserContextActive) {
        tags.push('Browser');
    }

    return {
        config,
        contextTag: tags.join(' · '),
        shiftActive: activeShift,
        browserContextActive,
        activeProfile,
    };
}

/**
 * Backward-compatible alias for `resolveEffectiveProfile`.
 *
 * @param {object} baseConfig
 * @param {object} [context]
 * @returns {{config: object, contextTag: string, shiftActive: boolean, browserContextActive: boolean, activeProfile: object|null}}
 */
export function resolveEffectiveSurfaceConfig(baseConfig, context = {}) {
    return resolveEffectiveProfile(baseConfig, context);
}

/**
 * Choose the initial HUD layer label without flashing Gesture -> Physical.
 *
 * @param {{inputMode?: string, lastResolvedLayer?: number|null}} [params]
 * @returns {1|2}
 */
export function resolveStartupHudLayer({inputMode = 'auto', lastResolvedLayer = null} = {}) {
    if (inputMode === 'gesture')
        return 2;
    if (inputMode === 'physical')
        return 1;
    return lastResolvedLayer === 1 ? 1 : 2;
}

/**
 * Returns true while Layer 2 fallback events should wait for the evdev helper
 * handshake so early finger movement never misfires as a Layer 2 scroll.
 *
 * @param {{inputMode?: string, awaitingPhysicalStatus?: boolean}} [params]
 * @returns {boolean}
 */
export function shouldDeferLayer2Input({inputMode = 'auto', awaitingPhysicalStatus = false} = {}) {
    return Boolean(awaitingPhysicalStatus && inputMode !== 'gesture');
}

/**
 * Compute HiDPI-scaled HUD surface dimensions preserving physical touchpad
 * aspect ratio while bounding HUD size safely inside the active monitor.
 *
 * @param {{aspectRatio?: number, scaleFactor?: number, monitorWidth?: number, monitorHeight?: number}} [params]
 * @returns {{width: number, height: number}}
 */
export function computeHudSurfaceDimensions({
    aspectRatio = DEFAULT_ASPECT_RATIO,
    scaleFactor = 1,
    monitorWidth = 1920,
    monitorHeight = 1080,
} = {}) {
    const safeAspect = clampRange(aspectRatio, MIN_ASPECT_RATIO, MAX_ASPECT_RATIO, DEFAULT_ASPECT_RATIO);
    const safeScale = clampRange(scaleFactor, 1, 3, 1);
    const safeMonW = Number.isFinite(monitorWidth) && monitorWidth > 0 ? monitorWidth : 1920;
    const safeMonH = Number.isFinite(monitorHeight) && monitorHeight > 0 ? monitorHeight : 1080;

    let height = Math.round(BASE_HUD_SURFACE_HEIGHT * safeScale);
    let width = Math.round(height * safeAspect);

    const maxW = Math.max(220, Math.floor(safeMonW * 0.42));
    const maxH = Math.max(140, Math.floor(safeMonH * 0.36));

    if (width > maxW) {
        const ratio = maxW / width;
        width = maxW;
        height = Math.round(height * ratio);
    }
    if (height > maxH) {
        const ratio = maxH / height;
        height = maxH;
        width = Math.round(width * ratio);
    }

    if (height < 140)
        height = 140;
    if (width < 220)
        width = 220;

    return {
        width: Math.round(width),
        height: Math.round(height),
    };
}
