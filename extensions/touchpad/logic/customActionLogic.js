/**
 * extensions/touchpad/logic/customActionLogic.js
 *
 * Pure parser, validator, evdev key-chord sequence builder, and Pango-safe
 * label formatter for custom keyboard shortcut (`key:`) and command (`cmd:`)
 * actions. Zero GI, Shell, or UI imports.
 */

export const MAX_KEY_ACTION_LENGTH = 128;
export const MAX_COMMAND_ACTION_LENGTH = 512;
export const KEY_STEP_INTERVAL_US = 5000;

const MODIFIER_TABLE = Object.freeze({
    ctrl: Object.freeze({name: 'Ctrl', keycode: 29, order: 0}),
    control: Object.freeze({name: 'Ctrl', keycode: 29, order: 0}),
    primary: Object.freeze({name: 'Ctrl', keycode: 29, order: 0}),
    shift: Object.freeze({name: 'Shift', keycode: 42, order: 1}),
    alt: Object.freeze({name: 'Alt', keycode: 56, order: 2}),
    mod1: Object.freeze({name: 'Alt', keycode: 56, order: 2}),
    super: Object.freeze({name: 'Super', keycode: 125, order: 3}),
    meta: Object.freeze({name: 'Super', keycode: 125, order: 3}),
    mod4: Object.freeze({name: 'Super', keycode: 125, order: 3}),
});

// Linux evdev keycodes (input-event-codes.h)
const KEY_CODE_TABLE = Object.freeze({
    // Letters (QWERTY row order)
    a: 30, b: 48, c: 46, d: 32, e: 18, f: 33, g: 34, h: 35, i: 23,
    j: 36, k: 37, l: 38, m: 50, n: 49, o: 24, p: 25, q: 16, r: 19,
    s: 31, t: 20, u: 22, v: 47, w: 17, x: 45, y: 21, z: 44,
    // Digits
    '1': 2, '2': 3, '3': 4, '4': 5, '5': 6,
    '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
    // Function keys
    f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64,
    f7: 65, f8: 66, f9: 67, f10: 68, f11: 87, f12: 88,
    // Control & navigation
    escape: 1, esc: 1,
    backspace: 14,
    tab: 15,
    return: 28, enter: 28,
    space: 57,
    home: 102,
    up: 103,
    page_up: 104, pageup: 104,
    left: 105,
    right: 106,
    end: 107,
    down: 108,
    page_down: 109, pagedown: 109,
    insert: 110,
    delete: 111, del: 111,
    // Punctuation
    minus: 12, '-': 12,
    equal: 13, '=': 13,
    bracketleft: 26, '[': 26,
    bracketright: 27, ']': 27,
    semicolon: 39, ';': 39,
    apostrophe: 40, "'": 40,
    grave: 41, '`': 41,
    backslash: 43, '\\': 43,
    comma: 51, ',': 51,
    period: 52, '.': 52,
    slash: 53, '/': 53,
});

const KEY_DISPLAY_TABLE = Object.freeze({
    escape: 'Esc', esc: 'Esc',
    backspace: 'Backspace',
    tab: 'Tab',
    return: 'Enter', enter: 'Enter',
    space: 'Space',
    home: 'Home',
    end: 'End',
    insert: 'Insert',
    delete: 'Delete', del: 'Delete',
    page_up: 'PgUp', pageup: 'PgUp',
    page_down: 'PgDn', pagedown: 'PgDn',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right',
    minus: '-', equal: '=',
    bracketleft: '[', bracketright: ']',
    semicolon: ';', apostrophe: "'", grave: '`',
    backslash: '\\', comma: ',', period: '.', slash: '/',
});

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Escape text safely for Pango markup contexts.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapePangoMarkup(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function truncateText(text, maxLength) {
    const str = String(text ?? '');
    if (!Number.isFinite(maxLength) || maxLength <= 0 || str.length <= maxLength)
        return str;
    if (maxLength <= 1)
        return str.slice(0, maxLength);
    return `${str.slice(0, maxLength - 1)}…`;
}

function formatKeyDisplayName(rawKey) {
    const lower = rawKey.toLowerCase();
    if (KEY_DISPLAY_TABLE[lower])
        return KEY_DISPLAY_TABLE[lower];
    if (/^f([1-9]|1[0-2])$/.test(lower))
        return lower.toUpperCase();
    if (lower.length === 1)
        return lower.toUpperCase();
    return rawKey;
}

/**
 * Parse a `key:` action string into validated modifier and Linux evdev key tokens.
 * Accepts:
 * - `key:<Ctrl+Shift+T>`
 * - `key:Ctrl+Shift+T`
 * - `key:<Control><Shift>t` (GTK accelerator syntax)
 *
 * @param {string} actionId
 * @returns {{ok: true, modifiers: string[], key: string, modifierKeycodes: number[], keycode: number, normalized: string} | {ok: false, reason: string}}
 */
export function parseKeyAction(actionId) {
    if (typeof actionId !== 'string' || !actionId.startsWith('key:'))
        return {ok: false, reason: 'Keyboard action must start with "key:".'};

    if (actionId.length > MAX_KEY_ACTION_LENGTH)
        return {ok: false, reason: `Keyboard action exceeds ${MAX_KEY_ACTION_LENGTH} characters.`};

    if (CONTROL_CHAR_RE.test(actionId))
        return {ok: false, reason: 'Keyboard action contains control characters.'};

    const rawBody = actionId.slice(4).trim();
    if (rawBody.length === 0)
        return {ok: false, reason: 'Keyboard shortcut cannot be empty.'};

    const modMap = new Map();
    let rawKey = '';

    // Case 1: Angle-bracketed plus-separated syntax e.g. <Ctrl+Shift+T>
    if (/^<[^<>]+\+[^<>]+>$/.test(rawBody)) {
        const inner = rawBody.slice(1, -1);
        const parts = inner.split('+').map(part => part.trim()).filter(Boolean);
        if (parts.length < 1 || inner.trim().endsWith('+'))
            return {ok: false, reason: 'Incomplete keyboard shortcut.'};

        rawKey = parts.pop();
        for (const token of parts) {
            const mod = MODIFIER_TABLE[token.toLowerCase()];
            if (!mod)
                return {ok: false, reason: `Unknown modifier: ${token}.`};
            modMap.set(mod.order, mod);
        }
    } else if (rawBody.includes('<')) {
        // Case 2: GTK accelerator syntax e.g. <Control><Shift>t
        let rest = rawBody;
        while (rest.startsWith('<')) {
            const closeIdx = rest.indexOf('>');
            if (closeIdx <= 1)
                return {ok: false, reason: 'Malformed modifier syntax.'};

            const token = rest.slice(1, closeIdx).trim();
            const mod = MODIFIER_TABLE[token.toLowerCase()];
            if (!mod)
                return {ok: false, reason: `Unknown modifier: ${token}.`};

            modMap.set(mod.order, mod);
            rest = rest.slice(closeIdx + 1).trim();
        }
        if (rest.includes('<') || rest.includes('>'))
            return {ok: false, reason: 'Malformed keyboard shortcut syntax.'};
        rawKey = rest;
    } else {
        // Case 3: Bare plus-separated syntax e.g. Ctrl+Shift+T or F5
        if (rawBody.endsWith('+'))
            return {ok: false, reason: 'Incomplete keyboard shortcut.'};
        const parts = rawBody.split('+').map(part => part.trim());
        if (parts.some(part => part.length === 0))
            return {ok: false, reason: 'Incomplete keyboard shortcut.'};

        rawKey = parts.pop();
        for (const token of parts) {
            const mod = MODIFIER_TABLE[token.toLowerCase()];
            if (!mod)
                return {ok: false, reason: `Unknown modifier: ${token}.`};
            modMap.set(mod.order, mod);
        }
    }

    if (!rawKey)
        return {ok: false, reason: 'Keyboard shortcut requires a non-modifier key.'};

    const lowerKey = rawKey.toLowerCase();
    if (MODIFIER_TABLE[lowerKey])
        return {ok: false, reason: 'Keyboard shortcut cannot end with a modifier only.'};

    const keycode = KEY_CODE_TABLE[lowerKey];
    if (!Number.isInteger(keycode))
        return {ok: false, reason: `Unsupported key: ${rawKey}.`};

    const orderedMods = [...modMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(entry => entry[1]);

    const modifiers = orderedMods.map(m => m.name);
    const modifierKeycodes = orderedMods.map(m => m.keycode);
    const keyDisplay = formatKeyDisplayName(rawKey);
    const chord = [...modifiers, keyDisplay].join('+');

    return {
        ok: true,
        modifiers,
        key: keyDisplay,
        modifierKeycodes,
        keycode,
        normalized: `key:<${chord}>`,
    };
}

/**
 * Build a monotonic evdev key event sequence compatible with `onDispatchKeyChord`.
 * Presses modifiers in order, presses and releases the key, then releases modifiers
 * in reverse order.
 *
 * @param {{modifierKeycodes: number[], keycode: number}} parsed
 * @param {number} [startTimeUs=0]
 * @param {number} [stepUs=KEY_STEP_INTERVAL_US]
 * @returns {Array<{timeUs: number, keycode: number, pressed: boolean}>}
 */
export function buildKeyChordSequence(parsed, startTimeUs = 0, stepUs = KEY_STEP_INTERVAL_US) {
    if (!parsed || !Number.isInteger(parsed.keycode))
        return [];

    const modCodes = Array.isArray(parsed.modifierKeycodes) ? parsed.modifierKeycodes : [];
    const baseTime = Number.isFinite(startTimeUs) ? startTimeUs : 0;
    const step = Number.isFinite(stepUs) && stepUs > 0 ? stepUs : KEY_STEP_INTERVAL_US;
    const sequence = [];
    let offset = 0;

    for (const code of modCodes) {
        if (!Number.isInteger(code))
            continue;
        sequence.push({timeUs: baseTime + offset, keycode: code, pressed: true});
        offset += step;
    }

    sequence.push({timeUs: baseTime + offset, keycode: parsed.keycode, pressed: true});
    offset += step;
    sequence.push({timeUs: baseTime + offset, keycode: parsed.keycode, pressed: false});
    offset += step;

    for (let i = modCodes.length - 1; i >= 0; i--) {
        const code = modCodes[i];
        if (!Number.isInteger(code))
            continue;
        sequence.push({timeUs: baseTime + offset, keycode: code, pressed: false});
        offset += step;
    }

    return sequence;
}

/**
 * Validate a `cmd:` action payload.
 * Rejects missing prefix, empty payload, control characters, and oversized strings.
 *
 * @param {string} actionId
 * @returns {{ok: true, command: string} | {ok: false, reason: string}}
 */
export function parseCommandAction(actionId) {
    if (typeof actionId !== 'string' || !actionId.startsWith('cmd:'))
        return {ok: false, reason: 'Command action must start with "cmd:".'};

    if (actionId.length > MAX_COMMAND_ACTION_LENGTH)
        return {ok: false, reason: `Command action exceeds ${MAX_COMMAND_ACTION_LENGTH} characters.`};

    if (CONTROL_CHAR_RE.test(actionId))
        return {ok: false, reason: 'Command action contains control characters.'};

    const command = actionId.slice(4).trim();
    if (command.length === 0)
        return {ok: false, reason: 'Command cannot be empty.'};

    return {ok: true, command};
}

/**
 * Format a clean, Pango-escaped, length-capped HUD label for `key:` or `cmd:` actions.
 *
 * @param {string} actionId
 * @param {{maxLength?: number, shortMaxLength?: number}} [options]
 * @returns {{label: string, shortLabel: string}}
 */
export function formatCustomActionLabel(actionId, {maxLength = 28, shortMaxLength = 8} = {}) {
    if (typeof actionId !== 'string' || actionId.length === 0)
        return {label: '', shortLabel: ''};

    if (actionId.startsWith('key:')) {
        const parsed = parseKeyAction(actionId);
        const rawLabel = parsed.ok
            ? [...parsed.modifiers, parsed.key].join('+')
            : actionId.slice(4).trim() || 'Shortcut';
        const rawShort = parsed.ok ? parsed.key : rawLabel;
        return {
            label: escapePangoMarkup(truncateText(rawLabel, maxLength)),
            shortLabel: escapePangoMarkup(truncateText(rawShort, shortMaxLength)),
        };
    }

    if (actionId.startsWith('cmd:')) {
        const parsed = parseCommandAction(actionId);
        const rawLabel = parsed.ok ? parsed.command : (actionId.slice(4).trim() || 'Command');
        const firstToken = rawLabel.split(/\s+/)[0] || rawLabel;
        const baseName = firstToken.split('/').pop() || firstToken;
        return {
            label: escapePangoMarkup(truncateText(rawLabel, maxLength)),
            shortLabel: escapePangoMarkup(truncateText(baseName, shortMaxLength)),
        };
    }

    return {
        label: escapePangoMarkup(truncateText(actionId, maxLength)),
        shortLabel: escapePangoMarkup(truncateText(actionId, shortMaxLength)),
    };
}
