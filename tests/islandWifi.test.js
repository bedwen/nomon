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
        assert(compactSrc.includes("this._itemActors.set('wifi', this._wifiBtn)"), 'CompactView must register wifi pill actor');
        assert(compactSrc.includes('updateWifi('), 'CompactView must expose updateWifi()');
        assert(extSrc.includes('new WifiService('), 'extension.js must instantiate WifiService');
        assert(extSrc.includes('quickControlsSection.collapseWifiDrawer({notify: false})'), 'Expanded card close must collapse Wi-Fi drawer');
    });
});
