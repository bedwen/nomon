/**
 * logic/artUrlLogic.js
 *
 * Single responsibility: pure, GNOME/Clutter-free MPRIS artwork URL
 * classification and CSS url() sanitization helpers.
 */

/**
 * Classifies an MPRIS artUrl into 'file', 'remote', or 'unsupported'.
 */
export function classifyArtUrl(artUrl) {
    if (typeof artUrl !== 'string')
        return 'unsupported';

    const trimmed = artUrl.trim();
    if (!trimmed || /[\r\n]/.test(trimmed))
        return 'unsupported';

    if (trimmed.startsWith('file://'))
        return 'file';

    if (trimmed.startsWith('https://') || trimmed.startsWith('http://'))
        return 'remote';

    return 'unsupported';
}

/**
 * Escapes characters that could break a CSS url('...') declaration.
 */
export function sanitizeCssUrl(uri) {
    return String(uri ?? '')
        .trim()
        .replace(/[\r\n]/g, '')
        .replace(/'/g, '%27')
        .replace(/\)/g, '%29');
}
