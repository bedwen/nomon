/**
 * tests/fileArchiveExtract.test.js
 *
 * Unit and live integration tests for two-stage safe archive extraction
 * in Nomon File.
 */

import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {
    execCommand,
    listDirectory,
    readTextFile,
    writeTextFile,
} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';

import {
    MAX_ARCHIVE_ENTRIES,
    buildArchiveExtractCommand,
    buildArchiveListCommand,
    validateArchiveEntries,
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
        assertEqual(validateArchiveEntries(['\\windows\\path']).ok, false);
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
});
