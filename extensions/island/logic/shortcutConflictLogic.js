/**
 * logic/shortcutConflictLogic.js
 *
 * Single responsibility: pure, GNOME/GTK-free keyboard accelerator validation,
 * canonical normalization, and shortcut conflict detection for Nomon Island.
 */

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
 * Validates a GTK/GNOME keyboard shortcut accelerator string.
 * Requires known `<Modifier>` tokens, a non-empty key token without internal
 * whitespace or stray angle brackets, and either a primary (non-Shift)
 * modifier or a function key (`F1`–`F35`).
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
 */
export function acceleratorsEqual(a = [], b = []) {
    const normA = a.map(normalizeAccelerator).filter(Boolean);
    const normB = b.map(normalizeAccelerator).filter(Boolean);
    if (normA.length !== normB.length)
        return false;
    return normA.every((val, idx) => val === normB[idx]);
}

/**
 * Detects conflicts for a set of local shortcuts against both sibling local
 * shortcuts and external GNOME system / sibling Nomon extension shortcuts.
 *
 * @param {Array<{key: string, label: string, accelerators: string[]}>} localBindings
 * @param {Array<{source: string, label: string, accelerators: string[]}>} [externalBindings]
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
