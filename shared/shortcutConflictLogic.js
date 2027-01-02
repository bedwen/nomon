/**
 * shared/shortcutConflictLogic.js
 *
 * Pure, dependency-free keyboard accelerator validation, canonical
 * normalization, conflict detection, human-readable label formatting, and
 * rounding-safe byte/KB/MB unit conversion helpers.
 *
 * Architectural contract:
 * - Zero `gi://`, `resource:///`, `ui/`, or `services/` imports.
 */

export const BYTES_PER_KB = 1024;
export const BYTES_PER_MB = 1024 * 1024;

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

const DISPLAY_MODIFIER_LABELS = Object.freeze({
    Control: 'Ctrl',
    Alt: 'Alt',
    Shift: 'Shift',
    Super: 'Super',
    Meta: 'Meta',
    Hyper: 'Hyper',
});

const DISPLAY_KEY_LABELS = Object.freeze({
    space: 'Space',
    return: 'Enter',
    enter: 'Enter',
    tab: 'Tab',
    iso_left_tab: 'Tab',
    escape: 'Esc',
    backspace: 'Backspace',
    delete: 'Delete',
    left: 'Left',
    right: 'Right',
    up: 'Up',
    down: 'Down',
    page_up: 'Page Up',
    page_down: 'Page Down',
    home: 'Home',
    end: 'End',
    plus: '+',
    minus: '-',
    equal: '=',
    slash: '/',
    backslash: '\\',
    comma: ',',
    period: '.',
    semicolon: ';',
    grave: '`',
    bracketleft: '[',
    bracketright: ']',
});

const PRIMARY_MODIFIER_SET = new Set(['Control', 'Alt', 'Super', 'Meta', 'Hyper']);
const FUNCTION_KEY_REGEX = /^f([1-9]|[12][0-9]|3[0-5])$/i;

/**
 * Validates a GTK/GNOME keyboard shortcut accelerator string.
 * Requires known `<Modifier>` tokens, a non-empty key token without internal
 * whitespace or stray angle brackets, and either a primary (non-Shift)
 * modifier or a function key (`F1`–`F35`).
 *
 * @param {unknown} accel
 * @returns {boolean}
 */
export function isValidAcceleratorString(accel) {
    if (typeof accel !== 'string')
        return false;

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled')
        return false;

    if (/\s/.test(trimmed))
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

    if (!hasPrimaryModifier && !FUNCTION_KEY_REGEX.test(rest))
        return false;

    return true;
}

/**
 * Normalizes a GTK/GNOME accelerator string (e.g. `<Alt><Super>i`) into a
 * canonical comparable form with canonical modifier ordering
 * `<Control><Alt><Shift><Super><Meta><Hyper>key`.
 * Returns `''` for empty or disabled accelerators.
 *
 * @param {unknown} accel
 * @returns {string}
 */
export function normalizeAccelerator(accel) {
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
 * Compares two accelerator arrays after canonical normalization.
 *
 * @param {string[]} [a=[]]
 * @param {string[]} [b=[]]
 * @returns {boolean}
 */
export function acceleratorsEqual(a = [], b = []) {
    const normA = a.map(normalizeAccelerator).filter(Boolean);
    const normB = b.map(normalizeAccelerator).filter(Boolean);
    if (normA.length !== normB.length)
        return false;
    return normA.every((val, idx) => val === normB[idx]);
}

/**
 * Formats a GTK accelerator string into a plain-language display label
 * (e.g. `<Super><Alt>i` -> `Super + Alt + I`, `''` -> `Disabled`).
 *
 * @param {unknown} accel
 * @returns {string}
 */
export function formatAcceleratorLabel(accel) {
    const norm = normalizeAccelerator(accel);
    if (!norm)
        return 'Disabled';

    const parts = [];
    let rest = norm;
    const modRegex = /^<([^>]+)>/;
    let match = modRegex.exec(rest);
    while (match) {
        const mod = match[1];
        parts.push(DISPLAY_MODIFIER_LABELS[mod] || mod);
        rest = rest.slice(match[0].length);
        match = modRegex.exec(rest);
    }

    const keyLower = rest.toLowerCase();
    let keyLabel;
    if (DISPLAY_KEY_LABELS[keyLower])
        keyLabel = DISPLAY_KEY_LABELS[keyLower];
    else if (FUNCTION_KEY_REGEX.test(keyLower))
        keyLabel = keyLower.toUpperCase();
    else if (keyLower.length === 1)
        keyLabel = keyLower.toUpperCase();
    else
        keyLabel = rest.charAt(0).toUpperCase() + rest.slice(1);

    parts.push(keyLabel);
    return parts.join(' + ');
}

/**
 * Detects conflicts for a set of local shortcuts against both sibling local
 * shortcuts and external GNOME system / sibling Nomon extension shortcuts.
 *
 * @param {Array<{key: string, label: string, accelerators: string[]}>} [localBindings=[]]
 * @param {Array<{source: string, label: string, accelerators: string[]}>} [externalBindings=[]]
 * @returns {Map<string, Array<{type: 'internal'|'system', label: string, source?: string}>>}
 */
export function findShortcutConflicts(localBindings = [], externalBindings = []) {
    const conflicts = new Map();
    const localByAccel = new Map();
    const externalByAccel = new Map();

    for (const binding of localBindings) {
        if (!binding || !binding.key)
            continue;
        for (const raw of binding.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;
            if (!localByAccel.has(norm))
                localByAccel.set(norm, []);
            localByAccel.get(norm).push(binding);
        }
    }

    for (const ext of externalBindings) {
        if (!ext)
            continue;
        for (const raw of ext.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;
            if (!externalByAccel.has(norm))
                externalByAccel.set(norm, []);
            externalByAccel.get(norm).push(ext);
        }
    }

    for (const binding of localBindings) {
        if (!binding || !binding.key)
            continue;
        const found = [];
        const seen = new Set();

        for (const raw of binding.accelerators ?? []) {
            const norm = normalizeAccelerator(raw);
            if (!norm)
                continue;

            for (const other of localByAccel.get(norm) ?? []) {
                if (other.key === binding.key)
                    continue;
                const sig = `internal:${other.key}`;
                if (!seen.has(sig)) {
                    seen.add(sig);
                    found.push({type: 'internal', label: other.label || other.key});
                }
            }

            for (const ext of externalByAccel.get(norm) ?? []) {
                const sig = `system:${ext.source || ''}:${ext.label || ''}`;
                if (!seen.has(sig)) {
                    seen.add(sig);
                    found.push({
                        type: 'system',
                        source: ext.source || 'GNOME',
                        label: ext.label || 'System shortcut',
                    });
                }
            }
        }

        if (found.length > 0)
            conflicts.set(binding.key, found);
    }

    return conflicts;
}

/**
 * Formats a conflict array from `findShortcutConflicts` into a concise
 * plain-language warning string suitable for UI subtitles.
 *
 * @param {Array<{type: 'internal'|'system', label: string, source?: string}>} conflictList
 * @param {((text: string) => string)|{t?: (text: string) => string}|null} [t=null]
 * @returns {string}
 */
export function formatShortcutConflictSummary(conflictList = [], t = null) {
    if (!Array.isArray(conflictList) || conflictList.length === 0)
        return '';

    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));

    const descriptions = conflictList.map(item => {
        if (item.type === 'internal')
            return item.label;
        return item.source ? `${item.source}: ${item.label}` : item.label;
    });
    return translate('Conflicts with {items}').replace('{items}', descriptions.join(', '));
}

/**
 * Clamps a numeric value into `[min, max]`, falling back to `min` when non-finite.
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clampNumber(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.min(max, Math.max(min, value));
}

/**
 * Converts a byte count to kilobytes (KiB, 1024 bytes) for display in a
 * numeric spin control without losing precision on exact KiB values.
 *
 * @param {number} bytes
 * @param {object} [bounds]
 * @param {number} [bounds.minKb=4]
 * @param {number} [bounds.maxKb=1024]
 * @returns {number}
 */
export function bytesToKilobytes(bytes, {minKb = 4, maxKb = 1024} = {}) {
    if (!Number.isFinite(bytes))
        return minKb;
    const kb = Math.round(bytes / BYTES_PER_KB);
    return clampNumber(kb, minKb, maxKb);
}

/**
 * Converts kilobytes (KiB) back to exact bytes, clamped to schema bounds.
 *
 * @param {number} kb
 * @param {object} [bounds]
 * @param {number} [bounds.minBytes=4096]
 * @param {number} [bounds.maxBytes=1048576]
 * @returns {number}
 */
export function kilobytesToBytes(kb, {minBytes = 4096, maxBytes = 1048576} = {}) {
    if (!Number.isFinite(kb))
        return minBytes;
    const bytes = Math.round(kb) * BYTES_PER_KB;
    return clampNumber(bytes, minBytes, maxBytes);
}

/**
 * Converts a byte count to megabytes (MiB, 1024 * 1024 bytes) with up to 2
 * decimal places so sub-MB limits (e.g. 256 KB = 0.25 MB) round-trip cleanly
 * without rounding corruption.
 *
 * @param {number} bytes
 * @param {object} [bounds]
 * @param {number} [bounds.minMb=0.25]
 * @param {number} [bounds.maxMb=20]
 * @returns {number}
 */
export function bytesToMegabytes(bytes, {minMb = 0.25, maxMb = 20} = {}) {
    if (!Number.isFinite(bytes))
        return minMb;
    const mb = Math.round((bytes / BYTES_PER_MB) * 100) / 100;
    return clampNumber(mb, minMb, maxMb);
}

/**
 * Converts megabytes (MiB) back to exact integer bytes, clamped to schema bounds.
 *
 * @param {number} mb
 * @param {object} [bounds]
 * @param {number} [bounds.minBytes=262144]
 * @param {number} [bounds.maxBytes=20971520]
 * @returns {number}
 */
export function megabytesToBytes(mb, {minBytes = 262144, maxBytes = 20971520} = {}) {
    if (!Number.isFinite(mb))
        return minBytes;
    const bytes = Math.round(mb * BYTES_PER_MB);
    return clampNumber(bytes, minBytes, maxBytes);
}
