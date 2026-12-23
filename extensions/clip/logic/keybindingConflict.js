/**
 * extensions/clip/logic/keybindingConflict.js
 *
 * Pure helper functions for detecting and cleanly resolving accelerator
 * collisions between Nomon Clip and built-in GNOME Shell keybindings
 * (such as `org.gnome.shell.keybindings` `toggle-message-tray` claiming `<Super>v`).
 */

const VALID_MODIFIER_TOKENS = new Set([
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

const ACCEL_TOKEN_RE = /^(?:<[^<>\s]+>)*([A-Za-z0-9_]+)$/;
const MODIFIER_TAG_RE = /<[^<>\s]+>/g;

/**
 * Normalize an accelerator string for case-insensitive comparison.
 *
 * @param {string} accel
 * @returns {string}
 */
export function normalizeAccelerator(accel) {
    return typeof accel === 'string' ? accel.trim().toLowerCase() : '';
}

/**
 * Validates a GTK/Mutter accelerator string (such as `<Super>v` or
 * `<Ctrl><Alt>v`). Rejects empty values, bare keys without modifiers,
 * unknown modifier tags, malformed syntax, and values rejected by an
 * optional `parseAccelerator` callback (e.g. `Gtk.accelerator_parse`).
 *
 * @param {unknown} accel
 * @param {object} [options]
 * @param {(input: string) => [boolean, number, number]} [options.parseAccelerator]
 * @returns {{valid: boolean, normalized: string, reason: string|null}}
 */
export function validateAccelerator(accel, {parseAccelerator = null} = {}) {
    if (typeof accel !== 'string') {
        return {
            valid: false,
            normalized: '',
            reason: 'Shortcut cannot be empty. Example: <Super>v.',
        };
    }

    const trimmed = accel.trim();
    if (!trimmed) {
        return {
            valid: false,
            normalized: '',
            reason: 'Shortcut cannot be empty. Example: <Super>v.',
        };
    }

    if (/\s/.test(trimmed) || /[\0-\x1f\x7f]/.test(trimmed)) {
        return {
            valid: false,
            normalized: '',
            reason: 'Shortcut must not contain spaces. Example: <Super>v.',
        };
    }

    const match = ACCEL_TOKEN_RE.exec(trimmed);
    if (!match) {
        return {
            valid: false,
            normalized: '',
            reason: 'Invalid shortcut format. Use modifiers and a key like <Super>v or <Ctrl><Alt>v.',
        };
    }

    const modifierTags = trimmed.match(MODIFIER_TAG_RE) ?? [];
    if (modifierTags.length === 0) {
        return {
            valid: false,
            normalized: '',
            reason: 'Include at least one modifier such as <Super>, <Ctrl>, or <Alt>.',
        };
    }

    const seenModifiers = new Set();
    for (const tag of modifierTags) {
        const lower = tag.toLowerCase();
        if (!VALID_MODIFIER_TOKENS.has(lower)) {
            return {
                valid: false,
                normalized: '',
                reason: `Unknown modifier "${tag}". Use <Super>, <Ctrl>, <Alt>, or <Shift>.`,
            };
        }
        if (seenModifiers.has(lower)) {
            return {
                valid: false,
                normalized: '',
                reason: `Duplicate modifier "${tag}" in shortcut.`,
            };
        }
        seenModifiers.add(lower);
    }

    if (typeof parseAccelerator === 'function') {
        try {
            const parsed = parseAccelerator(trimmed);
            if (!Array.isArray(parsed)) {
                return {
                    valid: false,
                    normalized: '',
                    reason: 'Invalid GTK accelerator. Example: <Super>v or <Ctrl><Alt>v.',
                };
            }
            // GTK 4 Gtk.accelerator_parse returns [ok, keyval, mods];
            // older 2-tuple mocks [keyval, mods] are also handled cleanly.
            const ok = parsed.length >= 3 ? Boolean(parsed[0]) : true;
            const keyval = parsed.length >= 3 ? parsed[1] : parsed[0];
            const mods = parsed.length >= 3 ? parsed[2] : parsed[1];
            if (!ok || !keyval || !mods) {
                return {
                    valid: false,
                    normalized: '',
                    reason: 'Invalid GTK accelerator. Example: <Super>v or <Ctrl><Alt>v.',
                };
            }
        } catch {
            return {
                valid: false,
                normalized: '',
                reason: 'Invalid GTK accelerator. Example: <Super>v or <Ctrl><Alt>v.',
            };
        }
    }

    return {
        valid: true,
        normalized: trimmed,
        reason: null,
    };
}

/**
 * Split existing shell bindings into those colliding with `desiredBindings`
 * (`claimed`) and those that should remain untouched (`remaining`).
 *
 * @param {string[]} desiredBindings
 * @param {string[]} shellBindings
 * @returns {{claimed: string[], remaining: string[]}}
 */
export function resolveKeybindingConflict(desiredBindings, shellBindings) {
    const desiredSet = new Set(
        (desiredBindings ?? [])
            .map(normalizeAccelerator)
            .filter(Boolean)
    );

    const claimed = [];
    const remaining = [];

    for (const binding of shellBindings ?? []) {
        const norm = normalizeAccelerator(binding);
        if (norm && desiredSet.has(norm))
            claimed.push(binding);
        else
            remaining.push(binding);
    }

    return {claimed, remaining};
}

/**
 * Merge previously claimed bindings back into the current shell bindings
 * without introducing case-insensitive duplicates.
 *
 * @param {string[]} currentShellBindings
 * @param {string[]} claimedBindings
 * @returns {string[]}
 */
export function restoreClaimedBindings(currentShellBindings, claimedBindings) {
    const result = [...(currentShellBindings ?? [])];
    const existing = new Set(result.map(normalizeAccelerator).filter(Boolean));

    for (const binding of claimedBindings ?? []) {
        const norm = normalizeAccelerator(binding);
        if (norm && !existing.has(norm)) {
            result.push(binding);
            existing.add(norm);
        }
    }

    return result;
}
