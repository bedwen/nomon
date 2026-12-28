/**
 * tests/packageUpdateService.test.js
 *
 * Unit tests for shared/packageUpdateService.js covering stubbed PackageKit
 * D-Bus transactions, timeout handling, Gio.Cancellable abort cleanup for
 * timeouts/idles/signal subscriptions, distro CLI fallbacks, local version
 * probing, and GNOME Software launch behavior.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    sleep,
    test,
} from './harness.js';
import {PackageUpdateService} from '../shared/packageUpdateService.js';

/**
 * Deterministic stub for Gio.DBusConnection supporting signal_subscribe,
 * signal_unsubscribe, and controlled signal emission.
 */
class StubSystemBus {
    constructor() {
        this._nextId = 1;
        this.subscriptions = new Map();
        this.unsubscribedIds = [];
    }

    signal_subscribe(sender, iface, member, objectPath, arg0, flags, callback) {
        const id = this._nextId++;
        this.subscriptions.set(id, {sender, iface, member, objectPath, arg0, flags, callback});
        return id;
    }

    signal_unsubscribe(id) {
        this.unsubscribedIds.push(id);
        this.subscriptions.delete(id);
    }

    emitSignal(member, objectPath, params = null) {
        for (const sub of Array.from(this.subscriptions.values())) {
            if (sub.member === member && sub.objectPath === objectPath)
                sub.callback(this, sub.sender, objectPath, sub.iface, member, params);
        }
    }
}

const SAMPLE_SPECS = [
    {
        id: 'gs',
        name: 'Ghostscript',
        binary: 'gs',
        versionArgs: ['--version'],
        packages: ['ghostscript'],
        minSafeVersion: '10.02.0',
        securitySensitive: true,
    },
    {
        id: 'mat2',
        name: 'mat2',
        binary: 'mat2',
        versionArgs: ['--version'],
        packages: ['mat2'],
        minSafeVersion: '0.13.0',
        securitySensitive: true,
    },
    {
        id: 'magick',
        name: 'ImageMagick',
        binary: 'magick',
        fallbackBinary: 'convert',
        versionArgs: ['--version'],
        packages: ['imagemagick'],
        minSafeVersion: '6.9.12',
        securitySensitive: false,
    },
];

describe('shared/packageUpdateService.js - PackageKit D-Bus & Lifecycle', () => {
    test('checkSpecs() returns empty local-only result for empty or invalid specs', async () => {
        let called = false;
        const service = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: () => {
                called = true;
                return null;
            },
        });

        const empty = await service.checkSpecs([]);
        assertEqual(empty.backend, 'local-only');
        assertDeepEqual(empty.reports, []);
        assertEqual(empty.pendingCount, 0);
        assertEqual(empty.securityPendingCount, 0);
        assert(empty.checkedAt > 0);

        const invalid = await service.checkSpecs(null);
        assertEqual(invalid.backend, 'local-only');
        assertEqual(called, false);
    });

    test('checkSpecs() collects PackageKit D-Bus updates, ignores malformed signals, and unsubscribes cleanly', async () => {
        const bus = new StubSystemBus();
        const txPath = '/1234_tx';
        const dbusCalls = [];

        const service = new PackageUpdateService({
            systemBus: bus,
            pkTimeoutMs: 500,
            findProgramInPath: name => {
                if (name === 'gs' || name === 'mat2' || name === 'convert')
                    return `/usr/bin/${name}`;
                return null;
            },
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                if (argv[0] === 'mat2')
                    return {ok: true, exitStatus: 0, stdout: '', stderr: 'mat2 0.12.2\n'};
                if (argv[0] === 'convert')
                    return {ok: true, exitStatus: 0, stdout: 'ImageMagick 7.1.1-38\n', stderr: ''};
                return {ok: false, exitStatus: 1, stdout: '', stderr: ''};
            },
            dbusCallFn: async (_busName, objectPath, _iface, method, options) => {
                dbusCalls.push({objectPath, method, parameters: options?.parameters ?? null});
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', [txPath]);

                if (method === 'SetHints')
                    return null;

                if (method === 'GetUpdates') {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        // Malformed payload should be safely ignored
                        bus.emitSignal('Package', txPath, {
                            deepUnpack() {
                                throw new Error('Malformed payload');
                            },
                        });
                        // Valid PackageKit update entry
                        bus.emitSignal(
                            'Package',
                            txPath,
                            new GLib.Variant('(uss)', [1, 'ghostscript;10.03.1-1;x86_64;updates', 'Ghostscript'])
                        );
                        bus.emitSignal('Finished', txPath, new GLib.Variant('(uu)', [1, 10]));
                        return GLib.SOURCE_REMOVE;
                    });
                    return null;
                }
                return null;
            },
        });

        const result = await service.checkSpecs(SAMPLE_SPECS);

        assertEqual(result.backend, 'packagekit');
        assertEqual(bus.subscriptions.size, 0, 'All PackageKit D-Bus signal subscriptions should be cleaned up');
        assertEqual(bus.unsubscribedIds.length, 3);
        assertEqual(dbusCalls.length, 3);
        assertEqual(dbusCalls[0].method, 'CreateTransaction');
        assertEqual(dbusCalls[1].method, 'SetHints');
        assertDeepEqual(dbusCalls[1].parameters.deepUnpack(), [['cache-age=4294967295']]);
        assertEqual(dbusCalls[2].method, 'GetUpdates');

        assertEqual(result.reports.find(r => r.id === 'gs').status, 'update-available');
        assertEqual(result.reports.find(r => r.id === 'mat2').status, 'outdated-floor');
        assertEqual(result.reports.find(r => r.id === 'magick').status, 'up-to-date');
        assertEqual(result.pendingCount, 2);
        assertEqual(result.securityPendingCount, 2);
    });

    test('checkSpecs() times out stalled PackageKit transactions, unsubscribes signals, and falls back to distro CLI', async () => {
        const bus = new StubSystemBus();
        const txPath = '/stalled_tx';
        const commandsRun = [];

        const service = new PackageUpdateService({
            systemBus: bus,
            pkTimeoutMs: 40,
            findProgramInPath: name => {
                if (name === 'gs' || name === 'apt')
                    return `/usr/bin/${name}`;
                return null;
            },
            execCommandFn: async argv => {
                commandsRun.push(argv[0]);
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                if (argv[0] === 'apt') {
                    return {
                        ok: true,
                        exitStatus: 0,
                        stdout: 'Listing... Done\nghostscript/noble-updates 10.03.1 amd64 [upgradable from: 10.02.0]\n',
                        stderr: '',
                    };
                }
                return {ok: false, exitStatus: 1, stdout: '', stderr: ''};
            },
            dbusCallFn: async (_busName, _objectPath, _iface, method) => {
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', [txPath]);
                // GetUpdates succeeds, but Finished never arrives -> triggers pkTimeoutMs
                return null;
            },
        });

        const result = await service.checkSpecs([SAMPLE_SPECS[0]]);

        assertEqual(result.backend, 'apt');
        assertEqual(bus.subscriptions.size, 0, 'Timed-out PackageKit subscriptions must be unsubscribed');
        assertEqual(bus.unsubscribedIds.length, 3);
        assert(commandsRun.includes('apt'), 'Expected fallback to apt CLI after PackageKit timeout');
        assertEqual(result.reports[0].status, 'update-available');
        assertEqual(result.pendingCount, 1);
    });

    test('checkSpecs() cleans up PackageKit timer and D-Bus subscriptions immediately on cancellable abort', async () => {
        const bus = new StubSystemBus();
        const txPath = '/cancel_tx';
        const cancellable = new Gio.Cancellable();
        let fallbackCalled = false;

        const service = new PackageUpdateService({
            systemBus: bus,
            pkTimeoutMs: 5000,
            findProgramInPath: name => {
                if (name === 'gs' || name === 'apt')
                    return `/usr/bin/${name}`;
                return null;
            },
            execCommandFn: async argv => {
                if (argv[0] === 'apt')
                    fallbackCalled = true;
                return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
            },
            dbusCallFn: async (_busName, _objectPath, _iface, method) => {
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', [txPath]);
                if (method === 'GetUpdates') {
                    // Cancel mid-transaction while waiting for Package/Finished signals
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
                        cancellable.cancel();
                        return GLib.SOURCE_REMOVE;
                    });
                    return null;
                }
                return null;
            },
        });

        const startUs = GLib.get_monotonic_time();
        const result = await service.checkSpecs([SAMPLE_SPECS[0]], cancellable);
        const elapsedMs = (GLib.get_monotonic_time() - startUs) / 1000;

        assert(elapsedMs < 1000, `Expected immediate cancellation, took ${elapsedMs}ms`);
        assertEqual(bus.subscriptions.size, 0, 'Cancelled PackageKit subscriptions must be removed');
        assertEqual(bus.unsubscribedIds.length, 3);
        assertEqual(fallbackCalled, false, 'Fallback CLI must not run after cancellation');
        assertEqual(result.backend, 'local-only');
        assertDeepEqual(result.reports, []);

        // Allow deferred disconnectCancellableHandler idle callback to flush cleanly
        await sleep(30);
    });

    test('checkSpecs() cancels idle-scheduled binary detection cleanly without leaking idle callbacks', async () => {
        const cancellable = new Gio.Cancellable();
        const manySpecs = Array.from({length: 12}, (_, i) => ({
            id: `tool-${i}`,
            name: `Tool ${i}`,
            binary: `tool-bin-${i}`,
            versionArgs: ['--version'],
            packages: [`tool-${i}`],
        }));

        let lookups = 0;
        const service = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: () => {
                lookups++;
                if (lookups === 2)
                    cancellable.cancel();
                return null;
            },
        });

        const result = await service.checkSpecs(manySpecs, cancellable);
        const lookupsAtReturn = lookups;

        assertEqual(result.backend, 'local-only');
        assertDeepEqual(result.reports, []);

        // Wait a few idle/event-loop turns to verify no leaked idle callbacks keep running
        await sleep(40);
        assertEqual(lookups, lookupsAtReturn, 'Cancelled detectSpecBinaries idle source must not continue firing');
    });

    test('checkSpecs() handles PackageKit error paths (null bus, CreateTransaction error, empty txPath, GetUpdates error)', async () => {
        const spec = [SAMPLE_SPECS[0]];

        // 1. systemBus === null
        const noBusSvc = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: () => null,
        });
        assertEqual((await noBusSvc.checkSpecs(spec)).backend, 'local-only');

        // 2. CreateTransaction throws
        const bus1 = new StubSystemBus();
        const createFailSvc = new PackageUpdateService({
            systemBus: bus1,
            findProgramInPath: () => null,
            dbusCallFn: async () => {
                throw new Error('org.freedesktop.DBus.Error.ServiceUnknown');
            },
        });
        assertEqual((await createFailSvc.checkSpecs(spec)).backend, 'local-only');
        assertEqual(bus1.subscriptions.size, 0);

        // 3. CreateTransaction returns empty object path
        const bus2 = new StubSystemBus();
        const emptyTxSvc = new PackageUpdateService({
            systemBus: bus2,
            findProgramInPath: () => null,
            dbusCallFn: async () => ({deepUnpack: () => ['']}),
        });
        assertEqual((await emptyTxSvc.checkSpecs(spec)).backend, 'local-only');
        assertEqual(bus2.subscriptions.size, 0);

        // 4. GetUpdates rejects -> subscriptions and timeout cleaned up
        const bus3 = new StubSystemBus();
        const getUpdatesFailSvc = new PackageUpdateService({
            systemBus: bus3,
            pkTimeoutMs: 5000,
            findProgramInPath: () => null,
            dbusCallFn: async (_b, _p, _i, method) => {
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', ['/err_tx']);
                if (method === 'SetHints')
                    return null;
                throw new Error('GetUpdates failed');
            },
        });
        assertEqual((await getUpdatesFailSvc.checkSpecs(spec)).backend, 'local-only');
        assertEqual(bus3.subscriptions.size, 0);
        assertEqual(bus3.unsubscribedIds.length, 3);
    });

    test('checkSpecs() aborts without calling GetUpdates when SetHints fails and falls back to distro CLI', async () => {
        const bus = new StubSystemBus();
        const dbusMethods = [];
        const commandsRun = [];

        const service = new PackageUpdateService({
            systemBus: bus,
            pkTimeoutMs: 500,
            findProgramInPath: name => (name === 'gs' || name === 'apt' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                commandsRun.push(argv[0]);
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                return {
                    ok: true,
                    exitStatus: 0,
                    stdout: 'Listing... Done\nghostscript/noble-updates 10.03.1 amd64 [upgradable from: 10.02.0]\n',
                    stderr: '',
                };
            },
            dbusCallFn: async (_busName, _objectPath, _iface, method) => {
                dbusMethods.push(method);
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', ['/set_hints_fail_tx']);
                if (method === 'SetHints')
                    throw new Error('SetHints rejected');
                return null;
            },
        });

        const result = await service.checkSpecs([SAMPLE_SPECS[0]]);
        assertDeepEqual(dbusMethods, ['CreateTransaction', 'SetHints']);
        assert(!dbusMethods.includes('GetUpdates'), 'GetUpdates must not be called when SetHints fails');
        assertEqual(bus.subscriptions.size, 0);
        assertEqual(result.backend, 'apt');
        assert(commandsRun.includes('apt'), 'Expected distro CLI fallback when SetHints fails');
        assertEqual(result.reports[0].status, 'update-available');
    });

    test('checkSpecs() treats PackageKit ErrorCode signal as failure, cleans up subscriptions, and falls back to distro CLI', async () => {
        const bus = new StubSystemBus();
        const txPath = '/error_code_tx';
        const commandsRun = [];

        const service = new PackageUpdateService({
            systemBus: bus,
            pkTimeoutMs: 500,
            findProgramInPath: name => (name === 'gs' || name === 'apt' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                commandsRun.push(argv[0]);
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                return {
                    ok: true,
                    exitStatus: 0,
                    stdout: 'Listing... Done\nghostscript/noble-updates 10.03.1 amd64 [upgradable from: 10.02.0]\n',
                    stderr: '',
                };
            },
            dbusCallFn: async (_busName, _objectPath, _iface, method) => {
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', [txPath]);
                if (method === 'SetHints')
                    return null;
                if (method === 'GetUpdates') {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        bus.emitSignal('ErrorCode', txPath, new GLib.Variant('(us)', [5, 'cache locked']));
                        bus.emitSignal('Finished', txPath, new GLib.Variant('(uu)', [1, 10]));
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return null;
            },
        });

        const result = await service.checkSpecs([SAMPLE_SPECS[0]]);
        assertEqual(result.backend, 'apt');
        assert(commandsRun.includes('apt'), 'Expected distro CLI fallback after ErrorCode signal');
        assertEqual(bus.subscriptions.size, 0);
        assertEqual(bus.unsubscribedIds.length, 3);
        assertEqual(result.reports[0].status, 'update-available');
    });
});

describe('shared/packageUpdateService.js - Distro CLI Fallbacks, Extensions & Software Launch', () => {
    test('falls back across dnf, pacman, zypper, and local-only when PackageKit is unavailable', async () => {
        const spec = [SAMPLE_SPECS[0]];

        // dnf (exit 100 = updates available)
        const dnfSvc = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: name => (name === 'dnf' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                return {
                    ok: false,
                    exitStatus: 100,
                    stdout: 'ghostscript.x86_64   10.03.1-1.fc41   updates\n',
                    stderr: '',
                };
            },
        });
        const dnfRes = await dnfSvc.checkSpecs(spec);
        assertEqual(dnfRes.backend, 'dnf');
        assertEqual(dnfRes.reports[0].status, 'update-available');

        // pacman (exit 1 = up to date)
        const pacmanSvc = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: name => (name === 'pacman' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''};
                return {ok: false, exitStatus: 1, stdout: '', stderr: ''};
            },
        });
        const pacmanRes = await pacmanSvc.checkSpecs(spec);
        assertEqual(pacmanRes.backend, 'pacman');
        assertEqual(pacmanRes.reports[0].status, 'up-to-date');

        // zypper (ok = true)
        const zypperSvc = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: name => (name === 'zypper' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                return {
                    ok: true,
                    exitStatus: 0,
                    stdout:
                        'S | Repository | Name | Current Version | Available Version | Arch\n' +
                        '--+------------+------+-----------------+-------------------+-----\n' +
                        'v | repo-oss   | ghostscript | 10.02.0-1.1 | 10.03.1-1.1 | x86_64\n',
                    stderr: '',
                };
            },
        });
        const zypperRes = await zypperSvc.checkSpecs(spec);
        assertEqual(zypperRes.backend, 'zypper');
        assertEqual(zypperRes.reports[0].status, 'update-available');

        // local-only when CLI throws
        const errorCliSvc = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: name => (name === 'apt' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async () => {
                throw new Error('exec failed');
            },
        });
        const errRes = await errorCliSvc.checkSpecs(spec);
        assertEqual(errRes.backend, 'local-only');
        assertEqual(errRes.reports[0].installedVersion, null);
    });

    test('checkForExtension() delegates to extension specs and handles extensions without CLI deps', async () => {
        const service = new PackageUpdateService({
            systemBus: null,
            findProgramInPath: () => null,
        });

        const islandRes = await service.checkForExtension('island@nomon.local');
        assertEqual(islandRes.backend, 'local-only');
        assertEqual(islandRes.reports.length, 0);

        const fileRes = await service.checkForExtension('file@nomon.local');
        assert(fileRes.reports.length >= 8, 'Expected file@nomon.local to check declared CLI dependencies');
    });

    test('openSoftwareUpdates() handles missing binary, successful launch, and spawn errors', () => {
        const missingSvc = new PackageUpdateService({
            findProgramInPath: () => null,
        });
        assertEqual(missingSvc.openSoftwareUpdates(), false);

        let launchedArgv = null;
        const okSvc = new PackageUpdateService({
            findProgramInPath: name => (name === 'gnome-software' ? '/usr/bin/gnome-software' : null),
            spawnDetached: argv => {
                launchedArgv = argv;
            },
        });
        assertEqual(okSvc.openSoftwareUpdates(), true);
        assertDeepEqual(launchedArgv, ['/usr/bin/gnome-software', '--mode=updates']);

        const failSvc = new PackageUpdateService({
            findProgramInPath: name => (name === 'gnome-software' ? '/usr/bin/gnome-software' : null),
            spawnDetached: () => {
                throw new Error('spawn failed');
            },
        });
        assertEqual(failSvc.openSoftwareUpdates(), false);
    });

    test('detectSoftwareUpdater() and openSoftwareUpdates() fall back to Ubuntu update-manager', () => {
        // Default Ubuntu desktop without gnome-software: uses update-manager
        let launchedArgv = null;
        const ubuntuSvc = new PackageUpdateService({
            findProgramInPath: name => (name === 'update-manager' ? '/usr/bin/update-manager' : null),
            spawnDetached: argv => {
                launchedArgv = argv;
            },
        });
        const detected = ubuntuSvc.detectSoftwareUpdater();
        assertDeepEqual(detected, {
            id: 'update-manager',
            binary: 'update-manager',
            path: '/usr/bin/update-manager',
            argv: ['/usr/bin/update-manager'],
        });
        assertEqual(ubuntuSvc.openSoftwareUpdates(), true);
        assertDeepEqual(launchedArgv, ['/usr/bin/update-manager']);

        // When both are installed and gnome-software fails to spawn, falls back to update-manager
        const attempted = [];
        const fallbackSvc = new PackageUpdateService({
            findProgramInPath: name => {
                if (name === 'gnome-software')
                    return '/usr/bin/gnome-software';
                if (name === 'update-manager')
                    return '/usr/bin/update-manager';
                return null;
            },
            spawnDetached: argv => {
                attempted.push(argv[0]);
                if (argv[0] === '/usr/bin/gnome-software')
                    throw new Error('gnome-software unavailable');
            },
        });
        assertEqual(fallbackSvc.openSoftwareUpdates(), true);
        assertDeepEqual(attempted, ['/usr/bin/gnome-software', '/usr/bin/update-manager']);
    });

    test('checkSpecs() surfaces accurate offline, cache-age, stale, and cache-failure hints', async () => {
        const spec = [SAMPLE_SPECS[0]];
        const fixedNow = 1_760_000_000;

        // 1. Fresh apt cache (2 hours old)
        const freshSvc = new PackageUpdateService({
            systemBus: null,
            nowSec: () => fixedNow,
            getCacheTimestampSec: () => fixedNow - 7200,
            findProgramInPath: name => (name === 'apt' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''};
                return {ok: true, exitStatus: 0, stdout: 'Listing... Done\n', stderr: ''};
            },
        });
        const freshRes = await freshSvc.checkSpecs(spec);
        assertEqual(freshRes.offline, true);
        assertEqual(freshRes.cacheQueryFailed, false);
        assertEqual(freshRes.cacheAgeSeconds, 7200);
        assertEqual(freshRes.cacheStale, false);
        assert(freshRes.cacheHint.includes('apt local cache'), `Unexpected hint: ${freshRes.cacheHint}`);
        assert(freshRes.cacheHint.includes('2h ago'), `Unexpected hint: ${freshRes.cacheHint}`);

        // 2. Stale apt cache (10 days old)
        const staleSvc = new PackageUpdateService({
            systemBus: null,
            nowSec: () => fixedNow,
            getCacheTimestampSec: () => fixedNow - (10 * 86400),
            findProgramInPath: name => (name === 'apt' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''};
                return {ok: true, exitStatus: 0, stdout: 'Listing... Done\n', stderr: ''};
            },
        });
        const staleRes = await staleSvc.checkSpecs(spec);
        assertEqual(staleRes.cacheStale, true);
        assert(staleRes.cacheHint.includes('10d ago'), `Unexpected stale hint: ${staleRes.cacheHint}`);
        assert(staleRes.cacheHint.includes('may be stale'), `Unexpected stale hint: ${staleRes.cacheHint}`);

        // 3. Failed cache query (PackageKit D-Bus error and no distro CLI fallback)
        const bus = new StubSystemBus();
        const pkFailSvc = new PackageUpdateService({
            systemBus: bus,
            nowSec: () => fixedNow,
            findProgramInPath: name => (name === 'gs' ? '/usr/bin/gs' : null),
            execCommandFn: async () => ({ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''}),
            dbusCallFn: async () => {
                throw new Error('org.freedesktop.DBus.Error.ServiceUnknown');
            },
        });
        const pkFailRes = await pkFailSvc.checkSpecs(spec);
        assertEqual(pkFailRes.backend, 'local-only');
        assertEqual(pkFailRes.offline, true);
        assertEqual(pkFailRes.cacheQueryFailed, true);
        assertEqual(pkFailRes.cacheAgeSeconds, null);
        assert(pkFailRes.cacheHint.includes('query failed'), `Expected failure hint, got: ${pkFailRes.cacheHint}`);

        // 4. Failed distro CLI cache query (apt throws)
        const cliFailSvc = new PackageUpdateService({
            systemBus: null,
            nowSec: () => fixedNow,
            findProgramInPath: name => (name === 'apt' || name === 'gs' ? `/usr/bin/${name}` : null),
            execCommandFn: async argv => {
                if (argv[0] === 'gs')
                    return {ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''};
                throw new Error('apt cache locked');
            },
        });
        const cliFailRes = await cliFailSvc.checkSpecs(spec);
        assertEqual(cliFailRes.backend, 'local-only');
        assertEqual(cliFailRes.cacheQueryFailed, true);
        assert(cliFailRes.cacheHint.includes('query failed'), `Expected CLI failure hint, got: ${cliFailRes.cacheHint}`);
    });

    test('checkSpecs() treats non-success PackageKit Finished exit codes and malformed payloads as failures and falls back to distro CLI', async () => {
        const spec = [SAMPLE_SPECS[0]];

        for (const badPayload of [
            new GLib.Variant('(uu)', [2, 10]), // PK_EXIT_ENUM_FAILED
            new GLib.Variant('(uu)', [3, 10]), // PK_EXIT_ENUM_CANCELLED
            null,
            {
                deepUnpack() {
                    throw new Error('corrupt Finished payload');
                },
            },
        ]) {
            const bus = new StubSystemBus();
            const txPath = '/failed_tx';
            const commandsRun = [];

            const service = new PackageUpdateService({
                systemBus: bus,
                pkTimeoutMs: 500,
                findProgramInPath: name => (name === 'gs' || name === 'apt' ? `/usr/bin/${name}` : null),
                execCommandFn: async argv => {
                    commandsRun.push(argv[0]);
                    if (argv[0] === 'gs')
                        return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                    return {
                        ok: true,
                        exitStatus: 0,
                        stdout: 'Listing... Done\nghostscript/noble-updates 10.03.1 amd64 [upgradable from: 10.02.0]\n',
                        stderr: '',
                    };
                },
                dbusCallFn: async (_busName, _objectPath, _iface, method) => {
                    if (method === 'CreateTransaction')
                        return new GLib.Variant('(o)', [txPath]);
                    if (method === 'GetUpdates') {
                        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                            bus.emitSignal('Finished', txPath, badPayload);
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                    return null;
                },
            });

            const res = await service.checkSpecs(spec);
            assertEqual(res.backend, 'apt', 'Non-success PackageKit exit code must trigger distro CLI fallback');
            assert(commandsRun.includes('apt'), 'Expected apt fallback to execute');
            assertEqual(res.reports[0].status, 'update-available');
            assertEqual(res.pendingCount, 1);
            assertEqual(bus.subscriptions.size, 0);
        }

        // When no distro CLI fallback exists, non-success PackageKit Finished sets cacheQueryFailed = true
        const busNoCli = new StubSystemBus();
        const noCliSvc = new PackageUpdateService({
            systemBus: busNoCli,
            pkTimeoutMs: 500,
            findProgramInPath: name => (name === 'gs' ? '/usr/bin/gs' : null),
            execCommandFn: async () => ({ok: true, exitStatus: 0, stdout: '10.02.1\n', stderr: ''}),
            dbusCallFn: async (_b, _p, _i, method) => {
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', ['/fail_no_cli']);
                if (method === 'GetUpdates') {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        busNoCli.emitSignal('Finished', '/fail_no_cli', new GLib.Variant('(uu)', [2, 5]));
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return null;
            },
        });
        const noCliRes = await noCliSvc.checkSpecs(spec);
        assertEqual(noCliRes.backend, 'local-only');
        assertEqual(noCliRes.cacheQueryFailed, true);
    });

    test('distro CLI fallbacks set LC_ALL=C and LANG=C for locale-safe parsing', async () => {
        const spec = [SAMPLE_SPECS[0]];
        const cases = [
            {
                bin: 'apt',
                res: {
                    ok: true,
                    exitStatus: 0,
                    stdout: 'Listing... Done\nghostscript/noble-updates 10.03.1 amd64 [upgradable from: 10.02.0]\n',
                    stderr: '',
                },
            },
            {
                bin: 'dnf',
                res: {
                    ok: false,
                    exitStatus: 100,
                    stdout: 'ghostscript.x86_64   10.03.1-1.fc41   updates\n',
                    stderr: '',
                },
            },
            {
                bin: 'pacman',
                res: {
                    ok: true,
                    exitStatus: 0,
                    stdout: 'ghostscript 10.02.0-1 -> 10.03.1-1\n',
                    stderr: '',
                },
            },
            {
                bin: 'zypper',
                res: {
                    ok: true,
                    exitStatus: 0,
                    stdout:
                        'S | Repository | Name | Current Version | Available Version | Arch\n' +
                        '--+------------+------+-----------------+-------------------+-----\n' +
                        'v | repo-oss   | ghostscript | 10.02.0-1.1 | 10.03.1-1.1 | x86_64\n',
                    stderr: '',
                },
            },
        ];

        for (const tc of cases) {
            let capturedEnv = null;
            const svc = new PackageUpdateService({
                systemBus: null,
                findProgramInPath: name => (name === tc.bin || name === 'gs' ? `/usr/bin/${name}` : null),
                execCommandFn: async (argv, options) => {
                    if (argv[0] === 'gs')
                        return {ok: true, exitStatus: 0, stdout: '10.02.0\n', stderr: ''};
                    capturedEnv = options?.env ?? null;
                    return tc.res;
                },
            });

            const result = await svc.checkSpecs(spec);
            assertEqual(result.backend, tc.bin);
            assertEqual(result.reports[0].status, 'update-available');
            assertDeepEqual(
                capturedEnv,
                {LC_ALL: 'C', LANG: 'C'},
                `${tc.bin} fallback must enforce C locale environment`
            );
        }
    });

    test('queryPackageKitCacheOnly sends best-effort Transaction.Cancel on timeout and cancellable abort', async () => {
        const spec = [SAMPLE_SPECS[0]];

        // 1. Timeout sends Cancel to active txPath and ignores Cancel errors
        const timeoutBus = new StubSystemBus();
        const timeoutCalls = [];
        const timeoutSvc = new PackageUpdateService({
            systemBus: timeoutBus,
            pkTimeoutMs: 30,
            findProgramInPath: () => null,
            dbusCallFn: async (_busName, objectPath, iface, method) => {
                timeoutCalls.push({objectPath, iface, method});
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', ['/timeout_cancel_tx']);
                if (method === 'Cancel')
                    throw new Error('Transaction already finished');
                return null;
            },
        });
        await timeoutSvc.checkSpecs(spec);
        const timeoutCancel = timeoutCalls.find(c => c.method === 'Cancel');
        assert(timeoutCancel, 'Expected Transaction.Cancel to be called on PackageKit timeout');
        assertEqual(timeoutCancel.objectPath, '/timeout_cancel_tx');
        assertEqual(timeoutCancel.iface, 'org.freedesktop.PackageKit.Transaction');
        assertEqual(timeoutBus.subscriptions.size, 0);

        // 2. Gio.Cancellable abort sends Cancel to active txPath
        const abortBus = new StubSystemBus();
        const abortCalls = [];
        const cancellable = new Gio.Cancellable();
        const abortSvc = new PackageUpdateService({
            systemBus: abortBus,
            pkTimeoutMs: 5000,
            findProgramInPath: () => null,
            dbusCallFn: async (_busName, objectPath, iface, method) => {
                abortCalls.push({objectPath, iface, method});
                if (method === 'CreateTransaction')
                    return new GLib.Variant('(o)', ['/abort_cancel_tx']);
                if (method === 'GetUpdates') {
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                        cancellable.cancel();
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return null;
            },
        });
        await abortSvc.checkSpecs(spec, cancellable);
        const abortCancel = abortCalls.find(c => c.method === 'Cancel');
        assert(abortCancel, 'Expected Transaction.Cancel to be called on cancellable abort');
        assertEqual(abortCancel.objectPath, '/abort_cancel_tx');
        assertEqual(abortCancel.iface, 'org.freedesktop.PackageKit.Transaction');
        assertEqual(abortBus.subscriptions.size, 0);
        await sleep(30);
    });
});
