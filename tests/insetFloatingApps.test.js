/**
 * tests/insetFloatingApps.test.js
 *
 * Unit and contract tests for persistent per-application floating/exclusion
 * rules in Nomon Inset (WM_CLASS extraction, pure matching/normalization/toggle
 * helpers, per-window temporary tiling overrides, GSettings schema, and
 * AutoTileService / prefs.js integration contracts).
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';

import {AUTO_TILE_KEYBINDING_KEYS} from '../extensions/inset/logic/bspLayout.js';
import {
    addFloatingAppClass,
    computeNextWindowFloatState,
    isWindowExcludedByClass,
    isWindowFloating,
    normalizeFloatingAppClasses,
    removeFloatingAppClass,
    resolveWindowClassName,
    toggleFloatingAppClass,
} from '../extensions/inset/logic/insetGeometry.js';
import {
    extractEligibilityInfo,
    extractWindowClassInfo,
} from '../extensions/inset/services/insetWindowUtils.js';

describe('Inset Floating Apps: WM_CLASS extraction & safety', () => {
    test('extractWindowClassInfo and extractEligibilityInfo safely read wmClass and wmClassInstance', () => {
        const normalWin = {
            get_window_type: () => 0,
            get_wm_class: () => 'org.example.Calculator',
            get_wm_class_instance: () => 'example-calc',
        };
        assertDeepEqual(extractWindowClassInfo(normalWin), {
            wmClass: 'org.example.Calculator',
            wmClassInstance: 'example-calc',
        });

        const eligibility = extractEligibilityInfo(normalWin);
        assertEqual(eligibility.wmClass, 'org.example.Calculator');
        assertEqual(eligibility.wmClassInstance, 'example-calc');
    });

    test('extractWindowClassInfo handles null, incomplete, non-string, and throwing window mocks', () => {
        assertDeepEqual(extractWindowClassInfo(null), {wmClass: '', wmClassInstance: ''});
        assertDeepEqual(extractWindowClassInfo(undefined), {wmClass: '', wmClassInstance: ''});
        assertDeepEqual(extractWindowClassInfo({}), {wmClass: '', wmClassInstance: ''});
        assertDeepEqual(extractWindowClassInfo({
            get_wm_class: () => null,
            get_wm_class_instance: () => 42,
        }), {wmClass: '', wmClassInstance: ''});
        assertDeepEqual(extractWindowClassInfo({
            get_wm_class: () => {
                throw new Error('disposed window');
            },
            get_wm_class_instance: () => {
                throw new Error('disposed window');
            },
        }), {wmClass: '', wmClassInstance: ''});
    });
});

describe('Inset Floating Apps: Pure matching, normalization & toggle logic', () => {
    test('normalizeFloatingAppClasses trims, removes empties/non-strings, and deduplicates case-insensitively', () => {
        assertDeepEqual(normalizeFloatingAppClasses(null), []);
        assertDeepEqual(normalizeFloatingAppClasses(undefined), []);
        assertDeepEqual(
            normalizeFloatingAppClasses([
                '  org.example.Calc  ',
                '',
                '   ',
                null,
                123,
                'ORG.EXAMPLE.CALC',
                'UtilityTool',
                'utilitytool',
                'AnotherApp',
            ]),
            ['org.example.Calc', 'UtilityTool', 'AnotherApp']
        );
    });

    test('resolveWindowClassName prefers wmClass and falls back to wmClassInstance', () => {
        assertEqual(
            resolveWindowClassName({wmClass: '  Org.Calc  ', wmClassInstance: 'calc'}),
            'Org.Calc'
        );
        assertEqual(
            resolveWindowClassName({wmClass: '   ', wmClassInstance: '  calc-instance  '}),
            'calc-instance'
        );
        assertEqual(resolveWindowClassName({wmClass: '', wmClassInstance: ''}), '');
        assertEqual(resolveWindowClassName(null), '');
        assertEqual(resolveWindowClassName('  DirectClass  '), 'DirectClass');
    });

    test('isWindowExcludedByClass matches wmClass and wmClassInstance case-insensitively', () => {
        const list = ['  org.example.Calculator ', '', 'PictureInPicture', null];

        assertEqual(
            isWindowExcludedByClass({wmClass: 'ORG.EXAMPLE.CALCULATOR', wmClassInstance: 'calc'}, list),
            true
        );
        assertEqual(
            isWindowExcludedByClass({wmClass: 'GenericHost', wmClassInstance: 'pictureinpicture'}, list),
            true
        );
        assertEqual(
            isWindowExcludedByClass({wmClass: 'org.example.Editor', wmClassInstance: 'editor'}, list),
            false
        );
        assertEqual(isWindowExcludedByClass({wmClass: '', wmClassInstance: ''}, list), false);
        assertEqual(isWindowExcludedByClass(null, list), false);
        assertEqual(isWindowExcludedByClass({wmClass: 'org.example.Calculator'}, []), false);
        assertEqual(isWindowExcludedByClass({wmClass: 'org.example.Calculator'}, null), false);
    });

    test('addFloatingAppClass and removeFloatingAppClass enforce trimming and case-insensitive uniqueness', () => {
        const added = addFloatingAppClass(['Alpha'], '  Beta  ');
        assertEqual(added.added, true);
        assertEqual(added.value, 'Beta');
        assertDeepEqual(added.classes, ['Alpha', 'Beta']);

        const dup = addFloatingAppClass(added.classes, 'beta');
        assertEqual(dup.added, false);
        assertEqual(dup.value, 'Beta');
        assertDeepEqual(dup.classes, ['Alpha', 'Beta']);

        const empty = addFloatingAppClass(added.classes, '   ');
        assertEqual(empty.added, false);
        assertEqual(empty.value, '');
        assertDeepEqual(empty.classes, ['Alpha', 'Beta']);

        const removed = removeFloatingAppClass(added.classes, 'ALPHA');
        assertEqual(removed.removed, true);
        assertDeepEqual(removed.classes, ['Beta']);

        const notFound = removeFloatingAppClass(removed.classes, 'Gamma');
        assertEqual(notFound.removed, false);
        assertDeepEqual(notFound.classes, ['Beta']);
    });

    test('toggleFloatingAppClass adds primary class, falls back to instance, and removes matched entries', () => {
        // Adds wmClass preferring over wmClassInstance
        const addRes = toggleFloatingAppClass([], {
            wmClass: 'org.example.Calc',
            wmClassInstance: 'calc-bin',
        });
        assertEqual(addRes.changed, true);
        assertEqual(addRes.excluded, true);
        assertEqual(addRes.className, 'org.example.Calc');
        assertDeepEqual(addRes.classes, ['org.example.Calc']);

        // Toggling again removes it case-insensitively
        const removeRes = toggleFloatingAppClass(addRes.classes, {
            wmClass: 'ORG.EXAMPLE.CALC',
            wmClassInstance: 'calc-bin',
        });
        assertEqual(removeRes.changed, true);
        assertEqual(removeRes.excluded, false);
        assertEqual(removeRes.className, 'org.example.Calc');
        assertDeepEqual(removeRes.classes, []);

        // Removing when list matched wmClassInstance removes the instance entry so window can tile
        const removeInstanceMatch = toggleFloatingAppClass(['calc-bin', 'OtherApp'], {
            wmClass: 'org.example.Calc',
            wmClassInstance: 'CALC-BIN',
        });
        assertEqual(removeInstanceMatch.changed, true);
        assertEqual(removeInstanceMatch.excluded, false);
        assertEqual(removeInstanceMatch.className, 'calc-bin');
        assertDeepEqual(removeInstanceMatch.classes, ['OtherApp']);

        // Falls back to wmClassInstance when wmClass is empty
        const fallbackAdd = toggleFloatingAppClass([], {
            wmClass: '',
            wmClassInstance: 'tool-window',
        });
        assertEqual(fallbackAdd.changed, true);
        assertEqual(fallbackAdd.excluded, true);
        assertEqual(fallbackAdd.className, 'tool-window');
        assertDeepEqual(fallbackAdd.classes, ['tool-window']);

        // Missing both wmClass and wmClassInstance is a safe no-op
        const missing = toggleFloatingAppClass(['KeepMe'], {wmClass: '', wmClassInstance: '   '});
        assertEqual(missing.changed, false);
        assertEqual(missing.className, '');
        assertDeepEqual(missing.classes, ['KeepMe']);
    });
});

describe('Inset Floating Apps: Per-window override & auto-tiling state transitions', () => {
    test('isWindowFloating and computeNextWindowFloatState handle normal and persistently excluded apps cleanly', () => {
        // Normal window: tiled -> manually floating -> tiled
        assertEqual(isWindowFloating({isManuallyFloating: false, isClassExcluded: false, isForcedTiled: false}), false);
        const normalFloat = computeNextWindowFloatState({
            isManuallyFloating: false,
            isClassExcluded: false,
            isForcedTiled: false,
        });
        assertDeepEqual(normalFloat, {isManuallyFloating: true, isForcedTiled: false, nowFloating: true});
        assertEqual(isWindowFloating({...normalFloat, isClassExcluded: false}), true);

        const normalTile = computeNextWindowFloatState({
            isManuallyFloating: true,
            isClassExcluded: false,
            isForcedTiled: false,
        });
        assertDeepEqual(normalTile, {isManuallyFloating: false, isForcedTiled: false, nowFloating: false});
        assertEqual(isWindowFloating({...normalTile, isClassExcluded: false}), false);

        // Persistently excluded app: floating by default -> temporarily forced tiled -> back to floating
        assertEqual(isWindowFloating({isManuallyFloating: false, isClassExcluded: true, isForcedTiled: false}), true);
        const tempTile = computeNextWindowFloatState({
            isManuallyFloating: false,
            isClassExcluded: true,
            isForcedTiled: false,
        });
        assertDeepEqual(tempTile, {isManuallyFloating: false, isForcedTiled: true, nowFloating: false});
        assertEqual(isWindowFloating({...tempTile, isClassExcluded: true}), false);

        const backToFloat = computeNextWindowFloatState({
            isManuallyFloating: false,
            isClassExcluded: true,
            isForcedTiled: true,
        });
        assertDeepEqual(backToFloat, {isManuallyFloating: false, isForcedTiled: false, nowFloating: true});
        assertEqual(isWindowFloating({...backToFloat, isClassExcluded: true}), true);
    });
});

describe('Inset Floating Apps: Schema, Service & Preferences wiring contracts', () => {
    test('GSettings schema defines floating-app-classes and toggle-floating-app with valid defaults', async () => {
        const schema = await readTextFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml');
        assert(
            /<key name="floating-app-classes" type="as">\s*<default>\[\]<\/default>/.test(schema),
            'Schema must define floating-app-classes (as) with empty array default'
        );
        assert(
            /<key name="toggle-floating-app" type="as">\s*<default>\['&lt;Super&gt;&lt;Shift&gt;c'\]<\/default>/.test(schema),
            'Schema must define toggle-floating-app (as) with conflict-free default shortcut'
        );
        assert(
            AUTO_TILE_KEYBINDING_KEYS.some(entry => entry.key === 'toggle-floating-app'),
            'AUTO_TILE_KEYBINDING_KEYS must export toggle-floating-app for keybinding registration and prefs'
        );
    });

    test('AutoTileService watches floating-app-classes via watchSettings, supports toggleFloatingAppFocused, and cleans up overrides', async () => {
        const src = await readTextFile('extensions/inset/services/autoTileService.js');
        assert(src.includes("import {watchSettings} from '../lib/shared/settings.js'"),
            'AutoTileService must import watchSettings from shared/settings.js');
        assert(src.includes("['floating-app-classes']"),
            'AutoTileService must watch floating-app-classes via watchSettings');
        assert(src.includes('this._forcedTiledWindowIds'),
            'AutoTileService must track per-window forced-tiled overrides for excluded apps');
        assert(src.includes('this._forcedTiledWindowIds.clear()'),
            'AutoTileService must clear _forcedTiledWindowIds on cleanup/sync');
        assert(src.includes('this._forcedTiledWindowIds.delete(id)'),
            'AutoTileService must clean up _forcedTiledWindowIds on window untrack');
        assert(src.includes('toggleFloatingAppFocused()'),
            'AutoTileService must implement toggleFloatingAppFocused()');
        assert(src.includes("case 'toggle-floating-app':"),
            'AutoTileService.handleAction must dispatch toggle-floating-app');
    });

    test('prefs.js exposes Floating Applications group with live GSettings sync, safe markup, and signal cleanup', async () => {
        const prefsSrc = await readTextFile('extensions/inset/prefs.js');
        assert(prefsSrc.includes("title: 'Floating Applications'"),
            'prefs.js must include Floating Applications preferences group');
        assert(prefsSrc.includes("settings.connect('changed::floating-app-classes'"),
            'prefs.js must live-sync rows on changed::floating-app-classes');
        assert(prefsSrc.includes('signalIds.push(settings.connect(\'changed::floating-app-classes\''),
            'prefs.js must track floating-app-classes signal ID for destroy cleanup');
        assert(prefsSrc.includes('addFloatingAppClass(') && prefsSrc.includes('removeFloatingAppClass('),
            'prefs.js must reuse pure floating app list helpers from logic/insetGeometry.js');
        assert(prefsSrc.includes('Gtk.AccessibleProperty.LABEL'),
            'prefs.js must set accessible labels on floating app icon buttons');
        assert(
            /new Adw\.ActionRow\(\{\s*use_markup:\s*false\s*\}\);\s*row\.set_title\(className\);/.test(prefsSrc),
            'prefs.js must construct dynamic Adw.ActionRow with {use_markup: false} before calling row.set_title(className)'
        );
        assert(
            /new Adw\.Toast\(\{\s*use_markup:\s*false\s*\}\);\s*toast\.set_title\(/.test(prefsSrc),
            'prefs.js must construct Adw.Toast with {use_markup: false} before calling toast.set_title(...)'
        );
    });
});
