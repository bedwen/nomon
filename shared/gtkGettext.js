/**
 * shared/gtkGettext.js
 *
 * Zero-dependency GTK 4 / GJS gettext initialization and locale directory
 * resolution helper for Nomon desktop applications (`tools/manager.js`,
 * `tools/focus.js`).
 *
 * Invariants:
 * - Uses only GJS built-in `gettext` and `gi://GLib` APIs.
 * - Zero synchronous Gio/GLib filesystem probing (`query_exists`, `file_test`, etc.).
 * - Safe graceful fallback to identity English strings when no catalog is loaded.
 */

import Gettext from 'gettext';
import GLib from 'gi://GLib';

const VALID_DOMAIN_RE = /^[A-Za-z0-9._-]+$/;
const identityT = s => String(s ?? '');
const identityTn = (singular, plural, count) => (count === 1 ? String(singular ?? '') : String(plural ?? ''));
const identityTp = (_context, text) => String(text ?? '');

/**
 * Normalizes a translator argument (undefined, function, or `{t, tn, tp}` bundle)
 * into a complete `{t, tn, tp}` translator bundle.
 *
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function} | null | undefined} translator
 * @returns {{
 *   t: (text: string) => string,
 *   tn: (singular: string, plural: string, count: number) => string,
 *   tp: (context: string, text: string) => string,
 * }}
 */
export function normalizeTranslator(translator) {
    if (typeof translator === 'function') {
        return {
            t: translator,
            tn: (singular, plural, count) => translator(count === 1 ? singular : plural),
            tp: (_context, text) => translator(text),
        };
    }

    if (translator && typeof translator === 'object') {
        const t = typeof translator.t === 'function' ? translator.t : identityT;
        const tn = typeof translator.tn === 'function'
            ? translator.tn
            : (singular, plural, count) => t(count === 1 ? singular : plural);
        const tp = typeof translator.tp === 'function'
            ? translator.tp
            : (_context, text) => t(text);
        return {t, tn, tp};
    }

    return {
        t: identityT,
        tn: identityTn,
        tp: identityTp,
    };
}

/**
 * Derives a repository root path from a `file://` module URL (e.g. `tools/manager.js`).
 * Uses `GLib.filename_from_uri` without `Gio.File.new_for_uri`.
 *
 * @param {string|null|undefined} moduleUrl
 * @param {number} [levelsUp=2]
 * @returns {string|null}
 */
export function resolveRootDirFromModuleUrl(moduleUrl, levelsUp = 2) {
    if (typeof moduleUrl !== 'string' || !moduleUrl.startsWith('file://'))
        return null;

    let path = null;
    try {
        const [decoded] = GLib.filename_from_uri(moduleUrl);
        path = decoded || null;
    } catch {
        try {
            path = decodeURIComponent(moduleUrl.slice('file://'.length));
        } catch {
            path = null;
        }
    }

    if (!path)
        return null;

    let current = path;
    for (let i = 0; i < levelsUp; i++) {
        const parent = GLib.path_get_dirname(current);
        if (!parent || parent === current)
            break;
        current = parent;
    }
    return current || null;
}

/**
 * Builds an ordered, deduplicated list of candidate gettext locale directories
 * supporting explicit overrides, `NOMON_LOCALE_DIR`, repo `dist/locale`,
 * XDG user local (`~/.local/share/locale`), and `/usr/share/locale`.
 *
 * @param {object} [options]
 * @param {string|null} [options.localeDir=null]
 * @param {string|null} [options.rootDir=null]
 * @param {string|null} [options.moduleUrl=null]
 * @param {string|null} [options.envLocaleDir=undefined]
 * @param {string|null} [options.userDataDir=undefined]
 * @param {string|null} [options.systemLocaleDir='/usr/share/locale']
 * @returns {string[]}
 */
export function resolveLocaleDirCandidates({
    localeDir = null,
    rootDir = null,
    moduleUrl = null,
    envLocaleDir = undefined,
    userDataDir = undefined,
    systemLocaleDir = '/usr/share/locale',
} = {}) {
    const candidates = [];
    const seen = new Set();

    const pushCandidate = raw => {
        if (typeof raw !== 'string')
            return;
        const trimmed = raw.trim();
        if (!trimmed)
            return;
        const normalized = trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
        if (!seen.has(normalized)) {
            seen.add(normalized);
            candidates.push(normalized);
        }
    };

    pushCandidate(localeDir);

    const resolvedEnvDir = envLocaleDir !== undefined
        ? envLocaleDir
        : (() => {
            try {
                return GLib.getenv('NOMON_LOCALE_DIR');
            } catch {
                return null;
            }
        })();
    pushCandidate(resolvedEnvDir);

    const effectiveRoot = (typeof rootDir === 'string' && rootDir.trim())
        ? rootDir.trim()
        : resolveRootDirFromModuleUrl(moduleUrl, 2);

    if (effectiveRoot)
        pushCandidate(GLib.build_filenamev([effectiveRoot, 'dist', 'locale']));

    const resolvedUserDataDir = userDataDir !== undefined
        ? userDataDir
        : (() => {
            try {
                return GLib.get_user_data_dir();
            } catch {
                return null;
            }
        })();
    if (typeof resolvedUserDataDir === 'string' && resolvedUserDataDir.trim())
        pushCandidate(GLib.build_filenamev([resolvedUserDataDir.trim(), 'locale']));

    pushCandidate(systemLocaleDir);

    return candidates;
}

/**
 * Initializes GNU gettext for a GTK 4 / GJS desktop application domain.
 *
 * Probes candidate locale directories via `bindtextdomain` + `dgettext(domain, '')`
 * (GNU gettext returns the non-empty PO header when a compiled `.mo` catalog is
 * active for the current locale), avoiding any synchronous Gio/GLib filesystem I/O.
 *
 * @param {object} options
 * @param {string} options.domain
 * @param {string|null} [options.rootDir=null]
 * @param {string|null} [options.moduleUrl=null]
 * @param {string|null} [options.localeDir=null]
 * @param {string|null} [options.envLocaleDir=undefined]
 * @param {string|null} [options.userDataDir=undefined]
 * @param {string|null} [options.systemLocaleDir='/usr/share/locale']
 * @param {boolean} [options.setDefaultDomain=true]
 * @param {object} [options.gettextModule=Gettext]
 * @returns {{
 *   domain: string,
 *   localeDir: string|null,
 *   bound: boolean,
 *   catalogLoaded: boolean,
 *   t: (text: string) => string,
 *   tn: (singular: string, plural: string, count: number) => string,
 *   tp: (context: string, text: string) => string,
 *   gettext: (text: string) => string,
 *   ngettext: (singular: string, plural: string, count: number) => string,
 *   pgettext: (context: string, text: string) => string,
 * }}
 */
export function initGtkGettext({
    domain,
    rootDir = null,
    moduleUrl = null,
    localeDir = null,
    envLocaleDir = undefined,
    userDataDir = undefined,
    systemLocaleDir = '/usr/share/locale',
    setDefaultDomain = true,
    gettextModule = Gettext,
} = {}) {
    const safeDomain = typeof domain === 'string' && VALID_DOMAIN_RE.test(domain.trim())
        ? domain.trim()
        : '';

    if (!safeDomain || !gettextModule || typeof gettextModule.bindtextdomain !== 'function') {
        return {
            domain: safeDomain,
            localeDir: null,
            bound: false,
            catalogLoaded: false,
            t: identityT,
            tn: identityTn,
            tp: identityTp,
            gettext: identityT,
            ngettext: identityTn,
            pgettext: identityTp,
        };
    }

    try {
        if (typeof gettextModule.setlocale === 'function') {
            const allCategory = gettextModule.LocaleCategory?.ALL ?? 6;
            gettextModule.setlocale(allCategory, '');
        }
    } catch {
        // Ignore locale initialization errors in minimal environments
    }

    const candidates = resolveLocaleDirCandidates({
        localeDir,
        rootDir,
        moduleUrl,
        envLocaleDir,
        userDataDir,
        systemLocaleDir,
    });

    let chosenDir = null;
    let catalogLoaded = false;

    const headerProbeMsgid = '';
    for (const dir of candidates) {
        try {
            gettextModule.bindtextdomain(safeDomain, dir);
            const header = typeof gettextModule.dgettext === 'function'
                ? gettextModule.dgettext(safeDomain, headerProbeMsgid)
                : '';
            if (typeof header === 'string' && header.length > 0) {
                chosenDir = dir;
                catalogLoaded = true;
                break;
            }
        } catch {
            // Try next candidate directory
        }
    }

    let bound = catalogLoaded;
    if (!catalogLoaded && candidates.length > 0) {
        chosenDir = candidates[0];
        try {
            gettextModule.bindtextdomain(safeDomain, chosenDir);
            bound = true;
        } catch {
            bound = false;
        }
    }

    if (bound && setDefaultDomain && typeof gettextModule.textdomain === 'function') {
        try {
            gettextModule.textdomain(safeDomain);
        } catch {
            // Ignore textdomain errors
        }
    }

    const t = text => {
        if (typeof text !== 'string' || text.length === 0)
            return identityT(text);
        try {
            if (typeof gettextModule.dgettext === 'function') {
                const translated = gettextModule.dgettext(safeDomain, text);
                return typeof translated === 'string' && translated.length > 0 ? translated : text;
            }
        } catch {
            // Fall through to English source string
        }
        return text;
    };

    const tn = (singular, plural, count) => {
        const n = Number.isFinite(count) ? Math.trunc(count) : 0;
        try {
            if (typeof gettextModule.dngettext === 'function') {
                const translated = gettextModule.dngettext(safeDomain, singular, plural, n);
                if (typeof translated === 'string' && translated.length > 0)
                    return translated;
            }
        } catch {
            // Fall through to identity plural split
        }
        return identityTn(singular, plural, n);
    };

    const tp = (context, text) => {
        if (typeof text !== 'string' || text.length === 0)
            return identityT(text);
        try {
            if (typeof gettextModule.dpgettext === 'function') {
                const translated = gettextModule.dpgettext(safeDomain, context, text);
                return typeof translated === 'string' && translated.length > 0 ? translated : text;
            }
        } catch {
            // Fall through to English source string
        }
        return text;
    };

    return {
        domain: safeDomain,
        localeDir: chosenDir,
        bound,
        catalogLoaded,
        t,
        tn,
        tp,
        gettext: t,
        ngettext: tn,
        pgettext: tp,
    };
}
