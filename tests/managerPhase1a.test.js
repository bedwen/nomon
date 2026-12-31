/**
 * tests/managerPhase1a.test.js
 *
 * Unit and contract tests for Phase 1A of Nomon Manager unification:
 * - Preset descriptions and computePresetChangePlan()
 * - Synergy bridge defaults and companion availability resolution
 * - Onboarding pure logic and async ManagerStateService persistence
 * - Expanded settings backup/restore (theme + enabledExtensions, v1 compatible)
 * - Embedded settings pages (island, inset, file, clip) smoke & boundary contracts
 * - NomonManagerWindow 5-hub navigation
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../shared/lifecycle.js';
import {DEFAULT_THEME_CONFIG} from '../shared/themeLogic.js';
import {
    EXTENSION_PRESETS,
    EXT_STATE,
    computePresetChangePlan,
} from '../tools/manager/logic/extensionModel.js';
import {
    DEFAULT_ONBOARDING_STATE,
    ONBOARDING_STEPS,
    parseOnboardingStateJson,
    serializeOnboardingState,
    shouldShowOnboarding,
} from '../tools/manager/logic/onboardingLogic.js';
import {
    BACKUP_FORMAT_VERSION,
    buildBackupPayload,
    formatRestorePreviewSummary,
    formatRestoreResultToast,
    parseBackupJson,
    planSettingsRestore,
    serializeBackupPayload,
} from '../tools/manager/logic/settingsBackupModel.js';
import {
    SYNERGY_BRIDGES,
    resolveSynergyBridgeStates,
} from '../tools/manager/logic/synergyModel.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {ManagerStateService} from '../tools/manager/services/managerStateService.js';
import {SettingsBackupService} from '../tools/manager/services/settingsBackupService.js';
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

function makeExt(uuid, name, {installedOnDisk = true, isActive = false} = {}) {
    return {
        uuid,
        name,
        installedOnDisk,
        enabled: isActive,
        status: {
            isActive,
            state: isActive ? EXT_STATE.ACTIVE : EXT_STATE.INACTIVE,
        },
    };
}

describe('Nomon Manager Phase 1A - Profiles, Synergy & Onboarding Logic', () => {
    test('EXTENSION_PRESETS include plain-language descriptions and computePresetChangePlan classifies diffs', () => {
        for (const preset of EXTENSION_PRESETS) {
            assert(typeof preset.description === 'string' && preset.description.length > 10);
        }

        const extensions = [
            makeExt('island@nomon.local', 'Nomon Island', {installedOnDisk: true, isActive: true}),
            makeExt('focus@nomon.local', 'Nomon Focus', {installedOnDisk: true, isActive: false}),
            makeExt('clip@nomon.local', 'Nomon Clip', {installedOnDisk: false, isActive: false}),
            makeExt('shelf@nomon.local', 'Nomon Shelf', {installedOnDisk: true, isActive: true}),
            makeExt('inset@nomon.local', 'Nomon Inset', {installedOnDisk: true, isActive: true}),
        ];

        const plan = computePresetChangePlan('productivity', extensions);
        assert(plan !== null);
        assertDeepEqual(plan.toEnable.map(e => e.uuid), ['focus@nomon.local']);
        assertDeepEqual(plan.toDisable.map(e => e.uuid), ['inset@nomon.local']);
        assertDeepEqual(plan.missingToInstall.map(e => e.uuid), ['command@nomon.local', 'clip@nomon.local']);
        assertEqual(plan.hasChanges, true);
        assertEqual(computePresetChangePlan('unknown-preset', extensions), null);
    });

    test('SYNERGY_BRIDGES preserve confirmed default toggle policy and resolve availability states', () => {
        const byId = new Map(SYNERGY_BRIDGES.map(b => [b.id, b]));
        assertEqual(byId.get('shelf-file').defaultEnabled, true);
        assertEqual(byId.get('clip-shelf').defaultEnabled, true);
        assertEqual(byId.get('focus-inset').defaultEnabled, false);
        assertEqual(byId.get('salah-focus').defaultEnabled, false);

        const extensions = [
            makeExt('shelf@nomon.local', 'Nomon Shelf', {installedOnDisk: true, isActive: true}),
            makeExt('file@nomon.local', 'Nomon File', {installedOnDisk: true, isActive: true}),
            makeExt('clip@nomon.local', 'Nomon Clip', {installedOnDisk: true, isActive: false}),
            makeExt('focus@nomon.local', 'Nomon Focus', {installedOnDisk: true, isActive: true}),
            makeExt('inset@nomon.local', 'Nomon Inset', {installedOnDisk: false, isActive: false}),
        ];

        const states = resolveSynergyBridgeStates(extensions, {
            schemaValues: {
                'org.gnome.shell.extensions.nomon-shelf': {'synergy-file-bridge': false},
            },
        });
        const stateById = new Map(states.map(s => [s.id, s]));

        assertEqual(stateById.get('shelf-file').availabilityTone, 'ready');
        assertEqual(stateById.get('shelf-file').schemaReady, true);
        assertEqual(stateById.get('shelf-file').enabled, false);

        assertEqual(stateById.get('clip-shelf').availabilityTone, 'inactive');
        assertEqual(stateById.get('clip-shelf').schemaReady, false);
        assertEqual(stateById.get('clip-shelf').enabled, true);

        assertEqual(stateById.get('focus-inset').availabilityTone, 'missing');
        assertEqual(stateById.get('salah-focus').availabilityTone, 'missing');
    });

    test('onboardingLogic parses, serializes, and gates first-run state safely', () => {
        assertEqual(ONBOARDING_STEPS.length, 3);
        assertDeepEqual(parseOnboardingStateJson('not json'), DEFAULT_ONBOARDING_STATE);
        assertEqual(shouldShowOnboarding(DEFAULT_ONBOARDING_STATE), true);
        assertEqual(shouldShowOnboarding({completed: true}), false);
        assertEqual(shouldShowOnboarding({completed: true}, {force: true}), true);

        const raw = serializeOnboardingState({
            completed: true,
            dismissedAt: '2026-12-31T00:00:00.000Z',
            selectedProfileId: 'productivity',
        });
        const parsed = parseOnboardingStateJson(raw);
        assertEqual(parsed.completed, true);
        assertEqual(parsed.selectedProfileId, 'productivity');
    });

    test('ManagerStateService persists and reloads onboarding state asynchronously', async () => {
        const files = new Map();
        const dirs = [];
        const service = new ManagerStateService({
            baseDir: '/tmp/nomon-test-state',
            ensureDirFn: async dir => {
                dirs.push(dir);
            },
            writeTextFileFn: async (path, text) => {
                files.set(path, text);
            },
            readTextFileFn: async path => {
                if (!files.has(path))
                    throw new Error('ENOENT');
                return files.get(path);
            },
        });

        const initial = await service.load();
        assertEqual(initial.completed, false);

        await service.markOnboardingCompleted('minimal');
        assertEqual(dirs.length, 1);

        const reloaded = await service.load();
        assertEqual(reloaded.completed, true);
        assertEqual(reloaded.selectedProfileId, 'minimal');
    });
});

describe('Nomon Manager Phase 1A - Expanded Settings Backup & Restore', () => {
    test('buildBackupPayload, parseBackupJson, and planSettingsRestore handle theme and enabledExtensions', () => {
        const payload = buildBackupPayload(
            [
                {
                    uuid: 'island@nomon.local',
                    schemaId: 'org.gnome.shell.extensions.nomon-island',
                    settings: {'top-margin': 10},
                },
            ],
            {
                exportedAt: '2026-12-31T12:00:00.000Z',
                theme: {...DEFAULT_THEME_CONFIG, mode: 'light'},
                enabledExtensions: ['shelf@nomon.local', 'island@nomon.local', 'invalid-uuid'],
            }
        );

        assertEqual(payload.formatVersion, BACKUP_FORMAT_VERSION);
        assertDeepEqual(payload.enabledExtensions, ['island@nomon.local', 'shelf@nomon.local']);
        assertEqual(payload.theme.mode, 'light');

        const parsed = parseBackupJson(serializeBackupPayload(payload));
        assertEqual(parsed.ok, true);
        assertEqual(parsed.payload.theme.mode, 'light');
        assertDeepEqual(parsed.payload.enabledExtensions, ['island@nomon.local', 'shelf@nomon.local']);

        const installedSchemas = new Map([
            [
                'island@nomon.local',
                {
                    uuid: 'island@nomon.local',
                    displayName: 'Nomon Island',
                    schemaId: 'org.gnome.shell.extensions.nomon-island',
                    keys: {
                        'top-margin': {type: 'i', currentValue: 8, range: {kind: 'range', min: 0, max: 32}},
                    },
                },
            ],
        ]);
        const extensions = [
            makeExt('island@nomon.local', 'Nomon Island', {installedOnDisk: true, isActive: true}),
            makeExt('shelf@nomon.local', 'Nomon Shelf', {installedOnDisk: true, isActive: false}),
            makeExt('inset@nomon.local', 'Nomon Inset', {installedOnDisk: true, isActive: true}),
        ];

        const plan = planSettingsRestore(parsed.payload, installedSchemas, {
            currentTheme: DEFAULT_THEME_CONFIG,
            extensions,
        });
        assertEqual(plan.themeUpdate.changed, true);
        assertDeepEqual(plan.enabledExtensionsPlan.toEnable, ['shelf@nomon.local']);
        assertDeepEqual(plan.enabledExtensionsPlan.toDisable, ['inset@nomon.local']);

        const preview = formatRestorePreviewSummary(plan);
        assert(preview.includes('Appearance theme'));
        assert(preview.includes('Active extensions'));

        const toast = formatRestoreResultToast({
            updatedExtensions: 1,
            updatedKeys: 1,
            themeApplied: true,
            enabledChangedCount: 2,
            skippedExtensionsCount: 0,
            skippedKeysCount: 0,
            failedKeys: 0,
            enabledFailedCount: 0,
        });
        assert(toast.includes('theme updated'));
        assert(toast.includes('2 extension states updated'));
    });

    test('SettingsBackupService.applyRestorePlan invokes theme and extension enable callbacks', async () => {
        const applied = {theme: null, toggles: []};
        const service = new SettingsBackupService({
            loadSchemaFn: () => null,
        });
        const result = await service.applyRestorePlan(
            {
                applicableExtensions: [],
                themeUpdate: {changed: true, incoming: {...DEFAULT_THEME_CONFIG, mode: 'dark'}},
                enabledExtensionsPlan: {
                    changed: true,
                    toEnable: ['shelf@nomon.local'],
                    toDisable: ['inset@nomon.local'],
                },
                summary: {skippedExtensionsCount: 0, skippedKeysCount: 0},
            },
            null,
            {
                applyThemeFn: async theme => {
                    applied.theme = theme;
                },
                setExtensionEnabledFn: async (uuid, enabled) => {
                    applied.toggles.push([uuid, enabled]);
                    return true;
                },
            }
        );

        assertEqual(result.themeApplied, true);
        assertEqual(result.enabledChangedCount, 2);
        assertEqual(applied.theme.mode, 'dark');
        assertDeepEqual(applied.toggles, [
            ['shelf@nomon.local', true],
            ['inset@nomon.local', false],
        ]);
    });
});

describe('Nomon Manager Phase 1A - Embedded Settings Pages & Hubs', () => {
    test('registry exposes all eight extension settings pages and constructs/disposes cleanly', () => {
        assertDeepEqual(
            [...EMBEDDED_SETTINGS_UUIDS].sort(),
            [
                'clip@nomon.local',
                'command@nomon.local',
                'file@nomon.local',
                'focus@nomon.local',
                'inset@nomon.local',
                'island@nomon.local',
                'salah@nomon.local',
                'shelf@nomon.local',
                'touchpad@nomon.local',
            ]
        );
        assertEqual(hasEmbeddedSettingsPage('island@nomon.local'), true);
        assertEqual(hasEmbeddedSettingsPage('focus@nomon.local'), true);
        assertEqual(hasEmbeddedSettingsPage('unknown@nomon.local'), false);

        if (!ensureAdwDisplayReady())
            return;

        const initialValues = {
            'island@nomon.local': {
                'top-hugging-mode': false,
                'micro-pill-mode': false,
                'animation-speed': 1.0,
                'pill-items': ['workspace', 'clock'],
                'expanded-sections': ['workspaces', 'volume'],
                'toggle-island-shortcut': ['<Super><Alt>i'],
            },
            'inset@nomon.local': {
                'inset-enabled': true,
                'auto-tile': false,
                'floating-app-classes': ['org.example.App'],
            },
            'file@nomon.local': {
                'toggle-file-shortcut': ['<Super><Shift>f'],
                'trigger-modifier': 'super',
                'output-suffix': '_edited',
            },
            'clip@nomon.local': {
                'toggle-clip-shortcut': ['<Super>v'],
                'ignored-wm-classes': ['ExampleApp'],
            },
            'command@nomon.local': {
                'toggle-command-shortcut': ['<Super>space'],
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
            },
            'focus@nomon.local': {
                'display-mode': 'companion',
                'focus-duration-min': 25,
                'short-break-min': 5,
                'long-break-min': 15,
                'break-alert-mode': 'overlay',
                'toggle-focus-shortcut': ['<Super><Alt>f'],
            },
            'shelf@nomon.local': {
                'slot-count': 5,
                'overflow-policy': 'fifo',
                'auto-expire-minutes': 0,
            },
            'salah@nomon.local': {
                'location-configured': false,
                'calculation-method': 'MWL',
                'madhab': 'STANDARD',
                'high-latitude-rule': 'AUTO',
                'rounding-mode': 'NEAREST',
            },
            'touchpad@nomon.local': {
                'toggle-touchpad-shortcut': ['<Super>z'],
                'input-mode': 'auto',
                'activation-mode': 'hybrid',
                'grid-layout': '2x3',
            },
        };

        for (const uuid of EMBEDDED_SETTINGS_UUIDS) {
            const tracker = new ResourceTracker();
            const settings = createMockGSettings(initialValues[uuid]);
            const built = buildExtensionSettingsPage({
                uuid,
                extension: makeExt(uuid, uuid, {installedOnDisk: true, isActive: true}),
                settings,
                tracker,
                callbacks: {},
            });
            assert(built !== null && built.widget !== null, `expected widget for ${uuid}`);
            tracker.dispose();
            assertEqual(settings._listenerCount(), 0, `expected zero leaked signals for ${uuid}`);
        }
    });

    test('NomonManagerWindow creates and switches all five top-level hubs', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const app = new Adw.Application({application_id: 'local.nomon.Manager.TestPhase1a'});
        const hubChanges = [];
        const win = new NomonManagerWindow({
            application: app,
            tracker,
            previewRegistry: createNomonPreviewRegistry(),
            callbacks: {
                onHubChanged: hubId => hubChanges.push(hubId),
            },
        });

        for (const hubId of ['synergy', 'appearance', 'shortcuts', 'profiles', 'extensions']) {
            win.setActiveHub(hubId);
            assertEqual(win.getActiveHub(), hubId);
        }
        assert(hubChanges.includes('synergy'));
        assert(hubChanges.includes('profiles'));

        tracker.dispose();
    });
});
