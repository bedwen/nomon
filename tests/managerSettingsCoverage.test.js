/**
 * tests/managerSettingsCoverage.test.js
 *
 * GSettings-to-Manager UI coverage and interactive binding tests for
 * Nomon Focus and Nomon Island embedded settings pages.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {EXT_STATE} from '../tools/manager/logic/extensionModel.js';
import {SYNERGY_BRIDGES} from '../tools/manager/logic/synergyModel.js';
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

function parseSchemaKeys(xml) {
    const keys = [];
    const re = /<key\s+name="([^"]+)"/g;
    let match = re.exec(xml);
    while (match) {
        keys.push(match[1]);
        match = re.exec(xml);
    }
    return keys;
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

function makeExt(uuid, name) {
    return {
        uuid,
        slug: uuid.split('@')[0],
        name,
        displayName: name,
        description: `${name} test extension`,
        badgeLabel: null,
        versionLabel: 'v1.0',
        installedOnDisk: true,
        inRepo: true,
        enabled: true,
        hasPrefs: true,
        hasError: false,
        status: {
            label: 'Active',
            tone: 'active',
            detail: 'Enabled and running',
            isActive: true,
            canToggle: true,
            state: EXT_STATE.ACTIVE,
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

describe('Nomon Manager GSettings-UI Coverage (Focus & Island)', () => {
    test('every user-facing Focus and Island GSettings key is exposed in Manager UI', async () => {
        const [focusSchemaXml, islandSchemaXml, focusPageSrc, islandPageSrc, shelfPageSrc] = await Promise.all([
            readTextFile('extensions/focus/schemas/org.gnome.shell.extensions.nomon-focus.gschema.xml'),
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('tools/manager/ui/settings/shelfSettingsPage.js'),
        ]);

        const synergyKeysBySchema = new Map();
        for (const bridge of SYNERGY_BRIDGES) {
            if (!synergyKeysBySchema.has(bridge.schemaId))
                synergyKeysBySchema.set(bridge.schemaId, new Set());
            synergyKeysBySchema.get(bridge.schemaId).add(bridge.schemaKey);
        }

        // Internal-only keys intentionally omitted from user settings forms
        const focusInternalKeys = new Set(['setup-completed']);
        const focusSynergyKeys = synergyKeysBySchema.get('org.gnome.shell.extensions.nomon-focus') ?? new Set();
        const focusKeys = parseSchemaKeys(focusSchemaXml);
        assert(focusKeys.length > 0, 'Expected non-empty Focus schema key list');

        const missingFocusKeys = [];
        for (const key of focusKeys) {
            if (focusInternalKeys.has(key) || focusSynergyKeys.has(key))
                continue;
            if (!focusPageSrc.includes(`'${key}'`))
                missingFocusKeys.push(key);
        }
        assertDeepEqual(missingFocusKeys, [], 'All user-facing Focus GSettings keys must be exposed in focusSettingsPage.js');

        // Explicitly verify the 2 newly exposed Focus synergy configuration keys
        assert(focusPageSrc.includes("'synergy-inset-focus-profile'"),
            'focusSettingsPage.js must expose synergy-inset-focus-profile');
        assert(focusPageSrc.includes("'synergy-salah-buffer-minutes'"),
            'focusSettingsPage.js must expose synergy-salah-buffer-minutes');

        // Island: toggle-shelf-shortcut is intentionally managed in shelfSettingsPage.js
        const islandDelegatedKeys = new Map([
            ['toggle-shelf-shortcut', shelfPageSrc],
        ]);
        const islandKeys = parseSchemaKeys(islandSchemaXml);
        assert(islandKeys.length > 0, 'Expected non-empty Island schema key list');

        const missingIslandKeys = [];
        for (const key of islandKeys) {
            const targetSrc = islandDelegatedKeys.get(key) ?? islandPageSrc;
            if (!targetSrc.includes(`'${key}'`))
                missingIslandKeys.push(key);
        }
        assertDeepEqual(missingIslandKeys, [], 'All user-facing Island GSettings keys must be exposed in Manager settings');

        // Explicitly verify the 2 newly exposed Island indicator visibility keys
        assert(islandPageSrc.includes("'show-workspace-indicator'"),
            'islandSettingsPage.js must expose show-workspace-indicator');
        assert(islandPageSrc.includes("'show-system-stats'"),
            'islandSettingsPage.js must expose show-system-stats');
    });

    test('focusSettingsPage binds synergy-inset-focus-profile and synergy-salah-buffer-minutes bidirectionally', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'display-mode': 'companion',
            'top-margin': 6,
            'default-tag': 'Deep Work',
            'focus-duration-min': 25,
            'short-break-min': 5,
            'long-break-min': 15,
            'sessions-before-long-break': 4,
            'daily-goal-sessions': 4,
            'auto-dnd': true,
            'break-alert-mode': 'banner',
            'pause-on-lockscreen': false,
            'auto-resume-after-unlock': false,
            'toggle-focus-shortcut': ['<Super><Alt>f'],
            'synergy-inset-focus-profile': 'coding',
            'synergy-salah-buffer-minutes': 7,
        });

        const built = buildExtensionSettingsPage({
            uuid: 'focus@nomon.local',
            extension: makeExt('focus@nomon.local', 'Nomon Focus'),
            settings,
            tracker,
        });
        assert(built && built.widget, 'Expected built Focus settings page');

        const comboRows = findWidgets(built.widget, w => w instanceof Adw.ComboRow);
        const profileRow = comboRows.find(r => r.title === 'Inset Focus Layout Profile');
        assert(Boolean(profileRow), 'Expected Inset Focus Layout Profile ComboRow');
        assertEqual(profileRow.get_selected(), 1, 'Expected initial selection to match coding (index 1)');

        profileRow.set_selected(3);
        assertEqual(settings.get_string('synergy-inset-focus-profile'), 'edge-to-edge');

        settings.set_string('synergy-inset-focus-profile', 'freeform');
        assertEqual(profileRow.get_selected(), 2, 'Expected external GSettings change to sync ComboRow');

        const spinRows = findWidgets(built.widget, w => w instanceof Adw.SpinRow);
        const bufferRow = spinRows.find(r => r.title === 'Prayer Buffer (Minutes)');
        assert(Boolean(bufferRow), 'Expected Prayer Buffer (Minutes) SpinRow');
        assertEqual(bufferRow.get_value(), 7, 'Expected initial prayer buffer to match GSettings');
        assertEqual(bufferRow.adjustment.lower, 0);
        assertEqual(bufferRow.adjustment.upper, 30);

        bufferRow.set_value(12);
        assertEqual(settings.get_int('synergy-salah-buffer-minutes'), 12);

        settings.set_int('synergy-salah-buffer-minutes', 0);
        assertEqual(bufferRow.get_value(), 0, 'Expected external GSettings change to sync SpinRow');

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0, 'Expected zero leaked Focus GSettings listeners');
    });

    test('islandSettingsPage binds show-workspace-indicator and show-system-stats with pill-items sync', () => {
        if (!ensureAdwDisplayReady())
            return;

        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'top-hugging-mode': false,
            'micro-pill-mode': false,
            'animation-speed': 1.0,
            'pill-items': ['workspace', 'media', 'clock', 'notifications', 'battery'],
            'expanded-sections': ['workspaces', 'volume'],
            'show-workspace-indicator': true,
            'workspace-indicator-style': 'numbers',
            'show-system-stats': false,
            'stats-show-temperature': false,
            'stats-update-interval': 2,
            'toggle-island-shortcut': ['<Super><Alt>i'],
        });

        const built = buildExtensionSettingsPage({
            uuid: 'island@nomon.local',
            extension: makeExt('island@nomon.local', 'Nomon Island'),
            settings,
            tracker,
        });
        assert(built && built.widget, 'Expected built Island settings page');

        const switchRows = findWidgets(built.widget, w => w instanceof Adw.SwitchRow);
        const comboRows = findWidgets(built.widget, w => w instanceof Adw.ComboRow);
        const wsSwitch = switchRows.find(r => r.title === 'Show Workspace Indicator');
        const statsSwitch = switchRows.find(r => r.title === 'Show System Stats');
        const wsStyleRow = comboRows.find(r => r.title === 'Workspace Indicator Style');

        assert(Boolean(wsSwitch), 'Expected Show Workspace Indicator SwitchRow');
        assert(Boolean(statsSwitch), 'Expected Show System Stats SwitchRow');
        assert(Boolean(wsStyleRow), 'Expected Workspace Indicator Style ComboRow');

        assertEqual(wsSwitch.active, true);
        assertEqual(statsSwitch.active, false);

        // Toggle show-system-stats ON -> appends 'stats' to pill-items (5 -> 6 items)
        statsSwitch.active = true;
        assertEqual(settings.get_boolean('show-system-stats'), true);
        assertDeepEqual(
            settings.get_strv('pill-items'),
            ['workspace', 'media', 'clock', 'notifications', 'battery', 'stats']
        );

        // Toggle show-workspace-indicator OFF -> removes 'workspace', keeps wsStyleRow sensitive
        wsSwitch.active = false;
        assertEqual(settings.get_boolean('show-workspace-indicator'), false);
        assertDeepEqual(
            settings.get_strv('pill-items'),
            ['media', 'clock', 'notifications', 'battery', 'stats']
        );
        assertEqual(wsStyleRow.sensitive, true, 'Workspace style row must remain sensitive independently');

        // Toggle show-workspace-indicator ON -> prepends 'workspace' at index 0
        wsSwitch.active = true;
        assertEqual(settings.get_boolean('show-workspace-indicator'), true);
        assertDeepEqual(
            settings.get_strv('pill-items'),
            ['workspace', 'media', 'clock', 'notifications', 'battery', 'stats']
        );

        // Toggle show-system-stats OFF -> removes 'stats'
        statsSwitch.active = false;
        assertEqual(settings.get_boolean('show-system-stats'), false);
        assertDeepEqual(
            settings.get_strv('pill-items'),
            ['workspace', 'media', 'clock', 'notifications', 'battery']
        );

        // MAX_PILL_ITEMS cap: when 6 non-stats items are active, enabling show-system-stats reverts to false
        settings.set_strv('pill-items', ['workspace', 'media', 'clock', 'notifications', 'battery', 'wifi']);
        statsSwitch.active = true;
        assertEqual(settings.get_boolean('show-system-stats'), false,
            'show-system-stats must revert to false when pill-items is already at MAX_PILL_ITEMS');
        assertEqual(statsSwitch.active, false);

        // MIN_PILL_ITEMS floor: when workspace is the sole item, disabling show-workspace-indicator reverts to true
        settings.set_strv('pill-items', ['workspace']);
        wsSwitch.active = false;
        assertEqual(settings.get_boolean('show-workspace-indicator'), true,
            'show-workspace-indicator must revert to true when workspace is the last pill item');
        assertEqual(wsSwitch.active, true);

        tracker.dispose();
        assertEqual(settings._listenerCount(), 0, 'Expected zero leaked Island GSettings listeners');
    });
});
