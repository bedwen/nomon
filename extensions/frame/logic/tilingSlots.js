/**
 * logic/tilingSlots.js
 *
 * Single responsibility: pure registry of supported tiling slots and their
 * corresponding GSettings keybinding metadata. Zero GNOME/GI dependencies.
 */

export const TILING_SLOTS = Object.freeze({
    FILL: 'fill',
    LEFT: 'left',
    RIGHT: 'right',
    TOP: 'top',
    BOTTOM: 'bottom',
    TOP_LEFT: 'top-left',
    TOP_RIGHT: 'top-right',
    BOTTOM_LEFT: 'bottom-left',
    BOTTOM_RIGHT: 'bottom-right',
});

export const TILING_ACTIONS = Object.freeze([
    Object.freeze({
        slot: TILING_SLOTS.FILL,
        settingKey: 'tile-fill',
        title: 'Padded fill / maximize',
        subtitle: 'Fit the focused window to the padded work area.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.LEFT,
        settingKey: 'tile-left',
        title: 'Tile left half',
        subtitle: 'Place the focused window in the left half.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.RIGHT,
        settingKey: 'tile-right',
        title: 'Tile right half',
        subtitle: 'Place the focused window in the right half.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.TOP,
        settingKey: 'tile-top',
        title: 'Tile top half',
        subtitle: 'Place the focused window in the top half.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.BOTTOM,
        settingKey: 'tile-bottom',
        title: 'Tile bottom half',
        subtitle: 'Place the focused window in the bottom half.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.TOP_LEFT,
        settingKey: 'tile-top-left',
        title: 'Tile top-left quarter',
        subtitle: 'Place the focused window in the top-left quarter.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.TOP_RIGHT,
        settingKey: 'tile-top-right',
        title: 'Tile top-right quarter',
        subtitle: 'Place the focused window in the top-right quarter.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.BOTTOM_LEFT,
        settingKey: 'tile-bottom-left',
        title: 'Tile bottom-left quarter',
        subtitle: 'Place the focused window in the bottom-left quarter.',
    }),
    Object.freeze({
        slot: TILING_SLOTS.BOTTOM_RIGHT,
        settingKey: 'tile-bottom-right',
        title: 'Tile bottom-right quarter',
        subtitle: 'Place the focused window in the bottom-right quarter.',
    }),
]);

const VALID_SLOT_SET = new Set(Object.values(TILING_SLOTS));
const ACTION_BY_SLOT = new Map(TILING_ACTIONS.map(action => [action.slot, action]));

/**
 * Returns true if `slot` is one of the supported tiling slots.
 */
export function isValidSlot(slot) {
    return VALID_SLOT_SET.has(slot);
}

/**
 * Looks up tiling action metadata by slot name.
 */
export function getTilingAction(slot) {
    return ACTION_BY_SLOT.get(slot) ?? null;
}
