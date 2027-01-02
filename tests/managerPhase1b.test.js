/**
 * tests/managerPhase1b.test.js
 *
 * Unit and contract tests for Phase 1B of Nomon Manager unification:
 * - parseManagerCliArgs() handling --extension <slug|uuid> and positional rootDir
 * - shared/prefsBridge.js argv resolution, launch fallback, and zero-shell safety
 * - Registry exposes all 8 @nomon.local embedded settings pages
 * - Focus, Shelf, Salah, and Touchpad embedded settings pages build and dispose cleanly
 * - NomonManagerWindow.openExtensionSettings(uuid) routes directly to the Settings tab
 * - All 8 extension prefs.js files are thin Libadwaita bridges
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    buildManagerCandidatePaths,
    launchNomonManager,
    normalizeExtensionSlug,
    resolveManagerLaunchArgv,
} from '../shared/prefsBridge.js';
import {
    EXT_STATE,
    parseManagerCliArgs,
} from '../tools/manager/logic/extensionModel.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {
    EMBEDDED_SETTINGS_UUIDS,
    buildExtensionSettingsPage,
    hasEmbeddedSettingsPage,
} from '../tools/manager/ui/settings/index.js';
import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

const ALL_SLUGS = [
    'island',
    'inset',
    'file',
    'clip',
    'command',
    'shelf',
    'focus',
    'salah',
    'touchpad',
];

function createMockGSettings(initial = {}) {
    const store = new Map(Object.entries(initial));
    const listeners = new Map();
    let nextId = 1;

    const emit = key => {
        for (const entry of listeners.values()) {
            if (entry.signal === `changed::${key}`)
                entry.cb();
        }
    };

    return {
        settings_schema: {
            has_key: () => true,
        },
        get_boolean: key => Boolean(store.get(key) ?? false),
        set_boolean: (key, val) => {
            store.set(key, Boolean(val));
            emit(key);
        },
        get_int: key => Number(store.get(key) ?? 0),
        set_int: (key, val) => {
            store.set(key, Math.round(Number(val)));
            emit(key);
        },
        get_double: key => Number(store.get(key) ?? 0),
        set_double: (key, val) => {
            store.set(key, Number(val));
            emit(key);
        },
        get_string: key => String(store.get(key) ?? ''),
        set_string: (key, val) => {
            store.set(key, String(val));
            emit(key);
        },
        get_strv: key => {
            const val = store.get(key);
            return Array.isArray(val) ? [...val] : [];
        },
        set_strv: (key, val) => {
            store.set(key, Array.isArray(val) ? [...val] : []);
            emit(key);
        },
        reset: key => {
            store.delete(key);
            emit(key);
        },
        connect: (signal, cb) => {
            const id = nextId++;
            listeners.set(id, {signal, cb});
            return id;
        },
        disconnect: id => {
            listeners.delete(id);
        },
        _listenerCount: () => listeners.size,
    };
}

function makeExt(uuid, name, {installedOnDisk = true, isActive = true} = {}) {
    return {
        uuid,
        slug: uuid.split('@')[0],
        name,
        displayName: name,
        description: `${name} test extension`,
        badgeLabel: null,
        versionLabel: 'v1.0',
        installedOnDisk,
        inRepo: true,
        enabled: isActive,
        hasPrefs: true,
        hasError: false,
        status: {
            label: isActive ? 'Active' : 'Inactive',
            tone: isActive ? 'active' : 'neutral',
            detail: isActive ? 'Enabled and running' : 'Disabled',
            isActive,
            canToggle: true,
            state: isActive ? EXT_STATE.ACTIVE : EXT_STATE.INACTIVE,
        },
    };
}

describe('Nomon Manager Phase 1B - CLI Routing & Prefs Bridge Helper', () => {
    test('parseManagerCliArgs handles slug, UUID, equals form, rootDir, and rejects unsafe targets', () => {
        assertDeepEqual(parseManagerCliArgs([]), {
            rootDirArg: null,
            initialExtensionUuid: null,
        });

        assertDeepEqual(parseManagerCliArgs(['/repo/nomon']), {
            rootDirArg: '/repo/nomon',
            initialExtensionUuid: null,
        });

        assertDeepEqual(parseManagerCliArgs(['--extension', 'focus']), {
            rootDirArg: null,
            initialExtensionUuid: 'focus@nomon.local',
        });

        assertDeepEqual(parseManagerCliArgs(['--extension=salah@nomon.local']), {
            rootDirArg: null,
            initialExtensionUuid: 'salah@nomon.local',
        });

        assertDeepEqual(parseManagerCliArgs(['/repo/nomon', '--extension', 'touchpad']), {
            rootDirArg: '/repo/nomon',
            initialExtensionUuid: 'touchpad@nomon.local',
        });

        assertDeepEqual(parseManagerCliArgs(['--extension', '../evil;sh']), {
            rootDirArg: null,
            initialExtensionUuid: null,
        });

        assertDeepEqual(parseManagerCliArgs(['--extension', 'foo@other.org']), {
            rootDirArg: null,
            initialExtensionUuid: null,
        });
    });

    test('normalizeExtensionSlug validates canonical slugs and UUIDs', () => {
        assertEqual(normalizeExtensionSlug('shelf'), 'shelf');
        assertEqual(normalizeExtensionSlug('Shelf@nomon.local'), 'shelf');
        assertEqual(normalizeExtensionSlug('  touchpad  '), 'touchpad');
        assertEqual(normalizeExtensionSlug(''), null);
        assertEqual(normalizeExtensionSlug('bad/slug'), null);
        assertEqual(normalizeExtensionSlug('foo@example.com'), null);
    });

    test('resolveManagerLaunchArgv resolves PATH binary, local bin, repo checkout, and unavailable fallback', async () => {
        const fromPath = await resolveManagerLaunchArgv('focus', {
            findProgramInPath: name => (name === 'nomon-manager' ? '/usr/local/bin/nomon-manager' : null),
            isSafeFileFn: async () => false,
        });
        assertDeepEqual(fromPath, ['/usr/local/bin/nomon-manager', '--extension', 'focus']);

        const fromLocalBin = await resolveManagerLaunchArgv('shelf@nomon.local', {
            findProgramInPath: name => (name === 'gjs' ? '/usr/bin/gjs' : null),
            homeDir: '/home/tester',
            isSafeFileFn: async path => path === '/home/tester/.local/bin/nomon-manager',
        });
        assertDeepEqual(fromLocalBin, ['/home/tester/.local/bin/nomon-manager', '--extension', 'shelf']);

        const fromCheckout = await resolveManagerLaunchArgv('salah', {
            findProgramInPath: name => (name === 'gjs' ? '/usr/bin/gjs' : null),
            homeDir: '/home/tester',
            extensionPath: '/opt/nomon/extensions/salah',
            isSafeFileFn: async path => path === '/opt/nomon/tools/manager.js',
        });
        assertDeepEqual(fromCheckout, ['/usr/bin/gjs', '-m', '/opt/nomon/tools/manager.js', '--extension', 'salah']);

        const missing = await resolveManagerLaunchArgv('touchpad', {
            findProgramInPath: () => null,
            homeDir: '/home/tester',
            isSafeFileFn: async () => false,
        });
        assertEqual(missing, null);

        const candidates = buildManagerCandidatePaths({
            homeDir: '/home/tester',
            extensionPath: '/opt/nomon/extensions/island',
        });
        assert(candidates.scriptCandidates[0] === '/opt/nomon/tools/manager.js');
    });

    test('launchNomonManager spawns explicit argv arrays and returns clear fallback on error', async () => {
        const spawned = [];
        const okRes = await launchNomonManager('clip', {
            resolveArgvFn: async () => ['/usr/bin/gjs', '-m', '/opt/nomon/tools/manager.js', '--extension', 'clip'],
            spawnFn: argv => {
                spawned.push(argv);
            },
        });
        assertEqual(okRes.ok, true);
        assertDeepEqual(spawned, [['/usr/bin/gjs', '-m', '/opt/nomon/tools/manager.js', '--extension', 'clip']]);

        const missingRes = await launchNomonManager('clip', {
            resolveArgvFn: async () => null,
            spawnFn: () => {
                throw new Error('should not spawn');
            },
        });
        assertEqual(missingRes.ok, false);
        assert(missingRes.reason.includes('Nomon Manager'));

        const errRes = await launchNomonManager('clip', {
            resolveArgvFn: async () => ['/usr/bin/nomon-manager', '--extension', 'clip'],
            spawnFn: () => {
                throw new Error('exec failed');
            },
        });
        assertEqual(errRes.ok, false);
        assert(errRes.reason.includes('exec failed'));
    });
});

function ensureAdwDisplayReady() {
    if (!Gtk.init_check() || !Gdk.Display.get_default())
        return false;
    if (typeof Adw.init === 'function')
        Adw.init();
    return true;
}

describe('Nomon Manager Phase 1B - All 8 Embedded Settings Pages', () => {
    test('registry exposes all 9 @nomon.local extensions', () => {
        assertEqual(EMBEDDED_SETTINGS_UUIDS.length, 9);
        for (const slug of ALL_SLUGS)
            assertEqual(hasEmbeddedSettingsPage(`${slug}@nomon.local`), true);
        assertEqual(hasEmbeddedSettingsPage('nonexistent@nomon.local'), false);
    });

    test('focus, shelf, salah, and touchpad settings pages build, handle shelf shortcut delegation, and dispose cleanly', () => {
        if (!ensureAdwDisplayReady())
            return;

        const islandSettings = createMockGSettings({
            'toggle-shelf-shortcut': ['<Super><Alt>s'],
        });

        const configs = {
            'focus@nomon.local': {
                'display-mode': 'companion',
                'top-margin': 6,
                'default-tag': 'Deep Work',
                'focus-duration-min': 25,
                'short-break-min': 5,
                'long-break-min': 15,
                'sessions-before-long-break': 4,
                'daily-goal-sessions': 4,
                'auto-dnd': true,
                'break-alert-mode': 'overlay',
                'pause-on-lockscreen': false,
                'auto-resume-after-unlock': false,
                'toggle-focus-shortcut': ['<Super><Alt>f'],
            },
            'shelf@nomon.local': {
                'slot-count': 5,
                'overflow-policy': 'fifo',
                'remove-on-drag-out': true,
                'max-image-size-mb': 10,
                'persist-items': true,
                'auto-expire-minutes': 0,
            },
            'salah@nomon.local': {
                'location-configured': true,
                'latitude': 21.4225,
                'longitude': 39.8262,
                'elevation-meters': 277,
                'calculation-method': 'UMM_AL_QURA',
                'madhab': 'STANDARD',
                'high-latitude-rule': 'AUTO',
                'rounding-mode': 'NEAREST',
                'hijri-adjustment': 0,
                'reminder-enabled': true,
                'reminder-minutes': 15,
                'notify-at-time': true,
                'sound-enabled': false,
            },
            'touchpad@nomon.local': {
                'toggle-touchpad-shortcut': ['<Super>z'],
                'input-mode': 'auto',
                'activation-mode': 'hybrid',
                'show-hud': true,
                'idle-timeout-seconds': 5,
                'edge-width-percent': 14,
                'deadzone-percent': 3,
                'slider-sensitivity': 1.2,
                'left-edge-action': 'brightness',
                'right-edge-action': 'volume',
                'top-edge-action': 'media-track',
                'bottom-edge-action': 'workspace',
                'grid-layout': '2x3',
                'grid-trigger-mode': 'click',
                'grid-actions': ['mic-mute', 'screenshot', 'night-light', 'media-play-pause', 'dnd-toggle', 'dark-style'],
                'secondary-grid-actions': ['inset-tile-left', 'inset-tile-fill', 'inset-tile-right'],
            },
        };

        for (const [uuid, initial] of Object.entries(configs)) {
            const tracker = new ResourceTracker();
            const settings = createMockGSettings(initial);
            const built = buildExtensionSettingsPage({
                uuid,
                extension: makeExt(uuid, uuid),
                settings,
                tracker,
                callbacks: {
                    onGetExtensionSettings: req => (req?.uuid === 'island@nomon.local' ? islandSettings : null),
                },
            });
            assert(built !== null && built.widget !== null, `expected built page for ${uuid}`);
            tracker.dispose();
            assertEqual(settings._listenerCount(), 0, `expected zero leaked signals for ${uuid}`);
        }
        assertEqual(islandSettings._listenerCount(), 0, 'expected zero leaked signals on delegated islandSettings');

        // Verify Shelf also handles missing Nomon Island settings gracefully
        const shelfTracker = new ResourceTracker();
        const shelfOnly = createMockGSettings({'slot-count': 4, 'overflow-policy': 'reject'});
        const builtShelfOnly = buildExtensionSettingsPage({
            uuid: 'shelf@nomon.local',
            extension: makeExt('shelf@nomon.local', 'Nomon Shelf'),
            settings: shelfOnly,
            tracker: shelfTracker,
            callbacks: {},
        });
        assert(builtShelfOnly !== null && builtShelfOnly.widget !== null);
        shelfTracker.dispose();
        assertEqual(shelfOnly._listenerCount(), 0);
    });

    test('new settings pages obey pure UI guardrails (zero sync I/O, zero services imports, zero raw shortcut entries)', async () => {
        const files = [
            'tools/manager/ui/settings/focusSettingsPage.js',
            'tools/manager/ui/settings/shelfSettingsPage.js',
            'tools/manager/ui/settings/salahSettingsPage.js',
            'tools/manager/ui/settings/touchpadSettingsPage.js',
        ];
        for (const rel of files) {
            const src = await readTextFile(rel);
            assert(!/from\s+['"](?:\.\.\/)+services\//.test(src), `${rel} must not import from services/`);
            assert(!/from\s+['"][^'"]*extensions\//.test(src), `${rel} must not import across extensions/`);
            assert(!src.includes('spawn_command_line_async'), `${rel} must not use shell command launcher`);
            assert(!src.includes('EvdevSubprocessClient'), `${rel} must not spawn helper subprocesses in Manager`);
            assert(!src.includes('GTK accelerator'), `${rel} must not use raw accelerator text entry fields`);
            assert(!src.includes('dim-label'), `${rel} must use dimmed instead of deprecated dim-label`);
        }

        const shelfSrc = await readTextFile('tools/manager/ui/settings/shelfSettingsPage.js');
        assert(shelfSrc.includes("'toggle-shelf-shortcut'"), 'shelfSettingsPage must manage toggle-shelf-shortcut');
        assert(shelfSrc.includes('createShortcutRecorderRow'), 'shelfSettingsPage must use visual shortcut recorder');
        assert(shelfSrc.includes("'clear-on-logout'"), 'shelfSettingsPage must bind Phase 4 clear-on-logout key');

        const focusSrc = await readTextFile('tools/manager/ui/settings/focusSettingsPage.js');
        assert(focusSrc.includes('createShortcutRecorderRow'), 'focusSettingsPage must use visual shortcut recorder');
        assert(
            !focusSrc.includes("key: 'synergy-inset-focus-mode'") &&
            !focusSrc.includes("key: 'synergy-salah-aware'"),
            'focusSettingsPage must not duplicate parent synergy bridge toggle switches'
        );
        assert(
            focusSrc.includes("bindBridgeSubOptionSensitivity(tracker, insetProfileRow, settings, 'synergy-inset-focus-mode'") &&
            focusSrc.includes("bindBridgeSubOptionSensitivity(tracker, salahBufferRow, settings, 'synergy-salah-aware'"),
            'focusSettingsPage must bind sub-option sensitivity to parent synergy bridge keys'
        );

        const salahSrc = await readTextFile('tools/manager/ui/settings/salahSettingsPage.js');
        assert(salahSrc.includes('calculateSalahTimes'), 'salahSettingsPage must render live prayer preview');
        assert(salahSrc.includes("'silent-mode-enabled'"), 'salahSettingsPage must bind Phase 5 Silent Prayer Mode key');
    });

    test('NomonManagerWindow.openExtensionSettings switches directly to the embedded settings view', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const app = new Adw.Application({application_id: 'local.nomon.Manager.TestPhase1b'});
        const selectedEvents = [];
        const mockSettings = createMockGSettings({'slot-count': 5, 'overflow-policy': 'fifo'});
        const win = new NomonManagerWindow({
            application: app,
            tracker,
            previewRegistry: createNomonPreviewRegistry(),
            callbacks: {
                onSelectExtension: uuid => selectedEvents.push(uuid),
                onGetExtensionSettings: () => mockSettings,
            },
        });

        const exts = ALL_SLUGS.map(slug => makeExt(`${slug}@nomon.local`, `Nomon ${slug}`));
        win.renderState(exts, 'island@nomon.local', {shellConnected: true, userExtensionsDisabled: false});
        win.setActiveHub('profiles');

        assertEqual(win.openExtensionSettings('shelf@nomon.local'), true);
        assertEqual(win.getActiveHub(), 'extensions');
        assertEqual(win._detailViewMode, 'settings');
        assertEqual(win._selectedUuid, 'shelf@nomon.local');
        assert(selectedEvents.includes('shelf@nomon.local'));
        assertEqual(win.openExtensionSettings('missing@nomon.local'), false);

        tracker.dispose();
        assertEqual(mockSettings._listenerCount(), 0);
    });
});

describe('Nomon Manager Phase 1B - All 8 prefs.js Thin Bridges', () => {
    test('all 8 extensions/*/prefs.js files are thin Libadwaita bridges targeting their exact slug', async () => {
        const seenSlugs = new Set();
        for (const slug of ALL_SLUGS) {
            const path = `extensions/${slug}/prefs.js`;
            const src = await readTextFile(path);

            assert(
                src.includes("from './lib/shared/prefsBridge.js'"),
                `${path} must reuse ./lib/shared/prefsBridge.js`
            );
            assert(
                src.includes('fillManagerBridgePreferencesWindow('),
                `${path} must delegate to fillManagerBridgePreferencesWindow`
            );
            assert(
                src.includes(`slug: '${slug}'`),
                `${path} must pass slug '${slug}'`
            );
            assert(!src.includes('sh -c') && !src.includes('spawn_command_line_async'),
                `${path} must not invoke shell strings`);
            assert(!src.includes('new Adw.EntryRow'),
                `${path} must not render raw settings EntryRows`);
            assert(!src.includes('Edit button in the expanded island'),
                `${path} must not contain stale in-Island Edit button references`);
            assert(src.length < 1500, `${path} should remain a lightweight thin bridge`);
            seenSlugs.add(slug);
        }
        assertEqual(seenSlugs.size, 9);

        const bridgeSrc = await readTextFile('shared/prefsBridge.js');
        assert(bridgeSrc.includes('new Adw.StatusPage'), 'prefsBridge must render Adw.StatusPage');
        assert(bridgeSrc.includes('Open in Nomon Manager'), 'prefsBridge must include Open in Nomon Manager button');
        assert(bridgeSrc.includes('Gio.Subprocess.new(argv'), 'prefsBridge must spawn with explicit argv array');
        assert(bridgeSrc.includes('ResourceTracker'), 'prefsBridge must track signals with ResourceTracker');
    });
});
