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
    test,
} from './harness.js';
import {
    execCommand,
    listDirectory,
    readTextFile,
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
        assertEqual(result.stdout, '');
        assertEqual(result.stderr, 'boom');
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
});
