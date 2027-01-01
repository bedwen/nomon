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
    mapBluezError,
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
                throw new Error(typeof res.fail === 'string' ? res.fail : 'D-Bus write failed');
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

    test('mapBluezError returns user-friendly messages without leaking D-Bus names or object paths', () => {
        const cases = [
            {
                err: new Error('GDBus.Error:org.bluez.Error.Failed: br-connection-page-timeout on /org/bluez/hci0/dev_AA_BB'),
                opts: {action: 'connect', deviceName: 'Headphones'},
                expectIncludes: 'Headphones',
            },
            {
                err: new Error('GDBus.Error:org.bluez.Error.InProgress: Operation already in progress'),
                opts: {action: 'connect', deviceName: 'Headphones'},
                expectIncludes: 'already in progress',
            },
            {
                err: new Error('GDBus.Error:org.bluez.Error.NotReady: Resource Not Ready'),
                opts: {action: 'connect', deviceName: 'Speaker'},
                expectIncludes: 'not ready',
            },
            {
                err: new Error('GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: org.bluez'),
                opts: {action: 'power', powered: true},
                expectIncludes: 'unavailable',
            },
            {
                err: new Error('GDBus.Error:org.bluez.Error.Failed: Operation failed'),
                opts: {action: 'power', powered: false},
                expectIncludes: 'turn bluetooth off',
            },
            {
                err: new Error('GDBus.Error:org.bluez.Error.Failed: Unknown failure at /org/bluez/hci0/dev_CC'),
                opts: {action: 'disconnect', deviceName: 'Mouse'},
                expectIncludes: 'disconnect from Mouse',
            },
        ];

        for (const tc of cases) {
            const msg = mapBluezError(tc.err, tc.opts);
            assert(msg.toLowerCase().includes(tc.expectIncludes.toLowerCase()),
                `Expected "${msg}" to include "${tc.expectIncludes}"`);
            assert(!msg.includes('org.bluez'), `Must not leak org.bluez in "${msg}"`);
            assert(!msg.includes('org.freedesktop'), `Must not leak org.freedesktop in "${msg}"`);
            assert(!msg.includes('/org/bluez'), `Must not leak object path in "${msg}"`);
            assert(!msg.includes('GDBus.Error'), `Must not leak GDBus.Error in "${msg}"`);
        }
    });

    test('BluetoothService emits mapped lastError on failure and clears it on next action or success', () => {
        const tracker = new ResourceTracker();
        const bus = createFakeBlueZBus();
        let onAppeared = null;

        const service = new BluetoothService(tracker, () => {}, {
            bus,
            watchName: (_type, _name, _flags, appeared) => {
                onAppeared = appeared;
                return 99;
            },
            unwatchName: () => {},
            onControlChange: () => {},
        });

        onAppeared?.();
        assertEqual(service.getControlState().lastError, null);

        // Device connect failure emits mapped lastError
        assertEqual(service.connectDevice('/org/bluez/hci0/dev_AA'), true);
        bus.resolveLastCall('GDBus.Error:org.bluez.Error.Failed: br-connection-page-timeout');
        const errAfterConnect = service.getControlState().lastError;
        assert(errAfterConnect !== null, 'lastError must be populated on connect failure');
        assertEqual(errAfterConnect.devicePath, '/org/bluez/hci0/dev_AA');
        assert(errAfterConnect.message.includes('Headphones'), 'lastError message must name device');
        assert(!errAfterConnect.message.includes('org.bluez'), 'lastError must not leak raw D-Bus name');
        assert(typeof errAfterConnect.timestamp === 'number' && errAfterConnect.timestamp > 0);

        // Next action clears lastError immediately, and success keeps it null
        assertEqual(service.connectDevice('/org/bluez/hci0/dev_AA'), true);
        assertEqual(service.getControlState().lastError, null, 'Starting next action must clear lastError');
        bus.resolveLastCall(false);
        assertEqual(service.getControlState().lastError, null);

        // Adapter power toggle failure emits mapped lastError with empty devicePath
        assertEqual(service.setPowered(false), true);
        bus.resolveLastCall('GDBus.Error:org.bluez.Error.Failed: Blocked by rfkill');
        const errAfterPower = service.getControlState().lastError;
        assert(errAfterPower !== null, 'lastError must be populated on setPowered failure');
        assertEqual(errAfterPower.devicePath, '');
        assert(errAfterPower.message.toLowerCase().includes('turn bluetooth off'));

        tracker.dispose();
    });

    test('QuickControlsSectionView and stylesheet.css render and style inline Bluetooth error bar', async () => {
        const [viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);
        assert(
            viewSrc.includes('nomon-island-bluetooth-error-bar') &&
            viewSrc.includes('_scheduleBluetoothErrorClear(') &&
            viewSrc.includes('_cancelBluetoothErrorTimer(') &&
            viewSrc.includes('this._tracker.timeout('),
            'QuickControlsSectionView must render a ResourceTracker-managed inline Bluetooth error bar'
        );
        assert(
            cssSrc.includes('.nomon-island-bluetooth-error-bar') &&
            cssSrc.includes('.nomon-island-theme-light .nomon-island-bluetooth-error-bar') &&
            cssSrc.includes('.nomon-island-theme-high-contrast .nomon-island-bluetooth-error-bar'),
            'Island stylesheet.css must style the Bluetooth inline error bar across dark, light, and HC themes'
        );
    });
});
