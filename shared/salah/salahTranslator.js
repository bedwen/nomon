/**
 * shared/salah/salahTranslator.js
 *
 * Pure translator normalization helper supporting both a single `t` function
 * and structured `{t, tn, tp}` (`gettext`, `ngettext`, `pgettext`) bundles.
 * Zero GI, UI, or GNOME Shell imports.
 */

const identityT = s => s;
const identityTn = (singular, plural, count) => (count === 1 ? singular : plural);
const identityTp = (_context, text) => text;

/**
 * Normalizes a translator argument into a `{t, tn, tp}` bundle.
 *
 * Accepts:
 * - `undefined` / `null` -> English identity fallbacks
 * - `(text: string) => string` -> uses `t` for `t`, `tn` (English `count === 1` split), and `tp`
 * - `{t?, tn?, tp?}` -> uses supplied functions with graceful fallbacks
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
