/**
 * shared/designTokens.js
 *
 * Zero-dependency design tokens mirroring DESIGN.md for use in JavaScript
 * across all Nomon extensions (bundled automatically into lib/shared/).
 */

export const NOMON_COLORS = Object.freeze({
    surfaceBase: '#0a0a0c',
    surfaceMenu: 'rgba(11, 11, 13, 0.97)',
    surfaceCard: 'rgba(255, 255, 255, 0.06)',
    surfaceControl: 'rgba(255, 255, 255, 0.09)',
    surfaceControlHover: 'rgba(255, 255, 255, 0.18)',
    surfaceControlPress: 'rgba(255, 255, 255, 0.26)',
    surfaceDisabled: 'rgba(255, 255, 255, 0.04)',

    borderSubtle: 'rgba(255, 255, 255, 0.05)',
    borderCard: 'rgba(255, 255, 255, 0.07)',
    borderExpanded: 'rgba(255, 255, 255, 0.08)',

    inkHighlight: '#ffffff',
    inkPrimary: '#f5f5f7',
    inkSecondary: 'rgba(245, 245, 247, 0.84)',
    inkMuted: 'rgba(245, 245, 247, 0.56)',
    inkDisabled: 'rgba(245, 245, 247, 0.34)',
    inkOnActive: '#0a0a0c',

    activeBg: '#ffffff',
    activeBgHover: 'rgba(255, 255, 255, 0.90)',
    focusAccent: '#78aeed',
    focusRing: 'rgba(120, 174, 237, 0.95)',

    semanticDanger: '#ff453a',
    semanticWarning: '#ff9f0a',
    semanticNotice: '#ffd60a',
});

export const NOMON_LIGHT_COLORS = Object.freeze({
    surfaceBase: '#fafafa',
    surfaceMenu: 'rgba(255, 255, 255, 0.98)',
    surfaceCard: '#ffffff',
    surfaceControl: 'rgba(0, 0, 0, 0.06)',
    surfaceControlHover: 'rgba(0, 0, 0, 0.11)',
    surfaceControlPress: 'rgba(0, 0, 0, 0.16)',
    surfaceDisabled: 'rgba(0, 0, 0, 0.04)',

    borderSubtle: 'rgba(0, 0, 0, 0.08)',
    borderCard: 'rgba(0, 0, 0, 0.12)',
    borderExpanded: 'rgba(0, 0, 0, 0.16)',

    inkHighlight: '#0a0a0c',
    inkPrimary: '#1c1c1e',
    inkSecondary: 'rgba(28, 28, 30, 0.80)',
    inkMuted: 'rgba(28, 28, 30, 0.58)',
    inkDisabled: 'rgba(28, 28, 30, 0.36)',
    inkOnActive: '#ffffff',

    activeBg: '#1c1c1e',
    activeBgHover: 'rgba(28, 28, 30, 0.88)',
    focusAccent: '#1c71d8',
    focusRing: 'rgba(28, 113, 216, 0.95)',

    semanticDanger: '#c01c28',
    semanticWarning: '#ae5f00',
    semanticNotice: '#9a6700',
});

export const NOMON_HIGH_CONTRAST_DARK_COLORS = Object.freeze({
    surfaceBase: '#000000',
    surfaceMenu: '#000000',
    surfaceCard: '#121214',
    surfaceControl: '#1c1c20',
    surfaceControlHover: '#2e2e34',
    surfaceControlPress: '#404048',
    surfaceDisabled: '#0d0d0f',

    borderSubtle: 'rgba(255, 255, 255, 0.55)',
    borderCard: 'rgba(255, 255, 255, 0.80)',
    borderExpanded: '#ffffff',

    inkHighlight: '#ffffff',
    inkPrimary: '#ffffff',
    inkSecondary: 'rgba(255, 255, 255, 0.94)',
    inkMuted: 'rgba(255, 255, 255, 0.84)',
    inkDisabled: 'rgba(255, 255, 255, 0.55)',
    inkOnActive: '#000000',

    activeBg: '#ffffff',
    activeBgHover: 'rgba(255, 255, 255, 0.90)',
    focusAccent: '#99c1f1',
    focusRing: '#ffffff',

    semanticDanger: '#ff7b72',
    semanticWarning: '#ffb84d',
    semanticNotice: '#ffe066',
});

export const NOMON_HIGH_CONTRAST_LIGHT_COLORS = Object.freeze({
    surfaceBase: '#ffffff',
    surfaceMenu: '#ffffff',
    surfaceCard: '#f6f6f7',
    surfaceControl: '#ececef',
    surfaceControlHover: '#dcdce2',
    surfaceControlPress: '#c8c8d0',
    surfaceDisabled: '#f2f2f4',

    borderSubtle: 'rgba(0, 0, 0, 0.55)',
    borderCard: 'rgba(0, 0, 0, 0.80)',
    borderExpanded: '#000000',

    inkHighlight: '#000000',
    inkPrimary: '#000000',
    inkSecondary: 'rgba(0, 0, 0, 0.92)',
    inkMuted: 'rgba(0, 0, 0, 0.82)',
    inkDisabled: 'rgba(0, 0, 0, 0.55)',
    inkOnActive: '#ffffff',

    activeBg: '#000000',
    activeBgHover: 'rgba(0, 0, 0, 0.86)',
    focusAccent: '#0b4ea2',
    focusRing: '#000000',

    semanticDanger: '#a51d2d',
    semanticWarning: '#8a4500',
    semanticNotice: '#6e4900',
});

export const THEME_VARIANTS = Object.freeze({
    DARK: 'dark',
    LIGHT: 'light',
    HIGH_CONTRAST_DARK: 'high-contrast-dark',
    HIGH_CONTRAST_LIGHT: 'high-contrast-light',
});

export const NOMON_RADII = Object.freeze({
    expanded: 24,
    compact: 16,
    card: 14,
    chip: 10,
    pill: 999,
});

export const NOMON_SPACING = Object.freeze({
    sectionGap: 10,
    splitRowGap: 8,
    chipGap: 6,
    cardPadding: 4,
});

export const NOMON_MOTION = Object.freeze({
    microMs: 120,
    stateMs: 140,
    transitionMs: 180,
    expandMs: 220,
});

export const NOMON_DESIGN_TOKENS = Object.freeze({
    colors: NOMON_COLORS,
    radii: NOMON_RADII,
    spacing: NOMON_SPACING,
    motion: NOMON_MOTION,
});

/**
 * Normalizes an Adw.StyleManager, resolved theme object, or plain theme state
 * object into a frozen `{dark, highContrast, variant}` descriptor. Preserves
 * resolved custom color palettes when present.
 *
 * @param {object|null|undefined} source
 * @returns {Readonly<{dark: boolean, highContrast: boolean, variant: string, colors?: typeof NOMON_COLORS, hasCustomColors?: boolean}>}
 */
export function resolveThemeState(source = null) {
    const dark = source && typeof source.dark === 'boolean'
        ? source.dark
        : (typeof source?.get_dark === 'function' ? Boolean(source.get_dark()) : true);

    let highContrast = false;
    if (source) {
        if (typeof source.highContrast === 'boolean')
            highContrast = source.highContrast;
        else if (typeof source.high_contrast === 'boolean')
            highContrast = source.high_contrast;
        else if (typeof source.get_high_contrast === 'function')
            highContrast = Boolean(source.get_high_contrast());
    }

    let variant;
    if (highContrast)
        variant = dark ? THEME_VARIANTS.HIGH_CONTRAST_DARK : THEME_VARIANTS.HIGH_CONTRAST_LIGHT;
    else
        variant = dark ? THEME_VARIANTS.DARK : THEME_VARIANTS.LIGHT;

    if (source?.colors && typeof source.colors === 'object' && source.hasCustomColors) {
        return Object.freeze({
            dark,
            highContrast,
            variant,
            hasCustomColors: true,
            colors: source.colors,
        });
    }

    return Object.freeze({dark, highContrast, variant});
}

/**
 * Returns the frozen color token set matching the given theme state.
 * Preserves exact identity with the base frozen constants when no custom
 * colors are active.
 *
 * @param {object|null|undefined} themeState
 * @returns {typeof NOMON_COLORS}
 */
export function getNomonColors(themeState = null) {
    if (themeState?.colors && themeState?.hasCustomColors)
        return themeState.colors;

    const {dark, highContrast} = resolveThemeState(themeState);
    if (highContrast)
        return dark ? NOMON_HIGH_CONTRAST_DARK_COLORS : NOMON_HIGH_CONTRAST_LIGHT_COLORS;
    return dark ? NOMON_COLORS : NOMON_LIGHT_COLORS;
}

/**
 * Returns a complete Nomon design token bundle for the given theme state.
 *
 * @param {object|null|undefined} themeState
 * @returns {typeof NOMON_DESIGN_TOKENS}
 */
export function getNomonDesignTokens(themeState = null) {
    if (themeState?.colors && themeState?.hasCustomColors) {
        return Object.freeze({
            colors: themeState.colors,
            radii: NOMON_RADII,
            spacing: NOMON_SPACING,
            motion: NOMON_MOTION,
        });
    }

    const {dark, highContrast} = resolveThemeState(themeState);
    if (dark && !highContrast)
        return NOMON_DESIGN_TOKENS;

    return Object.freeze({
        colors: getNomonColors({dark, highContrast}),
        radii: NOMON_RADII,
        spacing: NOMON_SPACING,
        motion: NOMON_MOTION,
    });
}
