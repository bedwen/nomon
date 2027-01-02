/**
 * tests/manager.test.js
 *
 * Unit tests for Nomon Manager:
 * - Extension filtering (@nomon.local), merging, sorting, status/state mapping,
 *   disable-user-extensions awareness, and preferences availability
 * - Open/Closed PreviewRegistry resolution & custom registration
 * - Pure Cairo mini GNOME desktop vector preview smoke tests
 * - Scoped design-token CSS generation and ShellDbusService / ShellSettingsService contracts
 */

import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    runSuites,
    sleep,
    test,
} from './harness.js';
import {
    NOMON_COLORS,
    NOMON_DESIGN_TOKENS,
    NOMON_HIGH_CONTRAST_DARK_COLORS,
    NOMON_HIGH_CONTRAST_LIGHT_COLORS,
    NOMON_LIGHT_COLORS,
} from '../shared/designTokens.js';
import {execCommand, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {ThemeConfigService} from '../shared/themeConfigService.js';
import {
    EXTENSION_PRESETS,
    EXT_STATE,
    filterExtensionsForSidebar,
    formatBulkUpdateSummary,
    formatManagerDisplayName,
    formatVersion,
    getUpdatableRepoExtensions,
    hasExtensionUpdate,
    hasRepoUpdate,
    isInstalledRepoExtension,
    isNomonUuid,
    isValidExtensionSlug,
    isValidNomonUuid,
    mergeAndSortExtensions,
    resolveExtensionBadge,
    resolveExtensionSecurityNotice,
    resolveExtensionStatus,
    resolvePrefsAvailability,
    resolveSelection,
    shouldShowStatusPill,
    unpackVariant,
} from '../tools/manager/logic/extensionModel.js';
import {PreviewRegistry} from '../tools/manager/logic/previewRegistry.js';
import {drawDesktopBackdrop, drawMiniWindow, getPreviewPalette, parseColorToRgba} from '../tools/manager/previews/cairoHelpers.js';
import {
    createNomonPreviewRegistry,
    drawClipPreview,
    drawFilePreview,
    drawFocusPreview,
    drawGenericNomonPreview,
    drawInsetPreview,
    drawIslandPreview,
    drawSalahPreview,
    drawShelfPreview,
    drawTouchpadPreview,
} from '../tools/manager/previews/desktopPreviews.js';
import {ExtensionInstallService} from '../tools/manager/services/extensionInstallService.js';
import {
    DISABLE_USER_EXTENSIONS_KEY,
    RepoExtensionScanner,
    SHELL_BUS_NAME,
    SHELL_INTERFACE,
    SHELL_OBJECT_PATH,
    ShellDbusService,
    ShellSettingsService,
    removeInstalledExtensionDir,
} from '../tools/manager/services/shellDbusService.js';
import {
    COMMAND_TIMEOUT_MS,
    NomonManagerApp,
    STATE_CHANGE_DEBOUNCE_MS,
    resolveManagerRootDir,
} from '../tools/manager.js';
import {ButtonLoadingController} from '../tools/manager/ui/buttonLoading.js';
import {syncSecurityNoticeSection} from '../tools/manager/ui/detailSections.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {PreviewCard} from '../tools/manager/ui/previewCard.js';
import {buildExtensionSettingsPage} from '../tools/manager/ui/settings/index.js';
import {
    createBoundSwitchRow,
    createIntSpinRow,
    gdkRgbaToHex,
    hasSchemaKey,
    indexOfOption,
    makeStringList,
    parseHexToGdkRgba,
    safeSetStrv,
} from '../tools/manager/ui/settings/settingsHelpers.js';
import {
    buildTouchpadSettingsPage,
    resolveTouchpadPreviewColors,
} from '../tools/manager/ui/settings/touchpadSettingsPage.js';
import {buildManagerCss, buildManagerCssForTheme} from '../tools/manager/ui/styles.js';
import {applyToneClass, setButtonAccessibleLabel} from '../tools/manager/ui/uiHelpers.js';

describe('Nomon Manager - Extension Filtering, Merging, Sorting & Status Mapping', () => {
    test('isNomonUuid() strictly matches @nomon.local ecosystem extensions', () => {
        assertEqual(isNomonUuid('island@nomon.local'), true);
        assertEqual(isNomonUuid('inset@nomon.local'), true);
        assertEqual(isNomonUuid('future-tool@nomon.local'), true);
        assertEqual(isNomonUuid('  Island@NOMON.LOCAL  '), true);

        assertEqual(isNomonUuid('@nomon.local'), false);
        assertEqual(isNomonUuid('dash-to-dock@micxgx.gmail.com'), false);
        assertEqual(isNomonUuid('nomon.local'), false);
        assertEqual(isNomonUuid(''), false);
        assertEqual(isNomonUuid(null), false);
        assertEqual(isNomonUuid(undefined), false);
    });

    test('unpackVariant() unwraps GLib.Variant and passes plain JS values through', () => {
        assertEqual(unpackVariant(new GLib.Variant('s', 'Nomon Island')), 'Nomon Island');
        assertEqual(unpackVariant(new GLib.Variant('i', 1)), 1);
        assertEqual(unpackVariant(new GLib.Variant('b', true)), true);
        assertEqual(unpackVariant('plain'), 'plain');
        assertEqual(unpackVariant(null), null);
    });

    test('formatManagerDisplayName() strips leading "Nomon " prefix cleanly with safe fallbacks', () => {
        assertEqual(formatManagerDisplayName('Nomon Island'), 'Island');
        assertEqual(formatManagerDisplayName('Nomon Inset'), 'Inset');
        assertEqual(formatManagerDisplayName('nomon dock'), 'dock');
        assertEqual(formatManagerDisplayName('NOMON HUD'), 'HUD');
        assertEqual(formatManagerDisplayName('  Nomon   Floating Bar  '), 'Floating Bar');
        assertEqual(formatManagerDisplayName('Nomon\tPanel'), 'Panel');

        // Exact "Nomon" fallback when no remainder exists
        assertEqual(formatManagerDisplayName('Nomon'), 'Nomon');
        assertEqual(formatManagerDisplayName('  Nomon  '), 'Nomon');
        assertEqual(formatManagerDisplayName('nomon'), 'nomon');

        // Non-prefixed or partial-word names stay unchanged (trimmed)
        assertEqual(formatManagerDisplayName('Custom Tool'), 'Custom Tool');
        assertEqual(formatManagerDisplayName('My Nomon Tool'), 'My Nomon Tool');
        assertEqual(formatManagerDisplayName('Nomonize'), 'Nomonize');
        assertEqual(formatManagerDisplayName('Nomon-Bar'), 'Nomon-Bar');

        // Empty / null / non-string inputs return empty string
        assertEqual(formatManagerDisplayName(''), '');
        assertEqual(formatManagerDisplayName('   '), '');
        assertEqual(formatManagerDisplayName(null), '');
        assertEqual(formatManagerDisplayName(undefined), '');
        assertEqual(formatManagerDisplayName(42), '');
    });

    test('formatVersion() formats numeric versions and version names cleanly', () => {
        assertEqual(formatVersion(1), 'v1');
        assertEqual(formatVersion('2.1'), 'v2.1');
        assertEqual(formatVersion(1, '1.4.0'), 'v1.4.0');
        assertEqual(formatVersion(1, 'v2.0'), 'v2.0');
        assertEqual(formatVersion(null, null), 'v1');
    });

    test('resolveExtensionBadge() resolves Beta, Experimental, and Beta · Experimental badges cleanly', async () => {
        assertEqual(resolveExtensionBadge({beta: true}), 'Beta');
        assertEqual(resolveExtensionBadge({experimental: true}), 'Experimental');
        assertEqual(resolveExtensionBadge({beta: true, experimental: true}), 'Beta · Experimental');
        assertEqual(resolveExtensionBadge({beta: false}), null);
        assertEqual(resolveExtensionBadge({experimental: false}), null);
        assertEqual(resolveExtensionBadge({beta: false, experimental: false}), null);
        assertEqual(resolveExtensionBadge({}), null);
        assertEqual(resolveExtensionBadge(null, {beta: new GLib.Variant('b', true)}), 'Beta');
        assertEqual(resolveExtensionBadge(null, {experimental: new GLib.Variant('b', true)}), 'Experimental');
        assertEqual(
            resolveExtensionBadge(null, {
                beta: new GLib.Variant('b', true),
                experimental: new GLib.Variant('b', true),
            }),
            'Beta · Experimental'
        );
        assertEqual(resolveExtensionBadge(null, {beta: new GLib.Variant('b', false)}), null);
        assertEqual(resolveExtensionBadge(null, {experimental: new GLib.Variant('b', false)}), null);
        assertEqual(resolveExtensionBadge(null, null), null);

        const touchpadNotice = resolveExtensionSecurityNotice('touchpad@nomon.local');
        assert(Boolean(touchpadNotice), 'Expected security notice for touchpad@nomon.local');
        const noticeText = touchpadNotice.rows.map(r => `${r.title} ${r.subtitle}`).join(' ');
        assert(noticeText.includes('nomon-touchpad'), 'Expected nomon-touchpad group disclosure');
        assert(noticeText.includes('0640'), 'Expected MODE="0640" read-only disclosure');
        assert(noticeText.includes('evdev_helper.py'), 'Expected helper process disclosure');
        assertEqual(resolveExtensionSecurityNotice('island@nomon.local'), null);

        const salahMeta = JSON.parse(await readTextFile('extensions/salah/metadata.json'));
        const touchpadMeta = JSON.parse(await readTextFile('extensions/touchpad/metadata.json'));
        assert(!salahMeta.name.includes('(Experimental)'), 'salah metadata name must not duplicate (Experimental)');
        assert(!touchpadMeta.name.includes('(Experimental)'), 'touchpad metadata name must not duplicate (Experimental)');

        const merged = mergeAndSortExtensions(
            [
                {
                    slug: 'salah',
                    installedOnDisk: true,
                    meta: salahMeta,
                },
                {
                    slug: 'shelf',
                    installedOnDisk: true,
                    meta: {
                        uuid: 'shelf@nomon.local',
                        name: 'Nomon Shelf',
                        beta: true,
                        version: 1,
                    },
                },
                {
                    slug: 'touchpad',
                    installedOnDisk: true,
                    meta: touchpadMeta,
                },
                {
                    slug: 'island',
                    installedOnDisk: true,
                    meta: {
                        uuid: 'island@nomon.local',
                        name: 'Nomon Island',
                        version: 1,
                    },
                },
            ],
            {},
            {shellConnected: false}
        );
        const salah = merged.find(ext => ext.uuid === 'salah@nomon.local');
        const shelf = merged.find(ext => ext.uuid === 'shelf@nomon.local');
        const touchpad = merged.find(ext => ext.uuid === 'touchpad@nomon.local');
        const island = merged.find(ext => ext.uuid === 'island@nomon.local');
        assertEqual(salah.displayName, 'Salah');
        assertEqual(salah.badgeLabel, 'Experimental');
        assertEqual(shelf.badgeLabel, 'Beta');
        assertEqual(touchpad.displayName, 'Touchpad');
        assertEqual(touchpad.badgeLabel, 'Beta · Experimental');
        assertEqual(island.badgeLabel, null);
    });

    test('resolveExtensionStatus() maps all GNOME Shell states, errors, offline, and global disable', () => {
        const notInstalled = resolveExtensionStatus({
            installedOnDisk: false,
            shellInfo: null,
            shellConnected: true,
        });
        assertEqual(notInstalled.key, 'not-installed');
        assertEqual(notInstalled.label, 'Not Installed');
        assertEqual(notInstalled.canToggle, false);
        assertEqual(notInstalled.isInstalled, false);

        const offline = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: null,
            shellConnected: false,
        });
        assertEqual(offline.key, 'offline');
        assertEqual(offline.label, 'Offline');
        assertEqual(offline.canToggle, false);

        const restartRequired = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: null,
            shellConnected: true,
        });
        assertEqual(restartRequired.key, 'restart-required');
        assertEqual(restartRequired.label, 'Restart Required');
        assertEqual(restartRequired.tone, 'warning');
        assertEqual(restartRequired.canToggle, false);

        const enabled = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {state: new GLib.Variant('d', EXT_STATE.ACTIVE)},
            shellConnected: true,
            userExtensionsDisabled: false,
        });
        assertEqual(enabled.key, 'enabled');
        assertEqual(enabled.label, 'Enabled');
        assertEqual(enabled.tone, 'enabled');
        assertEqual(enabled.isActive, true);
        assertEqual(enabled.canToggle, true);

        const disabled = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {state: EXT_STATE.INACTIVE},
            shellConnected: true,
            userExtensionsDisabled: false,
        });
        assertEqual(disabled.key, 'disabled');
        assertEqual(disabled.label, 'Disabled');
        assertEqual(disabled.isActive, false);
        assertEqual(disabled.canToggle, true);

        const globallyDisabled = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {state: EXT_STATE.INACTIVE},
            shellConnected: true,
            userExtensionsDisabled: true,
        });
        assertEqual(globallyDisabled.key, 'paused');
        assertEqual(globallyDisabled.tone, 'warning');
        assertEqual(globallyDisabled.canToggle, false);

        const errored = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: EXT_STATE.ERROR,
                error: new GLib.Variant('s', 'SyntaxError: unexpected token'),
            },
            shellConnected: true,
        });
        assertEqual(errored.key, 'error');
        assertEqual(errored.label, 'Error');
        assertEqual(errored.tone, 'error');
        assertEqual(errored.hasError, true);
        assertEqual(errored.errorText, 'SyntaxError: unexpected token');

        const outOfDate = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {state: EXT_STATE.OUT_OF_DATE},
            shellConnected: true,
        });
        assertEqual(outOfDate.key, 'out-of-date');
        assertEqual(outOfDate.label, 'Out of Date');
        assertEqual(outOfDate.tone, 'warning');
        assertEqual(outOfDate.canToggle, false);
    });

    test('shouldShowStatusPill() hides redundant enabled/disabled pills and keeps actionable states visible', () => {
        assertEqual(shouldShowStatusPill({key: 'enabled'}), false);
        assertEqual(shouldShowStatusPill({key: 'disabled'}), false);
        assertEqual(shouldShowStatusPill(null), false);
        assertEqual(shouldShowStatusPill({}), false);

        assertEqual(shouldShowStatusPill({key: 'error'}), true);
        assertEqual(shouldShowStatusPill({key: 'out-of-date'}), true);
        assertEqual(shouldShowStatusPill({key: 'not-installed'}), true);
        assertEqual(shouldShowStatusPill({key: 'restart-required'}), true);
        assertEqual(shouldShowStatusPill({key: 'offline'}), true);
        assertEqual(shouldShowStatusPill({key: 'paused'}), true);
    });

    test('mergeAndSortExtensions() filters non-@nomon.local extensions, merges sources, and sorts deterministically', () => {
        const repoExts = [
            {
                slug: 'island',
                installedOnDisk: true,
                meta: {
                    uuid: 'island@nomon.local',
                    name: 'Nomon Island',
                    description: 'Floating capsule top bar.',
                    version: 1,
                },
            },
            {
                slug: 'inset',
                installedOnDisk: false,
                meta: {
                    uuid: 'inset@nomon.local',
                    name: 'Nomon Inset',
                    description: 'Padded tiling.',
                    version: 2,
                },
            },
            {
                slug: 'foreign',
                installedOnDisk: true,
                meta: {
                    uuid: 'other@example.org',
                    name: 'Foreign Extension',
                },
            },
        ];

        const shellExts = {
            'island@nomon.local': {
                state: new GLib.Variant('d', EXT_STATE.ACTIVE),
                hasPrefs: new GLib.Variant('b', true),
            },
            'dock@nomon.local': {
                name: new GLib.Variant('s', 'Nomon Dock'),
                description: new GLib.Variant('s', 'Installed outside repo.'),
                version: new GLib.Variant('d', 3),
                state: new GLib.Variant('d', EXT_STATE.INACTIVE),
                hasPrefs: new GLib.Variant('b', false),
            },
            'ubuntu-dock@ubuntu.com': {
                name: 'Ubuntu Dock',
                state: EXT_STATE.ACTIVE,
            },
        };

        const merged = mergeAndSortExtensions(repoExts, shellExts, {
            shellConnected: true,
            userExtensionsDisabled: false,
        });

        assertDeepEqual(
            merged.map(ext => ext.uuid),
            ['dock@nomon.local', 'inset@nomon.local', 'island@nomon.local']
        );

        const dock = merged[0];
        assertEqual(dock.name, 'Nomon Dock');
        assertEqual(dock.displayName, 'Dock');
        assertEqual(dock.inRepo, false);
        assertEqual(dock.inShell, true);
        assertEqual(dock.versionLabel, 'v3');
        assertEqual(dock.hasPrefs, false);

        const inset = merged[1];
        assertEqual(inset.name, 'Nomon Inset');
        assertEqual(inset.displayName, 'Inset');
        assertEqual(inset.status.key, 'not-installed');
        assertEqual(inset.inRepo, true);
        assertEqual(inset.inShell, false);

        const island = merged[2];
        assertEqual(island.name, 'Nomon Island');
        assertEqual(island.displayName, 'Island');
        assertEqual(island.status.key, 'enabled');
        assertEqual(island.hasPrefs, true);

        assertEqual(resolveSelection(merged, 'island@nomon.local'), 'island@nomon.local');
        assertEqual(resolveSelection(merged, 'missing@nomon.local'), 'dock@nomon.local');
        assertEqual(resolveSelection([], 'island@nomon.local'), null);
    });

    test('mergeAndSortExtensions() sorts deterministically by displayName with UUID tie-breaker', () => {
        const repoExts = [
            {
                slug: 'beta',
                installedOnDisk: true,
                meta: {
                    uuid: 'beta@nomon.local',
                    name: 'Beta Tool',
                },
            },
            {
                slug: 'alpha',
                installedOnDisk: true,
                meta: {
                    uuid: 'alpha@nomon.local',
                    name: 'Nomon Alpha',
                },
            },
            {
                slug: 'alpha-b',
                installedOnDisk: true,
                meta: {
                    uuid: 'alpha-b@nomon.local',
                    name: 'Alpha',
                },
            },
            {
                slug: 'nomon',
                installedOnDisk: true,
                meta: {
                    uuid: 'core@nomon.local',
                    name: 'Nomon',
                },
            },
        ];

        const merged = mergeAndSortExtensions(repoExts, {}, {shellConnected: false});
        assertDeepEqual(
            merged.map(ext => [ext.uuid, ext.name, ext.displayName]),
            [
                ['alpha-b@nomon.local', 'Alpha', 'Alpha'],
                ['alpha@nomon.local', 'Nomon Alpha', 'Alpha'],
                ['beta@nomon.local', 'Beta Tool', 'Beta Tool'],
                ['core@nomon.local', 'Nomon', 'Nomon'],
            ]
        );
    });

    test('mergeAndSortExtensions() propagates settingsSchema with installedMeta > repoMeta > null precedence', () => {
        const repoExts = [
            {
                slug: 'island',
                installedOnDisk: true,
                meta: {
                    uuid: 'island@nomon.local',
                    name: 'Nomon Island',
                    'settings-schema': 'org.gnome.shell.extensions.nomon-island-repo',
                },
            },
            {
                slug: 'clip',
                installedOnDisk: true,
                meta: {
                    uuid: 'clip@nomon.local',
                    name: 'Nomon Clip',
                    'settings-schema': '  org.gnome.shell.extensions.nomon-clip  ',
                },
            },
            {
                slug: 'inset',
                installedOnDisk: false,
                meta: {
                    uuid: 'inset@nomon.local',
                    name: 'Nomon Inset',
                    'settings-schema': '   ',
                },
            },
        ];

        const installedExts = [
            {
                uuid: 'island@nomon.local',
                installedOnDisk: true,
                meta: {
                    uuid: 'island@nomon.local',
                    name: 'Nomon Island',
                    'settings-schema': '  org.gnome.shell.extensions.nomon-island-installed  ',
                },
            },
            {
                uuid: 'clip@nomon.local',
                installedOnDisk: true,
                meta: {
                    uuid: 'clip@nomon.local',
                    name: 'Nomon Clip',
                    'settings-schema': '   ',
                },
            },
            {
                uuid: 'focus@nomon.local',
                installedOnDisk: true,
                meta: {
                    uuid: 'focus@nomon.local',
                    name: 'Nomon Focus',
                    'settings-schema': 'org.gnome.shell.extensions.nomon-focus',
                },
            },
        ];

        const shellExts = {
            'dock@nomon.local': {
                name: new GLib.Variant('s', 'Nomon Dock'),
                state: new GLib.Variant('d', EXT_STATE.INACTIVE),
            },
        };

        const merged = mergeAndSortExtensions(repoExts, shellExts, {
            shellConnected: true,
            installedExtensions: installedExts,
        });
        const byUuid = new Map(merged.map(ext => [ext.uuid, ext]));

        assertEqual(
            byUuid.get('island@nomon.local').settingsSchema,
            'org.gnome.shell.extensions.nomon-island-installed',
            'installedMeta settings-schema should take precedence over repoMeta'
        );
        assertEqual(
            byUuid.get('clip@nomon.local').settingsSchema,
            'org.gnome.shell.extensions.nomon-clip',
            'blank installedMeta settings-schema should fall back to trimmed repoMeta'
        );
        assertEqual(
            byUuid.get('focus@nomon.local').settingsSchema,
            'org.gnome.shell.extensions.nomon-focus',
            'installed-only extension should expose installedMeta settings-schema'
        );
        assertEqual(
            byUuid.get('inset@nomon.local').settingsSchema,
            null,
            'whitespace-only settings-schema should normalize to null'
        );
        assertEqual(
            byUuid.get('dock@nomon.local').settingsSchema,
            null,
            'extension without installedMeta or repoMeta settings-schema should normalize to null'
        );
    });

    test('resolvePrefsAvailability() returns accurate sensitivity and helpful subtitles', () => {
        const installedWithPrefs = {
            inShell: true,
            hasPrefs: true,
            status: {isInstalled: true},
        };
        assertEqual(resolvePrefsAvailability(installedWithPrefs, {shellConnected: true}).sensitive, true);
        assertEqual(resolvePrefsAvailability(installedWithPrefs, {shellConnected: false}).sensitive, false);

        const noPrefs = {
            inShell: true,
            hasPrefs: false,
            status: {isInstalled: true},
        };
        const noPrefsRes = resolvePrefsAvailability(noPrefs, {shellConnected: true});
        assertEqual(noPrefsRes.sensitive, false);
        assert(noPrefsRes.subtitle.includes('does not provide'), 'Expected helpful no-prefs subtitle');

        const notInstalled = {
            inShell: false,
            hasPrefs: false,
            status: {isInstalled: false},
        };
        const notInstalledRes = resolvePrefsAvailability(notInstalled, {shellConnected: true});
        assertEqual(notInstalledRes.sensitive, false);
        assert(notInstalledRes.subtitle.includes('Install'), 'Expected install hint subtitle');
    });
});

describe('Nomon Manager - PreviewRegistry & Pure Cairo Desktop Previews', () => {
    test('createNomonPreviewRegistry() resolves island, inset, unknown fallback, and custom registrations', () => {
        const registry = createNomonPreviewRegistry();

        assertEqual(registry.has('island@nomon.local'), true);
        assertEqual(registry.has('inset@nomon.local'), true);
        assertEqual(registry.has('file@nomon.local'), true);
        assertEqual(registry.has('clip@nomon.local'), true);
        assertEqual(registry.has('focus@nomon.local'), true);
        assertEqual(registry.has('shelf@nomon.local'), true);
        assertEqual(registry.has('salah@nomon.local'), true);
        assertEqual(registry.has('touchpad@nomon.local'), true);
        assertEqual(registry.has('future@nomon.local'), false);

        assertEqual(registry.resolve('island@nomon.local'), drawIslandPreview);
        assertEqual(registry.resolve('inset@nomon.local'), drawInsetPreview);
        assertEqual(registry.resolve('file@nomon.local'), drawFilePreview);
        assertEqual(registry.resolve('clip@nomon.local'), drawClipPreview);
        assertEqual(registry.resolve('focus@nomon.local'), drawFocusPreview);
        assertEqual(registry.resolve('shelf@nomon.local'), drawShelfPreview);
        assertEqual(registry.resolve('salah@nomon.local'), drawSalahPreview);
        assertEqual(registry.resolve('touchpad@nomon.local'), drawTouchpadPreview);
        assertEqual(registry.resolve('future@nomon.local'), drawGenericNomonPreview);
        assertEqual(registry.resolve(null), drawGenericNomonPreview);

        // Open/Closed custom registration
        const customRenderer = () => {};
        registry.register('hud@nomon.local', customRenderer);
        assertEqual(registry.has('hud@nomon.local'), true);
        assertEqual(registry.resolve('hud@nomon.local'), customRenderer);
        assertDeepEqual(registry.listRegisteredUuids(), [
            'island@nomon.local',
            'inset@nomon.local',
            'file@nomon.local',
            'clip@nomon.local',
            'command@nomon.local',
            'focus@nomon.local',
            'shelf@nomon.local',
            'salah@nomon.local',
            'touchpad@nomon.local',
            'hud@nomon.local',
        ]);

        assertEqual(registry.unregister('hud@nomon.local'), true);
        assertEqual(registry.resolve('hud@nomon.local'), drawGenericNomonPreview);

        assertThrows(() => new PreviewRegistry(null), 'fallback renderer');
        assertThrows(() => registry.register('', customRenderer), 'non-empty string');
        assertThrows(() => registry.register('bad@nomon.local', null), 'must be a function');
    });

    test('parseColorToRgba() parses all shared NOMON_COLORS hex and rgba tokens cleanly', () => {
        const [r, g, b, a] = parseColorToRgba(NOMON_COLORS.activeBg);
        assertEqual(r, 1);
        assertEqual(g, 1);
        assertEqual(b, 1);
        assertEqual(a, 1);

        for (const [token, value] of Object.entries(NOMON_COLORS)) {
            const parsed = parseColorToRgba(value);
            assertEqual(parsed.length, 4, `Token ${token} must produce 4 RGBA channels`);
            for (const channel of parsed) {
                assert(
                    Number.isFinite(channel) && channel >= 0 && channel <= 1,
                    `Token ${token} channel out of range: ${channel}`
                );
            }
        }
    });

    test('Cairo smoke test: all registered renderers and fallback draw cleanly without throwing', () => {
        const registry = createNomonPreviewRegistry();
        const uuids = [...registry.listRegisteredUuids(), 'unknown@nomon.local'];
        const sizes = [
            [440, 224],
            [240, 130],
            [0, 0],
            [-10, 40],
        ];

        for (const uuid of uuids) {
            const renderer = registry.resolve(uuid);
            for (const [w, h] of sizes) {
                const surface = new Cairo.ImageSurface(
                    Cairo.Format.ARGB32,
                    Math.max(1, w),
                    Math.max(1, h)
                );
                const cr = new Cairo.Context(surface);

                renderer(cr, w, h, {extension: {uuid, status: {isActive: true}}});
                renderer(cr, w, h, {extension: {uuid, status: {isActive: false}}});
            }
        }
    });

    test('drawShelfPreview() renders cleanly across dark, light, and high-contrast themes', () => {
        const themes = [
            {dark: true, highContrast: false},
            {dark: false, highContrast: false},
            {dark: true, highContrast: true},
            {dark: false, highContrast: true},
        ];

        const lineWidthsByVariant = new Map();
        for (const theme of themes) {
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 440, 224);
            const realCr = new Cairo.Context(surface);
            const lineWidths = [];
            const spyCr = new Proxy(realCr, {
                get(target, prop) {
                    if (prop === 'setLineWidth') {
                        return w => {
                            lineWidths.push(w);
                            return target.setLineWidth(w);
                        };
                    }
                    const val = target[prop];
                    return typeof val === 'function' ? val.bind(target) : val;
                },
            });

            drawShelfPreview(spyCr, 440, 224, {
                extension: {uuid: 'shelf@nomon.local', status: {isActive: true}},
                theme,
            });
            drawShelfPreview(realCr, 440, 224, {
                extension: {uuid: 'shelf@nomon.local', status: {isActive: false}},
                theme,
            });

            const key = `${theme.dark ? 'dark' : 'light'}-${theme.highContrast ? 'hc' : 'std'}`;
            lineWidthsByVariant.set(key, Math.max(...lineWidths));
        }

        assert(
            lineWidthsByVariant.get('dark-hc') > lineWidthsByVariant.get('dark-std'),
            'High-contrast dark Shelf preview must use thicker borders than standard dark'
        );
        assert(
            lineWidthsByVariant.get('light-hc') > lineWidthsByVariant.get('light-std'),
            'High-contrast light Shelf preview must use thicker borders than standard light'
        );
    });
});

describe('Nomon Manager - Design-Token CSS & Services Contracts', () => {
    test('buildManagerCss() generates scoped .nomon-manager-* rules using shared design tokens', () => {
        const css = buildManagerCss(NOMON_DESIGN_TOKENS);
        assert(css.includes('window.nomon-manager-window'), 'CSS must scope window class');
        assert(css.includes('border-radius: 20px'), 'CSS must apply soft rounded window corners');
        assert(
            css.includes("font-family: 'Adwaita Sans', 'Ubuntu Sans', 'Inter', sans-serif"),
            'CSS must apply native Adwaita Sans / Ubuntu Sans / Inter font stack'
        );
        assert(
            css.includes('window.nomon-manager-window .boxed-list row'),
            'CSS must apply the UI font stack cleanly to boxed-list rows'
        );
        assert(css.includes('font-family: monospace'), 'CSS must keep monospace for UUID and error logs');
        assert(!css.includes('letter-spacing'), 'CSS must not override natural Pango letter-spacing');
        assert(css.includes('.nomon-manager-preview-card'), 'CSS must scope preview card class');
        assert(css.includes('.nomon-manager-pill-error'), 'CSS must include error pill class');
        assert(css.includes('.nomon-manager-pill-warning'), 'CSS must include warning pill class');
        assert(css.includes('.nomon-manager-pill-neutral'), 'CSS must include neutral pill class');
        assert(css.includes('.nomon-manager-badge-pill'), 'CSS must include subtle badge pill class');
        assert(!css.includes('.nomon-manager-pill-enabled'), 'CSS must omit redundant enabled pill class');
        assert(!css.includes('.nomon-manager-pill-disabled'), 'CSS must omit redundant disabled pill class');
        assert(!css.includes('.nomon-manager-row-indicator'), 'CSS must omit left row indicator bar');
        assert(css.includes(NOMON_COLORS.surfaceBase), 'CSS must include surfaceBase token');
        assert(css.includes(NOMON_COLORS.focusRing), 'CSS must include focusRing token');
        assert(!css.includes('#0e0e11'), 'Sidebar must use unified canvas color instead of split pane shade');
        assert(!css.includes('border-right: 1px solid'), 'Sidebar must not render a harsh vertical split border');
    });

    test('ShellSettingsService observes and updates disable-user-extensions and disposes cleanly', () => {
        const tracker = new ResourceTracker();
        let value = false;
        const handlers = new Map();
        let nextId = 1;

        const mockSettings = {
            get_boolean(key) {
                assertEqual(key, DISABLE_USER_EXTENSIONS_KEY);
                return value;
            },
            set_boolean(key, next) {
                assertEqual(key, DISABLE_USER_EXTENSIONS_KEY);
                value = Boolean(next);
                for (const cb of handlers.values())
                    cb(mockSettings, key);
                return true;
            },
            connect(_signal, cb) {
                const id = nextId++;
                handlers.set(id, cb);
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
        };

        const svc = new ShellSettingsService(tracker, {settings: mockSettings});
        assertEqual(svc.isAvailable, true);
        assertEqual(svc.userExtensionsDisabled, false);

        const observed = [];
        svc.watch(disabled => observed.push(disabled));
        assertEqual(handlers.size, 1);

        svc.setUserExtensionsDisabled(true);
        assertEqual(svc.userExtensionsDisabled, true);
        assertDeepEqual(observed, [true]);

        svc.setUserExtensionsDisabled(false);
        assertDeepEqual(observed, [true, false]);

        tracker.dispose();
        assertEqual(handlers.size, 0);
    });

    test('ShellDbusService targets org.gnome.Shell /org/gnome/Shell (org.gnome.Shell.Extensions), subscribes to ExtensionStateChanged, and forwards official D-Bus methods', async () => {
        assertEqual(SHELL_BUS_NAME, 'org.gnome.Shell');
        assertEqual(SHELL_OBJECT_PATH, '/org/gnome/Shell');
        assertEqual(SHELL_INTERFACE, 'org.gnome.Shell.Extensions');

        const tracker = new ResourceTracker();
        const calls = [];
        const handlers = new Map();
        const proxyArgs = [];
        let nextId = 1;

        const mockProxy = {
            g_name_owner: ':1.42',
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
            async call(method, params) {
                calls.push({method, params: params?.deepUnpack?.() ?? null});
                if (method === 'ListExtensions')
                    return new GLib.Variant('(a{sa{sv}})', [{'island@nomon.local': {}}]);
                if (method === 'EnableExtension' || method === 'DisableExtension')
                    return new GLib.Variant('(b)', [true]);
                return new GLib.Variant('()', []);
            },
        };

        const svc = new ShellDbusService(tracker, {
            createProxy: async (busName, objectPath, iface, options) => {
                proxyArgs.push({busName, objectPath, iface, options});
                return mockProxy;
            },
        });

        let stateChangedCount = 0;
        let lastConnected = null;
        const connected = await svc.connect({
            onStateChanged: () => {
                stateChangedCount += 1;
            },
            onConnectionChanged: isConn => {
                lastConnected = isConn;
            },
        });

        assertEqual(connected, true);
        assertEqual(lastConnected, true);
        assertEqual(proxyArgs.length, 1);
        assertEqual(proxyArgs[0].busName, 'org.gnome.Shell');
        assertEqual(proxyArgs[0].objectPath, '/org/gnome/Shell');
        assertEqual(proxyArgs[0].iface, 'org.gnome.Shell.Extensions');
        assertEqual(proxyArgs[0].options.busType, Gio.BusType.SESSION);
        assert(
            Boolean(proxyArgs[0].options.flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START),
            'Proxy must use DO_NOT_AUTO_START'
        );

        const listed = await svc.listExtensions();
        assert('island@nomon.local' in listed, 'ListExtensions should unpack extension map');
        assertEqual(await svc.enableExtension('island@nomon.local'), true);
        assertEqual(await svc.disableExtension('island@nomon.local'), true);
        await svc.openPrefs('island@nomon.local');

        assertDeepEqual(
            calls.map(c => c.method),
            ['ListExtensions', 'EnableExtension', 'DisableExtension', 'OpenExtensionPrefs']
        );

        // Emit ExtensionStateChanged signal
        for (const entry of handlers.values()) {
            if (entry.signal === 'g-signal')
                entry.cb(mockProxy, ':1.42', 'ExtensionStateChanged', null);
        }
        assertEqual(stateChangedCount, 1);

        // Simulate GNOME Shell bus owner vanishing and reappearing
        mockProxy.g_name_owner = null;
        for (const entry of handlers.values()) {
            if (entry.signal === 'notify::g-name-owner')
                entry.cb(mockProxy);
        }
        assertEqual(svc.isConnected, false);
        assertEqual(lastConnected, false);

        mockProxy.g_name_owner = ':1.99';
        for (const entry of handlers.values()) {
            if (entry.signal === 'notify::g-name-owner')
                entry.cb(mockProxy);
        }
        assertEqual(svc.isConnected, true);
        assertEqual(lastConnected, true);

        tracker.dispose();
        assertEqual(handlers.size, 0);
    });
});

function createMockManagerWindow() {
    const toasts = [];
    const loadingEvents = [];
    const connectionBanners = [];
    const checkFailureDialogs = [];
    const renderedStates = [];

    return {
        toasts,
        loadingEvents,
        connectionBanners,
        checkFailureDialogs,
        renderedStates,
        confirmResult: true,
        showToast(message) {
            toasts.push(message);
        },
        setConnectionBanner(connected, errorMessage = null) {
            connectionBanners.push({connected, errorMessage});
        },
        setUserExtensionsBanner() {},
        setTogglePending() {},
        renderState(extensions, selectedUuid, state) {
            renderedStates.push({extensions, selectedUuid, state});
        },
        showCheckFailureDialog(output) {
            checkFailureDialogs.push(output);
        },
        async confirmUninstall() {
            return this.confirmResult;
        },
        async withActionLoading(actionKey, fn) {
            loadingEvents.push({actionKey, phase: 'start'});
            try {
                return await fn();
            } finally {
                loadingEvents.push({actionKey, phase: 'end'});
            }
        },
    };
}

function createSampleExtension(uuid, {
    slug = uuid.split('@')[0],
    name = `Nomon ${slug}`,
    displayName = slug,
    versionLabel = 'v1',
    statusKey = 'enabled',
    statusLabel = 'Enabled',
    tone = 'enabled',
    isActive = true,
    canToggle = true,
    detail = 'Active in GNOME Shell.',
    installedOnDisk = true,
} = {}) {
    return {
        uuid,
        slug,
        name,
        displayName,
        versionLabel,
        description: `${displayName} extension`,
        inRepo: true,
        inShell: true,
        installedOnDisk,
        hasPrefs: false,
        status: {
            key: statusKey,
            label: statusLabel,
            tone,
            isActive,
            canToggle,
            isInstalled: installedOnDisk,
            hasError: statusKey === 'error',
            errorText: statusKey === 'error' ? 'Load error' : '',
            detail,
        },
    };
}

function createMockLabel(initialText = '') {
    let text = initialText;
    const classes = new Set();
    return {
        visible: true,
        get_label() {
            return text;
        },
        set_label(next) {
            text = next;
        },
        add_css_class(cls) {
            classes.add(cls);
        },
        remove_css_class(cls) {
            classes.delete(cls);
        },
        hasCssClass(cls) {
            return classes.has(cls);
        },
    };
}

function createMockWindowForSidebarReconciliation() {
    const tracker = new ResourceTracker();
    let focusedWidget = null;
    const focusCalls = [];
    const selectCalls = [];
    const listOps = [];
    const toggleCalls = [];
    let selectedRow = null;
    const children = [];

    const mockWindow = {
        get_focus() {
            return focusedWidget;
        },
        setFocus(widget) {
            focusedWidget = widget;
        },
    };

    const mockListBox = {
        get_parent() {
            return null;
        },
        get_first_child() {
            return children[0] ?? null;
        },
        get_selected_row() {
            return selectedRow;
        },
        select_row(row) {
            selectedRow = row;
            selectCalls.push(row?._nomonUuid ?? null);
        },
        insert(row, pos) {
            listOps.push({op: 'insert', uuid: row._nomonUuid, pos});
            row._parent = mockListBox;
            const index = pos < 0 || pos > children.length ? children.length : pos;
            children.splice(index, 0, row);
        },
        remove(row) {
            listOps.push({op: 'remove', uuid: row._nomonUuid});
            const idx = children.indexOf(row);
            if (idx !== -1)
                children.splice(idx, 1);
            row._parent = null;
            if (selectedRow === row)
                selectedRow = null;
            if (focusedWidget === row || focusedWidget?._parent === row)
                focusedWidget = null;
        },
        getChildren() {
            return [...children];
        },
    };

    const mockSidebarStack = {
        visibleChild: null,
        set_visible_child_name(name) {
            this.visibleChild = name;
        },
    };

    const win = Object.create(NomonManagerWindow.prototype);
    win._tracker = tracker;
    win._listScope = tracker.createScope();
    win._rowMap = new Map();
    win._window = mockWindow;
    win._listBox = mockListBox;
    win._sidebarStack = mockSidebarStack;
    win._pendingToggles = new Set();
    win._extensions = [];
    win._selectedUuid = null;
    win._suppressSidebarSelect = false;
    win._callbacks = {
        onToggleExtension: (ext, desired) => toggleCalls.push({uuid: ext.uuid, ext, desired}),
    };
    win._syncSelectedDetail = () => {};

    let createdRowCount = 0;
    win._createSidebarRow = ext => {
        createdRowCount += 1;
        const rowScope = win._listScope.createScope();
        const row = {
            _nomonUuid: ext.uuid,
            _parent: null,
            get_parent() {
                return this._parent;
            },
            get_next_sibling() {
                const idx = children.indexOf(this);
                return idx === -1 ? null : (children[idx + 1] ?? null);
            },
            grab_focus() {
                focusedWidget = this;
                focusCalls.push(`row:${ext.uuid}`);
            },
        };

        const titleLabel = createMockLabel(ext.displayName);
        const statusPill = createMockLabel('');
        statusPill.visible = false;
        const versionLabel = createMockLabel(ext.versionLabel);

        const switchHandlers = new Map();
        let nextHandlerId = 1;
        let activeVal = ext.status.isActive;
        const quickSwitch = {
            _parent: row,
            state: ext.status.isActive,
            sensitive: ext.status.canToggle && !win._pendingToggles.has(ext.uuid),
            tooltip_text: ext.status.canToggle ? `Toggle ${ext.displayName}` : ext.status.detail,
            get active() {
                return activeVal;
            },
            set active(next) {
                activeVal = Boolean(next);
                for (const cb of switchHandlers.values())
                    cb(quickSwitch, activeVal);
            },
            get_parent() {
                return this._parent;
            },
            set_tooltip_text(text) {
                this.tooltip_text = text;
            },
            grab_focus() {
                focusedWidget = this;
                focusCalls.push(`switch:${ext.uuid}`);
            },
            connect(_signal, cb) {
                const id = nextHandlerId++;
                switchHandlers.set(id, cb);
                return id;
            },
            disconnect(id) {
                switchHandlers.delete(id);
            },
            getHandlerCount() {
                return switchHandlers.size;
            },
        };

        const entry = {
            uuid: ext.uuid,
            row,
            scope: rowScope,
            titleLabel,
            statusPill,
            versionLabel,
            quickSwitch,
            ext,
            suppressSwitch: false,
        };

        rowScope.connect(quickSwitch, 'state-set', (_sw, desired) => {
            if (entry.suppressSwitch)
                return false;
            win._callbacks.onToggleExtension?.(entry.ext, desired);
            return true;
        });

        win._updateSidebarRow(entry, ext);
        return entry;
    };

    return {
        win,
        tracker,
        mockWindow,
        mockListBox,
        mockSidebarStack,
        focusCalls,
        selectCalls,
        listOps,
        toggleCalls,
        getCreatedRowCount: () => createdRowCount,
    };
}

describe('Nomon Manager - Subprocess Resilience & Debounced Refreshes', () => {
    test('all subprocess actions propagate a ResourceTracker-managed Gio.Cancellable and timeoutMs', async () => {
        assertEqual(COMMAND_TIMEOUT_MS, 60_000);
        assert(
            STATE_CHANGE_DEBOUNCE_MS >= 100 && STATE_CHANGE_DEBOUNCE_MS <= 150,
            'Expected state-change debounce window within 100-150ms'
        );

        const execCalls = [];
        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: async (argv, options) => {
                execCalls.push({argv, options});
                return {ok: true, exitStatus: 0, stdout: 'ok', stderr: ''};
            },
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;
        app._refresh = async () => {};

        const ext = createSampleExtension('island@nomon.local', {
            slug: 'island',
            name: 'Nomon Island',
            displayName: 'Island',
            installedOnDisk: true,
        });

        await app._handleInstallExtension(ext);
        await app._handleUninstallExtension(ext);
        await app._runInstallAll();
        await app._runCheck();

        assertEqual(execCalls.length, 4);
        for (const call of execCalls) {
            assertEqual(call.options.cwd, '/tmp/nomon-test');
            assertEqual(call.options.timeoutMs, COMMAND_TIMEOUT_MS);
            assert(
                call.options.cancellable instanceof Gio.Cancellable,
                'Expected Gio.Cancellable passed to exec'
            );
            // Completed command scopes are disposed immediately to avoid leaks
            assertEqual(call.options.cancellable.is_cancelled(), true);
        }
        assertEqual(app._commandScopes.size, 0);

        app._onShutdown();
    });

    test('_onShutdown() cancels in-flight subprocesses cleanly without error toasts or stuck spinners', async () => {
        let capturedCancellable = null;
        let rejectCommand = null;

        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: (_argv, options) => new Promise((_resolve, reject) => {
                capturedCancellable = options.cancellable;
                rejectCommand = reject;
                options.cancellable.connect(() => {
                    reject(new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Command cancelled',
                    }));
                });
            }),
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;
        app._refresh = async () => {};

        const pendingAction = app._runInstallAll().catch(err =>
            app._handleActionError('install all extensions', err));

        assert(capturedCancellable instanceof Gio.Cancellable, 'Expected in-flight cancellable');
        assertEqual(capturedCancellable.is_cancelled(), false);
        assertEqual(app._commandScopes.size, 1);

        app._onShutdown();

        assertEqual(capturedCancellable.is_cancelled(), true);
        assertEqual(app._commandScopes.size, 0);

        await pendingAction;

        assertEqual(mockWindow.toasts.length, 0);
        assertDeepEqual(mockWindow.loadingEvents, [
            {actionKey: 'installAll', phase: 'start'},
            {actionKey: 'installAll', phase: 'end'},
        ]);
        assert(typeof rejectCommand === 'function', 'Expected active promise handle');
    });

    test('subprocess timeout surfaces a clear toast and restores loading state without marking Shell offline', async () => {
        const app = new NomonManagerApp('/tmp/nomon-test', {
            commandTimeoutMs: 5000,
            exec: async () => {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.TIMED_OUT,
                    message: 'Command timed out after 5000ms: check.sh',
                });
            },
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        await app._runCheck().catch(err =>
            app._handleActionError('run quality checks', err));

        assertEqual(mockWindow.toasts.length, 1);
        assert(
            mockWindow.toasts[0].includes('Timed out') &&
            mockWindow.toasts[0].includes('run quality checks') &&
            mockWindow.toasts[0].includes('5s'),
            `Unexpected timeout toast: ${mockWindow.toasts[0]}`
        );
        assertEqual(mockWindow.connectionBanners.length, 0);
        assertDeepEqual(mockWindow.loadingEvents, [
            {actionKey: 'check', phase: 'start'},
            {actionKey: 'check', phase: 'end'},
        ]);

        app._onShutdown();
    });

    test('rapid ExtensionStateChanged signals coalesce into a single debounced refresh while explicit refreshes run immediately', async () => {
        const handlers = new Map();
        let nextId = 1;
        const mockProxy = {
            g_name_owner: ':1.55',
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
        };

        const app = new NomonManagerApp('/tmp/nomon-test', {
            createProxy: async () => mockProxy,
            stateChangeDebounceMs: 40,
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        let refreshCount = 0;
        const origRefresh = app._refresh.bind(app);
        app._refresh = async () => {
            app._clearStateChangeTimer();
            refreshCount += 1;
        };

        await app._initializeConnection();
        assertEqual(refreshCount, 1);

        const emitStateChanged = () => {
            for (const entry of handlers.values()) {
                if (entry.signal === 'g-signal')
                    entry.cb(mockProxy, ':1.55', 'ExtensionStateChanged', null);
            }
        };

        // Fire a burst of 5 signals; none should trigger immediately
        for (let i = 0; i < 5; i++)
            emitStateChanged();
        assertEqual(refreshCount, 1);

        // Wait past debounce window -> exactly 1 coalesced refresh
        await sleep(80);
        assertEqual(refreshCount, 2);

        // Explicit refresh cancels a pending debounced timer
        emitStateChanged();
        await app._refresh();
        assertEqual(refreshCount, 3);
        await sleep(80);
        assertEqual(refreshCount, 3);

        // Shutdown cancels any pending debounced timer
        emitStateChanged();
        app._onShutdown();
        await sleep(80);
        assertEqual(refreshCount, 3);
        assert(typeof origRefresh === 'function', 'Original _refresh should exist');
    });
});

describe('Nomon Manager - In-Place Sidebar Row Reconciliation & Focus Preservation', () => {
    test('reconciles existing rows in place without recreating widgets, and preserves selection and keyboard focus', () => {
        const env = createMockWindowForSidebarReconciliation();
        const {win, tracker, mockWindow, mockListBox, focusCalls, selectCalls, listOps, toggleCalls} = env;

        const islandV1 = createSampleExtension('island@nomon.local', {
            displayName: 'Island',
            versionLabel: 'v1',
            statusKey: 'enabled',
            statusLabel: 'Enabled',
            tone: 'enabled',
            isActive: true,
        });
        const insetV1 = createSampleExtension('inset@nomon.local', {
            displayName: 'Inset',
            versionLabel: 'v1',
            statusKey: 'disabled',
            statusLabel: 'Disabled',
            tone: 'neutral',
            isActive: false,
        });

        win.renderState([insetV1, islandV1], 'island@nomon.local', {shellConnected: true});

        assertEqual(env.getCreatedRowCount(), 2);
        assertDeepEqual(
            mockListBox.getChildren().map(r => r._nomonUuid),
            ['inset@nomon.local', 'island@nomon.local']
        );
        const insetRowRef = win._rowMap.get('inset@nomon.local').row;
        const islandRowRef = win._rowMap.get('island@nomon.local').row;
        const islandEntry = win._rowMap.get('island@nomon.local');

        // Focus the selected row in the sidebar
        mockWindow.setFocus(islandRowRef);
        listOps.length = 0;
        selectCalls.length = 0;
        focusCalls.length = 0;

        // Background refresh updates title, version, status pill, and switch state in place
        const islandV2 = createSampleExtension('island@nomon.local', {
            displayName: 'Island Pro',
            versionLabel: 'v2',
            statusKey: 'error',
            statusLabel: 'Error',
            tone: 'error',
            isActive: false,
            canToggle: false,
            detail: 'Error loading extension',
        });

        win.renderState([insetV1, islandV2], 'island@nomon.local', {shellConnected: true});

        // Zero rows recreated, zero ListBox mutations, zero redundant select_row calls
        assertEqual(env.getCreatedRowCount(), 2);
        assertEqual(listOps.length, 0);
        assertEqual(selectCalls.length, 0);
        assertEqual(win._rowMap.get('inset@nomon.local').row, insetRowRef);
        assertEqual(win._rowMap.get('island@nomon.local').row, islandRowRef);

        // Updated widget state in place without firing state-set toggle callback
        assertEqual(islandEntry.titleLabel.get_label(), 'Island Pro');
        assertEqual(islandEntry.versionLabel.get_label(), 'v2');
        assertEqual(islandEntry.statusPill.visible, true);
        assertEqual(islandEntry.statusPill.get_label(), 'Error');
        assertEqual(islandEntry.statusPill.hasCssClass('nomon-manager-pill-error'), true);
        assertEqual(islandEntry.quickSwitch.active, false);
        assertEqual(islandEntry.quickSwitch.sensitive, false);
        assertEqual(toggleCalls.length, 0);

        // Keyboard focus remains on the exact same row
        assertEqual(mockWindow.get_focus(), islandRowRef);

        tracker.dispose();
    });

    test('handles insertions, removals with scope cleanup, reordering, switch focus fallback, and external focus', () => {
        const env = createMockWindowForSidebarReconciliation();
        const {win, tracker, mockWindow, mockListBox, focusCalls} = env;

        const alpha = createSampleExtension('alpha@nomon.local', {displayName: 'Alpha', isActive: true});
        const gamma = createSampleExtension('gamma@nomon.local', {displayName: 'Gamma', isActive: true});

        win.renderState([alpha, gamma], 'alpha@nomon.local', {shellConnected: true});
        const alphaEntry = win._rowMap.get('alpha@nomon.local');
        const gammaEntry = win._rowMap.get('gamma@nomon.local');

        // Focus alpha's quickSwitch, then insert beta in the middle
        mockWindow.setFocus(alphaEntry.quickSwitch);
        const beta = createSampleExtension('beta@nomon.local', {displayName: 'Beta', isActive: false});
        win.renderState([alpha, beta, gamma], 'alpha@nomon.local', {shellConnected: true});

        assertEqual(env.getCreatedRowCount(), 3);
        assertDeepEqual(
            mockListBox.getChildren().map(r => r._nomonUuid),
            ['alpha@nomon.local', 'beta@nomon.local', 'gamma@nomon.local']
        );
        assertEqual(win._rowMap.get('alpha@nomon.local').row, alphaEntry.row);
        assertEqual(win._rowMap.get('gamma@nomon.local').row, gammaEntry.row);
        assertEqual(mockWindow.get_focus(), alphaEntry.quickSwitch);

        // If alpha's switch becomes insensitive, focus falls back cleanly to alpha's row
        const alphaDisabledToggle = createSampleExtension('alpha@nomon.local', {
            displayName: 'Alpha',
            isActive: true,
            canToggle: false,
            statusKey: 'paused',
            statusLabel: 'Paused',
            tone: 'warning',
        });
        win.renderState([alphaDisabledToggle, beta, gamma], 'alpha@nomon.local', {shellConnected: true});
        assertEqual(mockWindow.get_focus(), alphaEntry.row);

        // Reorder [gamma, alpha, beta] preserves row instances and restores focus to alpha's row
        win.renderState([gamma, alphaDisabledToggle, beta], 'alpha@nomon.local', {shellConnected: true});
        assertEqual(env.getCreatedRowCount(), 3);
        assertDeepEqual(
            mockListBox.getChildren().map(r => r._nomonUuid),
            ['gamma@nomon.local', 'alpha@nomon.local', 'beta@nomon.local']
        );
        assertEqual(mockWindow.get_focus(), alphaEntry.row);

        // Removing focused row disposes its scope and falls back focus to the newly selected row
        assertEqual(alphaEntry.quickSwitch.getHandlerCount(), 1);
        win.renderState([gamma, beta], 'gamma@nomon.local', {shellConnected: true});
        assertEqual(alphaEntry.quickSwitch.getHandlerCount(), 0);
        assertEqual(win._rowMap.has('alpha@nomon.local'), false);
        assertEqual(mockWindow.get_focus(), gammaEntry.row);

        // External focus (outside sidebar) is never stolen by background refreshes
        const externalButton = {get_parent: () => null};
        mockWindow.setFocus(externalButton);
        focusCalls.length = 0;
        win.renderState([beta, gamma], 'beta@nomon.local', {shellConnected: true});
        assertEqual(mockWindow.get_focus(), externalButton);
        assertEqual(focusCalls.length, 0);

        tracker.dispose();
        assertEqual(gammaEntry.quickSwitch.getHandlerCount(), 0);
    });
});

function createMockActionButton({label = null, iconName = null, sensitive = true} = {}) {
    let currentLabel = label;
    let currentIconName = iconName;
    let currentChild = label !== null ? {type: 'label', text: label} : {type: 'icon', name: iconName};
    const parent = {};
    const root = {};

    return {
        sensitive,
        get label() {
            return currentLabel;
        },
        get icon_name() {
            return currentIconName;
        },
        get_parent() {
            return parent;
        },
        get_root() {
            return root;
        },
        get_child() {
            return currentChild;
        },
        set_child(child) {
            currentChild = child;
            currentLabel = null;
            currentIconName = null;
        },
        set_label(nextLabel) {
            currentLabel = nextLabel;
            currentIconName = null;
            currentChild = {type: 'label', text: nextLabel};
        },
        set_icon_name(nextIcon) {
            currentIconName = nextIcon;
            currentLabel = null;
            currentChild = {type: 'icon', name: nextIcon};
        },
    };
}

function createMockWindowForDetailActions() {
    const tracker = new ResourceTracker();
    const win = Object.create(NomonManagerWindow.prototype);
    win._tracker = tracker;
    win._buttonState = new WeakMap();
    win._pendingToggles = new Set();
    win._extensions = [];
    win._selectedUuid = null;
    win._shellConnected = true;
    win._suppressDetailSwitch = false;
    win._detailStack = {
        visibleChild: null,
        set_visible_child_name(name) {
            this.visibleChild = name;
        },
    };
    win._emptyDetailPage = {description: ''};
    win._previewCard = {setExtension() {}};
    win._heroName = createMockLabel('');
    win._heroVersionPill = createMockLabel('');
    win._heroStatusPill = createMockLabel('');
    win._heroUuid = createMockLabel('');
    win._heroDescription = createMockLabel('');
    win._heroStatusDetail = createMockLabel('');
    win._errorBox = {visible: false};
    win._errorBody = createMockLabel('');
    win._enableSwitchRow = {active: false, sensitive: true, subtitle: ''};
    win._prefsRow = {subtitle: '', sensitive: true};
    win._openPrefsBtn = createMockActionButton({label: 'Open', sensitive: true});
    win._repoGroup = {visible: true};
    win._installRow = {title: '', subtitle: ''};
    win._installBtn = createMockActionButton({label: 'Install', sensitive: true});
    win._uninstallRow = {visible: false};
    win._uninstallBtn = createMockActionButton({label: 'Uninstall', sensitive: true});
    win._refreshBtn = createMockActionButton({iconName: 'view-refresh-symbolic', sensitive: true});
    win._installAllBtn = createMockActionButton({iconName: 'folder-download-symbolic', sensitive: true});
    win._updateAllBtn = createMockActionButton({
        iconName: 'software-update-available-symbolic',
        sensitive: false,
    });
    win._checkBtn = createMockActionButton({iconName: 'object-select-symbolic', sensitive: true});
    win._depsGroup = null;
    win._createLoadingChild = loadingLabel => ({type: 'spinner', loadingLabel});

    return {win, tracker};
}

describe('Nomon Manager - Action Button Loading & Sensitivity Restoration', () => {
    test('Install and Update flows keep spinner during _refresh() and always re-enable button with updated label', async () => {
        const {win, tracker} = createMockWindowForDetailActions();

        const notInstalled = createSampleExtension('inset@nomon.local', {
            slug: 'inset',
            displayName: 'Inset',
            installedOnDisk: false,
            statusKey: 'not-installed',
            statusLabel: 'Not Installed',
            tone: 'neutral',
            isActive: false,
            canToggle: false,
        });
        win._extensions = [notInstalled];
        win._selectedUuid = notInstalled.uuid;
        win._syncSelectedDetail();

        assertEqual(win._installBtn.label, 'Install');
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._uninstallRow.visible, false);

        // Simulate Install -> mid-operation _refresh() flips installedOnDisk to true
        let spinnerChildDuringInstall = null;
        await win.withActionLoading('install', async () => {
            assertEqual(win._installBtn.sensitive, false);
            spinnerChildDuringInstall = win._installBtn.get_child();
            assertEqual(spinnerChildDuringInstall.type, 'spinner');
            assertEqual(spinnerChildDuringInstall.loadingLabel, 'Installing…');

            const installed = createSampleExtension('inset@nomon.local', {
                slug: 'inset',
                displayName: 'Inset',
                installedOnDisk: true,
            });
            win._extensions = [installed];
            win._syncSelectedDetail();

            // Spinner child and insensitive state stay intact while operation is still in flight
            assertEqual(win._installBtn.get_child(), spinnerChildDuringInstall);
            assertEqual(win._installBtn.sensitive, false);
        }, 'Installing…');

        // After completion, button is re-enabled with the refreshed "Update" label
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'Update');
        assertEqual(win._installBtn.get_child().type, 'label');
        assertEqual(win._uninstallRow.visible, true);

        // Simulate Update -> _refresh() runs again while installedOnDisk stays true
        await win.withActionLoading('install', async () => {
            assertEqual(win._installBtn.sensitive, false);
            win._syncSelectedDetail();
            assertEqual(win._installBtn.sensitive, false);
        }, 'Updating…');

        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'Update');

        tracker.dispose();
    });

    test('failed Install/Update and Uninstall flows restore button sensitivity and label cleanly', async () => {
        const {win, tracker} = createMockWindowForDetailActions();

        const notInstalled = createSampleExtension('clip@nomon.local', {
            slug: 'clip',
            displayName: 'Clip',
            installedOnDisk: false,
        });
        win._extensions = [notInstalled];
        win._selectedUuid = notInstalled.uuid;
        win._syncSelectedDetail();

        let caught = null;
        try {
            await win.withActionLoading('install', async () => {
                assertEqual(win._installBtn.sensitive, false);
                throw new Error('build.sh failed');
            }, 'Installing…');
        } catch (err) {
            caught = err;
        }
        assert(caught && caught.message === 'build.sh failed', 'Expected error to propagate');
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'Install');

        // Simulate Uninstall transitioning installedOnDisk true -> false
        const installed = createSampleExtension('clip@nomon.local', {
            slug: 'clip',
            displayName: 'Clip',
            installedOnDisk: true,
        });
        win._extensions = [installed];
        win._syncSelectedDetail();
        assertEqual(win._uninstallRow.visible, true);
        assertEqual(win._uninstallBtn.sensitive, true);

        await win.withActionLoading('uninstall', async () => {
            assertEqual(win._uninstallBtn.sensitive, false);
            win._extensions = [notInstalled];
            win._syncSelectedDetail();
            assertEqual(win._uninstallBtn.sensitive, false);
        }, 'Uninstalling…');

        assertEqual(win._uninstallBtn.sensitive, true);
        assertEqual(win._uninstallBtn.label, 'Uninstall');
        assertEqual(win._uninstallRow.visible, false);
        assertEqual(win._installBtn.label, 'Install');
        assertEqual(win._installBtn.sensitive, true);

        tracker.dispose();
    });

    test('restores sensitivity even if button child is mutated externally and handles overlapping loads', async () => {
        const {win, tracker} = createMockWindowForDetailActions();

        // External child mutation during loading must never permanently lock sensitivity
        await win.withActionLoading('install', async () => {
            assertEqual(win._installBtn.sensitive, false);
            win._installBtn.set_label('External');
        }, 'Installing…');
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'External');

        // Overlapping loading calls keep button disabled until the last call completes
        await win.withActionLoading('refresh', async () => {
            assertEqual(win._refreshBtn.sensitive, false);
            await win.withActionLoading('refresh', async () => {
                assertEqual(win._refreshBtn.sensitive, false);
            });
            // Outer call is still active
            assertEqual(win._refreshBtn.sensitive, false);
        });
        assertEqual(win._refreshBtn.sensitive, true);
        assertEqual(win._refreshBtn.icon_name, 'view-refresh-symbolic');

        tracker.dispose();
    });
});

describe('Nomon Manager - P1/P2 Fixes (Salah Preview, Connection Sync, Narrow Row, Anti-Bounce & Loading)', () => {
    test('parseColorToRgba() returns cached frozen RGBA tuples and drawSalahPreview() uses dark-glass card contrast', () => {
        const first = parseColorToRgba(NOMON_COLORS.surfaceCard);
        const second = parseColorToRgba(NOMON_COLORS.surfaceCard);
        assertEqual(first, second, 'Repeated color parsing should return the exact cached tuple');
        assertEqual(Object.isFrozen(first), true, 'Cached RGBA tuple should be frozen');

        // Spy Cairo context to inspect fill colors used by drawSalahPreview
        const recordedFills = [];
        let lastRgba = [0, 0, 0, 0];
        const spyCr = {
            save() {},
            restore() {},
            clip() {},
            paint() {},
            newSubPath() {},
            newPath() {},
            closePath() {},
            arc() {},
            rectangle() {},
            moveTo() {},
            lineTo() {},
            setLineWidth() {},
            setSource() {},
            setSourceRGBA(r, g, b, a) {
                lastRgba = [r, g, b, a];
            },
            fill() {
                recordedFills.push([...lastRgba]);
            },
            fillPreserve() {
                recordedFills.push([...lastRgba]);
            },
            stroke() {},
        };

        drawSalahPreview(spyCr, 440, 224, {
            extension: {uuid: 'salah@nomon.local', status: {isActive: true}},
        });

        // Only the active Asr tile (and dock active icon) should use high-opacity pure white (#ffffff);
        // the Prayer card background must NOT be solid white (alpha >= 0.90 with RGB = 1,1,1)
        const opaqueWhiteFills = recordedFills.filter(
            ([r, g, b, a]) => r > 0.99 && g > 0.99 && b > 0.99 && a >= 0.90
        );
        assert(
            opaqueWhiteFills.length <= 2,
            `Expected at most 2 opaque white fills (dock active icon + active Asr slot), got ${opaqueWhiteFills.length}`
        );

        // Verify dark-glass card fill (low-alpha white overlay <= 0.12) is present
        const darkGlassCardFills = recordedFills.filter(
            ([r, g, b, a]) => r > 0.99 && g > 0.99 && b > 0.99 && a >= 0.05 && a <= 0.12
        );
        assert(darkGlassCardFills.length >= 1, 'Expected dark-glass translucent card fill in Salah preview');
    });

    test('drawMiniWindow omits background content lines when showContentLines is false', () => {
        const countFills = showContentLines => {
            let fills = 0;
            const spyCr = {
                newSubPath() {},
                closePath() {},
                arc() {},
                moveTo() {},
                lineTo() {},
                setLineWidth() {},
                setSourceRGBA() {},
                fill() {
                    fills += 1;
                },
                fillPreserve() {
                    fills += 1;
                },
                stroke() {},
            };
            drawMiniWindow(spyCr, 20, 20, 200, 120, {focused: true, showContentLines});
            return fills;
        };

        const withLines = countFills(true);
        const withoutLines = countFills(false);
        assertEqual(withLines - withoutLines, 3, 'Expected showContentLines: false to omit the 3 content bars');
    });

    test('drawIslandPreview renders monochrome capsule with workspace "1", bold clock, and no blue halo', () => {
        const shownTexts = [];
        const recordedFills = [];
        let lastRgba = [0, 0, 0, 0];
        const spyCr = {
            save() {},
            restore() {},
            clip() {},
            paint() {},
            newSubPath() {},
            newPath() {},
            closePath() {},
            arc() {},
            rectangle() {},
            moveTo() {},
            lineTo() {},
            setLineWidth() {},
            setSource() {},
            selectFontFace() {},
            setFontSize() {},
            textExtents(text) {
                return {width: text.length * 6, height: 8, xBearing: 0, yBearing: -8};
            },
            showText(text) {
                shownTexts.push(text);
            },
            setSourceRGBA(r, g, b, a) {
                lastRgba = [r, g, b, a];
            },
            fill() {
                recordedFills.push([...lastRgba]);
            },
            fillPreserve() {
                recordedFills.push([...lastRgba]);
            },
            stroke() {},
        };

        drawIslandPreview(spyCr, 440, 224, {
            extension: {uuid: 'island@nomon.local', status: {isActive: true}},
        });

        assert(shownTexts.includes('1'), 'Expected numbered workspace pill "1" in Island preview');
        assert(shownTexts.some(t => /^\d{2}:\d{2}$/.test(t)), 'Expected bold clock text in Island preview');

        // Only the bottom dock icon uses focusAccent; the Island capsule itself must have no blue halo/dot
        const [fr, fg, fb] = parseColorToRgba(NOMON_COLORS.focusAccent);
        const focusAccentFills = recordedFills.filter(
            ([r, g, b]) =>
                Math.abs(r - fr) < 0.01 &&
                Math.abs(g - fg) < 0.01 &&
                Math.abs(b - fb) < 0.01
        );
        assertEqual(
            focusAccentFills.length,
            1,
            'Expected only the dock app icon to use focusAccent (no blue halo or blue dot in Island capsule)'
        );
    });

    test('ShellSettingsService respects dconf is_writable locks and observes writable-changed', () => {
        const tracker = new ResourceTracker();
        let value = true;
        let writable = false;
        let setCalls = 0;
        const handlers = new Map();
        let nextId = 1;

        const mockSettings = {
            is_writable(key) {
                assertEqual(key, DISABLE_USER_EXTENSIONS_KEY);
                return writable;
            },
            get_boolean(key) {
                assertEqual(key, DISABLE_USER_EXTENSIONS_KEY);
                return value;
            },
            set_boolean(key, next) {
                setCalls += 1;
                value = Boolean(next);
                return true;
            },
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
        };

        const svc = new ShellSettingsService(tracker, {settings: mockSettings});
        assertEqual(svc.isAvailable, true);
        assertEqual(svc.isWritable, false);
        assertEqual(svc.setUserExtensionsDisabled(false), false);
        assertEqual(setCalls, 0);

        const observed = [];
        svc.watch(disabled => observed.push({disabled, writable: svc.isWritable}));
        assertEqual(handlers.size, 2);

        // Unlock dconf key at runtime and emit writable-changed
        writable = true;
        for (const entry of handlers.values()) {
            if (entry.signal === `writable-changed::${DISABLE_USER_EXTENSIONS_KEY}`)
                entry.cb(mockSettings, DISABLE_USER_EXTENSIONS_KEY);
        }
        assertEqual(svc.isWritable, true);
        assertDeepEqual(observed, [{disabled: true, writable: true}]);
        assertEqual(svc.setUserExtensionsDisabled(false), true);
        assertEqual(setCalls, 1);

        tracker.dispose();
        assertEqual(handlers.size, 0);
    });

    test('NomonManagerApp refreshes automatically on GNOME Shell disconnect/reconnect and updates control sensitivity', async () => {
        const handlers = new Map();
        let nextId = 1;
        const mockProxy = {
            g_name_owner: ':1.10',
            connect(signal, cb) {
                const id = nextId++;
                handlers.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                handlers.delete(id);
            },
        };

        const app = new NomonManagerApp('/tmp/nomon-test', {
            createProxy: async () => mockProxy,
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        let refreshCount = 0;
        app._refresh = async () => {
            refreshCount += 1;
        };

        await app._initializeConnection();
        assertEqual(refreshCount, 1);
        assertEqual(mockWindow.connectionBanners.length, 1);
        assertEqual(mockWindow.connectionBanners[0].connected, true);

        // Simulate GNOME Shell disconnect
        mockProxy.g_name_owner = null;
        for (const entry of handlers.values()) {
            if (entry.signal === 'notify::g-name-owner')
                entry.cb(mockProxy);
        }
        await sleep(10);
        assertEqual(refreshCount, 2);
        assertEqual(mockWindow.connectionBanners.at(-1).connected, false);

        // Simulate GNOME Shell reconnect -> auto-refreshes without manual action
        mockProxy.g_name_owner = ':1.20';
        for (const entry of handlers.values()) {
            if (entry.signal === 'notify::g-name-owner')
                entry.cb(mockProxy);
        }
        await sleep(10);
        assertEqual(refreshCount, 3);
        assertEqual(mockWindow.connectionBanners.at(-1).connected, true);

        app._onShutdown();
    });

    test('setConnectionBanner immediately disables interactive controls offline and restores sensitivity online', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const ext = createSampleExtension('island@nomon.local', {
            displayName: 'Island',
            isActive: true,
            canToggle: true,
        });
        ext.hasPrefs = true;
        win._extensions = [ext];
        win._selectedUuid = ext.uuid;
        win._offlineBanner = {title: '', revealed: false, set_tooltip_text() {}};
        win._syncSelectedDetail();

        assertEqual(win._enableSwitchRow.sensitive, true);
        assertEqual(win._prefsRow.sensitive, true);
        assertEqual(win._openPrefsBtn.sensitive, true);

        win.setConnectionBanner(false, 'Shell stopped');
        assertEqual(win._offlineBanner.revealed, true);
        assertEqual(win._enableSwitchRow.sensitive, false);
        assertEqual(win._prefsRow.sensitive, false);
        assertEqual(win._openPrefsBtn.sensitive, false);

        win.setConnectionBanner(true);
        assertEqual(win._offlineBanner.revealed, false);
        assertEqual(win._enableSwitchRow.sensitive, true);
        assertEqual(win._prefsRow.sensitive, true);
        assertEqual(win._openPrefsBtn.sensitive, true);

        tracker.dispose();
    });

    test('narrow-window row-activated opens detail page for an already-selected row without redundant selection work', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const selectedCalls = [];
        let syncCount = 0;
        win._callbacks = {
            onSelectExtension: uuid => selectedCalls.push(uuid),
        };
        win._syncSelectedDetail = () => {
            syncCount += 1;
        };
        win._splitView = {collapsed: true, show_content: false};
        win._selectedUuid = 'island@nomon.local';

        const row = {_nomonUuid: 'island@nomon.local'};
        win._handleSidebarRowActivate(row);

        assertEqual(win._splitView.show_content, true);
        assertEqual(selectedCalls.length, 0);
        assertEqual(syncCount, 0);

        // Activating a different row selects and syncs it as well
        win._splitView.show_content = false;
        win._handleSidebarRowActivate({_nomonUuid: 'file@nomon.local'});
        assertEqual(win._selectedUuid, 'file@nomon.local');
        assertEqual(win._splitView.show_content, true);
        assertDeepEqual(selectedCalls, ['file@nomon.local']);
        assertEqual(syncCount, 1);

        tracker.dispose();
    });

    test('detail enable switch does not bounce back while toggle is pending and reverts cleanly on failure', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const inactive = createSampleExtension('island@nomon.local', {
            displayName: 'Island',
            statusKey: 'disabled',
            statusLabel: 'Disabled',
            tone: 'disabled',
            isActive: false,
            canToggle: true,
        });
        win._extensions = [inactive];
        win._selectedUuid = inactive.uuid;
        win._syncSelectedDetail();
        assertEqual(win._enableSwitchRow.active, false);
        assertEqual(win._enableSwitchRow.sensitive, true);

        // User toggles switch ON -> pending with desired=true must hold active=true (no bounce back to false)
        win._enableSwitchRow.active = true;
        win.setTogglePending(inactive.uuid, true, true);
        assertEqual(win._enableSwitchRow.active, true);
        assertEqual(win._enableSwitchRow.sensitive, false);

        // Mid-flight sync with stale inactive model must still hold desired=true
        win._syncSelectedDetail();
        assertEqual(win._enableSwitchRow.active, true);
        assertEqual(win._enableSwitchRow.sensitive, false);

        // If toggle fails and model stays inactive, clearing pending reverts cleanly to false
        win.setTogglePending(inactive.uuid, false);
        assertEqual(win._enableSwitchRow.active, false);
        assertEqual(win._enableSwitchRow.sensitive, true);

        tracker.dispose();
    });

    test('PreviewCard skips redundant queue_draw and tooltip updates when uuid and isActive are unchanged', () => {
        const card = Object.create(PreviewCard.prototype);
        let drawCount = 0;
        let tooltipCount = 0;
        card._extension = null;
        card._lastRenderKey = null;
        card._lastTooltip = null;
        card._drawingArea = {
            queue_draw() {
                drawCount += 1;
            },
            set_tooltip_text() {
                tooltipCount += 1;
            },
        };

        const extActive = createSampleExtension('salah@nomon.local', {displayName: 'Salah', isActive: true});
        card.setExtension(extActive);
        assertEqual(drawCount, 1);
        assertEqual(tooltipCount, 1);

        // Re-rendering with same uuid + same isActive must NOT queue another Cairo draw
        card.setExtension(createSampleExtension('salah@nomon.local', {displayName: 'Salah', isActive: true}));
        assertEqual(drawCount, 1);
        assertEqual(tooltipCount, 1);

        // Changing isActive triggers a single redraw without redundant tooltip update
        card.setExtension(createSampleExtension('salah@nomon.local', {displayName: 'Salah', isActive: false}));
        assertEqual(drawCount, 2);
        assertEqual(tooltipCount, 1);

        // Switching to a different extension triggers both redraw and tooltip update
        card.setExtension(createSampleExtension('file@nomon.local', {displayName: 'File', isActive: false}));
        assertEqual(drawCount, 3);
        assertEqual(tooltipCount, 2);
    });

    test('status pill updates avoid redundant CSS class churn when status tone is unchanged', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        let addCalls = 0;
        let removeCalls = 0;
        const classes = new Set();
        win._heroStatusPill = {
            visible: false,
            _text: '',
            get_label() {
                return this._text;
            },
            set_label(next) {
                this._text = next;
            },
            has_css_class(cls) {
                return classes.has(cls);
            },
            add_css_class(cls) {
                addCalls += 1;
                classes.add(cls);
            },
            remove_css_class(cls) {
                removeCalls += 1;
                classes.delete(cls);
            },
        };

        const errored = createSampleExtension('island@nomon.local', {
            statusKey: 'error',
            statusLabel: 'Error',
            tone: 'error',
            isActive: false,
        });
        win._extensions = [errored];
        win._selectedUuid = errored.uuid;

        win._syncSelectedDetail();
        assertEqual(addCalls, 1);
        assertEqual(removeCalls, 0);

        // Repeated refreshes with identical error status must cause zero CSS class mutations
        win._syncSelectedDetail();
        win._syncSelectedDetail();
        assertEqual(addCalls, 1);
        assertEqual(removeCalls, 0);

        tracker.dispose();
    });

    test('withActionLoading preserves Preferences button width and never restores a stale Install/Update label', async () => {
        const {win, tracker} = createMockWindowForDetailActions();
        win._openPrefsBtn.width_request = -1;
        win._openPrefsBtn.get_width = () => 74;

        await win.withActionLoading('prefs', async () => {
            assertEqual(win._openPrefsBtn.width_request, 74);
            assertEqual(win._openPrefsBtn.sensitive, false);
        });
        assertEqual(win._openPrefsBtn.width_request, -1);
        assertEqual(win._openPrefsBtn.label, 'Open');
        assertEqual(win._openPrefsBtn.sensitive, true);

        // Even if installedOnDisk flips without _syncSelectedDetail running inside fn(),
        // restoring _installBtn must reflect the current model ("Update") instead of stale "Install".
        const notInstalled = createSampleExtension('file@nomon.local', {
            slug: 'file',
            displayName: 'File',
            installedOnDisk: false,
        });
        win._extensions = [notInstalled];
        win._selectedUuid = notInstalled.uuid;
        win._syncSelectedDetail();
        assertEqual(win._installBtn.label, 'Install');

        await win.withActionLoading('install', async () => {
            win._extensions = [createSampleExtension('file@nomon.local', {
                slug: 'file',
                displayName: 'File',
                installedOnDisk: true,
            })];
        }, 'Installing…');
        assertEqual(win._installBtn.label, 'Update');
        assertEqual(win._installBtn.sensitive, true);

        tracker.dispose();
    });
});

describe('Nomon Manager - Light Theme, High Contrast & Portability', () => {
    test('buildManagerCssForTheme adapts light, dark, and High Contrast modes while preserving font stack and kerning', () => {
        const lightCss = buildManagerCssForTheme({dark: false, highContrast: false});
        assert(lightCss.includes(NOMON_LIGHT_COLORS.surfaceBase), 'Light CSS must use light surfaceBase');
        assert(lightCss.includes(NOMON_LIGHT_COLORS.inkPrimary), 'Light CSS must use dark inkPrimary');
        assert(
            lightCss.includes("font-family: 'Adwaita Sans', 'Ubuntu Sans', 'Inter', sans-serif"),
            'Light CSS must preserve UI font stack'
        );
        assert(!lightCss.includes('letter-spacing'), 'Light CSS must not override letter-spacing');
        assert(
            !lightCss.includes('rgba(255, 255, 255, 0.13)'),
            'Light CSS must not use low-opacity white selected-row fill'
        );

        const hcLightCss = buildManagerCssForTheme({dark: false, highContrast: true});
        assert(hcLightCss.includes(NOMON_HIGH_CONTRAST_LIGHT_COLORS.surfaceBase), 'HC light CSS must use pure white base');
        assert(hcLightCss.includes('border: 2px solid'), 'HC light CSS must use crisp 2px borders');
        assert(!hcLightCss.includes('letter-spacing'), 'HC light CSS must not override letter-spacing');

        const hcDarkCss = buildManagerCssForTheme({dark: true, highContrast: true});
        assert(hcDarkCss.includes(NOMON_HIGH_CONTRAST_DARK_COLORS.surfaceBase), 'HC dark CSS must use pure black base');
        assert(hcDarkCss.includes('border: 2px solid'), 'HC dark CSS must use crisp 2px borders');

        // Single button.nomon-manager-keycap-recording rule preserving focusAccent text color
        for (const css of [lightCss, hcLightCss, hcDarkCss]) {
            const matches = css.match(/button\.nomon-manager-keycap-recording(?:\s*,|\s*\{)/g) ?? [];
            assertEqual(
                matches.length,
                1,
                'CSS must emit a single button.nomon-manager-keycap-recording rule block'
            );
        }
        const darkCss = buildManagerCssForTheme({dark: true, highContrast: false});
        assert(
            darkCss.includes(
                `button.nomon-manager-keycap-recording,\nbutton.nomon-manager-keycap-recording:hover {\n    background-color:`
            ) &&
            darkCss.includes(`color: ${NOMON_COLORS.focusAccent};\n    border-color: ${NOMON_COLORS.focusAccent};`),
            'Recording keycap rule must preserve focusAccent text color without inkHighlight override'
        );

        // Error and warning pill/card colors derive dynamically from semanticDanger and semanticWarning
        const customSemanticTheme = {
            dark: true,
            highContrast: false,
            hasCustomColors: true,
            colors: {
                ...NOMON_COLORS,
                semanticDanger: '#123456',
                semanticWarning: '#654321',
            },
        };
        const customSemanticCss = buildManagerCssForTheme(customSemanticTheme);
        assert(
            customSemanticCss.includes('rgba(18, 52, 86, 0.18)'),
            'errorPillBg must derive RGB from semanticDanger token'
        );
        assert(
            customSemanticCss.includes('rgba(18, 52, 86, 0.42)'),
            'errorPillBorder must derive RGB from semanticDanger token'
        );
        assert(
            customSemanticCss.includes('rgba(18, 52, 86, 0.1)'),
            'errorCardBg must derive RGB from semanticDanger token'
        );
        assert(
            customSemanticCss.includes('rgba(18, 52, 86, 0.36)'),
            'errorCardBorder must derive RGB from semanticDanger token'
        );
        assert(
            customSemanticCss.includes('rgba(101, 67, 33, 0.16)'),
            'warningPillBg must derive RGB from semanticWarning token'
        );
        assert(
            customSemanticCss.includes('rgba(101, 67, 33, 0.38)'),
            'warningPillBorder must derive RGB from semanticWarning token'
        );

        // Invalid semantic colors fall back safely without throwing
        const invalidSemanticCss = buildManagerCssForTheme({
            dark: true,
            highContrast: false,
            hasCustomColors: true,
            colors: {
                ...NOMON_COLORS,
                semanticDanger: 'not-a-hex',
                semanticWarning: null,
            },
        });
        assert(
            invalidSemanticCss.includes('.nomon-manager-pill-error'),
            'Invalid semantic colors must still produce valid Manager CSS without throwing'
        );
    });

    test('resolveTouchpadPreviewColors adapts to dark, light, High Contrast, custom surface, and invalid colors', () => {
        const darkColors = resolveTouchpadPreviewColors({dark: true, highContrast: false});
        const lightColors = resolveTouchpadPreviewColors({dark: false, highContrast: false});
        const hcDarkColors = resolveTouchpadPreviewColors({dark: true, highContrast: true});
        const hcLightColors = resolveTouchpadPreviewColors({dark: false, highContrast: true});

        assertDeepEqual(darkColors.surfaceBase, parseColorToRgba(NOMON_COLORS.surfaceBase));
        assertDeepEqual(lightColors.surfaceBase, parseColorToRgba(NOMON_LIGHT_COLORS.surfaceBase));
        assertDeepEqual(hcDarkColors.surfaceBase, parseColorToRgba(NOMON_HIGH_CONTRAST_DARK_COLORS.surfaceBase));
        assertDeepEqual(hcLightColors.surfaceBase, parseColorToRgba(NOMON_HIGH_CONTRAST_LIGHT_COLORS.surfaceBase));
        assertDeepEqual(lightColors.inkPrimary, parseColorToRgba(NOMON_LIGHT_COLORS.inkPrimary));
        assertDeepEqual(hcLightColors.borderExpanded, parseColorToRgba(NOMON_HIGH_CONTRAST_LIGHT_COLORS.borderExpanded));

        const customSurfaceTheme = {
            dark: true,
            highContrast: false,
            hasCustomColors: true,
            colors: {
                ...NOMON_COLORS,
                surfaceBase: '#182430',
                inkPrimary: '#ddeeff',
            },
        };
        const customColors = resolveTouchpadPreviewColors(customSurfaceTheme);
        assertDeepEqual(customColors.surfaceBase, parseColorToRgba('#182430'));
        assertDeepEqual(customColors.inkPrimary, parseColorToRgba('#ddeeff'));

        const invalidColors = resolveTouchpadPreviewColors({
            dark: true,
            highContrast: false,
            hasCustomColors: true,
            colors: {
                ...NOMON_COLORS,
                surfaceBase: 'invalid-color',
            },
        });
        assertDeepEqual(invalidColors.surfaceBase, [1, 1, 1, 1]);
    });

    test('drawDesktopBackdrop uses custom dark colors.surfaceBase for top bar and bottom dock', () => {
        const customSurface = '#1e2a38';
        const [expectedR, expectedG, expectedB] = parseColorToRgba(customSurface);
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
            theme: {
                dark: true,
                highContrast: false,
                hasCustomColors: true,
                colors: {
                    ...NOMON_COLORS,
                    surfaceBase: customSurface,
                },
            },
        });

        const matchesCustom = (call, alpha) =>
            Math.abs(call[0] - expectedR) < 1e-6 &&
            Math.abs(call[1] - expectedG) < 1e-6 &&
            Math.abs(call[2] - expectedB) < 1e-6 &&
            Math.abs(call[3] - alpha) < 1e-6;

        assert(
            rgbaCalls.some(call => matchesCustom(call, 0.86)),
            'drawDesktopBackdrop top bar must use custom colors.surfaceBase in dark mode'
        );
        assert(
            rgbaCalls.some(call => matchesCustom(call, 0.88)),
            'drawDesktopBackdrop bottom dock must use custom colors.surfaceBase in dark mode'
        );
    });

    test('buildTouchpadSettingsPage and buildExtensionSettingsPage wire themeState and onThemeChange queue_draw safely', () => {
        if (!(Gtk.is_initialized?.() || Gtk.init_check?.()) || !Gdk.Display.get_default?.())
            return;

        const tracker = new ResourceTracker();
        const fakeSettings = {
            settings_schema: {has_key: () => false},
            get_string: (_k) => '2x3',
            get_int: (_k) => 14,
            get_double: (_k) => 1.2,
            get_boolean: () => false,
            get_strv: () => [],
            connect: () => 1,
            disconnect: () => {},
        };

        // Works without themeState (backward-compatible default resolution)
        const defaultBuilt = buildTouchpadSettingsPage({
            extension: {uuid: 'touchpad@nomon.local', name: 'Nomon Touchpad'},
            settings: fakeSettings,
            tracker,
        });
        assertEqual(typeof defaultBuilt.onThemeChange, 'function');

        // Works through buildExtensionSettingsPage with explicit themeState
        const built = buildExtensionSettingsPage({
            uuid: 'touchpad@nomon.local',
            extension: {uuid: 'touchpad@nomon.local', name: 'Nomon Touchpad'},
            settings: fakeSettings,
            tracker,
            themeState: {dark: true, highContrast: false},
        });
        assertEqual(typeof built?.onThemeChange, 'function');

        const findDrawingArea = root => {
            if (!root)
                return null;
            if (root instanceof Gtk.DrawingArea)
                return root;
            let child = root.get_first_child?.();
            while (child) {
                const found = findDrawingArea(child);
                if (found)
                    return found;
                child = child.get_next_sibling?.();
            }
            return null;
        };

        const drawingArea = findDrawingArea(built.widget);
        assert(Boolean(drawingArea), 'Expected Gtk.DrawingArea inside Touchpad settings page');

        let drawQueued = 0;
        const origQueueDraw = drawingArea.queue_draw.bind(drawingArea);
        drawingArea.queue_draw = () => {
            drawQueued += 1;
            origQueueDraw();
        };

        built.onThemeChange({dark: false, highContrast: false});
        assertEqual(drawQueued, 1, 'onThemeChange must call drawingArea.queue_draw()');

        tracker.dispose();
        built.onThemeChange({dark: true, highContrast: true});
        assertEqual(drawQueued, 1, 'onThemeChange must ignore updates after tracker disposal');
    });

    test('Cairo desktop previews render cleanly across light, dark, and High Contrast themes and PreviewCard redraws on theme change', () => {
        const registry = createNomonPreviewRegistry();
        const uuids = [...registry.listRegisteredUuids(), 'unknown@nomon.local'];
        const themes = [
            {dark: true, highContrast: false},
            {dark: false, highContrast: false},
            {dark: true, highContrast: true},
            {dark: false, highContrast: true},
        ];

        for (const uuid of uuids) {
            const renderer = registry.resolve(uuid);
            for (const theme of themes) {
                const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 180);
                const cr = new Cairo.Context(surface);
                renderer(cr, 320, 180, {
                    extension: {uuid, status: {isActive: true}},
                    theme,
                });
            }
        }

        const card = Object.create(PreviewCard.prototype);
        let drawCount = 0;
        card._extension = createSampleExtension('focus@nomon.local', {displayName: 'Focus', isActive: true});
        card._themeState = {dark: true, highContrast: false, variant: 'dark'};
        card._lastRenderKey = null;
        card._lastTooltip = null;
        card._drawingArea = {
            queue_draw() {
                drawCount += 1;
            },
            set_tooltip_text() {},
        };

        card.setTheme({dark: true, highContrast: false});
        assertEqual(drawCount, 0, 'Unchanged theme variant must not trigger redundant redraw');

        card.setTheme({dark: false, highContrast: false});
        assertEqual(drawCount, 1, 'Switching to light theme must queue Cairo redraw');

        card.setTheme({dark: false, highContrast: true});
        assertEqual(drawCount, 2, 'Enabling High Contrast must queue Cairo redraw');
    });

    test('resolveManagerRootDir resolves repository root from import.meta.url regardless of CWD', () => {
        const fromModule = resolveManagerRootDir({
            argv: [],
            moduleUrl: 'file:///opt/workspaces/nomon/tools/manager.js',
            cwd: '/tmp',
        });
        assertEqual(fromModule, '/opt/workspaces/nomon');

        const withEncodedSpaces = resolveManagerRootDir({
            argv: [],
            moduleUrl: 'file:///home/user/My%20Projects/nomon/tools/manager.js',
            cwd: '/var/tmp',
        });
        assertEqual(withEncodedSpaces, '/home/user/My Projects/nomon');

        const explicitAbs = resolveManagerRootDir({
            argv: ['/custom/repo'],
            moduleUrl: 'file:///opt/workspaces/nomon/tools/manager.js',
            cwd: '/tmp',
        });
        assertEqual(explicitAbs, '/custom/repo');

        const explicitRel = resolveManagerRootDir({
            argv: ['sub/repo'],
            moduleUrl: 'file:///opt/workspaces/nomon/tools/manager.js',
            cwd: '/tmp',
        });
        assertEqual(explicitRel, '/tmp/sub/repo');
    });

    test('RepoExtensionScanner handles missing, empty, or non-directory repository paths gracefully', async () => {
        const missingScanner = new RepoExtensionScanner('/tmp/nomon-does-not-exist-987654');
        assertDeepEqual(await missingScanner.scan(), []);

        const emptyScanner = new RepoExtensionScanner('');
        assertEqual(emptyScanner.extensionsDir, null);
        assertDeepEqual(await emptyScanner.scan(), []);

        const nullScanner = new RepoExtensionScanner(null);
        assertEqual(nullScanner.extensionsDir, null);
        assertDeepEqual(await nullScanner.scan(), []);
    });

    test('tools/manager.js uses portable env -S shebang, ColorScheme.DEFAULT, and tracks StyleManager signals', async () => {
        const managerSrc = await readTextFile('tools/manager.js');
        assert(
            managerSrc.startsWith('#!/usr/bin/env -S gjs -m\n'),
            'tools/manager.js must use portable #!/usr/bin/env -S gjs -m shebang'
        );
        assert(managerSrc.includes('Adw.ColorScheme.DEFAULT'), 'tools/manager.js must use Adw.ColorScheme.DEFAULT');
        assert(!managerSrc.includes('Adw.ColorScheme.PREFER_DARK'), 'tools/manager.js must not force PREFER_DARK');

        const winSrc = await readTextFile('tools/manager/ui/managerWindow.js');
        assert(winSrc.includes("this._tracker.connect(this._styleManager, 'notify::dark'"), 'managerWindow.js must track notify::dark');
        assert(winSrc.includes("this._tracker.connect(this._styleManager, 'notify::high-contrast'"), 'managerWindow.js must track notify::high-contrast');
        assert(
            !winSrc.includes('Gtk.Image.new_from_file(this._wordmarkPath)'),
            'managerWindow.js must render themed _wordmarkLabel instead of broken SVG Gtk.Image'
        );
        const loadingIdx = winSrc.indexOf("this._detailStack.add_named(loadingBox, 'loading')");
        const emptyIdx = winSrc.indexOf("this._detailStack.add_named(this._emptyDetailPage, 'empty')");
        assert(
            loadingIdx >= 0 && emptyIdx > loadingIdx,
            'managerWindow.js must mount the loading container before emptyDetailPage to prevent startup flash'
        );
        assert(
            winSrc.includes('new Adw.Spinner(') && winSrc.includes('loadingBox.append(loadingSpinner)'),
            'managerWindow.js must display a centered Adw.Spinner inside the initial loading container'
        );
        assert(
            managerSrc.includes("this._tracker.connect(styleManager, 'notify::dark'") &&
                managerSrc.includes("this._tracker.connect(styleManager, 'notify::high-contrast'") &&
                managerSrc.includes('this._themeConfigService?.notifyIfChanged?.()'),
            'tools/manager.js must connect styleManager notify::dark and notify::high-contrast to ThemeConfigService.notifyIfChanged()'
        );
    });

    test('NomonManagerApp._readAdwGnomeThemeExtras forwards dark, highContrast, and accentRgbaHex safely to ThemeConfigService', () => {
        const readExtras = NomonManagerApp.prototype._readAdwGnomeThemeExtras;

        assertEqual(readExtras(null), null);
        assertEqual(readExtras(undefined), null);
        assertDeepEqual(readExtras({}), {});

        const propResult = readExtras({
            dark: false,
            high_contrast: true,
            get_accent_color_rgba: () => ({red: 0.2, green: 0.4, blue: 0.8}),
        });
        assertDeepEqual(propResult, {
            dark: false,
            highContrast: true,
            accentRgbaHex: '#3366cc',
        });

        const getterResult = readExtras({
            get_dark: () => false,
            get_high_contrast: () => true,
        });
        assertDeepEqual(getterResult, {
            dark: false,
            highContrast: true,
        });

        const throwingManager = {
            get dark() {
                throw new Error('unavailable');
            },
            get high_contrast() {
                throw new Error('unavailable');
            },
            get_accent_color_rgba() {
                throw new Error('unavailable');
            },
        };
        assertDeepEqual(readExtras(throwingManager), {});

        const tracker = new ResourceTracker();
        try {
            const fakeIface = {
                settings_schema: {has_key: () => true},
                get_string: key => (key === 'color-scheme' ? 'default' : 'blue'),
            };
            const fakeA11y = {
                settings_schema: {has_key: () => true},
                get_boolean: () => false,
            };
            const fakeStyleManager = {dark: false, high_contrast: false};
            const changeEvents = [];
            const svc = new ThemeConfigService(tracker, {
                interfaceSettings: fakeIface,
                a11ySettings: fakeA11y,
                getExtraGnomeTheme: () => readExtras(fakeStyleManager),
                onChange: (_resolved, _config, gnomeTheme) => changeEvents.push(gnomeTheme),
                autoLoad: false,
                watchFile: false,
            });

            const lightState = svc.getGnomeThemeState();
            assertEqual(lightState.dark, false, 'Default color-scheme with styleManager.dark=false must resolve as Light');
            assertEqual(lightState.highContrast, false);

            fakeStyleManager.high_contrast = true;
            svc.notifyIfChanged();
            const hcState = svc.getGnomeThemeState();
            assertEqual(hcState.dark, false);
            assertEqual(hcState.highContrast, true, 'styleManager.high_contrast=true must resolve as High Contrast');
            assert(changeEvents.length >= 1 && changeEvents[changeEvents.length - 1].highContrast === true);
        } finally {
            tracker.dispose();
        }
    });

    test('NomonManagerWindow suppresses empty-state flash before initial renderState() and switches cleanly on first render', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        win._hasInitialRender = false;
        win._detailStack.visibleChild = 'loading';
        const transitions = [];
        win._detailStack.set_transition_type = t => transitions.push(t);
        win._sidebarStack = {
            visibleChild: 'list',
            set_visible_child_name(name) {
                this.visibleChild = name;
            },
            set_transition_type() {},
        };
        win._reconcileSidebarRows = () => {};

        // Connection banner updates before initial renderState() must NOT flash 'empty'
        win.setConnectionBanner(false, 'connecting');
        assertEqual(win._detailStack.visibleChild, 'loading');

        const ext = createSampleExtension('island@nomon.local', {
            slug: 'island',
            displayName: 'Island',
            installedOnDisk: true,
        });
        win.renderState([ext], ext.uuid, {shellConnected: true});
        assertEqual(win._detailStack.visibleChild, 'detail');
        assertEqual(transitions.length, 2, 'Initial render must disable then restore crossfade transition');

        // After initial render, an empty list properly shows the empty state
        win.renderState([], null, {shellConnected: true});
        assertEqual(win._detailStack.visibleChild, 'empty');

        tracker.dispose();
    });
});

describe('Nomon Manager - Polish (Light/HC Palettes, Narrow Nav & Shortcuts, Busy States, Dep Deduplication)', () => {
    test('getPreviewPalette() adapts Dark, Light, High Contrast Dark, and High Contrast Light palettes and Cairo renderers apply them', () => {
        const dark = getPreviewPalette({dark: true, high_contrast: false});
        const light = getPreviewPalette({dark: false, high_contrast: false});
        const hcDark = getPreviewPalette({dark: true, high_contrast: true});
        const hcLight = getPreviewPalette({dark: false, high_contrast: true});

        assertEqual(Object.isFrozen(light), true);
        assertEqual(dark.overlaySurface, NOMON_COLORS.surfaceBase);
        assertEqual(light.overlaySurface, NOMON_LIGHT_COLORS.surfaceCard);
        assertEqual(light.activeBg, NOMON_LIGHT_COLORS.activeBg);
        assertEqual(light.focusAccent, NOMON_LIGHT_COLORS.focusAccent);
        assertEqual(light.inkPrimary, NOMON_LIGHT_COLORS.inkPrimary);

        assertEqual(hcDark.overlaySurface, NOMON_HIGH_CONTRAST_DARK_COLORS.surfaceBase);
        assertEqual(hcDark.borderExpanded, NOMON_HIGH_CONTRAST_DARK_COLORS.borderExpanded);
        assertEqual(hcDark.focusAccent, NOMON_HIGH_CONTRAST_DARK_COLORS.focusAccent);
        assert(hcDark.overlayBorderWidth > dark.overlayBorderWidth, 'HC dark must use thicker borders');
        assert(hcDark.strokeWidth > dark.strokeWidth, 'HC dark must use thicker strokes');

        assertEqual(hcLight.overlaySurface, NOMON_HIGH_CONTRAST_LIGHT_COLORS.surfaceCard);
        assertEqual(hcLight.activeBg, NOMON_HIGH_CONTRAST_LIGHT_COLORS.activeBg);
        assertEqual(hcLight.borderExpanded, NOMON_HIGH_CONTRAST_LIGHT_COLORS.borderExpanded);
        assert(hcLight.overlayBorderWidth > light.overlayBorderWidth, 'HC light must use thicker borders');

        // Verify drawIslandPreview emits light-surface fills and thicker HC strokes instead of hardcoded dark colors
        const captureRender = theme => {
            const fills = [];
            const lineWidths = [];
            let lastRgba = [0, 0, 0, 0];
            const spyCr = {
                save() {},
                restore() {},
                clip() {},
                paint() {},
                newSubPath() {},
                newPath() {},
                closePath() {},
                arc() {},
                rectangle() {},
                moveTo() {},
                lineTo() {},
                setLineWidth(w) {
                    lineWidths.push(w);
                },
                setSource() {},
                selectFontFace() {},
                setFontSize() {},
                textExtents(text) {
                    return {width: text.length * 6, height: 8, xBearing: 0, yBearing: -8};
                },
                showText() {},
                setSourceRGBA(r, g, b, a) {
                    lastRgba = [r, g, b, a];
                },
                fill() {
                    fills.push([...lastRgba]);
                },
                fillPreserve() {
                    fills.push([...lastRgba]);
                },
                stroke() {},
            };
            drawIslandPreview(spyCr, 440, 224, {
                extension: {uuid: 'island@nomon.local', status: {isActive: true}},
                theme,
            });
            return {fills, lineWidths};
        };

        const lightCapture = captureRender({dark: false, high_contrast: false});
        const [lr, lg, lb] = parseColorToRgba(NOMON_LIGHT_COLORS.surfaceCard);
        const lightCardFills = lightCapture.fills.filter(
            ([r, g, b, a]) => Math.abs(r - lr) < 0.01 && Math.abs(g - lg) < 0.01 && Math.abs(b - lb) < 0.01 && a >= 0.90
        );
        assert(lightCardFills.length >= 1, 'Light Island preview must render light card/capsule fills');

        const hcCapture = captureRender({dark: false, high_contrast: true});
        assert(
            Math.max(...hcCapture.lineWidths) >= 1.8,
            'High Contrast preview must render crisp >= 1.8px borders'
        );
    });

    test('narrow-layout keyboard navigation separates row selection from activation, restores focus, and wires desktop shortcuts', async () => {
        const {win, tracker} = createMockWindowForDetailActions();
        let focusedWidget = null;
        let closeCalls = 0;
        let refreshCalls = 0;
        const selectedCalls = [];

        win._window = {
            get_focus: () => focusedWidget,
            close: () => {
                closeCalls += 1;
            },
        };
        win._callbacks = {
            onSelectExtension: uuid => selectedCalls.push(uuid),
            onRefresh: () => {
                refreshCalls += 1;
            },
        };

        const islandRow = {
            _nomonUuid: 'island@nomon.local',
            grab_focus() {
                focusedWidget = this;
            },
        };
        const fileRow = {
            _nomonUuid: 'file@nomon.local',
            grab_focus() {
                focusedWidget = this;
            },
        };
        win._rowMap = new Map([
            ['island@nomon.local', {row: islandRow}],
            ['file@nomon.local', {row: fileRow}],
        ]);
        const mockRoot = {};
        win._detailEnableSwitch = {
            active: false,
            state: false,
            sensitive: true,
            visible: true,
            get_root: () => mockRoot,
            get_parent: () => mockRoot,
            grab_focus() {
                focusedWidget = this;
            },
        };
        win._enableSwitchRow.grab_focus = () => {
            focusedWidget = win._enableSwitchRow;
        };
        win._splitView = {collapsed: true, show_content: false};
        win._extensions = [
            createSampleExtension('island@nomon.local', {displayName: 'Island'}),
            createSampleExtension('file@nomon.local', {displayName: 'File'}),
        ];
        win._selectedUuid = 'island@nomon.local';

        // Arrow-key row-selected in collapsed mode must NOT yank into detail pane
        win._handleSidebarRowSelect(fileRow);
        assertEqual(win._selectedUuid, 'file@nomon.local');
        assertEqual(win._splitView.show_content, false);
        assertDeepEqual(selectedCalls, ['file@nomon.local']);

        // Pressing Enter / clicking row-activated opens detail pane and moves focus to live narrow detail switch
        win._handleSidebarRowActivate(fileRow);
        assertEqual(win._splitView.show_content, true);
        assertEqual(focusedWidget, win._detailEnableSwitch);

        // Escape / Alt+Left back shortcut returns to sidebar and restores focus to selected row
        assertEqual(win._handleShortcutAction('back'), true);
        assertEqual(win._splitView.show_content, false);
        assertEqual(focusedWidget, fileRow);

        // Escape when already on sidebar is not consumed
        assertEqual(win._handleShortcutAction('back'), false);

        // Ctrl+R refresh and Ctrl+Q/W close shortcuts
        assertEqual(win._handleShortcutAction('refresh'), true);
        assertEqual(refreshCalls, 1);
        assertEqual(win._handleShortcutAction('close'), true);
        assertEqual(closeCalls, 1);

        const winSrc = await readTextFile('tools/manager/ui/managerWindow.js');
        assert(winSrc.includes('<Control>r'), 'managerWindow.js must register Ctrl+R shortcut');
        assert(winSrc.includes('<Control>q'), 'managerWindow.js must register Ctrl+Q shortcut');
        assert(winSrc.includes('<Control>w'), 'managerWindow.js must register Ctrl+W shortcut');
        assert(winSrc.includes('Escape'), 'managerWindow.js must register Escape back shortcut');

        tracker.dispose();
    });

    test('setTogglePending preserves focus on sidebar and detail switches without stealing unrelated focus', () => {
        const env = createMockWindowForSidebarReconciliation();
        const {win, tracker, mockWindow} = env;
        const ext = createSampleExtension('island@nomon.local', {
            displayName: 'Island',
            isActive: false,
            canToggle: true,
        });

        win.renderState([ext], ext.uuid, {shellConnected: true});
        const entry = win._rowMap.get(ext.uuid);

        // 1. Focus sidebar quickSwitch -> pending disables it (GTK drops focus to null) -> completion restores focus
        mockWindow.setFocus(entry.quickSwitch);
        win.setTogglePending(ext.uuid, true, true);
        assertEqual(entry.quickSwitch.sensitive, false);
        mockWindow.setFocus(null);
        win.setTogglePending(ext.uuid, false);
        assertEqual(entry.quickSwitch.sensitive, true);
        assertEqual(mockWindow.get_focus(), entry.quickSwitch);

        // 2. If user moves focus to an unrelated widget while pending, do NOT steal focus
        const otherButton = {get_parent: () => null};
        mockWindow.setFocus(entry.quickSwitch);
        win.setTogglePending(ext.uuid, true, true);
        mockWindow.setFocus(otherButton);
        win.setTogglePending(ext.uuid, false);
        assertEqual(mockWindow.get_focus(), otherButton);

        // 3. Narrow detail switch focus preservation (targets live _detailEnableSwitch, not off-tree _enableSwitchRow)
        const detailEnv = createMockWindowForDetailActions();
        let detailFocus = null;
        const detailRoot = {};
        detailEnv.win._window = {get_focus: () => detailFocus};
        detailEnv.win._detailEnableSwitch = {
            active: false,
            state: false,
            sensitive: true,
            visible: true,
            get_root: () => detailRoot,
            get_parent: () => detailRoot,
            grab_focus() {
                detailFocus = this;
            },
        };
        detailEnv.win._extensions = [ext];
        detailEnv.win._selectedUuid = ext.uuid;
        detailEnv.win._syncSelectedDetail();

        detailFocus = detailEnv.win._detailEnableSwitch;
        detailEnv.win.setTogglePending(ext.uuid, true, true);
        assertEqual(detailEnv.win._detailEnableSwitch.sensitive, false);
        assertEqual(detailEnv.win._enableSwitchRow.sensitive, false);
        detailFocus = null;
        detailEnv.win.setTogglePending(ext.uuid, false);
        assertEqual(detailEnv.win._detailEnableSwitch.sensitive, true);
        assertEqual(detailEnv.win._enableSwitchRow.sensitive, true);
        assertEqual(detailFocus, detailEnv.win._detailEnableSwitch);

        detailEnv.tracker.dispose();
        tracker.dispose();
    });

    test('per-extension async busy state isolates spinners by UUID and always clears on error', async () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const island = createSampleExtension('island@nomon.local', {
            slug: 'island',
            displayName: 'Island',
            installedOnDisk: false,
            statusKey: 'not-installed',
            statusLabel: 'Not Installed',
            tone: 'neutral',
            isActive: false,
            canToggle: false,
        });
        const inset = createSampleExtension('inset@nomon.local', {
            slug: 'inset',
            displayName: 'Inset',
            installedOnDisk: true,
            isActive: true,
            canToggle: true,
        });

        win._extensions = [island, inset];
        win._selectedUuid = island.uuid;
        win._syncSelectedDetail();
        assertEqual(win._installBtn.label, 'Install');

        let releaseInstall = null;
        const installPromise = win.withActionLoading(
            'install',
            () => new Promise((_resolve, reject) => {
                releaseInstall = reject;
            }),
            'Installing…',
            {uuid: island.uuid}
        );

        // Island shows busy spinner and accurate status detail
        assertEqual(win.getExtensionBusyState(island.uuid).action, 'install');
        assertEqual(win._installBtn.sensitive, false);
        assertEqual(win._installBtn.get_child().type, 'spinner');
        assertEqual(win._installBtn.get_child().loadingLabel, 'Installing…');
        assert(win._heroStatusDetail.get_label().includes('Installing'), 'Expected installing status detail');

        // Switching to Inset must NOT show Island's spinner or busy state
        win._selectedUuid = inset.uuid;
        win._syncSelectedDetail();
        assertEqual(win.getExtensionBusyState(inset.uuid), null);
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'Update');
        assertEqual(win._installBtn.get_child().type, 'label');
        assertEqual(win._enableSwitchRow.sensitive, true);

        // Switching back to Island restores Island's in-flight spinner
        win._selectedUuid = island.uuid;
        win._syncSelectedDetail();
        assertEqual(win._installBtn.sensitive, false);
        assertEqual(win._installBtn.get_child().type, 'spinner');

        // Failing the action clears busy state cleanly with no stale progress
        let caught = null;
        releaseInstall(new Error('build failed'));
        try {
            await installPromise;
        } catch (err) {
            caught = err;
        }
        assert(caught && caught.message === 'build failed', 'Expected error to propagate');
        assertEqual(win.getExtensionBusyState(island.uuid), null);
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._installBtn.label, 'Install');
        assertEqual(win._heroStatusDetail.get_label(), island.status.detail);

        tracker.dispose();
    });

    test('openPrefs and package actions surface clear contextual error feedback including empty-stderr fallback', async () => {
        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: async () => ({ok: false, exitStatus: 2, stdout: '', stderr: ''}),
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;
        app._refresh = async () => {};
        app._shell.openPrefs = async () => {
            throw new Error('D-Bus method OpenExtensionPrefs failed');
        };

        const ext = createSampleExtension('island@nomon.local', {
            slug: 'island',
            name: 'Nomon Island',
            displayName: 'Island',
            installedOnDisk: true,
        });

        await app._handleOpenPrefs(ext);
        assert(
            mockWindow.toasts[0].includes('Island') &&
            mockWindow.toasts[0].includes('OpenExtensionPrefs failed'),
            `Unexpected prefs error toast: ${mockWindow.toasts[0]}`
        );

        await app._handleInstallExtension(ext);
        assert(
            mockWindow.toasts[1].includes('Update failed for Island') &&
            mockWindow.toasts[1].includes('status 2'),
            `Unexpected update failure toast: ${mockWindow.toasts[1]}`
        );

        app._onShutdown();
    });

    test('dependency checks deduplicate overlapping calls, cancel superseded forced refreshes, and preserve cached list without flicker', async () => {
        const invocations = [];
        const mockPackageUpdates = {
            checkForExtension(uuid, cancellable) {
                return new Promise((resolve, reject) => {
                    invocations.push({uuid, cancellable, resolve, reject});
                    cancellable.connect(() => {
                        reject(new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Cancelled',
                        }));
                    });
                });
            },
        };

        const app = new NomonManagerApp('/tmp/nomon-test', {
            packageUpdates: mockPackageUpdates,
        });
        const mockWindow = createMockManagerWindow();
        const depReportCalls = [];
        const depCheckingCalls = [];
        mockWindow.setDependencyReport = (uuid, report) => depReportCalls.push({uuid, report});
        mockWindow.setDependencyChecking = (uuid, checking) => depCheckingCalls.push({uuid, checking});
        app._window = mockWindow;

        // 1. Rapid non-force calls deduplicate to a single checkForExtension() invocation
        const p1 = app._ensureDependenciesChecked('file@nomon.local');
        const p2 = app._ensureDependenciesChecked('file@nomon.local');
        assertEqual(invocations.length, 1);
        assertEqual(p1, p2);

        const reportV1 = {
            backend: 'apt',
            pendingCount: 0,
            reports: [{id: 'ffmpeg', label: 'FFmpeg', status: 'up-to-date', summary: '6.1'}],
        };
        invocations[0].resolve(reportV1);
        await p1;
        assertEqual(depReportCalls.length, 1);
        assertEqual(depReportCalls[0].report, reportV1);
        assertDeepEqual(depCheckingCalls, [
            {uuid: 'file@nomon.local', checking: true},
            {uuid: 'file@nomon.local', checking: false},
        ]);

        // 2. Rapid forced refreshes cancel the previous check and NEVER wipe cached report to null
        const f1 = app._ensureDependenciesChecked('file@nomon.local', {force: true});
        assertEqual(invocations.length, 2);
        assertEqual(invocations[1].cancellable.is_cancelled(), false);
        assert(
            depReportCalls.every(call => call.report !== null),
            'Forced refresh must not wipe cached report to null'
        );

        const f2 = app._ensureDependenciesChecked('file@nomon.local', {force: true});
        assertEqual(invocations.length, 3);
        assertEqual(invocations[1].cancellable.is_cancelled(), true, 'Overlapping force check must cancel prior check');
        assertEqual(invocations[2].cancellable.is_cancelled(), false);

        const reportV2 = {
            backend: 'apt',
            pendingCount: 1,
            reports: [{id: 'ffmpeg', label: 'FFmpeg', status: 'update-available', summary: '6.1 -> 6.2'}],
        };
        invocations[2].resolve(reportV2);
        await Promise.all([f1, f2]);
        assertEqual(depReportCalls.at(-1).report, reportV2);
        assertEqual(mockWindow.toasts.length, 1);
        assert(mockWindow.toasts[0].includes('1 CLI update(s)'), `Unexpected toast: ${mockWindow.toasts[0]}`);

        // 3. Shutdown cancels any in-flight dependency check cleanly
        const f3 = app._ensureDependenciesChecked('file@nomon.local', {force: true});
        assertEqual(invocations.length, 4);
        assertEqual(invocations[3].cancellable.is_cancelled(), false);
        app._onShutdown();
        assertEqual(invocations[3].cancellable.is_cancelled(), true);
        await f3;
    });

    test('_syncDependencyGroup updates rows in place without widget churn and rebuilds only when keys change', () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const groupOps = [];
        const addedRows = [];
        win._depsGroup = {
            visible: false,
            description: '',
            add(row) {
                groupOps.push({op: 'add', row});
                addedRows.push(row);
            },
            remove(row) {
                groupOps.push({op: 'remove', row});
                const idx = addedRows.indexOf(row);
                if (idx !== -1)
                    addedRows.splice(idx, 1);
            },
        };
        win._depsUpdatesBtn = {visible: false};
        win._depsRefreshBtn = createMockActionButton({iconName: 'view-refresh-symbolic', sensitive: true});

        let createdDepRows = 0;
        win._createDependencyLoadingRow = () => ({type: 'loading'});
        win._createDependencyRow = item => {
            createdDepRows += 1;
            const row = {title: item.label, subtitle: item.summary};
            const pill = createMockLabel('');
            const entry = {row, pill, toneClass: null};
            win._updateDependencyRow(entry, item);
            return entry;
        };

        const fileExt = createSampleExtension('file@nomon.local', {displayName: 'File'});
        win._extensions = [fileExt];
        win._selectedUuid = fileExt.uuid;

        // Initial loading state: repeated syncs must NOT recreate the loading row
        win._syncDependencyGroup(fileExt);
        win._syncDependencyGroup(fileExt);
        assertEqual(groupOps.length, 1);
        assertEqual(addedRows[0].type, 'loading');

        // First report replaces loading row with 2 tool rows
        groupOps.length = 0;
        const report1 = {
            backend: 'apt',
            pendingCount: 0,
            reports: [
                {id: 'ffmpeg', label: 'FFmpeg', status: 'up-to-date', summary: '6.1 installed'},
                {id: 'qpdf', label: 'qpdf', status: 'up-to-date', summary: '11.9 installed'},
            ],
        };
        win.setDependencyReport(fileExt.uuid, report1);
        assertEqual(createdDepRows, 2);
        assertEqual(addedRows.length, 2);
        const ffmpegRowRef = addedRows[0];
        const qpdfRowRef = addedRows[1];

        // Identical refresh causes ZERO add/remove operations and zero row recreations
        groupOps.length = 0;
        win.setDependencyReport(fileExt.uuid, report1);
        assertEqual(groupOps.length, 0);
        assertEqual(createdDepRows, 2);

        // Updated status/summary for same keys mutates existing row and pill IN PLACE
        const report2 = {
            backend: 'apt',
            pendingCount: 1,
            reports: [
                {id: 'ffmpeg', label: 'FFmpeg', status: 'update-available', summary: '6.1 -> 6.2'},
                {id: 'qpdf', label: 'qpdf', status: 'up-to-date', summary: '11.9 installed'},
            ],
        };
        win.setDependencyReport(fileExt.uuid, report2);
        assertEqual(groupOps.length, 0, 'Same-key update must not remove or re-add rows');
        assertEqual(createdDepRows, 2);
        assertEqual(addedRows[0], ffmpegRowRef);
        assertEqual(addedRows[1], qpdfRowRef);
        assertEqual(ffmpegRowRef.subtitle, '6.1 -> 6.2');
        assertEqual(win._depRowEntries.get('ffmpeg').pill.get_label(), 'Update');
        assertEqual(win._depRowEntries.get('ffmpeg').pill.hasCssClass('nomon-manager-pill-warning'), true);
        assertEqual(win._depsUpdatesBtn.visible, true);

        // Structural change (new tool key) rebuilds cleanly
        const report3 = {
            backend: 'apt',
            pendingCount: 0,
            reports: [
                {id: 'ffmpeg', label: 'FFmpeg', status: 'up-to-date', summary: '6.2 installed'},
            ],
        };
        win.setDependencyReport(fileExt.uuid, report3);
        assertEqual(addedRows.length, 1);
        assertEqual(createdDepRows, 3);
        assertEqual(win._depsUpdatesBtn.visible, false);

        tracker.dispose();
    });

    test('managerWindow disables Pango markup on dependency rows and manager/build/install scripts harden inputs', async () => {
        // 1. dependencySection.js sets use_markup: false on dependency ActionRows
        const depSrc = await readTextFile('tools/manager/ui/dependencySection.js');
        const depRowIdx = depSrc.indexOf('createDependencyRow(item)');
        assert(depRowIdx !== -1, 'Expected createDependencyRow in dependencySection.js');
        const depRowSnippet = depSrc.slice(depRowIdx, depRowIdx + 260);
        assert(
            depRowSnippet.includes('use_markup: false'),
            'createDependencyRow must set use_markup: false on Adw.ActionRow'
        );

        // 2. tools/manager.js validates ext.slug and passes -- terminator to build.sh
        const execCalls = [];
        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: async argv => {
                execCalls.push(argv);
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            },
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        await app._handleInstallExtension({
            slug: '../evil',
            uuid: 'evil@nomon.local',
            name: 'Evil',
            installedOnDisk: false,
            status: {isActive: false},
        });
        assertEqual(execCalls.length, 0, 'Invalid slug must not invoke build.sh');
        assert(mockWindow.toasts.some(t => t.includes('Invalid extension identifier')));

        await app._handleInstallExtension({
            slug: 'clip',
            uuid: 'clip@nomon.local',
            name: 'Nomon Clip',
            installedOnDisk: false,
            status: {isActive: false},
        });
        assertEqual(execCalls.length, 1);
        assertDeepEqual(execCalls[0].slice(-3), ['--install', '--', 'clip']);

        await app._handleUninstallExtension({
            slug: 'clip',
            uuid: 'clip@nomon.local',
            name: 'Nomon Clip',
            installedOnDisk: true,
            status: {isActive: false},
        });
        assertEqual(execCalls.length, 2);
        assertDeepEqual(execCalls[1].slice(-3), ['--uninstall', '--', 'clip']);
        app._onShutdown();

        // 3. scripts/build.sh rejects invalid TARGET slugs and unknown options
        const badSlugRes = await execCommand(['./scripts/build.sh', '--build', '--', '../evil']);
        assertEqual(badSlugRes.ok, false, 'build.sh must reject traversal TARGET');
        const badFlagRes = await execCommand(['./scripts/build.sh', '--unknown-flag']);
        assertEqual(badFlagRes.ok, false, 'build.sh must reject unknown flags');

        // 4. scripts/install-focus-app.sh safely handles spaces, $, and & in paths
        const tmpHome = GLib.dir_make_tmp('nomon-install-test-XXXXXX');
        try {
            const trickyHome = GLib.build_filenamev([tmpHome, 'home dir & $USER']);
            GLib.mkdir_with_parents(trickyHome, 0o700);
            const res = await execCommand([
                '/usr/bin/env',
                `HOME=${trickyHome}`,
                `XDG_DATA_HOME=${GLib.build_filenamev([trickyHome, '.local', 'share'])}`,
                './scripts/install-focus-app.sh',
                '--install',
            ]);
            assertEqual(res.ok, true, `install-focus-app.sh failed: ${res.stderr}`);
            const wrapperPath = GLib.build_filenamev([trickyHome, '.local', 'bin', 'nomon-focus']);
            const desktopPath = GLib.build_filenamev([trickyHome, '.local', 'share', 'applications', 'local.nomon.Focus.desktop']);
            const desktopContent = await readTextFile(desktopPath);
            assert(
                desktopContent.includes(`Exec=${wrapperPath}`),
                `Desktop Exec line must contain literal wrapper path without & expansion: ${desktopContent}`
            );
            const syntaxCheck = await execCommand(['bash', '-n', wrapperPath]);
            assertEqual(syntaxCheck.ok, true, `Generated wrapper script must have valid bash syntax: ${syntaxCheck.stderr}`);
        } finally {
            await execCommand(['rm', '-rf', '--', tmpHome]);
        }
    });
});

describe('Nomon Manager - Orphaned @nomon.local Discovery, Validation & Full Uninstall', () => {
    test('isValidNomonUuid() and isNomonUuid() strictly reject traversal, path separators, control chars, and non-@nomon.local UUIDs', () => {
        // Valid @nomon.local UUIDs
        assertEqual(isValidNomonUuid('prayer@nomon.local'), true);
        assertEqual(isValidNomonUuid('island@nomon.local'), true);
        assertEqual(isValidNomonUuid('legacy_ext-2.1@nomon.local'), true);
        assertEqual(isValidNomonUuid('Legacy@NOMON.LOCAL'), true);

        // Strict isValidNomonUuid rejects untrimmed whitespace while isNomonUuid trims first
        assertEqual(isValidNomonUuid('  prayer@nomon.local  '), false);
        assertEqual(isNomonUuid('  prayer@nomon.local  '), true);

        // Reject invalid, traversal, path separator, control char, and foreign UUIDs
        const invalidCases = [
            '',
            '   ',
            null,
            undefined,
            123,
            '@nomon.local',
            '.hidden@nomon.local',
            '-dash@nomon.local',
            '../evil@nomon.local',
            'a/../b@nomon.local',
            'a..b@nomon.local',
            'a/b@nomon.local',
            'a\\b@nomon.local',
            'prayer\n@nomon.local',
            'prayer\0@nomon.local',
            'prayer@example.com',
            'dash-to-dock@micxgx.gmail.com',
            'prayer@nomon.local.evil',
        ];
        for (const bad of invalidCases) {
            assertEqual(isValidNomonUuid(bad), false, `isValidNomonUuid must reject: ${JSON.stringify(bad)}`);
            assertEqual(isNomonUuid(bad), false, `isNomonUuid must reject: ${JSON.stringify(bad)}`);
        }
    });

    test('RepoExtensionScanner.scanInstalled() discovers on-disk orphaned @nomon.local extensions and ignores foreign dirs', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-scan-installed-XXXXXX');
        try {
            const prayerDir = GLib.build_filenamev([tmpBase, 'prayer@nomon.local']);
            const brokenMetaDir = GLib.build_filenamev([tmpBase, 'legacy@nomon.local']);
            const foreignDir = GLib.build_filenamev([tmpBase, 'other@example.org']);
            const brokenLink = GLib.build_filenamev([tmpBase, 'stale-link@nomon.local']);
            GLib.mkdir_with_parents(prayerDir, 0o700);
            GLib.mkdir_with_parents(brokenMetaDir, 0o700);
            GLib.mkdir_with_parents(foreignDir, 0o700);

            GLib.file_set_contents(
                GLib.build_filenamev([prayerDir, 'metadata.json']),
                JSON.stringify({
                    uuid: 'prayer@nomon.local',
                    name: 'Nomon Prayer',
                    description: 'Legacy prayer times indicator.',
                    version: 4,
                })
            );
            GLib.file_set_contents(
                GLib.build_filenamev([brokenMetaDir, 'metadata.json']),
                '{invalid json'
            );
            Gio.File.new_for_path(brokenLink).make_symbolic_link('/nonexistent/nomon-orphan-target', null);

            const scanner = new RepoExtensionScanner('/tmp/nonexistent-repo-9876', {installBase: tmpBase});
            const installed = await scanner.scanInstalled();

            assertDeepEqual(
                installed.map(e => e.uuid),
                ['legacy@nomon.local', 'prayer@nomon.local', 'stale-link@nomon.local']
            );
            const prayer = installed.find(e => e.uuid === 'prayer@nomon.local');
            assertEqual(prayer.installedOnDisk, true);
            assertEqual(prayer.meta.name, 'Nomon Prayer');
            assertEqual(prayer.meta.version, 4);

            const legacy = installed.find(e => e.uuid === 'legacy@nomon.local');
            assertEqual(legacy.installedOnDisk, true);
            assertEqual(legacy.meta.uuid, 'legacy@nomon.local');

            const stale = installed.find(e => e.uuid === 'stale-link@nomon.local');
            assertEqual(stale.installedOnDisk, true);

            // Missing installBase returns empty array without throwing
            const missingScanner = new RepoExtensionScanner(null, {
                installBase: GLib.build_filenamev([tmpBase, 'does-not-exist']),
            });
            assertDeepEqual(await missingScanner.scanInstalled(), []);
        } finally {
            await execCommand(['rm', '-rf', '--', tmpBase]);
        }
    });

    test('mergeAndSortExtensions() merges repo, Shell D-Bus, and on-disk orphaned @nomon.local extensions without duplicates', () => {
        const repoExts = [
            {
                slug: 'island',
                installedOnDisk: true,
                meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 2},
            },
        ];
        const installedExts = [
            {
                uuid: 'island@nomon.local',
                installedOnDisk: true,
                meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 2},
            },
            {
                uuid: 'prayer@nomon.local',
                installedOnDisk: true,
                meta: {
                    uuid: 'prayer@nomon.local',
                    name: 'Nomon Prayer',
                    description: 'Legacy prayer extension.',
                    version: 3,
                },
            },
            {
                uuid: 'foreign@example.org',
                installedOnDisk: true,
                meta: {uuid: 'foreign@example.org', name: 'Foreign'},
            },
        ];

        // 1. Offline (GNOME Shell D-Bus disconnected): orphaned prayer@nomon.local is discovered with installedOnDisk: true
        const offlineMerged = mergeAndSortExtensions(repoExts, {}, {
            shellConnected: false,
            installedExtensions: installedExts,
        });
        assertDeepEqual(
            offlineMerged.map(e => e.uuid),
            ['island@nomon.local', 'prayer@nomon.local']
        );
        const offlinePrayer = offlineMerged.find(e => e.uuid === 'prayer@nomon.local');
        assertEqual(offlinePrayer.inRepo, false);
        assertEqual(offlinePrayer.inShell, false);
        assertEqual(offlinePrayer.installedOnDisk, true);
        assertEqual(offlinePrayer.displayName, 'Prayer');
        assertEqual(offlinePrayer.versionLabel, 'v3');
        assertEqual(offlinePrayer.status.key, 'offline');
        assertEqual(offlinePrayer.status.isInstalled, true);

        // 2. Online (GNOME Shell D-Bus connected): merges without duplicates and preserves installedOnDisk: true
        const shellExts = {
            'island@nomon.local': {state: EXT_STATE.ACTIVE, hasPrefs: true},
            'prayer@nomon.local': {
                name: new GLib.Variant('s', 'Nomon Prayer'),
                state: new GLib.Variant('d', EXT_STATE.ACTIVE),
                hasPrefs: new GLib.Variant('b', false),
            },
        };
        const onlineMerged = mergeAndSortExtensions(repoExts, shellExts, {
            shellConnected: true,
            installedExtensions: installedExts,
        });
        assertDeepEqual(
            onlineMerged.map(e => e.uuid),
            ['island@nomon.local', 'prayer@nomon.local']
        );
        const onlinePrayer = onlineMerged.find(e => e.uuid === 'prayer@nomon.local');
        assertEqual(onlinePrayer.inRepo, false);
        assertEqual(onlinePrayer.inShell, true);
        assertEqual(onlinePrayer.installedOnDisk, true);
        assertEqual(onlinePrayer.status.key, 'enabled');
        assertEqual(onlinePrayer.status.isInstalled, true);
    });

    test('removeInstalledExtensionDir() safely removes @nomon.local dirs and symlinks without following targets outside installBase', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-remove-ext-XXXXXX');
        const installBase = GLib.build_filenamev([tmpRoot, 'extensions']);
        const outsideDir = GLib.build_filenamev([tmpRoot, 'outside-secret']);
        const outsideFile = GLib.build_filenamev([outsideDir, 'keep.txt']);
        GLib.mkdir_with_parents(installBase, 0o700);
        GLib.mkdir_with_parents(outsideDir, 0o700);
        GLib.file_set_contents(outsideFile, 'do-not-delete');

        try {
            // 1. Recursively removes a real @nomon.local extension directory containing nested files and a symlink to outsideDir
            const prayerDir = GLib.build_filenamev([installBase, 'prayer@nomon.local']);
            const nestedDir = GLib.build_filenamev([prayerDir, 'schemas']);
            GLib.mkdir_with_parents(nestedDir, 0o700);
            GLib.file_set_contents(GLib.build_filenamev([prayerDir, 'metadata.json']), '{}');
            GLib.file_set_contents(GLib.build_filenamev([nestedDir, 'gschemas.compiled']), 'bin');
            Gio.File.new_for_path(GLib.build_filenamev([prayerDir, 'escape-link']))
                .make_symbolic_link(outsideDir, null);

            const res = await removeInstalledExtensionDir('prayer@nomon.local', {installBase});
            assertEqual(res.removed, true);
            assertEqual(res.existed, true);
            assertEqual(Gio.File.new_for_path(prayerDir).query_exists(null), false);
            // Outside target MUST remain completely untouched
            assertEqual(Gio.File.new_for_path(outsideFile).query_exists(null), true);

            // 2. Top-level symlink inside installBase pointing to outsideDir removes ONLY the symlink
            const topLink = GLib.build_filenamev([installBase, 'linked@nomon.local']);
            Gio.File.new_for_path(topLink).make_symbolic_link(outsideDir, null);
            const linkRes = await removeInstalledExtensionDir('linked@nomon.local', {installBase});
            assertEqual(linkRes.removed, true);
            assertEqual(linkRes.existed, true);
            assertEqual(Gio.File.new_for_path(outsideFile).query_exists(null), true);

            // 3. Removing already-absent extension returns {removed: false, existed: false}
            const missingRes = await removeInstalledExtensionDir('prayer@nomon.local', {installBase});
            assertEqual(missingRes.removed, false);
            assertEqual(missingRes.existed, false);

            // 4. Rejects invalid, non-@nomon.local, and traversal UUIDs
            for (const badUuid of ['../outside-secret', 'other@example.com', 'a/b@nomon.local', '']) {
                let threw = false;
                try {
                    await removeInstalledExtensionDir(badUuid, {installBase});
                } catch {
                    threw = true;
                }
                assertEqual(threw, true, `Expected removeInstalledExtensionDir to reject ${JSON.stringify(badUuid)}`);
            }
            assertEqual(Gio.File.new_for_path(outsideFile).query_exists(null), true);
        } finally {
            await execCommand(['rm', '-rf', '--', tmpRoot]);
        }
    });

    test('ShellDbusService.uninstallExtension() invokes UninstallExtension over D-Bus', async () => {
        const tracker = new ResourceTracker();
        const calls = [];
        const mockProxy = {
            g_name_owner: ':1.88',
            connect: () => 1,
            disconnect() {},
            async call(method, params) {
                calls.push({method, params: params?.deepUnpack?.() ?? null});
                if (method === 'UninstallExtension')
                    return new GLib.Variant('(b)', [true]);
                return new GLib.Variant('()', []);
            },
        };

        const svc = new ShellDbusService(tracker, {createProxy: async () => mockProxy});
        await svc.connect();
        assertEqual(await svc.uninstallExtension('prayer@nomon.local'), true);
        assertDeepEqual(calls, [{method: 'UninstallExtension', params: ['prayer@nomon.local']}]);
        tracker.dispose();
    });

    test('NomonManagerApp uninstalls orphaned @nomon.local extensions (online and offline), refreshes list, and falls back selection cleanly', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-app-orphan-XXXXXX');
        const installBase = GLib.build_filenamev([tmpRoot, 'extensions']);
        const prayerDir = GLib.build_filenamev([installBase, 'prayer@nomon.local']);
        GLib.mkdir_with_parents(prayerDir, 0o700);
        GLib.file_set_contents(
            GLib.build_filenamev([prayerDir, 'metadata.json']),
            JSON.stringify({uuid: 'prayer@nomon.local', name: 'Nomon Prayer', version: 1})
        );

        const dbusCalls = [];
        const shellState = {
            'island@nomon.local': {
                name: new GLib.Variant('s', 'Nomon Island'),
                state: new GLib.Variant('d', EXT_STATE.ACTIVE),
            },
            'prayer@nomon.local': {
                name: new GLib.Variant('s', 'Nomon Prayer'),
                state: new GLib.Variant('d', EXT_STATE.ACTIVE),
            },
        };
        const mockProxy = {
            g_name_owner: ':1.77',
            connect: () => 1,
            disconnect() {},
            async call(method, params) {
                const args = params?.deepUnpack?.() ?? [];
                dbusCalls.push({method, args});
                if (method === 'ListExtensions')
                    return new GLib.Variant('(a{sa{sv}})', [shellState]);
                if (method === 'DisableExtension')
                    return new GLib.Variant('(b)', [true]);
                if (method === 'UninstallExtension') {
                    delete shellState[args[0]];
                    return new GLib.Variant('(b)', [true]);
                }
                return new GLib.Variant('()', []);
            },
        };

        const execCalls = [];
        const scanner = new RepoExtensionScanner('/tmp/nonexistent-repo-for-test', {installBase});
        scanner.scan = async () => [{
            slug: 'island',
            installedOnDisk: true,
            meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 1},
        }];

        const app = new NomonManagerApp('/tmp/nomon-test', {
            createProxy: async () => mockProxy,
            exec: async argv => {
                execCalls.push(argv);
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            },
            scanner,
            removeExtensionDir: (uuid, opts) =>
                removeInstalledExtensionDir(uuid, {...opts, installBase}),
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        try {
            await app._initializeConnection();
            assertDeepEqual(
                mockWindow.renderedStates.at(-1).extensions.map(e => e.uuid),
                ['island@nomon.local', 'prayer@nomon.local']
            );

            // Select the orphaned extension and uninstall it
            const prayerExt = mockWindow.renderedStates.at(-1).extensions.find(e => e.uuid === 'prayer@nomon.local');
            app._selectedUuid = prayerExt.uuid;
            await app._handleUninstallExtension(prayerExt);

            // Must NOT invoke build.sh for orphaned extension
            assertEqual(execCalls.length, 0);
            // Must disable first, then invoke UninstallExtension via D-Bus
            assertDeepEqual(
                dbusCalls.filter(c => c.method === 'DisableExtension' || c.method === 'UninstallExtension'),
                [
                    {method: 'DisableExtension', args: ['prayer@nomon.local']},
                    {method: 'UninstallExtension', args: ['prayer@nomon.local']},
                ]
            );
            // Directory on disk must be removed
            assertEqual(Gio.File.new_for_path(prayerDir).query_exists(null), false);
            assert(mockWindow.toasts.some(t => t.includes('Uninstalled Prayer')), 'Expected success toast');

            // After refresh, prayer@nomon.local is gone and selection gracefully falls back to island@nomon.local
            const latestState = mockWindow.renderedStates.at(-1);
            assertDeepEqual(latestState.extensions.map(e => e.uuid), ['island@nomon.local']);
            assertEqual(latestState.selectedUuid, 'island@nomon.local');
            assertEqual(app._selectedUuid, 'island@nomon.local');

            // Reject invalid UUID without touching filesystem or D-Bus
            dbusCalls.length = 0;
            await app._handleUninstallExtension({
                uuid: '../evil@nomon.local',
                name: 'Evil',
                inRepo: false,
                inShell: false,
                installedOnDisk: true,
                status: {isActive: false},
            });
            assertEqual(dbusCalls.length, 0);
            assert(mockWindow.toasts.at(-1).includes('Invalid extension identifier'));
        } finally {
            app._onShutdown();
            await execCommand(['rm', '-rf', '--', tmpRoot]);
        }
    });

    test('NomonManagerWindow shows Uninstall for orphaned @nomon.local extensions while keeping Install gated on inRepo', async () => {
        const {win, tracker} = createMockWindowForDetailActions();
        const accessibleLabels = new Map();
        const trackA11y = (name, btn) => {
            btn.set_tooltip_text = text => accessibleLabels.set(name, text);
        };
        trackA11y('install', win._installBtn);
        trackA11y('uninstall', win._uninstallBtn);

        // 1. Orphaned extension installed on disk (offline, !inRepo, !inShell)
        const orphanOffline = createSampleExtension('prayer@nomon.local', {
            slug: null,
            name: 'Nomon Prayer',
            displayName: 'Prayer',
            installedOnDisk: true,
            statusKey: 'offline',
            statusLabel: 'Offline',
            tone: 'neutral',
            isActive: false,
            canToggle: false,
        });
        orphanOffline.inRepo = false;
        orphanOffline.inShell = false;

        win._extensions = [orphanOffline];
        win._selectedUuid = orphanOffline.uuid;
        win._syncSelectedDetail();

        assertEqual(win._repoGroup.visible, true, 'Package group must remain visible for orphaned extension');
        assertEqual(win._repoGroup.title, 'Installed Extension');
        assertEqual(win._installRow.visible, false, 'Install row must stay hidden when !ext.inRepo');
        assertEqual(win._uninstallRow.visible, true, 'Uninstall row must be visible for orphaned extension');
        assertEqual(win._uninstallBtn.sensitive, true);
        assertEqual(accessibleLabels.get('uninstall'), 'Uninstall Prayer');

        // 2. Orphaned extension present in Shell D-Bus only (inShell: true, installedOnDisk: false, !inRepo)
        const orphanShellOnly = createSampleExtension('legacy@nomon.local', {
            slug: null,
            name: 'Nomon Legacy',
            displayName: 'Legacy',
            installedOnDisk: false,
            statusKey: 'enabled',
            statusLabel: 'Enabled',
            tone: 'enabled',
            isActive: true,
            canToggle: true,
        });
        orphanShellOnly.inRepo = false;
        orphanShellOnly.inShell = true;
        orphanShellOnly.status.isInstalled = true;

        win._extensions = [orphanShellOnly];
        win._selectedUuid = orphanShellOnly.uuid;
        win._syncSelectedDetail();

        assertEqual(win._repoGroup.visible, true);
        assertEqual(win._installRow.visible, false);
        assertEqual(win._uninstallRow.visible, true);
        assertEqual(win._uninstallBtn.sensitive, true);
        assertEqual(accessibleLabels.get('uninstall'), 'Uninstall Legacy');

        // 3. Per-extension uninstall busy state works for orphaned extensions
        await win.withActionLoading(
            'uninstall',
            async () => {
                assertEqual(win._uninstallBtn.sensitive, false);
                assertEqual(win._uninstallBtn.get_child().type, 'spinner');
                assertEqual(win._uninstallBtn.get_child().loadingLabel, 'Uninstalling…');
                assert(win._heroStatusDetail.get_label().includes('Uninstalling'));
            },
            'Uninstalling…',
            {uuid: orphanShellOnly.uuid}
        );
        assertEqual(win._uninstallBtn.sensitive, true);
        assertEqual(win._uninstallBtn.label, 'Uninstall');

        // 4. Repo extension not installed: shows Install row, hides Uninstall row
        const repoNotInstalled = createSampleExtension('inset@nomon.local', {
            slug: 'inset',
            displayName: 'Inset',
            installedOnDisk: false,
            statusKey: 'not-installed',
            statusLabel: 'Not Installed',
            tone: 'neutral',
            isActive: false,
            canToggle: false,
        });
        repoNotInstalled.inRepo = true;
        repoNotInstalled.inShell = false;

        win._extensions = [repoNotInstalled];
        win._selectedUuid = repoNotInstalled.uuid;
        win._syncSelectedDetail();

        assertEqual(win._repoGroup.visible, true);
        assertEqual(win._repoGroup.title, 'Repository Package');
        assertEqual(win._installRow.visible, true);
        assertEqual(win._uninstallRow.visible, false);
        assertEqual(accessibleLabels.get('install'), 'Install Inset');

        tracker.dispose();
    });
});

describe('Nomon Manager - Unified ButtonLoadingController & UI Submodules', () => {
    test('ButtonLoadingController rolls back width_request and sensitivity if set_child throws on enter', () => {
        const loader = new ButtonLoadingController({
            createChild: loadingLabel => ({type: 'spinner', loadingLabel}),
        });

        // 1. First scoped setLoading fails in set_child -> button must NOT get stuck disabled
        const btn = createMockActionButton({label: 'Install', sensitive: true});
        btn.width_request = -1;
        btn.get_width = () => 92;
        btn.set_child = () => {
            throw new Error('widget disposed');
        };

        loader.setLoading(btn, true, {loadingLabel: 'Installing…'});
        assertEqual(loader.isLoading(btn), false);
        assertEqual(btn.sensitive, true);
        assertEqual(btn.width_request, -1);
        assertEqual(btn.label, 'Install');

        // 2. Declarative syncState(busy: true) fails in set_child -> button must NOT get stuck disabled
        loader.syncState(btn, {
            busy: true,
            loadingLabel: 'Installing…',
            label: 'Install',
            sensitive: true,
        });
        assertEqual(loader.isLoading(btn), false);
        assertEqual(btn.sensitive, true);
        assertEqual(btn.width_request, -1);
    });

    test('ButtonLoadingController preserves outer lock when nested set_child throws and restores sensitivity if set_label throws', async () => {
        const loader = new ButtonLoadingController({
            createChild: loadingLabel => ({type: 'spinner', loadingLabel}),
        });

        const btn = createMockActionButton({label: 'Update', sensitive: true});
        const origSetChild = btn.set_child.bind(btn);
        let failNextSetChild = false;
        btn.set_child = child => {
            if (failNextSetChild) {
                failNextSetChild = false;
                throw new Error('nested set_child error');
            }
            origSetChild(child);
        };

        await loader.withLoading(btn, async () => {
            assertEqual(btn.sensitive, false);
            failNextSetChild = true;
            // Failed nested setLoading must NOT corrupt or drop the outer lock
            loader.setLoading(btn, true, {loadingLabel: 'Nested…'});
            assertEqual(loader.isLoading(btn), true);
            assertEqual(btn.sensitive, false);
        }, {loadingLabel: 'Updating…'});

        assertEqual(loader.isLoading(btn), false);
        assertEqual(btn.sensitive, true);
        assertEqual(btn.label, 'Update');

        // Even if set_label throws during restore, sensitivity must still be restored
        const flakyBtn = createMockActionButton({label: 'Open', sensitive: true});
        flakyBtn.set_label = () => {
            throw new Error('label restore error');
        };
        let rejected = false;
        try {
            await loader.withLoading(flakyBtn, async () => {
                assertEqual(flakyBtn.sensitive, false);
                throw new Error('action failed');
            }, {loadingLabel: 'Opening…'});
        } catch (err) {
            rejected = err.message === 'action failed';
        }
        assertEqual(rejected, true);
        assertEqual(loader.isLoading(flakyBtn), false);
        assertEqual(flakyBtn.sensitive, true);
    });

    test('ButtonLoadingController coordinates scoped withLoading and declarative syncState without losing labels or icons', async () => {
        const loader = new ButtonLoadingController({
            createChild: loadingLabel => ({type: 'spinner', loadingLabel}),
        });

        const iconBtn = createMockActionButton({iconName: 'view-refresh-symbolic', sensitive: true});
        await loader.withLoading(iconBtn, async () => {
            assertEqual(iconBtn.sensitive, false);
            assertEqual(iconBtn.get_child().type, 'spinner');

            // Declarative syncState during scoped load updates target icon/sensitivity without premature unlock
            loader.syncState(iconBtn, {
                busy: false,
                iconName: 'view-refresh-symbolic',
                sensitive: true,
            });
            assertEqual(iconBtn.sensitive, false);
            assertEqual(iconBtn.get_child().type, 'spinner');
        });

        assertEqual(loader.isLoading(iconBtn), false);
        assertEqual(iconBtn.sensitive, true);
        assertEqual(iconBtn.icon_name, 'view-refresh-symbolic');

        // Declarative busy -> idle cycle restores icon and width cleanly
        iconBtn.width_request = -1;
        iconBtn.get_width = () => 36;
        loader.syncState(iconBtn, {
            busy: true,
            loadingLabel: null,
            iconName: 'view-refresh-symbolic',
            sensitive: false,
        });
        assertEqual(iconBtn.sensitive, false);
        assertEqual(iconBtn.width_request, 36);
        assertEqual(iconBtn.get_child().type, 'spinner');

        loader.syncState(iconBtn, {
            busy: false,
            loadingLabel: null,
            iconName: 'view-refresh-symbolic',
            sensitive: true,
        });
        assertEqual(loader.isLoading(iconBtn), false);
        assertEqual(iconBtn.sensitive, true);
        assertEqual(iconBtn.width_request, -1);
        assertEqual(iconBtn.icon_name, 'view-refresh-symbolic');
    });

    test('uiHelpers applyToneClass avoids redundant CSS churn and setButtonAccessibleLabel updates tooltip and a11y', () => {
        const classes = new Set();
        let addCount = 0;
        let removeCount = 0;
        const widget = {
            has_css_class: cls => classes.has(cls),
            add_css_class(cls) {
                addCount += 1;
                classes.add(cls);
            },
            remove_css_class(cls) {
                removeCount += 1;
                classes.delete(cls);
            },
        };

        assertEqual(applyToneClass(widget, 'nomon-manager-pill-warning'), 'nomon-manager-pill-warning');
        assertEqual(addCount, 1);
        assertEqual(removeCount, 0);

        // Repeating same class performs zero mutations
        assertEqual(applyToneClass(widget, 'nomon-manager-pill-warning'), 'nomon-manager-pill-warning');
        assertEqual(addCount, 1);
        assertEqual(removeCount, 0);

        // Switching to error removes warning and adds error
        assertEqual(applyToneClass(widget, 'nomon-manager-pill-error'), 'nomon-manager-pill-error');
        assertEqual(addCount, 2);
        assertEqual(removeCount, 1);
        assertEqual(classes.has('nomon-manager-pill-error'), true);
        assertEqual(classes.has('nomon-manager-pill-warning'), false);

        let tooltip = null;
        let a11yUpdate = null;
        const btn = {
            set_tooltip_text(text) {
                tooltip = text;
            },
            update_property(props, vals) {
                a11yUpdate = {props, vals};
            },
        };
        setButtonAccessibleLabel(btn, 'Install Island');
        assertEqual(tooltip, 'Install Island');
        assert(a11yUpdate && a11yUpdate.vals[0] === 'Install Island', 'Expected accessible label update');

        setButtonAccessibleLabel(btn, 'Update All', 'Update 2 installed repository extensions');
        assertEqual(tooltip, 'Update 2 installed repository extensions');
        assert(a11yUpdate && a11yUpdate.vals[0] === 'Update All', 'Expected distinct accessible label');
    });
});

describe('Nomon Manager - Bulk Update All (Offline Local Rebuild)', () => {
    test('getUpdatableRepoExtensions() filters installed repo extensions, skips orphaned/uninstalled/invalid slugs, and formats summary', () => {
        assertEqual(isValidExtensionSlug('island'), true);
        assertEqual(isValidExtensionSlug('my-ext-2'), true);
        assertEqual(isValidExtensionSlug('../evil'), false);
        assertEqual(isValidExtensionSlug('bad slug'), false);
        assertEqual(isValidExtensionSlug(''), false);
        assertEqual(isValidExtensionSlug(null), false);

        const installedRepoA = createSampleExtension('island@nomon.local', {
            slug: 'island',
            displayName: 'Island',
            installedOnDisk: true,
        });
        const installedRepoB = createSampleExtension('inset@nomon.local', {
            slug: 'inset',
            displayName: 'Inset',
            installedOnDisk: true,
        });
        const uninstalledRepo = createSampleExtension('clip@nomon.local', {
            slug: 'clip',
            displayName: 'Clip',
            installedOnDisk: false,
            statusKey: 'not-installed',
            statusLabel: 'Not Installed',
            isActive: false,
            canToggle: false,
        });
        const orphanedInstalled = createSampleExtension('legacy@nomon.local', {
            slug: null,
            displayName: 'Legacy',
            installedOnDisk: true,
        });
        orphanedInstalled.inRepo = false;

        const invalidSlugRepo = createSampleExtension('bad@nomon.local', {
            slug: '../escape',
            displayName: 'Bad',
            installedOnDisk: true,
        });

        assertEqual(isInstalledRepoExtension(installedRepoA), true);
        assertEqual(isInstalledRepoExtension(uninstalledRepo), false);
        assertEqual(isInstalledRepoExtension(orphanedInstalled), false);
        assertEqual(isInstalledRepoExtension(invalidSlugRepo), false);
        assertEqual(isInstalledRepoExtension(null), false);

        const eligible = getUpdatableRepoExtensions([
            installedRepoA,
            uninstalledRepo,
            orphanedInstalled,
            invalidSlugRepo,
            installedRepoB,
            installedRepoA, // duplicate slug must be deduplicated
        ]);
        assertDeepEqual(eligible.map(e => e.slug), ['island', 'inset']);
        assertDeepEqual(getUpdatableRepoExtensions([]), []);
        assertDeepEqual(getUpdatableRepoExtensions([orphanedInstalled, uninstalledRepo]), []);

        assertEqual(
            formatBulkUpdateSummary(0),
            'No installed repository extensions to update'
        );
        const singular = formatBulkUpdateSummary(1);
        assert(singular.includes('1 extension') && singular.includes('Wayland'), `Unexpected singular summary: ${singular}`);
        const plural = formatBulkUpdateSummary(3);
        assert(plural.includes('3 extensions') && plural.includes('Wayland'), `Unexpected plural summary: ${plural}`);
    });

    test('ExtensionInstallService invokes offline scripts/build.sh --install for eligible slugs, short-circuits empty lists, and handles errors', async () => {
        const calls = [];
        const service = new ExtensionInstallService('/tmp/nomon-repo', {
            runCommand: async argv => {
                calls.push(argv);
                return {ok: true, exitStatus: 0, stdout: 'Installed', stderr: ''};
            },
        });

        // Empty or orphan-only list must never spawn a subprocess
        const orphan = createSampleExtension('legacy@nomon.local', {slug: null, installedOnDisk: true});
        orphan.inRepo = false;
        const skippedOutcome = await service.updateInstalledExtensions([orphan]);
        assertEqual(skippedOutcome.ok, true);
        assertEqual(skippedOutcome.skipped, true);
        assertEqual(skippedOutcome.updatedCount, 0);
        assertDeepEqual(skippedOutcome.slugs, []);
        assertEqual(calls.length, 0);

        // Eligible installed repo extensions invoke build.sh --install -- <slugs...>
        const island = createSampleExtension('island@nomon.local', {slug: 'island', installedOnDisk: true});
        const file = createSampleExtension('file@nomon.local', {slug: 'file', installedOnDisk: true});
        const clip = createSampleExtension('clip@nomon.local', {slug: 'clip', installedOnDisk: false});
        const okOutcome = await service.updateInstalledExtensions([island, orphan, clip, file]);
        assertEqual(okOutcome.ok, true);
        assertEqual(okOutcome.skipped, false);
        assertEqual(okOutcome.updatedCount, 2);
        assertDeepEqual(okOutcome.slugs, ['island', 'file']);
        assertDeepEqual(calls, [
            ['/tmp/nomon-repo/scripts/build.sh', '--install', '--', 'island', 'file'],
        ]);

        // Non-zero exit returns ok: false and updatedCount: 0
        const failingService = new ExtensionInstallService('/tmp/nomon-repo', {
            runCommand: async () => ({ok: false, exitStatus: 1, stdout: '', stderr: 'schema compile error'}),
        });
        const failOutcome = await failingService.updateInstalledExtensions([island]);
        assertEqual(failOutcome.ok, false);
        assertEqual(failOutcome.skipped, false);
        assertEqual(failOutcome.updatedCount, 0);
        assertEqual(failOutcome.result.stderr, 'schema compile error');

        // Rejects invalid slugs in single install/uninstall
        let installRejected = false;
        try {
            await service.installExtension('../evil');
        } catch {
            installRejected = true;
        }
        assertEqual(installRejected, true);

        // Focus desktop launcher helper commands use explicit argv arrays
        calls.length = 0;
        await service.installFocusAppLauncher();
        await service.uninstallFocusAppLauncher();
        assertDeepEqual(calls, [
            ['/tmp/nomon-repo/scripts/install-focus-app.sh', '--install'],
            ['/tmp/nomon-repo/scripts/install-focus-app.sh', '--uninstall'],
        ]);
    });

    test('ExtensionInstallService.updateInstalledExtensions() rebuilds only installed repo extensions in an isolated temp directory', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-bulk-update-XXXXXX');
        const installDir = GLib.build_filenamev([tmpRoot, 'install']);
        const distDir = GLib.build_filenamev([tmpRoot, 'dist']);
        const repoRoot = GLib.get_current_dir();

        // Pre-seed one installed repo extension (clip) with stale marker and one orphaned (!inRepo) extension
        const clipInstallDir = GLib.build_filenamev([installDir, 'clip@nomon.local']);
        const orphanInstallDir = GLib.build_filenamev([installDir, 'orphan@nomon.local']);
        GLib.mkdir_with_parents(clipInstallDir, 0o700);
        GLib.mkdir_with_parents(orphanInstallDir, 0o700);
        GLib.file_set_contents(GLib.build_filenamev([clipInstallDir, 'stale-marker.txt']), 'old');
        GLib.file_set_contents(GLib.build_filenamev([orphanInstallDir, 'keep.txt']), 'orphan');

        try {
            const service = new ExtensionInstallService(repoRoot, {
                runCommand: argv => execCommand([
                    'env',
                    `NOMON_INSTALL_DIR=${installDir}`,
                    `DIST_DIR=${distDir}`,
                    ...argv,
                ], {cwd: repoRoot}),
            });

            const clipInstalled = createSampleExtension('clip@nomon.local', {
                slug: 'clip',
                displayName: 'Clip',
                installedOnDisk: true,
            });
            const fileNotInstalled = createSampleExtension('file@nomon.local', {
                slug: 'file',
                displayName: 'File',
                installedOnDisk: false,
            });
            const orphanExt = createSampleExtension('orphan@nomon.local', {
                slug: null,
                displayName: 'Orphan',
                installedOnDisk: true,
            });
            orphanExt.inRepo = false;

            const outcome = await service.updateInstalledExtensions([
                clipInstalled,
                fileNotInstalled,
                orphanExt,
            ]);
            assertEqual(outcome.ok, true, `Expected isolated build.sh --install to succeed: ${outcome.result?.stderr}`);
            assertEqual(outcome.updatedCount, 1);
            assertDeepEqual(outcome.slugs, ['clip']);

            // clip@nomon.local was rebuilt and reinstalled (stale marker gone, metadata.json present)
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([clipInstallDir, 'stale-marker.txt'])).query_exists(null),
                false
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([clipInstallDir, 'metadata.json'])).query_exists(null),
                true
            );
            // Uninstalled repo extension (file@nomon.local) must NOT have been installed
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([installDir, 'file@nomon.local'])).query_exists(null),
                false
            );
            // Orphaned (!inRepo) extension must remain untouched without failing
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([orphanInstallDir, 'keep.txt'])).query_exists(null),
                true
            );
        } finally {
            await execCommand(['rm', '-rf', '--', tmpRoot]);
        }
    });

    test('NomonManagerApp._runUpdateAll() updates eligible extensions, refreshes, blocks concurrent mutations, and handles errors/cancellation', async () => {
        const execCalls = [];
        let releaseBulk = null;
        let mode = 'success';

        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: (argv, options) => {
                execCalls.push({argv, options});
                if (mode === 'pending') {
                    return new Promise((resolve, reject) => {
                        releaseBulk = resolve;
                        options.cancellable.connect(() => {
                            reject(new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.CANCELLED,
                                message: 'Cancelled',
                            }));
                        });
                    });
                }
                if (mode === 'fail')
                    return Promise.resolve({ok: false, exitStatus: 1, stdout: '', stderr: 'disk full'});
                return Promise.resolve({ok: true, exitStatus: 0, stdout: 'ok', stderr: ''});
            },
        });
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;
        let refreshCount = 0;
        app._refresh = async () => {
            refreshCount += 1;
        };

        const island = createSampleExtension('island@nomon.local', {slug: 'island', installedOnDisk: true});
        const inset = createSampleExtension('inset@nomon.local', {slug: 'inset', installedOnDisk: true});
        const clipNotInstalled = createSampleExtension('clip@nomon.local', {slug: 'clip', installedOnDisk: false});
        const orphan = createSampleExtension('legacy@nomon.local', {slug: null, installedOnDisk: true});
        orphan.inRepo = false;

        // 1. 0 installed repo extensions -> toast only, zero subprocesses
        app._extensions = [clipNotInstalled, orphan];
        await app._runUpdateAll();
        assertEqual(execCalls.length, 0);
        assertEqual(refreshCount, 0);
        assert(mockWindow.toasts.at(-1).includes('No installed repository extensions'));

        // 2. Success path with 2 eligible repo extensions -> refreshes and shows Wayland reload note
        app._extensions = [island, clipNotInstalled, orphan, inset];
        await app._runUpdateAll();
        assertEqual(execCalls.length, 1);
        assertDeepEqual(execCalls[0].argv, [
            '/tmp/nomon-test/scripts/build.sh',
            '--install',
            '--',
            'island',
            'inset',
        ]);
        assertEqual(refreshCount, 1);
        const okToast = mockWindow.toasts.at(-1);
        assert(okToast.includes('2 extensions') && okToast.includes('Wayland'), `Unexpected toast: ${okToast}`);
        assertDeepEqual(mockWindow.loadingEvents, [
            {actionKey: 'updateAll', phase: 'start'},
            {actionKey: 'updateAll', phase: 'end'},
        ]);

        // 3. Failure path -> error toast + still refreshes
        mode = 'fail';
        await app._runUpdateAll();
        assertEqual(refreshCount, 2);
        assert(mockWindow.toasts.at(-1).includes('Update all failed: disk full'));

        // 4. Concurrency prevention while _runUpdateAll is in flight
        mode = 'pending';
        execCalls.length = 0;
        const inFlight = app._runUpdateAll();
        assertEqual(app._bulkPackageAction, 'updateAll');
        assertEqual(execCalls.length, 1);

        // Concurrent bulk & per-extension mutations must be ignored
        await app._runUpdateAll();
        await app._runInstallAll();
        await app._handleInstallExtension(island);
        await app._handleUninstallExtension(island);
        assertEqual(execCalls.length, 1, 'Conflicting concurrent package mutations must be blocked');

        releaseBulk({ok: true, exitStatus: 0, stdout: 'ok', stderr: ''});
        await inFlight;
        assertEqual(app._bulkPackageAction, null);

        // 5. Cancellation via _onShutdown() clears state without error toast
        mockWindow.toasts.length = 0;
        const cancelRun = app._runUpdateAll().catch(err =>
            app._handleActionError('update installed extensions', err));
        assertEqual(app._bulkPackageAction, 'updateAll');
        app._onShutdown();
        assertEqual(app._bulkPackageAction, null);
        await cancelRun;
        assertEqual(mockWindow.toasts.length, 0, 'Shutdown cancellation must not emit error toast');
    });

    test('NomonManagerWindow Update All button disables when 0 eligible, coordinates ButtonLoadingController, and restores on success/error', async () => {
        const {win, tracker} = createMockWindowForDetailActions();
        win._sidebarStack = {set_visible_child_name() {}, set_transition_type() {}};
        win._reconcileSidebarRows = () => {};

        let lastUpdateAllTooltip = null;
        let lastUpdateAllA11y = null;
        win._updateAllBtn.set_tooltip_text = text => {
            lastUpdateAllTooltip = text;
        };
        win._updateAllBtn.update_property = (_props, vals) => {
            lastUpdateAllA11y = vals[0];
        };

        const clipNotInstalled = createSampleExtension('clip@nomon.local', {
            slug: 'clip',
            displayName: 'Clip',
            installedOnDisk: false,
            statusKey: 'not-installed',
            statusLabel: 'Not Installed',
            isActive: false,
            canToggle: false,
        });
        const orphan = createSampleExtension('legacy@nomon.local', {
            slug: null,
            displayName: 'Legacy',
            installedOnDisk: true,
        });
        orphan.inRepo = false;

        // 1. 0 installed repo extensions (even with orphaned extension present) -> disabled with helpful tooltip
        win.renderState([clipNotInstalled, orphan], clipNotInstalled.uuid, {shellConnected: true});
        assertEqual(win._updateAllBtn.sensitive, false);
        assertEqual(lastUpdateAllA11y, 'Update All');
        assertEqual(lastUpdateAllTooltip, 'No installed repository extensions to update');
        assertEqual(win._installAllBtn.sensitive, true);

        // 2. 1 installed repo extension -> enabled with singular tooltip
        const island = createSampleExtension('island@nomon.local', {
            slug: 'island',
            displayName: 'Island',
            installedOnDisk: true,
            isActive: true,
            canToggle: true,
        });
        const inset = createSampleExtension('inset@nomon.local', {
            slug: 'inset',
            displayName: 'Inset',
            installedOnDisk: true,
            isActive: true,
            canToggle: true,
        });
        win.renderState([island, orphan], island.uuid, {shellConnected: true});
        assertEqual(win._updateAllBtn.sensitive, true);
        assertEqual(lastUpdateAllTooltip, 'Update 1 installed repository extension from local checkout');

        // 3. 2 installed repo extensions -> plural tooltip
        win.renderState([island, inset, orphan], island.uuid, {shellConnected: true});
        assertEqual(win._updateAllBtn.sensitive, true);
        assertEqual(lastUpdateAllTooltip, 'Update all 2 installed repository extensions from local checkout');

        // 4. Bulk update in flight -> spinner on Update All, conflicting controls disabled, clean restore on success
        await win.withActionLoading('updateAll', async () => {
            assertEqual(win._updateAllBtn.sensitive, false);
            assertEqual(win._updateAllBtn.get_child().type, 'spinner');
            assertEqual(lastUpdateAllTooltip, 'Updating installed repository extensions…');
            assertEqual(win._installAllBtn.sensitive, false);
            assertEqual(win._installBtn.sensitive, false);
            assertEqual(win._uninstallBtn.sensitive, false);
            assertEqual(win._enableSwitchRow.sensitive, false);

            // Simulate mid-action renderState refresh: spinner must remain intact
            win.renderState([island, inset, orphan], island.uuid, {shellConnected: true});
            assertEqual(win._updateAllBtn.sensitive, false);
            assertEqual(win._updateAllBtn.get_child().type, 'spinner');
        });
        assertEqual(win._updateAllBtn.sensitive, true);
        assertEqual(win._updateAllBtn.icon_name, 'software-update-available-symbolic');
        assertEqual(win._installAllBtn.sensitive, true);
        assertEqual(win._installBtn.sensitive, true);
        assertEqual(win._uninstallBtn.sensitive, true);
        assertEqual(win._enableSwitchRow.sensitive, true);

        // 5. Error during bulk update -> still restores Update All and conflicting buttons cleanly
        let threw = false;
        try {
            await win.withActionLoading('updateAll', async () => {
                assertEqual(win._updateAllBtn.sensitive, false);
                assertEqual(win._installAllBtn.sensitive, false);
                throw new Error('simulated failure');
            });
        } catch {
            threw = true;
        }
        assertEqual(threw, true);
        assertEqual(win._updateAllBtn.sensitive, true);
        assertEqual(win._updateAllBtn.icon_name, 'software-update-available-symbolic');
        assertEqual(win._installAllBtn.sensitive, true);

        // 6. Per-extension install busy -> disables Update All & Install All, restores after completion
        await win.withActionLoading(
            'install',
            async () => {
                assertEqual(win._updateAllBtn.sensitive, false);
                assertEqual(win._installAllBtn.sensitive, false);
                assertEqual(lastUpdateAllTooltip, 'Wait for the current extension operation to finish');
            },
            'Updating…',
            {uuid: island.uuid}
        );
        assertEqual(win._updateAllBtn.sensitive, true);
        assertEqual(win._installAllBtn.sensitive, true);
        assertEqual(lastUpdateAllTooltip, 'Update all 2 installed repository extensions from local checkout');

        // 7. Text-labeled menu button preserves its label during _syncBulkActionButtons()
        let currentLabel = 'Install All Extensions';
        win._installAllBtn.get_label = () => currentLabel;
        win._installAllBtn.set_label = next => { currentLabel = next; };
        win._syncBulkActionButtons();
        assertEqual(currentLabel, 'Install All Extensions');

        tracker.dispose();
    });

    test('filterExtensionsForSidebar() and EXTENSION_PRESETS filter sidebar rows accurately', () => {
        const items = [
            {
                uuid: 'island@nomon.local',
                name: 'Nomon Island',
                description: 'Top pill',
                installedOnDisk: true,
                inRepo: true,
                hasUpdate: true,
                status: {isActive: true, state: EXT_STATE.ACTIVE},
            },
            {
                uuid: 'inset@nomon.local',
                name: 'Nomon Inset',
                description: 'Tiling',
                installedOnDisk: true,
                inRepo: true,
                hasUpdate: false,
                status: {isActive: false, state: EXT_STATE.INACTIVE},
            },
            {
                uuid: 'clip@nomon.local',
                name: 'Nomon Clip',
                description: 'Clipboard',
                installedOnDisk: false,
                inRepo: true,
                hasUpdate: true,
                status: {isActive: false, state: EXT_STATE.UNINSTALLED},
            },
        ];

        assertEqual(filterExtensionsForSidebar(items, {filter: 'all'}).length, 3);
        assertEqual(filterExtensionsForSidebar(items, {filter: 'installed'}).length, 2);
        assertDeepEqual(filterExtensionsForSidebar(items, {filter: 'active'}).map(i => i.uuid), ['island@nomon.local']);
        assertDeepEqual(filterExtensionsForSidebar(items, {filter: 'updates'}).map(i => i.uuid), ['island@nomon.local']);
        assertDeepEqual(filterExtensionsForSidebar(items, {query: 'clipboard'}).map(i => i.uuid), ['clip@nomon.local']);
        assert(EXTENSION_PRESETS.some(p => p.id === 'minimal'), 'Expected minimal preset');
        assert(EXTENSION_PRESETS.some(p => p.id === 'productivity'), 'Expected productivity preset');
        assert(EXTENSION_PRESETS.some(p => p.id === 'full'), 'Expected full preset');

        // Fallback for bare objects without status
        const legacyItems = [
            {uuid: 'focus@nomon.local', name: 'Focus', installedOnDisk: true, inRepo: true, enabled: true, state: EXT_STATE.ACTIVE},
            {uuid: 'file@nomon.local', name: 'File', installedOnDisk: true, inRepo: true, enabled: false, state: EXT_STATE.INACTIVE},
        ];
        assertDeepEqual(filterExtensionsForSidebar(legacyItems, {filter: 'active'}).map(i => i.uuid), ['focus@nomon.local']);
        assertEqual(filterExtensionsForSidebar(legacyItems, {filter: 'updates'}).length, 0);

        // Version comparison helpers & mergeAndSortExtensions() hasUpdate flag
        assertEqual(hasRepoUpdate({version: 2}, {version: 1}), true);
        assertEqual(hasRepoUpdate({version: 1}, {version: 1}), false);
        assertEqual(hasRepoUpdate({version: 1, 'version-name': '1.2.0'}, {version: 1, 'version-name': '1.1.0'}), true);
        assertEqual(hasRepoUpdate({version: 1, 'version-name': '1.2.0'}, {version: 1, 'version-name': '1.2.0'}), false);
        assertEqual(hasExtensionUpdate({inRepo: true, installedOnDisk: true, repoMeta: {version: 3}, installedMeta: {version: 2}}), true);
        assertEqual(hasExtensionUpdate({inRepo: true, installedOnDisk: true, repoMeta: {version: 2}, installedMeta: {version: 2}}), false);

        const merged = mergeAndSortExtensions(
            [
                {slug: 'island', meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 2}, installedOnDisk: true},
                {slug: 'inset', meta: {uuid: 'inset@nomon.local', name: 'Nomon Inset', version: 1}, installedOnDisk: true},
            ],
            {
                'island@nomon.local': {state: EXT_STATE.ACTIVE, version: 1},
                'inset@nomon.local': {state: EXT_STATE.INACTIVE, version: 1},
            },
            {
                shellConnected: true,
                installedExtensions: [
                    {uuid: 'island@nomon.local', meta: {uuid: 'island@nomon.local', version: 1}, installedOnDisk: true},
                    {uuid: 'inset@nomon.local', meta: {uuid: 'inset@nomon.local', version: 1}, installedOnDisk: true},
                ],
            }
        );
        assertDeepEqual(filterExtensionsForSidebar(merged, {filter: 'active'}).map(i => i.uuid), ['island@nomon.local']);
        assertDeepEqual(filterExtensionsForSidebar(merged, {filter: 'updates'}).map(i => i.uuid), ['island@nomon.local']);
    });

    test('NomonManagerApp._refresh() runs repo scan, installed scan, and GNOME Shell query concurrently and suppresses cancelled updates', async () => {
        const app = new NomonManagerApp('/tmp/nomon-test');
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;

        let activeCalls = 0;
        let maxConcurrentCalls = 0;
        const started = [];
        const resolvers = {};

        const trackCall = name => new Promise(resolve => {
            started.push(name);
            activeCalls += 1;
            if (activeCalls > maxConcurrentCalls)
                maxConcurrentCalls = activeCalls;
            resolvers[name] = value => {
                activeCalls -= 1;
                resolve(value);
            };
        });

        app._scanner = {
            scan: () => trackCall('scan'),
            scanInstalled: () => trackCall('scanInstalled'),
        };
        app._shell = {
            isConnected: true,
            lastError: null,
            listExtensions: () => trackCall('listExtensions'),
            dispose: () => {},
        };
        app._shellSettings = {
            userExtensionsDisabled: false,
            isWritable: true,
            dispose: () => {},
        };
        app._ensureDependenciesChecked = () => {};

        const refreshPromise = app._refresh();
        await sleep(10);

        assertEqual(maxConcurrentCalls, 3, 'Expected all 3 refresh data sources to overlap concurrently');
        assertDeepEqual(started.slice().sort(), ['listExtensions', 'scan', 'scanInstalled']);

        resolvers.scan([{
            slug: 'island',
            meta: {uuid: 'island@nomon.local', name: 'Nomon Island', description: 'Top pill', version: 1},
            installedOnDisk: true,
        }]);
        resolvers.scanInstalled([{
            uuid: 'island@nomon.local',
            meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 1},
            installedOnDisk: true,
        }]);
        resolvers.listExtensions({
            'island@nomon.local': {state: 1, hasPrefs: true},
        });

        await refreshPromise;
        assertEqual(mockWindow.connectionBanners.at(-1).connected, true);
        assertEqual(mockWindow.renderedStates.length, 1);
        assertEqual(mockWindow.renderedStates[0].extensions.length, 1);

        // Superseded/cancelled refresh must not emit stale error toasts or banner updates
        const prevToastCount = mockWindow.toasts.length;
        const prevBannerCount = mockWindow.connectionBanners.length;
        const prevRenderCount = mockWindow.renderedStates.length;
        let firstCancellable = null;

        app._scanner = {
            scan: cancellable => {
                firstCancellable = cancellable;
                return new Promise((_resolve, reject) => {
                    cancellable.connect(() => reject(new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Cancelled',
                    })));
                });
            },
            scanInstalled: async () => [],
        };
        app._shell.listExtensions = async () => ({});

        const cancelledRefresh = app._refresh();
        await sleep(5);
        assert(firstCancellable !== null, 'Expected cancellable to be passed to scanner');
        firstCancellable.cancel();
        await cancelledRefresh;

        assertEqual(mockWindow.toasts.length, prevToastCount, 'Cancelled refresh must not show error toast');
        assertEqual(mockWindow.connectionBanners.length, prevBannerCount, 'Cancelled refresh must not update connection banner');
        assertEqual(mockWindow.renderedStates.length, prevRenderCount, 'Cancelled refresh must not render stale state');

        app._onShutdown();
    });

    test('RepoExtensionScanner.scan() and scanInstalled() bound concurrency, stop on cancel, and outperform serial execution', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-scanner-conc-XXXXXX');
        const extRoot = GLib.build_filenamev([tmpRoot, 'extensions']);
        const installBase = GLib.build_filenamev([tmpRoot, 'installed']);
        GLib.mkdir_with_parents(extRoot, 0o700);
        GLib.mkdir_with_parents(installBase, 0o700);

        const slugs = Array.from({length: 10}, (_, i) => `ext-${String(i).padStart(2, '0')}`);
        try {
            for (const slug of slugs) {
                const uuid = `${slug}@nomon.local`;
                const metaJson = JSON.stringify({uuid, name: `Nomon ${slug}`, version: 1});
                const repoDir = GLib.build_filenamev([extRoot, slug]);
                const instDir = GLib.build_filenamev([installBase, uuid]);
                GLib.mkdir_with_parents(repoDir, 0o700);
                GLib.mkdir_with_parents(instDir, 0o700);
                GLib.file_set_contents(GLib.build_filenamev([repoDir, 'metadata.json']), metaJson);
                GLib.file_set_contents(GLib.build_filenamev([instDir, 'metadata.json']), metaJson);
            }

            const makeDelayedIo = (delayMs, metrics) => ({
                readTextFileFn: async (path, cancellable) => {
                    if (cancellable?.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Cancelled',
                        });
                    }
                    metrics.started += 1;
                    metrics.inFlight += 1;
                    if (metrics.inFlight > metrics.maxInFlight)
                        metrics.maxInFlight = metrics.inFlight;
                    try {
                        await sleep(delayMs);
                        if (cancellable?.is_cancelled()) {
                            throw new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.CANCELLED,
                                message: 'Cancelled',
                            });
                        }
                        return await readTextFile(path, cancellable);
                    } finally {
                        metrics.inFlight -= 1;
                    }
                },
                isDirectoryAsyncFn: async (_path, cancellable) => {
                    if (cancellable?.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Cancelled',
                        });
                    }
                    await sleep(delayMs);
                    return true;
                },
            });

            // 1. Bounded parallel scan (concurrency = 4) overlaps work without exceeding cap
            const parallelMetrics = {started: 0, inFlight: 0, maxInFlight: 0};
            const parallelScanner = new RepoExtensionScanner(tmpRoot, {
                installBase,
                scanConcurrency: 4,
                ...makeDelayedIo(12, parallelMetrics),
            });
            const tParStart = GLib.get_monotonic_time();
            const parallelRes = await parallelScanner.scan();
            const parallelMs = (GLib.get_monotonic_time() - tParStart) / 1000;

            assertEqual(parallelRes.length, slugs.length);
            assertDeepEqual(parallelRes.map(r => r.slug), slugs);
            assert(parallelMetrics.maxInFlight > 1, `Expected concurrent scan reads, got maxInFlight=${parallelMetrics.maxInFlight}`);
            assert(parallelMetrics.maxInFlight <= 4, `Expected concurrency <= 4, got ${parallelMetrics.maxInFlight}`);

            // 2. Compare against serial baseline (concurrency = 1)
            const serialMetrics = {started: 0, inFlight: 0, maxInFlight: 0};
            const serialScanner = new RepoExtensionScanner(tmpRoot, {
                installBase,
                scanConcurrency: 1,
                ...makeDelayedIo(12, serialMetrics),
            });
            const tSerStart = GLib.get_monotonic_time();
            const serialRes = await serialScanner.scan();
            const serialMs = (GLib.get_monotonic_time() - tSerStart) / 1000;

            assertDeepEqual(serialRes.map(r => r.slug), slugs);
            assertEqual(serialMetrics.maxInFlight, 1);
            assert(
                parallelMs < serialMs,
                `Expected parallel scan (${parallelMs.toFixed(1)}ms) to be faster than serial (${serialMs.toFixed(1)}ms)`
            );

            // 3. scanInstalled() also runs with bounded concurrency and deterministic UUID order
            const instMetrics = {started: 0, inFlight: 0, maxInFlight: 0};
            const instScanner = new RepoExtensionScanner(tmpRoot, {
                installBase,
                scanConcurrency: 4,
                ...makeDelayedIo(12, instMetrics),
            });
            const installedRes = await instScanner.scanInstalled();
            assertDeepEqual(installedRes.map(r => r.uuid), slugs.map(s => `${s}@nomon.local`));
            assert(instMetrics.maxInFlight > 1 && instMetrics.maxInFlight <= 4);

            // 4. Cancellation stops queued items from starting
            const cancelMetrics = {started: 0, inFlight: 0, maxInFlight: 0};
            const cancellable = new Gio.Cancellable();
            const cancelScanner = new RepoExtensionScanner(tmpRoot, {
                installBase,
                scanConcurrency: 2,
                readTextFileFn: async (path, cancel) => {
                    cancelMetrics.started += 1;
                    if (cancelMetrics.started === 2)
                        cancellable.cancel();
                    await sleep(15);
                    if (cancel?.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Cancelled',
                        });
                    }
                    return await readTextFile(path, cancel);
                },
                isDirectoryAsyncFn: async () => true,
            });

            let cancelCaught = null;
            try {
                await cancelScanner.scan(cancellable);
            } catch (err) {
                cancelCaught = err;
            }
            assert(
                cancelCaught?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                'Expected CANCELLED error from aborted scan'
            );
            assert(
                cancelMetrics.started < slugs.length,
                `Expected cancellation to stop queued reads (started ${cancelMetrics.started} of ${slugs.length})`
            );
        } finally {
            await execCommand(['rm', '-rf', '--', tmpRoot]);
        }
    });
});

describe('Nomon Manager - Presets, Logs, Touchpad Preview, Schema Cache & Async Guards', () => {
    test('_handleApplyPreset() uses real ext.status.isActive to disable out-of-preset extensions and reports accurate count', async () => {
        const enabledCalls = [];
        const disabledCalls = [];
        const app = new NomonManagerApp('/tmp/nomon-test');
        const mockWindow = createMockManagerWindow();
        app._window = mockWindow;
        app._refresh = async () => {};
        app._shell = {
            isConnected: true,
            enableExtension: async uuid => {
                enabledCalls.push(uuid);
                return true;
            },
            disableExtension: async uuid => {
                disabledCalls.push(uuid);
                return true;
            },
            dispose: () => {},
        };

        app._extensions = [
            {uuid: 'island@nomon.local', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'clip@nomon.local', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'focus@nomon.local', installedOnDisk: true, status: {isActive: false}},
        ];

        // Minimal preset only enables island@nomon.local -> must disable clip, skip already-active island and already-inactive focus
        await app._handleApplyPreset('minimal');
        assertDeepEqual(enabledCalls, []);
        assertDeepEqual(disabledCalls, ['clip@nomon.local']);
        assert(mockWindow.toasts.at(-1).includes('1 updated'), `Unexpected toast: ${mockWindow.toasts.at(-1)}`);

        // Re-applying minimal when already matching reports already active with 0 changes
        app._extensions[1].status.isActive = false;
        await app._handleApplyPreset('minimal');
        assert(mockWindow.toasts.at(-1).includes('already active'), `Unexpected toast: ${mockWindow.toasts.at(-1)}`);
        app._onShutdown();
    });

    test('_handleShowLogs() uses action loading feedback and shows error toast on command failure or rejection', async () => {
        let nextResult = {ok: true, exitStatus: 0, stdout: 'island@nomon.local: ready\nother line\n', stderr: ''};
        let shouldThrow = false;
        const app = new NomonManagerApp('/tmp/nomon-test', {
            exec: async () => {
                if (shouldThrow)
                    throw new Error('journalctl unavailable');
                return nextResult;
            },
        });
        const mockWindow = createMockManagerWindow();
        const dialogs = [];
        mockWindow.showLogsDialog = (title, body) => dialogs.push({title, body});
        app._window = mockWindow;

        const ext = {uuid: 'island@nomon.local', displayName: 'Island'};
        await app._handleShowLogs(ext);
        assertEqual(mockWindow.loadingEvents.at(-1).actionKey, 'logs');
        assertEqual(dialogs.length, 1);
        assertEqual(dialogs[0].title, 'Island Logs');
        assertEqual(dialogs[0].body, 'island@nomon.local: ready');

        // Non-ok exit shows error toast and does not open dialog
        nextResult = {ok: false, exitStatus: 1, stdout: '', stderr: 'No journal files were found'};
        await app._handleShowLogs(ext);
        assertEqual(dialogs.length, 1);
        assert(
            mockWindow.toasts.at(-1).includes('Failed to load logs for Island'),
            `Expected error toast, got: ${mockWindow.toasts.at(-1)}`
        );

        // Thrown error shows error toast and clears loading guard
        shouldThrow = true;
        await app._handleShowLogs(ext);
        assertEqual(app._logsLoading, false);
        assert(
            mockWindow.toasts.at(-1).includes('journalctl unavailable'),
            `Expected thrown error toast, got: ${mockWindow.toasts.at(-1)}`
        );
        app._onShutdown();
    });

    test('drawTouchpadPreview() renders with valid palette keys across dark, light, and high-contrast themes without white-block fallback', () => {
        const themes = [
            {dark: true, highContrast: false},
            {dark: false, highContrast: false},
            {dark: true, highContrast: true},
            {dark: false, highContrast: true},
        ];

        for (const theme of themes) {
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 180);
            const cr = new Cairo.Context(surface);
            const colorsUsed = [];
            const origSetSourceRGBA = cr.setSourceRGBA.bind(cr);
            cr.setSourceRGBA = (r, g, b, a) => {
                colorsUsed.push([r, g, b, a]);
                return origSetSourceRGBA(r, g, b, a);
            };
            drawTouchpadPreview(cr, 320, 180, {
                extension: {status: {isActive: true}},
                theme,
            });
            assert(colorsUsed.length >= 10, 'Expected touchpad preview to draw multiple themed shapes');
            // In dark non-HC mode, inactive tiles/sliders must NOT be solid opaque white (1, 1, 1, 1.0)
            if (theme.dark && !theme.highContrast) {
                const opaqueWhiteCount = colorsUsed.filter(
                    ([r, g, b, a]) => r === 1 && g === 1 && b === 1 && a >= 0.99
                ).length;
                assertEqual(opaqueWhiteCount, 0, 'Dark touchpad preview must not paint opaque white fallback blocks');
            }
        }
    });

    test('_readExtensionSettings() caches compiled schema sources and Gio.Settings per (schemaDir, schemaId) and clears on invalidation', async () => {
        const app = new NomonManagerApp('/tmp/nomon-test');
        const schemaDir = GLib.build_filenamev(['/app/nomon', 'dist', 'island@nomon.local', 'schemas']);
        const origNewFromDir = Gio.SettingsSchemaSource.new_from_directory;
        let diskReads = 0;
        const fakeSettings = {get_strv: () => ['media']};
        const fakeSchema = {id: 'org.gnome.shell.extensions.nomon-island'};
        Gio.SettingsSchemaSource.new_from_directory = () => {
            diskReads += 1;
            return {
                lookup: id => (id === 'org.gnome.shell.extensions.nomon-island' ? fakeSchema : null),
            };
        };

        try {
            // Prime settings cache via lookup when missing schema -> cached as null
            assertEqual(app._readExtensionSettings('org.gnome.shell.extensions.missing', schemaDir), null);
            assertEqual(app._readExtensionSettings('org.gnome.shell.extensions.missing', schemaDir), null);
            assertEqual(diskReads, 1, 'Expected repeated lookups in same schemaDir to reuse cached SettingsSchemaSource');

            // Direct cache hit returns identical instance without extra disk read
            app._extensionSettingsCache.set(`${schemaDir}\0org.gnome.shell.extensions.nomon-island`, fakeSettings);
            const first = app._readExtensionSettings('org.gnome.shell.extensions.nomon-island', schemaDir);
            const second = app._readExtensionSettings('org.gnome.shell.extensions.nomon-island', schemaDir);
            assertEqual(first, fakeSettings);
            assertEqual(second, fakeSettings);
            assertEqual(diskReads, 1);

            // Clearing cache forces fresh read
            app._clearExtensionSettingsCache();
            assertEqual(app._extensionSettingsCache.size, 0);
            assertEqual(app._schemaSourceCache.size, 0);
        } finally {
            Gio.SettingsSchemaSource.new_from_directory = origNewFromDir;
            app._onShutdown();
        }
    });

    test('syncSecurityNoticeSection() avoids tearing down and rebuilding rows when selected UUID is unchanged', () => {
        let removals = 0;
        const group = {
            visible: false,
            title: '',
            description: '',
            add() {},
            remove() {
                removals += 1;
            },
        };
        const existingRows = [{id: 'row-1'}, {id: 'row-2'}];

        // Same UUID -> returns existingRows untouched with zero removals
        const unchanged = syncSecurityNoticeSection(
            group,
            existingRows,
            {uuid: 'touchpad@nomon.local'},
            'touchpad@nomon.local'
        );
        assertEqual(unchanged, existingRows);
        assertEqual(removals, 0, 'Unchanged UUID must not remove/rebuild security notice rows');

        // Different UUID without notice -> removes old rows and hides group
        const cleared = syncSecurityNoticeSection(
            group,
            existingRows,
            {uuid: 'island@nomon.local'},
            'touchpad@nomon.local'
        );
        assertEqual(removals, 2);
        assertDeepEqual(cleared, []);
        assertEqual(group.visible, false);
    });

    test('async guards prevent concurrent toggle/install/bulk races, Ctrl+R respects in-progress refresh, and failed dep checks show error state', async () => {
        let resolveEnable = null;
        let enableCalls = 0;
        let installCalls = 0;
        let refreshCalls = 0;
        let resolveRefresh = null;

        const app = new NomonManagerApp('/tmp/nomon-test', {
            installService: {
                installExtension: async () => {
                    installCalls += 1;
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
                installAll: async () => {
                    installCalls += 1;
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
            },
            packageUpdates: {
                checkForExtension: async () => {
                    throw new Error('local cache probe failed');
                },
            },
        });
        const mockWindow = createMockManagerWindow();
        const depReports = [];
        mockWindow.setDependencyReport = (uuid, report) => depReports.push({uuid, report});
        mockWindow.setDependencyChecking = () => {};
        app._window = mockWindow;
        app._shell = {
            isConnected: true,
            enableExtension: async () => {
                enableCalls += 1;
                return new Promise(r => {
                    resolveEnable = r;
                });
            },
            disableExtension: async () => true,
            dispose: () => {},
        };
        app._refresh = async () => {
            refreshCalls += 1;
            if (resolveRefresh === 'hold') {
                await new Promise(r => {
                    resolveRefresh = r;
                });
            }
        };

        const ext = {uuid: 'island@nomon.local', slug: 'island', displayName: 'Island', installedOnDisk: true};

        // 1. Concurrent toggle + install + bulk install on same extension are blocked while toggle is active
        const toggleP = app._handleToggleExtension(ext, true);
        await app._handleToggleExtension(ext, false);
        await app._handleInstallExtension(ext);
        await app._runInstallAll();
        assertEqual(enableCalls, 1, 'Duplicate toggle must be ignored while in flight');
        assertEqual(installCalls, 0, 'Install and bulk install must be blocked while toggle is in flight');
        resolveEnable(true);
        await toggleP;

        // 2. Overlapping _refreshWithLoading() (e.g. rapid Ctrl+R / F5) is guarded
        refreshCalls = 0;
        resolveRefresh = 'hold';
        const r1 = app._refreshWithLoading();
        const r2 = app._refreshWithLoading();
        assertEqual(refreshCalls, 1, 'Overlapping _refreshWithLoading() must be ignored');
        resolveRefresh();
        await Promise.all([r1, r2]);

        // 3. NomonManagerWindow._handleShortcutAction('refresh') respects loading/insensitive refresh button
        let shortcutRefreshCount = 0;
        const win = Object.create(NomonManagerWindow.prototype);
        win._tracker = {disposed: false};
        win._callbacks = {onRefresh: () => { shortcutRefreshCount += 1; }};
        win._refreshBtn = {sensitive: false};
        win._buttonLoader = {isLoading: () => true};
        assertEqual(win._handleShortcutAction('refresh'), true);
        assertEqual(shortcutRefreshCount, 0, 'Refresh shortcut must not fire while refresh button is loading');
        win._refreshBtn.sensitive = true;
        win._buttonLoader = {isLoading: () => false};
        assertEqual(win._handleShortcutAction('refresh'), true);
        assertEqual(shortcutRefreshCount, 1);

        // 4. Failed dependency detection populates explicit error state instead of leaving spinner stuck
        const errReport = await app._ensureDependenciesChecked('file@nomon.local');
        assertEqual(errReport?.error, true);
        assertEqual(errReport?.errorMessage, 'local cache probe failed');
        assertEqual(depReports.at(-1)?.report?.error, true);

        // Verify _syncDependencyGroup renders error row and clears loadingRow
        const {win: depWin, tracker: depTracker} = createMockWindowForDetailActions();
        const groupRows = [];
        depWin._depsGroup = {
            visible: false,
            description: '',
            add(row) {
                groupRows.push(row);
            },
            remove(row) {
                const idx = groupRows.indexOf(row);
                if (idx !== -1)
                    groupRows.splice(idx, 1);
            },
        };
        depWin._depsUpdatesBtn = {visible: false};
        depWin._createDependencyLoadingRow = () => ({kind: 'loading'});
        depWin._createDependencyErrorRow = msg => ({kind: 'error', subtitle: msg});
        depWin._syncDepsRefreshButton = () => {};
        const fileExt = createSampleExtension('file@nomon.local', {displayName: 'File'});

        // Initially loading
        depWin._syncDependencyGroup(fileExt);
        assertEqual(depWin._depMode, 'loading');
        assertEqual(groupRows.length, 1);
        assertEqual(groupRows[0].kind, 'loading');

        // On error report -> replaces loading spinner with explicit error row
        depWin._dependencyReports.set('file@nomon.local', errReport);
        depWin._syncDependencyGroup(fileExt);
        assertEqual(depWin._depMode, 'error');
        assertEqual(depWin._depLoadingRow, null);
        assertEqual(groupRows.length, 1);
        assertEqual(groupRows[0].kind, 'error');
        assertEqual(groupRows[0].subtitle, 'local cache probe failed');

        depTracker.dispose();
        app._onShutdown();
    });

    test('NomonManagerApp._detectDevTools() gates Run Quality Checks behind NOMON_DEV_TOOLS=1 and scripts/check.sh', async () => {
        const prevDevTools = GLib.getenv('NOMON_DEV_TOOLS');
        const observed = [];

        const app = new NomonManagerApp();
        app._window = {
            setDevToolsAvailable: val => observed.push(val),
        };

        try {
            GLib.unsetenv('NOMON_DEV_TOOLS');
            const disabled = await app._detectDevTools();
            assertEqual(disabled, false);
            assertEqual(observed[observed.length - 1], false);

            GLib.setenv('NOMON_DEV_TOOLS', '1', true);
            const enabled = await app._detectDevTools();
            assertEqual(enabled, true);
            assertEqual(observed[observed.length - 1], true);

            // Missing check.sh in non-repo root keeps dev tools disabled
            const missingApp = new NomonManagerApp('/tmp/nonexistent-nomon-root');
            const missingObserved = [];
            missingApp._window = {
                setDevToolsAvailable: val => missingObserved.push(val),
            };
            const missingRes = await missingApp._detectDevTools();
            assertEqual(missingRes, false);
            assertEqual(missingObserved[missingObserved.length - 1], false);
            missingApp._onShutdown();
        } finally {
            if (prevDevTools === null)
                GLib.unsetenv('NOMON_DEV_TOOLS');
            else
                GLib.setenv('NOMON_DEV_TOOLS', prevDevTools, true);
            app._onShutdown();
        }
    });

    test('settingsHelpers exported utilities handle schema checks, strv writes, GDK colors, string lists, and bound rows safely', () => {
        // 1. hasSchemaKey & safeSetStrv
        assertEqual(hasSchemaKey(null, 'any-key'), false);
        assertEqual(hasSchemaKey(undefined, 'any-key'), false);
        assertEqual(hasSchemaKey({}, 'any-key'), true);

        const schemaMock = {
            settings_schema: {
                has_key: k => k === 'allowed-key',
            },
            written: new Map(),
            set_strv(key, value) {
                this.written.set(key, [...value]);
            },
        };
        assertEqual(hasSchemaKey(schemaMock, 'allowed-key'), true);
        assertEqual(hasSchemaKey(schemaMock, 'missing-key'), false);

        safeSetStrv(schemaMock, 'allowed-key', ['a', 'b']);
        assertDeepEqual(schemaMock.written.get('allowed-key'), ['a', 'b']);
        safeSetStrv(schemaMock, 'missing-key', ['c']);
        assertEqual(schemaMock.written.has('missing-key'), false);

        // 2. indexOfOption & makeStringList
        const options = [{id: 'one', label: 'One'}, {id: 'two', label: 'Two'}];
        assertEqual(indexOfOption(options, 'two'), 1);
        assertEqual(indexOfOption(options, 'unknown'), 0);

        const stringList = makeStringList(['Alpha', 'Beta']);
        if (stringList) {
            assertEqual(stringList.get_n_items(), 2);
            assertEqual(stringList.get_string(0), 'Alpha');
            assertEqual(stringList.get_string(1), 'Beta');
        }

        // 3. parseHexToGdkRgba & gdkRgbaToHex
        assertEqual(gdkRgbaToHex(null), null);
        assertEqual(gdkRgbaToHex({red: 1, green: 0, blue: 0.5}), '#ff0080');
        const parsedRgba = parseHexToGdkRgba('#78aeed');
        if (parsedRgba)
            assertEqual(gdkRgbaToHex(parsedRgba), '#78aeed');
        assertEqual(parseHexToGdkRgba('not-a-color'), null);

        // 4. createIntSpinRow & createBoundSwitchRow (when GTK display is available)
        if (Gtk.is_initialized?.() || Gtk.init_check?.()) {
            const tracker = new ResourceTracker();
            const store = new Map([
                ['test-int', 12],
                ['test-bool', true],
            ]);
            const fakeSettings = {
                settings_schema: {has_key: k => store.has(k)},
                get_int: k => store.get(k),
                set_int: (k, v) => store.set(k, v),
                get_boolean: k => store.get(k),
                set_boolean: (k, v) => store.set(k, v),
            };

            const spinEvents = [];
            const spinRow = createIntSpinRow({
                tracker,
                settings: fakeSettings,
                key: 'test-int',
                title: 'Test Int <raw>',
                subtitle: 'Subtitle & more',
                lower: 0,
                upper: 64,
                step: 2,
                pageIncrement: 8,
                defaultValue: 4,
                onChanged: v => spinEvents.push(v),
            });
            assertEqual(spinRow.use_markup, false);
            assertEqual(spinRow.digits, 0);
            assertEqual(spinRow.adjustment.lower, 0);
            assertEqual(spinRow.adjustment.upper, 64);
            assertEqual(spinRow.adjustment.step_increment, 2);
            assertEqual(spinRow.adjustment.page_increment, 8);
            assertEqual(spinRow.get_value(), 12);
            spinRow.set_value(20);
            assertEqual(store.get('test-int'), 20);
            assertEqual(spinEvents[spinEvents.length - 1], 20);

            const switchEvents = [];
            const switchRow = createBoundSwitchRow({
                tracker,
                settings: fakeSettings,
                key: 'test-bool',
                title: 'Test Switch <raw>',
                subtitle: 'Switch subtitle',
                onChanged: v => switchEvents.push(v),
            });
            assertEqual(switchRow.use_markup, false);
            assertEqual(switchRow.active, true);
            switchRow.active = false;
            assertEqual(store.get('test-bool'), false);
            assertEqual(switchEvents[switchEvents.length - 1], false);

            tracker.dispose();
        }
    });
});

// Allow running this file standalone via `gjs -m tests/manager.test.js`
if (System.programInvocationName?.endsWith('manager.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;

    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.message ?? err}`);
                if (err?.stack)
                    printerr(err.stack);
                exitCode = 1;
            })
            .finally(() => {
                loop.quit();
            });
        return GLib.SOURCE_REMOVE;
    });

    loop.run();
    System.exit(exitCode);
}
