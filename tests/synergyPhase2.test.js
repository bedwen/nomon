/**
 * tests/synergyPhase2.test.js
 *
 * Unit and contract tests for Phase 2 cross-extension opt-in D-Bus synergy bridges:
 * - GSettings schema defaults (Shelf↔File ON, Clip↔Shelf ON, Focus↔Inset OFF, Salah↔Focus OFF)
 * - shared/dbusCompanionBridge.js sender verification & local pinning
 * - org.nomon.Inset D-Bus contract (ApplyProfile, RestorePreviousProfile, GetState, StateChanged)
 * - salahFocusLogic.js pure calculations & org.nomon.Salah state parsing
 * - Shelf ↔ File contract (OpenForUrisWithOptions, stageBackToShelf, ShelfManagerService.sendItemToNomonFile)
 * - Clip ↔ Shelf contract (ClipShelfBridgeService availability & AddText/AddFileUri/AddImageBase64)
 * - Nomon Manager synergyPage.js wiring & architectural boundary checks
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DbusCompanionBridge,
    isLocalSessionSender,
} from '../shared/dbusCompanionBridge.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {ClipShelfBridgeService} from '../extensions/clip/services/clipShelfBridgeService.js';
import {
    DbusTriggerService,
    parseOpenForUrisOptions,
} from '../extensions/file/services/dbusTriggerService.js';
import {FileProcessorService} from '../extensions/file/services/fileProcessorService.js';
import {
    computePrayerAdjustedDuration,
    formatPrayerSuggestionMessage,
    parseCountdownToMinutes,
    parseSalahStateForFocus,
} from '../extensions/focus/logic/salahFocusLogic.js';
import {
    INSET_DBUS_INTERFACE,
    INSET_DBUS_NAME,
    INSET_DBUS_PATH,
    InsetDbusService,
    resolveInsetProfile,
} from '../extensions/inset/services/insetDbusService.js';
import {ShelfDbusService} from '../extensions/shelf/services/shelfDbusService.js';
import {ShelfManagerService} from '../extensions/shelf/services/shelfManagerService.js';
import {projectShelfDbusState} from '../extensions/shelf/logic/shelfStoreLogic.js';
import {normalizeShelfRemoteState} from '../extensions/island/logic/shelfDropLogic.js';
import {
    SYNERGY_BRIDGES,
    resolveSynergyBridgeStates,
} from '../tools/manager/logic/synergyModel.js';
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

function createMockGSettings(initial = {}) {
    const data = new Map(Object.entries(initial));
    const listeners = new Map();

    const emit = key => {
        for (const cb of listeners.get(`changed::${key}`) ?? [])
            cb();
        for (const cb of listeners.get('changed') ?? [])
            cb();
    };

    return {
        settings_schema: {
            has_key: key => data.has(key),
        },
        get_boolean: key => Boolean(data.get(key)),
        get_int: key => Number(data.get(key) ?? 0),
        get_string: key => String(data.get(key) ?? ''),
        set_boolean: (key, val) => {
            data.set(key, Boolean(val));
            emit(key);
        },
        set_int: (key, val) => {
            data.set(key, Number(val));
            emit(key);
        },
        set_string: (key, val) => {
            data.set(key, String(val));
            emit(key);
        },
        connect: (signal, cb) => {
            if (!listeners.has(signal))
                listeners.set(signal, []);
            listeners.get(signal).push(cb);
            return listeners.get(signal).length;
        },
        disconnect: () => {},
    };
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

describe('Phase 2 Synergy GSettings Defaults & Schema Contracts', () => {
    test('Shelf ↔ File and Clip ↔ Shelf default ON; Focus ↔ Inset and Salah ↔ Focus default OFF', () => {
        const shelfXml = readRepoFile('extensions/shelf/schemas/org.gnome.shell.extensions.nomon-shelf.gschema.xml');
        assert(/<key name="synergy-file-bridge" type="b">\s*<default>true<\/default>/.test(shelfXml),
            'synergy-file-bridge must default to true');
        assert(/<key name="synergy-file-auto-stage-output" type="b">\s*<default>true<\/default>/.test(shelfXml),
            'synergy-file-auto-stage-output must default to true');

        const clipXml = readRepoFile('extensions/clip/schemas/org.gnome.shell.extensions.nomon-clip.gschema.xml');
        assert(/<key name="synergy-shelf-bridge" type="b">\s*<default>true<\/default>/.test(clipXml),
            'synergy-shelf-bridge must default to true');

        const focusXml = readRepoFile('extensions/focus/schemas/org.gnome.shell.extensions.nomon-focus.gschema.xml');
        assert(/<key name="synergy-inset-focus-mode" type="b">\s*<default>false<\/default>/.test(focusXml),
            'synergy-inset-focus-mode must default to false');
        assert(/<key name="synergy-inset-focus-profile" type="s">\s*<default>'zen'<\/default>/.test(focusXml),
            'synergy-inset-focus-profile must default to zen');
        assert(/<key name="synergy-salah-aware" type="b">\s*<default>false<\/default>/.test(focusXml),
            'synergy-salah-aware must default to false');
        assert(/<key name="synergy-salah-buffer-minutes" type="i">[\s\S]*?<default>3<\/default>/.test(focusXml),
            'synergy-salah-buffer-minutes must default to 3');
    });

    test('synergyModel defaults match GSettings schemas', () => {
        const byId = new Map(SYNERGY_BRIDGES.map(b => [b.id, b]));
        assertEqual(byId.get('shelf-file')?.defaultEnabled, true);
        assertEqual(byId.get('clip-shelf')?.defaultEnabled, true);
        assertEqual(byId.get('focus-inset')?.defaultEnabled, false);
        assertEqual(byId.get('salah-focus')?.defaultEnabled, false);
    });
});

describe('Phase 2 Shared D-Bus Companion Security Helper', () => {
    test('isLocalSessionSender accepts only exact local unique bus name', () => {
        assertEqual(isLocalSessionSender(createMockInvocation(':1.42'), () => ':1.42'), true);
        assertEqual(isLocalSessionSender(createMockInvocation(':1.99'), () => ':1.42'), false);
        assertEqual(isLocalSessionSender(createMockInvocation(''), () => ':1.42'), false);
        assertEqual(isLocalSessionSender(createMockInvocation(':1.42'), () => null), false);
        assertEqual(isLocalSessionSender(null, () => ':1.42'), false);
    });

    test('shared DbusCompanionBridge rejects spoofed owners and cleans up', () => {
        const tracker = new ResourceTracker();
        let appearedCb = null;
        let unwatched = false;
        const bridge = new DbusCompanionBridge(tracker, {
            extensionUuid: 'inset@nomon.local',
            dbusName: 'org.nomon.Inset',
            dbusPath: '/org/nomon/Inset',
            dbusInterface: 'org.nomon.Inset',
            createDbusProxy: async () => ({
                g_name_owner: ':1.42',
                connect: () => 1,
                disconnect: () => {},
            }),
            dbusCall: async () => new GLib.Variant('(s)', [':1.42']),
            watchBusName: (_t, _n, _f, appeared) => {
                appearedCb = appeared;
                return 7;
            },
            unwatchBusName: id => {
                if (id === 7)
                    unwatched = true;
            },
            getLocalUniqueName: () => ':1.42',
        });

        appearedCb?.(null, 'org.nomon.Inset', ':1.999');
        assertEqual(bridge.available, false);
        tracker.dispose();
        assertEqual(unwatched, true);
        assertEqual(bridge.disposed, true);
    });
});

describe('Phase 2 Focus ↔ Inset (org.nomon.Inset D-Bus Contract)', () => {
    test('resolveInsetProfile accepts allowlisted profiles and rejects arbitrary strings', () => {
        assertEqual(resolveInsetProfile('zen')?.id, 'zen');
        assertEqual(resolveInsetProfile('ZEN')?.id, 'zen');
        assertEqual(resolveInsetProfile('coding')?.id, 'coding');
        assertEqual(resolveInsetProfile('freeform')?.id, 'freeform');
        assertEqual(resolveInsetProfile('edge-to-edge')?.id, 'edge-to-edge');
        assertEqual(resolveInsetProfile('rm -rf /'), null);
        assertEqual(resolveInsetProfile('unknown-profile'), null);
        assertEqual(resolveInsetProfile(null), null);
    });

    test('InsetDbusService enforces local sender verification, applies/restores profile, and emits StateChanged', () => {
        const tracker = new ResourceTracker();
        const emitted = [];
        let state = {
            activeProfile: null,
            previousProfileActive: false,
            insetEnabled: true,
            autoTile: false,
            smartGaps: false,
        };
        let saved = null;

        const exported = {
            emit_signal: (name, variant) => emitted.push({name, payload: variant.deepUnpack()[0]}),
            unexport: () => {},
        };

        const service = new InsetDbusService(tracker, {
            getState: () => state,
            onApplyProfile: (profileId, profile) => {
                if (!saved) {
                    saved = {
                        insetEnabled: state.insetEnabled,
                        autoTile: state.autoTile,
                        smartGaps: state.smartGaps,
                    };
                }
                state = {
                    activeProfile: profileId,
                    previousProfileActive: true,
                    insetEnabled: profile.insetEnabled ?? state.insetEnabled,
                    autoTile: profile.autoTile ?? state.autoTile,
                    smartGaps: profile.smartGaps ?? state.smartGaps,
                };
                return true;
            },
            onRestorePreviousProfile: () => {
                if (!saved)
                    return false;
                state = {
                    activeProfile: null,
                    previousProfileActive: false,
                    ...saved,
                };
                saved = null;
                return true;
            },
            exported,
            autoExport: false,
            getLocalUniqueName: () => ':1.100',
        });

        assertEqual(INSET_DBUS_NAME, 'org.nomon.Inset');
        assertEqual(INSET_DBUS_PATH, '/org/nomon/Inset');
        assertEqual(INSET_DBUS_INTERFACE, 'org.nomon.Inset');

        // Reject spoofed external sender
        const spoofInv = createMockInvocation(':1.999');
        service._impl.ApplyProfileAsync(['zen'], spoofInv);
        assertEqual(spoofInv.getReply().deepUnpack()[0], false);
        assertEqual(state.activeProfile, null);

        // Reject invalid profile ID from valid sender
        const invalidInv = createMockInvocation(':1.100');
        service._impl.ApplyProfileAsync(['../bad'], invalidInv);
        assertEqual(invalidInv.getReply().deepUnpack()[0], false);

        // Apply valid profile from local shell sender
        const applyInv = createMockInvocation(':1.100');
        service._impl.ApplyProfileAsync(['zen'], applyInv);
        assertEqual(applyInv.getReply().deepUnpack()[0], true);
        assertEqual(state.activeProfile, 'zen');
        assertEqual(state.autoTile, true);
        assertEqual(state.smartGaps, true);
        assertEqual(emitted.length, 1);
        assertEqual(emitted[0].name, 'StateChanged');
        assertEqual(JSON.parse(emitted[0].payload).activeProfile, 'zen');

        // GetState reflects active profile
        const got = JSON.parse(service._impl.GetState());
        assertEqual(got.available, true);
        assertEqual(got.activeProfile, 'zen');
        assertEqual(got.previousProfileActive, true);

        // Restore rejects spoofed sender
        const spoofRestore = createMockInvocation(':1.888');
        service._impl.RestorePreviousProfileAsync(null, spoofRestore);
        assertEqual(spoofRestore.getReply().deepUnpack()[0], false);
        assertEqual(state.activeProfile, 'zen');

        // Restore succeeds for local sender
        const restoreInv = createMockInvocation(':1.100');
        service._impl.RestorePreviousProfileAsync(null, restoreInv);
        assertEqual(restoreInv.getReply().deepUnpack()[0], true);
        assertEqual(state.activeProfile, null);
        assertEqual(state.autoTile, false);
        assertEqual(state.smartGaps, false);
        assertEqual(emitted.length, 2);

        tracker.dispose();
    });
});

describe('Phase 2 Salah ↔ Focus (salahFocusLogic.js)', () => {
    test('computePrayerAdjustedDuration handles buffer, minimum session, and fitting sessions', () => {
        // 18 min remaining, 3 min buffer -> 15 min suggested for 25 min session
        assertDeepEqual(
            computePrayerAdjustedDuration({
                plannedMinutes: 25,
                minutesUntilNextPrayer: 18,
                bufferMinutes: 3,
                minSessionMinutes: 5,
                prayerName: 'Dhuhr',
            }),
            {
                shouldSuggest: true,
                suggestedMinutes: 15,
                prayerName: 'Dhuhr',
                minutesRemaining: 18,
            }
        );

        // Planned session already fits with buffer -> no suggestion
        assertEqual(
            computePrayerAdjustedDuration({
                plannedMinutes: 25,
                minutesUntilNextPrayer: 40,
                bufferMinutes: 3,
            }).shouldSuggest,
            false
        );

        // Exact fit -> no suggestion
        assertEqual(
            computePrayerAdjustedDuration({
                plannedMinutes: 25,
                minutesUntilNextPrayer: 28,
                bufferMinutes: 3,
            }).shouldSuggest,
            false
        );

        // Available time below minSessionMinutes -> no suggestion
        assertEqual(
            computePrayerAdjustedDuration({
                plannedMinutes: 25,
                minutesUntilNextPrayer: 7,
                bufferMinutes: 3,
                minSessionMinutes: 5,
            }).shouldSuggest,
            false
        );

        // Zero / negative values -> no suggestion
        assertEqual(
            computePrayerAdjustedDuration({
                plannedMinutes: 25,
                minutesUntilNextPrayer: 0,
                bufferMinutes: 3,
            }).shouldSuggest,
            false
        );
    });

    test('parseSalahStateForFocus supports exact nextPrayerRemainingMinutes, nextPrayerRemainingMs, and nextPrayerIn fallback', () => {
        assertDeepEqual(
            parseSalahStateForFocus(JSON.stringify({
                configured: true,
                nextPrayer: 'dhuhr',
                nextPrayerLabel: 'Dhuhr',
                nextPrayerRemainingMinutes: 18,
                nextPrayerIn: '00:18',
            })),
            {prayerName: 'Dhuhr', minutesUntilNextPrayer: 18}
        );

        assertDeepEqual(
            parseSalahStateForFocus(JSON.stringify({
                configured: true,
                nextPrayer: 'dhuhr',
                nextPrayerLabel: 'Dhuhr',
                nextPrayerRemainingMs: 17 * 60_000 + 5_000,
                nextPrayerIn: '00:18',
            })),
            {prayerName: 'Dhuhr', minutesUntilNextPrayer: 18}
        );

        assertDeepEqual(
            parseSalahStateForFocus({
                configured: true,
                nextPrayer: 'asr',
                nextPrayerLabel: 'Asr',
                nextPrayerIn: '01:15',
            }),
            {prayerName: 'Asr', minutesUntilNextPrayer: 75}
        );

        assertEqual(parseCountdownToMinutes('18m'), 18);
        assertEqual(parseSalahStateForFocus({configured: false}), null);
        assertEqual(parseSalahStateForFocus('not-json'), null);
        assertEqual(
            formatPrayerSuggestionMessage({
                prayerName: 'Dhuhr',
                minutesRemaining: 18,
                suggestedMinutes: 15,
            }),
            'Dhuhr in 18 min — run 15 min session instead?'
        );
    });
});

describe('Phase 2 Shelf ↔ File Contract (Drop & Transform)', () => {
    test('parseOpenForUrisOptions validates JSON and allowlists stageBackToShelf', () => {
        assertDeepEqual(parseOpenForUrisOptions('{"stageBackToShelf":true}'), {stageBackToShelf: true});
        assertDeepEqual(parseOpenForUrisOptions('{"stageBackToShelf":false}'), {stageBackToShelf: false});
        assertDeepEqual(parseOpenForUrisOptions('{"stageBackToShelf":"yes"}'), {stageBackToShelf: false});
        assertDeepEqual(parseOpenForUrisOptions('{invalid'), {stageBackToShelf: false});
        assertDeepEqual(parseOpenForUrisOptions(null), {stageBackToShelf: false});
    });

    test('DbusTriggerService.OpenForUrisWithOptions verifies sender for stageBackToShelf', () => {
        const tracker = new ResourceTracker();
        const calls = [];
        const service = new DbusTriggerService(tracker, {
            onOpenForUris: (uris, options) => calls.push({uris, options}),
            onClose: () => {},
            autoExport: false,
            cooldownMs: 0,
            getLocalUniqueName: () => ':1.50',
        });

        // External sender cannot trigger stageBackToShelf
        service.OpenForUrisWithOptionsAsync(
            [['file:///tmp/a.png'], JSON.stringify({stageBackToShelf: true})],
            createMockInvocation(':1.999')
        );
        assertEqual(calls.length, 1);
        assertEqual(calls[0].options.stageBackToShelf, false);

        // Local shell sender can trigger stageBackToShelf
        service.OpenForUrisWithOptionsAsync(
            [['file:///tmp/b.png'], JSON.stringify({stageBackToShelf: true})],
            createMockInvocation(':1.50')
        );
        assertEqual(calls.length, 2);
        assertEqual(calls[1].options.stageBackToShelf, true);

        tracker.dispose();
    });

    test('ShelfManagerService.sendItemToNomonFile respects synergy-file-bridge and auto-stage option', async () => {
        const tracker = new ResourceTracker();
        const settings = createMockGSettings({
            'slot-count': 5,
            'overflow-policy': 'fifo',
            'remove-on-drag-out': true,
            'max-image-size-mb': 10,
            'persist-items': false,
            'auto-expire-minutes': 0,
            'synergy-file-bridge': true,
            'synergy-file-auto-stage-output': true,
        });
        const forwarded = [];
        const storage = {
            loadItems: async () => [],
            saveItems: async () => {},
            deleteStateFile: async () => {},
            deleteImages: async () => {},
            cleanupOrphanImages: async () => {},
            checkFileExistsAsync: async () => ({exists: true, isDirectory: false}),
            getImagePath: () => null,
        };
        const manager = new ShelfManagerService(tracker, settings, storage, {
            openInNomonFile: async (uris, _c, opts) => {
                forwarded.push({uris, opts});
                return {ok: true, count: uris.length};
            },
        });

        const added = await manager.addFileUri('file:///tmp/sample.png');
        assertEqual(added.ok, true);

        const res = await manager.sendItemToNomonFile(added.item.id);
        assertEqual(res.ok, true);
        assertEqual(forwarded.length, 1);
        assertDeepEqual(forwarded[0].uris, ['file:///tmp/sample.png']);
        assertEqual(forwarded[0].opts.stageBackToShelf, true);

        // Toggle off synergy-file-bridge -> blocks sendItemToNomonFile
        settings.set_boolean('synergy-file-bridge', false);
        const disabledRes = await manager.sendItemToNomonFile(added.item.id);
        assertEqual(disabledRes.ok, false);
        assertEqual(disabledRes.reason, 'disabled');
        assertEqual(forwarded.length, 1);

        // State projection carries synergyFileBridge
        const projected = projectShelfDbusState(manager.getState());
        assertEqual(projected.synergyFileBridge, false);
        assertEqual(normalizeShelfRemoteState(projected).synergyFileBridge, false);

        // ShelfDbusService rejects spoofed SendItemToFile
        const dbus = new ShelfDbusService(tracker, {
            getState: () => manager.getState(),
            onSendItemToFile: id => manager.sendItemToNomonFile(id),
            autoExport: false,
            getLocalUniqueName: () => ':1.77',
        });
        const spoofInv = createMockInvocation(':1.123');
        dbus._impl.SendItemToFileAsync([added.item.id], spoofInv);
        assertEqual(JSON.parse(spoofInv.getReply().deepUnpack()[0]).reason, 'unauthorized');

        tracker.dispose();
    });

    test('FileProcessorService._stageOutputsToShelf stages clean outputs only when enabled', async () => {
        const tracker = new ResourceTracker();
        const stagedUris = [];
        const processor = new FileProcessorService(tracker, createMockGSettings({}), {}, {
            onStageToShelf: async uri => {
                stagedUris.push(uri);
            },
        });

        // Disabled -> skips
        await processor._stageOutputsToShelf(
            {ok: true, partial: false, outputPaths: ['/tmp/out.png']},
            {stageBackToShelf: false},
            null
        );
        assertEqual(stagedUris.length, 0);

        // Partial -> skips
        await processor._stageOutputsToShelf(
            {ok: true, partial: true, outputPaths: ['/tmp/out.png']},
            {stageBackToShelf: true},
            null
        );
        assertEqual(stagedUris.length, 0);

        // Clean + enabled -> stages URI
        const res = await processor._stageOutputsToShelf(
            {ok: true, partial: false, outputPaths: ['/tmp/out.png']},
            {stageBackToShelf: true},
            null
        );
        assertEqual(stagedUris.length, 1);
        assertEqual(stagedUris[0], 'file:///tmp/out.png');
        assertEqual(res.stagedToShelfCount, 1);

        tracker.dispose();
    });
});

describe('Phase 2 Clip ↔ Shelf Contract (Quick Stage)', () => {
    test('ClipShelfBridgeService auto-hides when toggle off or Shelf unavailable, and sends text/files/images', async () => {
        const tracker = new ResourceTracker();
        const settings = createMockGSettings({'synergy-shelf-bridge': true});
        const calls = [];
        const mockBridge = {
            available: false,
            call: async (method, opts) => {
                calls.push({method, args: opts.parameters.deepUnpack()});
                return new GLib.Variant('(s)', [JSON.stringify({ok: true})]);
            },
        };
        const availabilityEvents = [];
        const service = new ClipShelfBridgeService(tracker, settings, {
            resolveImagePath: name => `/tmp/${name}`,
            bridge: mockBridge,
            onAvailabilityChanged: avail => availabilityEvents.push(avail),
            readFileBytes: async () => new Uint8Array([137, 80, 78, 71]),
        });

        // Bus unavailable -> hidden
        assertEqual(service.isAvailable(), false);
        assertEqual((await service.sendItem({kind: 'text', text: 'hi'})).reason, 'shelf-unavailable');

        // Bus appears -> available
        mockBridge.available = true;
        service.notifyAvailabilityChanged();
        assertEqual(service.isAvailable(), true);
        assertDeepEqual(availabilityEvents, [true]);

        // Send text -> AddText
        const textRes = await service.sendItem({kind: 'text', text: 'hello shelf'});
        assertEqual(textRes.ok, true);
        assertEqual(calls[0].method, 'AddText');
        assertDeepEqual(calls[0].args, ['hello shelf', -1]);

        // Send file -> AddFileUri
        const fileRes = await service.sendItem({kind: 'files', uris: ['file:///tmp/doc.pdf']});
        assertEqual(fileRes.ok, true);
        assertEqual(calls[1].method, 'AddFileUri');
        assertDeepEqual(calls[1].args, ['file:///tmp/doc.pdf', -1]);

        // Send image -> AddImageBase64
        const imgRes = await service.sendItem({
            kind: 'image',
            imageFile: 'shot.png',
            mimeType: 'image/png',
            preview: 'Shot',
        });
        assertEqual(imgRes.ok, true);
        assertEqual(calls[2].method, 'AddImageBase64');
        assertEqual(calls[2].args[0], 'image/png');
        assertEqual(calls[2].args[1], GLib.base64_encode(new Uint8Array([137, 80, 78, 71])));
        assertEqual(calls[2].args[2], 'Shot');
        assertEqual(calls[2].args[3], -1);

        // Toggle setting OFF -> hidden & blocked
        settings.set_boolean('synergy-shelf-bridge', false);
        assertEqual(service.isAvailable(), false);
        assertDeepEqual(availabilityEvents, [true, false]);
        assertEqual((await service.sendItem({kind: 'text', text: 'blocked'})).reason, 'disabled');

        tracker.dispose();
    });
});

describe('Phase 2 Manager Synergy Wiring & Layering Boundaries', () => {
    test('resolveSynergyBridgeStates reflects live schema values and companion readiness', () => {
        const extensions = [
            {uuid: 'shelf@nomon.local', name: 'Shelf', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'file@nomon.local', name: 'File', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'clip@nomon.local', name: 'Clip', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'focus@nomon.local', name: 'Focus', installedOnDisk: true, status: {isActive: false}},
            {uuid: 'inset@nomon.local', name: 'Inset', installedOnDisk: true, status: {isActive: true}},
            {uuid: 'salah@nomon.local', name: 'Salah', installedOnDisk: false, status: {isActive: false}},
        ];
        const schemaValues = {
            'org.gnome.shell.extensions.nomon-shelf': {'synergy-file-bridge': false},
            'org.gnome.shell.extensions.nomon-clip': {'synergy-shelf-bridge': true},
            'org.gnome.shell.extensions.nomon-focus': {
                'synergy-inset-focus-mode': true,
                'synergy-salah-aware': false,
            },
        };
        const states = resolveSynergyBridgeStates(extensions, {schemaValues});
        const byId = new Map(states.map(s => [s.id, s]));

        assertEqual(byId.get('shelf-file').availabilityTone, 'ready');
        assertEqual(byId.get('shelf-file').enabled, false);
        assertEqual(byId.get('shelf-file').schemaReady, true);

        assertEqual(byId.get('clip-shelf').availabilityTone, 'ready');
        assertEqual(byId.get('clip-shelf').enabled, true);

        assertEqual(byId.get('focus-inset').availabilityTone, 'inactive');
        assertEqual(byId.get('focus-inset').enabled, true);

        assertEqual(byId.get('salah-focus').availabilityTone, 'missing');
        assertEqual(byId.get('salah-focus').enabled, false);
    });

    test('new Phase 2 modules obey strict unidirectional layering', () => {
        const salahLogic = readRepoFile('extensions/focus/logic/salahFocusLogic.js');
        assert(!/from\s+['"](?:gi:\/\/|resource:\/\/\/|(?:\.\.\/)+(?:ui|services)\/)/.test(salahLogic),
            'salahFocusLogic.js must stay pure JS');

        const shelfUi = readRepoFile('extensions/shelf/ui/shelfItemActionsView.js');
        assert(!/from\s+['"](?:\.\.\/)+services\//.test(shelfUi),
            'shelfItemActionsView.js must not import from services/');

        const managerSrc = readRepoFile('tools/manager.js');
        assert(managerSrc.includes('onToggleSynergyBridge'), 'manager.js must wire onToggleSynergyBridge');
        assert(managerSrc.includes('setSynergySchemaValues'), 'manager.js must wire setSynergySchemaValues');
    });
});
