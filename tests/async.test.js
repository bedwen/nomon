/**
 * tests/async.test.js
 *
 * Unit tests for shared/async.js (non-blocking Gio/GLib async helpers).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertRejects,
    describe,
    sleep,
    test,
} from './harness.js';
import {
    createDbusProxy,
    dbusCall,
    dbusCallJson,
    dbusGetProperty,
    disconnectCancellableHandler,
    ensureDirectoryAsync,
    execCommand,
    listDirectory,
    mapWithConcurrency,
    readTextFile,
    setModeNoFollowAsync,
    writeBytesFile,
    writeTextFile,
} from '../shared/async.js';

function createTempDir() {
    const template = GLib.build_filenamev([GLib.get_tmp_dir(), 'nomon-test-XXXXXX']);
    return GLib.dir_make_tmp('nomon-test-XXXXXX') ?? GLib.mkdtemp(template);
}

function removeDirRecursive(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return;

    const enumerator = dir.enumerate_children(
        'standard::name,standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null
    );
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const childPath = GLib.build_filenamev([dirPath, info.get_name()]);
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            removeDirRecursive(childPath);
        else
            Gio.File.new_for_path(childPath).delete(null);
    }
    enumerator.close(null);
    dir.delete(null);
}

describe('shared/async.js - Async I/O & Subprocess Helpers', () => {
    test('writeTextFile() and readTextFile() round-trip UTF-8 content and overwrite existing files', async () => {
        const tmpDir = createTempDir();
        try {
            const filePath = GLib.build_filenamev([tmpDir, 'sample.txt']);
            const initialContent = 'Hello Nomon! UTF-8: café 🚀\nLine 2';

            await writeTextFile(filePath, initialContent);
            const readBack = await readTextFile(filePath);
            assertEqual(readBack, initialContent);

            const updatedContent = 'Updated content';
            await writeTextFile(filePath, updatedContent);
            const readUpdated = await readTextFile(filePath);
            assertEqual(readUpdated, updatedContent);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('readTextFile() rejects for a non-existent file', async () => {
        const missingPath = GLib.build_filenamev([
            GLib.get_tmp_dir(),
            `nomon-does-not-exist-${Date.now()}.txt`,
        ]);
        await assertRejects(() => readTextFile(missingPath));
    });

    test('readTextFile() and writeTextFile() reject when cancelled', async () => {
        const tmpDir = createTempDir();
        try {
            const filePath = GLib.build_filenamev([tmpDir, 'cancel.txt']);
            await writeTextFile(filePath, 'content');

            const cancelled = new Gio.Cancellable();
            cancelled.cancel();

            await assertRejects(() => readTextFile(filePath, cancelled));
            await assertRejects(() => writeTextFile(filePath, 'new', cancelled));
            await assertRejects(() => writeTextFile(filePath, 'new', {cancellable: cancelled, privateFile: true}));
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('writeTextFile() with privateFile: true creates 0600 files atomically in both 3-arg and 4-arg forms', async () => {
        const tmpDir = createTempDir();
        try {
            const path3Arg = GLib.build_filenamev([tmpDir, 'secret-3arg.json']);
            await writeTextFile(path3Arg, '{"secret":1}', {privateFile: true});

            const info3 = Gio.File.new_for_path(path3Arg).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            assertEqual(info3.get_attribute_uint32('unix::mode') & 0o777, 0o600);
            assertEqual(await readTextFile(path3Arg), '{"secret":1}');

            // Overwriting with 4-arg (cancellable, options) keeps 0600 permissions
            const path4Arg = GLib.build_filenamev([tmpDir, 'secret-4arg.json']);
            const cancellable = new Gio.Cancellable();
            await writeTextFile(path4Arg, 'first', cancellable, {privateFile: true});
            await writeTextFile(path4Arg, 'second', cancellable, {privateFile: true});

            const info4 = Gio.File.new_for_path(path4Arg).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            assertEqual(info4.get_attribute_uint32('unix::mode') & 0o777, 0o600);
            assertEqual(await readTextFile(path4Arg), 'second');

            // privateOnly alias and writeBytesFile create 0600 files atomically
            const pathPrivateOnly = GLib.build_filenamev([tmpDir, 'secret-only.json']);
            await writeTextFile(pathPrivateOnly, '{"ok":true}', null, {privateOnly: true});
            const infoPrivateOnly = Gio.File.new_for_path(pathPrivateOnly).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            assertEqual(infoPrivateOnly.get_attribute_uint32('unix::mode') & 0o777, 0o600);

            const binPath = GLib.build_filenamev([tmpDir, 'secret.bin']);
            await writeBytesFile(binPath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), null, {privateOnly: true});
            const infoBin = Gio.File.new_for_path(binPath).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            assertEqual(infoBin.get_attribute_uint32('unix::mode') & 0o777, 0o600);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('readTextFile() enforces maxBytes limit before loading oversized files', async () => {
        const tmpDir = createTempDir();
        try {
            const filePath = GLib.build_filenamev([tmpDir, 'bounded.txt']);
            await writeTextFile(filePath, '0123456789');

            assertEqual(await readTextFile(filePath, {maxBytes: 10}), '0123456789');
            assertEqual(await readTextFile(filePath, null, {maxBytes: 16}), '0123456789');

            const tooLargeErr = await assertRejects(() => readTextFile(filePath, {maxBytes: 5}));
            assert(tooLargeErr instanceof RangeError, `Expected RangeError, got ${tooLargeErr}`);

            const badLimitErr = await assertRejects(() => readTextFile(filePath, {maxBytes: -1}));
            assert(badLimitErr instanceof RangeError, `Expected RangeError for invalid maxBytes, got ${badLimitErr}`);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('setModeNoFollowAsync() and ensureDirectoryAsync() tighten existing dirs and refuse symlinks', async () => {
        const tmpDir = createTempDir();
        try {
            // Pre-existing 0755 directory is tightened to 0700 on EXISTS
            const existingDir = GLib.build_filenamev([tmpDir, 'existing-loose']);
            const dirFile = Gio.File.new_for_path(existingDir);
            dirFile.make_directory(null);
            const looseAttr = new Gio.FileInfo();
            looseAttr.set_attribute_uint32('unix::mode', 0o755);
            dirFile.set_attributes_from_info(looseAttr, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);

            await ensureDirectoryAsync(existingDir, null, 0o700);
            const tightenedInfo = dirFile.query_info('unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            assertEqual(tightenedInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700);

            // Symlink pointing to a 0755 directory must be rejected without altering target mode
            const realTarget = GLib.build_filenamev([tmpDir, 'real-target']);
            const realTargetFile = Gio.File.new_for_path(realTarget);
            realTargetFile.make_directory(null);
            realTargetFile.set_attributes_from_info(looseAttr, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);

            const linkPath = GLib.build_filenamev([tmpDir, 'link-to-target']);
            Gio.File.new_for_path(linkPath).make_symbolic_link(realTarget, null);

            await assertRejects(() => setModeNoFollowAsync(linkPath, 0o700));
            await assertRejects(() => ensureDirectoryAsync(linkPath, null, 0o700));

            const afterInfo = realTargetFile.query_info('unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            assertEqual(afterInfo.get_attribute_uint32('unix::mode') & 0o777, 0o755);

            // Missing path propagates error instead of silently swallowing
            const missingPath = GLib.build_filenamev([tmpDir, 'does-not-exist']);
            await assertRejects(() => setModeNoFollowAsync(missingPath, 0o600));
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('ensureDirectoryAsync() creates nested directories asynchronously, is idempotent, applies mode, and respects cancellation', async () => {
        const tmpDir = createTempDir();
        try {
            const nestedDir = GLib.build_filenamev([tmpDir, 'level1', 'level2', 'images']);
            await ensureDirectoryAsync(nestedDir, null, 0o700);

            const dirFile = Gio.File.new_for_path(nestedDir);
            assertEqual(dirFile.query_exists(null), true);
            const info = dirFile.query_info('standard::type,unix::mode', Gio.FileQueryInfoFlags.NONE, null);
            assertEqual(info.get_file_type(), Gio.FileType.DIRECTORY);
            assertEqual(info.get_attribute_uint32('unix::mode') & 0o777, 0o700);

            // Idempotent when called again on existing directory
            await ensureDirectoryAsync(nestedDir, null, 0o700);

            // Pre-cancelled cancellable rejects without creating the target directory
            const cancelledDir = GLib.build_filenamev([tmpDir, 'should-not-exist']);
            const cancellable = new Gio.Cancellable();
            cancellable.cancel();
            const cancelErr = await assertRejects(() => ensureDirectoryAsync(cancelledDir, cancellable));
            assert(
                cancelErr.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                `Expected Gio.IOErrorEnum.CANCELLED, got: ${cancelErr}`
            );
            assertEqual(Gio.File.new_for_path(cancelledDir).query_exists(null), false);

            // Invalid path rejects with TypeError
            const typeErr = await assertRejects(() => ensureDirectoryAsync(''));
            assert(typeErr instanceof TypeError, `Expected TypeError, got ${typeErr}`);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('listDirectory() returns all entry names and rejects on missing dir or cancellation', async () => {
        const tmpDir = createTempDir();
        try {
            await writeTextFile(GLib.build_filenamev([tmpDir, 'alpha.txt']), 'a');
            await writeTextFile(GLib.build_filenamev([tmpDir, 'beta.txt']), 'b');
            Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'subdir'])).make_directory(null);

            const entries = await listDirectory(tmpDir);
            entries.sort();
            assertDeepEqual(entries, ['alpha.txt', 'beta.txt', 'subdir']);

            const cancelled = new Gio.Cancellable();
            cancelled.cancel();
            await assertRejects(() => listDirectory(tmpDir, cancelled));

            const missingDir = GLib.build_filenamev([tmpDir, 'no-such-dir']);
            await assertRejects(() => listDirectory(missingDir));
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('execCommand() captures stdout and exit status on success', async () => {
        const result = await execCommand(['/bin/sh', '-c', 'printf "hello world"']);
        assertEqual(result.ok, true);
        assertEqual(result.exitStatus, 0);
        assertEqual(result.stdout, 'hello world');
        assertEqual(result.stderr, '');
    });

    test('execCommand() captures stderr and non-zero exit status on failure', async () => {
        const result = await execCommand(['/bin/sh', '-c', 'printf "boom" >&2; exit 7']);
        assertEqual(result.ok, false);
        assertEqual(result.exitStatus, 7);
        assertEqual(result.termSignal, null);
        assertEqual(result.stdout, '');
        assertEqual(result.stderr, 'boom');
    });

    test('execCommand() surfaces signal-terminated exit status cleanly without hiding termination errors', async () => {
        const sigTermResult = await execCommand(['/bin/sh', '-c', 'kill -TERM $$']);
        assertEqual(sigTermResult.ok, false);
        assertEqual(sigTermResult.termSignal, 15);
        assertEqual(sigTermResult.exitStatus, 143);

        const sigKillResult = await execCommand(['/bin/sh', '-c', 'kill -KILL $$']);
        assertEqual(sigKillResult.ok, false);
        assertEqual(sigKillResult.termSignal, 9);
        assertEqual(sigKillResult.exitStatus, 137);
    });

    test('execCommand() respects cwd option', async () => {
        const tmpDir = createTempDir();
        try {
            const result = await execCommand(['/bin/pwd'], {cwd: tmpDir});
            assertEqual(result.ok, true);
            assertEqual(result.stdout.trim(), tmpDir);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('execCommand() rejects when cancelled via Gio.Cancellable', async () => {
        const cancellable = new Gio.Cancellable();
        cancellable.cancel();

        await assertRejects(() => execCommand(['/bin/sh', '-c', 'sleep 2'], {cancellable}));
    });

    test('execCommand() rejects when binary does not exist', async () => {
        await assertRejects(() => execCommand(['/nonexistent-nomon-binary-xyz']));
        assert(true);
    });

    test('execCommand() completes normally when finishing before timeoutMs', async () => {
        const result = await execCommand(['/bin/sh', '-c', 'printf "fast"'], {timeoutMs: 2000});
        assertEqual(result.ok, true);
        assertEqual(result.exitStatus, 0);
        assertEqual(result.stdout, 'fast');
    });

    test('execCommand() terminates child subprocess on timeout and rejects with TIMED_OUT', async () => {
        const tmpDir = createTempDir();
        try {
            const pidFile = GLib.build_filenamev([tmpDir, 'child.pid']);
            const startUs = GLib.get_monotonic_time();

            const err = await assertRejects(
                () => execCommand(
                    ['/bin/sh', '-c', `echo $$ > "${pidFile}"; exec sleep 30`],
                    {timeoutMs: 120}
                ),
                /timed out/i
            );

            const elapsedMs = (GLib.get_monotonic_time() - startUs) / 1000;
            assert(elapsedMs < 3000, `Expected prompt timeout rejection, took ${elapsedMs}ms`);
            assert(
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT),
                `Expected Gio.IOErrorEnum.TIMED_OUT, got: ${err}`
            );

            // Give GLib's child watch a brief moment to reap the force-exited child
            await sleep(80);
            if (Gio.File.new_for_path(pidFile).query_exists(null)) {
                const pid = (await readTextFile(pidFile)).trim();
                assert(pid.length > 0, 'Expected child PID to be recorded');
                assert(
                    !Gio.File.new_for_path(`/proc/${pid}`).query_exists(null),
                    `Expected timed-out subprocess (PID ${pid}) to be terminated`
                );
            }
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('execCommand() terminates running child subprocess on mid-flight Gio.Cancellable cancellation', async () => {
        const tmpDir = createTempDir();
        try {
            const pidFile = GLib.build_filenamev([tmpDir, 'cancel.pid']);
            const cancellable = new Gio.Cancellable();

            let cancelTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                cancelTimerId = 0;
                cancellable.cancel();
                return GLib.SOURCE_REMOVE;
            });

            try {
                const err = await assertRejects(
                    () => execCommand(
                        ['/bin/sh', '-c', `echo $$ > "${pidFile}"; exec sleep 30`],
                        {cancellable, timeoutMs: 5000}
                    )
                );

                assert(
                    err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                    `Expected Gio.IOErrorEnum.CANCELLED, got: ${err}`
                );
            } finally {
                if (cancelTimerId) {
                    try {
                        GLib.Source.remove(cancelTimerId);
                    } catch {
                        // Already fired
                    }
                }
            }

            await sleep(80);
            if (Gio.File.new_for_path(pidFile).query_exists(null)) {
                const pid = (await readTextFile(pidFile)).trim();
                assert(pid.length > 0, 'Expected child PID to be recorded');
                assert(
                    !Gio.File.new_for_path(`/proc/${pid}`).query_exists(null),
                    `Expected cancelled subprocess (PID ${pid}) to be terminated`
                );
            }
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('execCommand() does not spawn child when Gio.Cancellable is already cancelled', async () => {
        const tmpDir = createTempDir();
        try {
            const sentinel = GLib.build_filenamev([tmpDir, 'should-not-exist']);
            const cancellable = new Gio.Cancellable();
            cancellable.cancel();

            const err = await assertRejects(() => execCommand(
                ['/bin/sh', '-c', `touch "${sentinel}"`],
                {cancellable}
            ));

            assert(
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                `Expected Gio.IOErrorEnum.CANCELLED, got: ${err}`
            );
            await sleep(40);
            assert(
                !Gio.File.new_for_path(sentinel).query_exists(null),
                'Pre-cancelled command should not have been spawned'
            );
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('execCommand() rejects with RangeError on invalid timeoutMs', async () => {
        const negErr = await assertRejects(() => execCommand(['/bin/true'], {timeoutMs: -10}));
        assert(negErr instanceof RangeError, `Expected RangeError, got ${negErr}`);

        const nanErr = await assertRejects(() => execCommand(['/bin/true'], {timeoutMs: Number.NaN}));
        assert(nanErr instanceof RangeError, `Expected RangeError, got ${nanErr}`);
    });

    test('disconnectCancellableHandler() disconnects immediately, defers safely inside cancel callback, and ignores invalid inputs', async () => {
        // Safe no-ops on null/zero inputs
        disconnectCancellableHandler(null, 1, false);
        disconnectCancellableHandler(new Gio.Cancellable(), 0, false);

        // Immediate disconnect prevents callback from firing on cancel()
        const immediateCancellable = new Gio.Cancellable();
        let immediateFired = 0;
        const immediateId = immediateCancellable.connect(() => {
            immediateFired++;
        });
        disconnectCancellableHandler(immediateCancellable, immediateId, false);
        immediateCancellable.cancel();
        assertEqual(immediateFired, 0);

        // Errors thrown by disconnect() (e.g. already disconnected) are swallowed cleanly
        const throwingMock = {
            disconnect() {
                throw new Error('Handler already disconnected');
            },
        };
        disconnectCancellableHandler(throwingMock, 42, false);

        // Deferred disconnect from inside cancelled callback completes via GLib.idle_add without deadlock
        const deferredCancellable = new Gio.Cancellable();
        let deferredFired = 0;
        let deferredId = 0;
        deferredId = deferredCancellable.connect(() => {
            deferredFired++;
            disconnectCancellableHandler(deferredCancellable, deferredId, true);
        });
        deferredCancellable.cancel();
        assertEqual(deferredFired, 1);

        // Wait for the deferred idle callback to flush cleanly
        await sleep(30);
        assertEqual(deferredFired, 1);
    });
});

/**
 * Deterministic mock Gio.DBusConnection for testing async D-Bus helpers
 * without requiring a live session bus.
 */
class MockDBusConnection {
    constructor(responder = null) {
        this.calls = [];
        this._responder = responder;
    }

    call(
        busName,
        objectPath,
        interfaceName,
        methodName,
        parameters,
        replyType,
        flags,
        timeout,
        cancellable,
        callback
    ) {
        const record = {
            busName,
            objectPath,
            interfaceName,
            methodName,
            parameters,
            replyType,
            flags,
            timeout,
            cancellable,
        };
        this.calls.push(record);

        if (!this._responder)
            return;

        const outcome = this._responder(record);
        if (!outcome || outcome.stall)
            return;

        const deliver = () => {
            callback?.(this, {
                result: outcome.result,
                error: outcome.error,
                cancellable,
            });
        };

        if (outcome.delayMs > 0) {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, outcome.delayMs, () => {
                deliver();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                deliver();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    call_finish(res) {
        if (res.cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Mock D-Bus call cancelled',
            });
        }
        if (res.error)
            throw res.error;
        return res.result;
    }
}

describe('shared/async.js - Async D-Bus Helpers', () => {
    test('dbusCall() forwards arguments, converts string replyType, and resolves reply variant', async () => {
        const bus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(as)', [['org.example.One', 'org.example.Two']]),
        }));

        const params = new GLib.Variant('(s)', ['filter']);
        const reply = await dbusCall(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            {
                bus,
                parameters: params,
                replyType: '(as)',
                flags: Gio.DBusCallFlags.NO_AUTO_START,
                timeoutMs: 2500,
            }
        );

        assertEqual(bus.calls.length, 1);
        const call = bus.calls[0];
        assertEqual(call.busName, 'org.freedesktop.DBus');
        assertEqual(call.objectPath, '/org/freedesktop/DBus');
        assertEqual(call.interfaceName, 'org.freedesktop.DBus');
        assertEqual(call.methodName, 'ListNames');
        assertEqual(call.parameters, params);
        assertEqual(call.replyType.dup_string(), '(as)');
        assertEqual(call.flags, Gio.DBusCallFlags.NO_AUTO_START);
        assertEqual(call.timeout, 2500);
        assert(call.cancellable instanceof Gio.Cancellable);

        assertDeepEqual(reply.deepUnpack(), [['org.example.One', 'org.example.Two']]);
    });

    test('dbusCall() propagates D-Bus errors from call_finish()', async () => {
        const bus = new MockDBusConnection(() => ({
            error: new Error('org.freedesktop.DBus.Error.ServiceUnknown'),
        }));

        await assertRejects(
            () => dbusCall('org.example.Missing', '/obj', 'org.example.Iface', 'Ping', {bus}),
            'ServiceUnknown'
        );
    });

    test('dbusCall() rejects immediately without calling bus when pre-cancelled', async () => {
        const bus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(s)', ['ok']),
        }));
        const cancellable = new Gio.Cancellable();
        cancellable.cancel();

        const err = await assertRejects(
            () => dbusCall('org.example.App', '/obj', 'org.example.Iface', 'Ping', {
                bus,
                cancellable,
            })
        );

        assertEqual(bus.calls.length, 0);
        assert(err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
    });

    test('dbusCall() cancels in-flight call via Gio.Cancellable and cancels internal cancellable', async () => {
        const bus = new MockDBusConnection(() => ({stall: true}));
        const cancellable = new Gio.Cancellable();

        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });

        const err = await assertRejects(
            () => dbusCall('org.example.App', '/obj', 'org.example.Iface', 'SlowCall', {
                bus,
                cancellable,
                timeoutMs: 5000,
            })
        );

        assert(err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
        assertEqual(bus.calls.length, 1);
        assertEqual(bus.calls[0].cancellable.is_cancelled(), true);
    });

    test('dbusCall() rejects stalled call with TIMED_OUT after timeoutMs', async () => {
        const bus = new MockDBusConnection(() => ({stall: true}));

        const err = await assertRejects(
            () => dbusCall('org.example.App', '/obj', 'org.example.Iface', 'HungMethod', {
                bus,
                timeoutMs: 60,
            }),
            /timed out/i
        );

        assert(err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT));
        assertEqual(bus.calls.length, 1);
        assertEqual(bus.calls[0].cancellable.is_cancelled(), true);
    });

    test('dbusCall() rejects with RangeError on invalid timeoutMs', async () => {
        const bus = new MockDBusConnection();
        const err = await assertRejects(
            () => dbusCall('org.example.App', '/obj', 'org.example.Iface', 'Ping', {
                bus,
                timeoutMs: -5,
            })
        );
        assert(err instanceof RangeError, `Expected RangeError, got ${err}`);
    });

    test('dbusCallJson() parses (s) and direct s replies and rejects invalid payloads', async () => {
        const tupleBus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(s)', [JSON.stringify({status: 'ok', count: 3})]),
        }));

        const parsed = await dbusCallJson(
            'org.example.App',
            '/obj',
            'org.example.Iface',
            'GetStatus',
            {bus: tupleBus}
        );
        assertDeepEqual(parsed, {status: 'ok', count: 3});
        assertEqual(tupleBus.calls[0].replyType.dup_string(), '(s)');

        const directBus = new MockDBusConnection(() => ({
            result: new GLib.Variant('s', '{"direct":true}'),
        }));
        const directParsed = await dbusCallJson(
            'org.example.App',
            '/obj',
            'org.example.Iface',
            'GetDirect',
            {bus: directBus, replyType: 's'}
        );
        assertDeepEqual(directParsed, {direct: true});

        const badJsonBus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(s)', ['{not valid json']),
        }));
        const syntaxErr = await assertRejects(
            () => dbusCallJson('org.example.App', '/obj', 'org.example.Iface', 'BadJson', {
                bus: badJsonBus,
            })
        );
        assert(syntaxErr instanceof SyntaxError, `Expected SyntaxError, got ${syntaxErr}`);

        const nonStringBus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(i)', [42]),
        }));
        const typeErr = await assertRejects(
            () => dbusCallJson('org.example.App', '/obj', 'org.example.Iface', 'GetInt', {
                bus: nonStringBus,
                replyType: '(i)',
            })
        );
        assert(typeErr instanceof TypeError, `Expected TypeError, got ${typeErr}`);
    });

    test('dbusGetProperty() reads and unpacks nested variants or returns raw variant when unpack is false', async () => {
        const metadataVariant = new GLib.Variant('a{sv}', {
            title: new GLib.Variant('s', 'Track 1'),
            length: new GLib.Variant('i', 215),
        });
        const bus = new MockDBusConnection(() => ({
            result: new GLib.Variant('(v)', [metadataVariant]),
        }));

        const unpacked = await dbusGetProperty(
            'org.mpris.MediaPlayer2.player',
            '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player',
            'Metadata',
            {bus, timeoutMs: 1000}
        );

        assertEqual(bus.calls.length, 1);
        assertEqual(bus.calls[0].interfaceName, 'org.freedesktop.DBus.Properties');
        assertEqual(bus.calls[0].methodName, 'Get');
        assertDeepEqual(bus.calls[0].parameters.deepUnpack(), [
            'org.mpris.MediaPlayer2.Player',
            'Metadata',
        ]);
        assertEqual(bus.calls[0].replyType.dup_string(), '(v)');
        assertDeepEqual(unpacked, {title: 'Track 1', length: 215});

        const raw = await dbusGetProperty(
            'org.mpris.MediaPlayer2.player',
            '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player',
            'Metadata',
            {bus, unpack: false}
        );
        assert(raw instanceof GLib.Variant, 'Expected raw GLib.Variant when unpack is false');
        assertEqual(raw.get_type_string(), 'a{sv}');
    });

    test('createDbusProxy() rejects on pre-cancelled cancellable, invalid timeoutMs, and unavailable bus', async () => {
        const cancellable = new Gio.Cancellable();
        cancellable.cancel();

        const cancelErr = await assertRejects(() => createDbusProxy(
            'org.example.App',
            '/org/example/App',
            'org.example.App',
            {cancellable}
        ));
        assert(cancelErr.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));

        const rangeErr = await assertRejects(() => createDbusProxy(
            'org.example.App',
            '/org/example/App',
            'org.example.App',
            {timeoutMs: -1}
        ));
        assert(rangeErr instanceof RangeError, `Expected RangeError, got ${rangeErr}`);

        await assertRejects(() => createDbusProxy(
            'org.example.App',
            '/org/example/App',
            'org.example.App',
            {busType: Gio.BusType.NONE, timeoutMs: 500}
        ));
    });
});

describe('shared/async.js - mapWithConcurrency()', () => {
    test('preserves deterministic input ordering under out-of-order completion and enforces concurrency ceiling', async () => {
        const items = [40, 10, 30, 5, 25, 15, 20, 5];
        let active = 0;
        let maxActive = 0;

        const results = await mapWithConcurrency(
            items,
            3,
            async (delayMs, idx) => {
                active++;
                if (active > maxActive)
                    maxActive = active;
                try {
                    await sleep(delayMs);
                    return `${idx}:${delayMs}`;
                } finally {
                    active--;
                }
            }
        );

        assertEqual(maxActive, 3, `Expected peak concurrency 3, got ${maxActive}`);
        assertDeepEqual(results, items.map((d, i) => `${i}:${d}`));
        assertDeepEqual(await mapWithConcurrency([], 4, x => x), []);
        assertDeepEqual(await mapWithConcurrency(new Set([1, 2, 3]), 2, x => x * 10), [10, 20, 30]);
    });

    test('validates arguments and rejects pre-cancelled or mid-flight cancelled operations', async () => {
        const badWorkerErr = await assertRejects(() => mapWithConcurrency([1], 2, null));
        assert(badWorkerErr instanceof TypeError);

        const badConcErr = await assertRejects(() => mapWithConcurrency([1], 0, x => x));
        assert(badConcErr instanceof RangeError);

        const preCancelled = new Gio.Cancellable();
        preCancelled.cancel();
        let called = 0;
        const preErr = await assertRejects(() => mapWithConcurrency(
            [1, 2, 3],
            2,
            () => {
                called++;
            },
            {cancellable: preCancelled}
        ));
        assertEqual(called, 0);
        assert(preErr.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));

        // Mid-flight cancellation stops remaining items and cancels worker cancellable
        const midCancellable = new Gio.Cancellable();
        const started = [];
        let workerSawCancel = false;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
            midCancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });

        const midErr = await assertRejects(() => mapWithConcurrency(
            [0, 1, 2, 3, 4, 5],
            2,
            async (item, _idx, workerCancellable) => {
                started.push(item);
                await sleep(60);
                if (workerCancellable.is_cancelled())
                    workerSawCancel = true;
                return item;
            },
            {cancellable: midCancellable}
        ));
        assert(midErr.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
        assertEqual(workerSawCancel, true, 'Active workers must observe linked cancellable cancellation');
        assert(started.length <= 2, `Expected remaining items not to start after cancel, started=${started.length}`);
    });

    test('failFast: true aborts sibling workers on first error while failFast: false completes remaining items', async () => {
        // failFast: true
        let siblingCancelled = false;
        const startedFast = [];
        const fastErr = await assertRejects(() => mapWithConcurrency(
            [0, 1, 2, 3, 4],
            2,
            async (item, _idx, workerCancellable) => {
                startedFast.push(item);
                if (item === 0) {
                    await sleep(10);
                    throw new Error('boom-0');
                }
                await sleep(50);
                if (workerCancellable.is_cancelled())
                    siblingCancelled = true;
                return item;
            },
            {failFast: true}
        ), 'boom-0');
        assertEqual(fastErr.message, 'boom-0');
        assertEqual(siblingCancelled, true, 'failFast: true must cancel internalCancellable for sibling workers');
        assert(startedFast.length <= 2, `Expected queued items not to start in failFast mode, started=${startedFast.length}`);

        // failFast: false completes all items and reports lowest-index error deterministically
        const completed = [];
        const slowErr = await assertRejects(() => mapWithConcurrency(
            [0, 1, 2, 3],
            2,
            async item => {
                if (item === 1) {
                    await sleep(30);
                    throw new Error('err-1');
                }
                if (item === 2) {
                    await sleep(5);
                    throw new Error('err-2');
                }
                await sleep(10);
                completed.push(item);
                return item;
            },
            {failFast: false}
        ), 'err-1');
        assertEqual(slowErr.message, 'err-1');
        completed.sort((a, b) => a - b);
        assertDeepEqual(completed, [0, 3]);
    });
});
