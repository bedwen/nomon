/**
 * logic/appMixerLogic.js
 *
 * Pure, zero-dependency per-application audio stream filtering, normalization,
 * icon resolution, volume clamping, deterministic sorting, and accessible label
 * helpers for Nomon Island.
 */

export const DEFAULT_APP_STREAM_ICON = 'audio-x-generic-symbolic';
export const DEFAULT_APP_STREAM_NAME = 'Application';
export const APP_MUTED_ICON = 'audio-volume-muted-symbolic';

const STREAM_NAME_COLLATOR = new Intl.Collator(undefined, {sensitivity: 'base'});

const GENERIC_STREAM_NAMES = new Set([
    'audio stream',
    'playback',
    'playback stream',
    'output',
    'stream',
    'application',
]);

function cleanLabel(value) {
    if (typeof value !== 'string')
        return '';
    return value.replace(/\s+/g, ' ').trim();
}

/**
 * Clamps a normalized application stream volume level to [0, 1].
 */
export function clampAppStreamLevel(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return 0;
    if (value <= 0)
        return 0;
    if (value >= 1)
        return 1;
    return value;
}

/**
 * Resolves the appropriate GNOME symbolic volume icon for an application stream.
 */
export function resolveAppStreamVolumeIcon(level, muted) {
    const clamped = clampAppStreamLevel(level);
    if (muted || clamped <= 0.001)
        return APP_MUTED_ICON;
    if (clamped < 0.34)
        return 'audio-volume-low-symbolic';
    if (clamped < 0.67)
        return 'audio-volume-medium-symbolic';
    return 'audio-volume-high-symbolic';
}

/**
 * Normalizes an application stream display name from Gvc.MixerSinkInput
 * name and description fields.
 */
export function normalizeAppStreamName(name, description = '') {
    const cleanName = cleanLabel(name);
    const cleanDesc = cleanLabel(description);

    if (!cleanName && !cleanDesc)
        return DEFAULT_APP_STREAM_NAME;
    if (!cleanName)
        return cleanDesc;
    if (!cleanDesc)
        return cleanName;

    if (GENERIC_STREAM_NAMES.has(cleanName.toLowerCase()) && !GENERIC_STREAM_NAMES.has(cleanDesc.toLowerCase()))
        return cleanDesc;

    return cleanName;
}

/**
 * Resolves an application or symbolic icon name for a sink input stream.
 */
export function resolveAppStreamIcon({iconName = ''} = {}) {
    const cleaned = cleanLabel(iconName);
    if (!cleaned || /[\s/\\]/.test(cleaned))
        return DEFAULT_APP_STREAM_ICON;
    return cleaned;
}

/**
 * Returns true if a raw stream descriptor represents a valid, non-event
 * application playback stream.
 */
export function isValidAppStream(raw) {
    if (!raw || typeof raw !== 'object')
        return false;

    const id = raw.id;
    if (typeof id !== 'number' || !Number.isFinite(id))
        return false;

    if (raw.isSinkInput === false)
        return false;

    if (raw.isEventStream || raw.is_event_stream)
        return false;

    return true;
}

/**
 * Builds an accessible label for the collapsible "Apps" mixer toggle button.
 */
export function buildAppMixerToggleAccessibleName({expanded = false, count = 0} = {}) {
    const safeCount = typeof count === 'number' && Number.isFinite(count) && count > 0
        ? Math.trunc(count)
        : 0;
    const countPart = safeCount === 1
        ? ' (1 app playing)'
        : safeCount > 1
            ? ` (${safeCount} apps playing)`
            : '';
    return expanded
        ? `Hide application audio mixer${countPart}`
        : `Show application audio mixer${countPart}`;
}

/**
 * Builds an accessible label for an application stream mute toggle button.
 */
export function buildAppStreamMuteAccessibleName({name = '', muted = false} = {}) {
    const label = cleanLabel(name) || DEFAULT_APP_STREAM_NAME;
    return muted ? `Unmute ${label}` : `Mute ${label}`;
}

/**
 * Builds an accessible label for an application stream volume slider.
 */
export function buildAppStreamSliderAccessibleName({name = '', percentage = 0, muted = false} = {}) {
    const label = cleanLabel(name) || DEFAULT_APP_STREAM_NAME;
    if (muted)
        return `${label} volume muted`;
    const safePct = typeof percentage === 'number' && Number.isFinite(percentage)
        ? Math.max(0, Math.min(100, Math.round(percentage)))
        : 0;
    return `${label} volume ${safePct}%`;
}

/**
 * Produces a deduplicated, deterministically sorted list of normalized
 * per-application audio stream entries.
 */
export function buildAppStreamList(rawStreams) {
    if (!rawStreams || typeof rawStreams[Symbol.iterator] !== 'function')
        return [];

    const byId = new Map();
    const rawDescriptions = new Map();
    for (const raw of rawStreams) {
        if (!isValidAppStream(raw))
            continue;

        const id = raw.id;
        const cleanDesc = cleanLabel(raw.description ?? '');
        const name = normalizeAppStreamName(raw.name ?? '', cleanDesc);
        const iconName = resolveAppStreamIcon({
            iconName: raw.iconName ?? raw.icon_name ?? '',
            name,
            description: cleanDesc,
        });
        const muted = Boolean(raw.muted ?? raw.isMuted ?? raw.is_muted);
        const rawLevel = clampAppStreamLevel(raw.level);
        const level = muted ? 0 : rawLevel;
        const percentage = Math.round(level * 100);
        const volumeIconName = resolveAppStreamVolumeIcon(level, muted);

        rawDescriptions.set(id, cleanDesc);
        byId.set(id, {
            id,
            name,
            displayName: name,
            iconName,
            level,
            percentage,
            muted,
            volumeIconName,
            muteAccessibleName: buildAppStreamMuteAccessibleName({name, muted}),
            sliderAccessibleName: buildAppStreamSliderAccessibleName({name, percentage, muted}),
        });
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
        const cmp = STREAM_NAME_COLLATOR.compare(a.name, b.name);
        if (cmp !== 0)
            return cmp;
        return a.id - b.id;
    });

    // Post-normalization disambiguation pass for streams sharing the same normalized name
    const groupsByName = new Map();
    for (const entry of list) {
        const key = entry.name.toLowerCase();
        let group = groupsByName.get(key);
        if (!group) {
            group = [];
            groupsByName.set(key, group);
        }
        group.push(entry);
    }

    for (const group of groupsByName.values()) {
        if (group.length <= 1)
            continue;

        const descCounts = new Map();
        const meaningfulDescs = new Map();
        for (const entry of group) {
            const desc = rawDescriptions.get(entry.id) ?? '';
            const lowerDesc = desc.toLowerCase();
            const isMeaningful = Boolean(
                desc &&
                lowerDesc !== entry.name.toLowerCase() &&
                !GENERIC_STREAM_NAMES.has(lowerDesc)
            );
            if (isMeaningful) {
                meaningfulDescs.set(entry.id, desc);
                descCounts.set(lowerDesc, (descCounts.get(lowerDesc) ?? 0) + 1);
            }
        }

        const fallbackIndices = new Map();
        for (const entry of group) {
            const desc = meaningfulDescs.get(entry.id) ?? '';
            if (desc && descCounts.get(desc.toLowerCase()) === 1) {
                entry.displayName = `${entry.name} — ${desc}`;
            } else if (desc) {
                const baseKey = `desc:${desc.toLowerCase()}`;
                const idx = (fallbackIndices.get(baseKey) ?? 0) + 1;
                fallbackIndices.set(baseKey, idx);
                entry.displayName = `${entry.name} — ${desc} (${idx})`;
            } else {
                const baseKey = 'plain';
                const idx = (fallbackIndices.get(baseKey) ?? 0) + 1;
                fallbackIndices.set(baseKey, idx);
                entry.displayName = `${entry.name} (${idx})`;
            }
        }
    }

    return list;
}

/**
 * Produces a deterministic structural key for a normalized stream list so the
 * UI only rebuilds rows when streams are added, removed, or renamed/re-iconed.
 */
export function buildAppStreamStructureKey(streams) {
    if (!Array.isArray(streams) || streams.length === 0)
        return '';
    return streams
        .map(s => `${s.id}:${s.displayName ?? s.name}:${s.iconName}`)
        .join('|');
}
