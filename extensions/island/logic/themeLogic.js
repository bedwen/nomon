/**
 * logic/themeLogic.js
 *
 * Single responsibility: pure theme state resolution for Nomon Island
 * (GNOME Light mode and High Contrast accessibility theme classes, zero
 * GNOME/Clutter imports).
 */

export const ISLAND_THEME_CLASSES = Object.freeze({
    LIGHT: 'nomon-island-theme-light',
    HIGH_CONTRAST: 'nomon-island-theme-high-contrast',
});

/**
 * Resolves the active Island theme state from GNOME desktop color-scheme and
 * accessibility high-contrast preferences.
 *
 * @param {object} [params]
 * @param {string|number|null} [params.colorScheme='default']
 *   GSettings `org.gnome.desktop.interface` `color-scheme` string
 *   ('default' | 'prefer-dark' | 'prefer-light') or numeric St.SystemColorScheme.
 * @param {boolean} [params.highContrast=false]
 *   GSettings `org.gnome.desktop.a11y.interface` `high-contrast` boolean.
 * @param {number|null} [params.preferLightEnum=null]
 *   Optional numeric enum value for St.SystemColorScheme.PREFER_LIGHT.
 * @returns {{isLight: boolean, isHighContrast: boolean, classes: string[]}}
 */
export function resolveIslandThemeState({
    colorScheme = 'default',
    highContrast = false,
    preferLightEnum = null,
} = {}) {
    let isLight = false;
    if (typeof colorScheme === 'string') {
        isLight = colorScheme.trim().toLowerCase() === 'prefer-light';
    } else if (preferLightEnum !== null && preferLightEnum !== undefined) {
        isLight = colorScheme === preferLightEnum;
    }

    const isHighContrast = Boolean(highContrast);
    const classes = [];
    if (isLight)
        classes.push(ISLAND_THEME_CLASSES.LIGHT);
    if (isHighContrast)
        classes.push(ISLAND_THEME_CLASSES.HIGH_CONTRAST);

    return {isLight, isHighContrast, classes};
}
