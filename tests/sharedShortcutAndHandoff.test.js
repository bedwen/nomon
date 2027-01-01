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

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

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
    enableShellExtensionAsync,
    queryExtensionDependencyStatus,
} from '../shared/prefsBridge.js';
import {DbusTriggerService} from '../extensions/file/services/dbusTriggerService.js';
import {formatNomonFileHandoffNotice} from '../extensions/clip/logic/clipClassifier.js';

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

    test('queryExtensionDependencyStatus and enableShellExtensionAsync handle D-Bus replies and errors cleanly', async () => {
        const disabledStatus = await queryExtensionDependencyStatus('island@nomon.local', {
            dbusCallFn: async () => ({
                recursiveUnpack: () => [{uuid: 'island@nomon.local', state: EXTENSION_STATES.DISABLED}],
            }),
        });
        assertEqual(disabledStatus, DEPENDENCY_STATUS.DISABLED);

        const unavailableStatus = await queryExtensionDependencyStatus('island@nomon.local', {
            dbusCallFn: async () => {
                throw new Error('No bus');
            },
        });
        assertEqual(unavailableStatus, DEPENDENCY_STATUS.UNAVAILABLE);

        const enabledOk = await enableShellExtensionAsync('island@nomon.local', {
            dbusCallFn: async () => ({deepUnpack: () => [true]}),
        });
        assertEqual(enabledOk, true);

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
