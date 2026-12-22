/**
 * extensions/clip/logic/privacyFilter.js
 *
 * Pure privacy, password-manager detection, byte-size safety, and terminal
 * window classification rules for Nomon Clip. Zero GI/Shell dependencies.
 */

export const SENSITIVE_MIME_TYPES = Object.freeze([
    'x-kde-passwordmanagerhint',
    'application/x-keepass',
    'x-special/gnome-password',
]);

export const DEFAULT_IGNORED_WM_CLASSES = Object.freeze([
    'org.keepassxc.KeePassXC',
    'keepassxc',
    'Bitwarden',
    'bitwarden',
    '1Password',
    '1password',
    'org.gnome.World.Secrets',
    'secrets',
    'enpass',
    'lastpass',
]);

export const TERMINAL_WM_CLASSES = Object.freeze([
    'ptyxis',
    'gnome-terminal',
    'org.gnome.terminal',
    'kgx',
    'org.gnome.Console',
    'alacritty',
    'kitty',
    'wezterm',
    'foot',
    'tilix',
    'konsole',
    'terminator',
    'xterm',
    'ghostty',
]);

/**
 * Returns true if the MIME type list contains any password-manager hint.
 *
 * @param {string[]|null|undefined} mimeTypes
 * @returns {boolean}
 */
export function isSensitiveMimeList(mimeTypes) {
    if (!Array.isArray(mimeTypes) || mimeTypes.length === 0)
        return false;

    for (const mime of mimeTypes) {
        if (typeof mime !== 'string')
            continue;
        const lower = mime.trim().toLowerCase();
        if (SENSITIVE_MIME_TYPES.includes(lower))
            return true;
    }
    return false;
}

/**
 * Checks whether a window's WM_CLASS matches any ignored password-manager or
 * privacy-excluded application (case-insensitive exact or substring match).
 *
 * @param {string|null|undefined} wmClass
 * @param {string[]|null|undefined} [ignoredList=DEFAULT_IGNORED_WM_CLASSES]
 * @returns {boolean}
 */
export function isIgnoredWmClass(wmClass, ignoredList = DEFAULT_IGNORED_WM_CLASSES) {
    if (typeof wmClass !== 'string' || !wmClass.trim())
        return false;
    if (!Array.isArray(ignoredList) || ignoredList.length === 0)
        return false;

    const normalized = wmClass.trim().toLowerCase();
    for (const entry of ignoredList) {
        if (typeof entry !== 'string')
            continue;
        const token = entry.trim().toLowerCase();
        if (!token)
            continue;
        if (normalized === token || normalized.includes(token))
            return true;
    }
    return false;
}

/**
 * Detects common terminal emulator WM_CLASS values so optional auto-paste
 * uses `Ctrl+Shift+V` instead of `Ctrl+V`.
 *
 * @param {string|null|undefined} wmClass
 * @returns {boolean}
 */
export function isTerminalWmClass(wmClass) {
    if (typeof wmClass !== 'string' || !wmClass.trim())
        return false;
    const lower = wmClass.trim().toLowerCase();
    return TERMINAL_WM_CLASSES.some(t => lower === t.toLowerCase() || lower.includes(t.toLowerCase()));
}

export const PREFERRED_TEXT_MIME_TYPES = Object.freeze([
    'text/plain;charset=utf-8',
    'UTF8_STRING',
    'text/plain',
]);

/**
 * Selects prioritized UTF-8 text MIME candidates for bounded Meta.Selection
 * transfer. When advertised `mimeTypes` are known, preserves priority order
 * among advertised candidates; when empty/unknown, tries UTF-8 defaults.
 *
 * @param {string[]|null|undefined} mimeTypes
 * @returns {string[]}
 */
export function selectTextMimeCandidates(mimeTypes = []) {
    if (!Array.isArray(mimeTypes) || mimeTypes.length === 0)
        return ['text/plain;charset=utf-8', 'UTF8_STRING'];

    const advertised = new Map();
    for (const mime of mimeTypes) {
        if (typeof mime === 'string' && mime.trim())
            advertised.set(mime.trim().toLowerCase(), mime.trim());
    }

    const selected = [];
    for (const preferred of PREFERRED_TEXT_MIME_TYPES) {
        const match = advertised.get(preferred.toLowerCase());
        if (match)
            selected.push(match);
    }

    return selected;
}

/**
 * Single source of truth determining whether a clipboard event must be skipped.
 *
 * @param {object} params
 * @param {boolean} [params.incognito=false]
 * @param {boolean} [params.ignorePasswordManagers=true]
 * @param {string[]} [params.mimeTypes=[]]
 * @param {string|null} [params.wmClass=null]
 * @param {string[]} [params.ignoredWmClasses=DEFAULT_IGNORED_WM_CLASSES]
 * @param {number} [params.byteSize=0]
 * @param {number} [params.maxBytes=Infinity]
 * @returns {boolean}
 */
export function shouldIgnoreCapture({
    incognito = false,
    ignorePasswordManagers = true,
    mimeTypes = [],
    wmClass = null,
    ignoredWmClasses = DEFAULT_IGNORED_WM_CLASSES,
    byteSize = 0,
    maxBytes = Infinity,
} = {}) {
    if (incognito)
        return true;

    if (ignorePasswordManagers) {
        if (isSensitiveMimeList(mimeTypes))
            return true;
        if (isIgnoredWmClass(wmClass, ignoredWmClasses))
            return true;
    }

    if (Number.isFinite(byteSize) && byteSize <= 0)
        return true;

    if (Number.isFinite(maxBytes) && maxBytes > 0 && byteSize > maxBytes)
        return true;

    return false;
}
