/**
 * tools/manager/logic/shortcutsModel.js
 *
 * Pure, GI-free domain logic for Nomon Manager keyboard shortcut overview:
 * - Classifying GSettings type="as" keys as keyboard shortcuts vs plain string lists
 * - Normalizing accelerator strings (modifier aliases, canonical ordering, key casing)
 * - Formatting human-readable shortcut labels
 * - Grouping Nomon Manager and installed @nomon.local extension shortcuts
 * - Detecting conflicting bindings across installed extensions
 */

export const MANAGER_SHORTCUTS = Object.freeze([
    Object.freeze({
        key: 'manager-refresh',
        label: 'Refresh extensions',
        description: 'Reload repository and live extension status.',
        bindings: Object.freeze(['<Control>r', 'F5']),
    }),
    Object.freeze({
        key: 'manager-shortcuts',
        label: 'Keyboard shortcuts',
        description: 'Open this keyboard shortcuts overview dialog.',
        bindings: Object.freeze(['<Control>question', 'F1']),
    }),
    Object.freeze({
        key: 'manager-back',
        label: 'Navigate back',
        description: 'Return to the extension list in compact layout.',
        bindings: Object.freeze(['Escape', '<Alt>Left']),
    }),
    Object.freeze({
        key: 'manager-close',
        label: 'Close window',
        description: 'Close the Nomon Manager window.',
        bindings: Object.freeze(['<Control>q', '<Control>w']),
    }),
]);

const MODIFIER_ALIASES = Object.freeze({
    control: 'Control',
    ctrl: 'Control',
    primary: 'Control',
    super: 'Super',
    mod4: 'Super',
    alt: 'Alt',
    mod1: 'Alt',
    shift: 'Shift',
    meta: 'Meta',
    hyper: 'Hyper',
    mod2: 'Mod2',
    mod3: 'Mod3',
    mod5: 'Mod5',
});

const MODIFIER_ORDER = Object.freeze([
    'Super',
    'Control',
    'Alt',
    'Shift',
    'Meta',
    'Hyper',
    'Mod2',
    'Mod3',
    'Mod5',
]);

const MODIFIER_DISPLAY = Object.freeze({
    Control: 'Ctrl',
    Super: 'Super',
    Alt: 'Alt',
    Shift: 'Shift',
    Meta: 'Meta',
    Hyper: 'Hyper',
});

const CANONICAL_KEYSYMS = Object.freeze({
    return: 'Return',
    enter: 'Return',
    kp_enter: 'KP_Enter',
    escape: 'Escape',
    esc: 'Escape',
    space: 'space',
    tab: 'Tab',
    iso_left_tab: 'ISO_Left_Tab',
    backspace: 'BackSpace',
    delete: 'Delete',
    insert: 'Insert',
    home: 'Home',
    end: 'End',
    page_up: 'Page_Up',
    page_down: 'Page_Down',
    prior: 'Page_Up',
    next: 'Page_Down',
    left: 'Left',
    right: 'Right',
    up: 'Up',
    down: 'Down',
    print: 'Print',
    question: 'question',
    slash: 'slash',
    backslash: 'backslash',
    minus: 'minus',
    plus: 'plus',
    equal: 'equal',
    comma: 'comma',
    period: 'period',
    semicolon: 'semicolon',
    grave: 'grave',
    bracketleft: 'bracketleft',
    bracketright: 'bracketright',
});

const KEY_DISPLAY_LABELS = Object.freeze({
    Return: 'Enter',
    KP_Enter: 'Enter',
    Escape: 'Esc',
    space: 'Space',
    BackSpace: 'Backspace',
    Page_Up: 'PgUp',
    Page_Down: 'PgDn',
    ISO_Left_Tab: 'Tab',
    question: '?',
    slash: '/',
    backslash: '\\',
    minus: '-',
    plus: '+',
    equal: '=',
    comma: ',',
    period: '.',
    semicolon: ';',
    grave: '`',
    bracketleft: '[',
    bracketright: ']',
});

const STANDALONE_KEY_PATTERN = /^(?:F(?:[1-9]|1[0-9]|2[0-4])|Escape|Print|Pause|Scroll_Lock|Sys_Req|XF86[A-Za-z0-9_]+)$/i;
const SHORTCUT_KEY_NAME_PATTERN = /(?:^|[-_])(shortcut|keybinding|accel)s?$/i;

/**
 * Normalizes a single keysym token into a canonical form.
 *
 * @param {string} rawKey
 * @returns {string|null}
 */
function normalizeKeyToken(rawKey) {
    if (typeof rawKey !== 'string')
        return null;

    const trimmed = rawKey.trim();
    if (!trimmed || /\s/.test(trimmed) || trimmed.includes('<') || trimmed.includes('>'))
        return null;

    const lower = trimmed.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(CANONICAL_KEYSYMS, lower))
        return CANONICAL_KEYSYMS[lower];

    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(trimmed))
        return `F${trimmed.slice(1)}`;

    if (/^[a-z]$/i.test(trimmed))
        return lower;

    if (/^[0-9]$/.test(trimmed))
        return trimmed;

    if (/^xf86[a-z0-9_]+$/i.test(trimmed))
        return `XF86${trimmed.slice(4)}`;

    if (/^[A-Za-z][A-Za-z0-9_]*$/.test(trimmed))
        return trimmed;

    return null;
}

/**
 * Normalizes a GTK / GSettings accelerator string (e.g. `<Primary><Alt>F`)
 * into a canonical representation and human-readable display label.
 *
 * Returns `null` for empty, disabled, or malformed accelerator strings.
 *
 * @param {string|null|undefined} accel
 * @returns {{raw: string, canonical: string, display: string, modifiers: string[], key: string}|null}
 */
export function normalizeAccelerator(accel) {
    if (typeof accel !== 'string')
        return null;

    const trimmed = accel.trim();
    if (!trimmed || trimmed.toLowerCase() === 'disabled')
        return null;

    const modifiers = [];
    const seen = new Set();
    let rest = trimmed;
    const modRegex = /^<([^<>]+)>/;

    while (rest.startsWith('<')) {
        const match = modRegex.exec(rest);
        if (!match)
            return null;

        const rawMod = match[1].trim().toLowerCase();
        rest = rest.slice(match[0].length);

        if (rawMod === 'release')
            continue;

        const canonicalMod = MODIFIER_ALIASES[rawMod];
        if (!canonicalMod)
            return null;

        if (!seen.has(canonicalMod)) {
            seen.add(canonicalMod);
            modifiers.push(canonicalMod);
        }
    }

    const key = normalizeKeyToken(rest);
    if (!key)
        return null;

    // Without modifiers, only recognized standalone shortcut keys (F1-F24, Escape, XF86*, etc.) are valid
    if (modifiers.length === 0 && !STANDALONE_KEY_PATTERN.test(key))
        return null;

    modifiers.sort((a, b) => {
        const idxA = MODIFIER_ORDER.indexOf(a);
        const idxB = MODIFIER_ORDER.indexOf(b);
        if (idxA !== idxB)
            return idxA - idxB;
        return a.localeCompare(b, 'en');
    });

    const canonical = `${modifiers.map(m => `<${m}>`).join('')}${key}`;
    const displayKey = Object.prototype.hasOwnProperty.call(KEY_DISPLAY_LABELS, key)
        ? KEY_DISPLAY_LABELS[key]
        : (key.length === 1 ? key.toUpperCase() : key);
    const displayParts = [
        ...modifiers.map(m => MODIFIER_DISPLAY[m] ?? m),
        displayKey,
    ];

    return {
        raw: trimmed,
        canonical,
        display: displayParts.join('+'),
        modifiers,
        key,
    };
}

/**
 * Formats an accelerator string into a concise human-readable label (e.g. `Super+Alt+F`).
 * Falls back to the trimmed raw string when not a recognized accelerator.
 *
 * @param {string|null|undefined} accel
 * @returns {string}
 */
export function formatAcceleratorLabel(accel) {
    const normalized = normalizeAccelerator(accel);
    if (normalized)
        return normalized.display;
    return typeof accel === 'string' ? accel.trim() : '';
}

/**
 * Returns true if the given string looks like a valid keyboard accelerator.
 *
 * @param {any} value
 * @returns {boolean}
 */
export function isAcceleratorString(value) {
    return normalizeAccelerator(value) !== null;
}

/**
 * Determines whether a GSettings schema key represents a keyboard shortcut binding list.
 * Inspects both the schema default value and current value so cleared shortcuts (`[]`)
 * are still recognized while non-shortcut `type="as"` lists (e.g. `pill-items`,
 * `ignored-wm-classes`, `floating-app-classes`, `grid-actions`) are excluded.
 *
 * @param {string} keyName
 * @param {object} [options]
 * @param {string} [options.valueType='as']
 * @param {any} [options.defaultValue=null]
 * @param {any} [options.currentValue=null]
 * @returns {boolean}
 */
export function isShortcutSchemaKey(
    keyName,
    {valueType = 'as', defaultValue = null, currentValue = null} = {}
) {
    if (typeof keyName !== 'string' || !keyName.trim())
        return false;

    if (valueType !== 'as')
        return false;

    if (Array.isArray(defaultValue) && defaultValue.some(item => isAcceleratorString(item)))
        return true;

    if (Array.isArray(currentValue) && currentValue.some(item => isAcceleratorString(item)))
        return true;

    return SHORTCUT_KEY_NAME_PATTERN.test(keyName.trim());
}

/**
 * Converts a kebab-case or snake_case GSettings key name into a readable title
 * when schema summary metadata is absent.
 *
 * @param {string} keyName
 * @returns {string}
 */
export function humanizeShortcutKey(keyName) {
    if (typeof keyName !== 'string')
        return '';

    return keyName
        .trim()
        .split(/[-_]+/)
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

/**
 * Normalizes a list of raw binding strings into deduplicated normalized binding descriptors.
 *
 * @param {string[]|null|undefined} rawBindings
 * @returns {Array<{raw: string, canonical: string, display: string, modifiers: string[], key: string}>}
 */
function normalizeBindingsList(rawBindings) {
    if (!Array.isArray(rawBindings))
        return [];

    const seen = new Set();
    const result = [];
    for (const raw of rawBindings) {
        const parsed = normalizeAccelerator(raw);
        if (!parsed || seen.has(parsed.canonical))
            continue;
        seen.add(parsed.canonical);
        result.push(parsed);
    }
    return result;
}

/**
 * Builds the grouped shortcut overview model and detects conflicts across
 * installed Nomon extensions.
 *
 * @param {object} [params]
 * @param {Array<{key: string, label: string, description?: string, bindings: string[]}>} [params.managerShortcuts]
 * @param {Array<{
 *   uuid: string,
 *   displayName?: string,
 *   schemaId?: string|null,
 *   hasPrefs?: boolean,
 *   shortcuts: Array<{key: string, summary?: string, description?: string, bindings: string[]}>
 * }>} [params.extensionEntries]
 * @returns {{
 *   groups: Array<object>,
 *   conflicts: Array<{canonical: string, display: string, entries: Array<object>}>,
 *   conflictCount: number,
 *   totalShortcuts: number,
 * }}
 */
export function buildShortcutOverview({
    managerShortcuts = MANAGER_SHORTCUTS,
    extensionEntries = [],
} = {}) {
    const groups = [];
    let totalShortcuts = 0;

    // 1. Manager local window shortcuts
    const managerItems = [];
    if (Array.isArray(managerShortcuts)) {
        for (const item of managerShortcuts) {
            if (!item || typeof item !== 'object')
                continue;
            const normalizedBindings = normalizeBindingsList(item.bindings);
            managerItems.push({
                id: `manager:${item.key ?? managerItems.length}`,
                ownerId: 'manager',
                ownerTitle: 'Nomon Manager',
                uuid: null,
                key: item.key ?? '',
                label: item.label || humanizeShortcutKey(item.key ?? ''),
                description: item.description ?? '',
                rawBindings: Array.isArray(item.bindings) ? [...item.bindings] : [],
                normalizedBindings,
                isUnassigned: normalizedBindings.length === 0,
                hasConflict: false,
                conflictPeers: [],
            });
            totalShortcuts += 1;
        }
    }

    groups.push({
        id: 'manager',
        title: 'Nomon Manager',
        uuid: null,
        schemaId: null,
        isManager: true,
        hasPrefs: false,
        items: managerItems,
    });

    // 2. Installed extension global shortcuts + conflict index
    const bindingOwners = new Map();
    const sortedExtensions = Array.isArray(extensionEntries)
        ? [...extensionEntries].filter(e => e && typeof e === 'object' && typeof e.uuid === 'string')
            .sort((a, b) => {
                const nameA = (a.displayName || a.uuid).toLowerCase();
                const nameB = (b.displayName || b.uuid).toLowerCase();
                const cmp = nameA.localeCompare(nameB, 'en');
                return cmp !== 0 ? cmp : a.uuid.localeCompare(b.uuid, 'en');
            })
        : [];

    for (const ext of sortedExtensions) {
        const ownerTitle = (typeof ext.displayName === 'string' && ext.displayName.trim())
            ? ext.displayName.trim()
            : ext.uuid;
        const rawShortcuts = Array.isArray(ext.shortcuts) ? ext.shortcuts : [];
        if (rawShortcuts.length === 0)
            continue;

        const items = [];
        for (const sc of rawShortcuts) {
            if (!sc || typeof sc !== 'object' || typeof sc.key !== 'string')
                continue;
            const label = (typeof sc.summary === 'string' && sc.summary.trim())
                ? sc.summary.trim()
                : humanizeShortcutKey(sc.key);
            const description = typeof sc.description === 'string' ? sc.description.trim() : '';
            const normalizedBindings = normalizeBindingsList(sc.bindings);

            const entry = {
                id: `${ext.uuid}:${sc.key}`,
                ownerId: ext.uuid,
                ownerTitle,
                uuid: ext.uuid,
                schemaId: ext.schemaId ?? null,
                hasPrefs: Boolean(ext.hasPrefs),
                key: sc.key,
                label,
                description,
                rawBindings: Array.isArray(sc.bindings) ? [...sc.bindings] : [],
                normalizedBindings,
                isUnassigned: normalizedBindings.length === 0,
                hasConflict: false,
                conflictPeers: [],
            };

            items.push(entry);
            totalShortcuts += 1;

            for (const binding of normalizedBindings) {
                let bucket = bindingOwners.get(binding.canonical);
                if (!bucket) {
                    bucket = {
                        canonical: binding.canonical,
                        display: binding.display,
                        entries: [],
                    };
                    bindingOwners.set(binding.canonical, bucket);
                }
                bucket.entries.push(entry);
            }
        }

        if (items.length > 0) {
            groups.push({
                id: ext.uuid,
                title: ownerTitle,
                uuid: ext.uuid,
                schemaId: ext.schemaId ?? null,
                isManager: false,
                hasPrefs: Boolean(ext.hasPrefs),
                items,
            });
        }
    }

    // 3. Collect conflicts (any canonical binding claimed by 2+ extension shortcut entries)
    const conflicts = [];
    for (const bucket of bindingOwners.values()) {
        if (bucket.entries.length < 2)
            continue;

        for (const entry of bucket.entries) {
            entry.hasConflict = true;
            for (const peer of bucket.entries) {
                if (peer === entry)
                    continue;
                if (!entry.conflictPeers.some(p => p.id === peer.id && p.canonical === bucket.canonical)) {
                    entry.conflictPeers.push({
                        id: peer.id,
                        uuid: peer.uuid,
                        ownerTitle: peer.ownerTitle,
                        key: peer.key,
                        label: peer.label,
                        canonical: bucket.canonical,
                        display: bucket.display,
                    });
                }
            }
        }

        conflicts.push({
            canonical: bucket.canonical,
            display: bucket.display,
            entries: bucket.entries.map(e => ({
                id: e.id,
                uuid: e.uuid,
                ownerTitle: e.ownerTitle,
                key: e.key,
                label: e.label,
                hasPrefs: e.hasPrefs,
            })),
        });
    }

    conflicts.sort((a, b) => a.display.localeCompare(b.display, 'en'));

    return {
        groups,
        conflicts,
        conflictCount: conflicts.length,
        totalShortcuts,
    };
}
