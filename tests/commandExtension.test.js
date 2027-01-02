/**
 * tests/commandExtension.test.js
 *
 * Comprehensive GJS unit and architectural contract tests for Nomon Command
 * (`extensions/command/`, UUID `command@nomon.local`) and the local-session
 * D-Bus history search / entry activation extension on `org.nomon.Clip`.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {
    ClipDbusService,
    clampClipSearchLimit,
    projectClipDbusEntry,
    sanitizeClipSearchQuery,
} from '../extensions/clip/services/clipDbusService.js';
import {
    evaluateExpression,
    formatCalculatorNumber,
    looksLikeMathExpression,
} from '../extensions/command/logic/calculatorLogic.js';
import {
    DEFAULT_COMMAND_SHORTCUT,
    PALETTE_EDGE_PADDING,
    PALETTE_MAX_SCROLL_HEIGHT,
    PALETTE_MIN_SCROLL_HEIGHT,
    computeCommandPaletteLayout,
    evaluateCommandShortcutBindings,
    launchShellApp,
} from '../extensions/command/logic/commandPaletteLogic.js';
import {
    COMMAND_CATEGORIES,
    fuzzyMatchScore,
    getCategoryLabel,
    parseCommandQuery,
    resolveCommandEmptyState,
    scoreCandidateFields,
} from '../extensions/command/logic/commandQueryLogic.js';
import {
    computeCommandRowReconciliationPlan,
    computeCommandRowSignature,
    shouldResetCommandScroll,
} from '../extensions/command/logic/commandRowReconciler.js';
import {
    ProviderRegistry,
    clampMaxResults,
    normalizeExecutionResult,
    rankAndDeduplicateResults,
} from '../extensions/command/logic/providerRegistryLogic.js';
import {
    SUPPORTED_DIMENSIONS,
    convertUnits,
    parseAndConvertUnits,
    resolveUnit,
} from '../extensions/command/logic/unitConverterLogic.js';
import {createCommandProviderRegistry} from '../extensions/command/services/commandProviderFactory.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    animatePopupClose,
    clampRectToWorkArea,
} from '../shared/popupModal.js';
import {findShortcutConflicts} from '../shared/shortcutConflictLogic.js';
import {buildExtensionThemeOverrideCss} from '../shared/shellThemeCssLogic.js';
import {resolveEffectiveTheme} from '../shared/themeLogic.js';
import {EXTENSION_PRESETS} from '../tools/manager/logic/extensionModel.js';
import {
    SYNERGY_BRIDGES,
    resolveSynergyBridgeStates,
} from '../tools/manager/logic/synergyModel.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {
    buildExtensionSettingsPage,
    hasEmbeddedSettingsPage,
} from '../tools/manager/ui/settings/index.js';
import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    test,
} from './harness.js';

const ROOT_DIR = GLib.get_current_dir();
const decoder = new TextDecoder('utf-8');

function readRepoFile(relPath) {
    const absPath = GLib.build_filenamev([ROOT_DIR, relPath]);
    const file = Gio.File.new_for_path(absPath);
    const [, bytes] = file.load_contents(null);
    return decoder.decode(bytes);
}

function createMockInvocation(sender = ':1.100') {
    let reply = null;
    return {
        get_sender: () => sender,
        return_value: variant => {
            reply = variant;
        },
        getReply: () => reply,
    };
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
        settings_schema: {
            has_key: key => store.has(key),
        },
        get_boolean: key => Boolean(store.get(key)),
        get_int: key => Number(store.get(key) ?? 0),
        get_string: key => String(store.get(key) ?? ''),
        get_strv: key => {
            const v = store.get(key);
            return Array.isArray(v) ? [...v] : [];
        },
        set_boolean: (key, val) => {
            store.set(key, Boolean(val));
            emit(key);
        },
        set_int: (key, val) => {
            store.set(key, Number(val));
            emit(key);
        },
        set_string: (key, val) => {
            store.set(key, String(val));
            emit(key);
        },
        set_strv: (key, val) => {
            store.set(key, Array.isArray(val) ? [...val] : []);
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
        listenerCount: () => listeners.size,
    };
}

function ensureAdwDisplayReady() {
    try {
        if (!Gtk.init_check() || !Gdk.Display.get_default())
            return false;
        if (typeof Adw.init === 'function')
            Adw.init();
        return true;
    } catch {
        return false;
    }
}

describe('Nomon Command — Query Parsing & Fuzzy Matching (commandQueryLogic.js)', () => {
    test('parseCommandQuery parses category prefixes and trims terms cleanly', () => {
        const empty = parseCommandQuery('   ');
        assertEqual(empty.isEmpty, true);
        assertEqual(empty.category, null);
        assertEqual(empty.term, '');

        const calc = parseCommandQuery('= 12 * 8');
        assertEqual(calc.category, COMMAND_CATEGORIES.CALCULATOR);
        assertEqual(calc.prefix, '=');
        assertEqual(calc.term, '12 * 8');

        const win = parseCommandQuery('w: terminal');
        assertEqual(win.category, COMMAND_CATEGORIES.WINDOWS);
        assertEqual(win.prefix, 'w:');
        assertEqual(win.term, 'terminal');

        const clip = parseCommandQuery('CLIP: invoice');
        assertEqual(clip.category, COMMAND_CATEGORIES.CLIP);
        assertEqual(clip.term, 'invoice');

        const shelf = parseCommandQuery('sh: notes');
        assertEqual(shelf.category, COMMAND_CATEGORIES.SHELF);
        assertEqual(shelf.term, 'notes');

        const focus = parseCommandQuery('f: 45 deep work');
        assertEqual(focus.category, COMMAND_CATEGORIES.FOCUS);
        assertEqual(focus.term, '45 deep work');

        const file = parseCommandQuery('fl: /tmp/report.pdf');
        assertEqual(file.category, COMMAND_CATEGORIES.FILE);
        assertEqual(file.term, '/tmp/report.pdf');

        const unknownPrefix = parseCommandQuery('http://localhost:8080');
        assertEqual(unknownPrefix.category, null);
        assertEqual(unknownPrefix.term, 'http://localhost:8080');
    });

    test('fuzzyMatchScore ranks exact > prefix > word-boundary substring > subsequence and rejects non-matches', () => {
        const exact = fuzzyMatchScore('files', 'Files');
        const prefix = fuzzyMatchScore('files', 'Files Manager');
        const boundary = fuzzyMatchScore('files', 'System Files');
        const subseq = fuzzyMatchScore('fls', 'Files');
        const miss = fuzzyMatchScore('xyz', 'Files');

        assert(exact !== null, 'exact match expected');
        assert(prefix !== null, 'prefix match expected');
        assert(boundary !== null, 'boundary substring expected');
        assert(subseq !== null, 'subsequence match expected');
        assertEqual(miss, null);

        assert(exact.score > prefix.score, 'exact should outrank prefix');
        assert(prefix.score > boundary.score, 'prefix should outrank boundary substring');
        assert(boundary.score > subseq.score, 'boundary substring should outrank scattered subsequence');
        assertDeepEqual(subseq.indices, [0, 2, 4]);
    });

    test('scoreCandidateFields weights title above subtitle and keywords', () => {
        const titleHit = scoreCandidateFields('lock', {
            title: 'Lock Screen',
            subtitle: 'Session action',
        });
        const subHit = scoreCandidateFields('lock', {
            title: 'Session Action',
            subtitle: 'Lock Screen',
        });
        const kwHit = scoreCandidateFields('screensaver', {
            title: 'Lock Screen',
            keywords: ['screensaver'],
        });

        assert(titleHit !== null && subHit !== null && kwHit !== null);
        assert(titleHit > subHit, 'title match must outrank subtitle match');
        assertEqual(getCategoryLabel(COMMAND_CATEGORIES.CALCULATOR), 'Calculator');
        assertEqual(getCategoryLabel('unknown'), 'Action');
    });

    test('resolveCommandEmptyState provides contextual usage hints and disabled provider/companion explanations', () => {
        const idle = resolveCommandEmptyState('');
        assertEqual(idle.kind, 'idle');
        assertEqual(idle.title, 'Nomon Command');

        const activeAll = Object.values(COMMAND_CATEGORIES);

        const calcHint = resolveCommandEmptyState('=', {activeCategories: activeAll});
        assertEqual(calcHint.kind, 'hint');
        assert(calcHint.subtitle.includes('='), 'Calculator empty hint should include example with =');

        const unitHint = resolveCommandEmptyState('u:', {activeCategories: activeAll});
        assertEqual(unitHint.kind, 'hint');
        assert(unitHint.subtitle.includes('u:'), 'Units empty hint should include example with u:');

        const fileHint = resolveCommandEmptyState('fl:', {activeCategories: activeAll});
        assertEqual(fileHint.kind, 'hint');
        assert(fileHint.subtitle.includes('fl:'), 'File empty hint should include example with fl:');

        const disabledBuiltIn = resolveCommandEmptyState('= 2+2', {
            activeCategories: [COMMAND_CATEGORIES.APPS, COMMAND_CATEGORIES.WINDOWS],
        });
        assertEqual(disabledBuiltIn.kind, 'disabled');
        assert(disabledBuiltIn.title.toLowerCase().includes('disabled'), 'Disabled built-in provider should state disabled');

        const disabledCompanion = resolveCommandEmptyState('c: invoice', {
            activeCategories: [COMMAND_CATEGORIES.APPS, COMMAND_CATEGORIES.CALCULATOR],
        });
        assertEqual(disabledCompanion.kind, 'disabled');
        assert(disabledCompanion.title.includes('Nomon Clip'), 'Unavailable companion should identify Nomon Clip');

        const noMatches = resolveCommandEmptyState('nonexistent-xyz', {activeCategories: activeAll});
        assertEqual(noMatches.kind, 'empty');
        assert(noMatches.title.includes('nonexistent-xyz'), 'Generic no-matches should quote user query');
    });
});

describe('Nomon Command — Safe Recursive-Descent Calculator (calculatorLogic.js)', () => {
    test('evaluates precedence, parentheses, unary operators, decimals, and exponentiation', () => {
        assertEqual(evaluateExpression('2 + 3 * 4').formatted, '14');
        assertEqual(evaluateExpression('(2 + 3) * 4').formatted, '20');
        assertEqual(evaluateExpression('-5 + 12').formatted, '7');
        assertEqual(evaluateExpression('--4 * 2.5').formatted, '10');
        assertEqual(evaluateExpression('2 ^ 3 ^ 2').formatted, '512');
        assertEqual(evaluateExpression('0.1 + 0.2').formatted, '0.3');
        assertEqual(evaluateExpression('128 * 1.18').formatted, '151.04');
        assertEqual(evaluateExpression('17 % 5').formatted, '2');
        assertEqual(evaluateExpression('10 × 6 ÷ 3 − 2').formatted, '18');
    });

    test('supports percentage calculations, math functions, and constants', () => {
        assertEqual(evaluateExpression('50%').formatted, '0.5');
        assertEqual(evaluateExpression('200 + 15%').formatted, '230');
        assertEqual(evaluateExpression('200 - 10%').formatted, '180');
        assertEqual(evaluateExpression('15% of 200').formatted, '30');
        assertEqual(evaluateExpression('sqrt(144) + abs(-8)').formatted, '20');
        assertEqual(evaluateExpression('round(3.14159, 2)').formatted, '3.14');
        assertEqual(evaluateExpression('min(9, 4, 7) + max(2, 5)').formatted, '9');
        assertEqual(evaluateExpression('pow(2, 10)').formatted, '1024');
        assertEqual(evaluateExpression('log(1000)').formatted, '3');
        assert(Math.abs(evaluateExpression('cos(0) + sin(0)').value - 1) < 1e-12);
        assert(Math.abs(evaluateExpression('pi', {explicit: true}).value - Math.PI) < 1e-12);
    });

    test('rejects division by zero, malformed syntax, deep nesting, and non-math plain words', () => {
        assertEqual(looksLikeMathExpression('42'), false);
        assertEqual(looksLikeMathExpression('terminal'), false);
        assertEqual(evaluateExpression('terminal').ok, false);
        assertEqual(evaluateExpression('10 / 0').ok, false);
        assertEqual(evaluateExpression('10 % 0').ok, false);
        assertEqual(evaluateExpression('sqrt(-4)').ok, false);
        assertEqual(evaluateExpression('log(0)').ok, false);
        assertEqual(evaluateExpression('(1 + 2').ok, false);
        assertEqual(evaluateExpression('1 + 2)').ok, false);
        assertEqual(evaluateExpression('unknownFn(5)').ok, false);
        assertEqual(evaluateExpression('1; process.exit(1)').ok, false);
        assertEqual(evaluateExpression('('.repeat(60) + '1' + ')'.repeat(60)).ok, false);
        assertEqual(formatCalculatorNumber(-0), '0');
    });
});

describe('Nomon Command — Offline Universal Unit Converter (unitConverterLogic.js)', () => {
    test('supports strictly the 5 universal neutral dimensions with zero currencies', () => {
        assertDeepEqual(SUPPORTED_DIMENSIONS, ['length', 'mass', 'temperature', 'data', 'time']);
        assertEqual(resolveUnit('usd'), null);
        assertEqual(resolveUnit('eur'), null);
        assertEqual(resolveUnit('gbp'), null);
        assertEqual(resolveUnit('jpy'), null);
        assertEqual(parseAndConvertUnits('100 usd to eur').ok, false);
    });

    test('converts length, mass, temperature, data size (SI & IEC), and time accurately', () => {
        const kmToMi = parseAndConvertUnits('42 km to mi');
        assertEqual(kmToMi.ok, true);
        assertEqual(kmToMi.dimension, 'length');
        assert(Math.abs(kmToMi.value - 26.09759) < 0.001, `Unexpected km->mi: ${kmToMi.value}`);

        const cToF = parseAndConvertUnits('21 c to f');
        assertEqual(cToF.ok, true);
        assertEqual(cToF.dimension, 'temperature');
        assert(Math.abs(cToF.value - 69.8) < 1e-6);

        const cToK = parseAndConvertUnits('0°C -> K');
        assertEqual(cToK.ok, true);
        assert(Math.abs(cToK.value - 273.15) < 1e-6);

        const kgToLb = parseAndConvertUnits('10 kg in lb');
        assertEqual(kgToLb.ok, true);
        assertEqual(kgToLb.dimension, 'mass');
        assert(Math.abs(kgToLb.value - 22.046226) < 0.001);

        const mibToGib = parseAndConvertUnits('1024 mib to gib');
        assertEqual(mibToGib.ok, true);
        assertEqual(mibToGib.dimension, 'data');
        assertEqual(mibToGib.formattedDisplay, '1 GiB');

        const gbToMb = parseAndConvertUnits('2.5 gb as mb');
        assertEqual(gbToMb.ok, true);
        assertEqual(gbToMb.formattedDisplay, '2500 MB');

        const hrToSec = parseAndConvertUnits('1.5 hours to sec');
        assertEqual(hrToSec.ok, true);
        assertEqual(hrToSec.dimension, 'time');
        assertEqual(hrToSec.formattedDisplay, '5400 s');

        const nmiToKm = parseAndConvertUnits('10 nautical-mile to km');
        assertEqual(nmiToKm.ok, true);
        assertEqual(nmiToKm.dimension, 'length');
        assertEqual(nmiToKm.formattedDisplay, '18.52 km');
    });

    test('rejects mismatched dimensions and invalid inputs cleanly', () => {
        assertEqual(convertUnits(10, 'km', 'kg').ok, false);
        assertEqual(convertUnits(10, 'c', 's').ok, false);
        assertEqual(convertUnits(NaN, 'm', 'km').ok, false);
        assertEqual(parseAndConvertUnits('not a conversion').ok, false);
    });
});

describe('Nomon Command — Modular Provider Registry (providerRegistryLogic.js)', () => {
    test('ranks, deduplicates, isolates provider errors, and respects category prefix + maxResults', async () => {
        const registry = new ProviderRegistry();
        registry
            .register({
                id: 'apps',
                category: COMMAND_CATEGORIES.APPS,
                priority: 50,
                query: () => [
                    {id: 'shared-id', title: 'Low Score', score: 100},
                    {id: 'app-1', title: 'Files', score: 500},
                ],
            })
            .register({
                id: 'windows',
                category: COMMAND_CATEGORIES.WINDOWS,
                priority: 100,
                query: async () => [
                    {id: 'shared-id', title: 'High Score', score: 400},
                    {id: 'win-1', title: 'Terminal', score: 450},
                ],
            })
            .register({
                id: 'broken',
                category: COMMAND_CATEGORIES.SYSTEM,
                priority: 500,
                query: () => {
                    throw new Error('Simulated provider crash');
                },
            })
            .register({
                id: 'disabled',
                category: COMMAND_CATEGORIES.CLIP,
                isEnabled: () => false,
                query: () => [{id: 'clip-1', title: 'Hidden', score: 9999}],
            });

        const all = await registry.query('term', {maxResults: 2});
        assertEqual(all.results.length, 2);
        assertEqual(all.results[0].id, 'app-1'); // 500 + 50 = 550 vs win-1 450 + 100 = 550 (Files < Terminal alphabetically)
        assertEqual(all.results[1].id, 'win-1');

        const full = await registry.query('term', {maxResults: 10});
        assertEqual(full.results.length, 3);
        const deduped = full.results.find(r => r.id === 'shared-id');
        assertEqual(deduped.title, 'High Score');
        assertEqual(full.results.some(r => r.id === 'clip-1'), false);

        const onlyWindows = await registry.query('w: term', {maxResults: 10});
        assertEqual(onlyWindows.parsed.category, COMMAND_CATEGORIES.WINDOWS);
        assertEqual(onlyWindows.results.every(r => r.category === COMMAND_CATEGORIES.WINDOWS), true);

        assertEqual(clampMaxResults(0), 1);
        assertEqual(clampMaxResults(999), 30);
        assertEqual(rankAndDeduplicateResults([], 5).length, 0);
        assertThrows(() => registry.register({id: '', category: 'apps', query: () => []}), 'non-empty string');
    });

    test('createCommandProviderRegistry wires built-in and companion providers cleanly', async () => {
        const copied = [];
        const executed = [];
        const settings = createMockGSettings({
            'enable-calculator': true,
            'enable-units': true,
            'enable-windows': true,
            'enable-apps': true,
            'enable-system-actions': true,
        });
        const registry = createCommandProviderRegistry({
            settings,
            appWindowService: {
                copyText: text => copied.push(text),
                getOpenWindows: () => [{id: 1, title: 'Terminal', appName: 'Console', workspaceIndex: 1, app: null, window: 'w1'}],
                activateWindow: win => executed.push(`win:${win}`),
                getInstalledApps: async () => [{id: 'files', name: 'Files', description: 'Browse files', keywords: [], app: 'a1'}],
                launchApp: app => executed.push(`app:${app}`),
            },
            systemActionsService: {
                getSystemActions: () => [{
                    id: 'sys:lock',
                    title: 'Lock Screen',
                    subtitle: 'Lock session',
                    iconName: 'system-lock-screen-symbolic',
                    keywords: ['lock'],
                    run: () => executed.push('sys:lock'),
                }],
            },
            companions: {
                isFocusAvailable: () => true,
                focusStartWithDuration: (mins, tag) => executed.push(`focus:${mins}:${tag}`),
                focusStart: () => executed.push('focus:start'),
                focusToggle: () => executed.push('focus:toggle'),
                focusStop: () => executed.push('focus:stop'),
                focusSkip: () => executed.push('focus:skip'),
                isShelfAvailable: () => false,
                isClipAvailable: () => false,
                isFileAvailable: () => true,
                fileOpenForUris: uris => executed.push(`file:${uris.join(',')}`),
            },
            normalizeFileUri: raw => (raw.startsWith('/') ? `file://${raw}` : null),
        });

        const calcRes = await registry.query('= 6 * 7', {maxResults: 5});
        assertEqual(calcRes.results.length, 1);
        assertEqual(calcRes.results[0].title, '= 42');
        await calcRes.results[0].execute();
        assertDeepEqual(copied, ['42']);

        const unitRes = await registry.query('1024 mib to gib', {maxResults: 5});
        assertEqual(unitRes.results.some(r => r.title === '1 GiB'), true);

        const focusRes = await registry.query('f: 25 Deep Work', {maxResults: 5});
        assertEqual(focusRes.results[0].id, 'focus:start:25:Deep Work');
        await focusRes.results[0].execute();

        const fileRes = await registry.query('fl: /tmp/demo.txt', {maxResults: 5});
        assertEqual(fileRes.results.length, 1);
        await fileRes.results[0].execute();

        assertDeepEqual(executed, ['focus:25:Deep Work', 'file:file:///tmp/demo.txt']);
    });

    test('getActiveCategories returns only enabled unique categories and isolates isEnabled errors', () => {
        let windowsEnabled = true;
        const registry = new ProviderRegistry();
        registry
            .register({
                id: 'apps-1',
                category: COMMAND_CATEGORIES.APPS,
                isEnabled: () => true,
                query: () => [],
            })
            .register({
                id: 'apps-2',
                category: COMMAND_CATEGORIES.APPS,
                isEnabled: () => true,
                query: () => [],
            })
            .register({
                id: 'windows',
                category: COMMAND_CATEGORIES.WINDOWS,
                isEnabled: () => windowsEnabled,
                query: () => [],
            })
            .register({
                id: 'clip',
                category: COMMAND_CATEGORIES.CLIP,
                isEnabled: () => false,
                query: () => [],
            })
            .register({
                id: 'faulty',
                category: COMMAND_CATEGORIES.SHELF,
                isEnabled: () => {
                    throw new Error('broken predicate');
                },
                query: () => [],
            });

        assertDeepEqual(registry.getActiveCategories(), [COMMAND_CATEGORIES.APPS, COMMAND_CATEGORIES.WINDOWS]);

        windowsEnabled = false;
        assertDeepEqual(registry.getActiveCategories(), [COMMAND_CATEGORIES.APPS]);
    });

    test('providers and normalizeExecutionResult return structured feedback for confirmation, immediate close, and errors', async () => {
        assertDeepEqual(normalizeExecutionResult(undefined), {ok: true, message: '', keepOpen: false});
        assertDeepEqual(normalizeExecutionResult(false, 'Lock failed'), {
            ok: false,
            message: 'Lock failed',
            keepOpen: true,
        });
        assertDeepEqual(normalizeExecutionResult({ok: true, message: 'Copied 42', keepOpen: true}), {
            ok: true,
            message: 'Copied 42',
            keepOpen: true,
        });
        assertDeepEqual(normalizeExecutionResult({ok: false, message: '', keepOpen: false}, 'Fallback error'), {
            ok: false,
            message: 'Fallback error',
            keepOpen: true,
        });

        let copySucceeds = true;
        let lockSucceeds = false;
        const settings = createMockGSettings({
            'enable-calculator': true,
            'enable-units': true,
            'enable-windows': true,
            'enable-apps': true,
            'enable-system-actions': true,
        });
        const registry = createCommandProviderRegistry({
            settings,
            appWindowService: {
                copyText: () => copySucceeds,
                getOpenWindows: () => [{id: 1, title: 'Terminal', appName: 'Console', workspaceIndex: 1, app: null, window: 'w1'}],
                activateWindow: () => true,
                getInstalledApps: async () => [{id: 'files', name: 'Files', description: 'Browse files', keywords: [], app: 'a1'}],
                launchApp: () => true,
            },
            systemActionsService: {
                getSystemActions: () => [
                    {
                        id: 'system:lock',
                        title: 'Lock Screen',
                        subtitle: 'Lock session',
                        iconName: 'system-lock-screen-symbolic',
                        keywords: ['lock'],
                        run: async () => lockSucceeds,
                    },
                    {
                        id: 'system:toggle-theme',
                        title: 'Switch Theme to Light',
                        subtitle: 'Toggle theme',
                        iconName: 'weather-clear-symbolic',
                        keywords: ['theme'],
                        run: async () => ({ok: true, nextMode: 'light'}),
                    },
                ],
            },
            companions: {
                isFocusAvailable: () => false,
                isShelfAvailable: () => true,
                shelfAddFromClipboard: async () => true,
                shelfGetState: async () => ({items: []}),
                isClipAvailable: () => true,
                clipSearchHistory: async () => [{id: 'c1', kind: 'text', preview: 'hello', pinned: false}],
                clipActivateEntry: async () => true,
                isFileAvailable: () => false,
            },
        });

        // Non-focus-stealing calculator copy shows confirmation
        const calcRes = await registry.query('= 2 + 2', {maxResults: 5});
        const calcExec = await calcRes.results[0].execute();
        assertEqual(calcExec.ok, true);
        assertEqual(calcExec.keepOpen, true);
        assert(calcExec.message.includes('4'), 'Calculator feedback should include copied value');

        // Failed copy keeps palette open with error
        copySucceeds = false;
        const calcFail = await calcRes.results[0].execute();
        assertEqual(calcFail.ok, false);
        assertEqual(calcFail.keepOpen, true);
        assert(calcFail.message.length > 0, 'Failed copy must provide error message');
        copySucceeds = true;

        // Focus-switching app launch closes immediately on success
        const appRes = await registry.query('a: files', {maxResults: 5});
        const appExec = await appRes.results[0].execute();
        assertDeepEqual(appExec, {ok: true, message: '', keepOpen: false});

        // Non-focus-stealing theme toggle shows confirmation
        const themeRes = await registry.query('s: theme', {maxResults: 5});
        const themeExec = await themeRes.results[0].execute();
        assertEqual(themeExec.ok, true);
        assertEqual(themeExec.keepOpen, true);
        assert(themeExec.message.includes('Light'), 'Theme toggle feedback should report target theme');

        // Failed lock screen keeps palette open with error
        const lockRes = await registry.query('s: lock', {maxResults: 5});
        const lockFail = await lockRes.results[0].execute();
        assertEqual(lockFail.ok, false);
        assertEqual(lockFail.keepOpen, true);

        // Successful lock screen closes immediately
        lockSucceeds = true;
        const lockOk = await lockRes.results[0].execute();
        assertDeepEqual(lockOk, {ok: true, message: '', keepOpen: false});

        // Shelf stage and Clip restore show confirmation
        const shelfRes = await registry.query('sh: stage', {maxResults: 5});
        const shelfExec = await shelfRes.results[0].execute();
        assertEqual(shelfExec.ok, true);
        assertEqual(shelfExec.keepOpen, true);

        const clipRes = await registry.query('c: hello', {maxResults: 5});
        const clipExec = await clipRes.results[0].execute();
        assertEqual(clipExec.ok, true);
        assertEqual(clipExec.keepOpen, true);
    });
});

describe('Nomon Clip D-Bus Extension — SearchHistory & ActivateEntry Security', () => {
    test('rejects unauthorized / non-local senders and allows local session sender', async () => {
        const tracker = new ResourceTracker();
        const activated = [];
        const sampleItems = [
            {id: 'c1', kind: 'text', preview: 'hello world\nline2', pinned: true, updatedAt: 200},
            {id: 'c2', kind: 'url', preview: 'https://gnome.org', host: 'gnome.org', pinned: false, updatedAt: 150},
            {id: 'c3', kind: 'color', preview: '#78aeed', colorValue: '#78aeed', pinned: false, updatedAt: 100},
        ];

        const service = new ClipDbusService(tracker, {
            onToggle: () => {},
            onOpen: () => {},
            onClose: () => {},
            onSearchHistory: (query, limit) => {
                const q = query.toLowerCase();
                return sampleItems
                    .filter(item => !q || item.preview.toLowerCase().includes(q))
                    .slice(0, limit);
            },
            onActivateEntry: id => {
                activated.push(id);
                return id === 'c1';
            },
            autoExport: false,
            getLocalUniqueName: () => ':1.42',
        });

        // Non-local sender must be rejected for SearchHistory
        const spoofSearch = createMockInvocation(':1.999');
        await service.SearchHistoryAsync(['hello', 10], spoofSearch);
        const [spoofJson] = spoofSearch.getReply().deepUnpack();
        assertEqual(JSON.parse(spoofJson).ok, false);
        assertEqual(JSON.parse(spoofJson).reason, 'unauthorized');

        // Non-local sender must be rejected for ActivateEntry
        const spoofActivate = createMockInvocation(':1.999');
        await service.ActivateEntryAsync(['c1'], spoofActivate);
        assertEqual(spoofActivate.getReply().deepUnpack()[0], false);
        assertEqual(activated.length, 0);

        // Local sender succeeds for SearchHistory with sanitized previews
        const okSearch = createMockInvocation(':1.42');
        await service.SearchHistoryAsync(['  hello  ', 999], okSearch);
        const [okJson] = okSearch.getReply().deepUnpack();
        const parsed = JSON.parse(okJson);
        assertEqual(parsed.ok, true);
        assertEqual(parsed.entries.length, 1);
        assertEqual(parsed.entries[0].id, 'c1');
        assertEqual(parsed.entries[0].preview, 'hello world line2');
        assertEqual(parsed.entries[0].pinned, true);

        // Local sender succeeds for ActivateEntry
        const okActivate = createMockInvocation(':1.42');
        await service.ActivateEntryAsync(['c1'], okActivate);
        assertEqual(okActivate.getReply().deepUnpack()[0], true);
        assertDeepEqual(activated, ['c1']);

        // Empty or unknown ID returns false
        const badActivate = createMockInvocation(':1.42');
        await service.ActivateEntryAsync([''], badActivate);
        assertEqual(badActivate.getReply().deepUnpack()[0], false);

        assertEqual(sanitizeClipSearchQuery('  abc  '), 'abc');
        assertEqual(clampClipSearchLimit(0), 1);
        assertEqual(clampClipSearchLimit(500), 50);
        assertEqual(projectClipDbusEntry(null), null);

        tracker.dispose();
    });
});

describe('Nomon Command — Manager Integration, Theme CSS, and Static/Lifecycle Contracts', () => {
    test('registers in Manager settings, presets, synergy bridges, previews, and runtime theme CSS', () => {
        assertEqual(hasEmbeddedSettingsPage('command@nomon.local'), true);

        const prodPreset = EXTENSION_PRESETS.find(p => p.id === 'productivity');
        const fullPreset = EXTENSION_PRESETS.find(p => p.id === 'full');
        assert(prodPreset.uuids.includes('command@nomon.local'), 'productivity preset should include command');
        assert(fullPreset.uuids.includes('command@nomon.local'), 'full preset should include command');

        const bridgeIds = new Set(SYNERGY_BRIDGES.map(b => b.id));
        for (const id of ['command-clip', 'command-shelf', 'command-focus', 'command-file'])
            assert(bridgeIds.has(id), `Expected synergy bridge ${id}`);

        const states = resolveSynergyBridgeStates([
            {uuid: 'command@nomon.local', name: 'Nomon Command', installedOnDisk: true, enabled: true},
            {uuid: 'clip@nomon.local', name: 'Nomon Clip', installedOnDisk: true, enabled: true},
        ]);
        const cmdClip = states.find(s => s.id === 'command-clip');
        assertEqual(cmdClip.bothActive, true);
        assertEqual(cmdClip.defaultEnabled, true);

        const previews = createNomonPreviewRegistry();
        assertEqual(previews.has('command@nomon.local'), true);

        const lightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: false},
            themeConfig: {themeMode: 'light', accentSource: 'custom', customAccentHex: '#e06c75'},
        });
        const css = buildExtensionThemeOverrideCss('command', lightTheme);
        assert(css.includes('.nomon-command-palette'), 'Expected runtime CSS override for command');
        assert(css.includes('StLabel.hint-text'), 'Expected light theme override for .nomon-command-search StLabel.hint-text');
        assert(css.includes('.nomon-command-hint-chip:hover'), 'Expected light theme override for .nomon-command-hint-chip:hover');
        assert(css.includes('.nomon-command-row-selected .nomon-command-row-badge'), 'Expected light theme override for selected row badge');
        assert(css.includes('.nomon-command-row-selected:hover'), 'Expected light theme override for .nomon-command-row-selected:hover');
        assert(css.includes('.nomon-command-status-bar'), 'Expected light theme override for inline status bar');
        assert(css.includes('.nomon-command-status-bar-success'), 'Expected light theme override for success status bar');
        assert(css.includes('.nomon-command-status-bar-error'), 'Expected light theme override for error status bar');

        const hcLightTheme = resolveEffectiveTheme({
            systemTheme: {dark: false, highContrast: true},
            themeConfig: {themeMode: 'light', accentSource: 'gnome'},
        });
        const hcCss = buildExtensionThemeOverrideCss('command', hcLightTheme);
        assert(hcCss.includes('border: 2px solid'), 'Expected 2px borders in high-contrast light mode');
        assert(hcCss.includes('.nomon-command-status-bar-error'), 'Expected high-contrast error status bar override');

        if (ensureAdwDisplayReady()) {
            const tracker = new ResourceTracker();
            const settings = createMockGSettings({
                'toggle-command-shortcut': ['<Super><Alt>space'],
                'max-results': 8,
                'enable-apps': true,
                'enable-windows': true,
                'enable-calculator': true,
                'enable-units': true,
                'enable-system-actions': true,
                'show-category-hints': true,
                'compact-mode': false,
                'synergy-clip-bridge': true,
                'synergy-shelf-bridge': true,
                'synergy-focus-bridge': true,
                'synergy-file-bridge': true,
            });
            const built = buildExtensionSettingsPage({
                uuid: 'command@nomon.local',
                extension: {uuid: 'command@nomon.local', name: 'Nomon Command'},
                settings,
                tracker,
            });
            assert(built !== null && built.widget !== null, 'Expected command settings page widget');
            tracker.dispose();
            assertEqual(settings.listenerCount(), 0, 'All GSettings signals must disconnect on dispose');
        }
    });

    test('enforces static architecture, zero-eval calculator, Wayland GPU animation, and lifecycle contracts', () => {
        const meta = JSON.parse(readRepoFile('extensions/command/metadata.json'));
        assertEqual(meta.uuid, 'command@nomon.local');
        assertDeepEqual(meta['shell-version'], ['50', '51']);
        assertEqual(meta['settings-schema'], 'org.gnome.shell.extensions.nomon-command');

        const calcSrc = readRepoFile('extensions/command/logic/calculatorLogic.js');
        assert(!/\beval\s*\(/.test(calcSrc), 'calculatorLogic.js must never use eval()');
        assert(!/\bnew\s+Function\b/.test(calcSrc), 'calculatorLogic.js must never use new Function');

        const logicFiles = [
            'extensions/command/logic/commandPaletteLogic.js',
            'extensions/command/logic/commandQueryLogic.js',
            'extensions/command/logic/commandRowReconciler.js',
            'extensions/command/logic/calculatorLogic.js',
            'extensions/command/logic/unitConverterLogic.js',
            'extensions/command/logic/providerRegistryLogic.js',
        ];
        for (const rel of logicFiles) {
            const src = readRepoFile(rel);
            assert(!/from\s+['"](?:gi:\/\/|resource:\/\/\/)/.test(src), `${rel} must have zero GI/Shell imports`);
        }

        const viewSrc = readRepoFile('extensions/command/ui/commandPaletteView.js');
        assert(viewSrc.includes('POPUP_CHROME_OPTIONS'), 'CommandPaletteView must use POPUP_CHROME_OPTIONS (affectsStruts: false)');
        assert(viewSrc.includes('animatePopupOpen') && viewSrc.includes('animatePopupClose'), 'CommandPaletteView must use GPU-only popup animations');
        assert(!viewSrc.includes('vertical: true'), 'CommandPaletteView must use Clutter.Orientation.VERTICAL');
        assert(!/\bClutter\.(?:Point|Vertex|Rect|Size)\b/.test(viewSrc), 'CommandPaletteView must not use removed Clutter geometry constructors');
        assert(viewSrc.includes('this._root.set_pivot_point(0.5, 0.15)'), 'CommandPaletteView must set root pivot point via set_pivot_point(0.5, 0.15)');
        assert(!/from\s+['"]\.\.\/services\//.test(viewSrc), 'CommandPaletteView must not import from ../services/');
        assert(viewSrc.includes("accessible_name: 'Nomon Command Palette'"), 'CommandPaletteView root must set accessible_name');
        assert(
            viewSrc.includes("accessible_name: 'Command search'") ||
            viewSrc.includes("accessible_name: this._t('Command search')"),
            'CommandPaletteView search entry must set accessible_name'
        );
        assert(viewSrc.includes('accessible_name: `Filter by '), 'CommandPaletteView category chips must set accessible_name');
        assert(viewSrc.includes('accessible_name: accessibleParts.join'), 'CommandPaletteView result rows must set accessible_name');
        assert(viewSrc.includes('Atk.Role.DIALOG') && viewSrc.includes('Atk.Role.LIST_ITEM'), 'CommandPaletteView must declare Atk.Role values');
        assert(viewSrc.includes('Atk.StateType.SELECTED'), 'CommandPaletteView must update Atk.StateType.SELECTED');
        assert(!viewSrc.includes('NOMON_MOTION.fastMs'), 'CommandPaletteView must not reference undefined NOMON_MOTION.fastMs');
        assert(viewSrc.includes('NOMON_MOTION.transitionMs'), 'CommandPaletteView must use NOMON_MOTION.transitionMs');
        assert(!viewSrc.includes('get_vscroll_bar'), 'CommandPaletteView must not call removed get_vscroll_bar()');
        assert(viewSrc.includes('this._scrollView?.vadjustment'), 'CommandPaletteView must scroll via this._scrollView?.vadjustment');
        assert(!viewSrc.includes('destroy_all_children()'), 'CommandPaletteView must reconcile rows instead of calling destroy_all_children()');
        assert(viewSrc.includes('computeCommandRowReconciliationPlan'), 'CommandPaletteView must use computeCommandRowReconciliationPlan');
        assert(viewSrc.includes('set_child_at_index('), 'CommandPaletteView must reorder reused rows with set_child_at_index()');
        assert(viewSrc.includes('this._root.set_width(width)'), 'CommandPaletteView must apply clamped width to root actor');
        assert(viewSrc.includes('computeCommandPaletteLayout('), 'CommandPaletteView must compute HiDPI-safe layout via computeCommandPaletteLayout');
        assert(viewSrc.includes('max-height: ${maxScrollHeightLogical}px;'), 'CommandPaletteView must pass logical CSS pixels to scroll view max-height');
        assert(viewSrc.includes('padding: edgePadding'), 'CommandPaletteView must pass scaled edgePadding to clampRectToWorkArea');
        assert(viewSrc.includes('this._appIconCache'), 'CommandPaletteView must cache Gio.Icon by appId');
        assert(viewSrc.includes('Clutter.KEY_Page_Up') && viewSrc.includes('Clutter.KEY_Page_Down'), 'CommandPaletteView must support Page_Up and Page_Down');
        assert(viewSrc.includes('ctrlPressed && symbol === Clutter.KEY_Home'), 'CommandPaletteView must restrict Home list jump to Ctrl+Home');
        assert(viewSrc.includes('ctrlPressed && symbol === Clutter.KEY_End'), 'CommandPaletteView must restrict End list jump to Ctrl+End');
        assert(viewSrc.includes("'motion-event'") && viewSrc.includes('_pointerSelectionAllowed'), 'CommandPaletteView must guard hover selection with pointer movement');
        assert(viewSrc.includes('onComplete:') && viewSrc.includes('this._clearResults()'), 'CommandPaletteView must clear stale rows after close completes');

        const controllerSrc = readRepoFile('extensions/command/ui/commandController.js');
        assert(controllerSrc.includes('PopupModalSession'), 'CommandController must use PopupModalSession');
        assert(
            controllerSrc.includes('overview: Main.overview') &&
            controllerSrc.includes('layoutManager: Main.layoutManager') &&
            controllerSrc.includes('if (!this._modal.acquire())'),
            'CommandController must wire overview/layoutManager transitions and close on modal acquire failure'
        );
        assert(!/from\s+['"]\.\.\/services\//.test(controllerSrc), 'CommandController must not import from ../services/');
        assert(!/onExecute\?\.\(item\)\)\.catch\(\(\) => \{\}\)/.test(controllerSrc), 'CommandController must not swallow onExecute errors');
        assert(controllerSrc.includes('this._tracker.timeout('), 'CommandController must schedule feedback auto-close via ResourceTracker.timeout');
        assert(controllerSrc.includes('onActivate:') && controllerSrc.includes('_handleActivate('), 'CommandController must coordinate Enter activation with pending queries');
        assert(controllerSrc.includes('_cancelScheduledQuery()'), 'CommandController must cancel pending debounce timer on Enter and close');
        assert(controllerSrc.includes('INITIAL_QUERY_PREPARE_TIMEOUT_MS'), 'CommandController must prepare initial query with bounded timeout before open');

        const sysActionsSrc = readRepoFile('extensions/command/services/systemActionsService.js');
        assert(sysActionsSrc.includes('watchFile: true'), 'SystemActionsService must initialize ThemeConfigService with watchFile: true');

        const extSrc = readRepoFile('extensions/command/extension.js');
        assert(extSrc.includes('new ResourceTracker()'), 'extension.js must create ResourceTracker');
        assert(extSrc.includes('this._tracker?.dispose()'), 'extension.js must dispose ResourceTracker in disable()');
        assert(
            extSrc.includes("from './services/commandProviderFactory.js'"),
            'extension.js must delegate provider wiring to services/commandProviderFactory.js'
        );
        assert(
            !extSrc.includes('_createProviderRegistry('),
            'extension.js must not inline _createProviderRegistry()'
        );

        const factorySrc = readRepoFile('extensions/command/services/commandProviderFactory.js');
        assert(factorySrc.includes('export function createCommandProviderRegistry('), 'commandProviderFactory.js must export createCommandProviderRegistry');
        assert(!/from\s+['"]\.\.\/ui\//.test(factorySrc), 'commandProviderFactory.js must not import from ../ui/');

        const settingsPageSrc = readRepoFile('tools/manager/ui/settings/commandSettingsPage.js');
        assert(
            settingsPageSrc.includes("defaultBinding: '<Super><Alt>space'"),
            'commandSettingsPage.js must use conflict-free <Super><Alt>space as defaultBinding'
        );
        assert(
            /new\s+Adw\.SpinRow\(\{[\s\S]*?adjustment:\s*new\s+Gtk\.Adjustment\(\{[\s\S]*?lower:\s*4[\s\S]*?upper:\s*20[\s\S]*?\}\)/m.test(settingsPageSrc),
            'commandSettingsPage.js must configure Gtk.Adjustment with lower: 4 and upper: 20 on Adw.SpinRow'
        );

        const schemaSrc = readRepoFile('extensions/command/schemas/org.gnome.shell.extensions.nomon-command.gschema.xml');
        assert(
            schemaSrc.includes("<default>['&lt;Super&gt;&lt;Alt&gt;space']</default>"),
            'nomon-command gschema must default toggle-command-shortcut to <Super><Alt>space'
        );

        const keybindingSrc = readRepoFile('extensions/command/services/commandKeybindingService.js');
        assert(
            keybindingSrc.includes('evaluateCommandShortcutBindings('),
            'CommandKeybindingService must validate and classify shortcut bindings before registering'
        );
        assert(
            !keybindingSrc.includes('set_strv'),
            'CommandKeybindingService must never write to system or user GSettings schemas'
        );

        const appWindowSrc = readRepoFile('extensions/command/services/appWindowService.js');
        assert(
            appWindowSrc.includes('launchShellApp('),
            'AppWindowService.launchApp must delegate to launchShellApp'
        );
    });
});

describe('Nomon Command — Keyed Row Reconciler & Close Lifecycle (commandRowReconciler.js)', () => {
    test('computeCommandRowSignature is deterministic and sensitive to visible row fields', () => {
        assertEqual(computeCommandRowSignature(null), '');
        assertEqual(computeCommandRowSignature(undefined), '');

        const base = {
            id: 'app:files',
            title: 'Files',
            subtitle: 'Browse local files',
            badge: 'App',
            category: COMMAND_CATEGORIES.APPS,
            iconName: 'system-file-manager-symbolic',
            appId: 'org.gnome.Nautilus.desktop',
        };
        const sigA = computeCommandRowSignature(base);
        const sigB = computeCommandRowSignature({...base});
        assertEqual(sigA, sigB);

        assert(computeCommandRowSignature({...base, title: 'File Manager'}) !== sigA, 'title change must change signature');
        assert(computeCommandRowSignature({...base, subtitle: 'Updated'}) !== sigA, 'subtitle change must change signature');
        assert(computeCommandRowSignature({...base, badge: 'Window'}) !== sigA, 'badge change must change signature');
        assert(computeCommandRowSignature({...base, category: COMMAND_CATEGORIES.WINDOWS}) !== sigA, 'category change must change signature');
        assert(computeCommandRowSignature({...base, iconName: 'folder-symbolic'}) !== sigA, 'iconName change must change signature');
        assert(computeCommandRowSignature({...base, appId: 'other.desktop'}) !== sigA, 'appId change must change signature');
    });

    test('computeCommandRowReconciliationPlan handles create, in-place reuse, update, reorder, and removal', () => {
        const itemA = {id: 'a', title: 'Alpha', subtitle: 'First', badge: 'App', category: 'apps', iconName: 'a-symbolic'};
        const itemB = {id: 'b', title: 'Beta', subtitle: 'Second', badge: 'App', category: 'apps', iconName: 'b-symbolic'};
        const itemC = {id: 'c', title: 'Gamma', subtitle: 'Third', badge: 'Window', category: 'windows', iconName: 'c-symbolic'};

        // Initial render creates all rows
        const initial = computeCommandRowReconciliationPlan([], [itemA, itemB, itemC]);
        assertDeepEqual(initial.removedIds, []);
        assertEqual(initial.operations.length, 3);
        assertDeepEqual(initial.operations.map(o => [o.id, o.action, o.changed, o.moved, o.index]), [
            ['a', 'create', true, false, 0],
            ['b', 'create', true, false, 1],
            ['c', 'create', true, false, 2],
        ]);

        const prevRows = initial.operations.map(o => ({id: o.id, signature: o.signature}));

        // Identical list reuses all rows without changes or moves
        const same = computeCommandRowReconciliationPlan(prevRows, [itemA, itemB, itemC]);
        assertDeepEqual(same.removedIds, []);
        assertDeepEqual(same.operations.map(o => [o.id, o.action, o.changed, o.moved, o.index]), [
            ['a', 'reuse', false, false, 0],
            ['b', 'reuse', false, false, 1],
            ['c', 'reuse', false, false, 2],
        ]);

        // Reorder C to top, update A's subtitle, remove B, add D
        const itemAUpdated = {...itemA, subtitle: 'First (updated)'};
        const itemD = {id: 'd', title: 'Delta', subtitle: 'Fourth', badge: 'System', category: 'system', iconName: 'd-symbolic'};
        const mixed = computeCommandRowReconciliationPlan(prevRows, [itemC, itemAUpdated, itemD]);

        assertDeepEqual(mixed.removedIds, ['b']);
        assertDeepEqual(mixed.operations.map(o => [o.id, o.action, o.changed, o.moved, o.index]), [
            ['c', 'reuse', false, true, 0],
            ['a', 'reuse', true, true, 1],
            ['d', 'create', true, false, 2],
        ]);
    });

    test('shouldResetCommandScroll resets on initial render or query/category change and preserves otherwise', () => {
        assertEqual(shouldResetCommandScroll(null, {query: '', category: null}), true);
        assertEqual(shouldResetCommandScroll({query: 'fi', category: null}, {query: 'fil', category: null}), true);
        assertEqual(shouldResetCommandScroll({query: 'term', category: null}, {query: 'term', category: 'windows'}), true);
        assertEqual(shouldResetCommandScroll({query: 'term', category: 'windows'}, {query: 'term', category: 'windows'}), false);
    });

    test('animatePopupClose invokes onComplete only when popup remains hidden', () => {
        let hidden = false;
        let completed = 0;
        let easeCallback = null;

        const fakeActor = {
            opacity: 255,
            remove_all_transitions: () => {},
            set_scale: () => {},
            hide: () => {
                hidden = true;
            },
            ease: params => {
                easeCallback = params.onComplete;
            },
        };

        // Animated close: completes while still closed
        let visible = false;
        animatePopupClose(fakeActor, {
            St: {Settings: {get: () => ({enable_animations: true})}},
            Clutter: {AnimationMode: {EASE_OUT_QUAD: 1}},
            isVisible: () => visible,
            onComplete: () => {
                completed += 1;
            },
        });
        assertEqual(completed, 0, 'onComplete must wait for close animation');
        easeCallback();
        assertEqual(hidden, true);
        assertEqual(completed, 1);

        // Animated close interrupted by reopen: must not invoke onComplete
        hidden = false;
        visible = true;
        animatePopupClose(fakeActor, {
            St: {Settings: {get: () => ({enable_animations: true})}},
            Clutter: {AnimationMode: {EASE_OUT_QUAD: 1}},
            isVisible: () => visible,
            onComplete: () => {
                completed += 1;
            },
        });
        easeCallback();
        assertEqual(hidden, false);
        assertEqual(completed, 1);

        // Animations disabled: invokes onComplete immediately when hidden
        visible = false;
        animatePopupClose(fakeActor, {
            St: {Settings: {get: () => ({enable_animations: false})}},
            isVisible: () => visible,
            onComplete: () => {
                completed += 1;
            },
        });
        assertEqual(hidden, true);
        assertEqual(completed, 2);
    });
});

describe('Nomon Command — HiDPI Layout, Shortcut Safety, & App Launch (commandPaletteLogic.js)', () => {
    test('computeCommandPaletteLayout avoids CSS max-height double-scaling and scales edge padding at 1x, 1.5x, and 2x', () => {
        // 1x standard 1080p display
        const wa1x = {x: 0, y: 28, width: 1920, height: 1052};
        const layout1x = computeCommandPaletteLayout(wa1x, {scaleFactor: 1});
        assertEqual(layout1x.safeScale, 1);
        assertEqual(layout1x.edgePadding, PALETTE_EDGE_PADDING);
        assertEqual(layout1x.width, 620);
        assertEqual(layout1x.maxScrollHeightLogical, PALETTE_MAX_SCROLL_HEIGHT);

        // 2x HiDPI 4K display: logical CSS max-height must stay at 410px (not 820px)
        const wa2xLarge = {x: 0, y: 56, width: 3840, height: 2104};
        const layout2xLarge = computeCommandPaletteLayout(wa2xLarge, {scaleFactor: 2});
        assertEqual(layout2xLarge.safeScale, 2);
        assertEqual(layout2xLarge.edgePadding, PALETTE_EDGE_PADDING * 2);
        assertEqual(layout2xLarge.width, 1240);
        assertEqual(layout2xLarge.maxScrollHeightLogical, PALETTE_MAX_SCROLL_HEIGHT);
        assert(
            layout2xLarge.maxScrollHeightLogical <= PALETTE_MAX_SCROLL_HEIGHT,
            '2x HiDPI logical CSS max-height must not exceed logical maximum'
        );

        // 2x HiDPI on compact 1080p stage: scroll height must shrink to fit within workArea
        const wa2xCompact = {x: 0, y: 56, width: 1920, height: 1024};
        const layout2xCompact = computeCommandPaletteLayout(wa2xCompact, {scaleFactor: 2});
        assertEqual(layout2xCompact.edgePadding, 32);
        assert(
            layout2xCompact.maxScrollHeightLogical < PALETTE_MAX_SCROLL_HEIGHT,
            'Compact 2x workArea should clamp logical scroll height below 410px'
        );
        assert(
            layout2xCompact.maxScrollHeightLogical * 2 + 170 * 2 <= wa2xCompact.height - layout2xCompact.edgePadding * 2,
            'Scaled scroll view plus chrome must fit inside padded 2x workArea'
        );
        const clamped2x = clampRectToWorkArea({
            x: layout2xCompact.idealX,
            y: layout2xCompact.idealY,
            width: layout2xCompact.width,
            height: layout2xCompact.height,
            workArea: wa2xCompact,
            padding: layout2xCompact.edgePadding,
        });
        assert(clamped2x.x >= wa2xCompact.x + layout2xCompact.edgePadding, 'Clamped X must honor 2x edge padding');
        assert(clamped2x.y >= wa2xCompact.y + layout2xCompact.edgePadding, 'Clamped Y must honor 2x edge padding');
        assert(
            clamped2x.y + layout2xCompact.height <= wa2xCompact.y + wa2xCompact.height - layout2xCompact.edgePadding,
            'Clamped bottom edge must honor 2x edge padding'
        );

        // 1.5x fractional HiDPI display
        const wa15x = {x: 0, y: 42, width: 1280, height: 720};
        const layout15x = computeCommandPaletteLayout(wa15x, {scaleFactor: 1.5});
        assertEqual(layout15x.safeScale, 1.5);
        assertEqual(layout15x.edgePadding, Math.round(PALETTE_EDGE_PADDING * 1.5));
        assert(
            layout15x.maxScrollHeightLogical >= PALETTE_MIN_SCROLL_HEIGHT &&
            layout15x.maxScrollHeightLogical <= PALETTE_MAX_SCROLL_HEIGHT,
            '1.5x logical scroll height must stay within logical bounds'
        );
        assert(
            Math.round(layout15x.maxScrollHeightLogical * 1.5) + Math.round(170 * 1.5) <= wa15x.height - layout15x.edgePadding * 2,
            'Scaled scroll view plus chrome must fit inside padded 1.5x workArea'
        );

        // Invalid scale factors fall back safely to 1
        for (const badScale of [0, -1.5, NaN, Infinity]) {
            const fallback = computeCommandPaletteLayout(wa1x, {scaleFactor: badScale});
            assertEqual(fallback.safeScale, 1);
            assertEqual(fallback.edgePadding, PALETTE_EDGE_PADDING);
        }
    });

    test('default shortcut is conflict-free and shortcut evaluation/conflict detection warn on <Super>space', () => {
        assertEqual(DEFAULT_COMMAND_SHORTCUT, '<Super><Alt>space');

        const systemSwitchInput = ['<Super>space'];

        // Default shortcut has zero conflicts with GNOME switch-input-source
        const defaultEval = evaluateCommandShortcutBindings([DEFAULT_COMMAND_SHORTCUT], systemSwitchInput);
        assertEqual(defaultEval.shouldRegister, true);
        assertDeepEqual(defaultEval.validBindings, ['<Super><Alt>space']);
        assertDeepEqual(defaultEval.invalidBindings, []);
        assertDeepEqual(defaultEval.conflictingBindings, []);

        // Legacy <Super>space is flagged as conflicting with switch-input-source
        const legacyEval = evaluateCommandShortcutBindings(['<Super>space'], systemSwitchInput);
        assertEqual(legacyEval.shouldRegister, true);
        assertDeepEqual(legacyEval.conflictingBindings, ['<Super>space']);

        // Disabled or empty shortcut skips registration cleanly without invalid warnings
        const disabledEval = evaluateCommandShortcutBindings([], systemSwitchInput);
        assertEqual(disabledEval.shouldRegister, false);
        assertDeepEqual(disabledEval.invalidBindings, []);

        const disabledLiteralEval = evaluateCommandShortcutBindings(['disabled', '  '], systemSwitchInput);
        assertEqual(disabledLiteralEval.shouldRegister, false);
        assertDeepEqual(disabledLiteralEval.invalidBindings, []);

        // Invalid accelerator strings are rejected cleanly
        const invalidEval = evaluateCommandShortcutBindings(['not-a-shortcut', '<Unknown>space'], systemSwitchInput);
        assertEqual(invalidEval.shouldRegister, false);
        assertDeepEqual(invalidEval.invalidBindings, ['not-a-shortcut', '<Unknown>space']);

        // Nomon Manager conflict detector warns on <Super>space and stays clean on <Super><Alt>space
        const externalBindings = [
            {source: 'GNOME Window Manager', label: 'switch-input-source', accelerators: ['<Super>space']},
        ];
        const conflictsOnDefault = findShortcutConflicts(
            [{key: 'toggle-command-shortcut', label: 'Toggle Command Palette', accelerators: ['<Super><Alt>space']}],
            externalBindings
        );
        assertEqual((conflictsOnDefault.get('toggle-command-shortcut') ?? []).length, 0);

        const conflictsOnSuperSpace = findShortcutConflicts(
            [{key: 'toggle-command-shortcut', label: 'Toggle Command Palette', accelerators: ['<Super>space']}],
            externalBindings
        );
        const hits = conflictsOnSuperSpace.get('toggle-command-shortcut') ?? [];
        assertEqual(hits.length, 1);
        assertEqual(hits[0].type, 'system');
        assertEqual(hits[0].source, 'GNOME Window Manager');
        assertEqual(hits[0].label, 'switch-input-source');
    });

    test('launchShellApp activates single-window apps when can_open_new_window() is false and opens new window otherwise', () => {
        // Single-window running app: can_open_new_window() === false -> calls activate()
        let openCalls = 0;
        let activateCalls = 0;
        const singleWindowApp = {
            can_open_new_window: () => false,
            open_new_window: () => {
                openCalls += 1;
            },
            activate: () => {
                activateCalls += 1;
            },
        };
        assertEqual(launchShellApp(singleWindowApp), true);
        assertEqual(openCalls, 0, 'open_new_window must not be called when can_open_new_window() is false');
        assertEqual(activateCalls, 1, 'activate() must be called when can_open_new_window() is false');

        // Multi-window app: can_open_new_window() === true -> calls open_new_window(-1)
        const openArgs = [];
        activateCalls = 0;
        const multiWindowApp = {
            can_open_new_window: () => true,
            open_new_window: ws => {
                openArgs.push(ws);
            },
            activate: () => {
                activateCalls += 1;
            },
        };
        assertEqual(launchShellApp(multiWindowApp), true);
        assertDeepEqual(openArgs, [-1]);
        assertEqual(activateCalls, 0, 'activate() must not be called when open_new_window(-1) succeeds');

        // Multi-window app where open_new_window(-1) throws -> falls back to activate()
        activateCalls = 0;
        const throwingOpenApp = {
            can_open_new_window: () => true,
            open_new_window: () => {
                throw new Error('cannot open window');
            },
            activate: () => {
                activateCalls += 1;
            },
        };
        assertEqual(launchShellApp(throwingOpenApp), true);
        assertEqual(activateCalls, 1);

        // App without open_new_window -> falls back to activate()
        activateCalls = 0;
        const activateOnlyApp = {
            can_open_new_window: () => true,
            activate: () => {
                activateCalls += 1;
            },
        };
        assertEqual(launchShellApp(activateOnlyApp), true);
        assertEqual(activateCalls, 1);

        // App where can_open_new_window() throws -> falls back to activate()
        activateCalls = 0;
        const throwingCheckApp = {
            can_open_new_window: () => {
                throw new Error('probe failed');
            },
            open_new_window: () => {
                throw new Error('should not be reached');
            },
            activate: () => {
                activateCalls += 1;
            },
        };
        assertEqual(launchShellApp(throwingCheckApp), true);
        assertEqual(activateCalls, 1);

        // Null/invalid/broken apps return false safely
        assertEqual(launchShellApp(null), false);
        assertEqual(launchShellApp(undefined), false);
        assertEqual(launchShellApp({can_open_new_window: () => false}), false);
        assertEqual(launchShellApp({
            can_open_new_window: () => false,
            activate: () => {
                throw new Error('activate failed');
            },
        }), false);
    });
});
