/**
 * logic/audioOutputLogic.js
 *
 * Pure, zero-dependency audio output device normalization, symbolic icon
 * mapping, and deterministic sorting logic for Nomon Island.
 */

export const DEFAULT_OUTPUT_ICON = 'audio-speakers-symbolic';
export const DEFAULT_OUTPUT_NAME = 'Audio Output';

const DEVICE_NAME_COLLATOR = new Intl.Collator(undefined, {sensitivity: 'base'});

const KNOWN_SYMBOLIC_ICONS = new Set([
    'audio-headphones-symbolic',
    'audio-headset-symbolic',
    'audio-speakers-symbolic',
    'audio-card-symbolic',
    'video-display-symbolic',
    'bluetooth-active-symbolic',
]);

const NOISY_PROFILE_SUFFIXES = [
    /\s*-\s*High Fidelity Playback\s*\([^)]*\)\s*$/i,
    /\s*-\s*Handsfree Head Unit\s*\([^)]*\)\s*$/i,
    /\s*\(A2DP Sink\)\s*$/i,
    /\s*\(HFP\/HSP\)\s*$/i,
    /\s*\(IEC958\)\s*$/i,
    /\s+Analog Stereo\s*$/i,
    /\s+Digital Stereo\s*\([^)]*\)\s*$/i,
    /\s+Digital Stereo\s*$/i,
    /\s+Pro Audio\s*$/i,
];

const GENERIC_DESCRIPTIONS = new Set([
    'headphones',
    'headset',
    'speakers',
    'speaker',
    'line out',
    'analog output',
    'digital output',
    'hdmi',
    'displayport',
    'hdmi / displayport',
    'audio output',
]);

function cleanLabel(value) {
    if (typeof value !== 'string')
        return '';
    return value.replace(/\s+/g, ' ').trim();
}

function stripNoisySuffixes(text) {
    let result = cleanLabel(text);
    if (!result)
        return '';

    for (const pattern of NOISY_PROFILE_SUFFIXES) {
        const stripped = result.replace(pattern, '').trim();
        if (stripped)
            result = stripped;
    }
    return result;
}

/**
 * Normalizes and simplifies an audio output device display name from
 * Gvc.MixerUIDevice description and origin strings.
 */
export function normalizeOutputDeviceName(description, origin = '') {
    const desc = stripNoisySuffixes(description);
    const orig = stripNoisySuffixes(origin);

    if (!desc && !orig)
        return DEFAULT_OUTPUT_NAME;
    if (!desc)
        return orig;
    if (!orig)
        return desc;

    const descLower = desc.toLowerCase();
    const origLower = orig.toLowerCase();
    if (descLower.includes(origLower))
        return desc;
    if (origLower.includes(descLower))
        return orig;

    if (GENERIC_DESCRIPTIONS.has(descLower))
        return `${desc} — ${orig}`;

    return desc;
}

/**
 * Maps an audio output device's icon name and metadata to a standard GNOME
 * symbolic icon name.
 */
export function resolveOutputDeviceIcon({iconName = '', description = '', origin = ''} = {}) {
    const rawIcon = cleanLabel(iconName).toLowerCase();
    if (rawIcon && KNOWN_SYMBOLIC_ICONS.has(rawIcon))
        return rawIcon;

    const combined = `${rawIcon} ${cleanLabel(description).toLowerCase()} ${cleanLabel(origin).toLowerCase()}`;

    if (/\b(headset|handsfree|hfp|hsp)\b/.test(combined) || rawIcon.includes('headset'))
        return 'audio-headset-symbolic';

    if (/\b(headphone|headphones|earbud|earbuds|earphone|earphones)\b/.test(combined) || rawIcon.includes('headphone'))
        return 'audio-headphones-symbolic';

    if (/\b(bluetooth|bluez|a2dp)\b/.test(combined) || rawIcon.includes('bluetooth'))
        return 'bluetooth-active-symbolic';

    if (/\b(hdmi|displayport|monitor|tv|video-display)\b/.test(combined) || rawIcon.includes('display'))
        return 'video-display-symbolic';

    if (/\b(usb|dac|interface|audio-card)\b/.test(combined) || rawIcon.includes('audio-card'))
        return 'audio-card-symbolic';

    return DEFAULT_OUTPUT_ICON;
}

/**
 * Produces a deduplicated, stably sorted list of audio output device entries.
 */
export function buildOutputDeviceList(rawDevices, activeOutputId = null) {
    if (!rawDevices || typeof rawDevices[Symbol.iterator] !== 'function')
        return [];

    const byId = new Map();
    for (const raw of rawDevices) {
        if (!raw || typeof raw !== 'object')
            continue;
        const id = raw.id;
        if (typeof id !== 'number' || !Number.isFinite(id))
            continue;

        const name = normalizeOutputDeviceName(raw.description ?? raw.name ?? '', raw.origin ?? '');
        const iconName = resolveOutputDeviceIcon({
            iconName: raw.iconName ?? raw.icon_name ?? '',
            description: raw.description ?? raw.name ?? '',
            origin: raw.origin ?? '',
        });

        byId.set(id, {
            id,
            name,
            iconName,
            active: activeOutputId !== null && id === activeOutputId,
        });
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
        const cmp = DEVICE_NAME_COLLATOR.compare(a.name, b.name);
        if (cmp !== 0)
            return cmp;
        return a.id - b.id;
    });

    return list;
}

/**
 * Resolves active output summary fields from a normalized output list.
 */
export function resolveActiveOutputSummary(outputs, activeOutputId = null) {
    const list = Array.isArray(outputs) ? outputs : [];
    const active = list.find(d => (activeOutputId !== null ? d.id === activeOutputId : d.active)) ??
        (list.length === 1 ? list[0] : null);

    return {
        activeOutputId: active ? active.id : null,
        activeOutputName: active ? active.name : '',
        activeOutputIcon: active ? active.iconName : DEFAULT_OUTPUT_ICON,
        hasMultipleOutputs: list.length >= 2,
    };
}
