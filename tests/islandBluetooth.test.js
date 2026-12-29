/**
 * tests/islandBluetooth.test.js
 *
 * Unit and contract tests for Island Bluetooth power toggle, paired-device
 * drawer logic, BlueZ async writes with pending/rollback guards, and drawer
 * mutual exclusion.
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
    buildBluetoothDeviceAccessibleName,
    buildBluetoothToggleAccessibleName,
    preparePairedBluetoothDevices,
    resolveBluetoothDeviceIcon,
} from '../extensions/island/logic/bluetoothLogic.js';
import {BluetoothService} from '../extensions/island/services/bluetoothService.js';

function createFakeBlueZBus({failCalls = false} = {}) {
    const calls = [];
    const handlers = [];
    let nextSubId = 1;

    return {
        calls,
        signal_subscribe(_bus, _iface, signal, _path, arg0, _flags, cb) {
            const id = nextSubId++;
            handlers.push({id, signal, arg0, cb});
            return id;
        },
        signal_unsubscribe(id) {
            const idx = handlers.findIndex(h => h.id === id);
            if (idx >= 0)
                handlers.splice(idx, 1);
        },
        call(bus, path, iface, method, params, _replyType, _flags, _timeout, _cancellable, cb) {
            const entry = {bus, path, iface, method, params, cb, fail: failCalls};
            calls.push(entry);
            if (method === 'GetManagedObjects') {
                const reply = new GLib.Variant('(a{oa{sa{sv}}})', [{
                    '/org/bluez/hci0': {
                        'org.bluez.Adapter1': {
                            Powered: new GLib.Variant('b', true),
                        },
                    },
                    '/org/bluez/hci0/dev_AA': {
                        'org.bluez.Device1': {
                            Paired: new GLib.Variant('b', true),
                            Connected: new GLib.Variant('b', false),
                            Alias: new GLib.Variant('s', 'Headphones'),
                            Icon: new GLib.Variant('s', 'audio-headphones'),
                            Address: new GLib.Variant('s', 'AA:BB:CC:DD:EE:01'),
                            Adapter: new GLib.Variant('o', '/org/bluez/hci0'),
                        },
                    },
                    '/org/bluez/hci0/dev_BB': {
                        'org.bluez.Device1': {
                            Paired: new GLib.Variant('b', false),
                            Connected: new GLib.Variant('b', false),
                            Alias: new GLib.Variant('s', 'Unpaired Speaker'),
                        },
                    },
                }]);
                cb?.(this, {ok: true, reply});
            }
        },
        call_finish(res) {
            if (res?.fail)
                throw new Error('D-Bus write failed');
            return res?.reply ?? null;
        },
        resolveLastCall(fail = false) {
            const last = calls[calls.length - 1];
            last?.cb?.(this, {fail, reply: null});
        },
    };
}

describe('Island Bluetooth logic', () => {
    test('resolveBluetoothDeviceIcon maps BlueZ hints to symbolic icons', () => {
        assertEqual(resolveBluetoothDeviceIcon('audio-headphones'), 'audio-headphones-symbolic');
        assertEqual(resolveBluetoothDeviceIcon('audio-headset'), 'audio-headset-symbolic');
        assertEqual(resolveBluetoothDeviceIcon('input-keyboard'), 'input-keyboard-symbolic');
        assertEqual(resolveBluetoothDeviceIcon('input-mouse'), 'input-mouse-symbolic');
        assertEqual(resolveBluetoothDeviceIcon('unknown-gadget'), 'bluetooth-active-symbolic');
        assertEqual(resolveBluetoothDeviceIcon(''), 'bluetooth-active-symbolic');
    });

    test('preparePairedBluetoothDevices filters unpaired and sorts connected first then alphabetically', () => {
        const result = preparePairedBluetoothDevices([
            {path: '/d/unpaired', name: 'AAA Unpaired', paired: false, connected: true},
            {path: '/d/z', name: 'Zeta Mouse', paired: true, connected: false, icon: 'input-mouse'},
            {path: '/d/b', name: 'Beta Headset', paired: true, connected: true, icon: 'audio-headset'},
            {path: '/d/a', name: 'Alpha Keys', paired: true, connected: true, icon: 'input-keyboard'},
            {path: '/d/c', name: 'Gamma Buds', paired: true, connected: false, icon: 'audio-headphones'},
        ]);
        assertDeepEqual(result.map(d => d.name), [
            'Alpha Keys',
            'Beta Headset',
            'Gamma Buds',
            'Zeta Mouse',
        ]);
        assertEqual(result[0].iconName, 'input-keyboard-symbolic');
        assertEqual(result[1].iconName, 'audio-headset-symbolic');
        assertEqual(result[2].iconName, 'audio-headphones-symbolic');
        assertEqual(result[3].iconName, 'input-mouse-symbolic');
        assert(result[0].accessibleName.includes('Disconnect Alpha Keys'));
        assert(result[2].accessibleName.includes('Connect Gamma Buds'));
    });

    test('accessibility label builders report powered, connected, and pending states', () => {
        assert(buildBluetoothDeviceAccessibleName({name: 'Keys', connected: false, pending: true}).includes('connecting'));
        assert(buildBluetoothDeviceAccessibleName({name: 'Keys', connected: true, pending: true}).includes('disconnecting'));
        assert(buildBluetoothToggleAccessibleName({powered: false, expanded: false}).includes('off'));
        assert(buildBluetoothToggleAccessibleName({powered: true, expanded: true, connectedCount: 1, deviceName: 'Buds'}).includes('Buds'));
        assert(buildBluetoothToggleAccessibleName({powered: true, expanded: false, connectedCount: 2}).includes('2 connected'));
    });
});

describe('Island BluetoothService async writes and contracts', () => {
    test('keeps getState() 3-key shape, enforces pending guards, and rolls back on D-Bus error', () => {
        const tracker = new ResourceTracker();
        const bus = createFakeBlueZBus();
        const compactEvents = [];
        const controlEvents = [];
        let onAppeared = null;

        const service = new BluetoothService(
            tracker,
            s => compactEvents.push(s),
            {
                bus,
                watchName: (_type, _name, _flags, appeared) => {
                    onAppeared = appeared;
                    return 42;
                },
                unwatchName: () => {},
                onControlChange: c => controlEvents.push(c),
            }
        );

        onAppeared?.();
        assertDeepEqual(service.getState(), {connected: false, count: 0, deviceName: ''});

        const initialControl = service.getControlState();
        assertEqual(initialControl.hasAdapter, true);
        assertEqual(initialControl.powered, true);
        assertEqual(initialControl.devices.length, 1);
        assertEqual(initialControl.devices[0].name, 'Headphones');

        // Adapter power toggle with duplicate guard + error rollback
        assertEqual(service.setPowered(false), true);
        assertEqual(service.getControlState().adapterPending, true);
        assertEqual(service.setPowered(false), false, 'Duplicate adapter call must be blocked while pending');
        bus.resolveLastCall(true); // error
        assertEqual(service.getControlState().adapterPending, false);
        assertEqual(service.getControlState().powered, true, 'Powered state must roll back on D-Bus error');

        // Device connect success
        assertEqual(service.connectDevice('/org/bluez/hci0/dev_AA'), true);
        assertEqual(service.getControlState().devices[0].pending, true);
        assertEqual(service.connectDevice('/org/bluez/hci0/dev_AA'), false, 'Duplicate device call must be blocked while pending');
        bus.resolveLastCall(false); // success
        assertEqual(service.getControlState().devices[0].pending, false);
        assertEqual(service.getControlState().devices[0].connected, true);
        assertDeepEqual(service.getState(), {connected: true, count: 1, deviceName: 'Headphones'});

        // Device disconnect error rollback
        assertEqual(service.disconnectDevice('/org/bluez/hci0/dev_AA'), true);
        bus.resolveLastCall(true); // error
        assertEqual(service.getControlState().devices[0].connected, true, 'Device state must roll back on error');

        assert(controlEvents.length >= 4);
        tracker.dispose();
    });

    test('QuickControlsSectionView enforces mutual exclusion and collapses both drawers on close', async () => {
        const [viewSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
        ]);
        assert(viewSrc.includes('_bluetoothDrawer'), 'QuickControlsSectionView must render _bluetoothDrawer');
        assert(viewSrc.includes('this.collapseBluetoothDrawer({notify: false})'), 'Opening audio drawer must collapse Bluetooth drawer');
        assert(viewSrc.includes('this.collapseOutputDrawer({notify: false})'), 'Opening Bluetooth drawer must collapse audio drawer');
        assert(viewSrc.includes('_btDrawerItemsScope = this._tracker.createScope()'), 'Bluetooth drawer must use createScope()');
        assert(
            extSrc.includes('quickControlsSection.collapseOutputDrawer({notify: false})') &&
            extSrc.includes('quickControlsSection.collapseBluetoothDrawer({notify: false})'),
            'Expanded card close must collapse both drawers'
        );
    });
});
