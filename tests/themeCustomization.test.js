/**
 * tests/themeCustomization.test.js
 *
 * Unit, async service, CSS scoping, and UI wiring contract tests for Nomon
 * theme & color customization with GNOME theme sync.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteFileNoFollowAsync, ensureDirectoryAsync, readTextFile, writeTextFile} from '../shared/async.js';
import {
    NOMON_COLORS,
    NOMON_HIGH_CONTRAST_DARK_COLORS,
    NOMON_HIGH_CONTRAST_LIGHT_COLORS,
    NOMON_LIGHT_COLORS,
    getNomonColors,
    getNomonDesignTokens,
    resolveThemeState,
} from '../shared/designTokens.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {ISLAND_SEMANTIC_ROLES, boostCssSpecificity, buildExtensionThemeOverrideCss} from '../shared/shellThemeCssLogic.js';
import {
    SHARED_COORDINATOR_SYMBOL,
    SharedStylesheetCoordinator,
    ShellThemeService,
} from '../shared/shellThemeService.js';
import {ThemeConfigService, getThemeConfigPath} from '../shared/themeConfigService.js';
import {
    ACCENT_PRESETS,
    DEFAULT_THEME_CONFIG,
    GNOME_ACCENT_COLOR_MAP,
    SURFACE_PRESET_SPECS,
    THEME_ACCENT_MODES,
    THEME_MODES,
    THEME_SURFACE_PRESETS,
    contrastRatio,
    getThemeFingerprint,
    hexToRgb,
    isDefaultThemeConfig,
    mixRgb,
    normalizeHexColor,
    normalizeThemeConfig,
    parseThemeConfigJson,
    pickContrastingInk,
    relativeLuminance,
    resolveEffectiveTheme,
    resolveGnomeAccentHex,
    rgbToHex,
    rgbaString,
    sanitizeGnomeSurfaceHex,
    serializeThemeConfig,
} from '../shared/themeLogic.js';
import {getStatsChartPalette, getTimerRingPalette} from '../tools/focus/logic/focusThemeLogic.js';
import {buildFocusAppCss} from '../tools/focus/ui/styles.js';
import {NomonFocusWindow} from '../tools/focus/ui/focusWindow.js';
import {drawDesktopBackdrop, getPreviewPalette, parseColorToRgba} from '../tools/manager/previews/cairoHelpers.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {resolveTouchpadPreviewColors} from '../tools/manager/ui/settings/touchpadSettingsPage.js';
import {buildManagerCssForTheme} from '../tools/manager/ui/styles.js';

import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

function assertScopedBalancedCss(css, slug) {
    assert(css.length > 0, `Expected non-empty override CSS for ${slug}`);
    const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let depth = 0;
    for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i] === '{')
            depth += 1;
        else if (cleaned[i] === '}')
            depth -= 1;
        assert(depth >= 0, `Unbalanced closing brace in ${slug} override CSS`);
    }
    assertEqual(depth, 0, `Unbalanced opening brace in ${slug} override CSS`);

    const prefix = `.nomon-${slug}-`;
    const selectorBlocks = cleaned.match(/[^{}]+(?=\{)/g) ?? [];
    assert(selectorBlocks.length > 0, `Expected at least one selector block for ${slug}`);
    for (const block of selectorBlocks) {
        const selectors = block.split(',').map(s => s.trim()).filter(Boolean);
        for (const selector of selectors) {
            assert(
                selector.startsWith(prefix),
                `Unscoped CSS selector for ${slug} (expected ${prefix}*): ${selector}`
            );
        }
    }
}

function makeFakeGSettings(initial = {}) {
    const values = {...initial};
    const handlers = new Map();
    let nextId = 1;
    return {
        settings_schema: {
            has_key: key => Object.prototype.hasOwnProperty.call(values, key),
        },
        get_string: key => String(values[key] ?? ''),
        get_boolean: key => Boolean(values[key]),
        connect(signal, cb) {
            const id = nextId++;
            handlers.set(id, {signal, cb});
            return id;
        },
        disconnect(id) {
            handlers.delete(id);
        },
        emitChange(key, value) {
            values[key] = value;
            for (const entry of handlers.values()) {
                if (entry.signal === `changed::${key}`)
                    entry.cb();
            }
        },
        listenerCount() {
            return handlers.size;
        },
    };
}

describe('shared/themeLogic.js - Color math & config validation', () => {
    test('normalizes hex colors, converts RGB, and computes WCAG contrast accurately', () => {
        assertEqual(normalizeHexColor('#ABC'), '#aabbcc');
        assertEqual(normalizeHexColor('78AEED'), '#78aeed');
        assertEqual(normalizeHexColor('  #0a0a0c  '), '#0a0a0c');
        assertEqual(normalizeHexColor('not-a-color', '#112233'), '#112233');
        assertEqual(normalizeHexColor('', null), null);

        assertDeepEqual(hexToRgb('#78aeed'), [120, 174, 237]);
        assertEqual(rgbToHex([120, 174, 237]), '#78aeed');
        assertEqual(rgbaString([120, 174, 237], 0.5), 'rgba(120, 174, 237, 0.5)');
        assertDeepEqual(mixRgb([0, 0, 0], [200, 100, 50], 0.5), [100, 50, 25]);

        const whiteLum = relativeLuminance([255, 255, 255]);
        const blackLum = relativeLuminance([0, 0, 0]);
        assert(whiteLum > 0.99 && blackLum < 0.01);
        assert(contrastRatio([255, 255, 255], [0, 0, 0]) > 20.9);

        assertEqual(pickContrastingInk(hexToRgb('#f6d32d')), '#0a0a0c');
        assertEqual(pickContrastingInk(hexToRgb('#1c71d8')), '#ffffff');
    });

    test('maps GNOME and Yaru accent names and sanitizes sampled surface hex values', () => {
        assertEqual(resolveGnomeAccentHex('brown', {dark: true}), GNOME_ACCENT_COLOR_MAP.brown.dark);
        assertEqual(resolveGnomeAccentHex('brown', {dark: false}), GNOME_ACCENT_COLOR_MAP.brown.light);
        assertEqual(resolveGnomeAccentHex('wartybrown', {dark: true}), GNOME_ACCENT_COLOR_MAP.wartybrown.dark);
        assertEqual(resolveGnomeAccentHex('unknown-accent', {dark: true}), GNOME_ACCENT_COLOR_MAP.blue.dark);
        assertEqual(resolveGnomeAccentHex('brown', {dark: true, rgbaHex: '#33aa66'}), '#33aa66');

        assertEqual(
            sanitizeGnomeSurfaceHex('#000000', true),
            SURFACE_PRESET_SPECS[THEME_SURFACE_PRESETS.GNOME].darkHex
        );
        assertEqual(
            sanitizeGnomeSurfaceHex('#24273a', true),
            '#24273a'
        );
        assertEqual(
            sanitizeGnomeSurfaceHex('#202020', false),
            SURFACE_PRESET_SPECS[THEME_SURFACE_PRESETS.GNOME].lightHex
        );
        assertEqual(
            sanitizeGnomeSurfaceHex('#f0f2f5', false),
            '#f0f2f5'
        );
    });

    test('normalizes, parses, and serializes theme config safely', () => {
        assert(isDefaultThemeConfig(DEFAULT_THEME_CONFIG));
        assert(isDefaultThemeConfig(parseThemeConfigJson('')));
        assert(isDefaultThemeConfig(parseThemeConfigJson('{invalid json')));
        assert(isDefaultThemeConfig(parseThemeConfigJson('[1, 2, 3]')));

        const normalized = normalizeThemeConfig({
            mode: 'invalid',
            syncGnomeTheme: true,
            surfacePreset: 'bogus',
            customSurfaceHex: '123',
            accentMode: 'preset',
            accentPreset: 'PURPLE',
            customAccentHex: 'not-hex',
            accentActiveControls: false,
        });
        assertEqual(normalized.mode, THEME_MODES.SYSTEM);
        assertEqual(normalized.syncGnomeTheme, true);
        assertEqual(normalized.surfacePreset, THEME_SURFACE_PRESETS.OBSIDIAN);
        assertEqual(normalized.customSurfaceHex, '#112233');
        assertEqual(normalized.accentMode, THEME_ACCENT_MODES.PRESET);
        assertEqual(normalized.accentPreset, 'purple');
        assertEqual(normalized.customAccentHex, DEFAULT_THEME_CONFIG.customAccentHex);
        assertEqual(normalized.accentActiveControls, false);

        const serialized = serializeThemeConfig(normalized);
        assert(serialized.endsWith('\n'));
        assertDeepEqual(parseThemeConfigJson(serialized), normalized);
    });
});

describe('shared/themeLogic.js & designTokens.js - Effective theme resolution', () => {
    test('preserves exact base token references when no custom colors are active', () => {
        const darkResolved = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        assertEqual(darkResolved.hasCustomColors, false);
        assertEqual(getNomonColors(darkResolved), NOMON_COLORS);

        const lightResolved = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        assertEqual(lightResolved.hasCustomColors, false);
        assertEqual(getNomonColors(lightResolved), NOMON_LIGHT_COLORS);

        const hcDark = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        assertEqual(getNomonColors(hcDark), NOMON_HIGH_CONTRAST_DARK_COLORS);

        const hcLight = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        assertEqual(getNomonColors(hcLight), NOMON_HIGH_CONTRAST_LIGHT_COLORS);
    });

    test('syncGnomeTheme overrides mode, surface, and accent from GNOME theme state', () => {
        const resolved = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                mode: THEME_MODES.DARK,
                syncGnomeTheme: true,
                surfacePreset: THEME_SURFACE_PRESETS.OBSIDIAN,
                accentMode: THEME_ACCENT_MODES.NOMON,
            },
            gnomeTheme: {
                colorScheme: 'prefer-light',
                highContrast: false,
                accentName: 'brown',
            },
        });

        assertEqual(resolved.dark, false);
        assertEqual(resolved.effectiveMode, THEME_MODES.SYSTEM);
        assertEqual(resolved.surfacePreset, THEME_SURFACE_PRESETS.GNOME);
        assertEqual(resolved.accentMode, THEME_ACCENT_MODES.GNOME);
        assertEqual(resolved.hasCustomColors, true);
        assertEqual(resolved.colors.focusAccent, GNOME_ACCENT_COLOR_MAP.brown.light);
    });

    test('custom surface hex automatically selects contrasting ink polarity and respects accentActiveControls', () => {
        const lightCustomInDarkMode = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                mode: THEME_MODES.DARK,
                surfacePreset: THEME_SURFACE_PRESETS.CUSTOM,
                customSurfaceHex: '#f5f0e6',
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#e66100',
                accentActiveControls: true,
            },
        });
        assertEqual(lightCustomInDarkMode.hasCustomColors, true);
        assertEqual(lightCustomInDarkMode.colors.surfaceBase, '#f5f0e6');
        assertEqual(lightCustomInDarkMode.colors.inkPrimary, '#1c1c1e');
        assertEqual(lightCustomInDarkMode.colors.activeBg, lightCustomInDarkMode.colors.focusAccent);

        const monoActive = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                mode: THEME_MODES.DARK,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: ACCENT_PRESETS[2].id,
                accentActiveControls: false,
            },
        });
        assertEqual(monoActive.colors.focusAccent, ACCENT_PRESETS[2].dark);
        assertEqual(monoActive.colors.activeBg, '#ffffff');
        assertEqual(monoActive.colors.inkOnActive, '#0a0a0c');

        const stateWithColors = resolveThemeState(monoActive);
        assertEqual(stateWithColors.hasCustomColors, true);
        assertEqual(getNomonDesignTokens(monoActive).colors.focusAccent, ACCENT_PRESETS[2].dark);
    });

    test('High Contrast mode preserves accessible surfaces and rejects low-contrast custom accents', () => {
        const lowContrastHc = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: {
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#202020',
                accentActiveControls: true,
            },
        });
        assertEqual(lowContrastHc.colors.surfaceBase, '#000000');
        assertEqual(lowContrastHc.colors.activeBg, '#ffffff');
        assertEqual(lowContrastHc.colors.focusAccent, NOMON_HIGH_CONTRAST_DARK_COLORS.focusAccent);

        const highContrastAccent = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: {
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#f6d32d',
                accentActiveControls: true,
            },
        });
        assertEqual(highContrastAccent.colors.surfaceBase, '#000000');
        assertEqual(highContrastAccent.colors.focusAccent, '#f6d32d');
        assertEqual(highContrastAccent.colors.activeBg, '#ffffff');
    });
});

describe('shared/shellThemeCssLogic.js - Scoped St CSS override generation', () => {
    const ALL_SLUGS = ['island', 'clip', 'focus', 'file', 'inset', 'touchpad'];

    test('emits empty CSS for default dark themes and valid scoped CSS for custom/light/HC themes', () => {
        const defaultDark = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        for (const slug of ALL_SLUGS)
            assertEqual(buildExtensionThemeOverrideCss(slug, defaultDark), '');

        const customTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: 'orange',
                accentActiveControls: true,
            },
        });
        const [ar, ag, ab] = hexToRgb(customTheme.colors.focusAccent);
        const accentRgbFragment = `rgba(${ar}, ${ag}, ${ab},`;
        for (const slug of ALL_SLUGS) {
            const css = buildExtensionThemeOverrideCss(slug, customTheme);
            assertScopedBalancedCss(css, slug);
            assert(
                css.includes(customTheme.colors.focusAccent) || css.includes(accentRgbFragment),
                `${slug} CSS must include accent color`
            );
            // Verify leading scoped class is repeated 4x to override static St.Theme rules
            const firstMatch = css.match(/(\.nomon-[a-z]+-[a-z0-9-]+)\1\1\1/);
            assert(
                Boolean(firstMatch),
                `${slug} CSS must boost selector specificity with 4x repeated class`
            );
        }

        const islandCss = buildExtensionThemeOverrideCss('island', customTheme);
        for (const cls of ['nomon-island-inset-btn-active', 'nomon-island-quick-row', 'nomon-island-header-date']) {
            assert(islandCss.includes(cls), `Island override CSS must cover ${cls}`);
        }

        const clipCss = buildExtensionThemeOverrideCss('clip', customTheme);
        const clipChipIdx = clipCss.indexOf('nomon-clip-chip,');
        const clipChipActiveIdx = clipCss.indexOf('nomon-clip-chip-active');
        assert(
            clipChipIdx >= 0 && clipChipActiveIdx > clipChipIdx,
            'Clip override CSS must declare .nomon-clip-chip-active after .nomon-clip-chip'
        );

        const lightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        for (const slug of ALL_SLUGS)
            assertScopedBalancedCss(buildExtensionThemeOverrideCss(slug, lightTheme), slug);

        const lightInsetCss = buildExtensionThemeOverrideCss('inset', lightTheme);
        assert(
            /nomon-inset-zone-tile[^{]*\{\s*background-color:\s*rgba\(/.test(lightInsetCss),
            'Light inset override CSS must use translucent rgba() for inactive zone tiles'
        );
        const lightFocusBorderRule = lightInsetCss.match(
            /\.nomon-inset-focus-border(?:\.nomon-inset-focus-border){3}\s*\{([^}]*)\}/
        );
        assert(
            Boolean(lightFocusBorderRule) &&
                lightFocusBorderRule[1].includes('0.88)') &&
                lightFocusBorderRule[1].includes(`inset 0 0 0 1px ${lightTheme.colors.borderSubtle}`),
            'Light inset override CSS must define .nomon-inset-focus-border with higher stroke opacity and dark inner highlight'
        );

        const lightTouchpadCss = buildExtensionThemeOverrideCss('touchpad', lightTheme);
        assert(
            lightTouchpadCss.includes('nomon-touchpad-tile-icon') &&
                lightTouchpadCss.includes(`color: ${lightTheme.colors.inkPrimary}`),
            'Light touchpad override CSS must set dark inkPrimary on .nomon-touchpad-tile-icon'
        );
        assert(
            /nomon-touchpad-edge-fill[^{]*\{\s*background-color:\s*rgba\(/.test(lightTouchpadCss),
            'Light touchpad override CSS must use translucent rgba() for .nomon-touchpad-edge-fill'
        );

        const hcTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        for (const slug of ALL_SLUGS) {
            const css = buildExtensionThemeOverrideCss(slug, hcTheme);
            assertScopedBalancedCss(css, slug);
            assert(css.includes('2px'), `${slug} HC CSS must strengthen borders to 2px`);
        }
        const hcInsetCss = buildExtensionThemeOverrideCss('inset', hcTheme);
        const hcFocusBorderRule = hcInsetCss.match(
            /\.nomon-inset-focus-border(?:\.nomon-inset-focus-border){3}\s*\{([^}]*)\}/
        );
        assert(
            Boolean(hcFocusBorderRule) &&
                hcFocusBorderRule[1].includes('border-width: 3px;') &&
                hcFocusBorderRule[1].includes(', 1);') &&
                hcFocusBorderRule[1].includes('box-shadow: none;'),
            'High-Contrast inset override CSS must define .nomon-inset-focus-border with opaque stroke and no glow'
        );

        // Verify .nomon-island-rec-btn stays in semanticDangerButtons (never neutral surfaceControl)
        assert(
            !ISLAND_SEMANTIC_ROLES.controlsNeutral.includes('.nomon-island-rec-btn') &&
                !ISLAND_SEMANTIC_ROLES.controlsNeutralHover.includes('.nomon-island-rec-btn'),
            '.nomon-island-rec-btn must not be classified as a neutral control'
        );
        assert(
            ISLAND_SEMANTIC_ROLES.semanticDangerButtons.includes('.nomon-island-rec-btn'),
            '.nomon-island-rec-btn must belong to semanticDangerButtons'
        );
        assert(
            !ISLAND_SEMANTIC_ROLES.textPrimary.includes('.nomon-island-rec-icon') &&
                !ISLAND_SEMANTIC_ROLES.textPrimary.includes('.nomon-island-rec-label'),
            '.nomon-island-rec-icon and .nomon-island-rec-label must not inherit textPrimary'
        );
        for (const [label, theme] of [['custom', customTheme], ['light', lightTheme], ['hc', hcTheme]]) {
            const css = buildExtensionThemeOverrideCss('island', theme);
            const expectedDangerInk = pickContrastingInk(hexToRgb(theme.colors.semanticDanger));
            const recBtnRule = css.match(/\.nomon-island-rec-btn(?:\.nomon-island-rec-btn){3}\s*\{([^}]*)\}/);
            assert(Boolean(recBtnRule), `Island ${label} CSS must include a dedicated .nomon-island-rec-btn rule`);
            assert(
                recBtnRule[1].includes(`background-color: ${theme.colors.semanticDanger};`) &&
                    recBtnRule[1].includes(`color: ${expectedDangerInk};`),
                `Island ${label} CSS must style .nomon-island-rec-btn with semanticDanger and contrasting ink`
            );
            const recChildRule = css.match(/\.nomon-island-rec-icon(?:\.nomon-island-rec-icon){3},\s*\.nomon-island-rec-label(?:\.nomon-island-rec-label){3}\s*\{([^}]*)\}/);
            assert(
                Boolean(recChildRule) && recChildRule[1].includes(`color: ${expectedDangerInk};`),
                `Island ${label} CSS must style .nomon-island-rec-icon and .nomon-island-rec-label with contrasting danger ink`
            );
            const neutralBlock = css.match(/\.nomon-island-workspace-badge(?:\.nomon-island-workspace-badge){3}[^{]*\{([^}]*)\}/);
            assert(
                Boolean(neutralBlock) && !neutralBlock[0].includes('.nomon-island-rec-btn'),
                `Island ${label} CSS must not include .nomon-island-rec-btn in the neutral surfaceControl block`
            );
        }
    });

    test('boostCssSpecificity handles comments, empty input, multi-selector rules, and matches reference output across all 6 extensions', () => {
        assertEqual(boostCssSpecificity('', 'island'), '');
        assertEqual(boostCssSpecificity(null, 'island'), '');
        assertEqual(
            boostCssSpecificity('/* comment only */\n', 'island'),
            '/* comment only */\n'
        );

        const sample = [
            '/* Header comment */',
            '.nomon-island-pill,',
            '.nomon-island-pill-expanded {',
            '    background-color: #112233;',
            '    border-color: rgba(1, 2, 3, 0.5);',
            '}',
        ].join('\n');
        const boosted = boostCssSpecificity(sample, 'island');
        assert(boosted.startsWith('/* Header comment */\n'));
        assert(boosted.includes('.nomon-island-pill.nomon-island-pill.nomon-island-pill.nomon-island-pill,\n'));
        assert(boosted.includes('.nomon-island-pill-expanded.nomon-island-pill-expanded.nomon-island-pill-expanded.nomon-island-pill-expanded{'));
        assert(boosted.includes('    background-color: #112233;\n    border-color: rgba(1, 2, 3, 0.5);'));

        // Verify byte-identical output compared to the pre-optimization regex across all 6 extensions
        const legacyBoost = (css, slug) => {
            if (!css)
                return '';
            return css.replace(/(\/\*[\s\S]*?\*\/)|([^{}/]+(?=\{))/g, (match, comment, selectorList) => {
                if (comment)
                    return comment;
                const prefix = `.nomon-${slug}-`;
                const parts = selectorList
                    .split(',')
                    .map(part => {
                        const trimmed = part.trim();
                        if (!trimmed || !trimmed.startsWith(prefix))
                            return trimmed;
                        const m = trimmed.match(/^(\.[A-Za-z0-9_-]+)/);
                        if (!m)
                            return trimmed;
                        return m[1].repeat(4) + trimmed.slice(m[1].length);
                    })
                    .filter(Boolean);
                if (parts.length === 0)
                    return selectorList;
                const leadingNewline = selectorList.startsWith('\n') ? '\n' : '';
                return `${leadingNewline}${parts.join(',\n')}`;
            });
        };

        const customTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: 'orange',
                accentActiveControls: true,
            },
        });
        for (const slug of ALL_SLUGS) {
            const actual = buildExtensionThemeOverrideCss(slug, customTheme);
            // Re-running boostCssSpecificity on an already-boosted or raw input must match legacy byte-for-byte
            const syntheticRaw = actual.replace(/(\.nomon-[a-z]+-[a-z0-9-]+)\1\1\1/g, '$1');
            assertEqual(
                boostCssSpecificity(syntheticRaw, slug),
                legacyBoost(syntheticRaw, slug),
                `boostCssSpecificity must produce byte-identical output for ${slug}`
            );
        }
    });

    test('boostCssSpecificity scales linearly on long declaration bodies without quadratic backtracking', () => {
        const buildSyntheticCss = bodyLen => {
            const decl = 'color: #ffffff; '.repeat(Math.ceil(bodyLen / 16)).slice(0, bodyLen);
            return Array.from({length: 10}, (_, i) => `.nomon-island-rule-${i} {\n${decl}\n}`).join('\n');
        };

        const smallCss = buildSyntheticCss(400);
        const largeCss = buildSyntheticCss(6400); // 16x longer declaration bodies

        // Warm up JIT
        for (let i = 0; i < 5; i++) {
            boostCssSpecificity(smallCss, 'island');
            boostCssSpecificity(largeCss, 'island');
        }

        const t0 = GLib.get_monotonic_time();
        for (let i = 0; i < 10; i++)
            boostCssSpecificity(smallCss, 'island');
        const smallUs = Math.max(1, GLib.get_monotonic_time() - t0);

        const t1 = GLib.get_monotonic_time();
        for (let i = 0; i < 10; i++)
            boostCssSpecificity(largeCss, 'island');
        const largeUs = GLib.get_monotonic_time() - t1;

        // 16x input length under O(N) should be well below 80x (O(N^2) would be ~256x)
        // and total elapsed time for 10 runs of 64 KB CSS should stay under 100 ms.
        assert(
            largeUs < 100_000,
            `Expected linear-time boostCssSpecificity on large CSS (<100ms), got ${(largeUs / 1000).toFixed(2)}ms`
        );
        assert(
            largeUs / smallUs < 80,
            `Expected near-linear scaling ratio (<80x for 16x body length), got ${(largeUs / smallUs).toFixed(1)}x`
        );
    });
});

describe('shared/themeConfigService.js - Async persistence & GNOME signals', () => {
    test('handles missing file, saves 0600 inside 0700 dir, reloads, resets, and tracks GSettings', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-theme-test-XXXXXX');
        const configDir = GLib.build_filenamev([tmpRoot, 'nomon']);
        const tracker = new ResourceTracker();
        const iface = makeFakeGSettings({'color-scheme': 'prefer-dark', 'accent-color': 'brown'});
        const a11y = makeFakeGSettings({'high-contrast': false});
        const events = [];

        try {
            const svc = new ThemeConfigService(tracker, {
                baseDir: configDir,
                interfaceSettings: iface,
                a11ySettings: a11y,
                autoLoad: false,
                watchFile: false,
                onChange: (resolved, config, gnome) => events.push({resolved, config, gnome}),
            });

            assertEqual(svc.path, getThemeConfigPath(configDir));
            const initial = await svc.load();
            assert(isDefaultThemeConfig(initial));
            assertEqual(events.length, 1);

            await svc.save({
                ...DEFAULT_THEME_CONFIG,
                syncGnomeTheme: true,
            });
            assertEqual(events[events.length - 1].resolved.accentHex, GNOME_ACCENT_COLOR_MAP.brown.dark);

            // Verify POSIX modes (0700 dir, 0600 file)
            const dirInfo = await Gio.File.new_for_path(configDir).query_info_async(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            const fileInfo = await Gio.File.new_for_path(svc.path).query_info_async(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            assertEqual(dirInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700);
            assertEqual(fileInfo.get_attribute_uint32('unix::mode') & 0o777, 0o600);

            // Simulate GNOME changing accent color live
            iface.emitChange('accent-color', 'teal');
            assertEqual(events[events.length - 1].resolved.accentHex, GNOME_ACCENT_COLOR_MAP.teal.dark);

            // Reload from disk via a second instance
            const tracker2 = new ResourceTracker();
            const svc2 = new ThemeConfigService(tracker2, {
                baseDir: configDir,
                interfaceSettings: iface,
                a11ySettings: a11y,
                autoLoad: false,
                watchFile: false,
            });
            const loaded = await svc2.load();
            assertEqual(loaded.syncGnomeTheme, true);
            tracker2.dispose();

            await svc.reset();
            assert(isDefaultThemeConfig(svc.getConfig()));

            tracker.dispose();
            assertEqual(iface.listenerCount(), 0);
            assertEqual(a11y.listenerCount(), 0);
        } finally {
            tracker.dispose();
            await deleteFileNoFollowAsync(getThemeConfigPath(configDir)).catch(() => {});
            await ensureDirectoryAsync(tmpRoot).catch(() => {});
            try {
                await Gio.File.new_for_path(configDir).delete_async(GLib.PRIORITY_DEFAULT, null);
            } catch {
                // Already removed
            }
            try {
                await Gio.File.new_for_path(tmpRoot).delete_async(GLib.PRIORITY_DEFAULT, null);
            } catch {
                // Already removed
            }
        }
    });

    test('coalesces 5 rapid save() calls into at most 2 disk writes with latest config and resolves all promises', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-theme-coalesce-XXXXXX');
        const configDir = GLib.build_filenamev([tmpRoot, 'nomon']);
        const tracker = new ResourceTracker();
        const writtenPayloads = [];

        const countingWriteFile = async (path, text, options) => {
            writtenPayloads.push(text);
            return writeTextFile(path, text, options);
        };

        try {
            const svc = new ThemeConfigService(tracker, {
                baseDir: configDir,
                interfaceSettings: makeFakeGSettings({'color-scheme': 'prefer-dark', 'accent-color': 'blue'}),
                a11ySettings: makeFakeGSettings({'high-contrast': false}),
                autoLoad: false,
                watchFile: false,
                writeFile: countingWriteFile,
            });

            const presets = ['blue', 'teal', 'green', 'orange', 'purple'];
            const promises = presets.map(preset =>
                svc.save({
                    ...DEFAULT_THEME_CONFIG,
                    accentMode: THEME_ACCENT_MODES.PRESET,
                    accentPreset: preset,
                })
            );

            const results = await Promise.all(promises);
            assertEqual(results.length, 5);
            for (let i = 0; i < presets.length; i++)
                assertEqual(results[i].accentPreset, presets[i]);

            assert(
                writtenPayloads.length <= 2,
                `Expected at most 2 disk writes for 5 rapid save() calls, got ${writtenPayloads.length}`
            );

            const onDisk = parseThemeConfigJson(await readTextFile(svc.path));
            assertEqual(onDisk.accentPreset, 'purple');
            assertEqual(svc.getConfig().accentPreset, 'purple');
        } finally {
            tracker.dispose();
            await deleteFileNoFollowAsync(getThemeConfigPath(configDir)).catch(() => {});
            try {
                await Gio.File.new_for_path(configDir).delete_async(GLib.PRIORITY_DEFAULT, null);
            } catch {
                // Already removed
            }
            try {
                await Gio.File.new_for_path(tmpRoot).delete_async(GLib.PRIORITY_DEFAULT, null);
            } catch {
                // Already removed
            }
        }
    });
});

function makeFakeTheme() {
    const loaded = [];
    const ops = [];
    return {
        ops,
        loaded,
        get_custom_stylesheets() {
            return loaded.slice();
        },
        load_stylesheet(file) {
            const path = file.get_path();
            ops.push({op: 'load', path});
            loaded.push(file);
        },
        unload_stylesheet(file) {
            const path = file.get_path();
            ops.push({op: 'unload', path});
            const idx = loaded.findIndex(f => f.get_path() === path);
            if (idx >= 0)
                loaded.splice(idx, 1);
        },
    };
}

function makeFakeThemeContext(initialTheme) {
    let theme = initialTheme;
    const handlers = new Map();
    let nextId = 1;
    return {
        get_theme: () => theme,
        setTheme(nextTheme, {emitChanged = true} = {}) {
            theme = nextTheme;
            if (emitChanged) {
                for (const entry of handlers.values()) {
                    if (entry.signal === 'changed')
                        entry.cb();
                }
            }
        },
        connect(signal, cb) {
            const id = nextId++;
            handlers.set(id, {signal, cb});
            return id;
        },
        disconnect(id) {
            handlers.delete(id);
        },
        listenerCount: () => handlers.size,
    };
}

async function removeDirFilesAsync(dirPath, fileNames) {
    for (const name of fileNames)
        await deleteFileNoFollowAsync(GLib.build_filenamev([dirPath, name])).catch(() => {});
    try {
        await Gio.File.new_for_path(dirPath).delete_async(GLib.PRIORITY_DEFAULT, null);
    } catch {
        // Already removed
    }
}

describe('shared/shellThemeService.js - Shared coordinator, load-before-unload, stale skip & isolation', () => {
    const ALL_SLUGS = ['island', 'clip', 'focus', 'file', 'inset', 'touchpad'];

    test('coalesces 6 extensions into 1 combined CSS file with load-before-unload and ref-counted teardown', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-coord-test-XXXXXX');
        const configDir = GLib.build_filenamev([tmpRoot, 'config']);
        const cacheDir = GLib.build_filenamev([tmpRoot, 'cache']);
        const theme = makeFakeTheme();
        const themeContext = makeFakeThemeContext(theme);
        const writes = [];
        const trackers = [];
        const services = [];

        const countingWriteFile = async (path, text, options) => {
            writes.push({path, text});
            return writeTextFile(path, text, options);
        };

        const coordinator = new SharedStylesheetCoordinator({
            cacheDir,
            getThemeContext: () => themeContext,
            writeFile: countingWriteFile,
        });

        try {
            const iface = makeFakeGSettings({'color-scheme': 'prefer-dark', 'accent-color': 'blue'});
            const a11y = makeFakeGSettings({'high-contrast': false});

            for (const slug of ALL_SLUGS) {
                const tracker = new ResourceTracker();
                trackers.push(tracker);
                const svc = new ShellThemeService(tracker, slug, {
                    configBaseDir: configDir,
                    cacheBaseDir: cacheDir,
                    interfaceSettings: iface,
                    a11ySettings: a11y,
                    stSettings: null,
                    getThemeContext: () => themeContext,
                    coordinator,
                    autoLoad: false,
                    watchFile: false,
                });
                services.push(svc);
            }

            // Coordinator connects to themeContext once for all 6 extensions
            assertEqual(themeContext.listenerCount(), 1);
            assertEqual(coordinator.clientCount, 6);

            // Theme update 1 across all 6 extensions in the same event-loop turn
            const theme1 = resolveEffectiveTheme({
                systemTheme: {dark: true, highContrast: false},
                themeConfig: {
                    surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                    accentMode: THEME_ACCENT_MODES.PRESET,
                    accentPreset: 'orange',
                    accentActiveControls: true,
                },
            });
            for (const svc of services)
                svc._handleThemeUpdate(theme1);
            await coordinator.whenIdle();

            assertEqual(writes.length, 1, 'Expected 1 combined CSS disk write for 6 extensions');
            assert(writes[0].path.endsWith('theme-combined-a.css'));
            for (const slug of ALL_SLUGS) {
                assert(
                    writes[0].text.includes(`.nomon-${slug}-`),
                    `Combined stylesheet must contain scoped rules for ${slug}`
                );
            }

            // Initial load must perform only 1 load_stylesheet and 0 unload_stylesheet calls
            assertEqual(theme.ops.length, 1);
            assertEqual(theme.ops[0].op, 'load');
            assert(theme.ops[0].path.endsWith('theme-combined-a.css'));
            assertEqual(theme.loaded.length, 1);

            // Theme update 2 across all 6 extensions -> alternates to slot b with load-before-unload
            theme.ops.length = 0;
            const theme2 = resolveEffectiveTheme({
                systemTheme: {dark: true, highContrast: false},
                themeConfig: {
                    surfacePreset: THEME_SURFACE_PRESETS.SLATE,
                    accentMode: THEME_ACCENT_MODES.PRESET,
                    accentPreset: 'teal',
                    accentActiveControls: true,
                },
            });
            for (const svc of services)
                svc._handleThemeUpdate(theme2);
            await coordinator.whenIdle();

            assertEqual(writes.length, 2, 'Expected 1 additional combined CSS disk write for second theme');
            assert(writes[1].path.endsWith('theme-combined-b.css'));
            assertEqual(theme.ops.length, 2, 'Swap must perform at most 2 St.Theme operations');
            assertEqual(theme.ops[0].op, 'load', 'Must call load_stylesheet before unload_stylesheet');
            assert(theme.ops[0].path.endsWith('theme-combined-b.css'));
            assertEqual(theme.ops[1].op, 'unload', 'Must unload previous slot after loading next slot');
            assert(theme.ops[1].path.endsWith('theme-combined-a.css'));
            assertEqual(theme.loaded.length, 1);

            // Main.loadTheme() replacement with copied custom stylesheet must not duplicate GFile
            const replacementTheme = makeFakeTheme();
            replacementTheme.loaded.push(Gio.File.new_for_path(writes[1].path));
            themeContext.setTheme(replacementTheme);
            assertEqual(replacementTheme.ops.length, 0, 'Must not re-load already copied GFile on Main.loadTheme()');
            assertEqual(replacementTheme.loaded.length, 1);

            // Main.loadTheme() replacement without copied stylesheet must reattach once
            const cleanReplacementTheme = makeFakeTheme();
            themeContext.setTheme(cleanReplacementTheme);
            assertEqual(cleanReplacementTheme.ops.length, 1);
            assertEqual(cleanReplacementTheme.ops[0].op, 'load');
            assertEqual(cleanReplacementTheme.loaded.length, 1);

            // Partial teardown: disable 'island' (index 0) -> removes island rules, keeps other 5
            trackers[0].dispose();
            await coordinator.whenIdle();
            assertEqual(coordinator.clientCount, 5);
            assertEqual(writes.length, 3);
            assert(!writes[2].text.includes('.nomon-island-'), 'Disabled extension rules must be removed');
            for (const slug of ALL_SLUGS.slice(1)) {
                assert(
                    writes[2].text.includes(`.nomon-${slug}-`),
                    `Remaining active extension ${slug} rules must be preserved`
                );
            }
            assertEqual(cleanReplacementTheme.loaded.length, 1);

            // Full teardown: disable remaining 5 extensions -> unloads stylesheet and removes cache files
            for (let i = 1; i < trackers.length; i++)
                trackers[i].dispose();
            await coordinator.whenIdle();
            // Allow async deleteFileNoFollowAsync calls to settle
            await new Promise(resolve => {
                GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });

            assertEqual(coordinator.clientCount, 0);
            assertEqual(themeContext.listenerCount(), 0);
            assertEqual(cleanReplacementTheme.loaded.length, 0);
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([cacheDir, 'theme-combined-a.css'])).query_exists(null),
                false
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([cacheDir, 'theme-combined-b.css'])).query_exists(null),
                false
            );
        } finally {
            for (const tracker of trackers)
                tracker.dispose();
            await removeDirFilesAsync(cacheDir, ['theme-combined-a.css', 'theme-combined-b.css']);
            await removeDirFilesAsync(configDir, ['theme.json']);
            await removeDirFilesAsync(tmpRoot, []);
        }
    });

    test('skips stale CSS jobs that finish async I/O after a newer CSS update and keeps isolated instances off globalThis', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-stale-test-XXXXXX');
        const configDir = GLib.build_filenamev([tmpRoot, 'config']);
        const cacheDir = GLib.build_filenamev([tmpRoot, 'cache']);
        const tracker = new ResourceTracker();
        const theme = makeFakeTheme();
        const themeContext = makeFakeThemeContext(theme);
        const hadGlobalBefore = Object.prototype.hasOwnProperty.call(globalThis, SHARED_COORDINATOR_SYMBOL);

        let releaseFirstWrite = null;
        let firstWriteStarted = null;
        const firstWriteReady = new Promise(resolve => {
            firstWriteStarted = resolve;
        });
        let writeCount = 0;

        const gatedWriteFile = async (path, text, options) => {
            writeCount += 1;
            const callNum = writeCount;
            await writeTextFile(path, text, options);
            if (callNum === 1) {
                firstWriteStarted();
                await new Promise(resolve => {
                    releaseFirstWrite = resolve;
                });
            }
        };

        try {
            const svc = new ShellThemeService(tracker, 'clip', {
                configBaseDir: configDir,
                cacheBaseDir: cacheDir,
                interfaceSettings: makeFakeGSettings({'color-scheme': 'prefer-dark', 'accent-color': 'blue'}),
                a11ySettings: makeFakeGSettings({'high-contrast': false}),
                stSettings: null,
                getThemeContext: () => themeContext,
                writeFile: gatedWriteFile,
                autoLoad: false,
                watchFile: false,
            });

            // Isolated instance with custom dirs/context must not register on globalThis
            assertEqual(
                Object.prototype.hasOwnProperty.call(globalThis, SHARED_COORDINATOR_SYMBOL),
                hadGlobalBefore,
                'Custom cacheBaseDir/configBaseDir/getThemeContext must stay isolated from globalThis coordinator'
            );

            const staleTheme = resolveEffectiveTheme({
                systemTheme: {dark: true, highContrast: false},
                themeConfig: {
                    surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                    accentMode: THEME_ACCENT_MODES.PRESET,
                    accentPreset: 'orange',
                },
            });
            const latestTheme = resolveEffectiveTheme({
                systemTheme: {dark: true, highContrast: false},
                themeConfig: {
                    surfacePreset: THEME_SURFACE_PRESETS.SLATE,
                    accentMode: THEME_ACCENT_MODES.PRESET,
                    accentPreset: 'purple',
                },
            });

            svc._handleThemeUpdate(staleTheme);
            await firstWriteReady;

            // Queue newer CSS while first write is still paused in async I/O
            svc._handleThemeUpdate(latestTheme);
            releaseFirstWrite();
            await svc.whenIdle();
            await new Promise(resolve => {
                GLib.idle_add(GLib.PRIORITY_LOW, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });

            // Only the latest theme must be loaded on St.Theme (stale job skipped after I/O)
            assertEqual(theme.ops.length, 1, 'Stale CSS job must not apply to St.Theme');
            assertEqual(theme.ops[0].op, 'load');
            assert(theme.ops[0].path.endsWith('theme-clip-b.css'));
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([cacheDir, 'theme-clip-a.css'])).query_exists(null),
                false,
                'Stale slot file must be deleted without leaving cache residue'
            );
        } finally {
            tracker.dispose();
            await removeDirFilesAsync(cacheDir, ['theme-clip-a.css', 'theme-clip-b.css']);
            await removeDirFilesAsync(configDir, ['theme.json']);
            await removeDirFilesAsync(tmpRoot, []);
        }
    });
});

describe('Theme integration across Manager, Focus, and Shell extensions', () => {
    test('Manager CSS, Manager Cairo previews, Focus CSS, and Focus Cairo palettes apply custom theme colors', () => {
        const customTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#e66100',
                accentActiveControls: true,
            },
        });

        const managerCss = buildManagerCssForTheme(customTheme);
        assert(managerCss.includes('#0d1117'), 'Manager CSS must apply custom midnight surface');
        assert(managerCss.includes(customTheme.colors.focusAccent), 'Manager CSS must apply custom accent');
        assert(managerCss.includes('.nomon-manager-appearance-preview'), 'Manager CSS must include appearance preview styles');

        const previewPalette = getPreviewPalette(customTheme);
        assertEqual(previewPalette.overlaySurface, '#0d1117');
        assertEqual(previewPalette.focusAccent, customTheme.colors.focusAccent);

        const focusCss = buildFocusAppCss(customTheme);
        assert(focusCss.includes('#0d1117'), 'Focus CSS must apply custom midnight surface');
        assert(focusCss.includes(customTheme.colors.focusAccent), 'Focus CSS must apply custom accent');
        assert(!focusCss.includes('#121216'), 'Focus custom dark CSS must derive popover from custom surface');

        const ring = getTimerRingPalette(customTheme);
        const chart = getStatsChartPalette(customTheme);
        assertEqual(ring.breakArcRgb.length, 3);
        assertEqual(chart.barCurrentRgba.length, 4);
        assert(ring.focusArcRgb[0] > 0.7 && ring.focusArcRgb[2] < 0.2, 'Focus ring arc must reflect orange custom accent');
        assert(ring.timeRgba[0] > 0.9 && ring.timeRgba[1] > 0.9, 'Focus timer digits must stay crisp inkHighlight');
    });

    test('Manager, Focus, and visual extensions wire ThemeConfigService, ShellThemeService, and Appearance UI cleanly', async () => {
        const hubPagesSrc = await readTextFile('tools/manager/ui/hubPages.js');
        assert(hubPagesSrc.includes('preferences-desktop-appearance-symbolic'));
        assert(hubPagesSrc.includes('callbacks?.onShowAppearance?.()'));

        const winSrc = await readTextFile('tools/manager/ui/managerWindow.js');
        assert(winSrc.includes('preferences-desktop-appearance-symbolic'));
        assert(winSrc.includes("addShortcut('<Control>comma', 'appearance')"));
        assert(winSrc.includes('showAppearanceDialog('));
        assert(winSrc.includes('setThemeConfig('));
        assert(!winSrc.includes('Adw.ColorScheme.PREFER_DARK'));

        const appearanceSrc = await readTextFile('tools/manager/ui/appearanceDialog.js');
        assert(appearanceSrc.includes('Sync with GNOME theme'));
        assert(!appearanceSrc.includes('../services/'));

        const managerSrc = await readTextFile('tools/manager.js');
        assert(managerSrc.includes('new ThemeConfigService('));
        assert(managerSrc.includes('onShowAppearance:'));

        const focusSrc = await readTextFile('tools/focus.js');
        assert(focusSrc.includes('new ThemeConfigService('));

        const shellThemeSrc = await readTextFile('shared/shellThemeService.js');
        assert(
            shellThemeSrc.includes('_isPathLoadedOn(') &&
                shellThemeSrc.includes('get_custom_stylesheets'),
            'ShellThemeService must deduplicate stylesheets via get_custom_stylesheets() on theme replacement'
        );

        for (const slug of ['island', 'clip', 'command', 'focus', 'file', 'inset', 'touchpad', 'shelf']) {
            const extSrc = await readTextFile(`extensions/${slug}/extension.js`);
            assert(
                extSrc.includes(`new ShellThemeService(this._tracker, '${slug}'`),
                `extensions/${slug}/extension.js must instantiate ShellThemeService for '${slug}'`
            );
        }
    });

    test('buildManagerCssForTheme emits all 10 ACCENT_PRESETS swatch rules and appearanceDialog avoids dynamic display CssProviders', async () => {
        const css = buildManagerCssForTheme({dark: true, highContrast: false});
        assertEqual(ACCENT_PRESETS.length, 10, 'Expected 10 curated accent presets');
        for (const preset of ACCENT_PRESETS) {
            assert(
                css.includes(`button.nomon-manager-swatch-${preset.id}`),
                `Manager CSS must define button.nomon-manager-swatch-${preset.id}`
            );
            assert(
                css.includes(`background-color: ${preset.dark};`),
                `Manager CSS must define swatch color ${preset.dark} for ${preset.id}`
            );
        }

        const appearanceSrc = await readTextFile('tools/manager/ui/appearanceDialog.js');
        assert(
            appearanceSrc.includes('nomon-manager-swatch-${preset.id}'),
            'appearanceDialog.js must still apply nomon-manager-swatch-${preset.id} class to swatch buttons'
        );
        assert(
            !appearanceSrc.includes('new Gtk.CssProvider(') &&
                !appearanceSrc.includes('add_provider_for_display') &&
                !appearanceSrc.includes('remove_provider_for_display'),
            'appearanceDialog.js must not add or remove per-swatch Gtk.CssProviders on Gdk.Display'
        );
    });

    test('NomonManagerWindow guards synchronous notify::dark re-entrancy, skips redundant CSS reloads and preview redraws, and keeps open Appearance dialog synced', () => {
        const tracker = new ResourceTracker();
        const handlers = new Map();
        let nextId = 1;
        let shouldThrowOnScheme = false;

        const fakeStyleManager = {
            dark: true,
            high_contrast: false,
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
            set_color_scheme(scheme) {
                if (shouldThrowOnScheme)
                    throw new Error('simulated color scheme failure');
                // Simulate Adw.StyleManager synchronously changing dark & emitting notify::dark
                const nextDark = scheme === 4 ? true : scheme === 1 ? false : this.dark;
                if (nextDark !== this.dark) {
                    this.dark = nextDark;
                    for (const entry of handlers.values()) {
                        if (entry.signal === 'notify::dark')
                            entry.cb();
                    }
                }
            },
        };

        let cssLoadCalls = 0;
        let previewSetThemeCalls = 0;
        const settingsThemeUpdates = [];
        const dialogUpdates = [];
        const hubUpdates = [];

        const win = Object.create(NomonManagerWindow.prototype);
        win._tracker = tracker;
        win._styleManager = fakeStyleManager;
        win._themeConfig = DEFAULT_THEME_CONFIG;
        win._gnomeTheme = null;
        win._applyingColorScheme = false;
        win._themeState = resolveEffectiveTheme({
            systemTheme: fakeStyleManager,
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        win._lastAppliedCss = buildManagerCssForTheme(win._themeState);
        win._lastThemeFingerprint = null;
        win._window = {
            add_css_class() {},
            remove_css_class() {},
        };
        win._cssProvider = {
            load_from_string() {
                cssLoadCalls += 1;
            },
        };
        win._previewCard = {
            setTheme() {
                previewSetThemeCalls += 1;
            },
        };
        win._settingsPageOnThemeChange = nextTheme => {
            settingsThemeUpdates.push(nextTheme);
        };
        win._appearanceDialog = {
            update(cfg, theme, gnome) {
                dialogUpdates.push({cfg, theme, gnome});
            },
        };
        win._appearanceHub = {
            update(cfg, theme, gnome) {
                hubUpdates.push({cfg, theme, gnome});
            },
        };

        win._bindStyleManager();
        // Prime initial fingerprint
        win._syncTheme();
        assertEqual(cssLoadCalls, 0, 'Unchanged initial CSS must not trigger load_from_string');
        assertEqual(previewSetThemeCalls, 1, 'Initial fingerprint sync sets preview theme once');
        assertEqual(settingsThemeUpdates.length, 1, 'Initial fingerprint sync forwards theme to embedded settings page once');

        // Switch mode from system -> dark while system is already dark: CSS & preview unchanged, dialog still updates
        dialogUpdates.length = 0;
        hubUpdates.length = 0;
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.DARK});
        assertEqual(cssLoadCalls, 0, 'No-op CSS switch (system -> dark while dark) must skip load_from_string');
        assertEqual(previewSetThemeCalls, 1, 'No-op theme switch must skip previewCard.setTheme');
        assertEqual(settingsThemeUpdates.length, 1, 'No-op theme switch must skip embedded settings page theme update');
        assertEqual(dialogUpdates.length, 1, 'Open Appearance dialog must still update on no-op CSS config change');
        assertEqual(dialogUpdates[0].cfg.mode, THEME_MODES.DARK);
        assertEqual(hubUpdates.length, 1, 'Appearance hub must still update on no-op CSS config change');

        // Switch dark -> light (triggers synchronous notify::dark inside set_color_scheme)
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT});
        assertEqual(cssLoadCalls, 1, 'Synchronous notify::dark during setThemeConfig must load CSS exactly once');
        assertEqual(previewSetThemeCalls, 2, 'Preview card must redraw exactly once on dark -> light switch');
        assertEqual(settingsThemeUpdates.length, 2, 'Embedded settings page must receive theme update on dark -> light switch');
        assertEqual(settingsThemeUpdates[1].dark, false, 'Forwarded theme must reflect light mode');
        assertEqual(win._applyingColorScheme, false);

        // Repeated identical light config must skip CSS reload and preview redraw
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT});
        assertEqual(cssLoadCalls, 1, 'Repeated identical theme config must not reload CSS');
        assertEqual(previewSetThemeCalls, 2, 'Repeated identical theme config must not redraw preview');
        assertEqual(settingsThemeUpdates.length, 2, 'Repeated identical theme config must not notify embedded settings page');

        // Disposing embedded settings page clears theme callback so later theme changes are ignored
        win._disposeSettingsPage();
        assertEqual(win._settingsPageOnThemeChange, null, '_disposeSettingsPage must clear _settingsPageOnThemeChange');
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.DARK});
        assertEqual(settingsThemeUpdates.length, 2, 'Disposed embedded settings page must not receive further theme updates');
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT});

        // Exception in set_color_scheme must still reset _applyingColorScheme in finally
        shouldThrowOnScheme = true;
        let threw = false;
        try {
            win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.DARK});
        } catch {
            threw = true;
        }
        assert(threw, 'Expected simulated set_color_scheme error to propagate');
        assertEqual(win._applyingColorScheme, false, '_applyingColorScheme must reset in finally after error');

        tracker.dispose();
    });

    test('NomonFocusWindow guards synchronous notify::dark re-entrancy and skips redundant CSS reloads and Cairo queue_draw', () => {
        const tracker = new ResourceTracker();
        const handlers = new Map();
        let nextId = 1;

        const fakeStyleManager = {
            dark: true,
            high_contrast: false,
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
            set_color_scheme(scheme) {
                const nextDark = scheme === 4 ? true : scheme === 1 ? false : this.dark;
                if (nextDark !== this.dark) {
                    this.dark = nextDark;
                    for (const entry of handlers.values()) {
                        if (entry.signal === 'notify::dark')
                            entry.cb();
                    }
                }
            },
        };

        let cssLoadCalls = 0;
        let ringSetThemeCalls = 0;
        let chartSetThemeCalls = 0;
        let heatmapSetThemeCalls = 0;

        const win = Object.create(NomonFocusWindow.prototype);
        win._tracker = tracker;
        win._styleManager = fakeStyleManager;
        win._themeConfig = DEFAULT_THEME_CONFIG;
        win._gnomeTheme = null;
        win._applyingColorScheme = false;
        win._themeState = resolveEffectiveTheme({
            systemTheme: fakeStyleManager,
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        win._lastAppliedCss = buildFocusAppCss(win._themeState);
        win._lastThemeFingerprint = null;
        win._window = {
            add_css_class() {},
            remove_css_class() {},
        };
        win._cssProvider = {
            load_from_string() {
                cssLoadCalls += 1;
            },
        };
        win._ring = {
            setTheme() {
                ringSetThemeCalls += 1;
            },
        };
        win._chart = {
            setTheme() {
                chartSetThemeCalls += 1;
            },
        };
        win._heatmapWidget = {
            setTheme() {
                heatmapSetThemeCalls += 1;
            },
        };

        win._bindStyleManager();
        win._syncTheme();
        assertEqual(cssLoadCalls, 0);
        assertEqual(ringSetThemeCalls, 1);
        assertEqual(chartSetThemeCalls, 1);
        assertEqual(heatmapSetThemeCalls, 1);

        // No-op switch (system -> dark while dark) skips CSS reload and Cairo redraws
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.DARK});
        assertEqual(cssLoadCalls, 0);
        assertEqual(ringSetThemeCalls, 1);
        assertEqual(chartSetThemeCalls, 1);
        assertEqual(heatmapSetThemeCalls, 1);

        // Polarity change (dark -> light) triggers synchronous notify::dark but reloads once
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT});
        assertEqual(cssLoadCalls, 1, 'Focus window must call load_from_string once on polarity change');
        assertEqual(ringSetThemeCalls, 2, 'Timer ring must redraw once on polarity change');
        assertEqual(chartSetThemeCalls, 2, 'Stats chart must redraw once on polarity change');
        assertEqual(heatmapSetThemeCalls, 2, 'Heatmap must redraw once on polarity change');

        // Repeated identical light theme skips CSS reload and Cairo redraws
        win.setThemeConfig({...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT});
        assertEqual(cssLoadCalls, 1);
        assertEqual(ringSetThemeCalls, 2);
        assertEqual(chartSetThemeCalls, 2);
        assertEqual(heatmapSetThemeCalls, 2);

        tracker.dispose();
    });

    test('getThemeFingerprint() is deterministic and distinguishes theme states cleanly', () => {
        assertEqual(getThemeFingerprint(null), '');
        assertEqual(getThemeFingerprint(undefined), '');

        const darkA = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const darkB = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {...DEFAULT_THEME_CONFIG, mode: THEME_MODES.DARK},
        });
        const light = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: {...DEFAULT_THEME_CONFIG, mode: THEME_MODES.LIGHT},
        });
        const highContrastDark = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const customAccent = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                ...DEFAULT_THEME_CONFIG,
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#ff9f43',
            },
        });

        assertEqual(getThemeFingerprint(darkA), getThemeFingerprint(darkB));
        assert(getThemeFingerprint(darkA) !== '', 'Resolved dark theme must produce non-empty fingerprint');
        assert(getThemeFingerprint(darkA) !== getThemeFingerprint(light), 'Dark and light fingerprints must differ');
        assert(
            getThemeFingerprint(darkA) !== getThemeFingerprint(highContrastDark),
            'Standard and high-contrast fingerprints must differ'
        );
        assert(
            getThemeFingerprint(darkA) !== getThemeFingerprint(customAccent),
            'Default and custom-accent fingerprints must differ'
        );
    });

    test('buildExtensionThemeOverrideCss covers every color-bearing .nomon-island-* class in extensions/island/stylesheet.css across light, HC, and custom themes', async () => {
        const stylesheet = await readTextFile('extensions/island/stylesheet.css');
        const stripped = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
        const colorPropRe = /(?:^|;|\s)(?:color|background-color|background|border-color|border|border-top-color|border-bottom-color|border-left-color|border-right-color|border-top|border-bottom|border-left|border-right|box-shadow|-barlevel-background-color|-barlevel-active-background-color|-barlevel-border-color|-barlevel-active-border-color|caret-color|selected-color|selection-background-color)\s*:\s*([^;]+)/gi;
        const containerModifiers = new Set([
            '.nomon-island-theme-light',
            '.nomon-island-theme-high-contrast',
            '.nomon-island-light',
            '.nomon-island-high-contrast',
        ]);

        const colorBearingClasses = new Set();
        const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
        let match;
        while ((match = ruleRe.exec(stripped)) !== null) {
            const [, selectorBlock, body] = match;
            colorPropRe.lastIndex = 0;
            if (!colorPropRe.test(body))
                continue;
            const classes = selectorBlock.match(/\.nomon-island-[A-Za-z0-9_-]+/g) ?? [];
            for (const cls of classes) {
                if (!containerModifiers.has(cls))
                    colorBearingClasses.add(cls);
            }
        }

        assert(colorBearingClasses.size > 200, `Expected >200 color-bearing Island classes, found ${colorBearingClasses.size}`);

        const customTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: 'orange',
                accentActiveControls: true,
            },
        });
        const lightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const hcDarkTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const hcLightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });

        for (const [label, theme] of [
            ['custom', customTheme],
            ['light', lightTheme],
            ['hc-dark', hcDarkTheme],
            ['hc-light', hcLightTheme],
        ]) {
            const css = buildExtensionThemeOverrideCss('island', theme);
            assertScopedBalancedCss(css, 'island');
            const coveredClasses = new Set(css.match(/\.nomon-island-[A-Za-z0-9_-]+/g) ?? []);
            const missing = [...colorBearingClasses].filter(cls => !coveredClasses.has(cls)).sort();
            assertDeepEqual(
                missing,
                [],
                `Uncovered color-bearing .nomon-island-* classes in ${label} buildIslandOverrideCss: ${missing.join(', ')}`
            );
        }

        const islandCss = buildExtensionThemeOverrideCss('island', customTheme);

        // Verify ShelfDropOverlay uses canonical ISLAND_THEME_CLASSES constants exclusively
        const dropOverlaySrc = await readTextFile('extensions/island/ui/shelfDropOverlay.js');
        assert(
            dropOverlaySrc.includes('ISLAND_THEME_CLASSES.LIGHT') &&
                dropOverlaySrc.includes('ISLAND_THEME_CLASSES.HIGH_CONTRAST'),
            'shelfDropOverlay.js must apply canonical ISLAND_THEME_CLASSES constants'
        );
        assert(
            !dropOverlaySrc.includes('nomon-island-light') &&
                !dropOverlaySrc.includes('nomon-island-high-contrast'),
            'shelfDropOverlay.js must not reference non-canonical nomon-island-light or nomon-island-high-contrast classes'
        );

        // Verify active audio device icon & checkmark use inkOnActive while inactive rows use inkPrimary / focusAccent
        assert(
            islandCss.includes('.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active .nomon-island-audio-device-icon') &&
                islandCss.includes('.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active.nomon-island-audio-device-btn-active .nomon-island-audio-device-check') &&
                islandCss.includes(`color: ${customTheme.colors.inkOnActive};`),
            'Active audio device icon and checkmark must use inkOnActive in runtime overrides'
        );
        assert(
            stylesheet.includes('.nomon-island-audio-device-btn-active .nomon-island-audio-device-icon') &&
                stylesheet.includes('.nomon-island-audio-device-btn-active .nomon-island-audio-device-check'),
            'Static Island stylesheet must style active audio device icon and checkmark to inherit active foreground'
        );
    });

    test('Light mode swatch CSS uses preset.light, Appearance dialog applies progressive disclosure and focus-out hex commit, and managerWindow avoids close-request on Adw.Dialog', async () => {
        const lightCss = buildManagerCssForTheme({dark: false, highContrast: false});
        for (const preset of ACCENT_PRESETS) {
            assert(
                lightCss.includes(`button.nomon-manager-swatch-${preset.id} {\n    background-color: ${preset.light};\n}`),
                `Light mode Manager CSS must use preset.light (${preset.light}) for ${preset.id}`
            );
        }

        const appearanceSrc = await readTextFile('tools/manager/ui/appearanceDialog.js');
        assert(appearanceSrc.includes('surfaceGroup.visible = !syncing;'), 'appearanceDialog must hide surfaceGroup when syncing');
        assert(appearanceSrc.includes('accentGroup.visible = !syncing;'), 'appearanceDialog must hide accentGroup when syncing');
        assert(appearanceSrc.includes('customSurfaceRow.visible = isCustomSurface;'), 'appearanceDialog must only show customSurfaceRow for custom preset');
        assert(appearanceSrc.includes('customAccentRow.visible = isCustomAccent;'), 'appearanceDialog must only show customAccentRow for custom accent');
        assert(appearanceSrc.includes('swatchRow.sensitive = !syncing;'), 'appearanceDialog must keep swatch buttons clickable across accent modes');
        assert(appearanceSrc.includes('Gtk.EventControllerFocus'), 'createColorPickerControl must attach Gtk.EventControllerFocus');
        assert(appearanceSrc.includes("'leave'"), 'createColorPickerControl must commit hex on focus leave');
        assert(appearanceSrc.includes('onClosed = null'), 'showAppearanceDialog must accept unified onClosed callback');

        const winSrc = await readTextFile('tools/manager/ui/managerWindow.js');
        const showMethodStart = winSrc.indexOf('showAppearanceDialog(');
        const showMethodEnd = winSrc.indexOf('setThemeConfig(', showMethodStart);
        assert(showMethodStart >= 0 && showMethodEnd > showMethodStart, 'Expected showAppearanceDialog method in managerWindow.js');
        const showMethodBody = winSrc.slice(showMethodStart, showMethodEnd);
        assert(showMethodBody.includes('onClosed:'), 'managerWindow.showAppearanceDialog must pass onClosed callback');
        assert(
            !showMethodBody.includes('close-request'),
            'managerWindow.showAppearanceDialog must not connect unsupported close-request signal on Adw.Dialog'
        );
    });

    test('Custom surface presets propagate to Touchpad preview colors, desktop backdrop, and Manager CSS status rules', () => {
        const midnightDark = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                mode: THEME_MODES.DARK,
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: 'purple',
            },
        });
        const touchpadMidnight = resolveTouchpadPreviewColors(midnightDark);
        assertDeepEqual(
            touchpadMidnight.surfaceBase,
            parseColorToRgba(SURFACE_PRESET_SPECS[THEME_SURFACE_PRESETS.MIDNIGHT].darkHex),
            'Touchpad preview surfaceBase must reflect Midnight dark preset'
        );

        const customLight = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: {
                mode: THEME_MODES.LIGHT,
                surfacePreset: THEME_SURFACE_PRESETS.CUSTOM,
                customSurfaceHex: '#f5f0e6',
            },
        });
        const touchpadCustomLight = resolveTouchpadPreviewColors(customLight);
        assertDeepEqual(
            touchpadCustomLight.surfaceBase,
            parseColorToRgba('#f5f0e6'),
            'Touchpad preview surfaceBase must reflect custom light surface'
        );

        const rgbaCalls = [];
        const recordingCr = {
            save() {},
            restore() {},
            clip() {},
            newSubPath() {},
            arc() {},
            closePath() {},
            setSource() {},
            paint() {},
            rectangle() {},
            fill() {},
            fillPreserve() {},
            setLineWidth() {},
            stroke() {},
            setSourceRGBA(r, g, b, a) {
                rgbaCalls.push([r, g, b, a]);
            },
        };
        drawDesktopBackdrop(recordingCr, 320, 180, {
            showTopBar: true,
            showDock: true,
            theme: midnightDark,
        });
        const [mr, mg, mb] = parseColorToRgba(midnightDark.colors.surfaceBase);
        assert(
            rgbaCalls.some(([r, g, b, a]) =>
                Math.abs(r - mr) < 1e-6 && Math.abs(g - mg) < 1e-6 && Math.abs(b - mb) < 1e-6 && Math.abs(a - 0.86) < 1e-6
            ),
            'drawDesktopBackdrop top bar must reflect Midnight dark surfaceBase'
        );
        assert(
            rgbaCalls.some(([r, g, b, a]) =>
                Math.abs(r - mr) < 1e-6 && Math.abs(g - mg) < 1e-6 && Math.abs(b - mb) < 1e-6 && Math.abs(a - 0.88) < 1e-6
            ),
            'drawDesktopBackdrop dock must reflect Midnight dark surfaceBase'
        );

        const css = buildManagerCssForTheme(midnightDark);
        const recordingBlocks = css.match(/button\.nomon-manager-keycap-recording(?:\s*,|\s*\{)/g) ?? [];
        assertEqual(recordingBlocks.length, 1, 'Manager CSS must contain only one recording keycap rule');
        assert(
            css.includes(`color: ${midnightDark.colors.focusAccent};\n    border-color: ${midnightDark.colors.focusAccent};`),
            'Manager CSS recording keycap rule must use custom focusAccent for text color'
        );
    });

    test('buildExtensionThemeOverrideCss covers every color-bearing .nomon-<slug>-* class across all 8 registered extensions', async () => {
        const REGISTERED_SLUGS = ['island', 'clip', 'command', 'focus', 'file', 'inset', 'touchpad', 'shelf'];
        const colorPropRe = /(?:^|;|\s)(?:color|background-color|background|border-color|border|border-top-color|border-bottom-color|border-left-color|border-right-color|border-top|border-bottom|border-left|border-right|box-shadow|-barlevel-background-color|-barlevel-active-background-color|-barlevel-border-color|-barlevel-active-border-color|caret-color|selected-color|selection-background-color)\s*:\s*([^;]+)/gi;
        const colorValueRe = /#[0-9a-f]{3,8}\b|rgba?\s*\(/i;
        const containerModifiers = new Set([
            '.nomon-island-theme-light',
            '.nomon-island-theme-high-contrast',
            '.nomon-island-light',
            '.nomon-island-high-contrast',
        ]);

        // Purity contract: shared/shellThemeCssLogic.js must never import gi:// or resource:///
        const cssLogicSrc = await readTextFile('shared/shellThemeCssLogic.js');
        assert(
            !/from\s+['"](?:gi:\/\/|resource:\/\/\/)/.test(cssLogicSrc),
            'shared/shellThemeCssLogic.js must remain pure with zero gi:// or resource:/// imports'
        );

        const defaultDark = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const lightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const hcDarkTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const hcLightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: true},
            themeConfig: DEFAULT_THEME_CONFIG,
        });
        const customTheme = resolveEffectiveTheme({
            systemTheme: {dark: true, highContrast: false},
            themeConfig: {
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: 'orange',
                accentActiveControls: true,
            },
        });

        for (const slug of REGISTERED_SLUGS) {
            assertEqual(
                buildExtensionThemeOverrideCss(slug, defaultDark),
                '',
                `${slug} must return empty CSS for default dark theme with no custom colors`
            );

            const stylesheet = await readTextFile(`extensions/${slug}/stylesheet.css`);
            const stripped = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
            const classRe = new RegExp(`\\.nomon-${slug}-[A-Za-z0-9_-]+`, 'g');
            const colorBearingClasses = new Set();
            const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
            let match;
            while ((match = ruleRe.exec(stripped)) !== null) {
                const [, selectorBlock, body] = match;
                colorPropRe.lastIndex = 0;
                let propMatch;
                let hasColorValue = false;
                while ((propMatch = colorPropRe.exec(body)) !== null) {
                    if (colorValueRe.test(propMatch[1])) {
                        hasColorValue = true;
                        break;
                    }
                }
                if (!hasColorValue)
                    continue;
                const classes = selectorBlock.match(classRe) ?? [];
                for (const cls of classes) {
                    if (!containerModifiers.has(cls))
                        colorBearingClasses.add(cls);
                }
            }

            assert(
                colorBearingClasses.size > 0,
                `Expected at least one color-bearing .nomon-${slug}-* class in extensions/${slug}/stylesheet.css`
            );

            const boostRe = new RegExp(`(\\.nomon-${slug}-[A-Za-z0-9_-]+)\\1\\1\\1`);
            for (const [label, theme] of [
                ['light', lightTheme],
                ['hc-dark', hcDarkTheme],
                ['hc-light', hcLightTheme],
                ['custom', customTheme],
            ]) {
                const css = buildExtensionThemeOverrideCss(slug, theme);
                assertScopedBalancedCss(css, slug);
                assert(
                    boostRe.test(css),
                    `${slug} ${label} CSS must boost selector specificity with 4x repeated class`
                );
                const coveredClasses = new Set(css.match(classRe) ?? []);
                const missing = [...colorBearingClasses].filter(cls => !coveredClasses.has(cls)).sort();
                assertDeepEqual(
                    missing,
                    [],
                    `Uncovered color-bearing .nomon-${slug}-* classes in ${label} override CSS: ${missing.join(', ')}`
                );
            }
        }

        // Targeted semantic & cascade-order checks for newly covered Clip, File, Focus, and Shelf selectors
        const clipLightCss = buildExtensionThemeOverrideCss('clip', lightTheme);
        assert(
            clipLightCss.indexOf('nomon-clip-clear-confirm') > clipLightCss.indexOf('nomon-clip-icon-btn,'),
            'Clip override CSS must declare .nomon-clip-clear-confirm after .nomon-clip-icon-btn'
        );
        assert(
            clipLightCss.indexOf('nomon-clip-detail-feedback-success') > clipLightCss.indexOf('nomon-clip-detail-feedback'),
            'Clip override CSS must declare .nomon-clip-detail-feedback-success after .nomon-clip-detail-feedback'
        );
        assert(
            clipLightCss.indexOf('nomon-clip-row-btn-delete:hover') > clipLightCss.indexOf('nomon-clip-row-btn:hover'),
            'Clip override CSS must declare .nomon-clip-row-btn-delete:hover after .nomon-clip-row-btn:hover'
        );
        assert(
            clipLightCss.includes(`color: ${lightTheme.colors.semanticWarning};`),
            'Clip light override CSS must apply semanticWarning to incognito banner label'
        );
        assert(
            clipLightCss.includes(`color: ${lightTheme.colors.semanticDanger};`),
            'Clip light override CSS must apply semanticDanger to danger controls and feedback'
        );

        const fileLightCss = buildExtensionThemeOverrideCss('file', lightTheme);
        assert(
            fileLightCss.includes('.nomon-file-tooltip-warn') &&
                fileLightCss.includes(`color: ${lightTheme.colors.semanticWarning};`),
            'File light override CSS must style .nomon-file-tooltip-warn with semanticWarning'
        );

        const focusHcCss = buildExtensionThemeOverrideCss('focus', hcLightTheme);
        assert(
            focusHcCss.includes('.nomon-focus-capsule-paused') &&
                focusHcCss.includes(`border: 2px solid ${hcLightTheme.colors.borderSubtle};`),
            'Focus HC override CSS must style .nomon-focus-capsule-paused with 2px borderSubtle'
        );

        const shelfLightCss = buildExtensionThemeOverrideCss('shelf', lightTheme);
        for (const cls of ['.nomon-shelf-surface', '.nomon-shelf-slot', '.nomon-shelf-slot-label', '.nomon-shelf-slot-missing']) {
            assert(shelfLightCss.includes(cls), `Shelf light override CSS must cover ${cls}`);
        }
    });

    test('Island stylesheet defines Light+HC dark borders for shelf elements and aligns drop drawer selectors with ISLAND_THEME_CLASSES', async () => {
        const stylesheet = await readTextFile('extensions/island/stylesheet.css');
        const stripped = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '');

        assert(
            !/\.nomon-island-light\b/.test(stripped),
            'extensions/island/stylesheet.css must not use legacy .nomon-island-light class'
        );
        assert(
            !/\.nomon-island-high-contrast\b/.test(stripped),
            'extensions/island/stylesheet.css must not use legacy .nomon-island-high-contrast class'
        );

        assert(
            stripped.includes('.nomon-island-shelf-drop-drawer.nomon-island-theme-light'),
            'Island stylesheet must use canonical .nomon-island-theme-light on .nomon-island-shelf-drop-drawer'
        );
        assert(
            stripped.includes('.nomon-island-shelf-drop-drawer.nomon-island-theme-high-contrast'),
            'Island stylesheet must use canonical .nomon-island-theme-high-contrast on .nomon-island-shelf-drop-drawer'
        );

        const lightHcShelfRule = /\.nomon-island-theme-light\.nomon-island-theme-high-contrast\s+\.nomon-island-shelf-section[\s\S]*?\{([^}]*)\}/.exec(stripped);
        assert(
            Boolean(lightHcShelfRule),
            'Island stylesheet must define a combined .nomon-island-theme-light.nomon-island-theme-high-contrast rule for .nomon-island-shelf-section'
        );
        assert(
            lightHcShelfRule[0].includes('.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-shelf-slot'),
            'Island Light+HC shelf rule must also target .nomon-island-shelf-slot'
        );
        assert(
            lightHcShelfRule[0].includes('.nomon-island-shelf-drop-drawer.nomon-island-theme-light.nomon-island-theme-high-contrast'),
            'Island Light+HC shelf rule must also target .nomon-island-shelf-drop-drawer'
        );
        assert(
            /border\s*:\s*1px\s+solid\s+#000000\s*;/.test(lightHcShelfRule[1]),
            'Island Light+HC shelf rule must apply border: 1px solid #000000'
        );
    });

    test('ThemeConfigService respects extra.dark and extra.highContrast from Adw.StyleManager and preserves GSettings fallback', () => {
        const tracker = new ResourceTracker();
        try {
            const iface = makeFakeGSettings({'color-scheme': 'default', 'accent-color': 'blue'});
            const a11y = makeFakeGSettings({'high-contrast': false});
            let extra = {dark: false, highContrast: true};

            const svc = new ThemeConfigService(tracker, {
                interfaceSettings: iface,
                a11ySettings: a11y,
                getExtraGnomeTheme: () => extra,
                autoLoad: false,
                watchFile: false,
            });

            const adwState = svc.getGnomeThemeState();
            assertEqual(adwState.colorScheme, 'default');
            assertEqual(adwState.dark, false, 'extra.dark=false must override default color-scheme');
            assertEqual(adwState.highContrast, true, 'extra.highContrast=true must override GSettings high-contrast');

            extra = {};
            const fallbackState = svc.getGnomeThemeState();
            assertEqual(fallbackState.dark, true, 'Missing extra.dark must preserve GSettings fallback');
            assertEqual(fallbackState.highContrast, false, 'Missing extra.highContrast must preserve GSettings fallback');
        } finally {
            tracker.dispose();
        }
    });
});
