/**
 * tests/buildInstall.test.js
 *
 * Tests for opt-in experimental extension filtering, selective multi-extension
 * CLI/Makefile installation and uninstallation, packaging coverage, and
 * release-zips workflow security invariants.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {execCommand} from '../shared/async.js';
import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

const ROOT_DIR = GLib.get_current_dir();
const CORE_UUIDS = [
    'clip@nomon.local',
    'file@nomon.local',
    'focus@nomon.local',
    'inset@nomon.local',
    'island@nomon.local',
];
const ALL_UUIDS = [...CORE_UUIDS, 'salah@nomon.local'].sort();

function removeDirRecursive(path) {
    const dir = Gio.File.new_for_path(path);
    if (!dir.query_exists(null))
        return;
    const info = dir.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let child;
        while ((child = enumerator.next_file(null)) !== null)
            removeDirRecursive(GLib.build_filenamev([path, child.get_name()]));
        enumerator.close(null);
    }
    dir.delete(null);
}

function listInstalledUuids(xdgDataHome) {
    const extBase = GLib.build_filenamev([xdgDataHome, 'gnome-shell', 'extensions']);
    const dir = Gio.File.new_for_path(extBase);
    if (!dir.query_exists(null))
        return [];
    const uuids = [];
    const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            uuids.push(info.get_name());
    }
    enumerator.close(null);
    return uuids.sort();
}

function readRepoFile(...segments) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

describe('Build & Selective Install CLI', () => {
    test('default make install installs core extensions and excludes experimental salah', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-default-XXXXXX');
        try {
            const res = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpDir}`,
                'make',
                '--no-print-directory',
                'install',
            ]);
            assertEqual(res.ok, true, `make install failed: ${res.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpDir), CORE_UUIDS);
            assert(
                res.stdout.includes('Skipping experimental extension by default: salah'),
                `Expected skip message for salah, got:\n${res.stdout}`
            );
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('explicit experimental opt-in installs salah via EXT=salah', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-salah-XXXXXX');
        try {
            const res = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpDir}`,
                'make',
                '--no-print-directory',
                'install',
                'EXT=salah',
            ]);
            assertEqual(res.ok, true, `make install EXT=salah failed: ${res.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpDir), ['salah@nomon.local']);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('supports multi-extension selection via space-separated EXTS and comma-separated EXT', async () => {
        const tmpSpace = GLib.dir_make_tmp('nomon-install-space-XXXXXX');
        const tmpComma = GLib.dir_make_tmp('nomon-install-comma-XXXXXX');
        try {
            const spaceRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpSpace}`,
                'make',
                '--no-print-directory',
                'install',
                'EXTS=island salah island',
            ]);
            assertEqual(spaceRes.ok, true, `make install EXTS="island salah island" failed: ${spaceRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpSpace), ['island@nomon.local', 'salah@nomon.local']);

            const commaRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpComma}`,
                'make',
                '--no-print-directory',
                'install',
                'EXT=clip,focus',
            ]);
            assertEqual(commaRes.ok, true, `make install EXT=clip,focus failed: ${commaRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpComma), ['clip@nomon.local', 'focus@nomon.local']);
        } finally {
            removeDirRecursive(tmpSpace);
            removeDirRecursive(tmpComma);
        }
    });

    test('EXTS=all and --all install all extensions including experimental salah', async () => {
        const tmpMake = GLib.dir_make_tmp('nomon-install-all-make-XXXXXX');
        const tmpFlag = GLib.dir_make_tmp('nomon-install-all-flag-XXXXXX');
        try {
            const makeRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpMake}`,
                'make',
                '--no-print-directory',
                'install',
                'EXTS=all',
            ]);
            assertEqual(makeRes.ok, true, `make install EXTS=all failed: ${makeRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpMake), ALL_UUIDS);

            const flagRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpFlag}`,
                './scripts/build.sh',
                '--install',
                '--all',
            ]);
            assertEqual(flagRes.ok, true, `build.sh --install --all failed: ${flagRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpFlag), ALL_UUIDS);
        } finally {
            removeDirRecursive(tmpMake);
            removeDirRecursive(tmpFlag);
        }
    });

    test('multi-extension uninstall removes only targeted extensions and bare make uninstall fails', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-uninstall-multi-XXXXXX');
        try {
            const bareUninstall = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpDir}`,
                'make',
                '--no-print-directory',
                'uninstall',
            ]);
            assertEqual(bareUninstall.ok, false, 'bare make uninstall must exit non-zero');

            const installRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpDir}`,
                'make',
                '--no-print-directory',
                'install',
                'EXTS=all',
            ]);
            assertEqual(installRes.ok, true);
            assertDeepEqual(listInstalledUuids(tmpDir), ALL_UUIDS);

            const uninstallRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${tmpDir}`,
                'make',
                '--no-print-directory',
                'uninstall',
                'EXTS=island salah',
            ]);
            assertEqual(uninstallRes.ok, true, `make uninstall EXTS="island salah" failed: ${uninstallRes.stderr}`);
            assertDeepEqual(
                listInstalledUuids(tmpDir),
                ['clip@nomon.local', 'file@nomon.local', 'focus@nomon.local', 'inset@nomon.local']
            );
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('rejects invalid slugs, traversal attempts, and empty comma segments before installing', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-invalid-XXXXXX');
        try {
            const cases = [
                ['./scripts/build.sh', '--install', '--', 'island', '../evil'],
                ['./scripts/build.sh', '--install', '--', ',clip'],
                ['./scripts/build.sh', '--install', '--', 'nonexistent-ext'],
                ['./scripts/build.sh', '--install', '--unknown-option'],
            ];
            for (const argv of cases) {
                const res = await execCommand(['/usr/bin/env', `XDG_DATA_HOME=${tmpDir}`, ...argv]);
                assertEqual(res.ok, false, `Expected failure for ${argv.join(' ')}`);
            }
            assertDeepEqual(listInstalledUuids(tmpDir), []);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('default build covers all extensions including experimental salah', async () => {
        const res = await execCommand(['./scripts/build.sh', '--build']);
        assertEqual(res.ok, true, `build.sh --build failed: ${res.stderr}`);
        for (const uuid of ALL_UUIDS) {
            const builtDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'dist', uuid]));
            assertEqual(builtDir.query_exists(null), true, `Expected dist/${uuid} to be built`);
        }
    });
});

describe('Release Extension Zips Workflow Security', () => {
    test('release-zips.yml follows least-privilege permissions, SHA pinning, and safe env passing', () => {
        const wf = readRepoFile('.github', 'workflows', 'release-zips.yml');

        assert(wf.includes("tags:\n      - 'v*'"), 'Workflow must trigger on v* tags');
        assert(wf.includes('workflow_dispatch:'), 'Workflow must support workflow_dispatch');
        assert(wf.includes('SHA256SUMS.txt'), 'Workflow must generate SHA256SUMS.txt');
        assert(wf.includes('.shell-extension.zip'), 'Workflow must package per-extension .shell-extension.zip assets');

        // Top-level permissions must be read-only
        const jobsIdx = wf.indexOf('\njobs:');
        assert(jobsIdx > 0, 'Expected jobs: section in release-zips.yml');
        const header = wf.slice(0, jobsIdx);
        assert(header.includes('permissions:\n  contents: read'), 'Top-level permissions must be contents: read');
        assert(!header.includes('contents: write'), 'Top-level permissions must not grant contents: write');

        // All uses: entries must be pinned to 40-char commit SHAs
        const usesMatches = Array.from(wf.matchAll(/uses:\s*([^\s#]+)/g));
        assert(usesMatches.length > 0, 'Expected at least one uses: step');
        for (const match of usesMatches) {
            assert(
                /@[0-9a-f]{40}$/.test(match[1]),
                `Action must be pinned to a full 40-char SHA: ${match[1]}`
            );
        }

        // No direct ${{ inputs.* }} interpolation inside run: shell scripts
        const runBlocks = Array.from(wf.matchAll(/run:\s*\|\n((?:[ \t]+.*\n?)*)/g));
        assert(runBlocks.length > 0, 'Expected run: blocks in workflow');
        for (const block of runBlocks) {
            assert(
                !block[1].includes('${{'),
                'run: blocks must pass dynamic values via env: instead of interpolating ${{ ... }}'
            );
        }
    });
});
