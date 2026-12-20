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
 * trigger modifier preset exactly (ignoring lock and mouse-button bits).
 *
 * @param {number} stateMask Raw event modifier state.
 * @param {string} preset Preset id (`super`, `ctrl-shift`, `alt-shift`, `ctrl-alt`).
 * @param {object} masks Platform modifier bitmasks injected by the service layer.
 * @param {number} masks.superMask
 * @param {number} masks.ctrlMask
 * @param {number} masks.shiftMask
 * @param {number} masks.altMask
 * @returns {boolean}
 */
export function matchesTriggerModifier(stateMask, preset, masks) {
    if (!Number.isFinite(stateMask) || !masks)
        return false;

    const superMask = masks.superMask ?? 0;
    const ctrlMask = masks.ctrlMask ?? 0;
    const shiftMask = masks.shiftMask ?? 0;
    const altMask = masks.altMask ?? 0;
    const relevantMask = superMask | ctrlMask | shiftMask | altMask;

    const active = stateMask & relevantMask;
    let required = 0;

    switch (normalizeModifierPreset(preset)) {
    case 'ctrl-shift':
        required = ctrlMask | shiftMask;
        break;
    case 'alt-shift':
        required = altMask | shiftMask;
        break;
    case 'ctrl-alt':
        required = ctrlMask | altMask;
        break;
    case 'super':
    default:
        required = superMask;
        break;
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
