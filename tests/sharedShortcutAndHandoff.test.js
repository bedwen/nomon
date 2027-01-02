/**
 * tests/sharedShortcutAndHandoff.test.js
 *
 * Unit and contract tests for:
 * - shared/shortcutConflictLogic.js (accelerator validation, normalization,
 *   conflict detection, readable formatting, and byte <-> KB/MB conversions)
 * - shared/shortcutPrefs.js (external/sibling binding collector including
 *   nomon-touchpad and multi-shortcut sibling conflict controller)
 * - shared/extensionDependencyLogic.js & shared/prefsBridge.js &
 *   extensions/shelf/prefs.js (live Nomon Island status banner mapping & async D-Bus)
 * - extensions/file/services/fileKeybindingService.js (Shell.ActionMode.POPUP)
 * - extensions/file/services/dbusTriggerService.js (OpenForUrisWithStatus)
 * - extensions/clip/services/clipboardMonitorService.js & clipClassifier.js
 *   (async file existence check, structured openInNomonFile reason codes,
 *   and distinct plain-language handoff notifications)
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {ResourceTracker} from '../shared/lifecycle.js';
import {
    acceleratorsEqual,
    bytesToKilobytes,
    bytesToMegabytes,
    findShortcutConflicts,
    formatAcceleratorLabel,
    formatShortcutConflictSummary,
    isValidAcceleratorString,
    kilobytesToBytes,
    megabytesToBytes,
    normalizeAccelerator,
} from '../shared/shortcutConflictLogic.js';
import {
    NOMON_EXTENSION_SHORTCUT_SCHEMAS,
    collectExternalShortcutBindings,
    createShortcutGroupController,
} from '../shared/shortcutPrefs.js';
import {
    DEPENDENCY_STATUS,
    EXTENSION_STATES,
    buildDependencyBannerState,
    classifyExtensionDependencyInfo,
} from '../shared/extensionDependencyLogic.js';
import {
    SHELL_EXTENSIONS_BUS,
    SHELL_EXTENSIONS_IFACE,
    SHELL_EXTENSIONS_PATH,
    enableShellExtensionAsync,
    queryExtensionDependencyStatus,
} from '../shared/prefsBridge.js';
import {
    SHELL_BUS_NAME,
    SHELL_INTERFACE,
    SHELL_OBJECT_PATH,
} from '../tools/manager/services/shellDbusService.js';
import {DbusTriggerService} from '../extensions/file/services/dbusTriggerService.js';
import {formatNomonFileHandoffNotice} from '../extensions/clip/logic/clipClassifier.js';
import {buildExtensionSettingsPage} from '../tools/manager/ui/settings/index.js';

const REPO_ROOT = GLib.path_get_dirname(
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])
);

const textDecoder = new TextDecoder('utf-8');

function readRepoFile(...parts) {
    const filePath = GLib.build_filenamev([REPO_ROOT, ...parts]);
    const [ok, bytes] = GLib.file_get_contents(filePath);
    assert(ok, `Failed to read ${filePath}`);
    return textDecoder.decode(bytes);
}

describe('Shared Shortcut Conflict Logic & KB/MB Unit Conversions', () => {
    test('validates, normalizes, formats, and compares accelerators consistently', () => {
        assertEqual(isValidAcceleratorString('<Super><Alt>i'), true);
        assertEqual(isValidAcceleratorString('F12'), true);
        assertEqual(isValidAcceleratorString('<Primary><Shift>v'), true);
        assertEqual(isValidAcceleratorString('<Shift>a'), false);
        assertEqual(isValidAcceleratorString('disabled'), false);
        assertEqual(isValidAcceleratorString(''), false);
        assertEqual(isValidAcceleratorString('<Super> a'), false);
        assertEqual(isValidAcceleratorString('<Unknown>a'), false);

        assertEqual(normalizeAccelerator('<Super><Alt>I'), '<Alt><Super>i');
        assertEqual(normalizeAccelerator('<Primary><Mod1>v'), '<Control><Alt>v');
        assertEqual(normalizeAccelerator('disabled'), '');
        assertEqual(acceleratorsEqual(['<Super><Alt>i'], ['<Alt><Super>I']), true);
        assertEqual(acceleratorsEqual(['<Super>v'], ['<Super>c']), false);

        assertEqual(formatAcceleratorLabel('<Super><Alt>i'), 'Alt + Super + I');
        assertEqual(formatAcceleratorLabel('<Primary>space'), 'Ctrl + Space');
        assertEqual(formatAcceleratorLabel(''), 'Disabled');
    });

    test('findShortcutConflicts detects both sibling internal and external collisions', () => {
        const localBindings = [
            {key: 'toggle-island-shortcut', label: 'Toggle Nomon Island', accelerators: ['<Super><Alt>i']},
            {key: 'toggle-shelf-shortcut', label: 'Toggle Nomon Shelf', accelerators: ['<Alt><Super>I']},
        ];
        const externalBindings = [
            {source: 'Nomon Touchpad', label: 'toggle-touchpad-shortcut', accelerators: ['<Super><Alt>i']},
            {source: 'GNOME Shell', label: 'toggle-message-tray', accelerators: ['<Super>v']},
        ];

        const conflicts = findShortcutConflicts(localBindings, externalBindings);
        assertEqual(conflicts.size, 2);

        const islandConflicts = conflicts.get('toggle-island-shortcut');
        assertEqual(islandConflicts.length, 2);
        assertEqual(islandConflicts[0].type, 'internal');
        assertEqual(islandConflicts[0].label, 'Toggle Nomon Shelf');
        assertEqual(islandConflicts[1].type, 'system');
        assertEqual(islandConflicts[1].source, 'Nomon Touchpad');

        const summary = formatShortcutConflictSummary(islandConflicts);
        assert(summary.includes('Toggle Nomon Shelf'), 'summary must mention sibling shortcut');
        assert(summary.includes('Nomon Touchpad'), 'summary must mention external extension');
    });

    test('KB and MB byte conversions round-trip cleanly without rounding corruption', () => {
        assertEqual(bytesToKilobytes(4096), 4);
        assertEqual(kilobytesToBytes(4), 4096);
        assertEqual(bytesToKilobytes(65536), 64);
        assertEqual(kilobytesToBytes(64), 65536);
        assertEqual(bytesToKilobytes(1048576), 1024);
        assertEqual(kilobytesToBytes(1024), 1048576);
        assertEqual(bytesToKilobytes(100), 4, 'below min clamps to minKb');
        assertEqual(kilobytesToBytes(5000), 1048576, 'above max clamps to maxBytes');

        assertEqual(bytesToMegabytes(262144), 0.25);
        assertEqual(megabytesToBytes(0.25), 262144);
        assertEqual(bytesToMegabytes(10485760), 10);
        assertEqual(megabytesToBytes(10), 10485760);
        assertEqual(bytesToMegabytes(20971520), 20);
        assertEqual(megabytesToBytes(20), 20971520);
        assertEqual(bytesToMegabytes(1000), 0.25, 'below min clamps to minMb');
        assertEqual(megabytesToBytes(99), 20971520, 'above max clamps to maxBytes');
    });
});

describe('Shared Shortcut Prefs Collector & Multi-Shortcut Controller', () => {
    test('NOMON_EXTENSION_SHORTCUT_SCHEMAS includes nomon-touchpad and all shortcut extensions', () => {
        const schemaIds = NOMON_EXTENSION_SHORTCUT_SCHEMAS.map(s => s.schemaId);
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-touchpad'), 'must include nomon-touchpad');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-island'), 'must include nomon-island');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-inset'), 'must include nomon-inset');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-clip'), 'must include nomon-clip');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-file'), 'must include nomon-file');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-focus'), 'must include nomon-focus');
        assert(schemaIds.includes('org.gnome.shell.extensions.nomon-command'), 'must include nomon-command');

        for (const entry of NOMON_EXTENSION_SHORTCUT_SCHEMAS) {
            assert(
                typeof entry.uuid === 'string' && entry.uuid.endsWith('@nomon.local'),
                `Expected valid @nomon.local uuid on ${entry.schemaId}`
            );
        }
    });

    test('collectExternalShortcutBindings reads sibling Nomon schemas and excludes self', () => {
        const fakeSchemas = new Map([
            ['org.gnome.shell.extensions.nomon-touchpad', {
                keys: {'toggle-touchpad-shortcut': ['<Super><Alt>t']},
            }],
            ['org.gnome.shell.extensions.nomon-island', {
                keys: {'toggle-island-shortcut': ['<Super><Alt>i']},
            }],
        ]);

        const mockSource = {
            lookup(id) {
                const entry = fakeSchemas.get(id);
                if (!entry)
                    return null;
                return {
                    id,
                    list_keys: () => Object.keys(entry.keys),
                    has_key: k => Object.prototype.hasOwnProperty.call(entry.keys, k),
                    get_key: () => ({get_value_type: () => ({dup_string: () => 'as'})}),
                };
            },
        };

        const collected = collectExternalShortcutBindings({
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-island',
            schemaSource: mockSource,
            createSettings: schema => ({
                get_strv: key => fakeSchemas.get(schema.id)?.keys?.[key] ?? [],
            }),
        });

        assertEqual(collected.length, 1);
        assertEqual(collected[0].source, 'Nomon Touchpad');
        assertEqual(collected[0].label, 'toggle-touchpad-shortcut');
        assertDeepEqual(collected[0].accelerators, ['<Super><Alt>t']);
    });

    test('collectExternalShortcutBindings loads sibling schemas from installed extension dirs when default source returns null', () => {
        const installBase = '/virtual/gnome-shell/extensions';
        const expectedClipDir = GLib.build_filenamev([installBase, 'clip@nomon.local', 'schemas']);
        const expectedFocusDir = GLib.build_filenamev([installBase, 'focus@nomon.local', 'schemas']);
        const probedDirs = [];

        const makeFakeSchema = (id, keys) => ({
            id,
            keys,
            has_key: k => Object.prototype.hasOwnProperty.call(keys, k),
        });

        const collected = collectExternalShortcutBindings({
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-island',
            schemaSource: {lookup: () => null},
            installBase,
            loadSchemaFromDir(schemaId, schemaDir) {
                probedDirs.push({schemaId, schemaDir});
                if (schemaDir === expectedClipDir && schemaId === 'org.gnome.shell.extensions.nomon-clip')
                    return makeFakeSchema(schemaId, {'toggle-clip-shortcut': ['<Super>v']});
                if (schemaDir === expectedFocusDir && schemaId === 'org.gnome.shell.extensions.nomon-focus')
                    return makeFakeSchema(schemaId, {'toggle-focus-shortcut': ['<Super><Alt>f']});
                throw new Error(`Missing schema directory: ${schemaDir}`);
            },
            createSettings: schema => ({
                get_strv: key => schema.keys?.[key] ?? [],
            }),
        });

        assertEqual(collected.length, 2);
        assertEqual(collected[0].source, 'Nomon Clip');
        assertEqual(collected[0].label, 'toggle-clip-shortcut');
        assertDeepEqual(collected[0].accelerators, ['<Super>v']);
        assertEqual(collected[1].source, 'Nomon Focus');
        assertEqual(collected[1].label, 'toggle-focus-shortcut');
        assertDeepEqual(collected[1].accelerators, ['<Super><Alt>f']);
        assert(
            probedDirs.some(p => p.schemaDir === expectedClipDir),
            'must probe installed extension schemas directory for clip@nomon.local'
        );
        assert(
            !probedDirs.some(p => p.schemaId === 'org.gnome.shell.extensions.nomon-island'),
            'must skip excluded schemaId without probing its directory'
        );
    });

    test('collectExternalShortcutBindings falls back to repoExtensionsDir and handles unavailable default source', () => {
        const installBase = '/virtual/gnome-shell/extensions';
        const repoExtensionsDir = '/virtual/repo/extensions';
        const expectedInstallDir = GLib.build_filenamev([installBase, 'island@nomon.local', 'schemas']);
        const expectedRepoDir = GLib.build_filenamev([repoExtensionsDir, 'touchpad', 'schemas']);
        const probed = [];

        const makeFakeSchema = (id, keys) => ({
            id,
            keys,
            has_key: k => Object.prototype.hasOwnProperty.call(keys, k),
        });

        // Passing an object without lookup simulates Gio.SettingsSchemaSource.get_default() returning null.
        const collected = collectExternalShortcutBindings({
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-island',
            excludeKey: 'toggle-island-shortcut',
            schemaSource: {},
            installBase,
            repoExtensionsDir,
            loadSchemaFromDir(schemaId, schemaDir) {
                probed.push({schemaId, schemaDir});
                if (schemaDir === expectedInstallDir) {
                    return makeFakeSchema(schemaId, {
                        'toggle-island-shortcut': ['<Super><Alt>i'],
                        'toggle-shelf-shortcut': ['<Super><Alt>s'],
                    });
                }
                if (schemaDir === expectedRepoDir)
                    return makeFakeSchema(schemaId, {'toggle-touchpad-shortcut': ['<Super><Alt>t']});
                return null;
            },
            createSettings: schema => ({
                get_strv: key => schema.keys?.[key] ?? [],
            }),
        });

        assertEqual(collected.length, 2);
        assertEqual(collected[0].source, 'Nomon Island');
        assertEqual(collected[0].label, 'toggle-shelf-shortcut');
        assertDeepEqual(collected[0].accelerators, ['<Super><Alt>s']);
        assertEqual(collected[1].source, 'Nomon Touchpad');
        assertEqual(collected[1].label, 'toggle-touchpad-shortcut');
        assertDeepEqual(collected[1].accelerators, ['<Super><Alt>t']);

        // Verify installBase was checked before repoExtensionsDir for touchpad, and repo dir was not checked for island
        const touchpadProbes = probed
            .filter(p => p.schemaId === 'org.gnome.shell.extensions.nomon-touchpad')
            .map(p => p.schemaDir);
        assertDeepEqual(touchpadProbes, [
            GLib.build_filenamev([installBase, 'touchpad@nomon.local', 'schemas']),
            expectedRepoDir,
        ]);
        const islandProbes = probed
            .filter(p => p.schemaId === 'org.gnome.shell.extensions.nomon-island')
            .map(p => p.schemaDir);
        assertDeepEqual(islandProbes, [expectedInstallDir]);
    });

    test('collectExternalShortcutBindings loads real compiled gschemas.compiled from installed extension directory', () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shortcut-schema-XXXXXX');
        const extDir = GLib.build_filenamev([tmpDir, 'touchpad@nomon.local']);
        const schemaDir = GLib.build_filenamev([extDir, 'schemas']);
        const xmlPath = GLib.build_filenamev([schemaDir, 'org.gnome.shell.extensions.nomon-touchpad.gschema.xml']);
        const compiledPath = GLib.build_filenamev([schemaDir, 'gschemas.compiled']);

        try {
            GLib.mkdir_with_parents(schemaDir, 0o700);
            const schemaXml = readRepoFile(
                'extensions',
                'touchpad',
                'schemas',
                'org.gnome.shell.extensions.nomon-touchpad.gschema.xml'
            );
            GLib.file_set_contents(xmlPath, schemaXml);

            const proc = Gio.Subprocess.new(
                ['glib-compile-schemas', schemaDir],
                Gio.SubprocessFlags.STDERR_PIPE
            );
            assertEqual(proc.wait_check(null), true, 'glib-compile-schemas must succeed on Touchpad schema');

            const collected = collectExternalShortcutBindings({
                schemaSource: {},
                installBase: tmpDir,
            });

            const touchpadBinding = collected.find(
                b => b.source === 'Nomon Touchpad' && b.label === 'toggle-touchpad-shortcut'
            );
            assert(Boolean(touchpadBinding), 'Expected Nomon Touchpad shortcut binding from compiled schema dir');
            assert(
                Array.isArray(touchpadBinding.accelerators) && touchpadBinding.accelerators.length > 0,
                'Expected non-empty default accelerator from compiled Nomon Touchpad schema'
            );
        } finally {
            for (const path of [compiledPath, xmlPath, schemaDir, extDir, tmpDir]) {
                try {
                    const f = Gio.File.new_for_path(path);
                    if (f.query_exists(null))
                        f.delete(null);
                } catch {
                    // Best-effort temp cleanup
                }
            }
        }
    });

    test('createShortcutGroupController cross-checks sibling shortcuts when values change', () => {
        let islandAccels = ['<Super><Alt>i'];
        let shelfAccels = ['<Super><Alt>s'];
        const recorded = {island: [], shelf: []};

        const controller = createShortcutGroupController({
            entries: [
                {
                    key: 'toggle-island-shortcut',
                    label: 'Toggle Island',
                    getAccelerators: () => islandAccels,
                    setConflicts: c => {
                        recorded.island = c;
                    },
                },
                {
                    key: 'toggle-shelf-shortcut',
                    label: 'Toggle Shelf',
                    getAccelerators: () => shelfAccels,
                    setConflicts: c => {
                        recorded.shelf = c;
                    },
                },
            ],
            externalBindings: [],
        });

        assertEqual(recorded.island.length, 0);
        assertEqual(recorded.shelf.length, 0);

        shelfAccels = ['<Alt><Super>I'];
        controller.refreshConflicts();
        assertEqual(recorded.island.length, 1);
        assertEqual(recorded.shelf.length, 1);
        assertEqual(recorded.island[0].label, 'Toggle Shelf');
        assertEqual(recorded.shelf[0].label, 'Toggle Island');
    });
});

describe('Shelf Live Nomon Island Dependency Status Banner', () => {
    test('classifyExtensionDependencyInfo maps all GNOME Shell extension states accurately', () => {
        assertEqual(classifyExtensionDependencyInfo({}), DEPENDENCY_STATUS.NOT_INSTALLED);
        assertEqual(
            classifyExtensionDependencyInfo({state: EXTENSION_STATES.UNINSTALLED}),
            DEPENDENCY_STATUS.NOT_INSTALLED
        );
        assertEqual(
            classifyExtensionDependencyInfo({state: EXTENSION_STATES.DISABLED, enabled: false}),
            DEPENDENCY_STATUS.DISABLED
        );
        assertEqual(
            classifyExtensionDependencyInfo({state: EXTENSION_STATES.INITIALIZED, uuid: 'island@nomon.local'}),
            DEPENDENCY_STATUS.DISABLED
        );
        assertEqual(
            classifyExtensionDependencyInfo({state: EXTENSION_STATES.ENABLED, enabled: true}),
            DEPENDENCY_STATUS.ENABLED
        );
        assertEqual(classifyExtensionDependencyInfo(null), DEPENDENCY_STATUS.UNAVAILABLE);
        assertEqual(classifyExtensionDependencyInfo(undefined), DEPENDENCY_STATUS.UNAVAILABLE);
    });

    test('buildDependencyBannerState distinguishes not-installed, disabled, enable-failed, enabled, and unavailable', () => {
        const notInstalled = buildDependencyBannerState(DEPENDENCY_STATUS.NOT_INSTALLED);
        assertEqual(notInstalled.revealed, true);
        assertEqual(notInstalled.canEnable, false);
        assert(notInstalled.title.includes('not installed'), 'not-installed banner must guide installation');

        const disabled = buildDependencyBannerState(DEPENDENCY_STATUS.DISABLED);
        assertEqual(disabled.revealed, true);
        assertEqual(disabled.canEnable, true);
        assertEqual(disabled.buttonLabel, 'Enable Nomon Island');

        const enableFailed = buildDependencyBannerState(DEPENDENCY_STATUS.DISABLED, {enableFailed: true});
        assertEqual(enableFailed.revealed, true);
        assert(enableFailed.title.includes('GNOME Extensions'), 'failed enable must guide to GNOME Extensions');

        const enabled = buildDependencyBannerState(DEPENDENCY_STATUS.ENABLED);
        assertEqual(enabled.revealed, false);

        const unavailable = buildDependencyBannerState(DEPENDENCY_STATUS.UNAVAILABLE);
        assertEqual(unavailable.revealed, false);
    });

    test('queryExtensionDependencyStatus and enableShellExtensionAsync target org.gnome.Shell matching shellDbusService and handle replies cleanly', async () => {
        assertEqual(SHELL_EXTENSIONS_BUS, 'org.gnome.Shell', 'prefsBridge must target org.gnome.Shell bus');
        assertEqual(SHELL_EXTENSIONS_BUS, SHELL_BUS_NAME, 'prefsBridge bus must match shellDbusService.js');
        assertEqual(SHELL_EXTENSIONS_PATH, SHELL_OBJECT_PATH, 'prefsBridge object path must match shellDbusService.js');
        assertEqual(SHELL_EXTENSIONS_IFACE, SHELL_INTERFACE, 'prefsBridge interface must match shellDbusService.js');

        const queryCalls = [];
        const disabledStatus = await queryExtensionDependencyStatus('island@nomon.local', {
            dbusCallFn: async (bus, path, iface, method, opts) => {
                queryCalls.push({bus, path, iface, method, opts});
                return {
                    recursiveUnpack: () => [{uuid: 'island@nomon.local', state: EXTENSION_STATES.DISABLED}],
                };
            },
        });
        assertEqual(disabledStatus, DEPENDENCY_STATUS.DISABLED);
        assertEqual(queryCalls.length, 1);
        assertEqual(queryCalls[0].bus, 'org.gnome.Shell');
        assertEqual(queryCalls[0].path, '/org/gnome/Shell');
        assertEqual(queryCalls[0].iface, 'org.gnome.Shell.Extensions');
        assertEqual(queryCalls[0].method, 'GetExtensionInfo');

        const unavailableStatus = await queryExtensionDependencyStatus('island@nomon.local', {
            dbusCallFn: async () => {
                throw new Error('No bus');
            },
        });
        assertEqual(unavailableStatus, DEPENDENCY_STATUS.UNAVAILABLE);

        const enableCalls = [];
        const enabledOk = await enableShellExtensionAsync('island@nomon.local', {
            dbusCallFn: async (bus, path, iface, method, opts) => {
                enableCalls.push({bus, path, iface, method, opts});
                return {deepUnpack: () => [true]};
            },
        });
        assertEqual(enabledOk, true);
        assertEqual(enableCalls.length, 1);
        assertEqual(enableCalls[0].bus, 'org.gnome.Shell');
        assertEqual(enableCalls[0].path, '/org/gnome/Shell');
        assertEqual(enableCalls[0].iface, 'org.gnome.Shell.Extensions');
        assertEqual(enableCalls[0].method, 'EnableExtension');

        const enabledFail = await enableShellExtensionAsync('island@nomon.local', {
            dbusCallFn: async () => {
                throw new Error('D-Bus error');
            },
        });
        assertEqual(enabledFail, false);
    });

    test('shelf/prefs.js and shared/prefsBridge.js wire island@nomon.local banner with cancellable async D-Bus', () => {
        const shelfPrefsSrc = readRepoFile('extensions', 'shelf', 'prefs.js');
        const bridgeSrc = readRepoFile('shared', 'prefsBridge.js');

        assert(shelfPrefsSrc.includes("uuid: 'island@nomon.local'"),
            'extensions/shelf/prefs.js must pass island@nomon.local dependency');
        assert(bridgeSrc.includes('new Adw.Banner('), 'shared/prefsBridge.js must render Adw.Banner');
        assert(bridgeSrc.includes("'GetExtensionInfo'"), 'shared/prefsBridge.js must call GetExtensionInfo');
        assert(bridgeSrc.includes("'EnableExtension'"), 'shared/prefsBridge.js must call EnableExtension');
        assert(bridgeSrc.includes('depScope.createCancellable()'),
            'shared/prefsBridge.js must use cancellable scoped to ResourceTracker');
    });
});

describe('File Keybinding POPUP Mode & Structured Clip->File D-Bus Handoff', () => {
    test('FileKeybindingService registers Shell.ActionMode.POPUP to close an open radial menu', () => {
        const src = readRepoFile('extensions', 'file', 'services', 'fileKeybindingService.js');
        assert(
            src.includes('Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP'),
            'fileKeybindingService.js must include Shell.ActionMode.POPUP'
        );
    });

    test('DbusTriggerService.OpenForUrisWithStatusAsync returns structured JSON status while preserving OpenForUris', async () => {
        const tracker = new ResourceTracker();
        let nowMs = 1000;
        let nextResult = {ok: false, reason: 'missing-files'};

        const service = new DbusTriggerService(tracker, {
            autoExport: false,
            cooldownMs: 250,
            nowFn: () => nowMs,
            onOpenForUris: async () => nextResult,
            onClose: () => {},
        });

        const invokeStatus = uris => new Promise(resolve => {
            service.OpenForUrisWithStatusAsync([uris], {
                return_value(variant) {
                    const [json] = variant.deepUnpack();
                    resolve(JSON.parse(json));
                },
            });
        });

        const missingRes = await invokeStatus(['file:///tmp/missing.png']);
        assertDeepEqual(missingRes, {ok: false, reason: 'missing-files'});

        nowMs += 300;
        nextResult = {ok: false, reason: 'no-matching-action'};
        const noActionRes = await invokeStatus(['file:///tmp/sample.bin']);
        assertDeepEqual(noActionRes, {ok: false, reason: 'no-matching-action'});

        nowMs += 300;
        const emptyRes = await invokeStatus([]);
        assertDeepEqual(emptyRes, {ok: false, reason: 'no-files'});

        nowMs += 300;
        nextResult = {ok: true, reason: ''};
        const okRes = await invokeStatus(['file:///tmp/photo.png']);
        assertDeepEqual(okRes, {ok: true, reason: ''});

        tracker.dispose();
    });

    test('ClipboardMonitorService.openInNomonFile verifies file existence asynchronously and returns structured reasons', async () => {
        const {ClipboardMonitorService} = await import('../extensions/clip/services/clipboardMonitorService.js');
        const tmpDir = GLib.dir_make_tmp('nomon-clip-handoff-XXXXXX');
        const existingPath = GLib.build_filenamev([tmpDir, 'sample.png']);
        const missingPath = GLib.build_filenamev([tmpDir, 'deleted.png']);
        const existingUri = GLib.filename_to_uri(existingPath, null);
        const missingUri = GLib.filename_to_uri(missingPath, null);

        GLib.file_set_contents(existingPath, 'png-bytes');

        const tracker = new ResourceTracker();
        try {
            let dbusCalls = [];
            let nextDbusBehavior = async () => ({
                deepUnpack: () => [JSON.stringify({ok: true, reason: ''})],
            });

            const monitor = new ClipboardMonitorService(
                tracker,
                {get_boolean: () => false, get_int: () => 1024, get_strv: () => []},
                {getImagePath: () => null},
                {
                    onItemCaptured: () => {},
                    clipboard: {},
                    dbusCallFn: async (bus, path, iface, method, opts) => {
                        dbusCalls.push({bus, path, iface, method, opts});
                        return nextDbusBehavior(method);
                    },
                }
            );

            // 1. No files (text item) -> no-files without calling D-Bus
            const noFilesRes = await monitor.openInNomonFile({kind: 'text', text: 'hello'});
            assertDeepEqual(noFilesRes, {ok: false, reason: 'no-files'});
            assertEqual(dbusCalls.length, 0);

            // 2. Deleted/missing file -> missing-files without calling D-Bus
            const missingRes = await monitor.openInNomonFile({kind: 'files', uris: [missingUri]});
            assertDeepEqual(missingRes, {ok: false, reason: 'missing-files'});
            assertEqual(dbusCalls.length, 0);

            // 3. Existing file + OpenForUrisWithStatus ok -> ok
            const okRes = await monitor.openInNomonFile({kind: 'files', uris: [existingUri]});
            assertDeepEqual(okRes, {ok: true, reason: ''});
            assertEqual(dbusCalls.length, 1);
            assertEqual(dbusCalls[0].method, 'OpenForUrisWithStatus');

            // 4. Existing file + no-matching-action from Nomon File
            dbusCalls = [];
            nextDbusBehavior = async () => ({
                deepUnpack: () => [JSON.stringify({ok: false, reason: 'no-matching-action'})],
            });
            const noActionRes = await monitor.openInNomonFile({kind: 'files', uris: [existingUri]});
            assertDeepEqual(noActionRes, {ok: false, reason: 'no-matching-action'});

            // 5. Existing file + UnknownMethod fallback to OpenForUris
            dbusCalls = [];
            nextDbusBehavior = async method => {
                if (method === 'OpenForUrisWithStatus')
                    throw new Error('GDBus.Error:org.freedesktop.DBus.Error.UnknownMethod');
                return null;
            };
            const fallbackRes = await monitor.openInNomonFile({kind: 'files', uris: [existingUri]});
            assertDeepEqual(fallbackRes, {ok: true, reason: ''});
            assertEqual(dbusCalls.map(c => c.method).join(','), 'OpenForUrisWithStatus,OpenForUris');

            // 6. Existing file + Nomon File unavailable
            dbusCalls = [];
            nextDbusBehavior = async () => {
                throw new Error('ServiceUnknown');
            };
            const unavailRes = await monitor.openInNomonFile({kind: 'files', uris: [existingUri]});
            assertDeepEqual(unavailRes, {ok: false, reason: 'file-unavailable'});
        } finally {
            tracker.dispose();
            try {
                Gio.File.new_for_path(existingPath).delete(null);
            } catch {
                // Ignore cleanup errors
            }
            try {
                Gio.File.new_for_path(tmpDir).delete(null);
            } catch {
                // Ignore cleanup errors
            }
        }
    });

    test('formatNomonFileHandoffNotice produces distinct plain-language notifications for each reason', () => {
        const msgs = [
            formatNomonFileHandoffNotice('file-unavailable'),
            formatNomonFileHandoffNotice('missing-files'),
            formatNomonFileHandoffNotice('no-matching-action'),
            formatNomonFileHandoffNotice('no-files'),
        ];

        assertEqual(new Set(msgs).size, 4, 'each handoff reason must produce a distinct user message');
        for (const msg of msgs) {
            assert(typeof msg === 'string' && msg.length > 10, 'message must be non-empty plain language');
            assert(!/GDBus|D-Bus|org\.nomon|Error:/i.test(msg), 'message must not expose raw D-Bus errors');
        }
    });
});

function ensureAdwDisplayReady() {
    if (!Gtk.init_check() || !Gdk.Display.get_default())
        return false;
    if (typeof Adw.init === 'function')
        Adw.init();
    return true;
}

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
        settings_schema: {has_key: () => true},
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

function findWidgets(root, predicate, out = []) {
    if (!root)
        return out;
    if (predicate(root))
        out.push(root);
    let child = root.get_first_child?.();
    while (child) {
        findWidgets(child, predicate, out);
        child = child.get_next_sibling?.();
    }
    return out;
}

describe('Manager Settings Pages - Shared Shortcut Prefs, Plain Language, KB/MB Units & Shelf Banner', () => {
    test('Manager settings pages wire shared/shortcutPrefs.js, plain copy, KB/MB units, and Shelf Island banner', () => {
        const helpersSrc = readRepoFile('tools/manager/ui/settings/settingsHelpers.js');
        assert(
            helpersSrc.includes("from '../../../../shared/shortcutPrefs.js'"),
            'settingsHelpers.js must import from shared/shortcutPrefs.js'
        );
        assert(
            helpersSrc.includes('createShortcutRow(') && helpersSrc.includes('createShortcutGroupController('),
            'settingsHelpers.js must delegate shortcut rows to createShortcutRow and createShortcutGroupController'
        );

        const clipSrc = readRepoFile('tools/manager/ui/settings/clipSettingsPage.js');
        assert(
            clipSrc.includes("from '../../../../shared/shortcutConflictLogic.js'"),
            'clipSettingsPage.js must import byte/KB/MB helpers from shared/shortcutConflictLogic.js'
        );
        assert(
            clipSrc.includes('Maximum Text Size (KB)') && clipSrc.includes('Maximum Image Size (MB)'),
            'clipSettingsPage.js must display text size in KB and image size in MB'
        );
        assert(
            !clipSrc.includes('x-kde-passwordManagerHint') &&
            !clipSrc.includes('WM_CLASS') &&
            !clipSrc.includes('Application Class ID'),
            'clipSettingsPage.js must use plain user-facing copy free of jargon'
        );

        const insetSrc = readRepoFile('tools/manager/ui/settings/insetSettingsPage.js');
        assert(
            !insetSrc.includes('workspace struts') && !/\bBSP\b/.test(insetSrc),
            'insetSettingsPage.js must replace workspace struts and BSP with plain user-facing language'
        );
        assert(
            insetSrc.includes('createShortcutGroupController('),
            'insetSettingsPage.js must cross-check sibling shortcuts via createShortcutGroupController'
        );
        assert(
            insetSrc.includes('new Adw.ViewStack') && insetSrc.includes('Adw.ViewSwitcher'),
            'insetSettingsPage.js must preserve the 3-tab ViewStack layout'
        );

        const touchpadSrc = readRepoFile('tools/manager/ui/settings/touchpadSettingsPage.js');
        assert(
            touchpadSrc.includes('new Adw.ViewStack') && touchpadSrc.includes('Adw.ViewSwitcher'),
            'touchpadSettingsPage.js must preserve the 3-tab ViewStack layout'
        );
        assert(
            touchpadSrc.includes("excludeSchemaId: 'org.gnome.shell.extensions.nomon-touchpad'"),
            'touchpadSettingsPage.js must exclude its own schema during conflict checks'
        );

        const shelfSrc = readRepoFile('tools/manager/ui/settings/shelfSettingsPage.js');
        assert(
            shelfSrc.includes('createExtensionDependencyBanner(') &&
            shelfSrc.includes("uuid: 'island@nomon.local'"),
            'shelfSettingsPage.js must mount the live Nomon Island status banner via shared/prefsBridge.js'
        );
    });

    test('Clip KB/MB spin rows round-trip exact bytes and Shelf page mounts live Island banner in GTK 4', async () => {
        if (!ensureAdwDisplayReady())
            return;

        // 1. Clip KB/MB spin rows
        const clipTracker = new ResourceTracker();
        const clipSettings = createMockGSettings({
            'toggle-clip-shortcut': ['<Super>v'],
            'max-history-items': 100,
            'max-text-bytes': 65536,
            'max-image-bytes': 5242880,
            'ignore-password-managers': true,
            'ignored-wm-classes': [],
        });
        const clipBuilt = buildExtensionSettingsPage({
            uuid: 'clip@nomon.local',
            extension: {uuid: 'clip@nomon.local', name: 'Nomon Clip'},
            settings: clipSettings,
            tracker: clipTracker,
        });
        const spinRows = findWidgets(clipBuilt.widget, w => w instanceof Adw.SpinRow);
        const textRow = spinRows.find(r => r.title === 'Maximum Text Size (KB)');
        const imageRow = spinRows.find(r => r.title === 'Maximum Image Size (MB)');
        assert(Boolean(textRow) && Boolean(imageRow), 'Expected KB and MB SpinRows in Clip settings');
        assertEqual(textRow.get_value(), 64, '65536 bytes should display as 64 KB');
        assertEqual(imageRow.get_value(), 5, '5242880 bytes should display as 5 MB');

        textRow.set_value(128);
        assertEqual(clipSettings.get_int('max-text-bytes'), 131072, '128 KB should write exact 131072 bytes');
        imageRow.set_value(0.25);
        assertEqual(clipSettings.get_int('max-image-bytes'), 262144, '0.25 MB should write exact 262144 bytes');

        clipTracker.dispose();
        assertEqual(clipSettings._listenerCount(), 0);

        // 2. Shelf live Nomon Island status banner
        const shelfTracker = new ResourceTracker();
        const shelfSettings = createMockGSettings({
            'slot-count': 5,
            'overflow-policy': 'fifo',
            'max-image-size-mb': 10,
            'auto-expire-minutes': 0,
        });
        const shelfBuilt = buildExtensionSettingsPage({
            uuid: 'shelf@nomon.local',
            extension: {uuid: 'shelf@nomon.local', name: 'Nomon Shelf'},
            settings: shelfSettings,
            tracker: shelfTracker,
            callbacks: {
                queryDependencyFn: async () => DEPENDENCY_STATUS.DISABLED,
                enableExtensionFn: async () => true,
            },
        });
        // Wait a microtask tick for async banner query to settle
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        const banners = findWidgets(shelfBuilt.widget, w => w instanceof Adw.Banner);
        assertEqual(banners.length, 1, 'Expected live Nomon Island Adw.Banner in Shelf settings');
        assertEqual(banners[0].get_revealed(), true, 'Banner should reveal when Nomon Island is disabled');
        assertEqual(banners[0].get_button_label(), 'Enable Nomon Island');

        shelfTracker.dispose();
        assertEqual(shelfSettings._listenerCount(), 0);
    });
});
