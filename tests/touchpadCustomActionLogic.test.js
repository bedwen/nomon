/**
 * tests/touchpadCustomActionLogic.test.js
 *
 * Unit and DI tests for Touchpad custom keyboard shortcut (`key:`) and safe
 * command (`cmd:`) actions.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {
    ActionRegistry,
    resolveActionMetadata,
} from '../extensions/touchpad/logic/actionRegistryLogic.js';
import {getGridActionSpec} from '../extensions/touchpad/logic/activationLogic.js';
import {
    MAX_COMMAND_ACTION_LENGTH,
    MAX_KEY_ACTION_LENGTH,
    buildKeyChordSequence,
    escapePangoMarkup,
    formatCustomActionLabel,
    parseCommandAction,
    parseKeyAction,
} from '../extensions/touchpad/logic/customActionLogic.js';
import {parseAppProfiles} from '../extensions/touchpad/logic/touchpadProfileLogic.js';
import {createCustomActions} from '../extensions/touchpad/services/actions/customActions.js';

describe('touchpad customActionLogic', () => {
    test('parseKeyAction parses angle-bracketed chord syntax and normalizes modifiers', () => {
        const parsed = parseKeyAction('key:<Shift+Control+t>');
        assertEqual(parsed.ok, true);
        assertDeepEqual(parsed.modifiers, ['Ctrl', 'Shift']);
        assertEqual(parsed.key, 'T');
        assertDeepEqual(parsed.modifierKeycodes, [29, 42]);
        assertEqual(parsed.keycode, 20);
        assertEqual(parsed.normalized, 'key:<Ctrl+Shift+T>');
    });

    test('parseKeyAction parses GTK accelerator syntax', () => {
        const parsed = parseKeyAction('key:<Primary><Alt>Left');
        assertEqual(parsed.ok, true);
        assertDeepEqual(parsed.modifiers, ['Ctrl', 'Alt']);
        assertEqual(parsed.key, 'Left');
        assertDeepEqual(parsed.modifierKeycodes, [29, 56]);
        assertEqual(parsed.keycode, 105);
        assertEqual(parsed.normalized, 'key:<Ctrl+Alt+Left>');
    });

    test('parseKeyAction parses bare plus syntax and standalone function keys', () => {
        const chord = parseKeyAction('key:super+space');
        assertEqual(chord.ok, true);
        assertEqual(chord.normalized, 'key:<Super+Space>');
        assertEqual(chord.keycode, 57);

        const fnKey = parseKeyAction('key:f5');
        assertEqual(fnKey.ok, true);
        assertDeepEqual(fnKey.modifiers, []);
        assertEqual(fnKey.key, 'F5');
        assertEqual(fnKey.keycode, 63);
    });

    test('parseKeyAction rejects invalid, modifier-only, control-char, and oversized chords', () => {
        assertEqual(parseKeyAction('cmd:echo hi').ok, false);
        assertEqual(parseKeyAction('key:').ok, false);
        assertEqual(parseKeyAction('key:<Ctrl>').ok, false);
        assertEqual(parseKeyAction('key:<Ctrl+Shift>').ok, false);
        assertEqual(parseKeyAction('key:<Unknown+t>').ok, false);
        assertEqual(parseKeyAction('key:<Ctrl+BogusKey>').ok, false);
        assertEqual(parseKeyAction('key:<Ctrl+t>\n').ok, false);
        assertEqual(parseKeyAction(`key:${'a'.repeat(MAX_KEY_ACTION_LENGTH)}`).ok, false);
    });

    test('buildKeyChordSequence presses modifiers in order and releases in reverse', () => {
        const parsed = parseKeyAction('key:<Ctrl+Shift+T>');
        const seq = buildKeyChordSequence(parsed, 1000, 5000);
        assertDeepEqual(seq, [
            {timeUs: 1000, keycode: 29, pressed: true},
            {timeUs: 6000, keycode: 42, pressed: true},
            {timeUs: 11000, keycode: 20, pressed: true},
            {timeUs: 16000, keycode: 20, pressed: false},
            {timeUs: 21000, keycode: 42, pressed: false},
            {timeUs: 26000, keycode: 29, pressed: false},
        ]);
    });

    test('parseCommandAction validates payloads and rejects control chars or oversized strings', () => {
        const valid = parseCommandAction('cmd:  /usr/bin/notify-send "Hello"  ');
        assertEqual(valid.ok, true);
        assertEqual(valid.command, '/usr/bin/notify-send "Hello"');

        assertEqual(parseCommandAction('key:<Ctrl+T>').ok, false);
        assertEqual(parseCommandAction('cmd:').ok, false);
        assertEqual(parseCommandAction('cmd:   ').ok, false);
        assertEqual(parseCommandAction('cmd:echo\nhi').ok, false);
        assertEqual(parseCommandAction('cmd:echo\x00hi').ok, false);
        assertEqual(parseCommandAction(`cmd:${'x'.repeat(MAX_COMMAND_ACTION_LENGTH)}`).ok, false);
    });

    test('formatCustomActionLabel Pango-escapes and caps lengths', () => {
        assertEqual(escapePangoMarkup('<a&b>"\''), '&lt;a&amp;b&gt;&quot;&apos;');

        const cmdLabel = formatCustomActionLabel('cmd:my-tool --flag <a&b> --very-long-argument-name', {
            maxLength: 18,
            shortMaxLength: 6,
        });
        assert(cmdLabel.label.endsWith('…'));
        assert(!cmdLabel.label.includes('<a'));
        assert(cmdLabel.shortLabel.length <= 6);

        const keyLabel = formatCustomActionLabel('key:<Ctrl+Shift+T>');
        assertEqual(keyLabel.label, 'Ctrl+Shift+T');
        assertEqual(keyLabel.shortLabel, 'T');
    });

    test('resolveActionMetadata and getGridActionSpec recognize app:, key:, and cmd:', () => {
        const keyMeta = resolveActionMetadata('key:<Ctrl+Shift+T>');
        assertEqual(keyMeta.category, 'key');
        assertEqual(keyMeta.iconName, 'input-keyboard-symbolic');

        const cmdMeta = resolveActionMetadata('cmd:/usr/bin/true');
        assertEqual(cmdMeta.category, 'cmd');
        assertEqual(cmdMeta.iconName, 'utilities-terminal-symbolic');

        const appMeta = resolveActionMetadata('app:org.example.Notes.desktop');
        assertEqual(appMeta.category, 'app');
        assertEqual(appMeta.shortLabel, 'Notes');

        assertEqual(resolveActionMetadata('volume-mute'), null);

        const gridKey = getGridActionSpec('key:<Ctrl+T>');
        assertEqual(gridKey.iconName, 'input-keyboard-symbolic');
        assertEqual(gridKey.label, 'Ctrl+T');

        const gridCmd = getGridActionSpec('cmd:true');
        assertEqual(gridCmd.iconName, 'utilities-terminal-symbolic');
        assertEqual(gridCmd.shortLabel, 'true');
    });

    test('per-app profile parser preserves valid key: and cmd: grid overrides and drops invalid ones', () => {
        const json = JSON.stringify([{
            id: 'dev',
            name: 'Dev',
            matchClasses: ['editor'],
            gridOverrides: {
                0: 'key:<Ctrl+Shift+T>',
                1: 'cmd:echo ready',
                2: 'key:<BadMod+z>',
                3: 'cmd:   ',
            },
        }]);
        const profiles = parseAppProfiles(json);
        assertEqual(profiles.length, 1);
        assertEqual(profiles[0].gridOverrides['0'], 'key:<Ctrl+Shift+T>');
        assertEqual(profiles[0].gridOverrides['1'], 'cmd:echo ready');
        assertEqual(profiles[0].gridOverrides['2'], undefined);
        assertEqual(profiles[0].gridOverrides['3'], undefined);
    });

    test('createCustomActions dispatches key: chords and spawns cmd: argv arrays via ActionRegistry', () => {
        const dispatched = [];
        const spawned = [];
        const registry = new ActionRegistry();
        registry.register(createCustomActions({
            onDispatchKeyChord: seq => {
                dispatched.push(seq);
                return true;
            },
            spawnCommand: argv => {
                spawned.push(argv);
            },
            nowUs: () => 500,
        }));

        const keyRes = registry.executeTile('key:<Ctrl+T>');
        assertEqual(keyRes.valueText, 'Shortcut');
        assertEqual(dispatched.length, 1);
        assertDeepEqual(dispatched[0], [
            {timeUs: 500, keycode: 29, pressed: true},
            {timeUs: 5500, keycode: 20, pressed: true},
            {timeUs: 10500, keycode: 20, pressed: false},
            {timeUs: 15500, keycode: 29, pressed: false},
        ]);

        const cmdRes = registry.executeTile('cmd:notify-send "hello world"');
        assertEqual(cmdRes.valueText, 'Run');
        assertEqual(spawned.length, 1);
        assertDeepEqual(spawned[0], ['notify-send', 'hello world']);

        const state = registry.getActionState('key:<Ctrl+T>');
        assertEqual(state.label, 'Ctrl+T');
        assertEqual(state.iconName, 'input-keyboard-symbolic');

        assertEqual(registry.executeTile('key:<Invalid+x>'), null);
        assertEqual(registry.executeTile('cmd:   '), null);
        registry.dispose();
    });

    test('createCustomActions.getState caches resolveActionMetadata once per key:/cmd: actionId, bounds cache, and clears on dispose', () => {
        const parseCounts = new Map();
        const countingResolve = actionId => {
            parseCounts.set(actionId, (parseCounts.get(actionId) ?? 0) + 1);
            return resolveActionMetadata(actionId);
        };

        const handler = createCustomActions({
            resolveMetadata: countingResolve,
            maxCacheEntries: 3,
        });

        const keyId = 'key:<Ctrl+Shift+T>';
        const cmdId = 'cmd:/usr/bin/true';

        // Repeated calls for the same key: and cmd: IDs only parse metadata once
        const firstKey = handler.getState(keyId);
        const secondKey = handler.getState(keyId);
        const thirdKey = handler.getState(keyId);
        assertEqual(firstKey, secondKey);
        assertEqual(secondKey, thirdKey);
        assertEqual(firstKey.label, 'Ctrl+Shift+T');
        assertEqual(firstKey.iconName, 'input-keyboard-symbolic');
        assertEqual(parseCounts.get(keyId), 1, 'key: metadata must be parsed only on first getState() call');

        const firstCmd = handler.getState(cmdId);
        const secondCmd = handler.getState(cmdId);
        assertEqual(firstCmd, secondCmd);
        assertEqual(firstCmd.iconName, 'utilities-terminal-symbolic');
        assertEqual(parseCounts.get(cmdId), 1, 'cmd: metadata must be parsed only on first getState() call');

        // Filling beyond maxCacheEntries (3) evicts the oldest entry (keyId)
        handler.getState('key:<Alt+F4>');
        handler.getState('cmd:echo hello');
        assertEqual(parseCounts.get(keyId), 1);
        handler.getState(keyId);
        assertEqual(parseCounts.get(keyId), 2, 'Evicted entry must re-parse after exceeding bounded cache limit');

        // dispose() clears caches and releases resolver safely
        handler.dispose();
        assertEqual(handler.getState(cmdId), null);
    });
});
