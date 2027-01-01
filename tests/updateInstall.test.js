/**
 * tests/updateInstall.test.js
 *
 * Isolated unit tests for user-side update workflows:
 * - make update / scripts/update.sh (git cleanliness, fast-forward pull,
 *   installed @nomon.local detection including opt-in/beta extensions, empty state)
 * - scripts/install.sh (standalone GitHub Release zip installer/updater,
 *   strict tag/slug/UUID/filename validation, SHA-256 verification pass/fail,
 *   --dry-run, and temp directory cleanup)
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {execCommand} from '../shared/async.js';
import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const UPDATE_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'update.sh']);
const INSTALL_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'install.sh']);

function removeDirRecursive(path) {
    const dir = Gio.File.new_for_path(path);
    try {
        const info = dir.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let child;
            while ((child = enumerator.next_file(null)) !== null)
                removeDirRecursive(GLib.build_filenamev([path, child.get_name()]));
            enumerator.close(null);
        }
        dir.delete(null);
    } catch {
        // Ignore non-existent paths
    }
}

function listDirNames(path) {
    const dir = Gio.File.new_for_path(path);
    if (!dir.query_exists(null))
        return [];
    const names = [];
    const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null)
        names.push(info.get_name());
    enumerator.close(null);
    return names.sort();
}

function readTextFile(path) {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null))
        return '';
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function writeTextFile(path, content) {
    GLib.file_set_contents(path, content);
}

async function runGit(cwd, ...args) {
    const res = await execCommand(['git', '-C', cwd, ...args]);
    if (!res.ok)
        throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
    return res;
}

/**
 * Creates a local bare remote repo + a local working clone so scripts/update.sh
 * can exercise real `git status --porcelain` and `git pull --ff-only` offline.
 */
async function createLocalGitFixture(baseTmp) {
    const bareDir = GLib.build_filenamev([baseTmp, 'origin.git']);
    const seedDir = GLib.build_filenamev([baseTmp, 'seed']);
    const workDir = GLib.build_filenamev([baseTmp, 'work']);

    GLib.mkdir_with_parents(bareDir, 0o700);
    GLib.mkdir_with_parents(seedDir, 0o700);

    await runGit(bareDir, 'init', '--bare');
    await runGit(seedDir, 'init', '-b', 'main');
    await runGit(seedDir, 'config', 'user.name', 'Test User');
    await runGit(seedDir, 'config', 'user.email', 'test@example.invalid');
    writeTextFile(GLib.build_filenamev([seedDir, 'README.txt']), 'v1\n');
    await runGit(seedDir, 'add', 'README.txt');
    await runGit(seedDir, 'commit', '-m', 'Initial commit');
    await runGit(seedDir, 'remote', 'add', 'origin', bareDir);
    await runGit(seedDir, 'push', '-u', 'origin', 'main');

    const cloneRes = await execCommand(['git', 'clone', '--branch', 'main', bareDir, workDir]);
    assertEqual(cloneRes.ok, true, `git clone failed: ${cloneRes.stderr}`);
    await runGit(workDir, 'config', 'user.name', 'Test User');
    await runGit(workDir, 'config', 'user.email', 'test@example.invalid');

    return {bareDir, seedDir, workDir};
}

/**
 * Creates a local release fixture directory with dummy .shell-extension.zip
 * payloads and a valid SHA256SUMS.txt manifest.
 */
async function createReleaseFixture(releaseDir, slugs) {
    GLib.mkdir_with_parents(releaseDir, 0o700);
    const sumLines = [];
    for (const slug of slugs) {
        const zipName = `${slug}@nomon.local.shell-extension.zip`;
        const zipPath = GLib.build_filenamev([releaseDir, zipName]);
        writeTextFile(zipPath, `mock-zip-payload-for-${slug}\n`);
        const shaRes = await execCommand(['sha256sum', zipPath]);
        assertEqual(shaRes.ok, true, `sha256sum failed: ${shaRes.stderr}`);
        const hash = shaRes.stdout.trim().split(/\s+/)[0];
        sumLines.push(`${hash}  ${zipName}`);
    }
    writeTextFile(GLib.build_filenamev([releaseDir, 'SHA256SUMS.txt']), `${sumLines.join('\n')}\n`);
}

/**
 * Creates an executable mock `gnome-extensions` stub that logs each invocation
 * (arguments and zip basename) to `logFile`.
 */
function createMockGnomeExtensions(binPath, logFile) {
    const script = [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `printf '%s\\n' "$*" >> "${logFile}"`,
        '',
    ].join('\n');
    writeTextFile(binPath, script);
    const file = Gio.File.new_for_path(binPath);
    file.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
}

function runUpdateSh(envMap, ...args) {
    const envArgs = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);
    return execCommand(['/usr/bin/env', ...envArgs, UPDATE_SH, ...args]);
}

function runInstallSh(envMap, ...args) {
    const envArgs = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);
    return execCommand(['/usr/bin/env', ...envArgs, INSTALL_SH, ...args]);
}

describe('Smart make update (scripts/update.sh)', () => {
    test('Makefile help documents make update', async () => {
        const res = await execCommand(['make', '-C', ROOT_DIR, '--no-print-directory', 'help']);
        assertEqual(res.ok, true, `make help failed: ${res.stderr}`);
        assert(res.stdout.includes('make update'), `Expected make help to mention make update, got:\n${res.stdout}`);
    });

    test('pulls fast-forward changes and updates only installed @nomon.local extensions (including opt-in salah and beta shelf)', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-update-ff-XXXXXX');
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const distDir = GLib.build_filenamev([tmpBase, 'dist']);
        try {
            const {seedDir, workDir} = await createLocalGitFixture(tmpBase);

            // Push a fast-forward commit to local origin
            writeTextFile(GLib.build_filenamev([seedDir, 'README.txt']), 'v2\n');
            await runGit(seedDir, 'add', 'README.txt');
            await runGit(seedDir, 'commit', '-m', 'Fast-forward update');
            await runGit(seedDir, 'push', 'origin', 'main');

            // Pre-populate installed extensions: island (core), shelf (beta), salah (experimental),
            // plus an orphaned @nomon.local dir, a foreign dir, and a regular file
            for (const dirName of [
                'island@nomon.local',
                'shelf@nomon.local',
                'salah@nomon.local',
                'orphan@nomon.local',
                'other@example.org',
            ]) {
                GLib.mkdir_with_parents(GLib.build_filenamev([installDir, dirName]), 0o700);
            }
            writeTextFile(GLib.build_filenamev([installDir, 'stray-file.txt']), 'ignore me\n');

            const res = await execCommand([
                '/usr/bin/env',
                `NOMON_GIT_DIR=${workDir}`,
                `NOMON_INSTALL_DIR=${installDir}`,
                `DIST_DIR=${distDir}`,
                'make',
                '-C',
                ROOT_DIR,
                '--no-print-directory',
                'update',
            ]);
            assertEqual(res.ok, true, `make update failed: ${res.stderr}\n${res.stdout}`);

            // Fast-forward commit was pulled
            assertEqual(readTextFile(GLib.build_filenamev([workDir, 'README.txt'])).trim(), 'v2');

            // Only previously installed valid extensions were rebuilt/reinstalled;
            // unselected extensions (clip, file, focus, inset) must NOT be installed
            const updatedDirs = listDirNames(installDir);
            assertDeepEqual(updatedDirs, [
                'island@nomon.local',
                'orphan@nomon.local',
                'other@example.org',
                'salah@nomon.local',
                'shelf@nomon.local',
                'stray-file.txt',
            ]);
            for (const uuid of ['island@nomon.local', 'salah@nomon.local', 'shelf@nomon.local']) {
                const metaFile = Gio.File.new_for_path(GLib.build_filenamev([installDir, uuid, 'metadata.json']));
                assertEqual(metaFile.query_exists(null), true, `Expected ${uuid}/metadata.json to be reinstalled`);
            }
            assert(
                res.stdout.includes('Wayland') && res.stdout.includes('log out'),
                `Expected Wayland log-out/log-in reminder, got:\n${res.stdout}`
            );
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('fails cleanly when git working tree is dirty and leaves installed extensions untouched', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-update-dirty-XXXXXX');
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const distDir = GLib.build_filenamev([tmpBase, 'dist']);
        try {
            const {workDir} = await createLocalGitFixture(tmpBase);
            writeTextFile(GLib.build_filenamev([workDir, 'README.txt']), 'dirty-local-edit\n');
            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'island@nomon.local']), 0o700);
            writeTextFile(GLib.build_filenamev([installDir, 'island@nomon.local', 'marker.txt']), 'original');

            const res = await runUpdateSh({
                NOMON_GIT_DIR: workDir,
                NOMON_INSTALL_DIR: installDir,
                DIST_DIR: distDir,
            });
            assertEqual(res.ok, false, 'Expected update.sh to fail on dirty git working tree');
            assert(
                res.stderr.includes('uncommitted changes') && res.stderr.includes('git stash'),
                `Expected actionable dirty tree message, got:\n${res.stderr}`
            );
            assertEqual(
                readTextFile(GLib.build_filenamev([installDir, 'island@nomon.local', 'marker.txt'])),
                'original'
            );
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('fails cleanly when git pull --ff-only cannot fast-forward a diverged branch', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-update-diverged-XXXXXX');
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const distDir = GLib.build_filenamev([tmpBase, 'dist']);
        try {
            const {seedDir, workDir} = await createLocalGitFixture(tmpBase);

            // Commit on origin
            writeTextFile(GLib.build_filenamev([seedDir, 'remote.txt']), 'remote\n');
            await runGit(seedDir, 'add', 'remote.txt');
            await runGit(seedDir, 'commit', '-m', 'Remote commit');
            await runGit(seedDir, 'push', 'origin', 'main');

            // Divergent local commit on workDir
            writeTextFile(GLib.build_filenamev([workDir, 'local.txt']), 'local\n');
            await runGit(workDir, 'add', 'local.txt');
            await runGit(workDir, 'commit', '-m', 'Local diverged commit');

            const res = await runUpdateSh({
                NOMON_GIT_DIR: workDir,
                NOMON_INSTALL_DIR: installDir,
                DIST_DIR: distDir,
            });
            assertEqual(res.ok, false, 'Expected update.sh to fail when branch cannot fast-forward');
            assert(
                res.stderr.includes('git pull --ff-only'),
                `Expected fast-forward failure message, got:\n${res.stderr}`
            );
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('handles empty install directory gracefully and suggests make install', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-update-empty-XXXXXX');
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const distDir = GLib.build_filenamev([tmpBase, 'dist']);
        try {
            const {workDir} = await createLocalGitFixture(tmpBase);
            GLib.mkdir_with_parents(installDir, 0o700);
            // Foreign extension only
            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'other@example.org']), 0o700);

            const res = await runUpdateSh({
                NOMON_GIT_DIR: workDir,
                NOMON_INSTALL_DIR: installDir,
                DIST_DIR: distDir,
            });
            assertEqual(res.ok, true, `Expected graceful exit 0 on empty state: ${res.stderr}`);
            assert(
                res.stdout.includes('No installed @nomon.local extensions found') &&
                res.stdout.includes('make install'),
                `Expected empty-state guidance, got:\n${res.stdout}`
            );
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('automatically registers Focus desktop launcher when focus@nomon.local is installed', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-update-focus-app-XXXXXX');
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const distDir = GLib.build_filenamev([tmpBase, 'dist']);
        const xdgDataHome = GLib.build_filenamev([tmpBase, 'xdg-data']);
        const binDir = GLib.build_filenamev([tmpBase, 'bin']);
        try {
            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'focus@nomon.local']), 0o700);
            const res = await runUpdateSh({
                NOMON_INSTALL_DIR: installDir,
                DIST_DIR: distDir,
                XDG_DATA_HOME: xdgDataHome,
                NOMON_BIN_DIR: binDir,
            }, '--no-pull');
            assertEqual(res.ok, true, `update.sh --no-pull failed: ${res.stderr}`);
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([binDir, 'nomon-focus'])).query_exists(null),
                true,
                'update.sh must register nomon-focus wrapper when focus@nomon.local is installed'
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([xdgDataHome, 'applications', 'local.nomon.Focus.desktop'])).query_exists(null),
                true,
                'update.sh must register local.nomon.Focus.desktop when focus@nomon.local is installed'
            );
        } finally {
            removeDirRecursive(tmpBase);
        }
    });
});

describe('Standalone Release Zip Installer / Updater (scripts/install.sh)', () => {
    test('--help prints usage and exits 0', async () => {
        const res = await runInstallSh({}, '--help');
        assertEqual(res.ok, true, `--help failed: ${res.stderr}`);
        assert(res.stdout.includes('--update') && res.stdout.includes('--dry-run') && res.stdout.includes('--tag'));
    });

    test('--update detects installed @nomon.local extensions (including salah/shelf), verifies SHA-256, installs, and cleans temp dir', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-rel-update-XXXXXX');
        const releaseDir = GLib.build_filenamev([tmpBase, 'release']);
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const isolatedTmp = GLib.build_filenamev([tmpBase, 'tmp']);
        const mockBin = GLib.build_filenamev([tmpBase, 'mock-gnome-extensions']);
        const logFile = GLib.build_filenamev([tmpBase, 'install.log']);
        try {
            GLib.mkdir_with_parents(isolatedTmp, 0o700);
            await createReleaseFixture(releaseDir, ['clip', 'file', 'focus', 'inset', 'island', 'shelf', 'salah']);
            createMockGnomeExtensions(mockBin, logFile);

            for (const dirName of [
                'island@nomon.local',
                'shelf@nomon.local',
                'salah@nomon.local',
                'orphan@nomon.local',
                'foreign@example.org',
            ]) {
                GLib.mkdir_with_parents(GLib.build_filenamev([installDir, dirName]), 0o700);
            }

            const res = await runInstallSh({
                NOMON_RELEASE_DIR: releaseDir,
                NOMON_INSTALL_DIR: installDir,
                NOMON_GNOME_EXTENSIONS_BIN: mockBin,
                TMPDIR: isolatedTmp,
            }, '--update', '--tag', 'v1.2.3');
            assertEqual(res.ok, true, `install.sh --update failed: ${res.stderr}\n${res.stdout}`);

            const calls = readTextFile(logFile).trim().split('\n').filter(Boolean);
            assertEqual(calls.length, 3, `Expected 3 gnome-extensions calls, got:\n${calls.join('\n')}`);
            assert(calls[0].includes('install --force -- ') && calls[0].endsWith('/island@nomon.local.shell-extension.zip'));
            assert(calls[1].includes('install --force -- ') && calls[1].endsWith('/salah@nomon.local.shell-extension.zip'));
            assert(calls[2].includes('install --force -- ') && calls[2].endsWith('/shelf@nomon.local.shell-extension.zip'));

            assert(res.stdout.includes('Skipping installed @nomon.local extension not present in release v1.2.3: orphan@nomon.local'));
            assert(res.stdout.includes('Wayland') && res.stdout.includes('log out'));
            assertDeepEqual(listDirNames(isolatedTmp), [], 'Expected mktemp -d workspace to be cleaned up on exit');
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('--ext (comma-separated, repeated, UUID), --core, and --all select expected release archives', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-rel-modes-XXXXXX');
        const releaseDir = GLib.build_filenamev([tmpBase, 'release']);
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const mockBin = GLib.build_filenamev([tmpBase, 'mock-gnome-extensions']);
        const logFile = GLib.build_filenamev([tmpBase, 'install.log']);
        try {
            await createReleaseFixture(releaseDir, ['clip', 'command', 'file', 'focus', 'inset', 'island', 'shelf', 'salah']);
            createMockGnomeExtensions(mockBin, logFile);

            const baseEnv = {
                NOMON_RELEASE_DIR: releaseDir,
                NOMON_INSTALL_DIR: installDir,
                NOMON_GNOME_EXTENSIONS_BIN: mockBin,
                NOMON_LATEST_TAG: 'v2.0.0-rc.1',
            };

            // --ext with comma list, repeated --ext, duplicate slug, and full @nomon.local UUID
            const extRes = await runInstallSh(baseEnv, '--ext', 'island,inset', '--ext', 'salah@nomon.local', '--ext=island');
            assertEqual(extRes.ok, true, `install.sh --ext failed: ${extRes.stderr}`);
            let calls = readTextFile(logFile).trim().split('\n').filter(Boolean);
            assertEqual(calls.length, 3);
            assert(calls[0].endsWith('/island@nomon.local.shell-extension.zip'));
            assert(calls[1].endsWith('/inset@nomon.local.shell-extension.zip'));
            assert(calls[2].endsWith('/salah@nomon.local.shell-extension.zip'));

            // --core installs the 7 core extensions (excludes salah)
            writeTextFile(logFile, '');
            const coreRes = await runInstallSh(baseEnv, '--core');
            assertEqual(coreRes.ok, true, `install.sh --core failed: ${coreRes.stderr}`);
            calls = readTextFile(logFile).trim().split('\n').filter(Boolean);
            assertEqual(calls.length, 7);
            assert(calls.some(line => line.includes('command@nomon.local')));
            assert(!calls.some(line => line.includes('salah@nomon.local')));

            // --all installs all 8 available extensions
            writeTextFile(logFile, '');
            const allRes = await runInstallSh(baseEnv, '--all');
            assertEqual(allRes.ok, true, `install.sh --all failed: ${allRes.stderr}`);
            calls = readTextFile(logFile).trim().split('\n').filter(Boolean);
            assertEqual(calls.length, 8);
            assert(calls.some(line => line.includes('salah@nomon.local')));
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('--dry-run and empty --update do not invoke gnome-extensions or mutate install dir', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-rel-dryrun-XXXXXX');
        const releaseDir = GLib.build_filenamev([tmpBase, 'release']);
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const mockBin = GLib.build_filenamev([tmpBase, 'mock-gnome-extensions']);
        const logFile = GLib.build_filenamev([tmpBase, 'install.log']);
        try {
            GLib.mkdir_with_parents(installDir, 0o700);
            await createReleaseFixture(releaseDir, ['island', 'inset']);
            createMockGnomeExtensions(mockBin, logFile);

            const baseEnv = {
                NOMON_RELEASE_DIR: releaseDir,
                NOMON_INSTALL_DIR: installDir,
                NOMON_GNOME_EXTENSIONS_BIN: mockBin,
            };

            const emptyRes = await runInstallSh(baseEnv, '--update');
            assertEqual(emptyRes.ok, true, `empty --update failed: ${emptyRes.stderr}`);
            assert(emptyRes.stdout.includes('No installed @nomon.local extensions found'));
            assertEqual(readTextFile(logFile), '');

            const dryRes = await runInstallSh(baseEnv, '--all', '--tag', 'v1.0.0', '--dry-run');
            assertEqual(dryRes.ok, true, `--dry-run failed: ${dryRes.stderr}`);
            assert(dryRes.stdout.includes('Dry run:') && dryRes.stdout.includes('island@nomon.local'));
            assertEqual(readTextFile(logFile), '', '--dry-run must never invoke gnome-extensions');
            assertDeepEqual(listDirNames(installDir), []);
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('fails before installing when SHA-256 checksum mismatches and cleans up temp dir', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-rel-badsha-XXXXXX');
        const releaseDir = GLib.build_filenamev([tmpBase, 'release']);
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        const isolatedTmp = GLib.build_filenamev([tmpBase, 'tmp']);
        const mockBin = GLib.build_filenamev([tmpBase, 'mock-gnome-extensions']);
        const logFile = GLib.build_filenamev([tmpBase, 'install.log']);
        try {
            GLib.mkdir_with_parents(isolatedTmp, 0o700);
            await createReleaseFixture(releaseDir, ['island']);
            createMockGnomeExtensions(mockBin, logFile);

            // Tamper with the zip after SHA256SUMS.txt was generated
            writeTextFile(
                GLib.build_filenamev([releaseDir, 'island@nomon.local.shell-extension.zip']),
                'tampered-archive-payload\n'
            );

            const res = await runInstallSh({
                NOMON_RELEASE_DIR: releaseDir,
                NOMON_INSTALL_DIR: installDir,
                NOMON_GNOME_EXTENSIONS_BIN: mockBin,
                TMPDIR: isolatedTmp,
            }, '--ext', 'island', '--tag', 'v1.0.0');

            assertEqual(res.ok, false, 'Expected checksum mismatch to exit non-zero');
            assert(res.stderr.includes('SHA-256 checksum verification failed'), `Unexpected stderr:\n${res.stderr}`);
            assertEqual(readTextFile(logFile), '', 'Tampered zip must never be passed to gnome-extensions');
            assertDeepEqual(listDirNames(isolatedTmp), [], 'Temp directory must be cleaned up on failure');
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('rejects invalid tags, slugs/UUIDs, conflicting flags, and unsafe SHA256SUMS.txt filenames', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-rel-validate-XXXXXX');
        const releaseDir = GLib.build_filenamev([tmpBase, 'release']);
        const badSumsDir = GLib.build_filenamev([tmpBase, 'bad-sums']);
        const installDir = GLib.build_filenamev([tmpBase, 'extensions']);
        try {
            await createReleaseFixture(releaseDir, ['island']);
            GLib.mkdir_with_parents(badSumsDir, 0o700);

            const baseEnv = {
                NOMON_RELEASE_DIR: releaseDir,
                NOMON_INSTALL_DIR: installDir,
            };

            const invalidArgCases = [
                ['--all', '--tag', '1.2.3'],
                ['--all', '--tag', 'v1.2'],
                ['--all', '--tag', '../v1.0.0'],
                ['--all', '--tag', 'v1.0.0;id'],
                ['--all', '--tag', 'v1.0.0-..bad'],
                ['--ext', '../evil'],
                ['--ext', 'island;id'],
                ['--ext', 'other@example.org'],
                ['--ext', ',island'],
                ['--ext', 'island,'],
                ['--ext', 'island\ninset'],
                ['--ext', 'nonexistent'],
                ['--update', '--all'],
                ['--ext', 'island', '--core'],
                ['--unknown-flag'],
            ];

            for (const argv of invalidArgCases) {
                const res = await runInstallSh(baseEnv, '--dry-run', ...argv);
                assertEqual(res.ok, false, `Expected failure for install.sh ${argv.join(' ')}`);
            }

            // Invalid NOMON_LATEST_TAG
            const badLatestRes = await runInstallSh({
                ...baseEnv,
                NOMON_LATEST_TAG: 'v1.0.0/../../evil',
            }, '--all', '--dry-run');
            assertEqual(badLatestRes.ok, false, 'Expected invalid NOMON_LATEST_TAG to be rejected');

            // Path traversal filename inside SHA256SUMS.txt must be rejected
            const fakeHash = 'a'.repeat(64);
            writeTextFile(
                GLib.build_filenamev([badSumsDir, 'SHA256SUMS.txt']),
                `${fakeHash}  ../../evil@nomon.local.shell-extension.zip\n`
            );
            const badSumsRes = await runInstallSh({
                NOMON_RELEASE_DIR: badSumsDir,
                NOMON_INSTALL_DIR: installDir,
            }, '--all', '--dry-run');
            assertEqual(badSumsRes.ok, false, 'Expected traversal filename in SHA256SUMS.txt to be rejected');
            assert(badSumsRes.stderr.includes('invalid or unsafe entry in SHA256SUMS.txt'));
        } finally {
            removeDirRecursive(tmpBase);
        }
    });
});
