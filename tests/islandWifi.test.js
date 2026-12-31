/**
 * tests/islandWifi.test.js
 *
 * Unit and contract tests for Island Wi-Fi pure logic, event-driven
 * NetworkManager D-Bus service, compact pill 'wifi' item, pending guards,
 * unavailable daemon fallback, and ResourceTracker cleanup.
 */

import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    DEFAULT_PILL_ITEMS,
    getPillItemDefinition,
} from '../extensions/island/logic/pillCustomizationLogic.js';
import {
    WIFI_OFFLINE_ICON,
    buildWifiNetworkAccessibleName,
    buildWifiToggleAccessibleName,
    decodeWifiSsid,
    isProtectedAccessPoint,
    matchSavedConnection,
    prepareWifiNetworks,
    resolveWifiSignalIcon,
    resolveWifiStatusIcon,
} from '../extensions/island/logic/wifiLogic.js';
import {WifiService} from '../extensions/island/services/wifiService.js';

function ssidBytes(str) {
    return Array.from(str, ch => ch.charCodeAt(0));
}

function waitMs(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function createBurstNetworkManagerBus(apCount = 50, savedCount = 60) {
    const base = createFakeNetworkManagerBus();
    const apPaths = [];
    const apProps = {};
    for (let i = 1; i <= apCount; i++) {
        const path = `/org/freedesktop/NetworkManager/AccessPoint/${i}`;
        apPaths.push(path);
        apProps[path] = {
            Ssid: new GLib.Variant('ay', ssidBytes(`BurstNet-${String(i).padStart(2, '0')}`)),
            Strength: new GLib.Variant('y', 30 + (i % 70)),
            Flags: new GLib.Variant('u', 1),
            WpaFlags: new GLib.Variant('u', 0),
            RsnFlags: new GLib.Variant('u', 0x100),
        };
    }

    const savedPaths = [];
    const savedSettings = {};
    for (let i = 1; i <= savedCount; i++) {
        const path = `/org/freedesktop/NetworkManager/Settings/${i}`;
        savedPaths.push(path);
        savedSettings[path] = {
            connection: {
                type: new GLib.Variant('s', '802-11-wireless'),
                id: new GLib.Variant('s', `BurstNet-${String(i).padStart(2, '0')}`),
                uuid: new GLib.Variant('s', `uuid-burst-${i}`),
            },
            '802-11-wireless': {
                ssid: new GLib.Variant('ay', ssidBytes(`BurstNet-${String(i).padStart(2, '0')}`)),
            },
        };
    }

    return {
        ...base,
        call(bus, path, iface, method, params, _replyType, _flags, _timeout, _cancellable, cb) {
            base.calls.push({bus, path, iface, method, params, cb});

            if (iface === 'org.freedesktop.DBus.Properties' && method === 'GetAll') {
                const targetIface = params.deepUnpack()[0];
                if (path === '/org/freedesktop/NetworkManager' && targetIface === 'org.freedesktop.NetworkManager') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        WirelessEnabled: new GLib.Variant('b', true),
                        WirelessHardwareEnabled: new GLib.Variant('b', true),
                        Devices: new GLib.Variant('ao', ['/org/freedesktop/NetworkManager/Devices/2']),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Devices/2' && targetIface === 'org.freedesktop.NetworkManager.Device') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        DeviceType: new GLib.Variant('u', 2),
                        ActiveConnection: new GLib.Variant('o', '/org/freedesktop/NetworkManager/ActiveConnection/1'),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Devices/2' && targetIface === 'org.freedesktop.NetworkManager.Device.Wireless') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        ActiveAccessPoint: new GLib.Variant('o', apPaths[0]),
                        AccessPoints: new GLib.Variant('ao', apPaths),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (targetIface === 'org.freedesktop.NetworkManager.AccessPoint' && apProps[path]) {
                    const reply = new GLib.Variant('(a{sv})', [apProps[path]]);
                    cb?.(this, {reply});
                    return;
                }
            }

            if (iface === 'org.freedesktop.NetworkManager.Settings' && method === 'ListConnections') {
                const reply = new GLib.Variant('(ao)', [savedPaths]);
                cb?.(this, {reply});
                return;
            }

            if (iface === 'org.freedesktop.NetworkManager.Settings.Connection' && method === 'GetSettings' && savedSettings[path]) {
                const reply = new GLib.Variant('(a{sa{sv}})', [savedSettings[path]]);
                cb?.(this, {reply});
            }
        },
    };
}

function createFakeNetworkManagerBus() {
    const calls = [];
    const handlers = [];
    const unsubscribed = [];
    let nextSubId = 1;

    const apProps = {
        '/org/freedesktop/NetworkManager/AccessPoint/1': {
            Ssid: new GLib.Variant('ay', ssidBytes('StudioNet')),
            Strength: new GLib.Variant('y', 84),
            Flags: new GLib.Variant('u', 1),
            WpaFlags: new GLib.Variant('u', 0),
            RsnFlags: new GLib.Variant('u', 0x100),
        },
        '/org/freedesktop/NetworkManager/AccessPoint/2': {
            Ssid: new GLib.Variant('ay', ssidBytes('GuestOpen')),
            Strength: new GLib.Variant('y', 48),
            Flags: new GLib.Variant('u', 0),
            WpaFlags: new GLib.Variant('u', 0),
            RsnFlags: new GLib.Variant('u', 0),
        },
    };

    return {
        calls,
        handlers,
        unsubscribed,
        signal_subscribe(_bus, iface, signal, path, arg0, _flags, cb) {
            const id = nextSubId++;
            handlers.push({id, iface, signal, path, arg0, cb});
            return id;
        },
        signal_unsubscribe(id) {
            unsubscribed.push(id);
            const idx = handlers.findIndex(h => h.id === id);
            if (idx >= 0)
                handlers.splice(idx, 1);
        },
        emitSignal(iface, signal, path, arg0, params) {
            for (const h of [...handlers]) {
                if (h.iface !== iface || h.signal !== signal)
                    continue;
                if (h.path && h.path !== path)
                    continue;
                if (h.arg0 && h.arg0 !== arg0)
                    continue;
                h.cb(this, ':1.99', path, iface, signal, params);
            }
        },
        call(bus, path, iface, method, params, _replyType, _flags, _timeout, _cancellable, cb) {
            const entry = {bus, path, iface, method, params, cb};
            calls.push(entry);

            if (iface === 'org.freedesktop.DBus.Properties' && method === 'GetAll') {
                const targetIface = params.deepUnpack()[0];
                if (path === '/org/freedesktop/NetworkManager' && targetIface === 'org.freedesktop.NetworkManager') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        WirelessEnabled: new GLib.Variant('b', true),
                        WirelessHardwareEnabled: new GLib.Variant('b', true),
                        Devices: new GLib.Variant('ao', [
                            '/org/freedesktop/NetworkManager/Devices/1',
                            '/org/freedesktop/NetworkManager/Devices/2',
                        ]),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Devices/1' && targetIface === 'org.freedesktop.NetworkManager.Device') {
                    // Ethernet device (DeviceType = 1) should be ignored
                    const reply = new GLib.Variant('(a{sv})', [{
                        DeviceType: new GLib.Variant('u', 1),
                        ActiveConnection: new GLib.Variant('o', '/'),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Devices/2' && targetIface === 'org.freedesktop.NetworkManager.Device') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        DeviceType: new GLib.Variant('u', 2),
                        ActiveConnection: new GLib.Variant('o', '/org/freedesktop/NetworkManager/ActiveConnection/1'),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Devices/2' && targetIface === 'org.freedesktop.NetworkManager.Device.Wireless') {
                    const reply = new GLib.Variant('(a{sv})', [{
                        ActiveAccessPoint: new GLib.Variant('o', '/org/freedesktop/NetworkManager/AccessPoint/1'),
                        AccessPoints: new GLib.Variant('ao', [
                            '/org/freedesktop/NetworkManager/AccessPoint/1',
                            '/org/freedesktop/NetworkManager/AccessPoint/2',
                        ]),
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (targetIface === 'org.freedesktop.NetworkManager.AccessPoint' && apProps[path]) {
                    const reply = new GLib.Variant('(a{sv})', [apProps[path]]);
                    cb?.(this, {reply});
                    return;
                }
            }

            if (iface === 'org.freedesktop.NetworkManager.Settings' && method === 'ListConnections') {
                const reply = new GLib.Variant('(ao)', [[
                    '/org/freedesktop/NetworkManager/Settings/1',
                    '/org/freedesktop/NetworkManager/Settings/2',
                ]]);
                cb?.(this, {reply});
                return;
            }

            if (iface === 'org.freedesktop.NetworkManager.Settings.Connection' && method === 'GetSettings') {
                if (path === '/org/freedesktop/NetworkManager/Settings/1') {
                    const reply = new GLib.Variant('(a{sa{sv}})', [{
                        connection: {
                            type: new GLib.Variant('s', '802-11-wireless'),
                            id: new GLib.Variant('s', 'StudioNet'),
                            uuid: new GLib.Variant('s', 'uuid-studio-1'),
                        },
                        '802-11-wireless': {
                            ssid: new GLib.Variant('ay', ssidBytes('StudioNet')),
                        },
                    }]);
                    cb?.(this, {reply});
                    return;
                }
                if (path === '/org/freedesktop/NetworkManager/Settings/2') {
                    const reply = new GLib.Variant('(a{sa{sv}})', [{
                        connection: {
                            type: new GLib.Variant('s', '802-3-ethernet'),
                            id: new GLib.Variant('s', 'Wired'),
                        },
                    }]);
                    cb?.(this, {reply});
                    return;
                }
            }
        },
        call_finish(res) {
            if (res?.fail)
                throw new Error('D-Bus call failed');
            return res?.reply ?? null;
        },
        resolveLastCall({fail = false, reply = null} = {}) {
            const last = calls[calls.length - 1];
            last?.cb?.(this, {fail, reply});
        },
    };
}

describe('Island Wi-Fi logic', () => {
    test('resolveWifiSignalIcon and resolveWifiStatusIcon map signal tiers and offline states', () => {
        assertEqual(resolveWifiSignalIcon(92), 'network-wireless-signal-excellent-symbolic');
        assertEqual(resolveWifiSignalIcon(80), 'network-wireless-signal-excellent-symbolic');
        assertEqual(resolveWifiSignalIcon(65), 'network-wireless-signal-good-symbolic');
        assertEqual(resolveWifiSignalIcon(40), 'network-wireless-signal-ok-symbolic');
        assertEqual(resolveWifiSignalIcon(12), 'network-wireless-signal-weak-symbolic');
        assertEqual(resolveWifiSignalIcon(0), 'network-wireless-signal-none-symbolic');
        assertEqual(resolveWifiSignalIcon(null), WIFI_OFFLINE_ICON);
        assertEqual(resolveWifiSignalIcon(-5), WIFI_OFFLINE_ICON);

        assertEqual(resolveWifiStatusIcon({available: false, enabled: true, connected: true, strength: 90}), WIFI_OFFLINE_ICON);
        assertEqual(resolveWifiStatusIcon({available: true, enabled: false, connected: false, strength: 90}), WIFI_OFFLINE_ICON);
        assertEqual(resolveWifiStatusIcon({available: true, enabled: true, connected: false, strength: 0}), 'network-wireless-signal-none-symbolic');
        assertEqual(resolveWifiStatusIcon({available: true, enabled: true, connected: true, strength: 88}), 'network-wireless-signal-excellent-symbolic');
    });

    test('decodeWifiSsid, isProtectedAccessPoint, and matchSavedConnection handle edge cases', () => {
        assertEqual(decodeWifiSsid(new Uint8Array(ssidBytes('CafeWiFi'))), 'CafeWiFi');
        assertEqual(decodeWifiSsid(ssidBytes('Lab-5G')), 'Lab-5G');
        assertEqual(decodeWifiSsid('  HomeNet  '), 'HomeNet');
        assertEqual(decodeWifiSsid([]), '');
        assertEqual(decodeWifiSsid(null), '');

        assertEqual(isProtectedAccessPoint({flags: 0, wpaFlags: 0, rsnFlags: 0}), false);
        assertEqual(isProtectedAccessPoint({flags: 1, wpaFlags: 0, rsnFlags: 0}), true);
        assertEqual(isProtectedAccessPoint({flags: 0, wpaFlags: 0x100, rsnFlags: 0}), true);
        assertEqual(isProtectedAccessPoint({flags: 0, wpaFlags: 0, rsnFlags: 0x140}), true);

        const match = matchSavedConnection('StudioNet', [
            {path: '/s/1', id: 'StudioNet', ssid: 'StudioNet', uuid: 'u1'},
        ]);
        assertEqual(match?.path, '/s/1');
        assertEqual(matchSavedConnection('UnknownNet', [{path: '/s/1', ssid: 'StudioNet'}]), null);
    });

    test('prepareWifiNetworks deduplicates by SSID and sorts active first, strongest signal, then alphabetical', () => {
        const networks = prepareWifiNetworks([
            {path: '/ap/hidden', ssid: '', strength: 99},
            {path: '/ap/b-weak', ssid: 'Bravo', strength: 40, flags: 1},
            {path: '/ap/b-strong', ssid: 'Bravo', strength: 75, flags: 1},
            {path: '/ap/a', ssid: 'Alpha', strength: 75, flags: 0},
            {path: '/ap/active', ssid: 'ZetaActive', strength: 35, flags: 1},
            {path: '/ap/active-dup', ssid: 'ZetaActive', strength: 95, flags: 1},
        ], {
            activeApPath: '/ap/active',
            savedConnections: [{path: '/conn/bravo', ssid: 'Bravo'}],
        });

        assertDeepEqual(networks.map(n => n.ssid), ['ZetaActive', 'Alpha', 'Bravo']);
        assertEqual(networks[0].path, '/ap/active', 'Active AP must win deduplication');
        assertEqual(networks[0].active, true);
        assertEqual(networks[1].strength, 75);
        assertEqual(networks[1].protected, false);
        assertEqual(networks[2].path, '/ap/b-strong', 'Strongest AP must win deduplication for non-active SSID');
        assertEqual(networks[2].saved, true);
        assertEqual(networks[2].savedConnectionPath, '/conn/bravo');
    });

    test('accessible name builders cover off, connected, saved, protected, and pending states', () => {
        assert(buildWifiToggleAccessibleName({enabled: false, expanded: false}).includes('off'));
        assert(buildWifiToggleAccessibleName({enabled: true, expanded: true, connected: true, activeSsid: 'StudioNet', strength: 84}).includes('StudioNet'));
        assert(buildWifiNetworkAccessibleName({ssid: 'StudioNet', active: true, strength: 84}).includes('Disconnect from StudioNet'));
        assert(buildWifiNetworkAccessibleName({ssid: 'Bravo', saved: true, strength: 75}).includes('Connect to saved network Bravo'));
        assert(buildWifiNetworkAccessibleName({ssid: 'Locked', protected: true, saved: false, strength: 50}).includes('Open Wi-Fi settings'));
        assert(buildWifiNetworkAccessibleName({ssid: 'Bravo', pending: true, active: false}).includes('connecting'));
    });

    test('optional wifi module is registered in PILL_ITEM_DEFINITIONS without changing defaults', () => {
        const def = getPillItemDefinition('wifi');
        assert(def !== null, 'wifi pill item definition must exist');
        assertEqual(def.id, 'wifi');
        assertEqual(def.interactive, true);
        assert(def.iconName.endsWith('-symbolic'));
        assert(!DEFAULT_PILL_ITEMS.includes('wifi'), 'wifi pill item must remain optional by default');
    });
});

describe('Island WifiService D-Bus lifecycle and controls', () => {
    test('discovers wireless device, handles signals, guards pending calls, rolls back on error, and cleans up', () => {
        const tracker = new ResourceTracker();
        const bus = createFakeNetworkManagerBus();
        const compactEvents = [];
        const controlEvents = [];
        const unwatchedIds = [];
        let settingsLaunched = 0;
        let onAppeared = null;
        let onVanished = null;

        const service = new WifiService(
            tracker,
            s => compactEvents.push(s),
            {
                bus,
                watchName: (_type, _name, _flags, appeared, vanished) => {
                    onAppeared = appeared;
                    onVanished = vanished;
                    return 77;
                },
                unwatchName: id => unwatchedIds.push(id),
                onControlChange: c => controlEvents.push(c),
                launchSettings: () => {
                    settingsLaunched += 1;
                    return true;
                },
            }
        );

        // Before daemon appears, Wi-Fi is unavailable
        assertEqual(service.getState().available, false);
        assertEqual(service.setEnabled(true), false);

        // Daemon appears
        onAppeared?.();
        const state = service.getState();
        assertEqual(state.available, true);
        assertEqual(state.enabled, true);
        assertEqual(state.connected, true);
        assertEqual(state.activeSsid, 'StudioNet');
        assertEqual(state.strength, 84);
        assertEqual(state.iconName, 'network-wireless-signal-excellent-symbolic');

        // Ensure GetSecrets is never called
        assert(
            !bus.calls.some(c => c.method === 'GetSecrets'),
            'WifiService must never call GetSecrets'
        );

        // Reactive PropertiesChanged signal on AccessPoint updates strength
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/freedesktop/NetworkManager/AccessPoint/1',
            'org.freedesktop.NetworkManager.AccessPoint',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.NetworkManager.AccessPoint',
                {Strength: new GLib.Variant('y', 35)},
                [],
            ])
        );
        assertEqual(service.getState().strength, 35);
        assertEqual(service.getState().iconName, 'network-wireless-signal-ok-symbolic');

        // Power toggle pending guard + error rollback
        assertEqual(service.setEnabled(false), true);
        assertEqual(service.getControlState().powerPending, true);
        assertEqual(service.setEnabled(false), false, 'Duplicate setEnabled must be blocked while pending');
        bus.resolveLastCall({fail: true});
        assertEqual(service.getControlState().powerPending, false);
        assertEqual(service.getState().enabled, true, 'WirelessEnabled must roll back on D-Bus error');

        // RequestScan pending guard
        assertEqual(service.requestScan(), true);
        assertEqual(service.getControlState().scanning, true);
        assertEqual(service.requestScan(), false, 'Duplicate requestScan must be blocked while scanning');
        bus.resolveLastCall({fail: false});
        assertEqual(service.getControlState().scanning, false);

        // Disconnect active connection
        assertEqual(service.disconnectActive(), true);
        assertEqual(service.getControlState().disconnectPending, true);
        assertEqual(service.disconnectActive(), false, 'Duplicate disconnectActive must be blocked while pending');
        bus.resolveLastCall({fail: false});
        assertEqual(service.getControlState().disconnectPending, false);
        assertEqual(service.getState().connected, false);

        // Activate saved connection
        assertEqual(
            service.activateSavedConnection(
                '/org/freedesktop/NetworkManager/Settings/1',
                '/org/freedesktop/NetworkManager/AccessPoint/1'
            ),
            true
        );
        assertEqual(
            service.activateSavedConnection(
                '/org/freedesktop/NetworkManager/Settings/1',
                '/org/freedesktop/NetworkManager/AccessPoint/1'
            ),
            false,
            'Duplicate activateSavedConnection must be blocked while pending'
        );
        bus.resolveLastCall({
            fail: false,
            reply: new GLib.Variant('(o)', ['/org/freedesktop/NetworkManager/ActiveConnection/2']),
        });
        assertEqual(service.getState().connected, true);

        // Open settings asynchronously for unsaved protected network
        assertEqual(service.openWifiSettings(), true);
        assertEqual(settingsLaunched, 1);

        // Daemon vanishes -> safely hides Wi-Fi controls
        onVanished?.();
        assertEqual(service.getState().available, false);
        assertEqual(service.getControlState().accessPoints.length, 0);

        // Deterministic ResourceTracker cleanup
        const subCountBefore = bus.handlers.length;
        assert(subCountBefore > 0);
        tracker.dispose();
        assertEqual(bus.handlers.length, 0, 'All D-Bus signal subscriptions must be unsubscribed on dispose');
        assertDeepEqual(unwatchedIds, [77], 'Bus name watch must be unwatched on dispose');
        assert(compactEvents.length > 0);
        assert(controlEvents.length > 0);
    });

    test('coalesces 50 APs and 60 saved connections burst into at most 1 onControlChange callback', async () => {
        const tracker = new ResourceTracker();
        const bus = createBurstNetworkManagerBus(50, 60);
        const compactEvents = [];
        const controlEvents = [];
        let onAppeared = null;

        const service = new WifiService(
            tracker,
            s => compactEvents.push(s),
            {
                bus,
                watchName: (_type, _name, _flags, appeared) => {
                    onAppeared = appeared;
                    return 88;
                },
                unwatchName: () => {},
                onControlChange: c => controlEvents.push(c),
            }
        );

        // Trigger startup burst of 50 APs + 60 saved connections
        onAppeared?.();

        // Live state getters reflect all loaded objects immediately
        assertEqual(service.getControlState().accessPoints.length, 50);
        assertEqual(service.getControlState().savedConnections.length, 60);
        assertEqual(controlEvents.length, 0, 'Background burst must coalesce instead of emitting synchronously per reply');

        await waitMs(40);
        assertEqual(controlEvents.length, 1, '50 APs + 60 saved connections burst must coalesce into 1 onControlChange callback');
        assertEqual(controlEvents[0].accessPoints.length, 50);
        assertEqual(controlEvents[0].savedConnections.length, 60);
        assert(compactEvents.length <= 1, 'Compact callback must also coalesce during startup burst');

        // Rapid signal burst (AP PropertiesChanged + AccessPointRemoved + ConnectionRemoved)
        for (let i = 2; i <= 11; i++) {
            bus.emitSignal(
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                `/org/freedesktop/NetworkManager/AccessPoint/${i}`,
                'org.freedesktop.NetworkManager.AccessPoint',
                new GLib.Variant('(sa{sv}as)', [
                    'org.freedesktop.NetworkManager.AccessPoint',
                    {Strength: new GLib.Variant('y', 55)},
                    [],
                ])
            );
        }
        bus.emitSignal(
            'org.freedesktop.NetworkManager.Device.Wireless',
            'AccessPointRemoved',
            '/org/freedesktop/NetworkManager/Devices/2',
            null,
            new GLib.Variant('(o)', ['/org/freedesktop/NetworkManager/AccessPoint/50'])
        );
        bus.emitSignal(
            'org.freedesktop.NetworkManager.Settings',
            'ConnectionRemoved',
            '/org/freedesktop/NetworkManager/Settings',
            null,
            new GLib.Variant('(o)', ['/org/freedesktop/NetworkManager/Settings/60'])
        );

        assertEqual(controlEvents.length, 1, 'Signal burst must remain coalesced until timer fires');
        await waitMs(40);
        assertEqual(controlEvents.length, 2, 'Signal burst must emit at most 1 coalesced update');
        assertEqual(controlEvents[1].accessPoints.length, 49);
        assertEqual(controlEvents[1].savedConnections.length, 59);

        tracker.dispose();
    });

    test('emits immediately on direct user actions and cancels pending coalesced timers', async () => {
        const tracker = new ResourceTracker();
        const bus = createFakeNetworkManagerBus();
        const controlEvents = [];
        let onAppeared = null;

        const service = new WifiService(
            tracker,
            () => {},
            {
                bus,
                watchName: (_type, _name, _flags, appeared) => {
                    onAppeared = appeared;
                    return 91;
                },
                unwatchName: () => {},
                onControlChange: c => controlEvents.push(c),
            }
        );

        // Background startup schedules a coalesced emit
        onAppeared?.();
        assertEqual(controlEvents.length, 0);

        // Direct setEnabled() must cancel pending timer and flush immediately
        assertEqual(service.setEnabled(false), true);
        assertEqual(controlEvents.length, 1, 'setEnabled() must emit pending state immediately');
        assertEqual(controlEvents[0].powerPending, true);
        bus.resolveLastCall({fail: true});
        assertEqual(controlEvents.length, 2, 'setEnabled() reply must flush immediately');
        assertEqual(controlEvents[1].powerPending, false);

        // Queue a background signal, then immediately call requestScan()
        bus.emitSignal(
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            '/org/freedesktop/NetworkManager/AccessPoint/1',
            'org.freedesktop.NetworkManager.AccessPoint',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.NetworkManager.AccessPoint',
                {Strength: new GLib.Variant('y', 62)},
                [],
            ])
        );
        assertEqual(controlEvents.length, 2);

        assertEqual(service.requestScan(), true);
        assertEqual(controlEvents.length, 3, 'requestScan() must flush immediately');
        assertEqual(controlEvents[2].scanning, true);
        assertEqual(controlEvents[2].strength, 62);
        bus.resolveLastCall({fail: false});
        assertEqual(controlEvents.length, 4, 'requestScan() completion must flush immediately');
        assertEqual(controlEvents[3].scanning, false);

        // Direct disconnectActive() must flush immediately
        assertEqual(service.disconnectActive(), true);
        assertEqual(controlEvents.length, 5, 'disconnectActive() must emit pending state immediately');
        assertEqual(controlEvents[4].disconnectPending, true);
        bus.resolveLastCall({fail: false});
        assertEqual(controlEvents.length, 6, 'disconnectActive() completion must flush immediately');
        assertEqual(controlEvents[5].disconnectPending, false);
        assertEqual(controlEvents[5].connected, false);

        // Direct activateSavedConnection() must flush immediately
        assertEqual(
            service.activateSavedConnection(
                '/org/freedesktop/NetworkManager/Settings/1',
                '/org/freedesktop/NetworkManager/AccessPoint/1'
            ),
            true
        );
        assertEqual(controlEvents.length, 7, 'activateSavedConnection() must emit pending state immediately');
        assertEqual(controlEvents[6].pendingApPath, '/org/freedesktop/NetworkManager/AccessPoint/1');
        bus.resolveLastCall({
            fail: false,
            reply: new GLib.Variant('(o)', ['/org/freedesktop/NetworkManager/ActiveConnection/2']),
        });
        assertEqual(controlEvents.length, 8, 'activateSavedConnection() completion must flush immediately');
        assertEqual(controlEvents[7].connected, true);

        // Wait past coalesce window to confirm no stray duplicate timer fires
        await waitMs(40);
        assertEqual(controlEvents.length, 8, 'Cancelled coalesce timers must not fire after immediate flushes');

        tracker.dispose();
    });

    test('cancels pending coalesce timer on dispose and prevents post-dispose emissions', async () => {
        const tracker = new ResourceTracker();
        const bus = createBurstNetworkManagerBus(10, 10);
        const compactEvents = [];
        const controlEvents = [];
        let onAppeared = null;

        new WifiService(
            tracker,
            s => compactEvents.push(s),
            {
                bus,
                watchName: (_type, _name, _flags, appeared) => {
                    onAppeared = appeared;
                    return 92;
                },
                unwatchName: () => {},
                onControlChange: c => controlEvents.push(c),
            }
        );

        onAppeared?.();
        assertEqual(compactEvents.length, 0);
        assertEqual(controlEvents.length, 0);

        tracker.dispose();
        await waitMs(40);

        assertEqual(compactEvents.length, 0, 'Disposed WifiService must not emit compact events');
        assertEqual(controlEvents.length, 0, 'Disposed WifiService must cancel pending coalesce timer');
    });

    test('QuickControlsSectionView, CompactView, and extension.js wire Wi-Fi drawer cleanly', async () => {
        const [viewSrc, compactSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/extension.js'),
        ]);
        assert(viewSrc.includes('_wifiToggleBtn'), 'QuickControlsSectionView must render _wifiToggleBtn');
        assert(viewSrc.includes('_wifiDrawer'), 'QuickControlsSectionView must render _wifiDrawer');
        assert(viewSrc.includes('_wifiDrawerItemsScope = this._tracker.createScope()'), 'Wi-Fi drawer must use createScope()');
        assert(viewSrc.includes('this.collapseWifiDrawer({notify: false})'), 'Opening another drawer must collapse Wi-Fi drawer');
        assert(viewSrc.includes('this._wifiDrawerDirty = false;'), 'QuickControlsSectionView must track _wifiDrawerDirty state');
        assert(viewSrc.includes('if (!this._wifiDrawerExpanded)'), 'updateWifi() must defer drawer rebuilds when closed');
        assert(viewSrc.includes('if (this._wifiDrawerDirty)'), 'openWifiDrawer() must materialize dirty drawer before showing');
        assert(viewSrc.includes('this._disposeWifiDrawerItems();'), 'updateWifi() must dispose stale drawer children when unavailable');
        assert(compactSrc.includes("this._itemActors.set('wifi', this._wifiBtn)"), 'CompactView must register wifi pill actor');
        assert(compactSrc.includes('updateWifi('), 'CompactView must expose updateWifi()');
        assert(extSrc.includes('new WifiService('), 'extension.js must instantiate WifiService');
        assert(extSrc.includes('quickControlsSection.collapseWifiDrawer({notify: false})'), 'Expanded card close must collapse Wi-Fi drawer');
    });
});
