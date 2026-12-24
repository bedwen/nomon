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

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const BUILD_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'build.sh']);
const CORE_UUIDS = [
    'clip@nomon.local',
    'file@nomon.local',
    'focus@nomon.local',
    'inset@nomon.local',
    'island@nomon.local',
    'shelf@nomon.local',
];
const ALL_UUIDS = [...CORE_UUIDS, 'salah@nomon.local', 'touchpad@nomon.local'].sort();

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

function listInstalledUuids(xdgDataHome) {
    const extBase = GLib.build_filenamev([xdgDataHome, 'gnome-shell', 'extensions']);
    const dir = Gio.File.new_for_path(extBase);
    if (!dir.query_exists(null))
        return [];
    const uuids = [];
    const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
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

/**
 * Extracts all `run:` script bodies (both single-line and multi-line `run: |`
 * blocks, preserving blank lines inside indented blocks) from a GitHub Actions
 * workflow YAML string.
 *
 * @param {string} yamlText
 * @returns {string[]}
 */
function extractWorkflowRunBlocks(yamlText) {
    const lines = yamlText.split(/\r?\n/);
    const blocks = [];

    for (let i = 0; i < lines.length; i++) {
        const multiMatch = /^([ \t]*)run:\s*[|>][+-]?\s*$/.exec(lines[i]);
        if (multiMatch) {
            const baseIndent = multiMatch[1].length;
            const blockLines = [];
            let j = i + 1;
            while (j < lines.length) {
                const line = lines[j];
                if (/^[ \t]*$/.test(line)) {
                    blockLines.push(line);
                    j++;
                    continue;
                }
                const indent = /^([ \t]*)/.exec(line)[1].length;
                if (indent <= baseIndent)
                    break;
                blockLines.push(line);
                j++;
            }
            blocks.push(blockLines.join('\n'));
            i = j - 1;
            continue;
        }

        const singleMatch = /^[ \t]*run:\s*(.+)$/.exec(lines[i]);
        if (singleMatch)
            blocks.push(singleMatch[1]);
    }

    return blocks;
}

function runMake(xdgDataHome, distDir, ...args) {
    return execCommand([
        '/usr/bin/env',
        `XDG_DATA_HOME=${xdgDataHome}`,
        `DIST_DIR=${distDir}`,
        'make',
        '-C',
        ROOT_DIR,
        '--no-print-directory',
        ...args,
    ]);
}

function runBuildSh(xdgDataHome, distDir, ...args) {
    return execCommand([
        '/usr/bin/env',
        `XDG_DATA_HOME=${xdgDataHome}`,
        `DIST_DIR=${distDir}`,
        BUILD_SH,
        ...args,
    ]);
}

describe('Build & Selective Install CLI', () => {
    test('default make install installs core extensions and excludes experimental salah', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-default-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-default-XXXXXX');
        try {
            const res = await runMake(tmpDir, tmpDist, 'install');
            assertEqual(res.ok, true, `make install failed: ${res.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpDir), CORE_UUIDS);
            assert(
                res.stdout.includes('Skipping experimental extension by default: salah'),
                `Expected skip message for salah, got:\n${res.stdout}`
            );
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('empty EXT="" falls back to default core install', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-empty-ext-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-empty-ext-XXXXXX');
        try {
            const res = await runMake(tmpDir, tmpDist, 'install', 'EXT=');
            assertEqual(res.ok, true, `make install EXT="" failed: ${res.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpDir), CORE_UUIDS);
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('explicit experimental opt-in installs salah via EXT=salah', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-salah-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-salah-XXXXXX');
        try {
            const res = await runMake(tmpDir, tmpDist, 'install', 'EXT=salah');
            assertEqual(res.ok, true, `make install EXT=salah failed: ${res.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpDir), ['salah@nomon.local']);
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('supports multi-extension selection via space-separated EXTS, comma-separated EXT, and combined EXT + EXTS', async () => {
        const tmpSpace = GLib.dir_make_tmp('nomon-install-space-XXXXXX');
        const tmpComma = GLib.dir_make_tmp('nomon-install-comma-XXXXXX');
        const tmpCombined = GLib.dir_make_tmp('nomon-install-combined-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-multi-XXXXXX');
        try {
            const spaceRes = await runMake(tmpSpace, tmpDist, 'install', 'EXTS=island salah island');
            assertEqual(spaceRes.ok, true, `make install EXTS="island salah island" failed: ${spaceRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpSpace), ['island@nomon.local', 'salah@nomon.local']);

            const commaRes = await runMake(tmpComma, tmpDist, 'install', 'EXT=clip,focus');
            assertEqual(commaRes.ok, true, `make install EXT=clip,focus failed: ${commaRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpComma), ['clip@nomon.local', 'focus@nomon.local']);

            const combinedRes = await runMake(tmpCombined, tmpDist, 'install', 'EXT=island', 'EXTS=inset salah');
            assertEqual(combinedRes.ok, true, `make install EXT=island EXTS="inset salah" failed: ${combinedRes.stderr}`);
            assertDeepEqual(
                listInstalledUuids(tmpCombined),
                ['inset@nomon.local', 'island@nomon.local', 'salah@nomon.local']
            );
        } finally {
            removeDirRecursive(tmpSpace);
            removeDirRecursive(tmpComma);
            removeDirRecursive(tmpCombined);
            removeDirRecursive(tmpDist);
        }
    });

    test('EXTS=all and --all install all extensions including experimental salah', async () => {
        const tmpMake = GLib.dir_make_tmp('nomon-install-all-make-XXXXXX');
        const tmpFlag = GLib.dir_make_tmp('nomon-install-all-flag-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-all-XXXXXX');
        try {
            const makeRes = await runMake(tmpMake, tmpDist, 'install', 'EXTS=all');
            assertEqual(makeRes.ok, true, `make install EXTS=all failed: ${makeRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpMake), ALL_UUIDS);

            const flagRes = await runBuildSh(tmpFlag, tmpDist, '--install', '--all');
            assertEqual(flagRes.ok, true, `build.sh --install --all failed: ${flagRes.stderr}`);
            assertDeepEqual(listInstalledUuids(tmpFlag), ALL_UUIDS);
        } finally {
            removeDirRecursive(tmpMake);
            removeDirRecursive(tmpFlag);
            removeDirRecursive(tmpDist);
        }
    });

    test('multi-extension uninstall removes only targeted extensions, handles broken symlinks, and rejects bare uninstall', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-uninstall-multi-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-uninstall-XXXXXX');
        try {
            const bareMakeUninstall = await runMake(tmpDir, tmpDist, 'uninstall');
            assertEqual(bareMakeUninstall.ok, false, 'bare make uninstall must exit non-zero');

            const bareScriptUninstall = await runBuildSh(tmpDir, tmpDist, '--uninstall');
            assertEqual(bareScriptUninstall.ok, false, 'bare build.sh --uninstall must exit non-zero');

            const installRes = await runMake(tmpDir, tmpDist, 'install', 'EXTS=all');
            assertEqual(installRes.ok, true);
            assertDeepEqual(listInstalledUuids(tmpDir), ALL_UUIDS);

            const uninstallRes = await runMake(tmpDir, tmpDist, 'uninstall', 'EXTS=island salah');
            assertEqual(uninstallRes.ok, true, `make uninstall EXTS="island salah" failed: ${uninstallRes.stderr}`);
            assertDeepEqual(
                listInstalledUuids(tmpDir),
                ALL_UUIDS.filter(uuid => uuid !== 'island@nomon.local' && uuid !== 'salah@nomon.local')
            );

            // Broken symlink at extension install path must also be removed cleanly
            const brokenLinkPath = GLib.build_filenamev([tmpDir, 'gnome-shell', 'extensions', 'salah@nomon.local']);
            Gio.File.new_for_path(brokenLinkPath).make_symbolic_link('/nonexistent/nomon-target', null);
            const brokenUninstall = await runBuildSh(tmpDir, tmpDist, '--uninstall', '--', 'salah');
            assertEqual(brokenUninstall.ok, true, `uninstall of broken symlink failed: ${brokenUninstall.stderr}`);
            let linkExists = true;
            try {
                Gio.File.new_for_path(brokenLinkPath).query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            } catch {
                linkExists = false;
            }
            assertEqual(linkExists, false, 'Expected broken symlink to be removed by --uninstall');
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('build.sh --uninstall supports orphaned @nomon.local UUIDs while rejecting invalid or foreign UUIDs', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-uninstall-orphan-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-orphan-XXXXXX');
        try {
            const extBase = GLib.build_filenamev([tmpDir, 'gnome-shell', 'extensions']);
            const orphanDir = GLib.build_filenamev([extBase, 'prayer@nomon.local']);
            const foreignDir = GLib.build_filenamev([extBase, 'other@example.org']);
            GLib.mkdir_with_parents(orphanDir, 0o700);
            GLib.mkdir_with_parents(foreignDir, 0o700);
            GLib.file_set_contents(GLib.build_filenamev([orphanDir, 'metadata.json']), '{"uuid":"prayer@nomon.local"}');

            const uninstallOrphan = await runBuildSh(tmpDir, tmpDist, '--uninstall', '--', 'prayer@nomon.local');
            assertEqual(uninstallOrphan.ok, true, `orphan UUID uninstall failed: ${uninstallOrphan.stderr}`);
            assertEqual(Gio.File.new_for_path(orphanDir).query_exists(null), false);
            assertEqual(Gio.File.new_for_path(foreignDir).query_exists(null), true);

            // Reject foreign domain, traversal UUID, and UUID passed to --install
            const foreignRes = await runBuildSh(tmpDir, tmpDist, '--uninstall', '--', 'other@example.org');
            assertEqual(foreignRes.ok, false, 'build.sh --uninstall must reject non-@nomon.local UUID');
            assertEqual(Gio.File.new_for_path(foreignDir).query_exists(null), true);

            const traversalRes = await runBuildSh(tmpDir, tmpDist, '--uninstall', '--', '../evil@nomon.local');
            assertEqual(traversalRes.ok, false, 'build.sh --uninstall must reject traversal UUID');

            const installUuidRes = await runBuildSh(tmpDir, tmpDist, '--install', '--', 'prayer@nomon.local');
            assertEqual(installUuidRes.ok, false, 'build.sh --install must reject UUID targets');
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('rejects invalid slugs, traversal attempts, trailing commas, embedded newlines, and shell metacharacters', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-install-invalid-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-dist-invalid-XXXXXX');
        const pwnMarker = GLib.build_filenamev([tmpDir, 'shell-injection-marker']);
        try {
            const scriptCases = [
                ['--install', '--', 'island', '../evil'],
                ['--install', '--', ',clip'],
                ['--install', '--', 'island,'],
                ['--install', '--', 'island,inset,'],
                ['--install', '--', 'island\ninset'],
                ['--install', '--', 'nonexistent-ext'],
                ['--install', '--unknown-option'],
            ];
            for (const argv of scriptCases) {
                const res = await runBuildSh(tmpDir, tmpDist, ...argv);
                assertEqual(res.ok, false, `Expected failure for build.sh ${argv.join(' ')}`);
            }

            const makeCases = [
                ['install', 'EXT=*'],
                ['install', `EXT=island; touch ${pwnMarker}`],
                ['install', `EXT=island\`touch ${pwnMarker}\``],
                ['install', `EXT=island' ; touch ${pwnMarker} '`],
                ['uninstall', `EXTS=island; touch ${pwnMarker}`],
            ];
            for (const argv of makeCases) {
                const res = await runMake(tmpDir, tmpDist, ...argv);
                assertEqual(res.ok, false, `Expected failure for make ${argv.join(' ')}`);
            }

            assertEqual(
                Gio.File.new_for_path(pwnMarker).query_exists(null),
                false,
                'Shell metacharacters in Makefile EXT/EXTS must never execute commands'
            );
            assertDeepEqual(listInstalledUuids(tmpDir), []);
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });

    test('default build covers all extensions including experimental salah in isolated DIST_DIR', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-build-xdg-XXXXXX');
        const tmpDist = GLib.dir_make_tmp('nomon-build-dist-XXXXXX');
        try {
            const res = await runBuildSh(tmpDir, tmpDist, '--build');
            assertEqual(res.ok, true, `build.sh --build failed: ${res.stderr}`);
            for (const uuid of ALL_UUIDS) {
                const builtDir = Gio.File.new_for_path(GLib.build_filenamev([tmpDist, uuid]));
                assertEqual(builtDir.query_exists(null), true, `Expected ${tmpDist}/${uuid} to be built`);
            }
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDist);
        }
    });
});

describe('Release Extension Zips Workflow Security', () => {
    test('release-zips.yml follows least-privilege permissions, SHA pinning, artifact handoff, and safe env passing', () => {
        const wf = readRepoFile('.github', 'workflows', 'release-zips.yml');

        assert(wf.includes("tags:\n      - 'v*'"), 'Workflow must trigger on v* tags');
        assert(wf.includes('workflow_dispatch:'), 'Workflow must support workflow_dispatch');
        assert(wf.includes('SHA256SUMS.txt'), 'Workflow must generate SHA256SUMS.txt');
        assert(wf.includes('.shell-extension.zip'), 'Workflow must package per-extension .shell-extension.zip assets');
        assert(wf.includes('persist-credentials: false'), 'Checkout steps must set persist-credentials: false');
        assert(wf.includes('actions/upload-artifact@'), 'Workflow must upload verified release artifacts from verify job');
        assert(wf.includes('actions/download-artifact@'), 'Workflow must download verified release artifacts in publish-release job');

        // Top-level permissions must be read-only
        const jobsIdx = wf.indexOf('\njobs:');
        assert(jobsIdx > 0, 'Expected jobs: section in release-zips.yml');
        const header = wf.slice(0, jobsIdx);
        assert(header.includes('permissions:\n  contents: read'), 'Top-level permissions must be contents: read');
        assert(!header.includes('contents: write'), 'Top-level permissions must not grant contents: write');

        // All uses: entries must be pinned to 40-char commit SHAs
        const usesMatches = Array.from(wf.matchAll(/uses:\s*([^\s#]+)/g));
        assert(usesMatches.length >= 4, 'Expected checkout, upload-artifact, and download-artifact uses: steps');
        for (const match of usesMatches) {
            assert(
                /@[0-9a-f]{40}$/.test(match[1]),
                `Action must be pinned to a full 40-char SHA: ${match[1]}`
            );
        }

        // No direct ${{ ... }} interpolation inside any run: block (including after blank lines)
        const runBlocks = extractWorkflowRunBlocks(wf);
        assert(runBlocks.length >= 4, 'Expected multiple run: blocks in workflow');
        assert(
            runBlocks.some(block => block.includes('gh release upload')),
            'Multi-line run: parser must scan past blank lines inside run: | blocks'
        );
        for (const block of runBlocks) {
            assert(
                !block.includes('${{'),
                'run: blocks must pass dynamic values via env: instead of interpolating ${{ ... }}'
            );
        }
    });
});
