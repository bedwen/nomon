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
