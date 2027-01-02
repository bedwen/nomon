/**
 * extensions/file/logic/triggerPolicy.js
 *
 * Pure modifier-matching rules for triggering the radial menu with
 * `<Modifier> + Right-Click` without accidentally hijacking plain clicks.
 * Zero GI/Shell dependencies.
 */

export const RIGHT_MOUSE_BUTTON = 3;

export const MODIFIER_PRESETS = Object.freeze([
    Object.freeze({id: 'super', label: 'Super + Right-Click'}),
    Object.freeze({id: 'ctrl-shift', label: 'Ctrl + Shift + Right-Click'}),
    Object.freeze({id: 'alt-shift', label: 'Alt + Shift + Right-Click'}),
    Object.freeze({id: 'ctrl-alt', label: 'Ctrl + Alt + Right-Click'}),
]);

export const VALID_MODIFIER_IDS = new Set(MODIFIER_PRESETS.map(p => p.id));

export const DEFAULT_MODIFIER_PRESET = 'ctrl-shift';

export const DEFAULT_TOGGLE_SHORTCUT = '<Super><Shift>f';

const ACCEL_MODIFIER_TOKENS = new Set([
    '<super>',
    '<primary>',
    '<control>',
    '<ctrl>',
    '<alt>',
    '<shift>',
    '<meta>',
    '<hyper>',
    '<mod1>',
    '<mod2>',
    '<mod3>',
    '<mod4>',
    '<mod5>',
]);
const ACCEL_SYNTAX_RE = /^(?:<[^<>\s]+>)*([A-Za-z0-9_]+)$/;
const ACCEL_MODIFIER_RE = /<[^<>\s]+>/g;

/**
 * Validates a GTK/Mutter global keyboard shortcut accelerator string.
 * An empty string is allowed and disables the global shortcut.
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {(input: string) => [boolean, number, number]} [options.parseAccelerator]
 * @returns {{valid: boolean, normalized: string, reason: string|null}}
 */
export function validateToggleShortcut(raw, {parseAccelerator = null} = {}) {
    if (typeof raw !== 'string') {
        return {
            valid: false,
            normalized: '',
            reason: `Invalid shortcut. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
        };
    }

    const trimmed = raw.trim();
    if (!trimmed)
        return {valid: true, normalized: '', reason: null};

    if (/\s/.test(trimmed) || /[\0-\x1f\x7f]/.test(trimmed)) {
        return {
            valid: false,
            normalized: '',
            reason: `Shortcut must not contain spaces. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
        };
    }

    if (!ACCEL_SYNTAX_RE.test(trimmed)) {
        return {
            valid: false,
            normalized: '',
            reason: `Invalid shortcut format. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
        };
    }

    const tags = trimmed.match(ACCEL_MODIFIER_RE) ?? [];
    if (tags.length === 0) {
        return {
            valid: false,
            normalized: '',
            reason: 'Include at least one modifier such as <Super>, <Ctrl>, or <Alt>.',
        };
    }

    const seen = new Set();
    for (const tag of tags) {
        const lower = tag.toLowerCase();
        if (!ACCEL_MODIFIER_TOKENS.has(lower)) {
            return {
                valid: false,
                normalized: '',
                reason: `Unknown modifier "${tag}".`,
            };
        }
        if (seen.has(lower)) {
            return {
                valid: false,
                normalized: '',
                reason: `Duplicate modifier "${tag}" in shortcut.`,
            };
        }
        seen.add(lower);
    }

    if (typeof parseAccelerator === 'function') {
        try {
            const parsed = parseAccelerator(trimmed);
            const ok = Array.isArray(parsed) && (parsed.length >= 3 ? Boolean(parsed[0]) : true);
            const keyval = Array.isArray(parsed) ? (parsed.length >= 3 ? parsed[1] : parsed[0]) : 0;
            const mods = Array.isArray(parsed) ? (parsed.length >= 3 ? parsed[2] : parsed[1]) : 0;
            if (!ok || !keyval || !mods) {
                return {
                    valid: false,
                    normalized: '',
                    reason: `Invalid GTK accelerator. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
                };
            }
        } catch {
            return {
                valid: false,
                normalized: '',
                reason: `Invalid GTK accelerator. Example: ${DEFAULT_TOGGLE_SHORTCUT}.`,
            };
        }
    }

    return {valid: true, normalized: trimmed, reason: null};
}

/**
 * Normalizes a modifier preset ID, falling back to `'ctrl-shift'`.
 *
 * @param {string|null|undefined} preset
 * @returns {string}
 */
export function normalizeModifierPreset(preset) {
    if (typeof preset === 'string' && VALID_MODIFIER_IDS.has(preset))
        return preset;
    return DEFAULT_MODIFIER_PRESET;
}

/**
 * Checks whether a Clutter modifier state bitmask matches the configured
 * trigger modifier preset (ignoring lock and mouse-button bits).
 *
 * When the `super` preset is active, either `SUPER_MASK` or `MOD4_MASK`
 * (or both) satisfies the Super modifier requirement so Wayland and X11
 * pointer events that report only a single Super/Mod4 bit still match.
 *
 * @param {number} stateMask Raw event modifier state.
 * @param {string} preset Preset id (`super`, `ctrl-shift`, `alt-shift`, `ctrl-alt`).
 * @param {object} masks Platform modifier bitmasks injected by the service layer.
 * @param {number} masks.superMask
 * @param {number} [masks.mod4Mask]
 * @param {number} masks.ctrlMask
 * @param {number} masks.shiftMask
 * @param {number} masks.altMask
 * @returns {boolean}
 */
export function matchesTriggerModifier(stateMask, preset, masks) {
    if (!Number.isFinite(stateMask) || !masks)
        return false;

    const superBits = (masks.superMask ?? 0) | (masks.mod4Mask ?? 0);
    const ctrlMask = masks.ctrlMask ?? 0;
    const shiftMask = masks.shiftMask ?? 0;
    const altMask = masks.altMask ?? 0;
    const relevantMask = superBits | ctrlMask | shiftMask | altMask;

    const normalizedPreset = normalizeModifierPreset(preset);
    if (normalizedPreset === 'super') {
        if (superBits === 0)
            return false;
        const otherRelevantMask = (ctrlMask | shiftMask | altMask) & ~superBits;
        return (stateMask & superBits) !== 0 && (stateMask & otherRelevantMask) === 0;
    }

    const active = stateMask & relevantMask;
    let required = 0;

    switch (normalizedPreset) {
    case 'ctrl-shift':
        required = ctrlMask | shiftMask;
        break;
    case 'alt-shift':
        required = altMask | shiftMask;
        break;
    case 'ctrl-alt':
        required = ctrlMask | altMask;
        break;
    default:
        return false;
    }

    return required !== 0 && active === required;
}

/**
 * Returns true if the pointer event is a right-button press matching the
 * configured modifier preset.
 *
 * @param {number} button Pointer button number.
 * @param {number} stateMask Raw modifier bitmask.
 * @param {string} preset Preset id.
 * @param {object} masks Platform modifier bitmasks.
 * @returns {boolean}
 */
export function isTriggerButtonPress(button, stateMask, preset, masks) {
    return button === RIGHT_MOUSE_BUTTON && matchesTriggerModifier(stateMask, preset, masks);
}
