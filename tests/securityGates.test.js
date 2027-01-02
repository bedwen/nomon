/**
 * tests/securityGates.test.js
 *
 * Isolated unit and negative tests for:
 * - Makefile single-quote escaping and -- option terminators (new, dev, test-visual)
 * - scripts/dev.sh slug validation and -- forwarding
 * - scripts/build.sh direct lib/shared/ path traversal rejection
 * - Dynamic Adwaita row use_markup: false Pango escaping contracts
 * - GitHub Actions workflow hardening (ci.yml persist-credentials, release-zips.yml tag regex)
 * - scripts/check.sh Gate 3 (workflow security) and Gate 4 (shell subprocess invocation)
 * - scripts/check-docs.mjs (innerHTML, insertAdjacentHTML, javascript:, protocol-relative //)
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {
    deleteFileNoFollowAsync,
    execCommand,
    isRealDirectoryAsync,
    isSafeRegularFileAsync,
    readBytesFile,
    setModeNoFollowAsync,
} from '../shared/async.js';
import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertRejects,
    assertThrows,
    describe,
    test,
} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const DEV_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'dev.sh']);
const BUILD_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'build.sh']);
const CHECK_SH = GLib.build_filenamev([ROOT_DIR, 'scripts', 'check.sh']);
const CHECK_DOCS_MJS = GLib.build_filenamev([ROOT_DIR, 'scripts', 'check-docs.mjs']);

const PINNED_CHECKOUT = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262';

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

function writeFile(filePath, content, executable = false) {
    const parent = GLib.path_get_dirname(filePath);
    GLib.mkdir_with_parents(parent, 0o700);
    GLib.file_set_contents(filePath, content);
    if (executable)
        GLib.chmod(filePath, 0o755);
}

function readRepoFile(...segments) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function runMake(...args) {
    return execCommand([
        '/usr/bin/env',
        'make',
        '-C',
        ROOT_DIR,
        '--no-print-directory',
        ...args,
    ]);
}

describe('CLI Quoting, Option Terminators & Path Traversal Hardening', () => {
    test('Makefile new, dev, and test-visual quote metacharacters and reject flag-like arguments without shell execution', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-makefile-quote-XXXXXX');
        const marker = GLib.build_filenamev([tmpDir, 'pwned']);
        try {
            const cases = [
                ['new', `NAME=$(touch ${marker})`, 'TITLE=Safe'],
                ['new', 'NAME=-badslug', `TITLE=$(touch ${marker})`],
                ['dev', `EXT=$(touch ${marker})`],
                ['dev', `EXT=island; touch ${marker}`],
                ['dev', 'EXT=-flag'],
                ['test-visual', `EXT=$(touch ${marker})`],
                ['test-visual', 'EXT=--coexistence'],
            ];

            for (const args of cases) {
                const res = await runMake(...args);
                assertEqual(res.ok, false, `Expected failure for make ${args.join(' ')}`);
            }

            assertEqual(
                Gio.File.new_for_path(marker).query_exists(null),
                false,
                'Shell metacharacters in Makefile new/dev/test-visual must never execute commands'
            );
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('scripts/dev.sh validates TARGET slug regex and forwards -- to build.sh --install', async () => {
        const invalidTargets = [
            '-flag',
            '--install',
            '../evil',
            'Upper',
            'has space',
            'semi;colon',
            'sub/dir',
        ];

        for (const target of invalidTargets) {
            const direct = await execCommand([DEV_SH, target]);
            assertEqual(direct.ok, false, `Expected dev.sh to reject "${target}"`);
            assert(
                direct.stderr.includes('invalid extension slug'),
                `Expected clear slug error for "${target}", got: ${direct.stderr}`
            );

            const afterDash = await execCommand([DEV_SH, '--', target]);
            assertEqual(afterDash.ok, false, `Expected dev.sh -- to reject "${target}"`);
        }

        const devSource = readRepoFile('scripts', 'dev.sh');
        assert(
            devSource.includes('scripts/build.sh" --install -- "$TARGET"'),
            'scripts/dev.sh must pass -- "$TARGET" to scripts/build.sh --install'
        );
    });

    test('scripts/build.sh rejects direct lib/shared/ path traversal while allowing normalized shared imports', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-build-traversal-XXXXXX');
        const tmpDist = GLib.build_filenamev([tmpRoot, 'dist']);
        try {
            const buildContent = readRepoFile('scripts', 'build.sh');
            const tmpBuild = GLib.build_filenamev([tmpRoot, 'scripts', 'build.sh']);
            writeFile(tmpBuild, buildContent, true);
            writeFile(GLib.build_filenamev([tmpRoot, 'shared', 'lifecycle.js']), 'export const OK = true;\n');
            writeFile(GLib.build_filenamev([tmpRoot, 'secret.js']), 'export const SECRET = 1;\n');

            // Extension attempting direct ../ traversal out of shared/
            writeFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'evil', 'metadata.json']),
                JSON.stringify({uuid: 'evil@nomon.local', name: 'Evil', 'shell-version': ['50', '51']})
            );
            writeFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'evil', 'extension.js']),
                "import {SECRET} from './lib/shared/../secret.js';\nexport default class Evil { enable() { return SECRET; } }\n"
            );

            const badRes = await execCommand([
                '/usr/bin/env',
                `DIST_DIR=${tmpDist}`,
                tmpBuild,
                '--build',
                '--',
                'evil',
            ]);
            assertEqual(badRes.ok, false, 'build.sh must fail on direct lib/shared/../ traversal');
            assert(
                badRes.stderr.includes('refusing to bundle shared module outside shared/'),
                `Expected traversal refusal message, got: ${badRes.stderr}`
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDist, 'evil@nomon.local', 'lib', 'secret.js'])).query_exists(null),
                false,
                'Traversed file must never be copied into dist/'
            );

            // Extension using valid normalized ./ path inside shared/
            writeFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'good', 'metadata.json']),
                JSON.stringify({uuid: 'good@nomon.local', name: 'Good', 'shell-version': ['50', '51']})
            );
            writeFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'good', 'extension.js']),
                "import {OK} from './lib/shared/./lifecycle.js';\nexport default class Good { enable() { return OK; } }\n"
            );

            const goodRes = await execCommand([
                '/usr/bin/env',
                `DIST_DIR=${tmpDist}`,
                tmpBuild,
                '--build',
                '--',
                'good',
            ]);
            assertEqual(goodRes.ok, true, `Expected valid build to succeed: ${goodRes.stderr}`);
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpDist, 'good@nomon.local', 'lib', 'shared', 'lifecycle.js'])).query_exists(null),
                true,
                'Expected normalized shared/lifecycle.js to be bundled'
            );
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });
});

describe('Dynamic Adwaita Pango Escaping Contracts', () => {
    test('dynamic Adw rows disable Pango markup via use_markup: false', () => {
        const managerSrc = readRepoFile('tools', 'manager', 'ui', 'managerWindow.js');
        assert(
            /this\._enableSwitchRow\s*=\s*new\s+Adw\.SwitchRow\(\{[\s\S]*?use_markup:\s*false/.test(managerSrc),
            'managerWindow.js _enableSwitchRow must set use_markup: false'
        );
        assert(
            /this\._installRow\s*=\s*new\s+Adw\.ActionRow\(\{[\s\S]*?use_markup:\s*false/.test(managerSrc),
            'managerWindow.js _installRow must set use_markup: false'
        );

        const bridgeSrc = readRepoFile('shared', 'prefsBridge.js');
        assert(
            /const\s+noticeLabel\s*=\s*new\s+Gtk\.Label\(\{[\s\S]*?use_markup:\s*false/.test(bridgeSrc),
            'shared/prefsBridge.js noticeLabel must set use_markup: false'
        );
        assert(
            /new\s+Adw\.Toast\(\{[\s\S]*?use_markup:\s*false/.test(bridgeSrc),
            'shared/prefsBridge.js dynamic Adw.Toast must set use_markup: false'
        );

        const helpersSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'settingsHelpers.js');
        assert(
            /createShortcutRecorderRow[\s\S]*?new\s+Adw\.ActionRow\(\{[\s\S]*?use_markup:\s*false/.test(helpersSrc),
            'settingsHelpers.js createShortcutRecorderRow must set use_markup: false'
        );

        const fileSettingsSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'fileSettingsPage.js');
        assert(
            /use_markup:\s*false/.test(fileSettingsSrc),
            'fileSettingsPage.js must disable Pango markup on dynamic rows'
        );

        const touchpadSettingsSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'touchpadSettingsPage.js');
        assert(
            /permissionsGroup[\s\S]*?use_markup:\s*false/.test(touchpadSettingsSrc),
            'touchpadSettingsPage.js disclosure rows must set use_markup: false'
        );
    });
});

describe('GitHub Actions Workflow Hardening & Tag Regex', () => {
    test('ci.yml sets persist-credentials: false and release-zips.yml enforces strict semver prerelease tags', () => {
        const ciWf = readRepoFile('.github', 'workflows', 'ci.yml');
        assert(
            /uses:\s*actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+persist-credentials:\s*false/.test(ciWf),
            'ci.yml actions/checkout step must set persist-credentials: false'
        );
        assert(
            /concurrency:\n\s+group:\s*\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.ref\s*\}\}\n\s+cancel-in-progress:\s*\$\{\{\s*github\.ref != 'refs\/heads\/main'\s*\}\}/.test(ciWf),
            'ci.yml must configure top-level concurrency with cancel-in-progress on non-main refs'
        );
        assert(
            /timeout-minutes:\s*\d+/.test(ciWf),
            'ci.yml jobs must specify explicit timeout-minutes'
        );
        assert(
            ciWf.includes('./scripts/check.sh --strict'),
            'ci.yml must run ./scripts/check.sh --strict'
        );

        const releaseWf = readRepoFile('.github', 'workflows', 'release-zips.yml');
        const expectedPattern = '^v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z-]+(\\.[0-9A-Za-z-]+)*)?$';
        const regexMatches = releaseWf.match(/\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\(-[^\s]+\)\?\$/g) || [];
        assertEqual(regexMatches.length, 2, 'release-zips.yml must enforce strict semver regex in both validation locations');
        for (const found of regexMatches)
            assertEqual(found, expectedPattern);

        const strictTagRegex = new RegExp(expectedPattern);
        for (const validTag of ['v1.2.3', 'v1.2.3-rc.1', 'v1.2.3-beta.2', 'v0.10.0-alpha.1.2'])
            assertEqual(strictTagRegex.test(validTag), true, `Valid tag must pass: ${validTag}`);

        for (const badTag of ['v1.0.0..1', 'v1.0.0-', 'v1.0.0-.1', 'v1.0.0-rc..1', 'v1.0.0-rc.', 'v1.0.0.1'])
            assertEqual(strictTagRegex.test(badTag), false, `Malformed tag must be rejected: ${badTag}`);
    });

    test('ci.yml and release-zips.yml avoid gnome-shell, pin actions/cache, enforce strict checks + xvfb parity, and set unit test step timeouts', () => {
        const ciWf = readRepoFile('.github', 'workflows', 'ci.yml');
        const releaseWf = readRepoFile('.github', 'workflows', 'release-zips.yml');

        const extractAptInstallLines = wfText => {
            const joined = wfText.replace(/\\\r?\n[ \t]*/g, ' ');
            return joined.split(/\r?\n/).filter(line => /\bapt-get\s+install\b/.test(line));
        };

        const ciAptLines = extractAptInstallLines(ciWf);
        const releaseAptLines = extractAptInstallLines(releaseWf);
        assert(ciAptLines.length > 0, 'Expected apt-get install command in ci.yml');
        assert(releaseAptLines.length > 0, 'Expected apt-get install command in release-zips.yml');

        // Neither workflow may install gnome-shell
        assert(
            !ciAptLines.some(line => /\bgnome-shell\b/.test(line)),
            'ci.yml must not install gnome-shell'
        );
        assert(
            !releaseAptLines.some(line => /\bgnome-shell\b/.test(line)),
            'release-zips.yml must not install gnome-shell'
        );

        // Both workflows must install xvfb for headless GTK 4 / Libadwaita tests
        assert(
            ciAptLines.some(line => /\bxvfb\b/.test(line)),
            'ci.yml must install xvfb'
        );
        assert(
            releaseAptLines.some(line => /\bxvfb\b/.test(line)),
            'release-zips.yml must install xvfb'
        );
        assert(
            releaseAptLines.some(line => /DEBIAN_FRONTEND=noninteractive/.test(line)),
            'release-zips.yml apt-get install must set DEBIAN_FRONTEND=noninteractive'
        );

        // release-zips.yml must pin actions/cache to a 40-char commit SHA
        assert(
            /uses:\s*actions\/cache@[0-9a-f]{40}\b/.test(releaseWf),
            'release-zips.yml must pin actions/cache to a full 40-char commit SHA'
        );

        // release-zips.yml must install shellcheck, run ./scripts/check.sh --strict, guard xvfb-run, and not run non-strict make check
        assert(
            releaseAptLines.some(line => /\bshellcheck\b/.test(line)),
            'release-zips.yml must install shellcheck'
        );
        assert(
            releaseWf.includes('./scripts/check.sh --strict'),
            'release-zips.yml must run ./scripts/check.sh --strict'
        );
        const nonCommentReleaseLines = releaseWf.split(/\r?\n/).filter(line => !/^\s*#/.test(line));
        assert(
            !nonCommentReleaseLines.some(line => /(?:^|[;&|]\s*|\s)make\s+check(?:\s|$)/.test(line)),
            'release-zips.yml must not invoke non-strict make check'
        );
        assert(
            releaseWf.includes('command -v xvfb-run >/dev/null'),
            'release-zips.yml must guard make test with command -v xvfb-run >/dev/null'
        );

        // Both workflows must enforce timeout-minutes: 5 on the unit test step
        assert(
            /-\s+name:\s+Run unit tests\n\s+timeout-minutes:\s*5\b/.test(ciWf),
            'ci.yml Run unit tests step must set timeout-minutes: 5'
        );
        assert(
            /-\s+name:\s+Run static quality checks and unit tests\n\s+timeout-minutes:\s*5\b/.test(releaseWf),
            'release-zips.yml Run static quality checks and unit tests step must set timeout-minutes: 5'
        );
    });
});

describe('Static Security Gates (check.sh Gate 3 & Gate 4)', () => {
    async function runCheckInSandbox(setupFn) {
        const tmpRoot = GLib.dir_make_tmp('nomon-check-gate-XXXXXX');
        try {
            const checkContent = readRepoFile('scripts', 'check.sh');
            const tmpCheck = GLib.build_filenamev([tmpRoot, 'scripts', 'check.sh']);
            writeFile(tmpCheck, checkContent, true);
            setupFn(tmpRoot);
            return await execCommand([tmpCheck]);
        } finally {
            removeDirRecursive(tmpRoot);
        }
    }

    async function runConcurrently(tasks, concurrency = 4) {
        const results = new Array(tasks.length);
        let nextIndex = 0;
        const workerCount = Math.min(concurrency, tasks.length);
        await Promise.all(Array.from({length: workerCount}, async () => {
            while (nextIndex < tasks.length) {
                const index = nextIndex++;
                results[index] = await tasks[index]();
            }
        }));
        return results;
    }

    test('Gate 3 rejects github.event.*/inputs.* in run:, permissions: write-all, and missing persist-credentials in read-only workflows', async () => {
        const exprCases = [
            '${{ github.base_ref }}',
            '${{ github.ref_name }}',
            "${{ github.event['pull_request'].title }}",
            "${{ inputs['tag'] }}",
        ];

        const [
            eventRunRes,
            inputsRunRes,
            writeAllRes,
            missingPersistRes,
            writePushRes,
            headRefSingleRes,
            headRefMultiRes,
            unpinnedDockerRes,
            pinnedDockerRes,
            ...badExprResults
        ] = await runConcurrently([
            // 1. github.event.* interpolation in single-line run:
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-event.yml']), [
                    'name: Bad Event',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '      - run: echo "${{ github.event.pull_request.title }}"',
                    '',
                ].join('\n'));
            }),
            // 2. inputs.* interpolation in multi-line run: | after a blank line
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-inputs.yml']), [
                    'name: Bad Inputs',
                    'on: [workflow_dispatch]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '      - run: |',
                    '          echo "start"',
                    '',
                    '          echo "${{ inputs.tag }}"',
                    '',
                ].join('\n'));
            }),
            // 3. permissions: write-all
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-perms.yml']), [
                    'name: Bad Perms',
                    'on: [push]',
                    'permissions: write-all',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '',
                ].join('\n'));
            }),
            // 4. Missing persist-credentials: false in read-only workflow
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-checkout.yml']), [
                    'name: Bad Checkout',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    '      - name: Checkout',
                    `        uses: ${PINNED_CHECKOUT}`,
                    '      - name: Echo',
                    '        run: echo ok',
                    '',
                ].join('\n'));
            }),
            // 5. Write workflow (contents: write) omitting persist-credentials: false is allowed (like updates-changelog.yml)
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'push-ok.yml']), [
                    'name: Push OK',
                    'on: [push]',
                    'permissions:',
                    '  contents: write',
                    'jobs:',
                    '  push:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    '      - name: Checkout',
                    `        uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          ref: main',
                    '      - name: Safe env usage',
                    '        env:',
                    '          PR_TITLE: ${{ github.event.pull_request.title }}',
                    '        run: echo "$PR_TITLE"',
                    '',
                ].join('\n'));
            }),
            // 6. github.head_ref interpolation in single-line and multi-line run: blocks
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-head-ref.yml']), [
                    'name: Bad Head Ref',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '      - run: echo "${{ github.head_ref }}"',
                    '',
                ].join('\n'));
            }),
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-head-ref-multi.yml']), [
                    'name: Bad Head Ref Multi',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '      - run: |',
                    '          echo "${{ github.head_ref }}"',
                    '',
                ].join('\n'));
            }),
            // 7. Unpinned docker:// action rejected, sha256-pinned docker:// action accepted
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-docker.yml']), [
                    'name: Bad Docker',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    '      - uses: docker://alpine:3.20',
                    '',
                ].join('\n'));
            }),
            () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'good-docker.yml']), [
                    'name: Good Docker',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: docker://alpine@sha256:${'a'.repeat(64)}`,
                    '',
                ].join('\n'));
            }),
            // 8. Tightened expression injection checks: github.base_ref, github.ref_name, bracket notation, and run: |2
            ...exprCases.map(expr => () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, '.github', 'workflows', 'bad-expr.yml']), [
                    'name: Bad Expr',
                    'on: [pull_request]',
                    'permissions:',
                    '  contents: read',
                    'jobs:',
                    '  test:',
                    '    runs-on: ubuntu-latest',
                    '    steps:',
                    `      - uses: ${PINNED_CHECKOUT}`,
                    '        with:',
                    '          persist-credentials: false',
                    '      - run: |2',
                    `          echo "${expr}"`,
                    '',
                ].join('\n'));
            })),
        ]);

        assertEqual(eventRunRes.ok, false, 'Gate 3 must reject github.event.* in single-line run:');
        assert(eventRunRes.stdout.includes('Unsafe expression interpolation in run: block'));

        assertEqual(inputsRunRes.ok, false, 'Gate 3 must reject inputs.* in multi-line run: |');
        assert(inputsRunRes.stdout.includes('Unsafe expression interpolation in run: block'));

        assertEqual(writeAllRes.ok, false, 'Gate 3 must reject permissions: write-all');
        assert(writeAllRes.stdout.includes('permissions: write-all'));

        assertEqual(missingPersistRes.ok, false, 'Gate 3 must reject missing persist-credentials: false in read-only workflow');
        assert(missingPersistRes.stdout.includes('Missing persist-credentials: false'));

        assertEqual(writePushRes.ok, true, `Gate 3 must allow contents: write checkout and env: passing: ${writePushRes.stdout}`);

        assertEqual(headRefSingleRes.ok, false, 'Gate 3 must reject github.head_ref in single-line run:');
        assert(headRefSingleRes.stdout.includes('Unsafe expression interpolation in run: block'));

        assertEqual(headRefMultiRes.ok, false, 'Gate 3 must reject github.head_ref in multi-line run: |');
        assert(headRefMultiRes.stdout.includes('Unsafe expression interpolation in run: block'));

        assertEqual(unpinnedDockerRes.ok, false, 'Gate 3 must reject unpinned docker:// uses:');
        assert(unpinnedDockerRes.stdout.includes('Unpinned Docker action'));

        assertEqual(pinnedDockerRes.ok, true, `Gate 3 must accept sha256-pinned docker:// uses: ${pinnedDockerRes.stdout}`);

        for (let i = 0; i < exprCases.length; i++) {
            const expr = exprCases[i];
            const badExprRes = badExprResults[i];
            assertEqual(badExprRes.ok, false, `Gate 3 must reject ${expr} in run: |2 block`);
            assert(badExprRes.stdout.includes('Unsafe expression interpolation in run: block'));
        }
    });

    test('check.sh --strict fails loudly when required tools (including node for OPSEC) are missing', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-check-strict-XXXXXX');
        const emptyBin = GLib.build_filenamev([tmpRoot, 'empty-bin']);
        try {
            const checkContent = readRepoFile('scripts', 'check.sh');
            const tmpCheck = GLib.build_filenamev([tmpRoot, 'scripts', 'check.sh']);
            writeFile(tmpCheck, checkContent, true);
            GLib.mkdir_with_parents(emptyBin, 0o700);

            // Symlink only essential POSIX utilities (no node, no shellcheck, no gjs, no glib-compile-schemas)
            for (const cmd of ['bash', 'dirname', 'find', 'sort', 'grep', 'sed', 'awk', 'cat', 'mktemp', 'rm', 'basename']) {
                const found = GLib.find_program_in_path(cmd);
                if (found)
                    Gio.File.new_for_path(GLib.build_filenamev([emptyBin, cmd])).make_symbolic_link(found, null);
            }

            const strictRes = await execCommand([
                '/usr/bin/env',
                `PATH=${emptyBin}`,
                tmpCheck,
                '--strict',
            ]);
            assertEqual(strictRes.ok, false, 'check.sh --strict must fail when required tools are missing');
            assert(
                strictRes.stdout.includes('Required tool missing in --strict mode: node'),
                `Expected missing node error in --strict mode, got:\n${strictRes.stdout}`
            );
            assert(
                strictRes.stdout.includes('[ERROR] Skipping repo-wide OPSEC scan (node is not installed).'),
                `Expected OPSEC scan error when node is missing in --strict mode, got:\n${strictRes.stdout}`
            );
            assert(
                strictRes.stdout.includes('Required tool missing in --strict mode: shellcheck'),
                `Expected missing shellcheck error in --strict mode, got:\n${strictRes.stdout}`
            );
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('Gate 2 enforces secret scanning with zero file exclusions (including scanner scripts)', async () => {
        const fakeToken = `${'ghp_'}${'a'.repeat(24)}`;
        const leakedInScannerRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'scripts', 'check-docs.mjs']),
                `// Synthetic secret in previously excluded scanner file\nconst leaked = '${fakeToken}';\nvoid leaked;\n`
            );
        });
        assertEqual(leakedInScannerRes.ok, false, 'Gate 2 must catch real secrets even inside excluded scanner scripts');
        assert(
            leakedInScannerRes.stdout.includes('Repo OPSEC violation (GitHub token)'),
            `Expected Gate 2 secret violation, got:\n${leakedInScannerRes.stdout}`
        );
    });

    test('all shell scripts and Makefile python3 invocations include isolated mode flag -I and local-only site bind', () => {
        const collectShellFiles = (dirPath, out) => {
            const dir = Gio.File.new_for_path(dirPath);
            if (!dir.query_exists(null))
                return;
            const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let child;
            try {
                while ((child = enumerator.next_file(null)) !== null) {
                    const name = child.get_name();
                    const fullPath = GLib.build_filenamev([dirPath, name]);
                    if (child.get_file_type() === Gio.FileType.DIRECTORY)
                        collectShellFiles(fullPath, out);
                    else if (name.endsWith('.sh'))
                        out.push(fullPath);
                }
            } finally {
                enumerator.close(null);
            }
        };

        const targets = [];
        collectShellFiles(GLib.build_filenamev([ROOT_DIR, 'scripts']), targets);
        collectShellFiles(GLib.build_filenamev([ROOT_DIR, 'extensions']), targets);
        const preCommitPath = GLib.build_filenamev([ROOT_DIR, '.githooks', 'pre-commit']);
        if (Gio.File.new_for_path(preCommitPath).query_exists(null))
            targets.push(preCommitPath);
        targets.push(GLib.build_filenamev([ROOT_DIR, 'Makefile']));

        assert(targets.length > 0, 'Expected shell scripts and Makefile to scan');
        for (const filePath of targets) {
            const rel = filePath.startsWith(`${ROOT_DIR}/`) ? filePath.slice(ROOT_DIR.length + 1) : filePath;
            const [, bytes] = Gio.File.new_for_path(filePath).load_contents(null);
            const content = new TextDecoder('utf-8').decode(bytes);
            assert(
                !/\bpython3?[ \t]+-[cm]\b/.test(content),
                `${rel} must not invoke unisolated 'python3 -c/-m' (use 'python3 -I -c/-m')`
            );
            const pyCalls = content.match(/\bpython3?(?:[ \t]+-[A-Za-z0-9-]+)*[ \t]+-[cm]\b/g) || [];
            for (const call of pyCalls) {
                assert(
                    /(?:^|[ \t])-[A-Za-z]*I\b/.test(call),
                    `${rel} python invocation missing -I flag: ${call}`
                );
            }
        }

        const makefileSrc = readRepoFile('Makefile');
        assert(
            /site:\n\t@python3 -I -m http\.server 8080 --bind 127\.0\.0\.1 --directory "\$\(ROOT_DIR\)\/docs"/.test(makefileSrc),
            'Makefile site target must invoke python3 -I -m http.server 8080 --bind 127.0.0.1'
        );
    });

    test('Gate 4 rejects /bin/sh, /bin/bash, dash, and zsh with -c in string and argv forms', async () => {
        const badSnippets = [
            "export const a = '/bin/sh -c whoami';\n",
            "export const b = '/bin/bash -c id';\n",
            "export const c = 'dash -c true';\n",
            "export const d = 'zsh -c ls';\n",
            "export const e = ['/bin/sh', '-c', 'echo hi'];\n",
            "export const f = ['/bin/bash', '-c', 'echo hi'];\n",
            "export const g = ['dash', '-c', 'echo hi'];\n",
            "export const h = ['zsh', '-c', 'echo hi'];\n",
            "export const i = 'bash -lc whoami';\n",
            "export const j = 'sh -e -c id';\n",
            "export const k = ['bash', '-lc', 'echo hi'];\n",
            "export const l = ['sh', '-e', '-c', 'echo hi'];\n",
            "export const m = GLib.spawn_command_line_async('echo hi');\n",
        ];

        const results = await runConcurrently([
            ...badSnippets.map(snippet => () => runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, 'shared', 'sample.js']), snippet);
            })),
            () => runCheckInSandbox(root => {
                writeFile(
                    GLib.build_filenamev([root, 'shared', 'benign.js']),
                    "// Comment mentioning /bin/sh -c is ignored\nexport const msg = 'refresh -c safe';\n"
                );
            }),
        ]);

        for (let i = 0; i < badSnippets.length; i++) {
            const snippet = badSnippets[i];
            const res = results[i];
            assertEqual(res.ok, false, `Gate 4 must reject: ${snippet.trim()}`);
            assert(
                res.stdout.includes('Shell subprocess invocation'),
                `Expected Gate 4 error for "${snippet.trim()}", got:\n${res.stdout}`
            );
        }

        const benignRes = results[badSnippets.length];
        assertEqual(benignRes.ok, true, `Gate 4 must not false-positive on comments or benign strings: ${benignRes.stdout}`);
    });

    test('Gate 1 allowlists gi://Soup?version=3.0 only in extensions/island/services/artLoader.js', async () => {
        const allowedRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'extensions', 'island', 'services', 'artLoader.js']),
                "export function loadSoup() { return import('gi://Soup?version=3.0'); }\n"
            );
        });
        assertEqual(allowedRes.ok, true, `Gate 1 must allow gi://Soup?version=3.0 in artLoader.js: ${allowedRes.stdout}`);

        const wrongVersionRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'extensions', 'island', 'services', 'artLoader.js']),
                "export function loadSoup() { return import('gi://Soup?version=2.4'); }\n"
            );
        });
        assertEqual(wrongVersionRes.ok, false, 'Gate 1 must reject non-3.0 Soup import in artLoader.js');
        assert(wrongVersionRes.stdout.includes('Unallowlisted Soup import'));

        const otherFileRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'extensions', 'clip', 'services', 'bad.js']),
                "export function loadSoup() { return import('gi://Soup?version=3.0'); }\n"
            );
        });
        assertEqual(otherFileRes.ok, false, 'Gate 1 must reject gi://Soup?version=3.0 outside artLoader.js');
        assert(otherFileRes.stdout.includes('Unintended network API'));
    });

    test('check.sh traverses nested subdirectories for .sh/.mjs and validates nested .py syntax via python3 -I -m py_compile without polluting __pycache__', async () => {
        const badNestedSh = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'scripts', 'nested', 'deep', 'broken.sh']),
                '#!/usr/bin/env bash\nif [[ 1 -eq 1 ]]; then\n  echo "unclosed"\n'
            );
        });
        assertEqual(badNestedSh.ok, false, 'check.sh must catch bash syntax errors in nested subdirectories');
        assert(
            badNestedSh.stdout.includes('Bash syntax error (scripts/nested/deep/broken.sh)'),
            `Expected nested bash syntax error, got:\n${badNestedSh.stdout}`
        );

        const badNestedMjs = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'scripts', 'nested', 'deep', 'broken.mjs']),
                'export const x = (\n'
            );
        });
        assertEqual(badNestedMjs.ok, false, 'check.sh must catch ESM syntax errors in nested scripts/**/*.mjs');
        assert(
            badNestedMjs.stdout.includes('JavaScript ESM syntax error (scripts/nested/deep/broken.mjs)'),
            `Expected nested .mjs syntax error, got:\n${badNestedMjs.stdout}`
        );

        const badPyRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'extensions', 'demo', 'helpers', 'deep', 'broken.py']),
                'def broken(:\n    pass\n'
            );
        });
        assertEqual(badPyRes.ok, false, 'check.sh must catch Python syntax errors in nested helper scripts');
        assert(
            badPyRes.stdout.includes('Python syntax error (extensions/demo/helpers/deep/broken.py)'),
            `Expected Python syntax error, got:\n${badPyRes.stdout}`
        );

        // Valid Python helper passes and does not leave __pycache__ in the sandbox
        const tmpRoot = GLib.dir_make_tmp('nomon-check-py-clean-XXXXXX');
        try {
            writeFile(GLib.build_filenamev([tmpRoot, 'scripts', 'check.sh']), readRepoFile('scripts', 'check.sh'), true);
            writeFile(
                GLib.build_filenamev([tmpRoot, 'extensions', 'demo', 'helpers', 'ok.py']),
                'def ok(value):\n    return value + 1\n'
            );
            const okPyRes = await execCommand([GLib.build_filenamev([tmpRoot, 'scripts', 'check.sh'])]);
            assertEqual(okPyRes.ok, true, `Expected valid Python helper to pass check.sh: ${okPyRes.stdout}`);
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([tmpRoot, 'extensions', 'demo', 'helpers', '__pycache__'])).query_exists(null),
                false,
                'check.sh py_compile check must not leave __pycache__ inside the repository'
            );
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('scripts/dev.sh avoids enabling uninstalled/experimental extensions and visual-scenario.sh waits for coexistence discovery with Touchpad wiring', () => {
        const devSrc = readRepoFile('scripts', 'dev.sh');
        assert(
            devSrc.includes('NOMON_INSTALL_DIR="" XDG_DATA_HOME="$DEV_XDG_DATA_HOME"'),
            'scripts/dev.sh must isolate NOMON_INSTALL_DIR when invoking build.sh --install'
        );
        assert(
            devSrc.includes('nomon_discover_extension_slugs "$ROOT_DIR/extensions" --core-only'),
            'scripts/dev.sh must discover core-only extensions by default to match build.sh --install'
        );
        assert(
            devSrc.includes('[[ -n "$uuid" && -d "$DEV_INSTALL_BASE/$uuid" ]]'),
            'scripts/dev.sh must only enable UUIDs that were actually installed in the isolated XDG_DATA_HOME'
        );

        const scenarioSrc = readRepoFile('scripts', 'visual-scenario.sh');
        assert(
            scenarioSrc.includes('wait_for_extensions_registered "${uuids[@]}"'),
            'run_coexistence_scenario must wait for all target extensions to be registered before enabling'
        );
        assert(
            scenarioSrc.includes('touchpad@nomon.local') && scenarioSrc.includes('coexistence_touchpad_ready'),
            'run_coexistence_scenario must include Touchpad coexistence verification'
        );
    });
});

describe('Docs Static Security Scanner (scripts/check-docs.mjs)', () => {
    const BASE_HTML = [
        '<!doctype html>',
        '<html lang="en">',
        '<head>',
        '  <meta charset="utf-8">',
        '  <meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'">',
        '  <meta name="referrer" content="no-referrer">',
        '  <link rel="stylesheet" href="./styles.css">',
        '</head>',
        '<body>',
        '  <p>GNOME Shell 50–51</p>',
        '  <a href="https://github.com/bedwen/nomon/releases" target="_blank" rel="noopener noreferrer">Releases</a>',
        '  <div id="app"></div>',
        '  <script type="module" src="./app.js"></script>',
        '</body>',
        '</html>',
        '',
    ].join('\n');

    async function runCheckDocs({html = BASE_HTML, js = '// Safe comment with // slashes\nconst el = document.getElementById(\'app\');\nvoid el;\n', css = '/* // safe comment */\nbody { color: #111; }\n'}) {
        const tmpRoot = GLib.dir_make_tmp('nomon-check-docs-XXXXXX');
        try {
            writeFile(GLib.build_filenamev([tmpRoot, 'docs', 'index.html']), html);
            writeFile(GLib.build_filenamev([tmpRoot, 'docs', 'app.js']), js);
            writeFile(GLib.build_filenamev([tmpRoot, 'docs', 'styles.css']), css);
            return await execCommand(['node', CHECK_DOCS_MJS, tmpRoot]);
        } finally {
            removeDirRecursive(tmpRoot);
        }
    }

    test('passes clean docs with JS comments and https:// links without false positives', async () => {
        const res = await runCheckDocs({});
        assertEqual(res.ok, true, `Expected clean docs to pass: ${res.stderr}`);
    });

    test('rejects innerHTML, insertAdjacentHTML, javascript: URLs, and protocol-relative // sources', async () => {
        const innerHtmlRes = await runCheckDocs({
            js: "const el = document.getElementById('app');\nel.innerHTML = '<b>x</b>';\n",
        });
        assertEqual(innerHtmlRes.ok, false, 'check-docs must reject innerHTML');
        assert(innerHtmlRes.stderr.includes('innerHTML'));

        const adjHtmlRes = await runCheckDocs({
            js: "const el = document.getElementById('app');\nel.insertAdjacentHTML('beforeend', '<b>x</b>');\n",
        });
        assertEqual(adjHtmlRes.ok, false, 'check-docs must reject insertAdjacentHTML');
        assert(adjHtmlRes.stderr.includes('insertAdjacentHTML'));

        const jsUrlHtmlRes = await runCheckDocs({
            html: BASE_HTML.replace('Releases</a>', 'Releases</a><a href="javascript:alert(1)">Bad</a>'),
        });
        assertEqual(jsUrlHtmlRes.ok, false, 'check-docs must reject javascript: URL in HTML');
        assert(jsUrlHtmlRes.stderr.includes('javascript:'));

        const jsUrlAppRes = await runCheckDocs({
            js: "const href = 'javascript:void(0)';\nvoid href;\n",
        });
        assertEqual(jsUrlAppRes.ok, false, 'check-docs must reject javascript: URL in app.js');
        assert(jsUrlAppRes.stderr.includes('javascript:'));

        const protoSrcRes = await runCheckDocs({
            html: BASE_HTML.replace('<script type="module" src="./app.js"></script>', '<script src="//cdn.example.com/x.js"></script>'),
        });
        assertEqual(protoSrcRes.ok, false, 'check-docs must reject protocol-relative src="//..."');
        assert(protoSrcRes.stderr.includes('protocol-relative'));

        const protoHrefRes = await runCheckDocs({
            html: BASE_HTML.replace('href="./styles.css"', 'href="//cdn.example.com/x.css"'),
        });
        assertEqual(protoHrefRes.ok, false, 'check-docs must reject protocol-relative href="//..."');
        assert(protoHrefRes.stderr.includes('protocol-relative'));

        const protoCssRes = await runCheckDocs({
            css: 'body { background: url(//cdn.example.com/bg.png); }\n',
        });
        assertEqual(protoCssRes.ok, false, 'check-docs must reject protocol-relative CSS url(//...)');
        assert(protoCssRes.stderr.includes('protocol-relative'));

        const protoFetchRes = await runCheckDocs({
            js: "fetch('//cdn.example.com/data.json');\n",
        });
        assertEqual(protoFetchRes.ok, false, 'check-docs must reject protocol-relative fetch(//...)');
        assert(protoFetchRes.stderr.includes('protocol-relative'));

        const unsafeInlineRes = await runCheckDocs({
            html: BASE_HTML.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
        });
        assertEqual(unsafeInlineRes.ok, false, "check-docs must reject 'unsafe-inline' in CSP");
        assert(unsafeInlineRes.stderr.includes('unsafe-inline'));

        const unsafeEvalRes = await runCheckDocs({
            html: BASE_HTML.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'"),
        });
        assertEqual(unsafeEvalRes.ok, false, "check-docs must reject 'unsafe-eval' in CSP");
        assert(unsafeEvalRes.stderr.includes('unsafe-eval'));

        const wildcardCspRes = await runCheckDocs({
            html: BASE_HTML.replace("default-src 'self'", 'default-src *'),
        });
        assertEqual(wildcardCspRes.ok, false, 'check-docs must reject wildcard * in CSP');
        assert(wildcardCspRes.stderr.includes('wildcard'));

        const outerHtmlRes = await runCheckDocs({
            js: "const el = document.getElementById('app');\nel.outerHTML = '<div>x</div>';\n",
        });
        assertEqual(outerHtmlRes.ok, false, 'check-docs must reject outerHTML');
        assert(outerHtmlRes.stderr.includes('outerHTML'));

        const srcdocRes = await runCheckDocs({
            js: "const f = document.createElement('iframe');\nf.srcdoc = '<p>x</p>';\n",
        });
        assertEqual(srcdocRes.ok, false, 'check-docs must reject srcdoc');
        assert(srcdocRes.stderr.includes('srcdoc'));

        const fragmentRes = await runCheckDocs({
            js: "const r = document.createRange();\nr.createContextualFragment('<b>x</b>');\n",
        });
        assertEqual(fragmentRes.ok, false, 'check-docs must reject createContextualFragment');
        assert(fragmentRes.stderr.includes('createContextualFragment'));
    });
});

describe('shared/async.js - Symlink-Safe File Helpers', () => {
    test('isRealDirectoryAsync, isSafeRegularFileAsync, setModeNoFollowAsync, readBytesFile, and deleteFileNoFollowAsync refuse symlinks', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-async-symlink-XXXXXX');
        try {
            const realSubdir = GLib.build_filenamev([tmpDir, 'real-dir']);
            const linkToDir = GLib.build_filenamev([tmpDir, 'link-dir']);
            const realFile = GLib.build_filenamev([tmpDir, 'real.txt']);
            const linkToFile = GLib.build_filenamev([tmpDir, 'link.txt']);

            GLib.mkdir_with_parents(realSubdir, 0o755);
            writeFile(realFile, 'hello-nomon');
            GLib.chmod(realFile, 0o644);
            Gio.File.new_for_path(linkToDir).make_symbolic_link(realSubdir, null);
            Gio.File.new_for_path(linkToFile).make_symbolic_link(realFile, null);

            // isRealDirectoryAsync
            assertEqual(await isRealDirectoryAsync(realSubdir), true);
            assertEqual(await isRealDirectoryAsync(linkToDir), false);
            assertEqual(await isRealDirectoryAsync(realFile), false);
            assertEqual(await isRealDirectoryAsync(GLib.build_filenamev([tmpDir, 'missing'])), false);

            // isSafeRegularFileAsync
            assertEqual(await isSafeRegularFileAsync(realFile, 64), true);
            assertEqual(await isSafeRegularFileAsync(realFile, 4), false);
            assertEqual(await isSafeRegularFileAsync(linkToFile, 64), false);
            assertEqual(await isSafeRegularFileAsync(realSubdir, 64), false);

            // setModeNoFollowAsync
            assertEqual(await setModeNoFollowAsync(realFile, 0o600), true);
            const modeInfo = Gio.File.new_for_path(realFile).query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(modeInfo.get_attribute_uint32('unix::mode') & 0o777, 0o600);
            await assertRejects(
                () => setModeNoFollowAsync(linkToFile, 0o644),
                /symbolic link/i,
                'setModeNoFollowAsync must reject symbolic links'
            );

            // readBytesFile with noFollowSymlinks: true
            const bytes = await readBytesFile(realFile, {noFollowSymlinks: true, maxBytes: 64});
            assertEqual(new TextDecoder('utf-8').decode(bytes), 'hello-nomon');
            await assertRejects(
                () => readBytesFile(linkToFile, {noFollowSymlinks: true, maxBytes: 64}),
                /symbolic link/i,
                'readBytesFile(noFollowSymlinks: true) must reject symbolic links'
            );

            // deleteFileNoFollowAsync
            assertEqual(await deleteFileNoFollowAsync(linkToFile), false);
            assertEqual(await deleteFileNoFollowAsync(realSubdir), false);
            assertEqual(Gio.File.new_for_path(realFile).query_exists(null), true, 'Target file must remain untouched when symlink deletion is refused');
            assertEqual(await deleteFileNoFollowAsync(realFile), true);
            assertEqual(Gio.File.new_for_path(realFile).query_exists(null), false);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });
});

describe('tests/harness.js - assertDeepEqual Edge Cases', () => {
    test('properly compares Date, RegExp, Error, TypedArrays, and DataView instances', () => {
        // Date
        assertDeepEqual(new Date(1700000000000), new Date(1700000000000));
        assertDeepEqual(new Date(NaN), new Date(NaN));
        assertThrows(() => assertDeepEqual(new Date(1000), new Date(2000)));
        assertThrows(() => assertDeepEqual(new Date(1000), {}));

        // RegExp
        assertDeepEqual(/abc/gi, /abc/gi);
        assertThrows(() => assertDeepEqual(/abc/g, /abc/i));
        assertThrows(() => assertDeepEqual(/abc/g, /def/g));
        assertThrows(() => assertDeepEqual(/abc/, {}));

        // Error
        assertDeepEqual(new Error('boom'), new Error('boom'));
        assertDeepEqual(new TypeError('bad'), new TypeError('bad'));
        assertThrows(() => assertDeepEqual(new Error('boom'), new Error('other')));
        assertThrows(() => assertDeepEqual(new Error('bad'), new TypeError('bad')));
        assertThrows(() => assertDeepEqual(new Error('boom'), {}));

        // TypedArrays & DataView
        assertDeepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]));
        assertDeepEqual(new Float64Array([NaN, 1.5]), new Float64Array([NaN, 1.5]));
        assertThrows(() => assertDeepEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])));
        assertThrows(() => assertDeepEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])));
        assertThrows(() => assertDeepEqual(new Uint8Array([1, 2]), new Int8Array([1, 2])));
        assertThrows(() => assertDeepEqual(new Uint8Array([1, 2]), {}));

        const dvA = new DataView(new Uint8Array([10, 20, 30]).buffer);
        const dvB = new DataView(new Uint8Array([10, 20, 30]).buffer);
        const dvC = new DataView(new Uint8Array([10, 20, 31]).buffer);
        assertDeepEqual(dvA, dvB);
        assertThrows(() => assertDeepEqual(dvA, dvC));
    });
});

describe('Pre-Commit Hook Staged Index Validation (.githooks/pre-commit)', () => {
    async function initTempGitRepo() {
        const tmpRepo = GLib.dir_make_tmp('nomon-precommit-test-XXXXXX');
        const hookDest = GLib.build_filenamev([tmpRepo, '.githooks', 'pre-commit']);
        writeFile(hookDest, readRepoFile('.githooks', 'pre-commit'), true);

        const initRes = await execCommand(['git', 'init'], {cwd: tmpRepo});
        assertEqual(initRes.ok, true, `git init failed: ${initRes.stderr}`);
        await execCommand(['git', 'config', 'user.name', 'Test User'], {cwd: tmpRepo});
        await execCommand(['git', 'config', 'user.email', 'test@example.invalid'], {cwd: tmpRepo});

        return {tmpRepo, hookDest};
    }

    test('blocks staged syntax error and synthetic secret even when working tree is clean', async () => {
        const {tmpRepo, hookDest} = await initTempGitRepo();
        try {
            const fakeToken = `${'ghp_'}${'a'.repeat(24)}`;
            const brokenFile = GLib.build_filenamev([tmpRepo, 'shared', 'stagedBad.js']);
            writeFile(brokenFile, `export const bad = (\n// ${fakeToken}\n`);

            const addRes = await execCommand(['git', 'add', '--', 'shared/stagedBad.js'], {cwd: tmpRepo});
            assertEqual(addRes.ok, true, `git add failed: ${addRes.stderr}`);

            // Overwrite working tree with completely clean content (unstaged)
            writeFile(brokenFile, 'export const clean = 1;\n');

            const hookRes = await execCommand([hookDest], {cwd: tmpRepo});
            assertEqual(hookRes.ok, false, 'pre-commit must fail when staged blob has syntax error and secret');
            const combined = `${hookRes.stdout}\n${hookRes.stderr}`;
            assert(
                combined.includes('shared/stagedBad.js'),
                `Expected repo-relative path in pre-commit output, got:\n${combined}`
            );
            assert(
                combined.includes('OPSEC violation (GitHub token)'),
                `Expected synthetic secret detection on staged blob, got:\n${combined}`
            );
        } finally {
            removeDirRecursive(tmpRepo);
        }
    });

    test('passes clean staged file even when working tree has unstaged syntax error and synthetic secret', async () => {
        const {tmpRepo, hookDest} = await initTempGitRepo();
        try {
            const fakeToken = `${'ghp_'}${'b'.repeat(24)}`;
            const cleanFile = GLib.build_filenamev([tmpRepo, 'shared', 'stagedClean.js']);
            writeFile(cleanFile, 'export const ok = 42;\n');

            const addRes = await execCommand(['git', 'add', '--', 'shared/stagedClean.js'], {cwd: tmpRepo});
            assertEqual(addRes.ok, true, `git add failed: ${addRes.stderr}`);

            // Corrupt working tree with unstaged syntax error and secret
            writeFile(cleanFile, `export const broken = (\nconst leaked = '${fakeToken}';\n`);

            const hookRes = await execCommand([hookDest], {cwd: tmpRepo});
            assertEqual(
                hookRes.ok,
                true,
                `pre-commit must pass when staged blob is clean despite dirty working tree:\n${hookRes.stdout}\n${hookRes.stderr}`
            );
        } finally {
            removeDirRecursive(tmpRepo);
        }
    });

    test('handles staged filenames with spaces and preserves excludedOpsec relative path matching', async () => {
        const {tmpRepo, hookDest} = await initTempGitRepo();
        try {
            // 1. Spaced filename with clean staged shell script passes even if working tree is broken
            const spacedRel = 'scripts/helper with spaces.sh';
            const spacedPath = GLib.build_filenamev([tmpRepo, spacedRel]);
            writeFile(spacedPath, '#!/usr/bin/env bash\nset -euo pipefail\necho "ok"\n', true);

            // 2. excludedOpsec path containing a dynamically built internal session-id token
            const sessionMarker = `${'jm99'}-${'abcdef12'}`;
            const excludedRel = 'scripts/check-docs.mjs';
            const excludedPath = GLib.build_filenamev([tmpRepo, excludedRel]);
            writeFile(excludedPath, `export const note = '${sessionMarker}';\n`);

            const addRes = await execCommand(['git', 'add', '--', spacedRel, excludedRel], {cwd: tmpRepo});
            assertEqual(addRes.ok, true, `git add failed: ${addRes.stderr}`);

            // Break spaced file in working tree only
            writeFile(spacedPath, '#!/usr/bin/env bash\nif [[ 1 -eq 1 ]]; then\n', true);

            const passRes = await execCommand([hookDest], {cwd: tmpRepo});
            assertEqual(
                passRes.ok,
                true,
                `Expected spaced clean staged script and excludedOpsec file to pass:\n${passRes.stdout}\n${passRes.stderr}`
            );

            // 3. Staging the broken spaced script must now be blocked and report its relative path
            const addBrokenRes = await execCommand(['git', 'add', '--', spacedRel], {cwd: tmpRepo});
            assertEqual(addBrokenRes.ok, true);

            const failRes = await execCommand([hookDest], {cwd: tmpRepo});
            assertEqual(failRes.ok, false, 'Expected broken staged spaced shell script to be rejected');
            const combined = `${failRes.stdout}\n${failRes.stderr}`;
            assert(
                combined.includes(spacedRel),
                `Expected spaced relative filename in pre-commit error output, got:\n${combined}`
            );
        } finally {
            removeDirRecursive(tmpRepo);
        }
    });
});
