/**
 * extensions/command/logic/commandPaletteLogic.js
 *
 * Pure, zero-GI logic helpers for Nomon Command:
 * - HiDPI-safe palette geometry and logical CSS scroll max-height calculation.
 * - Global shortcut binding validation and conflict classification.
 * - Safe Shell.App launch strategy respecting `can_open_new_window()`.
 *
 * Zero `gi://`, `resource:///`, `ui/`, or `services/` imports.
 */

export const PALETTE_BASE_WIDTH = 620;
export const PALETTE_APPROX_HEIGHT = 480;
export const PALETTE_EDGE_PADDING = 16;
export const PALETTE_MAX_SCROLL_HEIGHT = 410;
export const PALETTE_CHROME_RESERVE_HEIGHT = 170;
export const PALETTE_MIN_SCROLL_HEIGHT = 120;
export const DEFAULT_COMMAND_SHORTCUT = '<Super><Alt>space';

const MODIFIER_ALIASES = Object.freeze({
    primary: 'Control',
    control: 'Control',
    ctrl: 'Control',
    alt: 'Alt',
    mod1: 'Alt',
    shift: 'Shift',
    super: 'Super',
    mod4: 'Super',
    meta: 'Meta',
    hyper: 'Hyper',
});

const CANONICAL_MODIFIER_ORDER = Object.freeze([
    'Control',
    'Alt',
    'Shift',
    'Super',
    'Meta',
    'Hyper',
]);

const PRIMARY_MODIFIER_SET = new Set(['Control', 'Alt', 'Super', 'Meta', 'Hyper']);
const FUNCTION_KEY_REGEX = /^f([1-9]|[12][0-9]|3[0-5])$/i;

/**
 * Computes stage-pixel palette geometry and logical CSS pixel scroll bounds
 * for a monitor work area so `St.Widget.set_style('max-height: ...px;')` is
 * never double-scaled by `StThemeNode` on HiDPI displays.
 *
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @param {object} [options]
 * @param {number} [options.scaleFactor=1] Display HiDPI scale factor.
 * @returns {{
 *   safeScale: number,
 *   edgePadding: number,
 *   width: number,
 *   height: number,
 *   maxScrollHeightLogical: number,
 *   idealX: number,
 *   idealY: number,
 * }}
 */
export function computeCommandPaletteLayout(workArea, {scaleFactor = 1} = {}) {
    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const edgePadding = Math.round(PALETTE_EDGE_PADDING * safeScale);

    const waX = Number.isFinite(workArea?.x) ? workArea.x : 0;
    const waY = Number.isFinite(workArea?.y) ? workArea.y : 0;
    const waW = Number.isFinite(workArea?.width) && workArea.width > 0
        ? workArea.width
        : Math.round(1280 * safeScale);
    const waH = Number.isFinite(workArea?.height) && workArea.height > 0
        ? workArea.height
        : Math.round(720 * safeScale);

    const maxWidth = Math.max(280, waW - edgePadding * 2);
    const width = Math.min(Math.round(PALETTE_BASE_WIDTH * safeScale), maxWidth);
    const maxHeight = Math.max(220, waH - edgePadding * 2);
    const height = Math.min(Math.round(PALETTE_APPROX_HEIGHT * safeScale), maxHeight);

    const chromeReserve = Math.round(PALETTE_CHROME_RESERVE_HEIGHT * safeScale);
    const maxScrollHeightStage = Math.max(
        Math.round(PALETTE_MIN_SCROLL_HEIGHT * safeScale),
        Math.min(Math.round(PALETTE_MAX_SCROLL_HEIGHT * safeScale), maxHeight - chromeReserve)
    );
    const maxScrollHeightLogical = Math.max(
        PALETTE_MIN_SCROLL_HEIGHT,
        Math.round(maxScrollHeightStage / safeScale)
    );

    const idealX = waX + (waW - width) / 2;
    const idealY = waY + Math.round(waH * 0.16);

    return {
        safeScale,
        edgePadding,
        width,
        height,
        maxScrollHeightLogical,
        idealX,
        idealY,
    };
}

/**
 * Validates a GTK/GNOME accelerator string for global keybinding registration.
 *
 * @param {unknown} accel
 * @returns {boolean}
 */
export function isValidCommandAccelerator(accel) {
    if (typeof accel !== 'string')
        return false;

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled' || /\s/.test(trimmed))
        return false;

    let rest = trimmed;
    let hasPrimaryModifier = false;
    const modRegex = /^<([^<>]+)>/;
    let match = modRegex.exec(rest);

    while (match) {
        const canonical = MODIFIER_ALIASES[match[1].toLowerCase()];
        if (!canonical)
            return false;
        if (PRIMARY_MODIFIER_SET.has(canonical))
            hasPrimaryModifier = true;
        rest = rest.slice(match[0].length);
        match = modRegex.exec(rest);
    }

    if (!rest || rest.includes('<') || rest.includes('>'))
        return false;

    return hasPrimaryModifier || FUNCTION_KEY_REGEX.test(rest);
}

/**
 * Normalizes a GTK/GNOME accelerator string to a canonical comparable form.
 *
 * @param {unknown} accel
 * @returns {string}
 */
export function normalizeCommandAccelerator(accel) {
    if (typeof accel !== 'string')
        return '';

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled')
        return '';

    const modifiers = new Set();
    let rest = trimmed;
    const modRegex = /^<([^>]+)>/;
    let match = modRegex.exec(rest);

    while (match) {
        const rawMod = match[1].trim().toLowerCase();
        const canonical = MODIFIER_ALIASES[rawMod];
        if (canonical)
            modifiers.add(canonical);
        else if (rawMod.length > 0)
            modifiers.add(match[1].trim());
        rest = rest.slice(match[0].length);
        match = modRegex.exec(rest);
    }

    const key = rest.trim().toLowerCase();
    if (!key)
        return '';

    const orderedMods = [];
    for (const mod of CANONICAL_MODIFIER_ORDER) {
        if (modifiers.has(mod)) {
            orderedMods.push(`<${mod}>`);
            modifiers.delete(mod);
        }
    }
    for (const extraMod of Array.from(modifiers).sort())
        orderedMods.push(`<${extraMod}>`);

    return `${orderedMods.join('')}${key}`;
}

/**
 * Classifies configured shortcut bindings into valid, invalid, and conflicting
 * bindings (against an optional list of system accelerators) so the keybinding
 * service can register safely and warn clearly without mutating system schemas.
 *
 * @param {unknown} bindings
 * @param {string[]} [systemBindings=[]]
 * @returns {{
 *   validBindings: string[],
 *   invalidBindings: string[],
 *   conflictingBindings: string[],
 *   shouldRegister: boolean,
 * }}
 */
export function evaluateCommandShortcutBindings(bindings, systemBindings = []) {
    const validBindings = [];
    const invalidBindings = [];
    const conflictingBindings = [];

    if (!Array.isArray(bindings)) {
        return {
            validBindings,
            invalidBindings,
            conflictingBindings,
            shouldRegister: false,
        };
    }

    const normalizedSystem = new Set(
        (Array.isArray(systemBindings) ? systemBindings : [])
            .map(normalizeCommandAccelerator)
            .filter(Boolean)
    );

    for (const raw of bindings) {
        if (typeof raw !== 'string') {
            invalidBindings.push(String(raw));
            continue;
        }
        const trimmed = raw.trim();
        if (!trimmed || trimmed.toLowerCase() === 'disabled')
            continue;
        if (!isValidCommandAccelerator(trimmed)) {
            invalidBindings.push(trimmed);
            continue;
        }
        validBindings.push(trimmed);
        const normalized = normalizeCommandAccelerator(trimmed);
        if (normalized && normalizedSystem.has(normalized))
            conflictingBindings.push(trimmed);
    }

    return {
        validBindings,
        invalidBindings,
        conflictingBindings,
        shouldRegister: validBindings.length > 0,
    };
}

/**
 * Launches or activates a `Shell.App`-like object safely:
 * - If `app.can_open_new_window()` returns `false`, focuses the existing
 *   instance via `app.activate()`.
 * - Otherwise attempts `app.open_new_window(-1)` and falls back to
 *   `app.activate()` if unavailable or throwing.
 *
 * @param {object|null|undefined} app
 * @returns {boolean}
 */
export function launchShellApp(app) {
    if (!app || typeof app !== 'object')
        return false;

    let canOpenNewWindow = true;
    if (typeof app.can_open_new_window === 'function') {
        try {
            canOpenNewWindow = Boolean(app.can_open_new_window());
        } catch {
            canOpenNewWindow = false;
        }
    }

    if (!canOpenNewWindow) {
        if (typeof app.activate !== 'function')
            return false;
        try {
            app.activate();
            return true;
        } catch {
            return false;
        }
    }

    if (typeof app.open_new_window === 'function') {
        try {
            app.open_new_window(-1);
            return true;
        } catch {
            // Fall back to activate() below
        }
    }

    if (typeof app.activate === 'function') {
        try {
            app.activate();
            return true;
        } catch {
            return false;
        }
    }

    return false;
}
