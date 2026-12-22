/**
 * extensions/focus/logic/focusValidationLogic.js
 *
 * Pure input validation, shortcut validation, and state diffing helpers for
 * Nomon Focus. Zero gi://, ui/, or services/ imports.
 */

export const MAX_TAG_LENGTH = 64;
export const MAX_SHORTCUT_LENGTH = 64;

export const ANCHOR_COORD_MIN = -32768;
export const ANCHOR_COORD_MAX = 32768;
export const ANCHOR_DIM_MIN = 0;
export const ANCHOR_DIM_MAX = 16384;

// Canonical phases used by shared/focusTimerLogic.js plus D-Bus hyphenated aliases
const PHASE_ALIAS_MAP = Object.freeze({
    'focus': 'focus',
    'work': 'focus',
    'short_break': 'short_break',
    'short-break': 'short_break',
    'long_break': 'long_break',
    'long-break': 'long_break',
});

// Strips ASCII C0 (0x00-0x1F), DEL (0x7F), and C1 (0x80-0x9F) control characters
const CONTROL_CHARS_RE = /[\x00-\x1F\x7F-\x9F]/g;

// Valid GTK/Mutter global shortcut accelerator: one or more known modifiers + key name
const SHORTCUT_ACCEL_RE = /^(?:<(?:Super|Primary|Control|Ctrl|Alt|Shift|Meta|Hyper)>)+[A-Za-z0-9_]+$/i;

/**
 * Sanitizes a D-Bus session tag by stripping control characters, trimming
 * whitespace, and capping length to MAX_TAG_LENGTH.
 *
 * @param {unknown} rawTag
 * @returns {string}
 */
export function sanitizeDbusTag(rawTag) {
    if (typeof rawTag !== 'string')
        return '';
    return rawTag
        .replace(CONTROL_CHARS_RE, '')
        .trim()
        .slice(0, MAX_TAG_LENGTH);
}

/**
 * Validates a D-Bus phase identifier against allowed values (`focus`/`work`,
 * `short_break`/`short-break`, `long_break`/`long-break`) and returns the
 * canonical timer phase string or `null` if invalid.
 *
 * @param {unknown} rawPhase
 * @returns {'focus'|'short_break'|'long_break'|null}
 */
export function validateDbusPhase(rawPhase) {
    if (typeof rawPhase !== 'string')
        return null;
    const normalized = rawPhase.trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(PHASE_ALIAS_MAP, normalized)
        ? PHASE_ALIAS_MAP[normalized]
        : null;
}

/**
 * Validates ReportHostAnchor geometry arguments are finite numbers within
 * sensible screen bounds. Returns a rounded anchor object or `null` if invalid.
 *
 * @param {unknown} x
 * @param {unknown} y
 * @param {unknown} width
 * @param {unknown} height
 * @param {unknown} visible
 * @param {unknown} expanded
 * @returns {{x: number, y: number, width: number, height: number, visible: boolean, expanded: boolean}|null}
 */
export function validateHostAnchor(x, y, width, height, visible, expanded) {
    if (
        typeof x !== 'number' || !Number.isFinite(x) ||
        typeof y !== 'number' || !Number.isFinite(y) ||
        typeof width !== 'number' || !Number.isFinite(width) ||
        typeof height !== 'number' || !Number.isFinite(height)
    ) {
        return null;
    }

    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.round(width);
    const rh = Math.round(height);

    if (
        rx < ANCHOR_COORD_MIN || rx > ANCHOR_COORD_MAX ||
        ry < ANCHOR_COORD_MIN || ry > ANCHOR_COORD_MAX ||
        rw < ANCHOR_DIM_MIN || rw > ANCHOR_DIM_MAX ||
        rh < ANCHOR_DIM_MIN || rh > ANCHOR_DIM_MAX
    ) {
        return null;
    }

    return {
        x: rx,
        y: ry,
        width: rw,
        height: rh,
        visible: Boolean(visible),
        expanded: Boolean(expanded),
    };
}

/**
 * Validates a GNOME/GTK global shortcut accelerator string.
 * An empty string is considered valid (disables the shortcut).
 * Non-empty accelerators must include at least one modifier token and a key name.
 *
 * @param {unknown} rawAccel
 * @returns {{valid: boolean, value: string, reason: string|null}}
 */
export function validateShortcutAccelerator(rawAccel) {
    if (typeof rawAccel !== 'string')
        return {valid: false, value: '', reason: 'Shortcut must be a string'};

    if (CONTROL_CHARS_RE.test(rawAccel))
        return {valid: false, value: '', reason: 'Shortcut must not contain control characters'};

    const trimmed = rawAccel.trim();
    if (trimmed.length === 0)
        return {valid: true, value: '', reason: null};

    if (trimmed.length > MAX_SHORTCUT_LENGTH)
        return {valid: false, value: '', reason: 'Shortcut is too long'};

    if (!SHORTCUT_ACCEL_RE.test(trimmed)) {
        return {
            valid: false,
            value: '',
            reason: 'Shortcut must include a modifier and key (e.g. <Super><Alt>f)',
        };
    }

    return {valid: true, value: trimmed, reason: null};
}

/**
 * Produces a deterministic JSON payload string for timer state diffing.
 *
 * @param {object|null|undefined} state
 * @returns {string}
 */
export function serializeTimerState(state) {
    try {
        return JSON.stringify(state ?? {});
    } catch {
        return '{}';
    }
}
