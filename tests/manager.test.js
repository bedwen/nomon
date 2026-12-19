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
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    runSuites,
    test,
} from './harness.js';
import {NOMON_COLORS, NOMON_DESIGN_TOKENS} from '../shared/designTokens.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    EXT_STATE,
    formatManagerDisplayName,
    formatVersion,
    isNomonUuid,
    mergeAndSortExtensions,
    resolveExtensionStatus,
    resolvePrefsAvailability,
    resolveSelection,
    shouldShowStatusPill,
    unpackVariant,
} from '../tools/manager/logic/extensionModel.js';
import {PreviewRegistry} from '../tools/manager/logic/previewRegistry.js';
import {parseColorToRgba} from '../tools/manager/previews/cairoHelpers.js';
import {
    createNomonPreviewRegistry,
    drawGenericNomonPreview,
    drawInsetPreview,
    drawIslandPreview,
} from '../tools/manager/previews/desktopPreviews.js';
import {
    DISABLE_USER_EXTENSIONS_KEY,
    SHELL_BUS_NAME,
    SHELL_INTERFACE,
    SHELL_OBJECT_PATH,
    ShellDbusService,
    ShellSettingsService,
} from '../tools/manager/services/shellDbusService.js';
import {buildManagerCss} from '../tools/manager/ui/styles.js';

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
        assertEqual(registry.has('future@nomon.local'), false);

        assertEqual(registry.resolve('island@nomon.local'), drawIslandPreview);
        assertEqual(registry.resolve('inset@nomon.local'), drawInsetPreview);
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
