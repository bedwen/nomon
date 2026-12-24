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

/**
 * Normalizes a modifier preset ID, falling back to `'super'`.
 *
 * @param {string|null|undefined} preset
 * @returns {string}
 */
export function normalizeModifierPreset(preset) {
    if (typeof preset === 'string' && VALID_MODIFIER_IDS.has(preset))
        return preset;
    return 'super';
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
