/**
 * tests/fileArchiveExtract.test.js
 *
 * Unit and live integration tests for two-stage safe archive extraction
 * in Nomon File.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {
    ensureDirectoryAsync,
    execCommand,
    listDirectory,
    mapWithConcurrency,
    readTextFile,
    setModeNoFollowAsync,
    writeTextFile,
} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {PopupModalSession} from '../shared/popupModal.js';

import {
    MAX_ARCHIVE_ENTRIES,
    buildArchiveExtractCommand,
    buildArchiveInspectCommand,
    buildArchiveListCommand,
    parseArchiveInspection,
    validateArchiveEntries,
    validateArchiveInspection,
} from '../extensions/file/logic/commandBuilder.js';
import {
    buildExtractOutputDir,
    joinPath,
} from '../extensions/file/logic/outputNaming.js';
import {
    ARCHIVE_EXTS,
    TOOL_DEFINITIONS,
    buildMenuSlices,
    classifyFiles,
} from '../extensions/file/logic/toolCapabilities.js';

describe('Nomon File - archive extraction logic', () => {
    test('classifyFiles identifies supported archive extensions and mixed selections', () => {
        for (const ext of ['zip', 'tar', 'tar.gz', 'tgz', 'tar.bz2', 'tbz2', 'tar.xz', 'txz', 'tar.zst'])
            assert(ARCHIVE_EXTS.has(ext), `ARCHIVE_EXTS should contain ${ext}`);

        const zipInfo = classifyFiles(['/tmp/bundle.zip']);
        assertEqual(zipInfo.kind, 'archive');
        assertEqual(zipInfo.allArchives, true);

        const tzInfo = classifyFiles(['/tmp/a.tar.zst', '/tmp/b.tar.gz']);
        assertEqual(tzInfo.kind, 'archive');
        assertEqual(tzInfo.allArchives, true);

        const mixed = classifyFiles(['/tmp/a.zip', '/tmp/b.png']);
        assertEqual(mixed.allArchives, false);
        assertEqual(mixed.kind, 'mixed');

        assert(TOOL_DEFINITIONS.some(def => def.id === 'unzip' && def.binary === 'unzip'));
    });

    test('buildMenuSlices adds contextual Extract slice with binary-aware availability', () => {
        const zipEnabled = buildMenuSlices(['/tmp/a.zip'], {unzip: true, tar: false, zstd: false});
        const extractZip = zipEnabled.find(s => s.id === 'extract');
        assert(Boolean(extractZip), 'Extract slice should appear for .zip');
        assertEqual(extractZip.enabled, true);
        assertEqual(extractZip.directAction.action, 'extract-archive');

        const zipMissing = buildMenuSlices(['/tmp/a.zip'], {unzip: false, tar: true, zstd: true});
        const extractZipDisabled = zipMissing.find(s => s.id === 'extract');
        assertEqual(extractZipDisabled.enabled, false);
        assertEqual(extractZipDisabled.missingPackage, 'unzip');

        const tzMissing = buildMenuSlices(['/tmp/a.tar.zst'], {unzip: true, tar: true, zstd: false});
        const extractTzDisabled = tzMissing.find(s => s.id === 'extract');
        assertEqual(extractTzDisabled.enabled, false);
        assertEqual(extractTzDisabled.missingPackage, 'tar + zstd');

        const tarGzOk = buildMenuSlices(['/tmp/a.tar.gz'], {unzip: false, tar: true, zstd: false});
        const extractTarGz = tarGzOk.find(s => s.id === 'extract');
        assertEqual(extractTarGz.enabled, true);

        const nonArchive = buildMenuSlices(['/tmp/photo.png'], {unzip: true, tar: true, zstd: true});
        assertEqual(nonArchive.find(s => s.id === 'extract'), undefined);
    });

    test('buildExtractOutputDir strips compound extensions and avoids collisions', () => {
        assertEqual(
            buildExtractOutputDir({inputPath: '/tmp/work/backup.tar.zst', existingNames: []}),
            '/tmp/work/backup'
        );
        assertEqual(
            buildExtractOutputDir({inputPath: '/tmp/work/backup.tar.gz', existingNames: ['backup']}),
            '/tmp/work/backup_2'
        );
        assertEqual(
            buildExtractOutputDir({inputPath: '/tmp/work/data.zip', existingNames: ['data', 'data_2']}),
            '/tmp/work/data_3'
        );
    });

    test('validateArchiveEntries rejects traversal, absolute paths, backslashes, NUL/control, and count overflow', () => {
        assertDeepEqual(validateArchiveEntries(['dir/', 'dir/hello.txt', 'a.md']), {ok: true, count: 3});
        assertEqual(validateArchiveEntries(['/etc/passwd']).ok, false);
        assertEqual(validateArchiveEntries(['../escape.txt']).ok, false);
        assertEqual(validateArchiveEntries(['sub/../../escape.txt']).ok, false);
        assertEqual(validateArchiveEntries(['sub\\escape.txt']).ok, false);
        assertEqual(validateArchiveEntries(['\\nested\\path']).ok, false);
        assertEqual(validateArchiveEntries(['bad\x00name.txt']).ok, false);
        assertEqual(validateArchiveEntries(['bad\nname.txt']).ok, false);
        assertEqual(validateArchiveEntries(['a', 'b', 'c'], {maxEntries: 2}).ok, false);
        assertEqual(validateArchiveEntries(null).ok, false);
        assert(MAX_ARCHIVE_ENTRIES >= 1000);
    });

    test('buildArchiveListCommand and buildArchiveExtractCommand emit safe argv arrays', () => {
        const tools = {unzip: true, tar: true, zstd: true, nice: false};
        assertDeepEqual(buildArchiveListCommand('/tmp/a.zip', tools).argv, ['unzip', '-Z1', '--', '/tmp/a.zip']);
        assertDeepEqual(
            buildArchiveExtractCommand('/tmp/a.zip', '/tmp/out', tools).argv,
            ['unzip', '-qq', '-n', '-d', '/tmp/out', '--', '/tmp/a.zip']
        );
        assertDeepEqual(
            buildArchiveListCommand('/tmp/a.tar.zst', tools).argv,
            ['tar', '--force-local', '--zstd', '-tf', '/tmp/a.tar.zst']
        );
        assertDeepEqual(
            buildArchiveExtractCommand('/tmp/a.tar.zst', '/tmp/out', tools).argv,
            ['tar', '--force-local', '--zstd', '--no-same-owner', '--no-same-permissions', '-xf', '/tmp/a.tar.zst', '-C', '/tmp/out']
        );
        const withNice = buildArchiveListCommand('/tmp/a.tar.gz', {tar: true, nice: true});
        assertDeepEqual(withNice.argv, ['nice', '-n', '10', 'tar', '--force-local', '-tf', '/tmp/a.tar.gz']);

        assertDeepEqual(buildArchiveInspectCommand('/tmp/a.zip', tools).argv, ['unzip', '-Z', '--', '/tmp/a.zip']);
        assertDeepEqual(
            buildArchiveInspectCommand('/tmp/a.tar.zst', tools).argv,
            ['tar', '--force-local', '--zstd', '-tvf', '/tmp/a.tar.zst']
        );
        assertDeepEqual(
            buildArchiveInspectCommand('/tmp/a.tar.gz', {tar: true, nice: true}).argv,
            ['nice', '-n', '10', 'tar', '--force-local', '-tvf', '/tmp/a.tar.gz']
        );
        assertDeepEqual(
            buildArchiveExtractCommand('/tmp/a.zip', '/tmp/out', {...tools, prlimit: true}, {maxExtractBytes: 1048576}).argv,
            ['prlimit', '--fsize=1048576', '--', 'unzip', '-qq', '-n', '-d', '/tmp/out', '--', '/tmp/a.zip']
        );
        assertDeepEqual(
            buildArchiveExtractCommand('/tmp/a.tar.gz', '/tmp/out', {tar: true, nice: true, prlimit: true}, {maxExtractBytes: 2048}).argv,
            [
                'nice', '-n', '10',
                'prlimit', '--fsize=2048', '--',
                'tar', '--force-local', '--no-same-owner', '--no-same-permissions', '-xf', '/tmp/a.tar.gz', '-C', '/tmp/out',
            ]
        );
    });

    test('parseArchiveInspection and validateArchiveInspection enforce sizes, entry types, and parseability', () => {
        const oneMib = 1024 * 1024;

        // unzip -Zt summary-only output
        const zipSummaryOk = validateArchiveInspection(
            'unzip',
            '2 files, 500 bytes uncompressed, 14 bytes compressed:  97.2%\n',
            {maxExtractBytes: oneMib}
        );
        assertEqual(zipSummaryOk.ok, true);
        assertEqual(zipSummaryOk.totalBytes, 500);
        assertEqual(zipSummaryOk.entryCount, 2);

        const zipSummaryBomb = validateArchiveInspection(
            'unzip',
            '1 file, 16777216 bytes uncompressed, 16310 bytes compressed:  99.9%\n',
            {maxExtractBytes: oneMib}
        );
        assertEqual(zipSummaryBomb.ok, false);
        assert(zipSummaryBomb.reason.includes('limit'));

        // unzip -Z full listing with regular, directory, unknown-mode regular, and DOS attributes
        const zipFull = [
            'Archive:  /tmp/sample.zip',
            'Zip file size: 441 bytes, number of entries: 3',
            'drwxr-xr-x  3.0 unx        0 bx stor 26-Dec-30 15:20 dir/',
            '?rw-------  2.0 unx      500 b- defN 26-Dec-30 15:20 dir/hello world.txt',
            '-rw-a--     2.0 fat       12 b- stor 80-Jan-01 00:00 dos.txt',
            '3 files, 512 bytes uncompressed, 40 bytes compressed:  92.2%',
        ].join('\n');
        const zipFullOk = validateArchiveInspection('unzip', zipFull, {maxExtractBytes: oneMib});
        assertEqual(zipFullOk.ok, true);
        assertEqual(zipFullOk.totalBytes, 512);
        assertEqual(zipFullOk.entryCount, 3);

        // unzip -Z rejects symlink and FIFO entries before extraction
        const zipSymlink = [
            'Archive:  /tmp/sym.zip',
            'Zip file size: 127 bytes, number of entries: 1',
            'lrwxrwxrwx  2.0 unx       11 b- stor 80-Jan-01 00:00 evil_link',
            '1 file, 11 bytes uncompressed, 11 bytes compressed:  0.0%',
        ].join('\n');
        const zipSymRes = validateArchiveInspection('unzip', zipSymlink, {maxExtractBytes: oneMib});
        assertEqual(zipSymRes.ok, false);
        assert(zipSymRes.reason.includes('symbolic link'));

        const zipFifo = [
            'Archive:  /tmp/fifo.zip',
            'Zip file size: 127 bytes, number of entries: 1',
            'prw-r--r--  2.0 unx        0 b- stor 80-Jan-01 00:00 named_pipe',
            '1 file, 0 bytes uncompressed, 0 bytes compressed:  0.0%',
        ].join('\n');
        const zipFifoRes = validateArchiveInspection('unzip', zipFifo, {maxExtractBytes: oneMib});
        assertEqual(zipFifoRes.ok, false);
        assert(zipFifoRes.reason.includes('special file'));

        // tar -tvf output
        const tarOkOut = [
            'drwxr-xr-x 0/0               0 2026-12-30 15:19 dir/',
            '-rw-r--r-- 0/0            1024 2026-12-30 15:19 dir/hello world.txt',
        ].join('\n');
        const tarOk = validateArchiveInspection('tar', tarOkOut, {maxExtractBytes: oneMib});
        assertEqual(tarOk.ok, true);
        assertEqual(tarOk.totalBytes, 1024);
        assertEqual(tarOk.entryCount, 2);

        const tarBombOut = '-rw-r--r-- 0/0        16777216 2026-12-30 15:19 zeros.bin\n';
        const tarBomb = validateArchiveInspection('tar', tarBombOut, {maxExtractBytes: oneMib});
        assertEqual(tarBomb.ok, false);
        assert(tarBomb.reason.includes('limit'));

        // tar -tvf rejects symlinks, hardlinks, FIFOs, devices, sockets
        const tarSym = validateArchiveInspection('tar', 'lrwxrwxrwx 0/0 0 2026-12-30 15:19 evil -> /etc/hosts\n');
        assertEqual(tarSym.ok, false);
        assert(tarSym.reason.includes('symbolic link'));

        const tarHard = validateArchiveInspection('tar', 'hrw-r--r-- 0/0 0 2026-12-30 15:19 hard link to a.txt\n');
        assertEqual(tarHard.ok, false);
        assert(tarHard.reason.includes('hard link'));

        const tarCharDev = validateArchiveInspection('tar', 'crw-r--r-- 0/0 1,3 2026-12-30 15:19 dev_null\n');
        assertEqual(tarCharDev.ok, false);
        assert(tarCharDev.reason.includes('special file'));

        const tarBlkDev = validateArchiveInspection('tar', 'brw-r--r-- 0/0 8,0 2026-12-30 15:19 blk_dev\n');
        assertEqual(tarBlkDev.ok, false);
        assert(tarBlkDev.reason.includes('special file'));

        const tarFifo = validateArchiveInspection('tar', 'prw-r--r-- 0/0 0 2026-12-30 15:19 my_fifo\n');
        assertEqual(tarFifo.ok, false);
        assert(tarFifo.reason.includes('special file'));

        // Unparseable or empty unzip output must be rejected
        assertEqual(parseArchiveInspection('unzip', '').ok, false);
        assertEqual(parseArchiveInspection('unzip', 'garbled output without totals').ok, false);
        assertEqual(parseArchiveInspection('tar', 'not a valid tar listing line').ok, false);
        assertEqual(parseArchiveInspection('unknown', '').ok, false);
    });
});

describe('Nomon File - live safe archive extraction', () => {
    const createMockSettings = () => ({
        get_int: key => (key === 'max-file-size-mb' ? 50 : 30),
        get_string: () => '_edited',
        get_boolean: () => true,
    });

    test('extracts .zip and .tar.zst archives, enforces byte limit, rejects symlinks, and cleans up', async () => {
        const hasZip = (await execCommand(['which', 'zip'])).ok;
        const hasUnzip = (await execCommand(['which', 'unzip'])).ok;
        const hasTar = (await execCommand(['which', 'tar'])).ok;
        const hasZstd = (await execCommand(['which', 'zstd'])).ok;
        if (!hasZip || !hasUnzip || !hasTar || !hasZstd)
            return;

        const {FileProcessorService, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');
        const baseTmp = GLib.dir_make_tmp('nomon-file-extract-test-XXXXXX');
        const tracker = new ResourceTracker();

        try {
            const srcDir = joinPath(baseTmp, 'src');
            await execCommand(['mkdir', '-p', joinPath(srcDir, 'nested')]);
            await writeTextFile(joinPath(srcDir, 'hello.txt'), 'hello archive');
            await writeTextFile(joinPath(joinPath(srcDir, 'nested'), 'deep.txt'), 'nested content');

            const zipPath = joinPath(baseTmp, 'sample.zip');
            const zipRes = await execCommand(['zip', '-r', '-q', zipPath, 'hello.txt', 'nested'], {cwd: srcDir});
            assert(zipRes.ok, `zip failed: ${zipRes.stderr}`);

            const tarZstPath = joinPath(baseTmp, 'bundle.tar.zst');
            const tarRes = await execCommand(['tar', '--force-local', '--zstd', '-cf', tarZstPath, '-C', srcDir, 'hello.txt', 'nested']);
            assert(tarRes.ok, `tar.zst failed: ${tarRes.stderr}`);

            const fakeDetector = {
                detectAsync: async () => ({unzip: true, tar: true, zstd: true, nice: false}),
            };
            const processor = new FileProcessorService(tracker, createMockSettings(), fakeDetector);

            const zipOut = await processor.executeAction({action: 'extract-archive'}, [zipPath]);
            assertEqual(zipOut.ok, true);
            assertDeepEqual(zipOut.outputPaths, [joinPath(baseTmp, 'sample')]);
            assertEqual(await readTextFile(joinPath(joinPath(baseTmp, 'sample'), 'hello.txt')), 'hello archive');
            assertEqual(await readTextFile(joinPath(joinPath(joinPath(baseTmp, 'sample'), 'nested'), 'deep.txt')), 'nested content');

            // Second extraction avoids collision
            const zipOut2 = await processor.executeAction({action: 'extract-archive'}, [zipPath]);
            assertDeepEqual(zipOut2.outputPaths, [joinPath(baseTmp, 'sample_2')]);

            // .tar.zst extraction
            const tarOut = await processor.executeAction({action: 'extract-archive'}, [tarZstPath]);
            assertEqual(tarOut.ok, true);
            assertDeepEqual(tarOut.outputPaths, [joinPath(baseTmp, 'bundle')]);
            assertEqual(await readTextFile(joinPath(joinPath(joinPath(baseTmp, 'bundle'), 'nested'), 'deep.txt')), 'nested content');

            // Zip-bomb byte limit guard
            let limitErr = null;
            try {
                await processor.executeAction({action: 'extract-archive'}, [zipPath], {maxExtractBytes: 5});
            } catch (err) {
                limitErr = err;
            }
            assert(limitErr && String(limitErr.message).includes('limit'), 'Expected maxExtractBytes rejection');

            // Symlink rejection in tar archive
            const symDir = joinPath(baseTmp, 'sym-src');
            await execCommand(['mkdir', '-p', symDir]);
            await execCommand(['ln', '-s', '/etc/hosts', joinPath(symDir, 'evil_link')]);
            const symTar = joinPath(baseTmp, 'sym.tar');
            await execCommand(['tar', '--force-local', '-cf', symTar, '-C', symDir, 'evil_link']);

            let symErr = null;
            try {
                await processor.executeAction({action: 'extract-archive'}, [symTar]);
            } catch (err) {
                symErr = err;
            }
            assert(symErr && String(symErr.message).includes('symbolic link'), 'Expected symlink rejection');

            const remaining = await listDirectory(baseTmp);
            assert(!remaining.includes('sym'), 'Failed symlink extraction must not create output directory');
            assertEqual(tracker._cancellables.size, 0);
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('rejects 16 MiB .zip and .tar.gz archive bombs before writing >1 MiB to disk', async () => {
        const hasPython = (await execCommand(['which', 'python3'])).ok;
        const hasUnzip = (await execCommand(['which', 'unzip'])).ok;
        const hasTar = (await execCommand(['which', 'tar'])).ok;
        if (!hasPython || !hasUnzip || !hasTar)
            return;

        const {FileProcessorService, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');
        const baseTmp = GLib.dir_make_tmp('nomon-file-bomb-test-XXXXXX');
        const tracker = new ResourceTracker();

        const measureDirBytes = async dirPath => {
            let total = 0;
            const walk = async absDir => {
                let enumerator;
                try {
                    enumerator = await Gio.File.new_for_path(absDir).enumerate_children_async(
                        'standard::name,standard::type,standard::size,standard::is-symlink',
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        GLib.PRIORITY_DEFAULT,
                        null
                    );
                } catch {
                    return;
                }
                try {
                    for (;;) {
                        const infos = await enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, null);
                        if (!infos || infos.length === 0)
                            break;
                        for (const info of infos) {
                            const name = info.get_name();
                            if (!name || name === '.' || name === '..')
                                continue;
                            if (info.get_is_symlink?.())
                                continue;
                            const type = info.get_file_type();
                            if (type === Gio.FileType.DIRECTORY)
                                await walk(joinPath(absDir, name));
                            else if (type === Gio.FileType.REGULAR)
                                total += Math.max(0, info.get_size());
                        }
                    }
                } finally {
                    await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
                }
            };
            await walk(dirPath);
            return total;
        };

        try {
            const bombZip = joinPath(baseTmp, 'bomb.zip');
            const bombTarGz = joinPath(baseTmp, 'bomb.tar.gz');
            const symZip = joinPath(baseTmp, 'sym.zip');
            const fifoTar = joinPath(baseTmp, 'fifo.tar');

            // Generate small compressed 16 MiB zero-byte bombs and special-entry archives
            const genScript = [
                'import io, os, sys, tarfile, zipfile',
                'bomb_zip, bomb_tgz, sym_zip, fifo_tar = sys.argv[1:5]',
                'payload = b"\\x00" * (16 * 1024 * 1024)',
                'with zipfile.ZipFile(bomb_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:',
                '    zf.writestr("zeros.bin", payload)',
                'with tarfile.open(bomb_tgz, "w:gz") as tf:',
                '    ti = tarfile.TarInfo("zeros.bin")',
                '    ti.size = len(payload)',
                '    tf.addfile(ti, io.BytesIO(payload))',
                'with zipfile.ZipFile(sym_zip, "w") as zf:',
                '    zi = zipfile.ZipInfo("evil_link")',
                '    zi.create_system = 3',
                '    zi.external_attr = 0o120777 << 16',
                '    zf.writestr(zi, "/etc/hosts")',
                'with tarfile.open(fifo_tar, "w") as tf:',
                '    ti = tarfile.TarInfo("evil_fifo")',
                '    ti.type = tarfile.FIFOTYPE',
                '    tf.addfile(ti)',
            ].join('\n');
            const genRes = await execCommand(['python3', '-I', '-c', genScript, bombZip, bombTarGz, symZip, fifoTar]);
            assert(genRes.ok, `Fixture generation failed: ${genRes.stderr}`);

            const maxExtractBytes = 1 * 1024 * 1024;
            const fakeDetector = {
                detectAsync: async () => ({unzip: true, tar: true, zstd: false, nice: false, prlimit: false}),
            };
            const processor = new FileProcessorService(tracker, createMockSettings(), fakeDetector);

            // 1. Pre-extraction rejection for both .zip and .tar.gz bombs
            for (const tc of [
                {label: 'zip', file: bombZip},
                {label: 'tar.gz', file: bombTarGz},
            ]) {
                const stageDir = joinPath(baseTmp, `stage-${tc.label}`);
                await ensureDirectoryAsync(stageDir, null, 0o700);
                const extractDir = joinPath(stageDir, 'extracted');
                let peakExtractedBytes = 0;
                const observedEnvs = [];
                const observedArgvs = [];

                const helpers = {
                    ensureDirectoryAsync,
                    listDirectory,
                    mapWithConcurrency,
                    execCommand: async (argv, opts = {}) => {
                        observedArgvs.push(argv);
                        observedEnvs.push(opts?.env ?? null);
                        const res = await execCommand(argv, opts);
                        const bytes = await measureDirBytes(extractDir);
                        if (bytes > peakExtractedBytes)
                            peakExtractedBytes = bytes;
                        return res;
                    },
                };

                const cancellable = new Gio.Cancellable();
                let err = null;
                try {
                    await processor._executeSingleInputItem({
                        action: {action: 'extract-archive'},
                        itemPath: tc.file,
                        allInputPaths: [tc.file],
                        itemStageDir: stageDir,
                        profileDir: '',
                        timeoutMs: 30000,
                        suffix: '_edited',
                        preferDirect: true,
                        availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: false},
                        dirTakenCache: new Map(),
                        cancellable,
                        helpers,
                        maxExtractBytes,
                    });
                } catch (e) {
                    err = e;
                }

                assert(err && String(err.message).includes('limit'), `Expected size limit error for ${tc.label}, got: ${err}`);
                assert(
                    peakExtractedBytes <= maxExtractBytes,
                    `Expected peak extracted bytes <= ${maxExtractBytes} for ${tc.label}, got ${peakExtractedBytes}`
                );
                assertEqual(peakExtractedBytes, 0, `Expected Stage 1 to block ${tc.label} before writing to disk`);
                assert(
                    observedEnvs.every(env => env && env.LC_ALL === 'C'),
                    `Expected LC_ALL=C on Stage 1 inspection for ${tc.label}`
                );
                assert(
                    !observedArgvs.some(argv => argv.includes('-d') || argv.includes('-xf')),
                    `Expected Stage 2 extraction not to launch for ${tc.label}`
                );
            }

            // 2. Stage 1 symlink (.zip) and FIFO (.tar) rejection before Stage 2
            for (const tc of [
                {label: 'sym-zip', file: symZip, expectMsg: 'symbolic link'},
                {label: 'fifo-tar', file: fifoTar, expectMsg: 'special file'},
            ]) {
                const stageDir = joinPath(baseTmp, `stage-${tc.label}`);
                await ensureDirectoryAsync(stageDir, null, 0o700);
                let stage2Called = false;
                const helpers = {
                    ensureDirectoryAsync,
                    listDirectory,
                    mapWithConcurrency,
                    execCommand: async (argv, opts = {}) => {
                        if (argv.includes('-d') || argv.includes('-xf'))
                            stage2Called = true;
                        return execCommand(argv, opts);
                    },
                };

                let err = null;
                try {
                    await processor._executeSingleInputItem({
                        action: {action: 'extract-archive'},
                        itemPath: tc.file,
                        allInputPaths: [tc.file],
                        itemStageDir: stageDir,
                        profileDir: '',
                        timeoutMs: 30000,
                        suffix: '_edited',
                        preferDirect: true,
                        availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: false},
                        dirTakenCache: new Map(),
                        cancellable: new Gio.Cancellable(),
                        helpers,
                        maxExtractBytes,
                    });
                } catch (e) {
                    err = e;
                }
                assert(
                    err && String(err.message).includes(tc.expectMsg),
                    `Expected "${tc.expectMsg}" rejection for ${tc.label}, got: ${err}`
                );
                assertEqual(stage2Called, false, `Stage 2 must not run for ${tc.label}`);
            }

            // 3. Stage 2 runtime enforcement (prlimit --fsize) against spoofed Stage 1 metadata
            const hasPrlimit = (await execCommand(['which', 'prlimit'])).ok;
            if (hasPrlimit) {
                const stageDir = joinPath(baseTmp, 'stage-spoofed-prlimit');
                await ensureDirectoryAsync(stageDir, null, 0o700);
                const extractDir = joinPath(stageDir, 'extracted');
                let peakExtractedBytes = 0;

                const helpers = {
                    ensureDirectoryAsync,
                    listDirectory,
                    mapWithConcurrency,
                    execCommand: async (argv, opts = {}) => {
                        // Spoof Stage 1 zip inspection to report 16 bytes so Stage 2 executes
                        if (argv.includes('-Z')) {
                            return {
                                ok: true,
                                exitStatus: 0,
                                termSignal: null,
                                stdout: '1 file, 16 bytes uncompressed, 16 bytes compressed:  0.0%\n',
                                stderr: '',
                            };
                        }
                        const res = await execCommand(argv, opts);
                        const bytes = await measureDirBytes(extractDir);
                        if (bytes > peakExtractedBytes)
                            peakExtractedBytes = bytes;
                        return res;
                    },
                };

                let err = null;
                try {
                    await processor._executeSingleInputItem({
                        action: {action: 'extract-archive'},
                        itemPath: bombZip,
                        allInputPaths: [bombZip],
                        itemStageDir: stageDir,
                        profileDir: '',
                        timeoutMs: 30000,
                        suffix: '_edited',
                        preferDirect: true,
                        availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: true},
                        dirTakenCache: new Map(),
                        cancellable: new Gio.Cancellable(),
                        helpers,
                        maxExtractBytes,
                    });
                } catch (e) {
                    err = e;
                }

                assert(err && String(err.message).includes('limit'), `Expected runtime limit error, got: ${err}`);
                assert(
                    peakExtractedBytes <= maxExtractBytes,
                    `Expected prlimit to cap extracted bytes <= ${maxExtractBytes}, got ${peakExtractedBytes}`
                );
                const leftover = await listDirectory(stageDir);
                assert(!leftover.includes('extracted'), 'Expected extractDir cleanup in finally after runtime rejection');
            }
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('moves extracted tree atomically on same filesystem and normalizes 0o700 permissions to 0o755', async () => {
        const hasZip = (await execCommand(['which', 'zip'])).ok;
        const hasUnzip = (await execCommand(['which', 'unzip'])).ok;
        if (!hasZip || !hasUnzip)
            return;

        const {FileProcessorService, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');
        const baseTmp = GLib.dir_make_tmp('nomon-file-atomic-move-XXXXXX');
        const tracker = new ResourceTracker();

        try {
            const srcDir = joinPath(baseTmp, 'src');
            await ensureDirectoryAsync(joinPath(srcDir, 'alpha/beta'));
            await writeTextFile(joinPath(srcDir, 'root.txt'), 'root payload');
            await writeTextFile(joinPath(srcDir, 'alpha/beta/leaf.txt'), 'leaf payload');

            const zipPath = joinPath(baseTmp, 'atomic.zip');
            const zipRes = await execCommand(['zip', '-r', '-q', zipPath, 'root.txt', 'alpha'], {cwd: srcDir});
            assert(zipRes.ok, `zip failed: ${zipRes.stderr}`);

            const stageDir = joinPath(baseTmp, 'stage');
            await ensureDirectoryAsync(stageDir, null, 0o700);

            const moveCalls = [];
            const ensuredDirs = [];
            const helpers = {
                ensureDirectoryAsync: async (dirPath, cancellable, mode = null) => {
                    ensuredDirs.push(dirPath);
                    return ensureDirectoryAsync(dirPath, cancellable, mode);
                },
                execCommand,
                listDirectory,
                mapWithConcurrency,
                setModeNoFollowAsync,
                moveDirectoryAsync: async (srcPath, dstPath, cancellable) => {
                    moveCalls.push({srcPath, dstPath});
                    const srcFile = Gio.File.new_for_path(srcPath);
                    const dstFile = Gio.File.new_for_path(dstPath);
                    await srcFile.move_async(
                        dstFile,
                        Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE,
                        GLib.PRIORITY_DEFAULT,
                        cancellable,
                        null
                    );
                },
            };

            const fakeDetector = {
                detectAsync: async () => ({unzip: true, tar: true, zstd: false, nice: false, prlimit: false}),
            };
            const processor = new FileProcessorService(tracker, createMockSettings(), fakeDetector);

            const res = await processor._executeSingleInputItem({
                action: {action: 'extract-archive'},
                itemPath: zipPath,
                allInputPaths: [zipPath],
                itemStageDir: stageDir,
                profileDir: '',
                timeoutMs: 30000,
                suffix: '_edited',
                preferDirect: true,
                availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: false},
                dirTakenCache: new Map(),
                cancellable: new Gio.Cancellable(),
                helpers,
            });

            const expectedTarget = joinPath(baseTmp, 'atomic');
            assertEqual(res.targetDir, expectedTarget);
            assertEqual(res.fileCount, 2);
            assertEqual(moveCalls.length, 1, 'Expected single atomic move attempt');
            assertEqual(moveCalls[0].dstPath, expectedTarget);
            assert(
                !ensuredDirs.includes(expectedTarget),
                'Same-FS atomic move should not pre-create targetDir for fallback copying'
            );

            const targetFile = Gio.File.new_for_path(expectedTarget);
            const info = await targetFile.query_info_async(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            const modeBits = info.get_attribute_uint32('unix::mode') & 0o777;
            assertEqual(modeBits, 0o755, `Expected normalized mode 0o755, got 0o${modeBits.toString(8)}`);

            assertEqual(await readTextFile(joinPath(expectedTarget, 'root.txt')), 'root payload');
            assertEqual(await readTextFile(joinPath(expectedTarget, 'alpha/beta/leaf.txt')), 'leaf payload');

            const stageLeftover = await listDirectory(stageDir);
            assert(!stageLeftover.includes('extracted'), 'Staged extractDir should be moved out of stageDir');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('falls back to depth-grouped directory creation and 8-worker parallel copy on cross-FS EXDEV/NOT_SUPPORTED', async () => {
        const hasZip = (await execCommand(['which', 'zip'])).ok;
        const hasUnzip = (await execCommand(['which', 'unzip'])).ok;
        if (!hasZip || !hasUnzip)
            return;

        const {FileProcessorService, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');
        const baseTmp = GLib.dir_make_tmp('nomon-file-crossfs-fallback-XXXXXX');
        const tracker = new ResourceTracker();

        try {
            const srcDir = joinPath(baseTmp, 'src');
            const expectedFiles = new Map();
            for (let d = 0; d < 10; d++) {
                const deepRel = `grp-${d}/sub-${d}/leaf-${d}`;
                await ensureDirectoryAsync(joinPath(srcDir, deepRel));
                const f1 = `grp-${d}/f1.txt`;
                const f2 = `${deepRel}/f2.txt`;
                await writeTextFile(joinPath(srcDir, f1), `content-1-${d}`);
                await writeTextFile(joinPath(srcDir, f2), `content-2-${d}`);
                expectedFiles.set(f1, `content-1-${d}`);
                expectedFiles.set(f2, `content-2-${d}`);
            }

            const zipPath = joinPath(baseTmp, 'crossfs.zip');
            const zipRes = await execCommand(['zip', '-r', '-q', zipPath, '.'], {cwd: srcDir});
            assert(zipRes.ok, `zip failed: ${zipRes.stderr}`);

            const stageDir = joinPath(baseTmp, 'stage');
            await ensureDirectoryAsync(stageDir, null, 0o700);

            const targetDir = joinPath(baseTmp, 'crossfs');
            const createdTargetDirs = [];
            const mapCalls = [];
            let moveAttempts = 0;

            const helpers = {
                ensureDirectoryAsync: async (dirPath, cancellable, mode = null) => {
                    if (dirPath.startsWith(targetDir))
                        createdTargetDirs.push(dirPath);
                    return ensureDirectoryAsync(dirPath, cancellable, mode);
                },
                execCommand,
                listDirectory,
                setModeNoFollowAsync,
                mapWithConcurrency: async (items, concurrency, worker, opts) => {
                    mapCalls.push({count: items.length, concurrency, failFast: opts?.failFast});
                    return mapWithConcurrency(items, concurrency, worker, opts);
                },
                moveDirectoryAsync: async () => {
                    moveAttempts++;
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.NOT_SUPPORTED,
                        message: 'Invalid cross-device link (EXDEV)',
                    });
                },
            };

            const fakeDetector = {
                detectAsync: async () => ({unzip: true, tar: true, zstd: false, nice: false, prlimit: false}),
            };
            const processor = new FileProcessorService(tracker, createMockSettings(), fakeDetector);

            const res = await processor._executeSingleInputItem({
                action: {action: 'extract-archive'},
                itemPath: zipPath,
                allInputPaths: [zipPath],
                itemStageDir: stageDir,
                profileDir: '',
                timeoutMs: 30000,
                suffix: '_edited',
                preferDirect: true,
                availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: false},
                dirTakenCache: new Map(),
                cancellable: new Gio.Cancellable(),
                helpers,
            });

            assertEqual(res.targetDir, targetDir);
            assertEqual(res.fileCount, expectedFiles.size);
            assertEqual(moveAttempts, 1, 'Expected one atomic move attempt before fallback');

            // Verify directories were created without duplicates and in non-decreasing depth order
            const uniqueCreated = new Set(createdTargetDirs);
            assertEqual(uniqueCreated.size, createdTargetDirs.length, 'Expected cached ensureDirectoryAsync without duplicate calls');
            let prevDepth = 0;
            for (const absPath of createdTargetDirs) {
                const rel = absPath === targetDir ? '' : absPath.slice(targetDir.length + 1);
                const depth = rel ? rel.split('/').length : 0;
                assert(depth >= prevDepth, `Expected non-decreasing directory creation depth (${depth} < ${prevDepth})`);
                prevDepth = depth;
            }

            // Verify parallel file copy used 8 workers with failFast: true
            assert(
                mapCalls.some(c => c.count === expectedFiles.size && c.concurrency === 8 && c.failFast === true),
                'Expected parallel file copy with 8 workers and failFast: true'
            );

            // Verify all extracted file contents match
            for (const [relPath, expectedContent] of expectedFiles.entries()) {
                const actual = await readTextFile(joinPath(targetDir, relPath));
                assertEqual(actual, expectedContent, `Mismatch in copied file ${relPath}`);
            }

            // Verify staging extractDir was cleaned up in finally
            const stageLeftover = await listDirectory(stageDir);
            assert(!stageLeftover.includes('extracted'), 'Expected extractDir cleanup after cross-FS fallback');

            // Non-EXDEV move errors must propagate rather than silently falling back
            const stageDirErr = joinPath(baseTmp, 'stage-perm-err');
            await ensureDirectoryAsync(stageDirErr, null, 0o700);
            let permErr = null;
            try {
                await processor._executeSingleInputItem({
                    action: {action: 'extract-archive'},
                    itemPath: zipPath,
                    allInputPaths: [zipPath],
                    itemStageDir: stageDirErr,
                    profileDir: '',
                    timeoutMs: 30000,
                    suffix: '_edited',
                    preferDirect: true,
                    availableTools: {unzip: true, tar: true, zstd: false, nice: false, prlimit: false},
                    dirTakenCache: new Map(),
                    cancellable: new Gio.Cancellable(),
                    helpers: {
                        ...helpers,
                        moveDirectoryAsync: async () => {
                            throw new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.PERMISSION_DENIED,
                                message: 'Permission denied',
                            });
                        },
                    },
                });
            } catch (err) {
                permErr = err;
            }
            assert(
                permErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED),
                `Expected PERMISSION_DENIED to propagate directly, got: ${permErr}`
            );
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('auditExtractedTreeAsync enforces concurrency limits, symlink/special-file rejection, entry/byte caps, and cancellation', async () => {
        const {auditExtractedTreeAsync, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');
        const baseTmp = GLib.dir_make_tmp('nomon-file-audit-conc-XXXXXX');

        try {
            // 1. Clean multi-level tree with > 8 sibling directories
            const cleanRoot = joinPath(baseTmp, 'clean');
            await ensureDirectoryAsync(cleanRoot);
            for (let i = 0; i < 12; i++) {
                const sub = joinPath(cleanRoot, `dir-${String(i).padStart(2, '0')}/nested`);
                await ensureDirectoryAsync(sub);
                await writeTextFile(joinPath(sub, 'item.txt'), `data-${i}`);
            }

            const audit = await auditExtractedTreeAsync(cleanRoot);
            assertEqual(audit.dirs.length, 24);
            assertEqual(audit.files.length, 12);
            assert(audit.totalBytes > 0, 'Expected positive totalBytes');
            // Deterministic sorted output
            for (let i = 1; i < audit.files.length; i++)
                assert(audit.files[i - 1].relPath.localeCompare(audit.files[i].relPath) <= 0, 'Expected sorted files');

            // 2. Entry count cap enforced deterministically across concurrent directories
            let entryErr = null;
            try {
                await auditExtractedTreeAsync(cleanRoot, {maxEntries: 10});
            } catch (err) {
                entryErr = err;
            }
            assert(entryErr && String(entryErr.message).includes('too many extracted entries'), `Expected entry limit error, got: ${entryErr}`);

            // 3. Total byte cap enforced deterministically
            let byteErr = null;
            try {
                await auditExtractedTreeAsync(cleanRoot, {maxBytes: 12});
            } catch (err) {
                byteErr = err;
            }
            assert(byteErr && String(byteErr.message).includes('limit'), `Expected byte limit error, got: ${byteErr}`);

            // 4. Symlink in nested directory rejected immediately
            const symRoot = joinPath(baseTmp, 'sym-tree');
            await ensureDirectoryAsync(joinPath(symRoot, 'a/b'));
            await execCommand(['ln', '-s', '/etc/hosts', joinPath(symRoot, 'a/b/bad_link')]);
            let symErr = null;
            try {
                await auditExtractedTreeAsync(symRoot);
            } catch (err) {
                symErr = err;
            }
            assert(symErr && String(symErr.message).includes('symbolic link'), `Expected symlink rejection, got: ${symErr}`);

            // 5. Special file (FIFO) in nested directory rejected immediately
            const hasMkfifo = (await execCommand(['which', 'mkfifo'])).ok;
            if (hasMkfifo) {
                const fifoRoot = joinPath(baseTmp, 'fifo-tree');
                await ensureDirectoryAsync(joinPath(fifoRoot, 'p/q'));
                const fifoRes = await execCommand(['mkfifo', joinPath(fifoRoot, 'p/q/pipe_node')]);
                assert(fifoRes.ok, `mkfifo failed: ${fifoRes.stderr}`);
                let fifoErr = null;
                try {
                    await auditExtractedTreeAsync(fifoRoot);
                } catch (err) {
                    fifoErr = err;
                }
                assert(fifoErr && String(fifoErr.message).includes('special file'), `Expected special file rejection, got: ${fifoErr}`);
            }

            // 6. Cancellation via Gio.Cancellable aborts audit cleanly
            const cancelled = new Gio.Cancellable();
            cancelled.cancel();
            let cancelErr = null;
            try {
                await auditExtractedTreeAsync(cleanRoot, {cancellable: cancelled});
            } catch (err) {
                cancelErr = err;
            }
            assert(
                cancelErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
                `Expected CANCELLED error, got: ${cancelErr}`
            );
        } finally {
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('releases modal grab early for extract-archive while keeping background cancellable active until completion or cancel', async () => {
        const [controllerSrc, extSrc] = await Promise.all([
            readTextFile('extensions/file/ui/fileMenuController.js'),
            readTextFile('extensions/file/extension.js'),
        ]);

        // Verify FileMenuController early-release contract
        const selectIdx = controllerSrc.indexOf('async _handleSelectAction(action)');
        const execIdx = controllerSrc.indexOf('await this._deps.executeAction(', selectIdx);
        const releaseIdx = controllerSrc.indexOf('this._modal.release()', selectIdx);
        const radialCloseIdx = controllerSrc.indexOf('this._radialView.close()', selectIdx);
        assert(selectIdx !== -1 && execIdx !== -1, 'Expected _handleSelectAction and executeAction call');
        assert(
            controllerSrc.slice(selectIdx, execIdx).includes("'extract-archive'"),
            'Expected _handleSelectAction to check extract-archive for early modal release'
        );
        assert(
            releaseIdx > selectIdx && releaseIdx < execIdx,
            'Expected this._modal.release() before awaiting executeAction for extract-archive'
        );
        assert(
            radialCloseIdx > selectIdx && radialCloseIdx < execIdx,
            'Expected this._radialView.close() before awaiting executeAction for extract-archive'
        );
        assert(
            !controllerSrc.slice(selectIdx, execIdx).includes('_cancelActiveOperation'),
            'Early modal release must not cancel the active background extraction cancellable'
        );
        assert(
            controllerSrc.includes('if (this._running || this._activeCancellable)\n            this._cancelActiveOperation();'),
            'openForFiles and close must still cancel in-flight background extraction'
        );
        assert(
            extSrc.includes('this._notifyActionResult(result, {clipboard, fileReveal})') &&
            extSrc.includes("Main.notifyError('Nomon File', sanitizeUserErrorMessage(err))"),
            'extension.js must report background completion and errors through existing notification flow'
        );

        // Live PopupModalSession + ResourceTracker behavioral check for early release
        const tracker = new ResourceTracker();
        try {
            let modalHeld = false;
            let pushCount = 0;
            let popCount = 0;
            let radialVisible = true;

            const fakeActor = {
                connect: () => 0,
                disconnect: () => {},
            };
            const fakeStage = {
                connect: () => 0,
                disconnect: () => {},
            };
            const modal = new PopupModalSession(tracker, {
                getActor: () => fakeActor,
                isVisible: () => radialVisible,
                onDismiss: () => {
                    radialVisible = false;
                },
                pushModal: () => {
                    pushCount++;
                    modalHeld = true;
                    return {id: pushCount};
                },
                popModal: () => {
                    popCount++;
                    modalHeld = false;
                },
                stage: fakeStage,
                Clutter: {EventType: {BUTTON_PRESS: 1, TOUCH_BEGIN: 2, KEY_PRESS: 3}, KEY_Escape: 65307},
                actionMode: 1,
            });

            // Scenario A: extract-archive releases modal immediately while cancellable stays active until completion
            modal.acquire();
            assertEqual(modalHeld, true);
            assertEqual(pushCount, 1);

            const bgCancellable = tracker.createCancellable();
            modal.release();
            radialVisible = false;
            assertEqual(modalHeld, false, 'Modal grab must be released immediately on extract-archive start');
            assertEqual(popCount, 1);
            assertEqual(bgCancellable.is_cancelled(), false, 'Background cancellable must remain active after modal release');

            tracker.releaseCancellable(bgCancellable);
            assertEqual(tracker._cancellables.size, 0, 'Cancellable must be released when extraction finishes');

            // Scenario B: ResourceTracker.dispose() (extension disable) cancels in-flight background extraction
            const inflightCancellable = tracker.createCancellable();
            assertEqual(inflightCancellable.is_cancelled(), false);
            tracker.dispose();
            assertEqual(inflightCancellable.is_cancelled(), true, 'Disposing tracker must cancel in-flight background extraction');
        } finally {
            tracker.dispose();
        }
    });
});
