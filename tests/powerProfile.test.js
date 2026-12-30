/**
 * tests/powerProfile.test.js
 *
 * Unit and contract tests for Island Power Profile pure logic, event-driven
 * UPower/hadess PowerProfiles D-Bus service, fallback behavior, pending
 * request guard, error rollback, and ResourceTracker cleanup.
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
    DEFAULT_POWER_PROFILE_ICON,
    POWER_PROFILE_ORDER,
    buildPowerProfileItemAccessibleName,
    buildPowerProfileToggleAccessibleName,
    formatPerformanceDegradedReason,
    normalizePowerProfileId,
    preparePowerProfiles,
    resolvePowerProfileIcon,
    resolvePowerProfileLabel,
} from '../extensions/island/logic/powerProfileLogic.js';
import {PowerProfileService} from '../extensions/island/services/powerProfileService.js';

function createFakePowerProfilesProxy(initialProps = {}) {
    const props = {...initialProps};
    const listeners = new Map();
    let nextHandlerId = 1;

    return {
        listeners,
        get_cached_property(name) {
            return props[name] ?? null;
        },
        setCachedProperty(name, variant) {
            props[name] = variant;
        },
        connect(signal, cb) {
            const id = nextHandlerId++;
            listeners.set(id, {signal, cb});
            return id;
        },
        disconnect(id) {
            listeners.delete(id);
        },
        emitPropertiesChanged() {
            for (const {signal, cb} of [...listeners.values()]) {
                if (signal === 'g-properties-changed')
                    cb(this);
            }
        },
    };
}

function createFakeBus() {
    const calls = [];
    return {
        calls,
        call(busName, objectPath, iface, method, params, _replyType, _flags, _timeout, _cancellable, cb) {
            calls.push({busName, objectPath, iface, method, params, cb});
        },
        call_finish(res) {
            if (res?.fail)
                throw new Error('D-Bus property set failed');
            return res?.reply ?? null;
        },
        resolveLastCall(fail = false) {
            const last = calls[calls.length - 1];
            last?.cb?.(this, {fail, reply: null});
        },
    };
}

function flushMicrotasks() {
    return new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

describe('Island Power Profile logic', () => {
    test('normalizes profiles in canonical order and filters unknown entries', () => {
        assertDeepEqual([...POWER_PROFILE_ORDER], ['power-saver', 'balanced', 'performance']);

        const profiles = preparePowerProfiles([
            {Profile: 'performance', Driver: 'platform_profile'},
            {Profile: 'unknown-mode'},
            {Profile: 'power-saver'},
            {Profile: 'balanced'},
            {Profile: 'balanced'},
            'invalid',
        ], {
            activeProfile: 'balanced',
            pendingProfile: 'performance',
        });

        assertDeepEqual(profiles.map(p => p.id), ['power-saver', 'balanced', 'performance']);
        assertDeepEqual(profiles.map(p => p.label), ['Power Saver', 'Balanced', 'Performance']);
        assertDeepEqual(profiles.map(p => p.iconName), [
            'power-profile-power-saver-symbolic',
            'power-profile-balanced-symbolic',
            'power-profile-performance-symbolic',
        ]);
        assertEqual(profiles[0].active, false);
        assertEqual(profiles[1].active, true);
        assertEqual(profiles[2].pending, true);
    });

    test('resolves icons, labels, degraded status text, and accessible names', () => {
        assertEqual(normalizePowerProfileId('  POWER-SAVER '), 'power-saver');
        assertEqual(normalizePowerProfileId('custom'), '');
        assertEqual(resolvePowerProfileIcon('performance'), 'power-profile-performance-symbolic');
        assertEqual(resolvePowerProfileIcon('unknown'), DEFAULT_POWER_PROFILE_ICON);
        assertEqual(resolvePowerProfileLabel('power-saver'), 'Power Saver');
        assertEqual(resolvePowerProfileLabel('unknown'), 'Balanced');

        assertEqual(formatPerformanceDegradedReason(''), '');
        assert(formatPerformanceDegradedReason('lap-detected').includes('lap detected'));
        assert(formatPerformanceDegradedReason('high-operating-temperature').includes('high temperature'));
        assert(formatPerformanceDegradedReason('other-reason').includes('Performance degraded'));

        assert(buildPowerProfileToggleAccessibleName({
            activeProfile: 'power-saver',
            expanded: false,
            degradedReason: 'lap-detected',
        }).includes('Power Saver'));
        assert(buildPowerProfileItemAccessibleName({
            id: 'performance',
            active: false,
            pending: true,
        }).includes('Switching'));
        assert(buildPowerProfileItemAccessibleName({
            id: 'balanced',
            active: true,
        }).includes('active power profile'));
    });
});

describe('Island PowerProfileService D-Bus lifecycle and fallback', () => {
    test('prefers UPower.PowerProfiles, supports reactive updates, pending guard, error rollback, and cleanup', async () => {
        const tracker = new ResourceTracker();
        const bus = createFakeBus();
        const events = [];
        const watches = new Map();
        const unwatched = [];
        let nextWatchId = 10;

        const proxy = createFakePowerProfilesProxy({
            ActiveProfile: new GLib.Variant('s', 'balanced'),
            Profiles: new GLib.Variant('aa{sv}', [
                {Profile: new GLib.Variant('s', 'performance')},
                {Profile: new GLib.Variant('s', 'balanced')},
                {Profile: new GLib.Variant('s', 'power-saver')},
            ]),
            PerformanceDegraded: new GLib.Variant('s', ''),
        });

        const createdTargets = [];
        const service = new PowerProfileService(tracker, s => events.push(s), {
            bus,
            proxyFactory: async (busName, objectPath, iface) => {
                createdTargets.push({busName, objectPath, iface});
                return proxy;
            },
            watchName: (_type, name, _flags, appeared, vanished) => {
                const id = nextWatchId++;
                watches.set(name, {id, appeared, vanished});
                return id;
            },
            unwatchName: id => unwatched.push(id),
        });

        assertEqual(service.getState().available, false);
        assertEqual(service.setProfile('power-saver'), false);

        // Both names appear; UPower must be preferred
        watches.get('org.freedesktop.UPower.PowerProfiles').appeared();
        watches.get('net.hadess.PowerProfiles').appeared();
        await flushMicrotasks();

        assertEqual(createdTargets.length, 1);
        assertEqual(createdTargets[0].busName, 'org.freedesktop.UPower.PowerProfiles');
        assertEqual(createdTargets[0].objectPath, '/org/freedesktop/UPower/PowerProfiles');

        assertDeepEqual(service.getState(), {
            available: true,
            activeProfile: 'balanced',
            profiles: ['power-saver', 'balanced', 'performance'],
            performanceDegraded: '',
            pendingProfile: '',
        });

        // External change via g-properties-changed
        proxy.setCachedProperty('ActiveProfile', new GLib.Variant('s', 'power-saver'));
        proxy.setCachedProperty('PerformanceDegraded', new GLib.Variant('s', 'high-operating-temperature'));
        proxy.emitPropertiesChanged();
        assertEqual(service.getState().activeProfile, 'power-saver');
        assertEqual(service.getState().performanceDegraded, 'high-operating-temperature');

        // Selecting already-active or unknown profile is a no-op
        assertEqual(service.setProfile('power-saver'), false);
        assertEqual(service.setProfile('turbo'), false);

        // Pending request guard + D-Bus error rollback
        assertEqual(service.setProfile('performance'), true);
        assertEqual(service.getState().pendingProfile, 'performance');
        assertEqual(service.setProfile('balanced'), false, 'Concurrent setProfile must be blocked while pending');
        assertEqual(bus.calls[0].iface, 'org.freedesktop.DBus.Properties');
        assertEqual(bus.calls[0].method, 'Set');
        bus.resolveLastCall(true); // error
        assertEqual(service.getState().pendingProfile, '');
        assertEqual(service.getState().activeProfile, 'power-saver', 'ActiveProfile must roll back on error');

        // Successful switch
        assertEqual(service.setProfile('balanced'), true);
        bus.resolveLastCall(false);
        assertEqual(service.getState().pendingProfile, '');
        assertEqual(service.getState().activeProfile, 'balanced');

        // Cleanup disconnects proxy signal and unwatches both bus names
        assert(proxy.listeners.size > 0);
        tracker.dispose();
        assertEqual(proxy.listeners.size, 0, 'Proxy g-properties-changed listener must be disconnected on dispose');
        assertEqual(unwatched.length, 2, 'Both bus name watches must be unwatched on dispose');
        assert(events.length >= 4);
    });

    test('falls back to net.hadess.PowerProfiles when UPower bus name is absent and hides when both vanish', async () => {
        const tracker = new ResourceTracker();
        const bus = createFakeBus();
        const watches = new Map();
        let nextWatchId = 20;

        const hadessProxy = createFakePowerProfilesProxy({
            ActiveProfile: new GLib.Variant('s', 'balanced'),
            Profiles: new GLib.Variant('aa{sv}', [
                {Profile: new GLib.Variant('s', 'balanced')},
                {Profile: new GLib.Variant('s', 'power-saver')},
            ]),
            PerformanceDegraded: new GLib.Variant('s', ''),
        });

        const createdTargets = [];
        const service = new PowerProfileService(tracker, () => {}, {
            bus,
            proxyFactory: async (busName, objectPath, iface) => {
                createdTargets.push({busName, objectPath, iface});
                return hadessProxy;
            },
            watchName: (_type, name, _flags, appeared, vanished) => {
                const id = nextWatchId++;
                watches.set(name, {id, appeared, vanished});
                return id;
            },
            unwatchName: () => {},
        });

        watches.get('org.freedesktop.UPower.PowerProfiles').vanished();
        watches.get('net.hadess.PowerProfiles').appeared();
        await flushMicrotasks();

        assertEqual(createdTargets.length, 1);
        assertEqual(createdTargets[0].busName, 'net.hadess.PowerProfiles');
        assertEqual(createdTargets[0].objectPath, '/net/hadess/PowerProfiles');
        assertEqual(service.getState().available, true);
        assertDeepEqual(service.getState().profiles, ['power-saver', 'balanced']);

        // When fallback also vanishes, service cleanly reports unavailable
        watches.get('net.hadess.PowerProfiles').vanished();
        assertEqual(service.getState().available, false);
        assertDeepEqual(service.getState().profiles, []);

        tracker.dispose();
    });

    test('QuickControlsSectionView and extension.js wire Power Profile drawer with mutual exclusion', async () => {
        const [viewSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/ui/quickControlsSectionView.js'),
            readTextFile('extensions/island/extension.js'),
        ]);
        assert(viewSrc.includes('_powerProfileToggleBtn'), 'QuickControlsSectionView must render _powerProfileToggleBtn');
        assert(viewSrc.includes('_powerProfileDrawer'), 'QuickControlsSectionView must render _powerProfileDrawer');
        assert(viewSrc.includes('_powerProfileDrawerItemsScope = this._tracker.createScope()'), 'Power profile drawer must use createScope()');
        assert(viewSrc.includes('this.collapsePowerProfileDrawer({notify: false})'), 'Opening other drawers must collapse power profile drawer');
        assert(extSrc.includes('new PowerProfileService('), 'extension.js must instantiate PowerProfileService');
        assert(extSrc.includes('quickControlsSection.collapsePowerProfileDrawer({notify: false})'), 'Expanded card close must collapse power profile drawer');
    });
});
