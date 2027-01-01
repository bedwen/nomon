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
import {ResourceTracker} from '../shared/lifecycle.js';
import {ThemeConfigService, getThemeConfigPath} from '../shared/themeConfigService.js';
import {DEFAULT_THEME_CONFIG, THEME_ACCENT_MODES, THEME_MODES, THEME_SURFACE_PRESETS} from '../shared/themeLogic.js';
import {
    NOMON_SCHEMA_PREFIX,
    isValidNomonSchemaId,
    mergeAndSortExtensions,
    resolveResetSettingsAvailability,
} from '../tools/manager/logic/extensionModel.js';
import {
    MANAGER_SHORTCUTS,
    buildShortcutOverview,
    evaluateCapturedKey,
    formatAcceleratorLabel,
    humanizeShortcutKey,
    isAcceleratorString,
    isModifierOnlyKeyName,
    isShortcutSchemaKey,
    normalizeAccelerator,
    previewShortcutConflicts,
} from '../tools/manager/logic/shortcutsModel.js';
import {
    BACKUP_APP_ID,
    BACKUP_FORMAT_VERSION,
    TOUCHPAD_DIRECT_COMMAND_KEYS,
    TOUCHPAD_EXTENSION_UUID,
    areSettingValuesEqual,
    buildBackupPayload,
    formatRestorePreviewSummary,
    formatRestoreResultToast,
    isCustomCommandAction,
    parseBackupJson,
    planSettingsRestore,
    serializeBackupPayload,
    updateContainsCustomCommand,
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

        // MANAGER_SHORTCUTS must include <Control>comma (Appearance) matching managerWindow.js
        const appearanceEntry = MANAGER_SHORTCUTS.find(item => item.key === 'manager-appearance');
        assert(Boolean(appearanceEntry), 'MANAGER_SHORTCUTS must include manager-appearance');
        assertDeepEqual(appearanceEntry.bindings, ['<Control>comma']);
        const managerAppearanceItem = overview.groups[0].items.find(item => item.key === 'manager-appearance');
        assert(Boolean(managerAppearanceItem), 'overview manager group must include Appearance shortcut');
        assertEqual(managerAppearanceItem.normalizedBindings[0].canonical, '<Control>comma');
        assertEqual(managerAppearanceItem.normalizedBindings[0].display, 'Ctrl+,');
    });

    test('evaluateCapturedKey() ignores standalone modifiers, distinguishes Escape/BackSpace, and validates canonical accelerators', () => {
        // Standalone modifier keys must be ignored so recording continues waiting
        for (const modKey of [
            'Control',
            'Control_L',
            'Control_R',
            'Alt',
            'Alt_L',
            'Alt_R',
            'Super',
            'Super_L',
            'Super_R',
            'Shift',
            'Shift_L',
            'Shift_R',
            'Meta_L',
            'Hyper_R',
            'Caps_Lock',
            'Num_Lock',
        ]) {
            assertEqual(isModifierOnlyKeyName(modKey), true, `${modKey} should be detected as modifier-only`);
            const res = evaluateCapturedKey({keyName: modKey, modifiers: ['Control']});
            assertEqual(res.status, 'ignore', `${modKey} should be ignored`);
            assertEqual(res.reason, 'modifier-only');
        }

        assertEqual(isModifierOnlyKeyName('f'), false);
        assertEqual(isModifierOnlyKeyName('Escape'), false);
        assertEqual(isModifierOnlyKeyName(''), false);

        // Unmodified Escape cancels recording
        const escCancel = evaluateCapturedKey({keyName: 'Escape', modifiers: []});
        assertEqual(escCancel.status, 'cancel');
        assertEqual(escCancel.action, 'cancel');

        // Unmodified BackSpace clears the binding
        const bsClear = evaluateCapturedKey({keyName: 'BackSpace', modifiers: []});
        assertEqual(bsClear.status, 'clear');
        assertEqual(bsClear.action, 'clear');
        assertDeepEqual(bsClear.bindings, []);

        // Modified BackSpace and Escape are valid shortcuts, not clear/cancel
        const modBs = evaluateCapturedKey({keyName: 'BackSpace', modifiers: ['Super']});
        assertEqual(modBs.status, 'captured');
        assertEqual(modBs.accelerator, '<Super>BackSpace');
        assertEqual(modBs.display, 'Super+Backspace');
        assertDeepEqual(modBs.bindings, ['<Super>BackSpace']);

        const modEsc = evaluateCapturedKey({keyName: 'Escape', modifiers: ['Control']});
        assertEqual(modEsc.status, 'captured');
        assertEqual(modEsc.accelerator, '<Control>Escape');
        assertEqual(modEsc.display, 'Ctrl+Esc');

        // Valid combinations canonicalize modifier aliases, ordering, and key casing
        const combo = evaluateCapturedKey({keyName: 'F', modifiers: ['Alt', 'Mod4', 'Primary']});
        assertEqual(combo.status, 'captured');
        assertEqual(combo.accelerator, '<Super><Control><Alt>f');
        assertEqual(combo.display, 'Super+Ctrl+Alt+F');
        assertDeepEqual(combo.bindings, ['<Super><Control><Alt>f']);

        // Standalone function key is valid
        const fnKey = evaluateCapturedKey({keyName: 'F8', modifiers: []});
        assertEqual(fnKey.status, 'captured');
        assertEqual(fnKey.accelerator, 'F8');

        // Unmodified regular keys are rejected as invalid accelerators
        for (const plainKey of ['a', 'space', 'Return', 'Tab']) {
            const invalid = evaluateCapturedKey({keyName: plainKey, modifiers: []});
            assertEqual(invalid.status, 'invalid', `plain ${plainKey} should be invalid`);
            assertEqual(invalid.reason, 'invalid-accelerator');
        }
    });

    test('previewShortcutConflicts() and buildShortcutOverview() defaultBindings tracking detect live conflicts accurately', () => {
        const overview = buildShortcutOverview({
            managerShortcuts: MANAGER_SHORTCUTS,
            extensionEntries: [
                {
                    uuid: 'focus@nomon.local',
                    displayName: 'Focus',
                    schemaId: 'org.gnome.shell.extensions.nomon-focus',
                    hasPrefs: true,
                    shortcuts: [
                        {
                            key: 'toggle-focus-shortcut',
                            summary: 'Toggle Focus',
                            bindings: ['<Super><Alt>f'],
                            defaultBindings: ['<Super><Alt>f'],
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
                            summary: 'Toggle Clip',
                            bindings: ['<Super><Alt>c'],
                            defaultBindings: ['<Super>v'],
                        },
                    ],
                },
            ],
        });

        const clipItem = overview.groups.find(g => g.uuid === 'clip@nomon.local').items[0];
        const focusItem = overview.groups.find(g => g.uuid === 'focus@nomon.local').items[0];
        assertEqual(focusItem.isDefault, true);
        assertEqual(clipItem.isDefault, false);

        // Previewing Focus's binding on Clip reports a conflict
        const conflictPreview = previewShortcutConflicts(overview, {
            uuid: 'clip@nomon.local',
            key: 'toggle-clip-shortcut',
            accelerator: '<Alt><Mod4>F',
        });
        assertEqual(conflictPreview.canonical, '<Super><Alt>f');
        assertEqual(conflictPreview.hasConflict, true);
        assertEqual(conflictPreview.conflicts.length, 1);
        assertEqual(conflictPreview.conflicts[0].uuid, 'focus@nomon.local');

        // Previewing own current binding does not self-conflict
        const selfPreview = previewShortcutConflicts(overview, {
            uuid: 'focus@nomon.local',
            key: 'toggle-focus-shortcut',
            accelerator: '<Super><Alt>f',
        });
        assertEqual(selfPreview.hasConflict, false);

        // Previewing Manager-only shortcut does not report extension conflict
        const managerKeyPreview = previewShortcutConflicts(overview, {
            uuid: 'clip@nomon.local',
            key: 'toggle-clip-shortcut',
            accelerator: '<Control>r',
        });
        assertEqual(managerKeyPreview.hasConflict, false);

        // Clearing produces no conflict
        const clearPreview = previewShortcutConflicts(overview, {
            uuid: 'clip@nomon.local',
            key: 'toggle-clip-shortcut',
            accelerator: null,
        });
        assertEqual(clearPreview.canonical, null);
        assertEqual(clearPreview.hasConflict, false);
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

    test('planSettingsRestore() detects and excludes touchpad cmd: actions by default across direct, array, and app-profiles keys', () => {
        const installedSchemas = new Map([
            [TOUCHPAD_EXTENSION_UUID, {
                uuid: TOUCHPAD_EXTENSION_UUID,
                displayName: 'Touchpad',
                schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                keys: {
                    'layer2-swipe-up-action': {type: 's', currentValue: 'media-play-pause', defaultValue: 'media-play-pause'},
                    'left-edge-click-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'right-edge-click-action': {type: 's', currentValue: 'volume-mute', defaultValue: 'volume-mute'},
                    'top-edge-click-action': {type: 's', currentValue: 'media-play-pause', defaultValue: 'media-play-pause'},
                    'bottom-edge-click-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'grid-actions': {
                        type: 'as',
                        currentValue: ['mic-mute', 'screenshot', 'night-light'],
                        defaultValue: ['mic-mute', 'screenshot', 'night-light'],
                    },
                    'secondary-grid-actions': {
                        type: 'as',
                        currentValue: ['cmd:/usr/bin/old', 'focus-toggle'],
                        defaultValue: ['inset-tile-left', 'focus-toggle'],
                    },
                    'app-profiles': {type: 's', currentValue: '[]', defaultValue: '[]'},
                    'show-hud': {type: 'b', currentValue: true, defaultValue: true},
                },
            }],
        ]);

        const payload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {
                        'layer2-swipe-up-action': 'cmd:/usr/bin/true direct-swipe',
                        'left-edge-click-action': 'cmd:/usr/bin/true left-edge',
                        'right-edge-click-action': 'cmd:/usr/bin/true right-edge',
                        'top-edge-click-action': 'cmd:/usr/bin/true top-edge',
                        'bottom-edge-click-action': 'cmd:/usr/bin/true bottom-edge',
                        'grid-actions': ['cmd:/usr/bin/true grid-0', 'dark-style', 'cmd:/usr/bin/true grid-2'],
                        'secondary-grid-actions': ['cmd:/usr/bin/true sec-0', 'clip-toggle', 'cmd:/usr/bin/true sec-2'],
                        'app-profiles': JSON.stringify([
                            {
                                id: 'p1',
                                name: 'Terminal',
                                matchClasses: ['terminal'],
                                enabled: true,
                                edgeOverrides: {top: 'workspace', bottom: 'cmd:/usr/bin/true edge-override'},
                                gridOverrides: {
                                    0: 'cmd:/usr/bin/true profile-grid-0',
                                    1: 'clip-toggle',
                                },
                            },
                        ]),
                        'show-hud': false,
                    },
                },
            },
        };

        // 1. Default mode (includeCustomCommands = false)
        const defaultPlan = planSettingsRestore(payload, installedSchemas);
        assertEqual(defaultPlan.includeCustomCommands, false);
        assertEqual(defaultPlan.summary.detectedCommandsCount, 11);
        assertEqual(defaultPlan.detectedCommands.length, 11);

        const touchpadPlan = defaultPlan.applicableExtensions[0];
        assertEqual(touchpadPlan.uuid, TOUCHPAD_EXTENSION_UUID);

        // Direct cmd: keys must be skipped and never scheduled in updates
        for (const directKey of [
            'layer2-swipe-up-action',
            'left-edge-click-action',
            'right-edge-click-action',
            'top-edge-click-action',
            'bottom-edge-click-action',
        ]) {
            assert(
                !touchpadPlan.updates.some(u => u.key === directKey),
                `${directKey} must be excluded from updates by default`
            );
            assert(
                touchpadPlan.skippedKeys.some(k => k.key === directKey && k.blockedCustomCommand === true),
                `${directKey} must be recorded in skippedKeys`
            );
        }

        // Array keys must sanitize cmd: items while preserving legitimate changes
        const gridUpdate = touchpadPlan.updates.find(u => u.key === 'grid-actions');
        assert(gridUpdate && gridUpdate.changed === true, 'grid-actions should still apply safe tile change');
        assertDeepEqual(gridUpdate.value, ['mic-mute', 'dark-style', 'night-light']);

        const secUpdate = touchpadPlan.updates.find(u => u.key === 'secondary-grid-actions');
        assert(secUpdate && secUpdate.changed === true, 'secondary-grid-actions should apply safe tile change');
        // Index 0 currentValue was cmd:, so it must fall back to defaultValue[0]; index 2 has no current/default -> 'none'
        assertDeepEqual(secUpdate.value, ['inset-tile-left', 'clip-toggle', 'none']);

        // app-profiles must strip cmd: overrides while preserving safe profile settings
        const profilesUpdate = touchpadPlan.updates.find(u => u.key === 'app-profiles');
        assert(profilesUpdate && profilesUpdate.changed === true, 'app-profiles should apply sanitized profiles');
        const sanitizedProfiles = JSON.parse(profilesUpdate.value);
        assertEqual(sanitizedProfiles.length, 1);
        assertDeepEqual(sanitizedProfiles[0].gridOverrides, {1: 'clip-toggle'});
        assertDeepEqual(sanitizedProfiles[0].edgeOverrides, {top: 'workspace'});

        // No update in default plan may contain any cmd: value
        for (const update of touchpadPlan.updates) {
            assertEqual(
                updateContainsCustomCommand(TOUCHPAD_EXTENSION_UUID, update.key, update.value),
                false,
                `default plan update for ${update.key} must not contain cmd:`
            );
        }

        const defaultSummary = formatRestorePreviewSummary(defaultPlan);
        assert(
            defaultSummary.includes('11 custom commands (cmd:) detected and skipped by default'),
            `summary should report skipped commands, got: ${defaultSummary}`
        );

        // 2. Explicit opt-in mode (includeCustomCommands = true)
        const optInPlan = planSettingsRestore(payload, installedSchemas, {includeCustomCommands: true});
        assertEqual(optInPlan.includeCustomCommands, true);
        assertEqual(optInPlan.summary.detectedCommandsCount, 11);
        const optInTouchpad = optInPlan.applicableExtensions[0];
        assertEqual(
            optInTouchpad.updates.find(u => u.key === 'layer2-swipe-up-action')?.value,
            'cmd:/usr/bin/true direct-swipe'
        );
        assertDeepEqual(
            optInTouchpad.updates.find(u => u.key === 'grid-actions')?.value,
            ['cmd:/usr/bin/true grid-0', 'dark-style', 'cmd:/usr/bin/true grid-2']
        );
        const optInProfiles = JSON.parse(optInTouchpad.updates.find(u => u.key === 'app-profiles').value);
        assertEqual(optInProfiles[0].gridOverrides['0'], 'cmd:/usr/bin/true profile-grid-0');

        const optInSummary = formatRestorePreviewSummary(optInPlan);
        assert(
            optInSummary.includes('Warning: 11 custom commands (cmd:) will be imported'),
            `opt-in summary should warn about imported commands, got: ${optInSummary}`
        );
    });

    test('planSettingsRestore() handles malformed app-profiles JSON and command-only backups safely', () => {
        const installedSchemas = new Map([
            [TOUCHPAD_EXTENSION_UUID, {
                uuid: TOUCHPAD_EXTENSION_UUID,
                displayName: 'Touchpad',
                schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                keys: {
                    'layer2-swipe-up-action': {type: 's', currentValue: 'media-play-pause'},
                    'app-profiles': {type: 's', currentValue: '[]'},
                },
            }],
        ]);

        const malformedPayload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {
                        'layer2-swipe-up-action': 'cmd:/usr/bin/true only-cmd',
                        'app-profiles': '[{"gridOverrides":{"0":"cmd:/usr/bin/true"',
                    },
                },
            },
        };

        const plan = planSettingsRestore(malformedPayload, installedSchemas);
        assertEqual(plan.summary.keysToUpdate, 0);
        assertEqual(plan.summary.detectedCommandsCount, 1);
        assertEqual(plan.applicableExtensions[0].updates.length, 0);
        assertEqual(plan.applicableExtensions[0].skippedKeys.length, 2);

        const summary = formatRestorePreviewSummary(plan);
        assert(summary.includes('No non-command settings need to be updated.'), `got: ${summary}`);
        assert(summary.includes('1 custom command (cmd:) detected and skipped by default.'), `got: ${summary}`);

        assertEqual(isCustomCommandAction('cmd:/usr/bin/true'), true);
        assertEqual(isCustomCommandAction('key:<Ctrl+C>'), false);
        assertEqual(updateContainsCustomCommand(TOUCHPAD_EXTENSION_UUID, 'app-profiles', '[{"cmd:bad"'), true);
        assertEqual(updateContainsCustomCommand('clip@nomon.local', 'any', 'cmd:/usr/bin/true'), false);
    });

    test('planSettingsRestore() detects and excludes all layer2-* action keys with cmd: payloads by default', () => {
        const layer2Keys = [
            'layer2-swipe-down-action',
            'layer2-four-finger-swipe-up-action',
            'layer2-four-finger-swipe-down-action',
            'layer2-pinch-in-action',
            'layer2-pinch-out-action',
        ];

        for (const key of layer2Keys)
            assertEqual(TOUCHPAD_DIRECT_COMMAND_KEYS.has(key), true, `${key} should be in TOUCHPAD_DIRECT_COMMAND_KEYS`);

        const installedSchemas = new Map([
            [TOUCHPAD_EXTENSION_UUID, {
                uuid: TOUCHPAD_EXTENSION_UUID,
                displayName: 'Touchpad',
                schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                keys: {
                    'layer2-swipe-up-action': {type: 's', currentValue: 'media-play-pause', defaultValue: 'media-play-pause'},
                    'layer2-swipe-down-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'layer2-four-finger-swipe-up-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'layer2-four-finger-swipe-down-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'layer2-pinch-in-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'layer2-pinch-out-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'show-hud': {type: 'b', currentValue: true, defaultValue: true},
                },
            }],
        ]);

        const rawBackup = JSON.stringify({
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {
                        'layer2-swipe-up-action': 'cmd:true',
                        'layer2-swipe-down-action': 'cmd:echo nomon-audit-marker swipe-down',
                        'layer2-four-finger-swipe-up-action': 'cmd:echo nomon-audit-marker 4f-up',
                        'layer2-four-finger-swipe-down-action': 'cmd:echo nomon-audit-marker 4f-down',
                        'layer2-pinch-in-action': 'cmd:echo nomon-audit-marker pinch-in',
                        'layer2-pinch-out-action': 'cmd:echo nomon-audit-marker pinch-out',
                        'show-hud': false,
                    },
                },
            },
        });

        const parsed = parseBackupJson(rawBackup);
        assertEqual(parsed.ok, true, 'backup JSON should parse');

        // Default mode (includeCustomCommands: false)
        const defaultPlan = planSettingsRestore(parsed.payload, installedSchemas, {includeCustomCommands: false});
        assertEqual(defaultPlan.summary.detectedCommandsCount, 6);
        assertEqual(defaultPlan.detectedCommands.length, 6);

        const defaultTouchpad = defaultPlan.applicableExtensions[0];
        assertEqual(defaultTouchpad.updates.length, 1);
        assertEqual(defaultTouchpad.updates[0].key, 'show-hud');

        for (const key of ['layer2-swipe-up-action', ...layer2Keys]) {
            assert(
                defaultPlan.detectedCommands.some(entry => entry.key === key && entry.location === key),
                `${key} must appear in detectedCommands`
            );
            assert(
                !defaultTouchpad.updates.some(u => u.key === key),
                `${key} must be excluded from updates when includeCustomCommands is false`
            );
            assert(
                defaultTouchpad.skippedKeys.some(k => k.key === key && k.blockedCustomCommand === true && k.invalidType === false),
                `${key} must be recorded in skippedKeys as blockedCustomCommand`
            );
        }

        // Explicit opt-in mode (includeCustomCommands: true)
        const optInPlan = planSettingsRestore(parsed.payload, installedSchemas, {includeCustomCommands: true});
        assertEqual(optInPlan.summary.detectedCommandsCount, 6);
        const optInTouchpad = optInPlan.applicableExtensions[0];
        for (const key of ['layer2-swipe-up-action', ...layer2Keys]) {
            assert(
                optInTouchpad.updates.some(u => u.key === key && isCustomCommandAction(u.value)),
                `${key} should be included when includeCustomCommands is true`
            );
        }
    });

    test('planSettingsRestore() detects and excludes arbitrary future touchpad string and strv cmd: keys while preserving app-profiles handling', () => {
        const installedSchemas = new Map([
            [TOUCHPAD_EXTENSION_UUID, {
                uuid: TOUCHPAD_EXTENSION_UUID,
                displayName: 'Touchpad',
                schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                keys: {
                    'future-gesture-action': {type: 's', currentValue: 'none', defaultValue: 'none'},
                    'future-safe-string': {type: 's', currentValue: 'default', defaultValue: 'default'},
                    'future-gesture-list': {type: 'as', currentValue: ['none'], defaultValue: ['none']},
                    'future-safe-list': {type: 'as', currentValue: ['overview'], defaultValue: ['overview']},
                    'app-profiles': {type: 's', currentValue: '[]', defaultValue: '[]'},
                },
            }],
        ]);

        const payload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {
                        'future-gesture-action': 'cmd:/usr/bin/true future-single',
                        'future-safe-string': 'overview',
                        'future-gesture-list': ['screenshot', 'cmd:/usr/bin/true future-arr-1', 'cmd:/usr/bin/true future-arr-2'],
                        'future-safe-list': ['screenshot', 'night-light'],
                        'app-profiles': JSON.stringify([
                            {
                                id: 'p2',
                                name: 'Editor',
                                gridOverrides: {0: 'cmd:/usr/bin/true profile-cmd', 1: 'night-light'},
                            },
                        ]),
                    },
                },
            },
        };

        // Default mode (includeCustomCommands: false)
        const defaultPlan = planSettingsRestore(payload, installedSchemas, {includeCustomCommands: false});
        assertEqual(defaultPlan.summary.detectedCommandsCount, 4);

        const detectedLocations = defaultPlan.detectedCommands.map(d => d.location);
        assert(detectedLocations.includes('future-gesture-action'), 'arbitrary string cmd: key should be detected');
        assert(detectedLocations.includes('future-gesture-list[1]'), 'arbitrary strv cmd: item [1] should be detected');
        assert(detectedLocations.includes('future-gesture-list[2]'), 'arbitrary strv cmd: item [2] should be detected');
        assert(detectedLocations.includes('app-profiles[Editor].gridOverrides.0'), 'app-profiles cmd: should still be detected');

        const defaultTouchpad = defaultPlan.applicableExtensions[0];
        assert(!defaultTouchpad.updates.some(u => u.key === 'future-gesture-action'), 'arbitrary string cmd: key must be excluded');
        assert(!defaultTouchpad.updates.some(u => u.key === 'future-gesture-list'), 'arbitrary strv cmd: key must be excluded');
        assert(
            defaultTouchpad.skippedKeys.some(k => k.key === 'future-gesture-action' && k.blockedCustomCommand === true),
            'arbitrary string cmd: key should be in skippedKeys'
        );
        assert(
            defaultTouchpad.skippedKeys.some(k => k.key === 'future-gesture-list' && k.blockedCustomCommand === true),
            'arbitrary strv cmd: key should be in skippedKeys'
        );

        // Safe string, safe list, and sanitized app-profiles must still apply
        assertEqual(defaultTouchpad.updates.find(u => u.key === 'future-safe-string')?.value, 'overview');
        assertDeepEqual(defaultTouchpad.updates.find(u => u.key === 'future-safe-list')?.value, ['screenshot', 'night-light']);
        const sanitizedProfiles = JSON.parse(defaultTouchpad.updates.find(u => u.key === 'app-profiles').value);
        assertDeepEqual(sanitizedProfiles[0].gridOverrides, {1: 'night-light'});

        for (const update of defaultTouchpad.updates) {
            assertEqual(
                updateContainsCustomCommand(TOUCHPAD_EXTENSION_UUID, update.key, update.value),
                false,
                `default plan update for ${update.key} must not contain cmd:`
            );
        }

        // Opt-in mode (includeCustomCommands: true)
        const optInPlan = planSettingsRestore(payload, installedSchemas, {includeCustomCommands: true});
        assertEqual(optInPlan.summary.detectedCommandsCount, 4);
        const optInTouchpad = optInPlan.applicableExtensions[0];
        assertEqual(
            optInTouchpad.updates.find(u => u.key === 'future-gesture-action')?.value,
            'cmd:/usr/bin/true future-single'
        );
        assertDeepEqual(
            optInTouchpad.updates.find(u => u.key === 'future-gesture-list')?.value,
            ['screenshot', 'cmd:/usr/bin/true future-arr-1', 'cmd:/usr/bin/true future-arr-2']
        );
        const optInProfiles = JSON.parse(optInTouchpad.updates.find(u => u.key === 'app-profiles').value);
        assertEqual(optInProfiles[0].gridOverrides['0'], 'cmd:/usr/bin/true profile-cmd');

        // Malformed app-profiles starting with cmd: must still be handled by app-profiles branch (invalidType: true)
        const malformedProfilesPayload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {
                        'app-profiles': 'cmd:/usr/bin/true not-json',
                    },
                },
            },
        };
        const malformedPlan = planSettingsRestore(malformedProfilesPayload, installedSchemas, {includeCustomCommands: true});
        const malformedSkip = malformedPlan.applicableExtensions[0].skippedKeys.find(k => k.key === 'app-profiles');
        assert(
            malformedSkip && malformedSkip.invalidType === true && malformedSkip.blockedCustomCommand === true,
            'malformed app-profiles starting with cmd: must still be rejected by app-profiles JSON validation'
        );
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

    test('SettingsBackupService.applyRestorePlan() blocks cmd: writes by default as defense-in-depth and allows explicit opt-in', async () => {
        const written = [];
        let applyCalls = 0;
        let revertCalls = 0;

        const mockSettings = {
            delay: () => {},
            is_writable: () => true,
            set_value: (key, variant) => {
                written.push({key, value: variant.deepUnpack()});
                return true;
            },
            apply: () => {
                applyCalls += 1;
            },
            revert: () => {
                revertCalls += 1;
            },
        };

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-cmd-defense-test',
            loadSchemaFn: schemaId => {
                if (schemaId === 'org.gnome.shell.extensions.nomon-touchpad')
                    return {schema: {}, settings: mockSettings};
                return null;
            },
        });

        // Manually crafted plan with cmd: values and NO includeCustomCommands: true flag
        const untrustedPlan = {
            applicableExtensions: [
                {
                    uuid: TOUCHPAD_EXTENSION_UUID,
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    updates: [
                        {key: 'layer2-swipe-up-action', type: 's', value: 'cmd:/usr/bin/true direct', changed: true},
                        {key: 'grid-actions', type: 'as', value: ['mic-mute', 'cmd:/usr/bin/true tile'], changed: true},
                        {
                            key: 'app-profiles',
                            type: 's',
                            value: JSON.stringify([{id: 'p1', gridOverrides: {0: 'cmd:/usr/bin/true json'}}]),
                            changed: true,
                        },
                        {key: 'show-hud', type: 'b', value: false, changed: true},
                    ],
                },
            ],
            summary: {skippedExtensionsCount: 0, skippedKeysCount: 0},
        };

        const blockedResult = await service.applyRestorePlan(untrustedPlan);
        assertEqual(blockedResult.blockedCommandKeys, 3);
        assertEqual(blockedResult.updatedKeys, 1);
        assertEqual(blockedResult.skippedKeysCount, 3);
        assertEqual(applyCalls, 1);
        assertDeepEqual(written, [{key: 'show-hud', value: false}]);

        // Even if plan.includeCustomCommands is true, explicit option false must block
        written.length = 0;
        const cmdOnlyPlan = {
            includeCustomCommands: true,
            applicableExtensions: [
                {
                    uuid: TOUCHPAD_EXTENSION_UUID,
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    updates: [
                        {key: 'layer2-swipe-up-action', type: 's', value: 'cmd:/usr/bin/true direct', changed: true},
                    ],
                },
            ],
            summary: {skippedExtensionsCount: 0, skippedKeysCount: 0},
        };
        const forceBlocked = await service.applyRestorePlan(cmdOnlyPlan, null, {includeCustomCommands: false});
        assertEqual(forceBlocked.blockedCommandKeys, 1);
        assertEqual(forceBlocked.updatedKeys, 0);
        assertEqual(revertCalls, 1);
        assertEqual(written.length, 0);

        // Explicit opt-in on plan allows writing the cmd: update
        const allowedResult = await service.applyRestorePlan(cmdOnlyPlan);
        assertEqual(allowedResult.blockedCommandKeys, 0);
        assertEqual(allowedResult.updatedKeys, 1);
        assertDeepEqual(written, [{key: 'layer2-swipe-up-action', value: 'cmd:/usr/bin/true direct'}]);
    });

    test('SettingsBackupService.setShortcutBinding() and resetShortcutBinding() enforce UUID, type="as", isShortcutSchemaKey, and writability', async () => {
        const defaults = {
            'toggle-clip-shortcut': ['<Super>v'],
            'floating-app-classes': ['org.example.App'],
            'auto-paste': false,
        };
        const store = {
            'toggle-clip-shortcut': ['<Super>v'],
            'floating-app-classes': ['org.example.App'],
            'auto-paste': false,
        };
        let writable = true;
        let resetCalls = 0;

        const mockSchema = {
            has_key: name => Object.prototype.hasOwnProperty.call(store, name),
            list_keys: () => Object.keys(store),
            get_key: name => ({
                get_value_type: () => ({
                    dup_string: () => (name === 'auto-paste' ? 'b' : 'as'),
                }),
                get_default_value: () => new GLib.Variant(
                    name === 'auto-paste' ? 'b' : 'as',
                    defaults[name]
                ),
            }),
        };

        const mockSettings = {
            settings_schema: mockSchema,
            is_writable: () => writable,
            get_value: name => new GLib.Variant(
                name === 'auto-paste' ? 'b' : 'as',
                store[name]
            ),
            set_value: (name, variant) => {
                store[name] = variant.deepUnpack();
                return true;
            },
            reset: name => {
                resetCalls += 1;
                store[name] = Array.isArray(defaults[name]) ? [...defaults[name]] : defaults[name];
            },
        };

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-shortcut-write-test',
            loadSchemaFn: schemaId => {
                if (schemaId === 'org.gnome.shell.extensions.nomon-clip')
                    return {schema: mockSchema, settings: mockSettings};
                return null;
            },
        });

        // 1. Reject invalid UUIDs and schema IDs
        assertEqual(
            service.setShortcutBinding('foreign@example.org', 'org.gnome.shell.extensions.nomon-clip', 'toggle-clip-shortcut', ['<Super><Alt>v']).ok,
            false
        );
        assertEqual(
            service.setShortcutBinding('../escape@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'toggle-clip-shortcut', ['<Super><Alt>v']).ok,
            false
        );
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.desktop.wm.keybindings', 'toggle-clip-shortcut', ['<Super><Alt>v']).ok,
            false
        );

        // 2. Reject non-as keys and non-shortcut as keys
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'auto-paste', ['<Super><Alt>v']).ok,
            false
        );
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'floating-app-classes', ['<Super><Alt>v']).ok,
            false
        );
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'unknown-key', ['<Super><Alt>v']).ok,
            false
        );

        // 3. Reject invalid accelerator syntax
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'toggle-clip-shortcut', ['not-an-accel']).ok,
            false
        );

        // 4. Reject non-writable key
        writable = false;
        assertEqual(
            service.setShortcutBinding('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip', 'toggle-clip-shortcut', ['<Super><Alt>v']).ok,
            false
        );
        writable = true;

        // 5. Write canonical accelerator array
        const writeRes = service.setShortcutBinding(
            'clip@nomon.local',
            'org.gnome.shell.extensions.nomon-clip',
            'toggle-clip-shortcut',
            ['<Alt><Mod4>V']
        );
        assertEqual(writeRes.ok, true);
        assertDeepEqual(writeRes.bindings, ['<Super><Alt>v']);
        assertDeepEqual(store['toggle-clip-shortcut'], ['<Super><Alt>v']);

        // 6. Clear binding to []
        const clearRes = service.setShortcutBinding(
            'clip@nomon.local',
            'org.gnome.shell.extensions.nomon-clip',
            'toggle-clip-shortcut',
            []
        );
        assertEqual(clearRes.ok, true);
        assertDeepEqual(clearRes.bindings, []);
        assertDeepEqual(store['toggle-clip-shortcut'], []);

        // 7. Reset binding to schema default
        const resetRes = service.resetShortcutBinding(
            'clip@nomon.local',
            'org.gnome.shell.extensions.nomon-clip',
            'toggle-clip-shortcut'
        );
        assertEqual(resetRes.ok, true);
        assertEqual(resetCalls, 1);
        assertDeepEqual(resetRes.bindings, ['<Super>v']);
        assertDeepEqual(store['toggle-clip-shortcut'], ['<Super>v']);
    });

    test('SettingsBackupService writes, clears, and resets shortcuts on a real compiled Inset schema while blocking non-shortcut keys', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shortcut-real-schema-XXXXXX');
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
            const schemaId = 'org.gnome.shell.extensions.nomon-inset';

            // Non-shortcut type="as" key must be rejected
            const blocked = service.setShortcutBinding('inset@nomon.local', schemaId, 'floating-app-classes', ['<Super>k']);
            assertEqual(blocked.ok, false, 'non-shortcut type="as" key must be rejected');

            // Valid shortcut key write -> clear -> reset
            const wrote = service.setShortcutBinding('inset@nomon.local', schemaId, 'tile-fill', ['<Super><Alt>k']);
            assertEqual(wrote.ok, true, `expected setShortcutBinding to succeed: ${wrote.error ?? ''}`);
            assertDeepEqual(wrote.bindings, ['<Super><Alt>k']);

            const cleared = service.setShortcutBinding('inset@nomon.local', schemaId, 'tile-fill', []);
            assertEqual(cleared.ok, true);
            assertDeepEqual(cleared.bindings, []);

            const reset = service.resetShortcutBinding('inset@nomon.local', schemaId, 'tile-fill');
            assertEqual(reset.ok, true);
            assert(Array.isArray(reset.bindings) && reset.bindings.length > 0, 'reset should restore schema default');
        } finally {
            await execCommand(['rm', '-rf', tmpDir]);
        }
    });

    test('isValidNomonSchemaId() and resolveResetSettingsAvailability() enforce installed @nomon.local + Nomon schema prefix', () => {
        assertEqual(NOMON_SCHEMA_PREFIX, 'org.gnome.shell.extensions.nomon-');
        assertEqual(isValidNomonSchemaId('org.gnome.shell.extensions.nomon-clip'), true);
        assertEqual(isValidNomonSchemaId('org.gnome.shell.extensions.nomon-island'), true);
        assertEqual(isValidNomonSchemaId('org.gnome.desktop.interface'), false);
        assertEqual(isValidNomonSchemaId('org.gnome.shell.extensions.other'), false);
        assertEqual(isValidNomonSchemaId('org.gnome.shell.extensions.nomon-'), false);
        assertEqual(isValidNomonSchemaId('org.gnome.shell.extensions.nomon-..bad'), false);
        assertEqual(isValidNomonSchemaId(''), false);
        assertEqual(isValidNomonSchemaId(null), false);

        // Uninstalled extension is disabled
        const uninstalled = resolveResetSettingsAvailability({
            uuid: 'clip@nomon.local',
            settingsSchema: 'org.gnome.shell.extensions.nomon-clip',
            installedOnDisk: false,
        });
        assertEqual(uninstalled.sensitive, false);

        // Installed extension without schema or with non-Nomon schema is disabled
        const noSchema = resolveResetSettingsAvailability({
            uuid: 'clip@nomon.local',
            settingsSchema: null,
            installedOnDisk: true,
        });
        assertEqual(noSchema.sensitive, false);

        const systemSchema = resolveResetSettingsAvailability({
            uuid: 'clip@nomon.local',
            settingsSchema: 'org.gnome.desktop.interface',
            installedOnDisk: true,
        });
        assertEqual(systemSchema.sensitive, false);

        // Installed @nomon.local extension with valid Nomon schema is enabled
        const valid = resolveResetSettingsAvailability({
            uuid: 'clip@nomon.local',
            settingsSchema: 'org.gnome.shell.extensions.nomon-clip',
            installedOnDisk: true,
        });
        assertEqual(valid.sensitive, true);
    });

    test('SettingsBackupService.resetExtensionSettings() validates UUID/schema, handles missing schemas, and resets keys atomically', () => {
        const events = [];
        const resetKeys = [];
        let writableKeys = new Set(['auto-paste', 'max-history', 'toggle-clip-shortcut']);

        const mockSchema = {
            list_keys: () => ['auto-paste', 'max-history', 'toggle-clip-shortcut'],
        };
        const mockSettings = {
            delay: () => events.push('delay'),
            is_writable: key => writableKeys.has(key),
            reset: key => {
                events.push(`reset:${key}`);
                resetKeys.push(key);
            },
            apply: () => events.push('apply'),
            revert: () => events.push('revert'),
        };

        let loadCalls = 0;
        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-reset-ext-test',
            loadSchemaFn: schemaId => {
                loadCalls += 1;
                if (schemaId === 'org.gnome.shell.extensions.nomon-clip')
                    return {schema: mockSchema, settings: mockSettings};
                return null;
            },
        });

        // 1. Reject invalid UUIDs without attempting schema load
        assertEqual(service.resetExtensionSettings('foreign@example.org', 'org.gnome.shell.extensions.nomon-clip').ok, false);
        assertEqual(service.resetExtensionSettings('../escape@nomon.local', 'org.gnome.shell.extensions.nomon-clip').ok, false);
        assertEqual(service.resetExtensionSettings('', 'org.gnome.shell.extensions.nomon-clip').ok, false);
        assertEqual(service.resetExtensionSettings(null, 'org.gnome.shell.extensions.nomon-clip').ok, false);
        assertEqual(loadCalls, 0, 'invalid UUID must fail before loading schema');

        // 2. Reject non-Nomon and system schemas without attempting schema load
        assertEqual(service.resetExtensionSettings('clip@nomon.local', 'org.gnome.desktop.interface').ok, false);
        assertEqual(service.resetExtensionSettings('clip@nomon.local', 'org.gnome.shell').ok, false);
        assertEqual(service.resetExtensionSettings('clip@nomon.local', 'org.gnome.shell.extensions.other').ok, false);
        assertEqual(service.resetExtensionSettings('clip@nomon.local', 'org.gnome.shell.extensions.nomon-').ok, false);
        assertEqual(service.resetExtensionSettings('clip@nomon.local', '').ok, false);
        assertEqual(loadCalls, 0, 'non-Nomon or system schema must fail before loading schema');

        // 3. Missing schema returns safe error
        const missingRes = service.resetExtensionSettings('missing@nomon.local', 'org.gnome.shell.extensions.nomon-missing');
        assertEqual(missingRes.ok, false);
        assert(missingRes.error.includes('Unable to load local extension schema'), `unexpected error: ${missingRes.error}`);

        // 4. Valid schema resets all keys with delay()/apply() and returns resetCount
        const okRes = service.resetExtensionSettings('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip');
        assertEqual(okRes.ok, true);
        assertEqual(okRes.uuid, 'clip@nomon.local');
        assertEqual(okRes.schemaId, 'org.gnome.shell.extensions.nomon-clip');
        assertEqual(okRes.resetCount, 3);
        assertEqual(okRes.failedKeys, 0);
        assertDeepEqual(resetKeys, ['auto-paste', 'max-history', 'toggle-clip-shortcut']);
        assertDeepEqual(events, [
            'delay',
            'reset:auto-paste',
            'reset:max-history',
            'reset:toggle-clip-shortcut',
            'apply',
        ]);

        // 5. Locked/non-writable keys are counted in failedKeys and trigger revert() when 0 keys reset
        events.length = 0;
        resetKeys.length = 0;
        writableKeys = new Set();
        const lockedRes = service.resetExtensionSettings('clip@nomon.local', 'org.gnome.shell.extensions.nomon-clip');
        assertEqual(lockedRes.ok, true);
        assertEqual(lockedRes.resetCount, 0);
        assertEqual(lockedRes.failedKeys, 3);
        assertDeepEqual(events, ['delay', 'revert']);
    });

    test('SettingsBackupService.resetExtensionSettings() resets mutated keys on a real compiled Inset schema', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-reset-real-schema-XXXXXX');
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
            const schemaId = 'org.gnome.shell.extensions.nomon-inset';

            const settings = service.openExtensionSettings('inset@nomon.local', schemaId);
            assert(settings !== null, 'should open compiled Inset schema');
            const defaultTileFill = settings.settings_schema.get_key('tile-fill').get_default_value().deepUnpack();
            settings.set_strv('tile-fill', ['<Super><Alt>k']);
            assertDeepEqual(settings.get_strv('tile-fill'), ['<Super><Alt>k']);

            const res = service.resetExtensionSettings('inset@nomon.local', schemaId);
            assertEqual(res.ok, true, `expected resetExtensionSettings to succeed: ${res.error ?? ''}`);
            assert(res.resetCount > 0, `expected resetCount > 0, got ${res.resetCount}`);
            assertEqual(res.failedKeys, 0);
            assertDeepEqual(settings.get_strv('tile-fill'), defaultTileFill);
        } finally {
            await execCommand(['rm', '-rf', tmpDir]);
        }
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
        const hubPagesSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'hubPages.js'])
        );
        const onboardingSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'onboardingDialog.js'])
        );

        assert(managerWindowSrc.includes("addShortcut('<Control>question|F1', 'shortcuts')"), 'Ctrl+? and F1 must be wired');
        assert(managerWindowSrc.includes("addShortcut('<Control>comma', 'appearance')"), 'Ctrl+, must be wired');
        assert(managerWindowSrc.includes('show_start_title_buttons: false'), 'detail header must disable duplicate start title buttons');
        assert(managerWindowSrc.includes('show_end_title_buttons: false'), 'detail header must disable duplicate end title buttons');
        assert(!managerWindowSrc.includes('show_title: false'), 'detail header must not hide _detailModeBox title widget');
        assert(managerWindowSrc.includes("'Profiles'"), 'Profiles tab label must be concise to avoid 960px truncation');
        assert(managerWindowSrc.includes('this._shortcutsDialog'), 'managerWindow must guard shortcuts dialog as singleton');
        assert(managerWindowSrc.includes('onRefreshShortcuts'), 'managerWindow must wire onRefreshShortcuts');
        assert(managerWindowSrc.includes('onShortcutsDialogClosed'), 'managerWindow must wire onShortcutsDialogClosed');

        // Sidebar header & streamlined overflow menu
        assert(sidebarSrc.includes('show_start_title_buttons: false'), 'sidebar header must disable duplicate start title buttons');
        assert(sidebarSrc.includes('show_end_title_buttons: false'), 'sidebar header must disable duplicate end title buttons');
        assert(sidebarSrc.includes("label: 'Quick Setup Guide…'"), 'overflow menu must include Quick Setup Guide');
        assert(sidebarSrc.includes("label: 'Troubleshooting'"), 'overflow menu must group diagnostics under Troubleshooting');
        assert(sidebarSrc.includes("label: 'Copy System Diagnostics'"), 'overflow menu must include Copy System Diagnostics');
        assert(sidebarSrc.includes('visible: Boolean(showDevTools)'), 'Run Quality Checks must be gated behind showDevTools');
        assert(!sidebarSrc.includes("label: 'Appearance…'"), 'overflow menu must not duplicate Appearance tab');
        assert(!sidebarSrc.includes("label: 'Install All Extensions'"), 'overflow menu must not duplicate Full Suite profile');
        assert(!sidebarSrc.includes("label: 'Keyboard Shortcuts'"), 'overflow menu must not duplicate Shortcuts tab');
        assert(!sidebarSrc.includes("label: 'Export Settings…'"), 'overflow menu must not duplicate Profiles backup tab');
        assert(!sidebarSrc.includes("label: 'Import Settings…'"), 'overflow menu must not duplicate Profiles backup tab');
        assert(!sidebarSrc.includes('preferences-desktop-appearance-symbolic'), 'sidebar header must not duplicate Appearance icon button');

        // Hub pages cover backup/restore and live shortcuts refresh
        assert(hubPagesSrc.includes("title: 'Export Backup…'"), 'Profiles hub must include Export Backup');
        assert(hubPagesSrc.includes("title: 'Import Backup…'"), 'Profiles hub must include Import Backup');
        assert(hubPagesSrc.includes('onRefreshShortcuts'), 'Shortcuts hub must wire refresh action');
        assert(hubPagesSrc.includes('groupSpec.items'), 'Shortcuts hub must render groupSpec.items');

        // Onboarding dialog must escape Pango markup ampersands
        assert(onboardingSrc.includes('Accent &amp; Surface'), 'onboardingDialog must escape & in syncRow title');
        assert(onboardingSrc.includes('Profiles &amp; Backup'), 'onboardingDialog must escape & in tipRow subtitle');

        // Shortcuts dialog live refresh, lifecycle, and accessibility
        assert(shortcutsDialogSrc.includes('use_markup: false'), 'shortcutsDialog rows must disable Pango markup');
        assert(shortcutsDialogSrc.includes('dialogScope.dispose()'), 'shortcutsDialog must clean up ResourceTracker scope');
        assert(shortcutsDialogSrc.includes('contentScope?.dispose()'), 'shortcutsDialog must clean up row ResourceTracker scope on rebuild');
        assert(shortcutsDialogSrc.includes('Gtk.EventControllerKey'), 'shortcutsDialog must use Gtk.EventControllerKey for key capture');
        assert(shortcutsDialogSrc.includes('Press shortcut...'), 'shortcutsDialog must display Press shortcut... while listening');
        assert(shortcutsDialogSrc.includes('setButtonAccessibleLabel'), 'shortcutsDialog must set accessible labels on buttons');
        assert(shortcutsDialogSrc.includes("'Refresh shortcuts'"), 'shortcutsDialog must label header refresh button');
        assert(shortcutsDialogSrc.includes('view-refresh-symbolic'), 'shortcutsDialog must include refresh icon button');
        assert(shortcutsDialogSrc.includes('update,') && shortcutsDialogSrc.includes('close()'), 'shortcutsDialog must return {dialog, update, close}');
        assert(!shortcutsDialogSrc.includes('Gio.Settings'), 'shortcutsDialog must not construct Gio.Settings directly');
        assert(managerWindowSrc.includes('onSetShortcut'), 'managerWindow must wire onSetShortcut into shortcutsDialog');
        assert(managerWindowSrc.includes('onResetShortcut'), 'managerWindow must wire onResetShortcut into shortcutsDialog');
        assert(dialogsSrc.includes('new Gtk.FileDialog'), 'dialogs must use native Gtk.FileDialog');
        assert(dialogsSrc.includes('body_use_markup: false'), 'import preview dialog must disable Pango markup');
        assert(dialogsSrc.includes('buildDetectedCommandsSection'), 'dialogs must render detected cmd: commands section');
        assert(dialogsSrc.includes("title: 'Include custom commands'"), 'dialogs must provide explicit opt-in toggle');
        assert(dialogsSrc.includes('title_lines: 0'), 'detected command rows must not hide payloads via truncation');
        assert(dialogsSrc.includes('use_markup: false'), 'detected command rows and toggle must disable Pango markup');
    });

    test('NomonManagerApp._handleImportSettings() passes replan callback and applies opted-in plan when confirmed', async () => {
        const installedSchemas = new Map([
            [TOUCHPAD_EXTENSION_UUID, {
                uuid: TOUCHPAD_EXTENSION_UUID,
                displayName: 'Touchpad',
                schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                keys: {
                    'layer2-swipe-up-action': {type: 's', currentValue: 'media-play-pause'},
                },
            }],
        ]);
        const payload = {
            formatVersion: 1,
            app: BACKUP_APP_ID,
            extensions: {
                [TOUCHPAD_EXTENSION_UUID]: {
                    schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
                    settings: {'layer2-swipe-up-action': 'cmd:/usr/bin/true opt-in'},
                },
            },
        };
        const initialPlan = planSettingsRestore(payload, installedSchemas);
        let appliedPlan = null;

        const mockSettingsBackup = {
            previewImportFromFile: async filePath => ({
                ok: true,
                filePath,
                payload,
                installedSchemas,
                plan: initialPlan,
            }),
            applyRestorePlan: async plan => {
                appliedPlan = plan;
                return {updatedExtensions: 1, updatedKeys: 1, failedKeys: 0, skippedExtensionsCount: 0, skippedKeysCount: 0};
            },
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._refresh = async () => {};
        app._window = {
            pickImportSettingsFile: async () => '/tmp/cmd-backup.json',
            confirmSettingsImport: async (plan, {replan}) => {
                assertEqual(plan.includeCustomCommands, false);
                assertEqual(plan.summary.keysToUpdate, 0);
                assertEqual(plan.summary.detectedCommandsCount, 1);
                assert(typeof replan === 'function', 'replan callback must be passed to confirmSettingsImport');
                const optedInPlan = replan(true);
                assertEqual(optedInPlan.includeCustomCommands, true);
                assertEqual(optedInPlan.summary.keysToUpdate, 1);
                return {confirmed: true, includeCustomCommands: true, plan: optedInPlan};
            },
            withActionLoading: async (_key, fn) => fn(),
            showToast: () => {},
        };

        await app._handleImportSettings();
        assert(appliedPlan !== null, 'should apply confirmed opted-in plan');
        assertEqual(appliedPlan.includeCustomCommands, true);
        assertEqual(
            appliedPlan.applicableExtensions[0].updates[0].value,
            'cmd:/usr/bin/true opt-in'
        );
        app._onShutdown();
    });

    test('NomonManagerApp._handleSetShortcut() and _handleResetShortcut() update GSettings and recompute live conflicts', async () => {
        const toasts = [];
        const bindingsByKey = {
            'focus@nomon.local:toggle-focus-shortcut': ['<Super><Alt>f'],
            'island@nomon.local:toggle-shelf-shortcut': ['<Super><Alt>f'],
        };
        const defaultsByKey = {
            'focus@nomon.local:toggle-focus-shortcut': ['<Super><Alt>f'],
            'island@nomon.local:toggle-shelf-shortcut': ['<Super><Alt>f'],
        };

        const mockSettingsBackup = {
            setShortcutBinding: (uuid, schemaId, key, bindings) => {
                if (uuid === 'bad@other.org')
                    return {ok: false, error: 'Invalid extension UUID.'};
                bindingsByKey[`${uuid}:${key}`] = [...bindings];
                return {ok: true, uuid, schemaId, key, bindings: [...bindings]};
            },
            resetShortcutBinding: (uuid, schemaId, key) => {
                const def = [...(defaultsByKey[`${uuid}:${key}`] ?? [])];
                bindingsByKey[`${uuid}:${key}`] = def;
                return {ok: true, uuid, schemaId, key, bindings: def};
            },
            collectShortcutOverview: async () => buildShortcutOverview({
                extensionEntries: [
                    {
                        uuid: 'focus@nomon.local',
                        displayName: 'Focus',
                        schemaId: 'org.gnome.shell.extensions.nomon-focus',
                        hasPrefs: true,
                        shortcuts: [{
                            key: 'toggle-focus-shortcut',
                            summary: 'Toggle Focus',
                            bindings: bindingsByKey['focus@nomon.local:toggle-focus-shortcut'],
                            defaultBindings: defaultsByKey['focus@nomon.local:toggle-focus-shortcut'],
                        }],
                    },
                    {
                        uuid: 'island@nomon.local',
                        displayName: 'Island',
                        schemaId: 'org.gnome.shell.extensions.nomon-island',
                        hasPrefs: true,
                        shortcuts: [{
                            key: 'toggle-shelf-shortcut',
                            summary: 'Toggle Shelf',
                            bindings: bindingsByKey['island@nomon.local:toggle-shelf-shortcut'],
                            defaultBindings: defaultsByKey['island@nomon.local:toggle-shelf-shortcut'],
                        }],
                    },
                ],
            }),
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._window = {
            showToast: msg => toasts.push(msg),
        };

        // Reassigning Focus resolves the conflict live
        const setRes = await app._handleSetShortcut({
            uuid: 'focus@nomon.local',
            schemaId: 'org.gnome.shell.extensions.nomon-focus',
            key: 'toggle-focus-shortcut',
            accelerator: '<Super><Alt>t',
            bindings: ['<Super><Alt>t'],
        });
        assertEqual(setRes.ok, true);
        assertEqual(setRes.overview.conflictCount, 0);

        // Resetting Focus brings the conflict back live
        const resetRes = await app._handleResetShortcut({
            uuid: 'focus@nomon.local',
            schemaId: 'org.gnome.shell.extensions.nomon-focus',
            key: 'toggle-focus-shortcut',
        });
        assertEqual(resetRes.ok, true);
        assertEqual(resetRes.overview.conflictCount, 1);

        // Failed write surfaces toast without throwing
        const failRes = await app._handleSetShortcut({
            uuid: 'bad@other.org',
            schemaId: 'org.gnome.shell.extensions.other',
            key: 'toggle-other-shortcut',
            bindings: ['<Super>x'],
        });
        assertEqual(failRes.ok, false);
        assert(toasts.some(t => t.includes('Failed to update shortcut')), 'failed shortcut write should show toast');

        app._onShutdown();
    });

    test('NomonManagerApp._handleResetExtensionSettings() requires confirmation, resets settings, toasts result, and refreshes', async () => {
        const toasts = [];
        const resetCalls = [];
        let confirmResult = false;
        let confirmCalls = 0;
        let refreshed = 0;
        let cacheCleared = 0;
        let serviceResult = {ok: true, uuid: 'clip@nomon.local', schemaId: 'org.gnome.shell.extensions.nomon-clip', resetCount: 5, failedKeys: 0};

        const mockSettingsBackup = {
            resetExtensionSettings: (uuid, schemaId) => {
                resetCalls.push({uuid, schemaId});
                return serviceResult;
            },
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._refresh = async () => {
            refreshed += 1;
        };
        const origClearCache = app._clearExtensionSettingsCache.bind(app);
        app._clearExtensionSettingsCache = () => {
            cacheCleared += 1;
            origClearCache();
        };
        app._window = {
            confirmResetExtensionSettings: async () => {
                confirmCalls += 1;
                return confirmResult;
            },
            withActionLoading: async (_key, fn) => fn(),
            showToast: msg => toasts.push(msg),
        };

        const ext = {
            uuid: 'clip@nomon.local',
            displayName: 'Clip',
            settingsSchema: 'org.gnome.shell.extensions.nomon-clip',
            installedOnDisk: true,
        };

        // 1. Cancelled confirmation performs no reset and no refresh
        confirmResult = false;
        await app._handleResetExtensionSettings(ext);
        assertEqual(confirmCalls, 1);
        assertEqual(resetCalls.length, 0);
        assertEqual(refreshed, 0);

        // 2. Confirmed reset invokes service, clears cache, toasts count, and refreshes
        confirmResult = true;
        await app._handleResetExtensionSettings(ext);
        assertEqual(confirmCalls, 2);
        assertEqual(resetCalls.length, 1);
        assertEqual(resetCalls[0].uuid, 'clip@nomon.local');
        assertEqual(resetCalls[0].schemaId, 'org.gnome.shell.extensions.nomon-clip');
        assertEqual(cacheCleared, 1);
        assertEqual(refreshed, 1);
        assert(
            toasts.some(t => t.includes('Reset 5 settings to defaults for Clip')),
            `expected success toast, got: ${JSON.stringify(toasts)}`
        );

        // 3. Service failure surfaces error toast without refreshing
        serviceResult = {ok: false, error: 'Unable to load local extension schema.'};
        await app._handleResetExtensionSettings(ext);
        assertEqual(refreshed, 1);
        assert(
            toasts.some(t => t.includes('Failed to reset settings for Clip')),
            `expected failure toast, got: ${JSON.stringify(toasts)}`
        );

        // 4. Non-Nomon schema rejected before confirmation dialog
        await app._handleResetExtensionSettings({
            uuid: 'clip@nomon.local',
            displayName: 'Clip',
            settingsSchema: 'org.gnome.desktop.interface',
            installedOnDisk: true,
        });
        assertEqual(confirmCalls, 3, 'invalid schema must not open confirmation dialog');
        assert(
            toasts.some(t => t.includes('no local Nomon schema found')),
            `expected schema rejection toast, got: ${JSON.stringify(toasts)}`
        );

        app._onShutdown();
    });

    test('Detail view and dialog source files wire Reset Settings to Defaults with a11y, destructive style, AlertDialog, and ResourceTracker', async () => {
        const detailSectionsSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'detailSections.js'])
        );
        const dialogsSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'dialogs.js'])
        );
        const managerWindowSrc = await readTextFile(
            GLib.build_filenamev([REPO_ROOT, 'tools', 'manager', 'ui', 'managerWindow.js'])
        );

        assert(detailSectionsSrc.includes("title: 'Reset Settings to Defaults'"), 'detailSections must render Reset Settings to Defaults row');
        assert(detailSectionsSrc.includes('destructive-action'), 'reset button must use destructive-action class');
        assert(detailSectionsSrc.includes('resolveResetSettingsAvailability'), 'detailSections must gate reset row on installed + local Nomon schema');
        assert(detailSectionsSrc.includes('Reset Settings to Defaults for ${displayName}'), 'reset button must update descriptive accessible label via setButtonAccessibleLabel');
        assert(dialogsSrc.includes('export function confirmResetExtensionSettingsDialog'), 'dialogs must export confirmResetExtensionSettingsDialog');
        assert(dialogsSrc.includes("dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE)"), 'reset confirmation dialog must style reset response as destructive');
        assert(dialogsSrc.includes("scope.connect(dialog, 'response'"), 'reset confirmation dialog must connect response signal via ResourceTracker scope');
        assert(managerWindowSrc.includes('confirmResetExtensionSettings('), 'managerWindow must expose confirmResetExtensionSettings');
        assert(managerWindowSrc.includes('onResetExtensionSettings'), 'managerWindow must dispatch onResetExtensionSettings callback');
    });

    test('SettingsBackupService.watchInstalledExtensionSettings() debounces GSettings changes, skips unreadable schemas, and cleans up on dispose', async () => {
        const handlersBySchema = new Map();
        const disconnected = [];
        let nextHandlerId = 1;

        const mockSettingsFor = schemaId => ({
            connect: (signal, cb) => {
                assertEqual(signal, 'changed');
                const id = nextHandlerId++;
                handlersBySchema.set(schemaId, {id, cb});
                return id;
            },
            disconnect: id => {
                disconnected.push({schemaId, id});
            },
        });

        const service = new SettingsBackupService({
            installBase: '/tmp/nomon-watch-test',
            loadSchemaFn: schemaId => {
                if (schemaId === 'org.gnome.shell.extensions.nomon-broken')
                    throw new Error('corrupted schema');
                if (schemaId === 'org.gnome.shell.extensions.nomon-missing')
                    return null;
                return {schema: {}, settings: mockSettingsFor(schemaId)};
            },
        });

        let changeNotifications = 0;
        const handle = service.watchInstalledExtensionSettings(
            [
                {uuid: 'island@nomon.local', installedOnDisk: true, settingsSchema: 'org.gnome.shell.extensions.nomon-island'},
                {uuid: 'broken@nomon.local', installedOnDisk: true, settingsSchema: 'org.gnome.shell.extensions.nomon-broken'},
                {uuid: 'missing@nomon.local', installedOnDisk: true, settingsSchema: 'org.gnome.shell.extensions.nomon-missing'},
                {uuid: 'notinstalled@nomon.local', installedOnDisk: false, settingsSchema: 'org.gnome.shell.extensions.nomon-notinstalled'},
            ],
            () => {
                changeNotifications += 1;
            },
            {debounceMs: 25}
        );

        assertEqual(handle.watchedCount, 1);
        assert(handlersBySchema.has('org.gnome.shell.extensions.nomon-island'), 'readable schema should be watched');

        // Rapid burst should debounce into a single notification
        const islandEntry = handlersBySchema.get('org.gnome.shell.extensions.nomon-island');
        islandEntry.cb();
        islandEntry.cb();
        islandEntry.cb();
        await sleep(60);
        assertEqual(changeNotifications, 1);

        // Disposing disconnects handler and cancels any pending debounce timer
        islandEntry.cb();
        handle.dispose();
        await sleep(60);
        assertEqual(changeNotifications, 1);
        assertEqual(disconnected.length, 1);
        assertEqual(disconnected[0].schemaId, 'org.gnome.shell.extensions.nomon-island');
    });

    test('NomonManagerWindow.showShortcutsDialog() reuses existing singleton handle and setShortcutsOverview() updates both hub and dialog', () => {
        const fakeWindow = Object.create(NomonManagerWindow.prototype);
        const hubUpdates = [];
        const dialogUpdates = [];
        let presentCalls = 0;

        fakeWindow._extensions = [{uuid: 'island@nomon.local'}];
        fakeWindow._shellConnected = true;
        fakeWindow._shortcutsHub = {update: ov => hubUpdates.push(ov)};
        fakeWindow._shortcutsDialog = {
            dialog: {present: () => { presentCalls += 1; }},
            update: (ov, opts) => dialogUpdates.push({ov, opts}),
            close: () => {},
        };

        const overviewA = {groups: [], conflicts: [], conflictCount: 0, totalShortcuts: 1};
        const returned = fakeWindow.showShortcutsDialog(overviewA);
        assertEqual(returned, fakeWindow._shortcutsDialog);
        assertEqual(dialogUpdates.length, 1);
        assertEqual(dialogUpdates[0].ov, overviewA);
        assertEqual(dialogUpdates[0].opts.shellConnected, true);
        assertEqual(presentCalls, 1);

        const overviewB = {groups: [], conflicts: [], conflictCount: 0, totalShortcuts: 2};
        fakeWindow.setShortcutsOverview(overviewB);
        assertEqual(hubUpdates.length, 1);
        assertEqual(hubUpdates[0], overviewB);
        assertEqual(dialogUpdates.length, 2);
        assertEqual(dialogUpdates[1].ov, overviewB);
    });

    test('NomonManagerApp live shortcuts watcher refreshes overview on GSettings change and disposes on close/shutdown', async () => {
        let watchCalls = 0;
        let disposeCalls = 0;
        let triggerWatchChange = null;
        let collectCalls = 0;
        const overviewUpdates = [];

        const mockSettingsBackup = {
            collectShortcutOverview: async () => {
                collectCalls += 1;
                return {
                    groups: [{id: 'manager', title: 'Nomon Manager', isManager: true, items: []}],
                    conflicts: [],
                    conflictCount: 0,
                    totalShortcuts: collectCalls,
                };
            },
            watchInstalledExtensionSettings: (_exts, onChanged) => {
                watchCalls += 1;
                triggerWatchChange = onChanged;
                return {
                    watchedCount: 1,
                    dispose: () => {
                        disposeCalls += 1;
                    },
                };
            },
        };

        const app = new NomonManagerApp(REPO_ROOT, {settingsBackup: mockSettingsBackup});
        app._window = {
            showShortcutsDialog: () => {},
            setShortcutsOverview: ov => overviewUpdates.push(ov),
        };

        await app._handleShowShortcuts();
        assertEqual(watchCalls, 1);
        assertEqual(collectCalls, 1);
        assertEqual(overviewUpdates.length, 1);

        // Simulated GSettings change triggers live overview refresh
        triggerWatchChange();
        await sleep(20);
        assertEqual(collectCalls, 2);
        assertEqual(overviewUpdates.length, 2);
        assertEqual(overviewUpdates[1].totalShortcuts, 2);

        // Closing dialog disposes watcher
        app._shortcutsDialogOpen = false;
        app._syncShortcutsWatcher();
        assertEqual(disposeCalls, 1);

        app._onShutdown();
    });

    test('SettingsBackupService exports, previews, and restores theme.json appearance via ThemeConfigService while preserving legacy v1 compatibility', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-appearance-backup-XXXXXX');
        const configDir = GLib.build_filenamev([tmpRoot, 'nomon']);
        const backupPath = GLib.build_filenamev([tmpRoot, 'appearance-backup.json']);
        const legacyPath = GLib.build_filenamev([tmpRoot, 'legacy-v1-backup.json']);
        const tracker = new ResourceTracker();

        const makeFakeGSettings = initial => ({
            settings_schema: {
                has_key: key => Object.prototype.hasOwnProperty.call(initial, key),
            },
            get_string: key => String(initial[key] ?? ''),
            get_boolean: key => Boolean(initial[key]),
            connect: () => 1,
            disconnect: () => {},
        });

        try {
            const themeService = new ThemeConfigService(tracker, {
                baseDir: configDir,
                interfaceSettings: makeFakeGSettings({'color-scheme': 'prefer-dark', 'accent-color': 'blue'}),
                a11ySettings: makeFakeGSettings({'high-contrast': false}),
                autoLoad: false,
                watchFile: false,
            });

            const exportedTheme = {
                ...DEFAULT_THEME_CONFIG,
                mode: THEME_MODES.LIGHT,
                surfacePreset: THEME_SURFACE_PRESETS.MIDNIGHT,
                accentMode: THEME_ACCENT_MODES.CUSTOM,
                customAccentHex: '#ff9f43',
                accentActiveControls: true,
            };
            await themeService.save(exportedTheme);

            const backupService = new SettingsBackupService({
                installBase: tmpRoot,
                loadSchemaFn: () => null,
                themeConfigService: themeService,
            });

            // 1. Export includes optional appearance payload from theme.json
            const exported = await backupService.exportToFile(backupPath, []);
            assertEqual(exported.payload.appearance.mode, THEME_MODES.LIGHT);
            assertEqual(exported.payload.appearance.surfacePreset, THEME_SURFACE_PRESETS.MIDNIGHT);
            assertEqual(exported.payload.appearance.customAccentHex, '#ff9f43');

            // 2. Mutate live theme.json and verify preview + restore through ThemeConfigService.save()
            await themeService.save({
                ...DEFAULT_THEME_CONFIG,
                mode: THEME_MODES.DARK,
                surfacePreset: THEME_SURFACE_PRESETS.OBSIDIAN,
            });

            const preview = await backupService.previewImportFromFile(backupPath, []);
            assertEqual(preview.ok, true);
            assertEqual(preview.plan.summary.appearanceChanged, true);
            assertEqual(preview.plan.appearanceUpdate.changed, true);
            assertEqual(preview.plan.appearanceUpdate.incoming.customAccentHex, '#ff9f43');

            const applied = await backupService.applyRestorePlan(preview.plan);
            assertEqual(applied.appearanceApplied, true);
            assertEqual(applied.themeApplied, true);
            assertEqual(applied.failedKeys, 0);

            const reloaded = await themeService.load();
            assertEqual(reloaded.mode, THEME_MODES.LIGHT);
            assertEqual(reloaded.surfacePreset, THEME_SURFACE_PRESETS.MIDNIGHT);
            assertEqual(reloaded.customAccentHex, '#ff9f43');

            // Verify ThemeConfigService.save() preserved 0700 dir and 0600 file permissions
            const dirInfo = await Gio.File.new_for_path(configDir).query_info_async(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            const fileInfo = await Gio.File.new_for_path(getThemeConfigPath(configDir)).query_info_async(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            assertEqual(dirInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700);
            assertEqual(fileInfo.get_attribute_uint32('unix::mode') & 0o777, 0o600);

            // 3. Legacy v1 backup without appearance/theme imports cleanly without modifying theme.json
            const legacyPayload = buildBackupPayload([], {exportedAt: '2026-01-01T00:00:00.000Z'});
            assertEqual(Object.prototype.hasOwnProperty.call(legacyPayload, 'appearance'), false);
            assertEqual(Object.prototype.hasOwnProperty.call(legacyPayload, 'theme'), false);
            const legacyFile = Gio.File.new_for_path(legacyPath);
            await new Promise((resolve, reject) => {
                legacyFile.replace_contents_bytes_async(
                    new GLib.Bytes(new TextEncoder().encode(serializeBackupPayload(legacyPayload))),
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

            const legacyPreview = await backupService.previewImportFromFile(legacyPath, []);
            assertEqual(legacyPreview.ok, true);
            assertEqual(legacyPreview.plan.appearanceUpdate, null);
            assertEqual(legacyPreview.plan.summary.appearanceChanged, false);

            const legacyApplied = await backupService.applyRestorePlan(legacyPreview.plan);
            assertEqual(legacyApplied.appearanceApplied, false);
            assertEqual(legacyApplied.failedKeys, 0);

            const unchangedTheme = await themeService.load();
            assertEqual(unchangedTheme.mode, THEME_MODES.LIGHT);
            assertEqual(unchangedTheme.customAccentHex, '#ff9f43');
        } finally {
            tracker.dispose();
            await execCommand(['rm', '-rf', tmpRoot]);
        }
    });
});
