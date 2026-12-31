/**
 * tests/phase3LiveActivityAndProfiles.test.js
 *
 * Unit and contract tests for Phase 3:
 * - extensions/island/logic/liveActivityLogic.js
 * - extensions/island/services/islandDbusService.js (org.nomon.Island D-Bus contract)
 * - extensions/inset/logic/workspaceProfileLogic.js
 * - extensions/inset/services/insetDbusService.js workspace profile integration
 * - Schema, unidirectional layering, GPU animation safety, and UI parity contracts
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    COMPLETE_PULSE_MS,
    DEFAULT_ACTIVITY_ICON,
    LiveActivityStore,
    MAX_ACTIVE_ACTIVITIES,
    MAX_LABEL_LENGTH,
    MAX_PAYLOAD_BYTES,
    formatActivityProgressPercent,
    isActivityIndeterminate,
    sanitizeActivityId,
    sanitizeActivityPayload,
} from '../extensions/island/logic/liveActivityLogic.js';
import {
    ISLAND_DBUS_INTERFACE,
    ISLAND_DBUS_NAME,
    ISLAND_DBUS_PATH,
    IslandDbusService,
} from '../extensions/island/services/islandDbusService.js';
import {
    BUILT_IN_WORKSPACE_PROFILES,
    MAX_CUSTOM_PROFILES,
    PROFILE_KEYBINDING_KEYS,
    applyProfileGaps,
    deleteCustomProfile,
    findProfileById,
    getAllWorkspaceProfiles,
    getNextCycleProfile,
    parseCustomProfilesJson,
    parseWorkspaceProfileBindings,
    resolveProfileForWorkspace,
    sanitizeGapsOverride,
    sanitizePinnedWorkspaces,
    sanitizeWorkspaceProfile,
    serializeCustomProfilesJson,
    serializeWorkspaceProfileBindings,
    slugifyProfileName,
    upsertCustomProfile,
} from '../extensions/inset/logic/workspaceProfileLogic.js';
import {
    InsetDbusService,
    resolveInsetProfile,
} from '../extensions/inset/services/insetDbusService.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    assert,
    assertDeepEqual,
    assertEqual,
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

describe('Phase 3 Island Live Activity Logic (liveActivityLogic.js)', () => {
    test('sanitizeActivityPayload validates, clamps, strips control chars, and rejects invalid inputs', () => {
        const clean = sanitizeActivityPayload(JSON.stringify({
            id: 'nomon-file-1',
            source: 'nomon-file\n\t',
            label: '  Converting\u0000  ' + 'x'.repeat(80),
            iconName: 'bad icon/name!',
            progress: 1.7,
            priority: 150,
            ttlMs: 10,
            status: 'active',
        }), {nowMs: 1000});

        assert(clean !== null, 'valid payload must sanitize cleanly');
        assertEqual(clean.id, 'nomon-file-1');
        assertEqual(clean.source, 'nomon-file');
        assertEqual(clean.label.length, MAX_LABEL_LENGTH);
        assertEqual(clean.iconName, DEFAULT_ACTIVITY_ICON);
        assertEqual(clean.progress, 1);
        assertEqual(clean.priority, 100);
        assertEqual(clean.ttlMs, 1000);
        assertEqual(clean.expiresAtMs, 2000);

        const indeterminate = sanitizeActivityPayload({
            id: 'archive-job',
            label: 'Archiving 4 files',
            progress: null,
        }, {nowMs: 5000});
        assertEqual(indeterminate.progress, null);
        assertEqual(isActivityIndeterminate(indeterminate), true);
        assertEqual(formatActivityProgressPercent(indeterminate.progress), '');
        assertEqual(formatActivityProgressPercent(0.654), '65%');

        const done = sanitizeActivityPayload({
            id: 'done-job',
            label: 'Done',
            status: 'done',
            ttlMs: 60000,
        }, {nowMs: 2000});
        assertEqual(done.progress, 1);
        assertEqual(done.ttlMs, COMPLETE_PULSE_MS);
        assertEqual(done.expiresAtMs, 2000 + COMPLETE_PULSE_MS);

        assertEqual(sanitizeActivityId('../bad id'), null);
        assertEqual(sanitizeActivityPayload(null), null);
        assertEqual(sanitizeActivityPayload('{broken'), null);
        assertEqual(sanitizeActivityPayload({id: 'ok', label: '   '}), null);
        assertEqual(sanitizeActivityPayload({id: 'ok', label: 'hi', progress: NaN}), null);
        assertEqual(sanitizeActivityPayload('x'.repeat(MAX_PAYLOAD_BYTES + 1)), null);
    });

    test('LiveActivityStore enforces priority ordering, bounded capacity, and TTL expiry', () => {
        let now = 1000;
        const store = new LiveActivityStore({
            maxActivities: 3,
            nowMs: () => now,
        });

        assertEqual(store.upsert({id: 'a', label: 'Low', priority: 10, ttlMs: 5000}).ok, true);
        now = 1010;
        assertEqual(store.upsert({id: 'b', label: 'Mid', priority: 50, ttlMs: 5000}).ok, true);
        now = 1020;
        assertEqual(store.upsert({id: 'c', label: 'High', priority: 80, ttlMs: 5000}).ok, true);

        assertEqual(store.selectActive().id, 'c');
        assertEqual(store.getSnapshot().count, 3);

        // Strictly lower priority at capacity is rejected
        const rejected = store.upsert({id: 'd', label: 'Very Low', priority: 5, ttlMs: 5000});
        assertEqual(rejected.ok, false);
        assertEqual(rejected.reason, 'capacity-exceeded');
        assertEqual(store.getSnapshot().count, 3);

        // Higher or equal priority evicts the lowest-priority entry ('a')
        now = 1030;
        const inserted = store.upsert({id: 'e', label: 'New Mid', priority: 50, ttlMs: 2000});
        assertEqual(inserted.ok, true);
        assertEqual(store.getSnapshot().count, 3);
        const ids = store.getSnapshot().items.map(i => i.id);
        assert(!ids.includes('a'), 'lowest priority entry must be evicted');
        assert(ids.includes('e'), 'new entry must be inserted');

        // Next expiry is 'e' at 3030ms
        assertEqual(store.getNextExpiryMs(1030), 2000);

        // Advance past 'e' TTL -> pruned cleanly
        now = 3100;
        const pruned = store.pruneExpired(now);
        assertDeepEqual(pruned.removedIds, ['e']);
        assertEqual(pruned.count, 2);
        assertEqual(store.selectActive(now).id, 'c');

        // Explicit clear removes 'c', leaving 'b'
        const cleared = store.clear('c', now);
        assertEqual(cleared.ok, true);
        assertEqual(cleared.removed, true);
        assertEqual(store.selectActive(now).id, 'b');

        // Default max constant matches bounded expectation
        assertEqual(MAX_ACTIVE_ACTIVITIES, 8);
    });
});

describe('Phase 3 org.nomon.Island D-Bus Service Contract', () => {
    test('enforces local sender verification, rate limit, payload bounds, signal emission, and TTL cleanup', () => {
        let now = 10_000;
        const tracker = new ResourceTracker();
        const callbacks = [];
        const emitted = [];

        const exported = {
            emit_signal: (name, variant) => emitted.push({name, payload: variant.deepUnpack()[0]}),
            unexport: () => {},
        };

        const service = new IslandDbusService(tracker, {
            onActivityChanged: (active, snapshot) => callbacks.push({active, count: snapshot.count}),
            exported,
            autoExport: false,
            maxMutationsPerWindow: 3,
            rateWindowMs: 1000,
            nowMs: () => now,
            getLocalUniqueName: () => ':1.200',
        });

        assertEqual(ISLAND_DBUS_NAME, 'org.nomon.Island');
        assertEqual(ISLAND_DBUS_PATH, '/org/nomon/Island');
        assertEqual(ISLAND_DBUS_INTERFACE, 'org.nomon.Island');

        // Spoofed external sender rejected
        const spoofSet = createMockInvocation(':1.999');
        service._impl.SetActivityAsync([JSON.stringify({id: 'job-1', label: 'Spoof'})], spoofSet);
        assertEqual(spoofSet.getReply().deepUnpack()[0], false);
        assertEqual(service.getState().count, 0);

        // Oversized payload rejected (consumes a mutation slot)
        const bigInv = createMockInvocation(':1.200');
        service._impl.SetActivityAsync(['x'.repeat(MAX_PAYLOAD_BYTES + 10)], bigInv);
        assertEqual(bigInv.getReply().deepUnpack()[0], false);

        // Valid SetActivity succeeds
        const setInv = createMockInvocation(':1.200');
        service._impl.SetActivityAsync([JSON.stringify({
            id: 'file-1',
            source: 'nomon-file',
            label: 'Converting 1/3',
            progress: 0.33,
            ttlMs: 2000,
        })], setInv);
        assertEqual(setInv.getReply().deepUnpack()[0], true);
        assertEqual(service.getState().active.id, 'file-1');
        assertEqual(emitted.length, 1);
        assertEqual(emitted[0].name, 'ActivityChanged');
        assertEqual(JSON.parse(service._impl.GetState()).active.label, 'Converting 1/3');

        // Valid ClearActivity rejects spoofed sender
        const spoofClear = createMockInvocation(':1.777');
        service._impl.ClearActivityAsync(['file-1'], spoofClear);
        assertEqual(spoofClear.getReply().deepUnpack()[0], false);
        assertEqual(service.getState().count, 1);

        // 3rd valid mutation in window succeeds (update progress)
        const updateInv = createMockInvocation(':1.200');
        service._impl.SetActivityAsync([JSON.stringify({
            id: 'file-1',
            label: 'Converting 2/3',
            progress: 0.66,
            ttlMs: 2000,
        })], updateInv);
        assertEqual(updateInv.getReply().deepUnpack()[0], true);

        // 4th mutation inside 1000ms window is rate-limited
        const limitedInv = createMockInvocation(':1.200');
        service._impl.SetActivityAsync([JSON.stringify({
            id: 'file-1',
            label: 'Converting 3/3',
            progress: 1,
        })], limitedInv);
        assertEqual(limitedInv.getReply().deepUnpack()[0], false);

        // Advance beyond TTL -> pruneExpired clears stale activity automatically
        now = 12_500;
        const pruned = service.pruneExpired();
        assertDeepEqual(pruned.removedIds, ['file-1']);
        assertEqual(service.getState().active, null);
        assertEqual(callbacks[callbacks.length - 1].active, null);

        tracker.dispose();
        assertEqual(service.getState().available, false);
    });
});

describe('Phase 3 Inset Workspace Profiles (workspaceProfileLogic.js)', () => {
    test('exports built-in templates and profile keybindings cleanly', () => {
        const ids = BUILT_IN_WORKSPACE_PROFILES.map(p => p.id);
        assertDeepEqual(ids, ['coding-65-35', 'equal-50-50', 'zen-focus', 'freeform']);
        assertEqual(PROFILE_KEYBINDING_KEYS.length, 5);
        assertEqual(findProfileById('coding')?.id, 'coding-65-35');
        assertEqual(findProfileById('zen')?.id, 'zen-focus');
    });

    test('validates, serializes, and round-trips custom profiles safely', () => {
        assertEqual(slugifyProfileName('  Ultrawide Coding! '), 'ultrawide-coding');
        assertDeepEqual(sanitizeGapsOverride({topGap: -5, innerGap: 200, sideGap: 'bad', bottomGap: 12}), {
            topGap: 0,
            innerGap: 128,
            bottomGap: 12,
        });
        assertDeepEqual(sanitizePinnedWorkspaces([3, 1, 1, -2, 99, 'x', 2]), [1, 2, 3]);

        assertEqual(sanitizeWorkspaceProfile({id: 'BAD ID', name: 'Nope'}), null);

        const customJson = serializeCustomProfilesJson([
            {id: 'coding-65-35', name: 'Should Be Ignored Builtin', autoTile: false},
            {
                id: 'writing',
                name: 'Writing',
                autoTile: true,
                insetEnabled: true,
                smartGaps: true,
                primaryRatio: 0.72,
                gapsOverride: {topGap: 20, bottomGap: 20, sideGap: 24, innerGap: 12},
                pinnedWorkspaces: [2, 0],
            },
        ]);
        const parsed = parseCustomProfilesJson(customJson);
        assertEqual(parsed.length, 1);
        assertEqual(parsed[0].id, 'writing');
        assertEqual(parsed[0].builtIn, false);
        assertEqual(parsed[0].primaryRatio, 0.72);
        assertDeepEqual(parsed[0].pinnedWorkspaces, [0, 2]);
        assertDeepEqual(parseCustomProfilesJson('{broken'), []);

        // Upsert rejects built-in ID collision
        const collision = upsertCustomProfile(parsed, {id: 'zen-focus', name: 'Evil'});
        assertEqual(collision.ok, false);
        assertEqual(collision.reason, 'reserved-builtin-id');

        // Delete protects built-ins and deletes custom
        assertEqual(deleteCustomProfile(parsed, 'freeform').ok, false);
        const deleted = deleteCustomProfile(parsed, 'writing');
        assertEqual(deleted.ok, true);
        assertEqual(deleted.removed, true);
        assertEqual(deleted.profiles.length, 0);

        // Enforce capacity cap
        const many = Array.from({length: MAX_CUSTOM_PROFILES + 5}, (_, i) => ({
            id: `p-${i}`,
            name: `Profile ${i}`,
            autoTile: true,
        }));
        assertEqual(parseCustomProfilesJson(serializeCustomProfilesJson(many)).length, MAX_CUSTOM_PROFILES);
    });

    test('resolves workspace bindings, pinnedWorkspaces precedence, cycling, and gap overrides', () => {
        const profiles = getAllWorkspaceProfiles([
            {
                id: 'research',
                name: 'Research',
                autoTile: true,
                primaryRatio: 0.55,
                pinnedWorkspaces: [1],
            },
        ]);
        const bindings = parseWorkspaceProfileBindings(serializeWorkspaceProfileBindings({
            '0': 'coding-65-35',
            '2': 'zen-focus',
            bad: 'freeform',
            '-1': 'freeform',
        }));

        assertEqual(resolveProfileForWorkspace(0, {profiles, bindings})?.id, 'coding-65-35');
        assertEqual(resolveProfileForWorkspace(1, {profiles, bindings})?.id, 'research');
        assertEqual(resolveProfileForWorkspace(2, {profiles, bindings})?.id, 'zen-focus');
        assertEqual(resolveProfileForWorkspace(3, {profiles, bindings}), null);
        assertEqual(resolveProfileForWorkspace(-1, {profiles, bindings}), null);

        // Explicit binding overrides pinnedWorkspaces
        const overrideBindings = {...bindings, '1': 'equal-50-50'};
        assertEqual(resolveProfileForWorkspace(1, {profiles, bindings: overrideBindings})?.id, 'equal-50-50');

        // Cycle wraps around
        assertEqual(getNextCycleProfile(profiles, null)?.id, 'coding-65-35');
        assertEqual(getNextCycleProfile(profiles, 'coding-65-35')?.id, 'equal-50-50');
        assertEqual(getNextCycleProfile(profiles, 'research')?.id, 'coding-65-35');

        // applyProfileGaps does not mutate input
        const base = {topGap: 8, bottomGap: 8, sideGap: 8, innerGap: 10, insetEnabled: true, smartGaps: false};
        const merged = applyProfileGaps(base, findProfileById('zen-focus', profiles));
        assertEqual(base.topGap, 8);
        assertEqual(merged.topGap, 16);
        assertEqual(merged.innerGap, 12);
        assertEqual(merged.smartGaps, true);
    });

    test('InsetDbusService resolves workspace profiles and custom profiles alongside legacy Focus IDs', () => {
        const customProfiles = getAllWorkspaceProfiles([
            {id: 'stream', name: 'Stream', autoTile: true, primaryRatio: 0.7, smartGaps: true},
        ]);
        assertEqual(resolveInsetProfile('zen', customProfiles)?.id, 'zen');
        assertEqual(resolveInsetProfile('coding-65-35', customProfiles)?.id, 'coding-65-35');
        assertEqual(resolveInsetProfile('equal-50-50', customProfiles)?.id, 'equal-50-50');
        assertEqual(resolveInsetProfile('stream', customProfiles)?.id, 'stream');
        assertEqual(resolveInsetProfile('nonexistent', customProfiles), null);

        const tracker = new ResourceTracker();
        let activeProfile = null;
        const service = new InsetDbusService(tracker, {
            getState: () => ({
                activeProfile,
                previousProfileActive: Boolean(activeProfile),
                insetEnabled: true,
                autoTile: true,
                smartGaps: false,
            }),
            getProfiles: () => customProfiles,
            getBindings: () => ({'0': 'coding-65-35'}),
            onApplyProfile: id => {
                activeProfile = id;
                return true;
            },
            onRestorePreviousProfile: () => {
                activeProfile = null;
                return true;
            },
            autoExport: false,
            getLocalUniqueName: () => ':1.300',
        });

        const inv = createMockInvocation(':1.300');
        service._impl.ApplyProfileAsync(['stream'], inv);
        assertEqual(inv.getReply().deepUnpack()[0], true);

        const state = JSON.parse(service._impl.GetState());
        assertEqual(state.activeProfile, 'stream');
        assert(state.availableProfiles.includes('coding-65-35'));
        assert(state.availableProfiles.includes('stream'));
        assertDeepEqual(state.workspaceBindings, {'0': 'coding-65-35'});

        tracker.dispose();
    });
});

describe('Phase 3 Architecture, Schema & Animation Contracts', () => {
    test('new logic modules stay pure JS and compactLiveActivityView uses GPU-only animations', () => {
        const liveLogic = readRepoFile('extensions/island/logic/liveActivityLogic.js');
        assert(!/from\s+['"](?:gi:\/\/|resource:\/\/\/|(?:\.\.\/)+(?:ui|services)\/)/.test(liveLogic),
            'liveActivityLogic.js must stay pure JS');

        const profileLogic = readRepoFile('extensions/inset/logic/workspaceProfileLogic.js');
        assert(!/from\s+['"](?:gi:\/\/|resource:\/\/\/|(?:\.\.\/)+(?:ui|services)\/)/.test(profileLogic),
            'workspaceProfileLogic.js must stay pure JS');

        const compactLive = readRepoFile('extensions/island/ui/compactLiveActivityView.js');
        const easeBlocks = compactLive.match(/\.ease\?\.\(\{[\s\S]*?\}\)/g) ?? [];
        for (const block of easeBlocks) {
            assert(!/\b(?:x|y|width|height)\s*:/.test(block),
                `compactLiveActivityView must never ease layout geometry: ${block}`);
        }

        const insetXml = readRepoFile('extensions/inset/schemas/org.gnome.shell.extensions.nomon-inset.gschema.xml');
        assert(insetXml.includes('name="workspace-profiles-json"'), 'schema must define workspace-profiles-json');
        assert(insetXml.includes('name="workspace-profile-bindings"'), 'schema must define workspace-profile-bindings');
        assert(insetXml.includes('name="active-workspace-profile"'), 'schema must define active-workspace-profile');
        assert(insetXml.includes('name="cycle-workspace-profile"'), 'schema must define cycle-workspace-profile');

        const settingsPage = readRepoFile('tools/manager/ui/settings/insetSettingsPage.js');
        assert(!/from\s+['"](?:\.\.\/)+services\//.test(settingsPage),
            'insetSettingsPage.js must not import from services/');
        assert(!/from\s+['"].*extensions\//.test(settingsPage),
            'insetSettingsPage.js must not import across extension boundaries');
        for (const builtIn of BUILT_IN_WORKSPACE_PROFILES) {
            assert(settingsPage.includes(`'${builtIn.id}'`),
                `insetSettingsPage.js must expose built-in profile ${builtIn.id}`);
        }
    });
});
