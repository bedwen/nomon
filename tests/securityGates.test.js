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

import {execCommand} from '../shared/async.js';
import {assert, assertEqual, describe, test} from './harness.js';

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

        const filePrefsSrc = readRepoFile('extensions', 'file', 'prefs.js');
        assert(
            /const\s+row\s*=\s*new\s+Adw\.ActionRow\(\{\s*use_markup:\s*false,\s*\}\);\s*row\.set_title\(item\.label\);\s*row\.set_subtitle\(item\.summary\);/.test(filePrefsSrc),
            'extensions/file/prefs.js CLI tool rows must set use_markup: false before applying dynamic title/subtitle'
        );
        assert(
            filePrefsSrc.includes('GLib.markup_escape_text(getNautilusScriptPath(), -1)'),
            'extensions/file/prefs.js must escape getNautilusScriptPath() with GLib.markup_escape_text before interpolating into Adw.PreferencesGroup description'
        );

        const insetPrefsSrc = readRepoFile('extensions', 'inset', 'prefs.js');
        assert(
            /_addShortcutRow\([^)]*\)\s*\{\s*const\s+row\s*=\s*new\s+Adw\.ActionRow\(\{[\s\S]*?use_markup:\s*false/.test(insetPrefsSrc),
            'extensions/inset/prefs.js _addShortcutRow must set use_markup: false'
        );

        const touchpadPrefsSrc = readRepoFile('extensions', 'touchpad', 'prefs.js');
        assert(
            /const\s+liveTestRow\s*=\s*new\s+Adw\.SwitchRow\(\{[\s\S]*?use_markup:\s*false/.test(touchpadPrefsSrc),
            'extensions/touchpad/prefs.js liveTestRow must set use_markup: false'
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

    test('Gate 3 rejects github.event.*/inputs.* in run:, permissions: write-all, and missing persist-credentials in read-only workflows', async () => {
        // 1. github.event.* interpolation in single-line run:
        const eventRunRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(eventRunRes.ok, false, 'Gate 3 must reject github.event.* in single-line run:');
        assert(eventRunRes.stdout.includes('Unsafe expression interpolation in run: block'));

        // 2. inputs.* interpolation in multi-line run: | after a blank line
        const inputsRunRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(inputsRunRes.ok, false, 'Gate 3 must reject inputs.* in multi-line run: |');
        assert(inputsRunRes.stdout.includes('Unsafe expression interpolation in run: block'));

        // 3. permissions: write-all
        const writeAllRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(writeAllRes.ok, false, 'Gate 3 must reject permissions: write-all');
        assert(writeAllRes.stdout.includes('permissions: write-all'));

        // 4. Missing persist-credentials: false in read-only workflow
        const missingPersistRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(missingPersistRes.ok, false, 'Gate 3 must reject missing persist-credentials: false in read-only workflow');
        assert(missingPersistRes.stdout.includes('Missing persist-credentials: false'));

        // 5. Write workflow (contents: write) omitting persist-credentials: false is allowed (like updates-changelog.yml)
        const writePushRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(writePushRes.ok, true, `Gate 3 must allow contents: write checkout and env: passing: ${writePushRes.stdout}`);

        // 6. github.head_ref interpolation in single-line and multi-line run: blocks
        const headRefSingleRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(headRefSingleRes.ok, false, 'Gate 3 must reject github.head_ref in single-line run:');
        assert(headRefSingleRes.stdout.includes('Unsafe expression interpolation in run: block'));

        const headRefMultiRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(headRefMultiRes.ok, false, 'Gate 3 must reject github.head_ref in multi-line run: |');
        assert(headRefMultiRes.stdout.includes('Unsafe expression interpolation in run: block'));

        // 7. Unpinned docker:// action rejected, sha256-pinned docker:// action accepted
        const unpinnedDockerRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(unpinnedDockerRes.ok, false, 'Gate 3 must reject unpinned docker:// uses:');
        assert(unpinnedDockerRes.stdout.includes('Unpinned Docker action'));

        const pinnedDockerRes = await runCheckInSandbox(root => {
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
        });
        assertEqual(pinnedDockerRes.ok, true, `Gate 3 must accept sha256-pinned docker:// uses: ${pinnedDockerRes.stdout}`);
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

    test('all scripts/*.sh python3 -c invocations include isolated mode flag -I', () => {
        const scriptsDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'scripts']));
        const enumerator = scriptsDir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let checked = 0;
        let child;
        try {
            while ((child = enumerator.next_file(null)) !== null) {
                const name = child.get_name();
                if (!name.endsWith('.sh'))
                    continue;
                checked += 1;
                const content = readRepoFile('scripts', name);
                assert(
                    !/\bpython3[ \t]+-c\b/.test(content),
                    `scripts/${name} must not invoke unisolated 'python3 -c' (use 'python3 -I -c')`
                );
                const pyCalls = content.match(/\bpython3(?:[ \t]+-[A-Za-z0-9-]+)*[ \t]+-c\b/g) || [];
                for (const call of pyCalls) {
                    assert(
                        /(?:^|[ \t])-[A-Za-z]*I\b/.test(call),
                        `scripts/${name} python3 invocation missing -I flag: ${call}`
                    );
                }
            }
        } finally {
            enumerator.close(null);
        }
        assert(checked > 0, 'Expected at least one scripts/*.sh file');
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

        for (const snippet of badSnippets) {
            const res = await runCheckInSandbox(root => {
                writeFile(GLib.build_filenamev([root, 'shared', 'sample.js']), snippet);
            });
            assertEqual(res.ok, false, `Gate 4 must reject: ${snippet.trim()}`);
            assert(
                res.stdout.includes('Shell subprocess invocation'),
                `Expected Gate 4 error for "${snippet.trim()}", got:\n${res.stdout}`
            );
        }

        const benignRes = await runCheckInSandbox(root => {
            writeFile(
                GLib.build_filenamev([root, 'shared', 'benign.js']),
                "// Comment mentioning /bin/sh -c is ignored\nexport const msg = 'refresh -c safe';\n"
            );
        });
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
