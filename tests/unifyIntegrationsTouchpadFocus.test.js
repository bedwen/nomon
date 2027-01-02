/**
 * tests/unifyIntegrationsTouchpadFocus.test.js
 *
 * Unit, GTK 4 widget, and source-contract tests for:
 * 1. Single-source-of-truth Integrations IA (deduplicated bridge switches,
 *    shared Integrations status & jump card, live sub-option sensitivity).
 * 2. Embedded Touchpad App Profiles (`app-profiles`) in Nomon Manager via shared/.
 * 3. Standalone Focus -> Manager settings link and unified lockscreen / duration presets.
 *
 * Note: Intentionally avoids `gi://Atk` (absent on Ubuntu 26.04 CI).
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {readTextFile} from '../shared/async.js';
import {
    DURATION_PRESETS as SHARED_DURATION_PRESETS,
    resolveLockscreenAutoResumeState,
} from '../shared/focusPresetLogic.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    APP_PROFILE_TEMPLATES,
    MAX_APP_PROFILES,
    parseAppProfiles,
    serializeAppProfiles,
} from '../shared/touchpadProfileLogic.js';
import {
    APP_PROFILE_TEMPLATES as EXT_APP_PROFILE_TEMPLATES,
    parseAppProfiles as extParseAppProfiles,
} from '../extensions/touchpad/logic/touchpadProfileLogic.js';
import {DURATION_PRESETS as FOCUS_DURATION_PRESETS} from '../tools/focus/logic/focusDurationPresetLogic.js';
import {FocusSetupDialog} from '../tools/focus/ui/focusSetupDialog.js';
import {EXT_STATE} from '../tools/manager/logic/extensionModel.js';
import {resolveExtensionSynergySummary} from '../tools/manager/logic/synergyModel.js';
import {createNomonPreviewRegistry} from '../tools/manager/previews/desktopPreviews.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {buildExtensionSettingsPage} from '../tools/manager/ui/settings/index.js';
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
        for (const entry of Array.from(listeners.values())) {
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
            label: isActive ? 'Active' : 'Disabled',
            tone: isActive ? 'active' : 'inactive',
            detail: isActive ? 'Enabled and running' : 'Disabled',
            isActive,
            canToggle: true,
            state: isActive ? EXT_STATE.ACTIVE : EXT_STATE.DISABLED,
        },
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

describe('Integrations IA Unification, Touchpad App Profiles, and Focus Alignment', () => {
    test('resolveExtensionSynergySummary computes accurate counts and tones per extension', () => {
        const extensions = [
            makeExt('command@nomon.local', 'Nomon Command'),
            makeExt('clip@nomon.local', 'Nomon Clip'),
            makeExt('shelf@nomon.local', 'Nomon Shelf'),
            makeExt('file@nomon.local', 'Nomon File'),
            makeExt('focus@nomon.local', 'Nomon Focus'),
            makeExt('inset@nomon.local', 'Nomon Inset'),
            makeExt('salah@nomon.local', 'Nomon Salah'),
        ];

        const commandSummary = resolveExtensionSynergySummary('command@nomon.local', extensions, {
            schemaValues: {
                'org.gnome.shell.extensions.nomon-command': {
                    'synergy-clip-bridge': true,
                    'synergy-shelf-bridge': false,
                    'synergy-focus-bridge': true,
                    'synergy-file-bridge': false,
                },
            },
        });
        assertEqual(commandSummary.totalCount, 4);
        assertEqual(commandSummary.enabledCount, 2);
        assertEqual(commandSummary.badgeLabel, '2 / 4 On');
        assertEqual(commandSummary.tone, 'ready');

        const focusSummaryOff = resolveExtensionSynergySummary('focus@nomon.local', extensions, {
            schemaValues: {
                'org.gnome.shell.extensions.nomon-focus': {
                    'synergy-inset-focus-mode': false,
                    'synergy-salah-aware': false,
                },
                'org.gnome.shell.extensions.nomon-command': {
                    'synergy-focus-bridge': false,
                },
            },
        });
        assertEqual(focusSummaryOff.totalCount, 3);
        assertEqual(focusSummaryOff.enabledCount, 0);
        assertEqual(focusSummaryOff.badgeLabel, '0 / 3 On');
        assertEqual(focusSummaryOff.tone, 'inactive');

        const clipSummary = resolveExtensionSynergySummary('clip@nomon.local', extensions);
        assertEqual(clipSummary.totalCount, 2);
        assertEqual(clipSummary.enabledCount, 2);
    });

    test('Command, Shelf, Clip, and Focus pages show shared Integrations jump card without duplicated bridge switches', () => {
        if (!ensureAdwDisplayReady())
            return;

        const cases = [
            {
                uuid: 'command@nomon.local',
                name: 'Nomon Command',
                settings: createMockGSettings({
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
                    'synergy-focus-bridge': false,
                    'synergy-file-bridge': false,
                }),
                forbiddenSwitchTitles: [
                    'Nomon Clip History',
                    'Nomon Shelf Staging',
                    'Nomon Focus Timer',
                    'Nomon File Actions',
                ],
            },
            {
                uuid: 'shelf@nomon.local',
                name: 'Nomon Shelf',
                settings: createMockGSettings({
                    'slot-count': 5,
                    'overflow-policy': 'fifo',
                    'remove-on-drag-out': true,
                    'max-image-size-mb': 10,
                    'persist-items': true,
                    'auto-expire-minutes': 0,
                    'clear-on-logout': false,
                    'synergy-file-bridge': true,
                    'synergy-file-auto-stage-output': true,
                }),
                forbiddenSwitchTitles: ['Drop & Transform (Shelf ↔ File)'],
            },
            {
                uuid: 'clip@nomon.local',
                name: 'Nomon Clip',
                settings: createMockGSettings({
                    'toggle-clip-shortcut': ['<Super>v'],
                    'max-history-items': 100,
                    'max-text-bytes': 65536,
                    'max-image-bytes': 5242880,
                    'synergy-shelf-bridge': true,
                }),
                forbiddenSwitchTitles: [],
            },
            {
                uuid: 'focus@nomon.local',
                name: 'Nomon Focus',
                settings: createMockGSettings({
                    'display-mode': 'companion',
                    'focus-duration-min': 25,
                    'short-break-min': 5,
                    'long-break-min': 15,
                    'break-alert-mode': 'banner',
                    'pause-on-lockscreen': false,
                    'auto-resume-after-unlock': false,
                    'synergy-inset-focus-mode': false,
                    'synergy-inset-focus-profile': 'zen',
                    'synergy-salah-aware': false,
                    'synergy-salah-buffer-minutes': 3,
                    'toggle-focus-shortcut': ['<Super><Alt>f'],
                }),
                forbiddenSwitchTitles: [],
            },
        ];

        for (const item of cases) {
            const tracker = new ResourceTracker();
            let jumpCalls = 0;
            const built = buildExtensionSettingsPage({
                uuid: item.uuid,
                extension: makeExt(item.uuid, item.name),
                settings: item.settings,
                tracker,
                callbacks: {
                    onOpenIntegrations: () => {
                        jumpCalls += 1;
                    },
                },
            });
            assert(built?.widget, `Expected widget for ${item.uuid}`);
            assertEqual(typeof built.onSynergyUpdate, 'function', `Expected onSynergyUpdate for ${item.uuid}`);

            const switchRows = findWidgets(built.widget, w => w instanceof Adw.SwitchRow);
            for (const forbidden of item.forbiddenSwitchTitles) {
                assert(
                    !switchRows.some(r => r.title === forbidden),
                    `${item.uuid} must not render duplicated bridge SwitchRow "${forbidden}"`
                );
            }

            const buttons = findWidgets(built.widget, w => w instanceof Gtk.Button);
            const jumpBtn = buttons.find(b => b.label === 'Open Integrations');
            assert(Boolean(jumpBtn), `${item.uuid} must render an "Open Integrations" button`);
            jumpBtn.emit('clicked');
            assertEqual(jumpCalls, 1, `${item.uuid} Open Integrations button must invoke onOpenIntegrations`);

            tracker.dispose();
            assertEqual(item.settings._listenerCount(), 0, `${item.uuid} must disconnect all GSettings listeners`);
        }
    });

    test('Shelf and Focus sub-option sensitivity tracks parent synergy bridge toggles live', () => {
        if (!ensureAdwDisplayReady())
            return;

        // Shelf: synergy-file-auto-stage-output -> synergy-file-bridge
        const shelfTracker = new ResourceTracker();
        const shelfSettings = createMockGSettings({
            'slot-count': 5,
            'overflow-policy': 'fifo',
            'synergy-file-bridge': false,
            'synergy-file-auto-stage-output': true,
        });
        const shelfBuilt = buildExtensionSettingsPage({
            uuid: 'shelf@nomon.local',
            extension: makeExt('shelf@nomon.local', 'Nomon Shelf'),
            settings: shelfSettings,
            tracker: shelfTracker,
        });
        const shelfSwitchRows = findWidgets(shelfBuilt.widget, w => w instanceof Adw.SwitchRow);
        const autoStageRow = shelfSwitchRows.find(r => r.title === 'Auto-stage Transformed Outputs');
        assert(Boolean(autoStageRow), 'Expected Auto-stage Transformed Outputs SwitchRow');
        assertEqual(autoStageRow.sensitive, false, 'Auto-stage row must start insensitive when synergy-file-bridge is false');

        shelfSettings.set_boolean('synergy-file-bridge', true);
        assertEqual(autoStageRow.sensitive, true, 'Auto-stage row must become sensitive when synergy-file-bridge turns on');

        shelfSettings.set_boolean('synergy-file-bridge', false);
        assertEqual(autoStageRow.sensitive, false, 'Auto-stage row must turn insensitive again when synergy-file-bridge turns off');
        shelfTracker.dispose();
        assertEqual(shelfSettings._listenerCount(), 0);

        // Focus: synergy-inset-focus-profile -> synergy-inset-focus-mode & synergy-salah-buffer-minutes -> synergy-salah-aware
        const focusTracker = new ResourceTracker();
        const focusSettings = createMockGSettings({
            'display-mode': 'companion',
            'focus-duration-min': 25,
            'short-break-min': 5,
            'long-break-min': 15,
            'break-alert-mode': 'banner',
            'pause-on-lockscreen': false,
            'auto-resume-after-unlock': false,
            'synergy-inset-focus-mode': false,
            'synergy-inset-focus-profile': 'zen',
            'synergy-salah-aware': false,
            'synergy-salah-buffer-minutes': 3,
            'toggle-focus-shortcut': ['<Super><Alt>f'],
        });
        const focusBuilt = buildExtensionSettingsPage({
            uuid: 'focus@nomon.local',
            extension: makeExt('focus@nomon.local', 'Nomon Focus'),
            settings: focusSettings,
            tracker: focusTracker,
        });
        const insetProfileRow = findWidgets(focusBuilt.widget, w => w instanceof Adw.ComboRow)
            .find(r => r.title === 'Inset Focus Layout Profile');
        const salahBufferRow = findWidgets(focusBuilt.widget, w => w instanceof Adw.SpinRow)
            .find(r => r.title === 'Prayer Buffer (min)');

        assert(Boolean(insetProfileRow) && Boolean(salahBufferRow), 'Expected Focus integration sub-option rows');
        assertEqual(insetProfileRow.sensitive, false, 'Inset profile row must be insensitive when synergy-inset-focus-mode is false');
        assertEqual(salahBufferRow.sensitive, false, 'Prayer buffer row must be insensitive when synergy-salah-aware is false');

        focusSettings.set_boolean('synergy-inset-focus-mode', true);
        assertEqual(insetProfileRow.sensitive, true, 'Inset profile row must activate live when bridge enables');
        assertEqual(salahBufferRow.sensitive, false, 'Prayer buffer row must stay insensitive independently');

        focusSettings.set_boolean('synergy-salah-aware', true);
        assertEqual(salahBufferRow.sensitive, true, 'Prayer buffer row must activate live when bridge enables');

        focusSettings.set_boolean('synergy-inset-focus-mode', false);
        assertEqual(insetProfileRow.sensitive, false);

        focusTracker.dispose();
        assertEqual(focusSettings._listenerCount(), 0);
    });

    test('NomonManagerWindow wires Open Integrations button to switch active hub to synergy', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const app = new Adw.Application({application_id: 'local.nomon.Manager.TestIntegrationsJump'});
        const clipSettings = createMockGSettings({
            'toggle-clip-shortcut': ['<Super>v'],
            'max-history-items': 100,
            'max-text-bytes': 65536,
            'max-image-bytes': 5242880,
            'synergy-shelf-bridge': true,
        });
        const hubChanges = [];
        const win = new NomonManagerWindow({
            application: app,
            tracker,
            previewRegistry: createNomonPreviewRegistry(),
            callbacks: {
                onGetExtensionSettings: () => clipSettings,
                onHubChanged: hubId => hubChanges.push(hubId),
            },
        });

        const exts = [
            makeExt('clip@nomon.local', 'Nomon Clip'),
            makeExt('shelf@nomon.local', 'Nomon Shelf'),
        ];
        win.renderState(exts, 'clip@nomon.local', {shellConnected: true, userExtensionsDisabled: false});
        assertEqual(win.openExtensionSettings('clip@nomon.local'), true);

        const jumpBtn = findWidgets(win._embeddedSettingsContainer, w => w instanceof Gtk.Button)
            .find(b => b.label === 'Open Integrations');
        assert(Boolean(jumpBtn), 'Expected Open Integrations button inside mounted Clip settings');
        jumpBtn.emit('clicked');

        assertEqual(win.getActiveHub(), 'synergy', 'Clicking Open Integrations must switch active hub to synergy');
        assert(hubChanges.includes('synergy'), 'Expected onHubChanged to fire with synergy');

        tracker.dispose();
        assertEqual(clipSettings._listenerCount(), 0);
    });

    test('Touchpad App Profiles share logic via shared/ and support preset add, toggle, delete, and cap in Manager', () => {
        assertEqual(APP_PROFILE_TEMPLATES, EXT_APP_PROFILE_TEMPLATES, 'Extension must re-export shared APP_PROFILE_TEMPLATES');
        assertEqual(parseAppProfiles, extParseAppProfiles, 'Extension must re-export shared parseAppProfiles');

        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const toasts = [];
        const settings = createMockGSettings({
            'toggle-touchpad-shortcut': ['<Super>z'],
            'input-mode': 'auto',
            'activation-mode': 'hybrid',
            'grid-layout': '2x3',
            'app-profiles': '[]',
        });

        const built = buildExtensionSettingsPage({
            uuid: 'touchpad@nomon.local',
            extension: makeExt('touchpad@nomon.local', 'Nomon Touchpad'),
            settings,
            tracker,
            callbacks: {
                onToast: msg => toasts.push(msg),
            },
        });

        const stack = findWidgets(built.widget, w => w instanceof Adw.ViewStack)[0];
        assert(Boolean(stack), 'Expected Adw.ViewStack on Touchpad settings page');
        const profilesPage = stack.get_child_by_name('profiles');
        assert(Boolean(profilesPage), 'Expected App Profiles tab in Touchpad ViewStack');

        // Empty state initially
        const initialRows = findWidgets(profilesPage, w => w instanceof Adw.ActionRow);
        assert(
            initialRows.some(r => r.title === 'No custom app profiles'),
            'Expected empty state row when app-profiles is empty'
        );

        // Click a preset button in the Add Preset popover
        const menuBtn = findWidgets(profilesPage, w => w instanceof Gtk.MenuButton)
            .find(b => b.label === 'Add Preset');
        assert(Boolean(menuBtn), 'Expected Add Preset MenuButton');
        const popoverButtons = findWidgets(menuBtn.popover.child, w => w instanceof Gtk.Button);
        const browserPresetBtn = popoverButtons.find(b => b.label === 'Browser');
        assert(Boolean(browserPresetBtn), 'Expected Browser preset button');
        browserPresetBtn.emit('clicked');

        let stored = parseAppProfiles(settings.get_string('app-profiles'));
        assertEqual(stored.length, 1, 'Adding preset must write 1 profile to app-profiles');
        assertEqual(stored[0].name, 'Browser');
        assertEqual(stored[0].enabled, true);

        // Toggle enabled switch off on the rendered profile row
        const profileRow = findWidgets(profilesPage, w => w instanceof Adw.ActionRow)
            .find(r => r.title === 'Browser');
        assert(Boolean(profileRow), 'Expected rendered Browser profile ActionRow');
        const rowSwitch = findWidgets(profileRow, w => w instanceof Gtk.Switch)[0];
        assert(Boolean(rowSwitch), 'Expected enable/disable Gtk.Switch on profile row');
        rowSwitch.active = false;

        stored = parseAppProfiles(settings.get_string('app-profiles'));
        assertEqual(stored[0].enabled, false, 'Toggling profile switch must update enabled in app-profiles');

        // Delete profile via delete button
        const refreshedRow = findWidgets(profilesPage, w => w instanceof Adw.ActionRow)
            .find(r => r.title === 'Browser');
        const deleteBtn = findWidgets(refreshedRow, w => w instanceof Gtk.Button)
            .find(b => b.icon_name === 'user-trash-symbolic');
        assert(Boolean(deleteBtn), 'Expected delete button on profile row');
        deleteBtn.emit('clicked');

        stored = parseAppProfiles(settings.get_string('app-profiles'));
        assertEqual(stored.length, 0, 'Deleting profile must remove it from app-profiles');
        assert(toasts.some(t => t.includes('Removed profile')), 'Deleting profile must emit toast feedback');

        // Enforce MAX_APP_PROFILES cap on Add buttons
        const fullList = Array.from({length: MAX_APP_PROFILES}, (_v, i) => ({
            id: `p-${i}`,
            name: `Profile ${i}`,
            matchClasses: [`app-${i}`],
            enabled: true,
            edgeOverrides: {},
            gridOverrides: {},
        }));
        settings.set_string('app-profiles', serializeAppProfiles(fullList));

        const addBtn = findWidgets(profilesPage, w => w instanceof Gtk.Button)
            .find(b => b.label === 'Add Profile');
        assertEqual(addBtn.sensitive, false, 'Add Profile must be insensitive at MAX_APP_PROFILES');
        assertEqual(menuBtn.sensitive, false, 'Add Preset must be insensitive at MAX_APP_PROFILES');

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0, 'Touchpad settings page must leak zero GSettings listeners');
    });

    test('pause-on-lockscreen -> auto-resume-after-unlock is unified between focusSetupDialog and focusSettingsPage and shares DURATION_PRESETS', () => {
        assertEqual(SHARED_DURATION_PRESETS, FOCUS_DURATION_PRESETS, 'Focus must share exact DURATION_PRESETS reference');
        assertDeepEqual(resolveLockscreenAutoResumeState(false, true), {sensitive: false, active: false});
        assertDeepEqual(resolveLockscreenAutoResumeState(true, true), {sensitive: true, active: true});
        assertDeepEqual(resolveLockscreenAutoResumeState(true, false), {sensitive: true, active: false});

        if (!ensureAdwDisplayReady())
            return;

        // 1. FocusSetupDialog
        const dialogTracker = new ResourceTracker();
        const setupDialog = new FocusSetupDialog({
            tracker: dialogTracker,
            shellConnected: true,
            hasSettings: true,
            initialValues: {
                pauseOnLockscreen: true,
                autoResumeAfterUnlock: true,
            },
        });
        setupDialog._pauseLockSwitch.set_active(false);
        assertEqual(setupDialog._autoResumeSwitch.get_sensitive(), false);
        assertEqual(setupDialog._autoResumeSwitch.get_active(), false);
        dialogTracker.dispose();

        // 2. focusSettingsPage
        const pageTracker = new ResourceTracker();
        const focusSettings = createMockGSettings({
            'display-mode': 'companion',
            'focus-duration-min': 25,
            'short-break-min': 5,
            'long-break-min': 15,
            'break-alert-mode': 'banner',
            'pause-on-lockscreen': true,
            'auto-resume-after-unlock': true,
            'toggle-focus-shortcut': ['<Super><Alt>f'],
        });
        const built = buildExtensionSettingsPage({
            uuid: 'focus@nomon.local',
            extension: makeExt('focus@nomon.local', 'Nomon Focus'),
            settings: focusSettings,
            tracker: pageTracker,
        });
        const switches = findWidgets(built.widget, w => w instanceof Adw.SwitchRow);
        const pauseRow = switches.find(r => r.title === 'Pause Timer on Lockscreen');
        const autoResumeRow = switches.find(r => r.title === 'Auto-resume After Unlock');
        assert(Boolean(pauseRow) && Boolean(autoResumeRow), 'Expected lockscreen SwitchRows');
        assertEqual(autoResumeRow.sensitive, true);
        assertEqual(autoResumeRow.active, true);

        pauseRow.active = false;
        assertEqual(autoResumeRow.sensitive, false, 'focusSettingsPage must make auto-resume insensitive when pause-on-lockscreen turns off');
        assertEqual(autoResumeRow.active, false, 'focusSettingsPage must turn auto-resume off when pause-on-lockscreen turns off');
        assertEqual(focusSettings.get_boolean('auto-resume-after-unlock'), false, 'focusSettingsPage must persist auto-resume-after-unlock=false');

        pageTracker.dispose();
        assertEqual(focusSettings._listenerCount(), 0);
    });

    test('standalone Focus exposes Open Full Settings in Manager and enforces pure layering across Manager settings', async () => {
        const [focusWinSrc, focusAppSrc, focusPageSrc, touchpadPageSrc, cardSrc] = await Promise.all([
            readTextFile('tools/focus/ui/focusWindow.js'),
            readTextFile('tools/focus.js'),
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/touchpadSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/integrationsCard.js'),
        ]);

        assert(
            focusWinSrc.includes("appMenu.append('Open Full Settings in Manager', 'app.open-manager-settings')") ||
            focusWinSrc.includes("appMenu.append(t('Open Full Settings in Manager'), 'app.open-manager-settings')"),
            'focusWindow.js must add Open Full Settings in Manager menu item'
        );
        assert(
            focusAppSrc.includes("new Gio.SimpleAction({name: 'open-manager-settings'})") &&
            focusAppSrc.includes("launchManagerFn('focus'") &&
            focusAppSrc.includes("from '../shared/prefsBridge.js'"),
            'tools/focus.js must wire open-manager-settings Gio.SimpleAction to launchNomonManager("focus")'
        );
        assert(
            !focusAppSrc.includes('spawn_command_line_async'),
            'tools/focus.js must not use shell execution to launch Manager'
        );
        assert(
            focusPageSrc.includes("from '../../../../shared/focusPresetLogic.js'") &&
            !focusPageSrc.includes("id: '25-5'"),
            'focusSettingsPage.js must import DURATION_PRESETS from shared/focusPresetLogic.js without duplicating it'
        );
        for (const [label, src] of [
            ['touchpadSettingsPage.js', touchpadPageSrc],
            ['integrationsCard.js', cardSrc],
        ]) {
            assert(!/from\s+['"](?:\.\.\/)+services\//.test(src), `${label} must not import from services/`);
            assert(!/from\s+['"][^'"]*extensions\//.test(src), `${label} must not import from extensions/`);
        }
    });
});
