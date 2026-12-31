/**
 * logic/audioInputLogic.js
 *
 * Pure, zero-dependency audio input device normalization, symbolic icon
 * mapping, microphone sensitivity icon resolution, and deterministic sorting
 * logic for Nomon Island.
 */

export const DEFAULT_INPUT_ICON = 'audio-input-microphone-symbolic';
export const DEFAULT_INPUT_NAME = 'Audio Input';
export const MIC_MUTED_ICON = 'microphone-sensitivity-muted-symbolic';

const DEVICE_NAME_COLLATOR = new Intl.Collator(undefined, {sensitivity: 'base'});

const KNOWN_INPUT_SYMBOLIC_ICONS = new Set([
    'audio-input-microphone-symbolic',
    'audio-headset-symbolic',
    'audio-headphones-symbolic',
    'audio-card-symbolic',
    'camera-web-symbolic',
    'bluetooth-active-symbolic',
]);

const NOISY_INPUT_PROFILE_SUFFIXES = [
    /\s*-\s*Handsfree Head Unit\s*\([^)]*\)\s*$/i,
    /\s*-\s*Headset Head Unit\s*\([^)]*\)\s*$/i,
    /\s*\(HFP\/HSP\)\s*$/i,
    /\s*\(HSP\/HFP\)\s*$/i,
    /\s*\(mSBC\)\s*$/i,
    /\s*\(CVSD\)\s*$/i,
    /\s+Analog Stereo\s*$/i,
    /\s+Analog Mono\s*$/i,
    /\s+Digital Stereo\s*\([^)]*\)\s*$/i,
    /\s+Digital Stereo\s*$/i,
    /\s+Digital Mono\s*$/i,
    /\s+Multichannel Input\s*$/i,
    /\s+Pro Audio\s*$/i,
    /\s+Mono\s*$/i,
];

const GENERIC_INPUT_DESCRIPTIONS = new Set([
    'microphone',
    'mic',
    'internal microphone',
    'digital microphone',
    'analog microphone',
    'headset microphone',
    'front microphone',
    'rear microphone',
    'line in',
    'analog input',
    'digital input',
    'audio input',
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

    for (const pattern of NOISY_INPUT_PROFILE_SUFFIXES) {
        const stripped = result.replace(pattern, '').trim();
        if (stripped)
            result = stripped;
    }
    return result;
}

/**
 * Normalizes and simplifies an audio input device display name from
 * Gvc.MixerUIDevice description and origin strings.
 */
export function normalizeInputDeviceName(description, origin = '') {
    const desc = stripNoisySuffixes(description);
    const orig = stripNoisySuffixes(origin);

    if (!desc && !orig)
        return DEFAULT_INPUT_NAME;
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

    if (GENERIC_INPUT_DESCRIPTIONS.has(descLower))
        return `${desc} — ${orig}`;

    return desc;
}

/**
 * Maps an audio input device's icon name and metadata to a standard GNOME
 * symbolic icon name.
 */
export function resolveInputDeviceIcon({iconName = '', description = '', origin = ''} = {}) {
    const rawIcon = cleanLabel(iconName).toLowerCase();
    if (rawIcon && KNOWN_INPUT_SYMBOLIC_ICONS.has(rawIcon))
        return rawIcon;

    const combined = `${rawIcon} ${cleanLabel(description).toLowerCase()} ${cleanLabel(origin).toLowerCase()}`;

    if (/\b(headset|handsfree|hfp|hsp)\b/.test(combined) || rawIcon.includes('headset'))
        return 'audio-headset-symbolic';

    if (/\b(webcam|camera|video)\b/.test(combined) || rawIcon.includes('camera'))
        return 'camera-web-symbolic';

    if (/\b(bluetooth|bluez)\b/.test(combined) || rawIcon.includes('bluetooth'))
        return 'bluetooth-active-symbolic';

    if (/\b(usb|interface|dac|audio-card)\b/.test(combined) || rawIcon.includes('audio-card'))
        return 'audio-card-symbolic';

    return DEFAULT_INPUT_ICON;
}

/**
 * Resolves the appropriate GNOME `microphone-sensitivity-*` symbolic icon name
 * from normalized input level ([0, 1]) and muted state.
 */
export function resolveMicLevelIcon(level, muted) {
    if (muted || typeof level !== 'number' || !Number.isFinite(level) || level <= 0.001)
        return MIC_MUTED_ICON;
    if (level < 0.34)
        return 'microphone-sensitivity-low-symbolic';
    if (level < 0.67)
        return 'microphone-sensitivity-medium-symbolic';
    return 'microphone-sensitivity-high-symbolic';
}

/**
 * Produces a deduplicated, stably sorted list of audio input device entries.
 */
export function buildInputDeviceList(rawDevices, activeInputId = null) {
    if (!rawDevices || typeof rawDevices[Symbol.iterator] !== 'function')
        return [];

    const byId = new Map();
    for (const raw of rawDevices) {
        if (!raw || typeof raw !== 'object')
            continue;
        const id = raw.id;
        if (typeof id !== 'number' || !Number.isFinite(id))
            continue;

        const name = normalizeInputDeviceName(raw.description ?? raw.name ?? '', raw.origin ?? '');
        const iconName = resolveInputDeviceIcon({
            iconName: raw.iconName ?? raw.icon_name ?? '',
            description: raw.description ?? raw.name ?? '',
            origin: raw.origin ?? '',
        });

        byId.set(id, {
            id,
            name,
            iconName,
            active: activeInputId !== null && id === activeInputId,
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
 * Resolves active input summary fields from a normalized input device list.
 */
export function resolveActiveInputSummary(inputs, activeInputId = null) {
    const list = Array.isArray(inputs) ? inputs : [];
    const active = list.find(d => (activeInputId !== null ? d.id === activeInputId : d.active)) ??
        (list.length === 1 ? list[0] : null);

    return {
        activeInputId: active ? active.id : null,
        activeInputName: active ? active.name : '',
        activeInputIcon: active ? active.iconName : DEFAULT_INPUT_ICON,
        hasMultipleInputs: list.length >= 2,
    };
}

/**
 * Builds an accessible label for the microphone mute toggle button.
 */
export function buildMicMuteAccessibleName({available = false, muted = false, activeInputName = ''} = {}) {
    if (!available)
        return 'Toggle microphone mute';
    const deviceSuffix = cleanLabel(activeInputName) ? ` (${cleanLabel(activeInputName)})` : '';
    return muted
        ? `Unmute microphone${deviceSuffix}`
        : `Mute microphone${deviceSuffix}`;
}

/**
 * Builds an accessible label for the audio input device switcher button.
 */
export function buildInputToggleAccessibleName({expanded = false, activeInputName = ''} = {}) {
    const devicePart = cleanLabel(activeInputName) ? `: ${cleanLabel(activeInputName)}` : '';
    return expanded
        ? `Hide audio input devices (current${devicePart})`
        : `Show audio input devices (current${devicePart})`;
}
