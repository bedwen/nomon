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
const COMMON_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'lib', 'common.sh']);
const TEST_VISUAL_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'test-visual.sh']);
const CORE_UUIDS = [
    'clip@nomon.local',
    'command@nomon.local',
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
        `NOMON_BIN_DIR=${GLib.build_filenamev([xdgDataHome, 'bin'])}`,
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
        `NOMON_BIN_DIR=${GLib.build_filenamev([xdgDataHome, 'bin'])}`,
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
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'bin', 'nomon-focus'])).query_exists(null),
                true,
                'Default core make install must register nomon-focus wrapper'
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'applications', 'local.nomon.Focus.desktop'])).query_exists(null),
                true,
                'Default core make install must register local.nomon.Focus.desktop'
            );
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
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'applications', 'local.nomon.Focus.desktop'])).query_exists(null),
                false,
                'Installing only salah must not register local.nomon.Focus.desktop'
            );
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

            // Uninstalling focus also cleans up the Focus desktop launcher and wrapper
            const focusUninstall = await runBuildSh(tmpDir, tmpDist, '--uninstall', '--', 'focus');
            assertEqual(focusUninstall.ok, true, `uninstall focus failed: ${focusUninstall.stderr}`);
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'bin', 'nomon-focus'])).query_exists(null),
                false,
                'Uninstalling focus must remove nomon-focus wrapper'
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'applications', 'local.nomon.Focus.desktop'])).query_exists(null),
                false,
                'Uninstalling focus must remove local.nomon.Focus.desktop'
            );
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

    test('build.sh --pack and make pack create deterministic zips without gnome-extensions, preserving root layout and excluding test-visual-scenario.sh', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-pack-xdg-XXXXXX');
        const tmpDistSingle = GLib.dir_make_tmp('nomon-pack-single-dist-XXXXXX');
        const tmpDistAll = GLib.dir_make_tmp('nomon-pack-all-dist-XXXXXX');
        const poisonBin = GLib.dir_make_tmp('nomon-pack-no-gnome-ext-XXXXXX');
        try {
            // Place a failing gnome-extensions stub ahead of PATH to prove packing never calls it
            const fakeGnomeExt = GLib.build_filenamev([poisonBin, 'gnome-extensions']);
            GLib.file_set_contents(fakeGnomeExt, '#!/usr/bin/env bash\necho "gnome-extensions must not be invoked" >&2\nexit 99\n');
            Gio.File.new_for_path(fakeGnomeExt).set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
            const pathWithPoison = `${poisonBin}:${GLib.getenv('PATH') ?? '/usr/bin:/bin'}`;

            // 1. build.sh --pack on a single extension with schemas and shared modules
            const singleRes = await execCommand([
                '/usr/bin/env',
                `PATH=${pathWithPoison}`,
                `XDG_DATA_HOME=${tmpDir}`,
                `DIST_DIR=${tmpDistSingle}`,
                BUILD_SH,
                '--pack',
                '--',
                'island',
            ]);
            assertEqual(singleRes.ok, true, `build.sh --pack island failed: ${singleRes.stderr}`);

            const islandZip = GLib.build_filenamev([tmpDistSingle, 'island@nomon.local.shell-extension.zip']);
            assertEqual(Gio.File.new_for_path(islandZip).query_exists(null), true, 'Expected island zip archive to exist');

            const islandListRes = await execCommand(['unzip', '-Z1', islandZip]);
            assertEqual(islandListRes.ok, true, `unzip -Z1 failed: ${islandListRes.stderr}`);
            const islandEntries = islandListRes.stdout.trim().split('\n').filter(Boolean);
            assert(islandEntries.includes('metadata.json'), 'Archive root must contain metadata.json');
            assert(islandEntries.includes('extension.js'), 'Archive root must contain extension.js');
            assert(islandEntries.includes('schemas/gschemas.compiled'), 'Archive must include compiled GSettings schema');
            assert(
                islandEntries.some(entry => /^schemas\/.*\.gschema\.xml$/.test(entry)),
                'Archive must include schemas/*.gschema.xml'
            );
            assert(
                islandEntries.some(entry => entry.startsWith('lib/shared/')),
                'Archive must include bundled lib/shared/* modules'
            );
            assert(
                !islandEntries.includes('test-visual-scenario.sh'),
                'Archive must exclude test-visual-scenario.sh'
            );
            assert(
                !islandEntries.some(entry => entry.startsWith('island@nomon.local/')),
                'Archive must not wrap files in a top-level UUID directory'
            );

            // Verify deterministic entry ordering (sorted in C locale)
            const sortedIslandEntries = [...islandEntries].sort((a, b) => (a < b ? -1 : (a > b ? 1 : 0)));
            assertDeepEqual(islandEntries, sortedIslandEntries, 'Archive entries must be deterministically sorted');

            // 2. make pack across all extensions
            const makePackRes = await execCommand([
                '/usr/bin/env',
                `PATH=${pathWithPoison}`,
                `XDG_DATA_HOME=${tmpDir}`,
                `DIST_DIR=${tmpDistAll}`,
                'make',
                '-C',
                ROOT_DIR,
                '--no-print-directory',
                'pack',
            ]);
            assertEqual(makePackRes.ok, true, `make pack failed: ${makePackRes.stderr}`);

            for (const uuid of ALL_UUIDS) {
                const zipPath = GLib.build_filenamev([tmpDistAll, `${uuid}.shell-extension.zip`]);
                assertEqual(Gio.File.new_for_path(zipPath).query_exists(null), true, `Expected ${zipPath} to exist`);
                const listRes = await execCommand(['unzip', '-Z1', zipPath]);
                assertEqual(listRes.ok, true, `unzip -Z1 failed for ${uuid}: ${listRes.stderr}`);
                const entries = listRes.stdout.trim().split('\n').filter(Boolean);
                assert(entries.includes('metadata.json'), `${uuid} archive must include metadata.json at root`);
                assert(entries.includes('extension.js'), `${uuid} archive must include extension.js at root`);
                assert(!entries.includes('test-visual-scenario.sh'), `${uuid} archive must exclude test-visual-scenario.sh`);
                assert(!entries.some(e => e.startsWith(`${uuid}/`)), `${uuid} archive must not have a wrapper directory`);

                const slug = uuid.replace(/@nomon\.local$/, '');
                const schemaDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'extensions', slug, 'schemas']));
                if (schemaDir.query_exists(null)) {
                    assert(entries.includes('schemas/gschemas.compiled'), `${uuid} archive must include schemas/gschemas.compiled`);
                    assert(
                        entries.some(e => /^schemas\/.*\.gschema\.xml$/.test(e)),
                        `${uuid} archive must include schemas/*.gschema.xml`
                    );
                }
            }
        } finally {
            removeDirRecursive(tmpDir);
            removeDirRecursive(tmpDistSingle);
            removeDirRecursive(tmpDistAll);
            removeDirRecursive(poisonBin);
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
        assert(!header.includes('attestations: write'), 'Top-level permissions must not grant attestations: write');
        assert(!header.includes('id-token: write'), 'Top-level permissions must not grant id-token: write');

        // Both verify and publish-release jobs must define explicit timeout-minutes
        const publishIdx = wf.indexOf('\n  publish-release:');
        assert(publishIdx > jobsIdx, 'Expected publish-release job in release-zips.yml');
        const verifyJob = wf.slice(jobsIdx, publishIdx);
        const publishJob = wf.slice(publishIdx);
        assert(/timeout-minutes:\s*\d+/.test(verifyJob), 'verify job must declare timeout-minutes');
        assert(/timeout-minutes:\s*\d+/.test(publishJob), 'publish-release job must declare timeout-minutes');
        assert(!verifyJob.includes('attestations: write'), 'verify job must not request attestations: write');
        assert(!verifyJob.includes('id-token: write'), 'verify job must not request id-token: write');
        assert(publishJob.includes('attestations: write'), 'publish-release job must scope attestations: write');
        assert(publishJob.includes('id-token: write'), 'publish-release job must scope id-token: write');
        assert(
            /uses:\s*actions\/attest-build-provenance@[0-9a-f]{40}/.test(publishJob),
            'publish-release job must pin actions/attest-build-provenance to a full 40-char commit SHA'
        );
        assert(
            publishJob.includes('dist/release/*.shell-extension.zip') &&
            publishJob.includes('dist/release/nomon-manager.tar.gz') &&
            publishJob.includes('dist/release/SHA256SUMS.txt'),
            'Build provenance attestation must cover extension ZIP archives, nomon-manager.tar.gz, and SHA256SUMS.txt'
        );
        assert(
            verifyJob.includes('dist/release/nomon-manager.tar.gz') &&
            verifyJob.includes('tools/manager.js tools/manager shared assets') &&
            verifyJob.includes('sha256sum ./*.shell-extension.zip ./nomon-manager.tar.gz'),
            'verify job must package nomon-manager.tar.gz and include it in SHA256SUMS.txt'
        );
        assert(
            publishJob.includes('gh release upload "$RELEASE_TAG" dist/release/*.shell-extension.zip dist/release/nomon-manager.tar.gz dist/release/SHA256SUMS.txt'),
            'publish-release job must upload nomon-manager.tar.gz alongside extension zips'
        );

        // All uses: entries must be pinned to 40-char commit SHAs
        const usesMatches = Array.from(wf.matchAll(/uses:\s*([^\s#]+)/g));
        assert(usesMatches.length >= 5, 'Expected checkout, upload-artifact, download-artifact, and attest-build-provenance uses: steps');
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

    test('updates-changelog.yml uses per-PR/per-push concurrency, retries with jitter, scopes contents: write, and validates docs before push', () => {
        const wf = readRepoFile('.github', 'workflows', 'updates-changelog.yml');
        const jobsIdx = wf.indexOf('\njobs:');
        assert(jobsIdx > 0, 'Expected jobs: section in updates-changelog.yml');
        const header = wf.slice(0, jobsIdx);
        const jobBody = wf.slice(jobsIdx);

        assert(header.includes('permissions:\n  contents: read'), 'Top-level permissions in updates-changelog.yml must be contents: read');
        assert(!header.includes('contents: write'), 'Top-level permissions in updates-changelog.yml must not grant contents: write');
        assert(
            header.includes("concurrency:\n  group: updates-changelog-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('push-{0}', github.sha) }}\n  cancel-in-progress: false"),
            'updates-changelog.yml must scope concurrency.group per PR and per push with cancel-in-progress: false'
        );
        assert(
            !wf.includes('updates-changelog-main'),
            'updates-changelog.yml must not serialize all PRs into a single updates-changelog-main concurrency group'
        );
        assert(/timeout-minutes:\s*\d+/.test(jobBody), 'update-changelog job must declare timeout-minutes');
        assert(jobBody.includes('contents: write'), 'update-changelog job must scope contents: write');
        assert(jobBody.includes('pull-requests: read'), 'update-changelog job must scope pull-requests: read');
        assert(
            jobBody.includes("github.actor != 'github-actions[bot]'"),
            'update-changelog-direct-push job must skip github-actions[bot] to prevent infinite push loops'
        );

        const maxAttemptsMatch = jobBody.match(/MAX_ATTEMPTS=(\d+)/);
        assert(
            maxAttemptsMatch && Number(maxAttemptsMatch[1]) >= 8,
            'update-changelog push retry loop must configure MAX_ATTEMPTS >= 8'
        );
        assert(
            jobBody.includes('RANDOM') && /backoff=\$\(\([^)]*jitter[^)]*\)\)/.test(jobBody),
            'update-changelog push retry loop must apply randomized backoff jitter'
        );

        const runBlocks = extractWorkflowRunBlocks(wf);
        assert(runBlocks.length >= 2, 'Expected multiple run: blocks in updates-changelog.yml');
        for (const block of runBlocks) {
            assert(
                !block.includes('${{'),
                'updates-changelog.yml run: blocks must pass dynamic values via env: instead of interpolating ${{ ... }}'
            );
        }

        const directJobIdx = jobBody.indexOf('\n  update-changelog-direct-push:');
        assert(directJobIdx > 0, 'Expected update-changelog-direct-push job in updates-changelog.yml');
        const jobSections = [
            {name: 'update-changelog', body: jobBody.slice(0, directJobIdx)},
            {name: 'update-changelog-direct-push', body: jobBody.slice(directJobIdx)},
        ];
        for (const {name, body} of jobSections) {
            const jqIdx = body.indexOf("jq -e 'type == \"object\" and (.entries | type == \"array\") and (.totalCount | type == \"number\")' docs/updates.json");
            const archiveJqIdx = body.indexOf("jq -e 'type == \"array\"' docs/updates-archive.json");
            const validateIdx = body.search(/node scripts\/update-changelog\.mjs --validate (?:--file )?docs\/updates\.json/);
            const validateArchiveIdx = body.search(/node scripts\/update-changelog\.mjs --validate (?:--file )?docs\/updates-archive\.json/);
            const checkDocsIdx = body.indexOf('node scripts/check-docs.mjs');
            const addIdx = body.indexOf('git add -A -- docs/updates.json docs/updates-archive.json');
            const commitIdx = body.indexOf('git commit -m');
            assert(
                jqIdx > 0 && archiveJqIdx > 0 && validateIdx > 0 && validateArchiveIdx > 0 && checkDocsIdx > 0 && addIdx > 0 && commitIdx > 0,
                `Expected JSON, archive, changelog, staging, and site integrity validation steps in ${name}`
            );
            assert(
                jqIdx < commitIdx && archiveJqIdx < commitIdx && validateIdx < commitIdx && validateArchiveIdx < commitIdx && checkDocsIdx < commitIdx && addIdx < commitIdx,
                `All docs/updates.json, docs/updates-archive.json, and site validations must run before git commit in ${name}`
            );
        }
    });

    test('scripts/build.sh fails explicitly on missing direct or transitive lib/shared/*.js imports', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-build-missing-shared-XXXXXX');
        const tmpDist = GLib.build_filenamev([tmpRoot, 'dist']);
        try {
            const buildSrc = readRepoFile('scripts', 'build.sh');
            const tmpBuild = GLib.build_filenamev([tmpRoot, 'scripts', 'build.sh']);
            GLib.mkdir_with_parents(GLib.build_filenamev([tmpRoot, 'scripts']), 0o700);
            GLib.file_set_contents(tmpBuild, buildSrc);
            Gio.File.new_for_path(tmpBuild).set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);

            // Direct missing shared import
            const directExt = GLib.build_filenamev([tmpRoot, 'extensions', 'direct-miss']);
            GLib.mkdir_with_parents(directExt, 0o700);
            GLib.file_set_contents(
                GLib.build_filenamev([directExt, 'metadata.json']),
                JSON.stringify({uuid: 'direct-miss@nomon.local', name: 'Direct Miss', 'shell-version': ['50', '51']})
            );
            GLib.file_set_contents(
                GLib.build_filenamev([directExt, 'extension.js']),
                "import {nope} from './lib/shared/doesNotExist.js';\nexport default class DirectMiss { enable() { return nope; } }\n"
            );

            const directRes = await execCommand([
                '/usr/bin/env',
                `DIST_DIR=${tmpDist}`,
                tmpBuild,
                '--build',
                '--',
                'direct-miss',
            ]);
            assertEqual(directRes.ok, false, 'build.sh must fail non-zero on missing direct lib/shared/*.js import');
            assert(
                directRes.stderr.includes('missing shared module'),
                `Expected missing shared module error, got: ${directRes.stderr}`
            );

            // Transitive missing shared import
            GLib.mkdir_with_parents(GLib.build_filenamev([tmpRoot, 'shared']), 0o700);
            GLib.file_set_contents(
                GLib.build_filenamev([tmpRoot, 'shared', 'present.js']),
                "import {ghost} from './missingDep.js';\nexport const X = ghost;\n"
            );
            const transExt = GLib.build_filenamev([tmpRoot, 'extensions', 'trans-miss']);
            GLib.mkdir_with_parents(transExt, 0o700);
            GLib.file_set_contents(
                GLib.build_filenamev([transExt, 'metadata.json']),
                JSON.stringify({uuid: 'trans-miss@nomon.local', name: 'Trans Miss', 'shell-version': ['50', '51']})
            );
            GLib.file_set_contents(
                GLib.build_filenamev([transExt, 'extension.js']),
                "import {X} from './lib/shared/present.js';\nexport default class TransMiss { enable() { return X; } }\n"
            );

            const transRes = await execCommand([
                '/usr/bin/env',
                `DIST_DIR=${tmpDist}`,
                tmpBuild,
                '--build',
                '--',
                'trans-miss',
            ]);
            assertEqual(transRes.ok, false, 'build.sh must fail non-zero on missing transitive shared import');
            assert(
                transRes.stderr.includes('missingDep.js'),
                `Expected missing transitive module name in stderr, got: ${transRes.stderr}`
            );
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('scripts/test-visual.sh tracks and cleans up isolated XDG dirs and Makefile test-visual supports EXTS and COEXISTENCE safely', async () => {
        const testVisualSrc = readRepoFile('scripts', 'test-visual.sh');
        assert(
            !testVisualSrc.includes('$(create_isolated_xdg_root)'),
            'test-visual.sh must not invoke create_isolated_xdg_root in a subshell (which drops TMP_XDG_DIRS tracking)'
        );
        assert(
            testVisualSrc.includes('ISOLATED_XDG_ROOT="$root"') && testVisualSrc.includes('TMP_XDG_DIRS+=("$root")'),
            'create_isolated_xdg_root must track created dirs in parent shell TMP_XDG_DIRS'
        );

        // Verify create_isolated_xdg_root + cleanup_tmp_xdg cleans up created temp dir on exit
        const cleanupProbe = await execCommand([
            'bash',
            '-c',
            [
                'set -euo pipefail',
                'TMP_XDG_DIRS=()',
                'ISOLATED_XDG_ROOT=""',
                'cleanup_tmp_xdg() { local d; if [[ "${#TMP_XDG_DIRS[@]}" -gt 0 ]]; then for d in "${TMP_XDG_DIRS[@]}"; do [[ -n "$d" && -d "$d" ]] && rm -rf -- "$d"; done; fi; }',
                'trap cleanup_tmp_xdg EXIT INT TERM',
                'create_isolated_xdg_root() { local r; r="$(mktemp -d /tmp/nomon-visual-xdg.XXXXXX)"; mkdir -p -- "$r/data" "$r/config" "$r/cache" "$r/state"; TMP_XDG_DIRS+=("$r"); ISOLATED_XDG_ROOT="$r"; }',
                'create_isolated_xdg_root',
                'printf "%s\\n" "$ISOLATED_XDG_ROOT"',
            ].join('\n'),
        ]);
        assertEqual(cleanupProbe.ok, true, `Cleanup probe failed: ${cleanupProbe.stderr}`);
        const createdDir = cleanupProbe.stdout.trim();
        assert(createdDir.startsWith('/tmp/nomon-visual-xdg.'), `Unexpected temp dir path: ${createdDir}`);
        assertEqual(
            Gio.File.new_for_path(createdDir).query_exists(null),
            false,
            `Expected trap cleanup_tmp_xdg to remove ${createdDir} on exit`
        );

        // Verify Makefile test-visual dry-run quoting for EXTS and COEXISTENCE=1
        const makeDryMulti = await execCommand([
            '/usr/bin/env', 'make', '-C', ROOT_DIR, '-n', '--no-print-directory',
            'test-visual', 'EXTS=island touchpad', 'COEXISTENCE=1',
        ]);
        assertEqual(makeDryMulti.ok, true, `make -n test-visual failed: ${makeDryMulti.stderr}`);
        assert(
            makeDryMulti.stdout.includes("./scripts/test-visual.sh --coexistence -- 'island' 'touchpad'"),
            `Unexpected Makefile test-visual command: ${makeDryMulti.stdout}`
        );

        const makeDryNoCoex = await execCommand([
            '/usr/bin/env', 'make', '-C', ROOT_DIR, '-n', '--no-print-directory',
            'test-visual', 'EXT=touchpad', 'COEXISTENCE=0',
        ]);
        assertEqual(makeDryNoCoex.ok, true);
        assert(
            !makeDryNoCoex.stdout.includes('--coexistence') && makeDryNoCoex.stdout.includes("-- 'touchpad'"),
            `COEXISTENCE=0 must not emit --coexistence: ${makeDryNoCoex.stdout}`
        );
    });
});

function runCommonBash(snippet, args = [], envMap = {}) {
    const envArgs = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);
    const script = [
        'set -euo pipefail',
        'source "$1"',
        'shift',
        snippet,
    ].join('\n');
    return execCommand(['/usr/bin/env', ...envArgs, 'bash', '-c', script, '_', COMMON_SH, ...args]);
}

describe('Shared Shell Library (scripts/lib/common.sh)', () => {
    test('supports idempotent double-sourcing without mutating caller shell options', async () => {
        const res = await execCommand([
            'bash',
            '-c',
            [
                'set +e',
                'before="$-"',
                'source "$1"',
                'source "$1"',
                'after="$-"',
                'printf "%s|%s\\n" "$before" "$after"',
            ].join('\n'),
            '_',
            COMMON_SH,
        ]);
        assertEqual(res.ok, true, `Double-sourcing common.sh failed: ${res.stderr}`);
        const [before, after] = res.stdout.trim().split('|');
        assertEqual(after, before, 'Sourcing common.sh must not mutate caller shell options');
    });

    test('validates slugs, general UUIDs, and @nomon.local UUIDs strictly', async () => {
        const validSlugs = ['a', 'island', 'quick-notes', 'ext2-alpha'];
        for (const slug of validSlugs) {
            const res = await runCommonBash('nomon_validate_slug "$1"', [slug]);
            assertEqual(res.ok, true, `Expected valid slug "${slug}" to pass: ${res.stderr}`);
        }

        const invalidSlugs = [
            '',
            '-leading-dash',
            '1digit-start',
            'Upper',
            'has space',
            '../evil',
            'sub/dir',
            'semi;colon',
            'a\nb',
            'caf\u00e9',
        ];
        for (const slug of invalidSlugs) {
            const res = await runCommonBash('nomon_validate_slug "$1"', [slug]);
            assertEqual(res.ok, false, `Expected invalid slug "${slug}" to fail`);
            assert(
                res.stderr.includes('invalid extension slug'),
                `Expected slug error message for "${slug}", got: ${res.stderr}`
            );

            const quietRes = await runCommonBash('nomon_validate_slug "$1" --quiet', [slug]);
            assertEqual(quietRes.ok, false, `Expected quiet slug check for "${slug}" to fail`);
            assertEqual(quietRes.stderr, '', `Expected --quiet to suppress stderr for "${slug}"`);
        }

        const validUuid = await runCommonBash('nomon_validate_uuid "$1"', ['island@nomon.local']);
        assertEqual(validUuid.ok, true);
        const badUuid = await runCommonBash('nomon_validate_uuid "$1"', ['../evil@nomon.local']);
        assertEqual(badUuid.ok, false);

        const strictOk = await runCommonBash('nomon_validate_nomon_uuid "$1"', ['salah@nomon.local']);
        assertEqual(strictOk.ok, true);
        const strictRejectsUpper = await runCommonBash('nomon_validate_nomon_uuid "$1"', ['Legacy_Ext@NOMON.LOCAL']);
        assertEqual(strictRejectsUpper.ok, false, 'Strict @nomon.local validation must reject uppercase');
        const compatAllowsLegacy = await runCommonBash('nomon_validate_nomon_uuid "$1" --compat', ['Legacy_Ext@NOMON.LOCAL']);
        assertEqual(compatAllowsLegacy.ok, true, 'Compat @nomon.local validation must allow legacy case');
        const compatRejectsForeign = await runCommonBash('nomon_validate_nomon_uuid "$1" --compat', ['other@example.org']);
        assertEqual(compatRejectsForeign.ok, false, 'Compat @nomon.local validation must reject foreign domains');
    });

    test('splits CSV target lists with whitespace trimming and rejects malformed inputs', async () => {
        const okRes = await runCommonBash('nomon_split_csv_targets "$1"', [' island , inset , salah ']);
        assertEqual(okRes.ok, true, `Expected valid CSV to succeed: ${okRes.stderr}`);
        assertDeepEqual(okRes.stdout.trim().split('\n'), ['island', 'inset', 'salah']);

        const badInputs = ['', ',island', 'island,', 'island,,inset', 'island, ,inset', 'island\ninset'];
        for (const raw of badInputs) {
            const res = await runCommonBash('nomon_split_csv_targets "$1"', [raw]);
            assertEqual(res.ok, false, `Expected malformed CSV "${raw}" to fail`);
        }
    });

    test('resolves repo root, install base normalization, and required tool checks', async () => {
        const rootRes = await runCommonBash('nomon_repo_root "$1"', [BUILD_SH]);
        assertEqual(rootRes.ok, true, `nomon_repo_root failed: ${rootRes.stderr}`);
        assertEqual(rootRes.stdout.trim(), ROOT_DIR);

        const baseTrimRes = await runCommonBash('nomon_install_base', [], {NOMON_INSTALL_DIR: '/tmp/nomon ext dir/'});
        assertEqual(baseTrimRes.ok, true);
        assertEqual(baseTrimRes.stdout.trim(), '/tmp/nomon ext dir');

        const baseRootRes = await runCommonBash('nomon_install_base', [], {NOMON_INSTALL_DIR: '/'});
        assertEqual(baseRootRes.ok, true);
        assertEqual(baseRootRes.stdout.trim(), '/');

        const hasBash = await runCommonBash('nomon_require_cmd bash');
        assertEqual(hasBash.ok, true);

        const missingTool = await runCommonBash('nomon_require_cmd nomon-nonexistent-bin-xyz "Install it."');
        assertEqual(missingTool.ok, false);
        assert(
            missingTool.stderr.includes('nomon-nonexistent-bin-xyz') && missingTool.stderr.includes('Install it.'),
            `Expected hint in stderr, got: ${missingTool.stderr}`
        );
    });

    test('discovers extensions, filters experimental metadata, and detects installed @nomon.local slugs in paths with spaces', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-common-lib-XXXXXX');
        const spacedRoot = GLib.build_filenamev([tmpBase, 'dir with spaces']);
        const extDir = GLib.build_filenamev([spacedRoot, 'extensions']);
        const installDir = GLib.build_filenamev([spacedRoot, 'installed extensions']);
        try {
            const writeJson = (dir, obj) => {
                GLib.mkdir_with_parents(dir, 0o700);
                GLib.file_set_contents(GLib.build_filenamev([dir, 'metadata.json']), JSON.stringify(obj));
            };

            writeJson(GLib.build_filenamev([extDir, 'alpha']), {uuid: 'alpha@nomon.local', name: 'Alpha'});
            writeJson(GLib.build_filenamev([extDir, 'beta-exp']), {uuid: 'beta-exp@nomon.local', name: 'Beta', experimental: true});
            writeJson(GLib.build_filenamev([extDir, 'gamma-exp']), {uuid: 'gamma-exp@nomon.local', name: 'Gamma (Experimental)'});
            writeJson(GLib.build_filenamev([extDir, 'Invalid_Slug']), {uuid: 'bad@nomon.local', name: 'Bad'});
            GLib.mkdir_with_parents(GLib.build_filenamev([extDir, 'no-meta']), 0o700);

            const allRes = await runCommonBash('nomon_discover_extension_slugs "$1"', [extDir]);
            assertEqual(allRes.ok, true, `discover all failed: ${allRes.stderr}`);
            assertDeepEqual(allRes.stdout.trim().split('\n'), ['alpha', 'beta-exp', 'gamma-exp']);

            const coreRes = await runCommonBash('nomon_discover_extension_slugs "$1" --core-only', [extDir]);
            assertEqual(coreRes.ok, true, `discover --core-only failed: ${coreRes.stderr}`);
            assertDeepEqual(coreRes.stdout.trim().split('\n'), ['alpha']);

            const uuidRes = await runCommonBash('nomon_get_uuid "$1"', [GLib.build_filenamev([extDir, 'alpha'])]);
            assertEqual(uuidRes.ok, true);
            assertEqual(uuidRes.stdout.trim(), 'alpha@nomon.local');

            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'salah@nomon.local']), 0o700);
            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'clip@nomon.local']), 0o700);
            GLib.mkdir_with_parents(GLib.build_filenamev([installDir, 'foreign@example.org']), 0o700);
            GLib.file_set_contents(GLib.build_filenamev([installDir, 'file@nomon.local']), 'not-a-dir');

            const installedRes = await runCommonBash('nomon_detect_installed_nomon_slugs "$1"', [installDir]);
            assertEqual(installedRes.ok, true, `detect installed failed: ${installedRes.stderr}`);
            assertDeepEqual(installedRes.stdout.trim().split('\n'), ['clip', 'salah']);
        } finally {
            removeDirRecursive(tmpBase);
        }
    });

    test('refactored scripts reject invalid slugs in test-visual.sh and keep install.sh working standalone without lib/common.sh', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-standalone-install-XXXXXX');
        try {
            for (const badSlug of ['../evil', 'has space', 'Upper']) {
                const res = await execCommand([TEST_VISUAL_SH, '--', badSlug]);
                assertEqual(res.ok, false, `test-visual.sh must reject invalid slug "${badSlug}"`);
                assert(
                    res.stderr.includes('invalid extension slug'),
                    `Expected slug validation error from test-visual.sh for "${badSlug}", got: ${res.stderr}`
                );
            }

            // Copy install.sh alone without lib/common.sh and verify standalone fallback
            const standalonePath = GLib.build_filenamev([tmpDir, 'install.sh']);
            const releaseDir = GLib.build_filenamev([tmpDir, 'release']);
            const installDir = GLib.build_filenamev([tmpDir, 'installed']);
            GLib.mkdir_with_parents(releaseDir, 0o700);
            GLib.mkdir_with_parents(installDir, 0o700);

            const installSrc = readRepoFile('scripts', 'install.sh');
            GLib.file_set_contents(standalonePath, installSrc);
            Gio.File.new_for_path(standalonePath).set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);

            const zipName = 'island@nomon.local.shell-extension.zip';
            const zipPath = GLib.build_filenamev([releaseDir, zipName]);
            GLib.file_set_contents(zipPath, 'standalone-test-zip\n');
            const shaRes = await execCommand(['sha256sum', zipPath]);
            assertEqual(shaRes.ok, true, `sha256sum failed: ${shaRes.stderr}`);
            const hash = shaRes.stdout.trim().split(/\s+/)[0];
            GLib.file_set_contents(GLib.build_filenamev([releaseDir, 'SHA256SUMS.txt']), `${hash}  ${zipName}\n`);

            const dryRunRes = await execCommand([
                '/usr/bin/env',
                `NOMON_RELEASE_DIR=${releaseDir}`,
                `NOMON_INSTALL_DIR=${installDir}`,
                standalonePath,
                '--ext',
                'island',
                '--dry-run',
            ]);
            assertEqual(dryRunRes.ok, true, `Standalone install.sh --dry-run failed: ${dryRunRes.stderr}`);
            assert(
                dryRunRes.stdout.includes('island@nomon.local'),
                `Expected island@nomon.local in standalone dry-run output, got:\n${dryRunRes.stdout}`
            );

            const badExtRes = await execCommand([
                '/usr/bin/env',
                `NOMON_RELEASE_DIR=${releaseDir}`,
                `NOMON_INSTALL_DIR=${installDir}`,
                standalonePath,
                '--ext',
                '../evil',
                '--dry-run',
            ]);
            assertEqual(badExtRes.ok, false, 'Standalone install.sh must reject invalid slug');
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('install-manager-app.sh and Makefile targets install and uninstall nomon-manager launcher, desktop entry, icon, and locales cleanly', async () => {
        const tmpBase = GLib.dir_make_tmp('nomon-manager-app-install-XXXXXX');
        const xdgDataHome = GLib.build_filenamev([tmpBase, 'xdg data']);
        const binDir = GLib.build_filenamev([tmpBase, 'local bin']);
        const localeDir = GLib.build_filenamev([xdgDataHome, 'locale']);
        try {
            // Verify Makefile help documents install-manager-app and uninstall-manager-app
            const helpRes = await execCommand(['make', '-C', ROOT_DIR, '--no-print-directory', 'help']);
            assertEqual(helpRes.ok, true, `make help failed: ${helpRes.stderr}`);
            assert(helpRes.stdout.includes('make install-manager-app'), 'make help must document install-manager-app');
            assert(helpRes.stdout.includes('make uninstall-manager-app'), 'make help must document uninstall-manager-app');

            // Install via Makefile target in isolated directories (including spaces in paths)
            const installRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${xdgDataHome}`,
                `NOMON_BIN_DIR=${binDir}`,
                `NOMON_LOCALE_DIR=${localeDir}`,
                'make',
                '-C',
                ROOT_DIR,
                '--no-print-directory',
                'install-manager-app',
            ]);
            assertEqual(installRes.ok, true, `make install-manager-app failed: ${installRes.stderr}\n${installRes.stdout}`);

            const wrapperPath = GLib.build_filenamev([binDir, 'nomon-manager']);
            const desktopPath = GLib.build_filenamev([xdgDataHome, 'applications', 'local.nomon.Manager.desktop']);
            const iconPath = GLib.build_filenamev([xdgDataHome, 'icons', 'hicolor', 'scalable', 'apps', 'local.nomon.Manager.svg']);
            const frMoPath = GLib.build_filenamev([localeDir, 'fr', 'LC_MESSAGES', 'nomon-manager.mo']);

            assertEqual(Gio.File.new_for_path(wrapperPath).query_exists(null), true, 'Expected nomon-manager wrapper to be installed');
            assertEqual(Gio.File.new_for_path(desktopPath).query_exists(null), true, 'Expected local.nomon.Manager.desktop to be installed');
            assertEqual(Gio.File.new_for_path(iconPath).query_exists(null), true, 'Expected local.nomon.Manager.svg icon to be installed');
            assertEqual(Gio.File.new_for_path(frMoPath).query_exists(null), true, 'Expected fr nomon-manager.mo locale catalog to be installed');

            const [, wrapperBytes] = Gio.File.new_for_path(wrapperPath).load_contents(null);
            const wrapperText = new TextDecoder('utf-8').decode(wrapperBytes);
            assert(wrapperText.includes('exec gjs -m '), 'Wrapper must exec gjs -m');
            assert(wrapperText.includes('tools/manager.js') && wrapperText.includes('"$@"'), 'Wrapper must pass arguments to tools/manager.js');

            const [, desktopBytes] = Gio.File.new_for_path(desktopPath).load_contents(null);
            const desktopText = new TextDecoder('utf-8').decode(desktopBytes);
            assert(desktopText.includes(`Exec=${wrapperPath}`), `Desktop entry Exec must point to ${wrapperPath}`);
            assert(desktopText.includes('StartupWMClass=local.nomon.Manager'), 'Desktop entry must declare StartupWMClass=local.nomon.Manager');
            assert(!desktopText.includes('@EXEC@'), 'Desktop entry must not leave @EXEC@ placeholder');

            // Reject invalid options
            const badArgRes = await execCommand([
                GLib.build_filenamev([ROOT_DIR, 'scripts', 'install-manager-app.sh']),
                '--invalid',
            ]);
            assertEqual(badArgRes.ok, false, 'install-manager-app.sh must reject unknown flags');

            // Uninstall via Makefile target
            const uninstallRes = await execCommand([
                '/usr/bin/env',
                `XDG_DATA_HOME=${xdgDataHome}`,
                `NOMON_BIN_DIR=${binDir}`,
                `NOMON_LOCALE_DIR=${localeDir}`,
                'make',
                '-C',
                ROOT_DIR,
                '--no-print-directory',
                'uninstall-manager-app',
            ]);
            assertEqual(uninstallRes.ok, true, `make uninstall-manager-app failed: ${uninstallRes.stderr}`);
            assertEqual(Gio.File.new_for_path(wrapperPath).query_exists(null), false, 'Uninstall must remove nomon-manager wrapper');
            assertEqual(Gio.File.new_for_path(desktopPath).query_exists(null), false, 'Uninstall must remove local.nomon.Manager.desktop');
            assertEqual(Gio.File.new_for_path(iconPath).query_exists(null), false, 'Uninstall must remove local.nomon.Manager.svg icon');
            assertEqual(Gio.File.new_for_path(frMoPath).query_exists(null), false, 'Uninstall must remove nomon-manager.mo catalog');
        } finally {
            removeDirRecursive(tmpBase);
        }
    });
});
