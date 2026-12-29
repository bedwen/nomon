/**
 * tests/shortcutsAndBackup.test.js
 *
 * Unit and integration tests for Nomon Manager:
 * - Pure shortcut normalization, accelerator formatting, schema key classification, and conflict detection
 * - Pure versioned JSON settings backup serialization, parsing, schema/type/range validation, and partial-match restore planning
 * - Async SettingsBackupService export/import roundtrip and compiled GSettings schema introspection
 * - Manager App & UI wiring for Ctrl+?/F1 shortcuts, overflow menu actions, and Pango-safe rendering
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertRejects,
    describe,
    sleep,
    test,
} from './harness.js';
import {execCommand, readTextFile} from '../shared/async.js';
import {mergeAndSortExtensions} from '../tools/manager/logic/extensionModel.js';
import {
    MANAGER_SHORTCUTS,
    buildShortcutOverview,
    formatAcceleratorLabel,
    humanizeShortcutKey,
    isAcceleratorString,
    isShortcutSchemaKey,
    normalizeAccelerator,
} from '../tools/manager/logic/shortcutsModel.js';
import {
    BACKUP_APP_ID,
    BACKUP_FORMAT_VERSION,
    areSettingValuesEqual,
    buildBackupPayload,
    formatRestorePreviewSummary,
    formatRestoreResultToast,
    parseBackupJson,
    planSettingsRestore,
    serializeBackupPayload,
    validateValueForSchemaKey,
} from '../tools/manager/logic/settingsBackupModel.js';
import {SettingsBackupService} from '../tools/manager/services/settingsBackupService.js';
import {NomonManagerApp} from '../tools/manager.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {escapePangoMarkup} from '../tools/manager/ui/shortcutsDialog.js';

const REPO_ROOT = GLib.path_get_dirname(
    GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path())
);

describe('Nomon Manager - Pure Shortcut Normalization & Conflict Detection', () => {
    test('normalizeAccelerator() canonicalizes modifier aliases, ordering, and key casing', () => {
        const a = normalizeAccelerator('<Primary><Alt>F');
        const b = normalizeAccelerator('<Mod1><Ctrl>f');
        const c = normalizeAccelerator('<Control><Alt>f');

        assert(a !== null && b !== null && c !== null, 'all valid accelerators should normalize');
        assertEqual(a.canonical, '<Control><Alt>f');
        assertEqual(b.canonical, a.canonical);
        assertEqual(c.canonical, a.canonical);
        assertEqual(a.display, 'Ctrl+Alt+F');

        const superShift = normalizeAccelerator('<Shift><Mod4>Left');
        assertEqual(superShift.canonical, '<Super><Shift>Left');
        assertEqual(superShift.display, 'Super+Shift+Left');

        const question = normalizeAccelerator('<Control>question');
        assertEqual(question.canonical, '<Control>question');
        assertEqual(question.display, 'Ctrl+?');

        const f1 = normalizeAccelerator('f1');
        assertEqual(f1.canonical, 'F1');
        assertEqual(f1.display, 'F1');

        const esc = normalizeAccelerator('Escape');
        assertEqual(esc.canonical, 'Escape');
        assertEqual(esc.display, 'Esc');

        // Invalid / disabled / non-accelerator strings return null
        assertEqual(normalizeAccelerator(''), null);
        assertEqual(normalizeAccelerator('disabled'), null);
        assertEqual(normalizeAccelerator('workspace'), null);
        assertEqual(normalizeAccelerator('mic-mute'), null);
        assertEqual(normalizeAccelerator('<UnknownMod>a'), null);
        assertEqual(normalizeAccelerator('<Control>'), null);
        assertEqual(normalizeAccelerator(null), null);
    });

    test('formatAcceleratorLabel() and humanizeShortcutKey() format readable labels', () => {
        assertEqual(formatAcceleratorLabel('<Super><Control><Shift>Right'), 'Super+Ctrl+Shift+Right');
        assertEqual(formatAcceleratorLabel('<Super><Alt>Return'), 'Super+Alt+Enter');
        assertEqual(formatAcceleratorLabel('  custom  '), 'custom');
        assertEqual(humanizeShortcutKey('toggle-clip-shortcut'), 'Toggle Clip Shortcut');
        assertEqual(humanizeShortcutKey('tile-top-left'), 'Tile Top Left');
    });

    test('isAcceleratorString() and isShortcutSchemaKey() separate shortcuts from plain string arrays', () => {
        assertEqual(isAcceleratorString('<Super>v'), true);
        assertEqual(isAcceleratorString('F5'), true);
        assertEqual(isAcceleratorString('workspace'), false);
        assertEqual(isAcceleratorString('org.example.PasswordApp'), false);

        // Active shortcut key
        assertEqual(isShortcutSchemaKey('tile-fill', {
            valueType: 'as',
            defaultValue: ['<Super><Alt>Return'],
            currentValue: ['<Super><Alt>Return'],
        }), true);

        // Cleared shortcut key (currentValue is [], but defaultValue has accelerator)
        assertEqual(isShortcutSchemaKey('tile-left', {
            valueType: 'as',
            defaultValue: ['<Super><Control>Left'],
            currentValue: [],
        }), true);

        // Named shortcut key even if empty default & current
        assertEqual(isShortcutSchemaKey('toggle-custom-shortcut', {
            valueType: 'as',
            defaultValue: [],
            currentValue: [],
        }), true);

        // Non-shortcut type="as" keys must be excluded
        assertEqual(isShortcutSchemaKey('pill-items', {
            valueType: 'as',
            defaultValue: ['workspace', 'media', 'clock'],
            currentValue: ['workspace', 'clock'],
        }), false);
        assertEqual(isShortcutSchemaKey('floating-app-classes', {
            valueType: 'as',
            defaultValue: [],
            currentValue: ['org.example.App'],
        }), false);
        assertEqual(isShortcutSchemaKey('grid-actions', {
            valueType: 'as',
            defaultValue: ['mic-mute', 'screenshot'],
            currentValue: ['mic-mute'],
        }), false);

        // Non-as value types are never shortcut keys
        assertEqual(isShortcutSchemaKey('toggle-foo-shortcut', {
            valueType: 's',
            defaultValue: '<Super>v',
            currentValue: '<Super>v',
        }), false);
    });

    test('buildShortcutOverview() groups shortcuts and detects cross-extension conflicts regardless of modifier order', () => {
        const overview = buildShortcutOverview({
            managerShortcuts: MANAGER_SHORTCUTS,
            extensionEntries: [
                {
                    uuid: 'island@nomon.local',
                    displayName: 'Island',
                    schemaId: 'org.gnome.shell.extensions.nomon-island',
                    hasPrefs: true,
                    shortcuts: [
                        {
                            key: 'toggle-island-shortcut',
                            summary: 'Toggle Island',
                            bindings: ['<Super><Alt>i'],
                        },
                        {
                            key: 'toggle-shelf-shortcut',
                            summary: 'Toggle Shelf',
                            bindings: ['<Alt><Mod4>f'], // Conflicts with Focus below!
                        },
                    ],
                },
                {
                    uuid: 'focus@nomon.local',
                    displayName: 'Focus',
                    schemaId: 'org.gnome.shell.extensions.nomon-focus',
                    hasPrefs: true,
                    shortcuts: [
                        {
                            key: 'toggle-focus-shortcut',
                            summary: 'Toggle Focus Timer',
                            bindings: ['<Super><Alt>F'], // Same canonical binding!
                        },
                    ],
                },
                {
                    uuid: 'clip@nomon.local',
                    displayName: 'Clip',
                    schemaId: 'org.gnome.shell.extensions.nomon-clip',
                    hasPrefs: true,
                    shortcuts: [
                        {
                            key: 'toggle-clip-shortcut',
                            summary: 'Toggle Clipboard',
                            bindings: [], // Unassigned
                        },
                    ],
                },
            ],
        });

        assertEqual(overview.groups.length, 4);
        assertEqual(overview.groups[0].id, 'manager');
        assertEqual(overview.groups[1].title, 'Clip');
        assertEqual(overview.groups[2].title, 'Focus');
        assertEqual(overview.groups[3].title, 'Island');

        assertEqual(overview.conflictCount, 1);
        assertEqual(overview.conflicts[0].canonical, '<Super><Alt>f');
        assertEqual(overview.conflicts[0].display, 'Super+Alt+F');
        assertEqual(overview.conflicts[0].entries.length, 2);

        const focusItem = overview.groups[2].items[0];
        assertEqual(focusItem.hasConflict, true);
        assertEqual(focusItem.conflictPeers.length, 1);
        assertEqual(focusItem.conflictPeers[0].uuid, 'island@nomon.local');

        const clipItem = overview.groups[1].items[0];
        assertEqual(clipItem.isUnassigned, true);
        assertEqual(clipItem.hasConflict, false);

        const islandNonConflicting = overview.groups[3].items[0];
        assertEqual(islandNonConflicting.hasConflict, false);
    });
});

describe('Nomon Manager - Pure Settings Backup Serialization, Validation & Partial Restore', () => {
    test('buildBackupPayload() and serializeBackupPayload() emit deterministic versioned JSON for @nomon.local only', () => {
        const payload = buildBackupPayload([
            {
                uuid: 'third-party@example.org',
                schemaId: 'org.gnome.shell.extensions.other',
                settings: {foo: 1},
            },
            {
                uuid: 'island@nomon.local',
                schemaId: 'org.gnome.shell.extensions.nomon-island',
                settings: {
                    'top-margin': 8,
                    'animation-speed': 1.25,
                    'pill-items': ['workspace', 'clock'],
                },
            },
            {
                uuid: 'clip@nomon.local',
                schemaId: 'org.gnome.shell.extensions.nomon-clip',
                settings: {
                    'auto-paste': true,
                    'toggle-clip-shortcut': ['<Super>v'],
                },
            },
        ], {exportedAt: '2026-01-02T03:04:05.000Z'});

        assertEqual(payload.formatVersion, BACKUP_FORMAT_VERSION);
        assertEqual(payload.app, BACKUP_APP_ID);
        assertEqual(payload.exportedAt, '2026-01-02T03:04:05.000Z');
        assertDeepEqual(Object.keys(payload.extensions), ['clip@nomon.local', 'island@nomon.local']);
        assertDeepEqual(
            Object.keys(payload.extensions['island@nomon.local'].settings),
            ['animation-speed', 'pill-items', 'top-margin']
        );

        const text = serializeBackupPayload(payload);
        assert(text.endsWith('\n'), 'serialized JSON should end with newline');
        const reparsed = parseBackupJson(text);
        assertEqual(reparsed.ok, true);
        assertEqual(reparsed.payload.formatVersion, 1);
    });

    test('parseBackupJson() safely rejects malformed JSON, invalid roots, and unsupported versions', () => {
        assertEqual(parseBackupJson('').ok, false);
        assertEqual(parseBackupJson('{not valid json').ok, false);
        assertEqual(parseBackupJson('[]').ok, false);
        assertEqual(parseBackupJson('{"extensions":{}}').ok, false);
        assertEqual(parseBackupJson('{"formatVersion":99,"extensions":{}}').ok, false);
        assertEqual(parseBackupJson('{"formatVersion":1,"extensions":[]}').ok, false);

        const protoPolluted = parseBackupJson(
            '{"formatVersion":1,"extensions":{"__proto__":{"polluted":true},"clip@nomon.local":{"schemaId":"org.gnome.shell.extensions.nomon-clip","settings":{}}}}'
        );
        assertEqual(protoPolluted.ok, true);
        assertEqual(Object.prototype.hasOwnProperty.call(protoPolluted.payload.extensions, '__proto__'), false);
        assertEqual(Object.prototype.hasOwnProperty.call(protoPolluted.payload.extensions, 'clip@nomon.local'), true);
    });

    test('validateValueForSchemaKey() enforces GSettings types, numeric ranges, and enum choices', () => {
        assertEqual(validateValueForSchemaKey(true, {type: 'b'}).valid, true);
        assertEqual(validateValueForSchemaKey('true', {type: 'b'}).valid, false);

        assertEqual(validateValueForSchemaKey(12, {type: 'i', range: {kind: 'range', min: 0, max: 32}}).valid, true);
        assertEqual(validateValueForSchemaKey(99, {type: 'i', range: {kind: 'range', min: 0, max: 32}}).valid, false);
        assertEqual(validateValueForSchemaKey(1.5, {type: 'i'}).valid, false);

        assertEqual(validateValueForSchemaKey(1.5, {type: 'd'}).valid, true);
        assertEqual(validateValueForSchemaKey(Number.NaN, {type: 'd'}).valid, false);
        assertEqual(validateValueForSchemaKey(Number.POSITIVE_INFINITY, {type: 'd'}).valid, false);

        assertEqual(validateValueForSchemaKey('auto', {type: 's', range: {kind: 'enum', values: ['auto', 'manual']}}).valid, true);
        assertEqual(validateValueForSchemaKey('invalid', {type: 's', range: {kind: 'enum', values: ['auto', 'manual']}}).valid, false);

        assertEqual(validateValueForSchemaKey(['<Super>v'], {type: 'as'}).valid, true);
        assertEqual(validateValueForSchemaKey(['<Super>v', 42], {type: 'as'}).valid, false);
        assertEqual(validateValueForSchemaKey('<Super>v', {type: 'as'}).valid, false);

        assertEqual(areSettingValuesEqual(['a', 'b'], ['a', 'b']), true);
        assertEqual(areSettingValuesEqual(['a', 'b'], ['a', 'c']), false);
    });

    test('planSettingsRestore() gracefully skips uninstalled schemas, mismatches, unknown keys, and invalid types', () => {
        const payload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                'clip@nomon.local': {
                    schemaId: 'org.gnome.shell.extensions.nomon-clip',
                    settings: {
                        'auto-paste': true, // changed (false -> true)
                        'toggle-clip-shortcut': ['<Super>v'], // unchanged
                        'unknown-future-key': 123, // unknown key -> skip
                        'max-history': 'not-an-int', // invalid type -> skip
                    },
                },
                'uninstalled@nomon.local': {
                    schemaId: 'org.gnome.shell.extensions.nomon-uninstalled',
                    settings: {'enabled': true},
                },
                'island@nomon.local': {
                    schemaId: 'org.gnome.shell.extensions.wrong-schema',
                    settings: {'top-margin': 10},
                },
                'foreign@other.org': {
                    schemaId: 'org.gnome.shell.extensions.foreign',
                    settings: {a: 1},
                },
            },
        };

        const installedSchemas = new Map([
            ['clip@nomon.local', {
                uuid: 'clip@nomon.local',
                displayName: 'Clip',
                schemaId: 'org.gnome.shell.extensions.nomon-clip',
                keys: {
                    'auto-paste': {type: 'b', currentValue: false},
                    'toggle-clip-shortcut': {type: 'as', currentValue: ['<Super>v']},
                    'max-history': {type: 'i', range: {kind: 'range', min: 10, max: 500}, currentValue: 50},
                },
            }],
            ['island@nomon.local', {
                uuid: 'island@nomon.local',
                displayName: 'Island',
                schemaId: 'org.gnome.shell.extensions.nomon-island',
                keys: {
                    'top-margin': {type: 'i', currentValue: 4},
                },
            }],
        ]);

        const plan = planSettingsRestore(payload, installedSchemas);
        assertEqual(plan.summary.totalInBackup, 4);
        assertEqual(plan.summary.matchingExtensions, 1);
        assertEqual(plan.summary.extensionsWithChanges, 1);
        assertEqual(plan.summary.keysToUpdate, 1);
        assertEqual(plan.summary.unchangedKeys, 1);
        assertEqual(plan.summary.skippedExtensionsCount, 3);
        assertEqual(plan.summary.skippedKeysCount, 2);
        assertEqual(plan.summary.invalidValueCount, 1);

        const clipPlan = plan.applicableExtensions[0];
        assertEqual(clipPlan.uuid, 'clip@nomon.local');
        assertEqual(clipPlan.changedCount, 1);
        assertEqual(clipPlan.skippedKeys.length, 2);

        const previewText = formatRestorePreviewSummary(plan);
        assert(previewText.includes('1 setting across 1 installed extension'), 'preview should summarize changes');
        assert(previewText.includes('3 uninstalled or mismatched extensions skipped'), 'preview should note skipped extensions');

        const toastText = formatRestoreResultToast({
            updatedExtensions: 1,
            updatedKeys: 1,
            failedKeys: 0,
            skippedExtensionsCount: 3,
            skippedKeysCount: 2,
        });
        assertEqual(toastText, 'Imported 1 setting across 1 extension · 5 skipped');
    });
});

describe('Nomon Manager - SettingsBackupService Async & Compiled Schema Integration', () => {
    test('SettingsBackupService exports, previews, and applies settings asynchronously via shared/async.js', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-backup-test-XXXXXX');
        const backupPath = GLib.build_filenamev([tmpDir, 'backup.json']);

        const store = {
            'auto-paste': false,
            'max-history': 50,
            'toggle-clip-shortcut': ['<Super>v'],
        };

        const mockSchema = {
            list_keys: () => Object.keys(store),
            get_key: name => ({
                get_value_type: () => ({
                    dup_string: () => {
                        if (name === 'auto-paste')
                            return 'b';
                        if (name === 'max-history')
                            return 'i';
                        return 'as';
                    },
                }),
                get_default_value: () => new GLib.Variant(
                    name === 'auto-paste' ? 'b' : (name === 'max-history' ? 'i' : 'as'),
                    name === 'auto-paste' ? false : (name === 'max-history' ? 50 : ['<Super>v'])
                ),
                get_range: () => {
                    if (name === 'max-history')
                        return new GLib.Variant('(sv)', ['range', new GLib.Variant('(ii)', [10, 500])]);
                    return new GLib.Variant('(sv)', ['type', new GLib.Variant('as', [])]);
                },
                get_summary: () => `Summary for ${name}`,
                get_description: () => `Description for ${name}`,
            }),
        };

        const mockSettings = {
            is_writable: () => true,
            get_value: name => {
                const sig = name === 'auto-paste' ? 'b' : (name === 'max-history' ? 'i' : 'as');
                return new GLib.Variant(sig, store[name]);
            },
            set_value: (name, variant) => {
                store[name] = variant.deepUnpack();
                return true;
            },
        };

        const service = new SettingsBackupService({
            installBase: tmpDir,
            loadSchemaFn: schemaId => {
                if (schemaId === 'org.gnome.shell.extensions.nomon-clip')
                    return {schema: mockSchema, settings: mockSettings};
                return null;
            },
        });

        const extensions = [{
            uuid: 'clip@nomon.local',
            displayName: 'Clip',
            settingsSchema: 'org.gnome.shell.extensions.nomon-clip',
            installedOnDisk: true,
            hasPrefs: true,
        }];

        try {
            // 1. Export current settings
            const exported = await service.exportToFile(backupPath, extensions);
            assertEqual(exported.extensionCount, 1);
            assertEqual(exported.keyCount, 3);

            const raw = await readTextFile(backupPath);
            const parsed = JSON.parse(raw);
            assertEqual(parsed.formatVersion, 1);
            assertEqual(parsed.extensions['clip@nomon.local'].settings['max-history'], 50);

            // 2. Mutate live store and restore from backup
            store['auto-paste'] = true;
            store['max-history'] = 200;

            const preview = await service.previewImportFromFile(backupPath, extensions);
            assertEqual(preview.ok, true);
            assertEqual(preview.plan.summary.keysToUpdate, 2);
            assertEqual(preview.plan.summary.unchangedKeys, 1);

            const applied = await service.applyRestorePlan(preview.plan);
            assertEqual(applied.updatedExtensions, 1);
            assertEqual(applied.updatedKeys, 2);
            assertEqual(applied.failedKeys, 0);
            assertEqual(store['auto-paste'], false);
            assertEqual(store['max-history'], 50);

            // 3. Reject invalid JSON safely
            const badPath = GLib.build_filenamev([tmpDir, 'bad.json']);
            const badFile = Gio.File.new_for_path(badPath);
            await new Promise((resolve, reject) => {
                badFile.replace_contents_bytes_async(
                    new GLib.Bytes(new TextEncoder().encode('{broken')),
                    null,
                    false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION,
                    null,
                    (f, res) => {
                        try {
                            f.replace_contents_finish(res);
                            resolve();
                        } catch (e) {
                            reject(e);
                        }
                    }
                );
            });
            const badPreview = await service.previewImportFromFile(badPath, extensions);
            assertEqual(badPreview.ok, false);
            assert(badPreview.error.includes('Invalid JSON'), 'invalid JSON should return safe error');
        } finally {
            await execCommand(['rm', '-rf', tmpDir]);
        }
    });

    test('SettingsBackupService discovers real compiled Inset shortcuts while excluding non-shortcut string arrays', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-schema-test-XXXXXX');
        const insetInstallDir = GLib.build_filenamev([tmpDir, 'inset@nomon.local']);
        const insetSchemasDir = GLib.build_filenamev([insetInstallDir, 'schemas']);

        try {
            await execCommand(['mkdir', '-p', insetSchemasDir]);
            await execCommand([
                'cp',
                GLib.build_filenamev([REPO_ROOT, 'extensions', 'inset', 'metadata.json']),
                GLib.build_filenamev([insetInstallDir, 'metadata.json']),
            ]);
            await execCommand([
                'cp',
                GLib.build_filenamev([REPO_ROOT, 'extensions', 'inset', 'schemas', 'org.gnome.shell.extensions.nomon-inset.gschema.xml']),
                GLib.build_filenamev([insetSchemasDir, 'org.gnome.shell.extensions.nomon-inset.gschema.xml']),
            ]);
            const compileRes = await execCommand(['glib-compile-schemas', insetSchemasDir]);
            assertEqual(compileRes.ok, true, `glib-compile-schemas failed: ${compileRes.stderr}`);

            const service = new SettingsBackupService({installBase: tmpDir});
            const overview = await service.collectShortcutOverview([{
                uuid: 'inset@nomon.local',
                displayName: 'Inset',
                installedOnDisk: true,
                hasPrefs: true,
            }]);

            assertEqual(overview.groups.length, 2);
            assertEqual(overview.groups[0].id, 'manager');
            const insetGroup = overview.groups[1];
            assertEqual(insetGroup.uuid, 'inset@nomon.local');
            assert(insetGroup.items.length >= 9, `expected >= 9 Inset shortcuts, got ${insetGroup.items.length}`);

            const keys = new Set(insetGroup.items.map(i => i.key));
            assert(keys.has('tile-fill'), 'should include tile-fill shortcut');
            assert(keys.has('tile-left'), 'should include tile-left shortcut');
            assert(keys.has('toggle-auto-tile'), 'should include toggle-auto-tile shortcut');
            assert(!keys.has('floating-app-classes'), 'must exclude non-shortcut floating-app-classes');
        } finally {
            await execCommand(['rm', '-rf', tmpDir]);
        }
    });

    test('SettingsBackupService.inspectInstalledSchemas() performs zero metadata.json reads when settingsSchema is populated', async () => {
        let readCalls = 0;
        const mockSchema = {
            list_keys: () => ['enabled'],
            get_key: () => ({
                get_value_type: () => ({dup_string: () => 'b'}),
                get_default_value: () => new GLib.Variant('b', false),
                get_range: () => new GLib.Variant('(sv)', ['type', new GLib.Variant('as', [])]),
                get_summary: () => 'Enabled',
                get_description: () => '',
            }),
        };
        const mockSettings = {
            get_value: () => new GLib.Variant('b', true),
        };

        const merged = mergeAndSortExtensions(
            [
                {
                    slug: 'clip',
                    installedOnDisk: true,
                    meta: {
                        uuid: 'clip@nomon.local',
                        name: 'Nomon Clip',
                        'settings-schema': 'org.gnome.shell.extensions.nomon-clip',
                    },
                },
                {
                    slug: 'island',
                    installedOnDisk: true,
                    meta: {
                        uuid: 'island@nomon.local',
                        name: 'Nomon Island',
                        'settings-schema': 'org.gnome.shell.extensions.nomon-island',
                    },
                },
            ],
            {},
            {shellConnected: false}
        );

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-fast-path-test',
            readTextFileFn: async () => {
                readCalls += 1;
                throw new Error('readTextFile must not be called when settingsSchema is populated');
            },
            loadSchemaFn: () => ({schema: mockSchema, settings: mockSettings}),
        });

        const inspected = await service.inspectInstalledSchemas(merged);
        assertEqual(readCalls, 0, 'should perform 0 metadata.json reads when settingsSchema is populated');
        assertDeepEqual(Array.from(inspected.keys()), ['clip@nomon.local', 'island@nomon.local']);
        assertEqual(inspected.get('clip@nomon.local').schemaId, 'org.gnome.shell.extensions.nomon-clip');
        assertEqual(inspected.get('island@nomon.local').schemaId, 'org.gnome.shell.extensions.nomon-island');
    });

    test('SettingsBackupService.inspectInstalledSchemas() runs fallback reads with bounded concurrency and deterministic Map order', async () => {
        const extensions = [
            {uuid: 'alpha@nomon.local', displayName: 'Alpha', installedOnDisk: true},
            {uuid: 'beta@nomon.local', displayName: 'Beta', installedOnDisk: true},
            {uuid: 'gamma@nomon.local', displayName: 'Gamma', installedOnDisk: true},
            {uuid: 'delta@nomon.local', displayName: 'Delta', installedOnDisk: true},
            {uuid: 'epsilon@nomon.local', displayName: 'Epsilon', installedOnDisk: true},
        ];
        const delaysByUuid = {
            'alpha@nomon.local': 45,
            'beta@nomon.local': 10,
            'gamma@nomon.local': 35,
            'delta@nomon.local': 5,
            'epsilon@nomon.local': 15,
        };

        let inFlight = 0;
        let maxInFlight = 0;
        let readCalls = 0;

        const mockSchema = {
            list_keys: () => ['flag'],
            get_key: () => ({
                get_value_type: () => ({dup_string: () => 'b'}),
                get_default_value: () => new GLib.Variant('b', false),
                get_range: () => new GLib.Variant('(sv)', ['type', new GLib.Variant('as', [])]),
                get_summary: () => 'Flag',
                get_description: () => '',
            }),
        };
        const mockSettings = {
            get_value: () => new GLib.Variant('b', true),
        };

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-parallel-test',
            inspectConcurrency: 2,
            readTextFileFn: async path => {
                readCalls += 1;
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                const uuid = extensions.find(ext => path.includes(ext.uuid)).uuid;
                try {
                    await sleep(delaysByUuid[uuid]);
                    const slug = uuid.replace(/@nomon\.local$/, '');
                    return JSON.stringify({'settings-schema': `org.gnome.shell.extensions.nomon-${slug}`});
                } finally {
                    inFlight -= 1;
                }
            },
            loadSchemaFn: () => ({schema: mockSchema, settings: mockSettings}),
        });

        const inspected = await service.inspectInstalledSchemas(extensions);
        assertEqual(readCalls, extensions.length);
        assert(maxInFlight > 1, `expected parallel inspection (>1 in-flight), got ${maxInFlight}`);
        assert(maxInFlight <= 2, `expected bounded concurrency (<=2), got ${maxInFlight}`);
        assertDeepEqual(
            Array.from(inspected.keys()),
            extensions.map(ext => ext.uuid),
            'returned Map keys must preserve deterministic input order'
        );
    });

    test('SettingsBackupService.inspectInstalledSchemas() stops remaining workers on cancellation and preserves CANCELLED error', async () => {
        const extensions = [
            {uuid: 'one@nomon.local', displayName: 'One', installedOnDisk: true},
            {uuid: 'two@nomon.local', displayName: 'Two', installedOnDisk: true},
            {uuid: 'three@nomon.local', displayName: 'Three', installedOnDisk: true},
            {uuid: 'four@nomon.local', displayName: 'Four', installedOnDisk: true},
        ];

        // 1. Pre-cancelled cancellable
        let preCancelReads = 0;
        const preCancel = new Gio.Cancellable();
        preCancel.cancel();

        const preService = new SettingsBackupService({
            installBase: '/tmp/nomon-cancel-test',
            inspectConcurrency: 2,
            readTextFileFn: async () => {
                preCancelReads += 1;
                return '{}';
            },
            loadSchemaFn: () => null,
        });

        const preErr = await assertRejects(
            () => preService.inspectInstalledSchemas(extensions, preCancel)
        );
        assert(
            preErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
            'pre-cancelled inspection must throw Gio.IOErrorEnum.CANCELLED'
        );
        assertEqual(preCancelReads, 0, 'pre-cancelled inspection must not start any reads');

        // 2. Mid-flight cancellation stops remaining workers
        const midCancel = new Gio.Cancellable();
        const started = [];

        const midService = new SettingsBackupService({
            installBase: '/tmp/nomon-cancel-test',
            inspectConcurrency: 2,
            readTextFileFn: async (path, cancellable) => {
                started.push(path);
                if (started.length === 2)
                    midCancel.cancel();
                await sleep(15);
                if (cancellable?.is_cancelled()) {
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Read cancelled',
                    });
                }
                return '{}';
            },
            loadSchemaFn: () => null,
        });

        const midErr = await assertRejects(
            () => midService.inspectInstalledSchemas(extensions, midCancel)
        );
        assert(
            midErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
            'mid-flight cancellation must propagate Gio.IOErrorEnum.CANCELLED'
        );
        assertEqual(
            started.length,
            2,
            `remaining queued workers should not start after cancellation, started=${started.length}`
        );
    });

    test('SettingsBackupService.applyRestorePlan() batches writes with delay()/apply() or revert() and never calls Gio.Settings.sync()', async () => {
        const events = [];
        const clipSettings = {
            delay: () => events.push('clip:delay'),
            is_writable: () => true,
            set_value: (key, variant) => {
                events.push(`clip:set:${key}=${variant.deepUnpack()}`);
                return true;
            },
            apply: () => events.push('clip:apply'),
            revert: () => events.push('clip:revert'),
        };
        const failingSettings = {
            delay: () => events.push('fail:delay'),
            is_writable: () => false,
            set_value: () => {
                events.push('fail:set');
                return true;
            },
            apply: () => events.push('fail:apply'),
            revert: () => events.push('fail:revert'),
        };

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-batch-restore-test',
            loadSchemaFn: schemaId => {
                if (schemaId === 'org.gnome.shell.extensions.nomon-clip')
                    return {schema: {}, settings: clipSettings};
                if (schemaId === 'org.gnome.shell.extensions.nomon-fail')
                    return {schema: {}, settings: failingSettings};
                return null;
            },
        });

        const plan = {
            applicableExtensions: [
                {
                    uuid: 'clip@nomon.local',
                    schemaId: 'org.gnome.shell.extensions.nomon-clip',
                    updates: [
                        {key: 'auto-paste', type: 'b', value: true, changed: true},
                        {key: 'max-history', type: 'i', value: 100, changed: true},
                        {key: 'unchanged-key', type: 'i', value: 1, changed: false},
                    ],
                },
                {
                    uuid: 'fail@nomon.local',
                    schemaId: 'org.gnome.shell.extensions.nomon-fail',
                    updates: [
                        {key: 'locked-key', type: 'b', value: true, changed: true},
                    ],
                },
            ],
            summary: {
                skippedExtensionsCount: 0,
                skippedKeysCount: 0,
            },
        };

        const result = await service.applyRestorePlan(plan);
        assertEqual(result.updatedExtensions, 1);
        assertEqual(result.updatedKeys, 2);
        assertEqual(result.failedKeys, 1);

        assertDeepEqual(events, [
            'clip:delay',
            'clip:set:auto-paste=true',
            'clip:set:max-history=100',
            'clip:apply',
            'fail:delay',
            'fail:revert',
        ]);

        const serviceSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'services', 'settingsBackupService.js'])
        );
        assert(
            !serviceSrc.includes('Gio.Settings.sync'),
            'settingsBackupService.js must not call synchronous Gio.Settings.sync()'
        );
    });
});

describe('Nomon Manager - Shortcuts & Backup App/UI Contracts', () => {
    test('NomonManagerApp orchestrates shortcuts overview, export, and import flows cleanly', async () => {
        const toasts = [];
        let shownOverview = null;
        let exportCalledWith = null;
        let appliedPlan = null;
        let refreshed = 0;

        const mockSettingsBackup = {
            collectShortcutOverview: async () => ({
                groups: [{id: 'manager', title: 'Nomon Manager', isManager: true, items: []}],
                conflicts: [],
                conflictCount: 0,
                totalShortcuts: 0,
            }),
            exportToFile: async filePath => {
                exportCalledWith = filePath;
                return {filePath, extensionCount: 2, keyCount: 14};
            },
            previewImportFromFile: async filePath => {
                if (filePath.endsWith('bad.json'))
                    return {ok: false, filePath, error: 'Invalid JSON file'};
                return {
                    ok: true,
                    filePath,
                    payload: {formatVersion: 1, extensions: {}},
                    plan: {
                        applicableExtensions: [],
                        skippedExtensions: [],
                        summary: {keysToUpdate: 3, extensionsWithChanges: 1, skippedExtensionsCount: 0, skippedKeysCount: 0},
                    },
                };
            },
            applyRestorePlan: async plan => {
                appliedPlan = plan;
                return {updatedExtensions: 1, updatedKeys: 3, failedKeys: 0, skippedExtensionsCount: 0, skippedKeysCount: 0};
            },
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._refresh = async () => {
            refreshed += 1;
        };
        app._window = {
            showShortcutsDialog: overview => {
                shownOverview = overview;
            },
            pickExportSettingsFile: async () => '/tmp/my-backup.json',
            pickImportSettingsFile: async () => '/tmp/my-backup.json',
            confirmSettingsImport: async () => true,
            withActionLoading: async (_key, fn) => fn(),
            showToast: msg => toasts.push(msg),
        };

        await app._handleShowShortcuts();
        assert(shownOverview !== null, 'should open shortcut overview dialog');

        await app._handleExportSettings();
        assertEqual(exportCalledWith, '/tmp/my-backup.json');
        assert(toasts.some(t => t.includes('Exported 14 settings')), 'should toast export summary');

        await app._handleImportSettings();
        assert(appliedPlan !== null, 'should apply confirmed restore plan');
        assertEqual(refreshed, 1);
        assert(toasts.some(t => t.includes('Imported 3 settings')), 'should toast import summary');

        // Invalid JSON surfaces safe toast without calling confirm dialog
        let confirmCalled = false;
        app._window.pickImportSettingsFile = async () => '/tmp/bad.json';
        app._window.confirmSettingsImport = async () => {
            confirmCalled = true;
            return true;
        };
        await app._handleImportSettings();
        assertEqual(confirmCalled, false);
        assert(toasts.some(t => t.includes('Cannot import settings: Invalid JSON file')), 'should toast error on invalid JSON');

        app._onShutdown();
    });

    test('NomonManagerApp._handleShowShortcuts() guards against concurrent invocations', async () => {
        let collectCalls = 0;
        let showCalls = 0;
        let resolveOverview = null;
        const mockSettingsBackup = {
            collectShortcutOverview: () => {
                collectCalls += 1;
                return new Promise(resolve => {
                    resolveOverview = resolve;
                });
            },
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._window = {
            showShortcutsDialog: () => {
                showCalls += 1;
            },
        };

        const firstCall = app._handleShowShortcuts();
        const secondCall = app._handleShowShortcuts();
        assertEqual(collectCalls, 1);

        resolveOverview({groups: [], conflicts: [], totalShortcuts: 0});
        await Promise.all([firstCall, secondCall]);
        assertEqual(showCalls, 1);

        // Once settled, a subsequent invocation succeeds
        const thirdCall = app._handleShowShortcuts();
        assertEqual(collectCalls, 2);
        resolveOverview({groups: [], conflicts: [], totalShortcuts: 0});
        await thirdCall;
        assertEqual(showCalls, 2);

        app._onShutdown();
    });

    test('NomonManagerWindow._handleShortcutAction("shortcuts") dispatches onShowShortcuts and escapePangoMarkup escapes special chars', () => {
        let triggered = false;
        const fakeWindow = Object.create(NomonManagerWindow.prototype);
        fakeWindow._tracker = {disposed: false};
        fakeWindow._callbacks = {
            onShowShortcuts: () => {
                triggered = true;
            },
        };

        assertEqual(fakeWindow._handleShortcutAction('shortcuts'), true);
        assertEqual(triggered, true);

        assertEqual(
            escapePangoMarkup('A & B <tag> "quoted" \'single\''),
            'A &amp; B &lt;tag&gt; &quot;quoted&quot; &#39;single&#39;'
        );
    });

    test('UI source files wire Ctrl+?/F1, overflow menu items, ResourceTracker cleanup, and Pango-safe rendering', async () => {
        const managerWindowSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'managerWindow.js'])
        );
        const sidebarSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'sidebarPane.js'])
        );
        const shortcutsDialogSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'shortcutsDialog.js'])
        );
        const dialogsSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'dialogs.js'])
        );

        assert(managerWindowSrc.includes("addShortcut('<Control>question|F1', 'shortcuts')"), 'Ctrl+? and F1 must be wired');
        assert(sidebarSrc.includes("label: 'Keyboard Shortcuts'"), 'overflow menu must include Keyboard Shortcuts');
        assert(sidebarSrc.includes("label: 'Export Settings…'"), 'overflow menu must include Export Settings');
        assert(sidebarSrc.includes("label: 'Import Settings…'"), 'overflow menu must include Import Settings');
        assert(shortcutsDialogSrc.includes('use_markup: false'), 'shortcutsDialog rows must disable Pango markup');
        assert(shortcutsDialogSrc.includes('dialogScope.dispose()'), 'shortcutsDialog must clean up ResourceTracker scope');
        assert(dialogsSrc.includes('new Gtk.FileDialog'), 'dialogs must use native Gtk.FileDialog');
        assert(dialogsSrc.includes('body_use_markup: false'), 'import preview dialog must disable Pango markup');
    });
});
