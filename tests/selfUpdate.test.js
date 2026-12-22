/**
 * tests/selfUpdate.test.js
 *
 * Unit tests for Nomon Manager's manual-only self-update workflow:
 * - Pure parsing, classification, command builders, and banner view models
 * - SelfUpdateService async pre-flight, fetch, fast-forward pull, and reinstall orchestration
 * - NomonManagerApp offline-by-default guarantee, concurrency locking, shutdown cancellation,
 *   and persistent post-update reload warning
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    runSuites,
    test,
} from './harness.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    UPDATE_STATUS,
    buildGitBranchArgs,
    buildGitCheckRepoArgs,
    buildGitFetchArgs,
    buildGitLogSummaryArgs,
    buildGitPullArgs,
    buildGitRemoteUrlArgs,
    buildGitRevListArgs,
    buildGitStatusArgs,
    buildGitUpstreamArgs,
    buildInstallExtensionsArgs,
    buildInstallFocusAppArgs,
    classifyGitError,
    classifyUpdateComparison,
    extractConciseErrorLine,
    formatCommitSummaryTooltip,
    formatUpdateBannerState,
    parseAheadBehindCounts,
    parseCommitSummaries,
    parsePorcelainStatus,
    parseUpstreamRef,
} from '../tools/manager/logic/selfUpdateModel.js';
import {SelfUpdateService} from '../tools/manager/services/selfUpdateService.js';
import {NomonManagerApp} from '../tools/manager.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';

function createMockExecSequence(handlers) {
    const calls = [];
    const exec = async (argv, options) => {
        calls.push({argv, options});
        for (const entry of handlers) {
            if (entry.match(argv))
                return typeof entry.reply === 'function' ? entry.reply(argv, options) : entry.reply;
        }
        throw new Error(`Unexpected command in test: ${argv.join(' ')}`);
    };
    return {exec, calls};
}

function createMockUpdateWindow() {
    const toasts = [];
    const bannerStates = [];
    const busyStates = [];
    const reloadStates = [];
    const errorDialogs = [];
    const loadingEvents = [];

    return {
        toasts,
        bannerStates,
        busyStates,
        reloadStates,
        errorDialogs,
        loadingEvents,
        showToast(message, timeout = 3) {
            toasts.push({message, timeout});
        },
        setConnectionBanner() {},
        setUserExtensionsBanner() {},
        setTogglePending() {},
        renderState() {},
        setUpdateBannerState(state) {
            bannerStates.push(state);
        },
        setUpdateBusy(busy) {
            busyStates.push(busy);
        },
        setReloadRequiredBanner(revealed) {
            reloadStates.push(revealed);
        },
        showUpdateErrorDialog(heading, body, details) {
            errorDialogs.push({heading, body, details});
        },
        async withActionLoading(actionKey, fn, loadingLabel = null) {
            loadingEvents.push({actionKey, loadingLabel, phase: 'start'});
            try {
                return await fn();
            } finally {
                loadingEvents.push({actionKey, loadingLabel, phase: 'end'});
            }
        },
    };
}

describe('Nomon Manager Self-Update - Pure Logic & Argument Builders', () => {
    test('command argument builders construct safe non-interactive Git and install commands', () => {
        assertDeepEqual(buildGitCheckRepoArgs(), ['git', 'rev-parse', '--is-inside-work-tree']);
        assertDeepEqual(buildGitStatusArgs(), ['git', 'status', '--porcelain']);
        assertDeepEqual(buildGitBranchArgs(), ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD']);
        assertDeepEqual(
            buildGitUpstreamArgs(),
            ['git', 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']
        );
        assertDeepEqual(buildGitRemoteUrlArgs('origin'), ['git', 'remote', 'get-url', 'origin']);
        assertDeepEqual(
            buildGitFetchArgs('origin'),
            ['git', '-c', 'credential.interactive=never', 'fetch', '--quiet', 'origin']
        );
        assertDeepEqual(
            buildGitRevListArgs('origin/main'),
            ['git', 'rev-list', '--left-right', '--count', 'HEAD...origin/main']
        );
        assertDeepEqual(
            buildGitLogSummaryArgs('origin/main', 5),
            ['git', 'log', '--oneline', '-n', '5', 'HEAD..origin/main']
        );
        assertDeepEqual(
            buildGitPullArgs({hasConfiguredUpstream: true}),
            ['git', '-c', 'credential.interactive=never', 'pull', '--ff-only']
        );
        assertDeepEqual(
            buildGitPullArgs({remote: 'origin', branch: 'main', hasConfiguredUpstream: false}),
            ['git', '-c', 'credential.interactive=never', 'pull', '--ff-only', 'origin', 'main']
        );
        assertDeepEqual(
            buildInstallExtensionsArgs('/opt/nomon/'),
            ['/opt/nomon/scripts/build.sh', '--install']
        );
        assertDeepEqual(
            buildInstallFocusAppArgs('/opt/nomon'),
            ['/opt/nomon/scripts/install-focus-app.sh', '--install']
        );
    });

    test('parsePorcelainStatus() preserves leading status columns and detects dirty worktrees', () => {
        assertDeepEqual(parsePorcelainStatus(''), {isDirty: false, count: 0, entries: []});
        assertDeepEqual(parsePorcelainStatus('\n  \n'), {isDirty: false, count: 0, entries: []});
        assertDeepEqual(parsePorcelainStatus(null), {isDirty: false, count: 0, entries: []});

        const parsed = parsePorcelainStatus(' M tools/manager.js\nA  new-file.js\n?? untracked.txt\r\n');
        assertEqual(parsed.isDirty, true);
        assertEqual(parsed.count, 3);
        assertDeepEqual(parsed.entries[0], {
            status: ' M',
            path: 'tools/manager.js',
            raw: ' M tools/manager.js',
        });
        assertDeepEqual(parsed.entries[1], {
            status: 'A ',
            path: 'new-file.js',
            raw: 'A  new-file.js',
        });
        assertDeepEqual(parsed.entries[2], {
            status: '??',
            path: 'untracked.txt',
            raw: '?? untracked.txt',
        });
    });

    test('parseUpstreamRef() splits remote and nested branch names cleanly', () => {
        assertDeepEqual(parseUpstreamRef('origin/main\n'), {
            upstreamRef: 'origin/main',
            remote: 'origin',
            remoteBranch: 'main',
        });
        assertDeepEqual(parseUpstreamRef('upstream/release/v2.0'), {
            upstreamRef: 'upstream/release/v2.0',
            remote: 'upstream',
            remoteBranch: 'release/v2.0',
        });
        assertEqual(parseUpstreamRef('main'), null);
        assertEqual(parseUpstreamRef('origin/'), null);
        assertEqual(parseUpstreamRef('/main'), null);
        assertEqual(parseUpstreamRef(''), null);
        assertEqual(parseUpstreamRef(null), null);
    });

    test('parseAheadBehindCounts() parses tab/space separated counts and rejects malformed output', () => {
        assertDeepEqual(parseAheadBehindCounts('0\t0\n'), {ahead: 0, behind: 0});
        assertDeepEqual(parseAheadBehindCounts('0\t4'), {ahead: 0, behind: 4});
        assertDeepEqual(parseAheadBehindCounts('2 5\n'), {ahead: 2, behind: 5});
        assertEqual(parseAheadBehindCounts(''), null);
        assertEqual(parseAheadBehindCounts('abc\tdef'), null);
        assertEqual(parseAheadBehindCounts('1\t2\t3'), null);
    });

    test('parseCommitSummaries() parses git log --oneline output cleanly', () => {
        assertDeepEqual(parseCommitSummaries(''), []);
        const commits = parseCommitSummaries('abc1234 Add self-update\ndef5678 Fix typo\n9999999\n');
        assertDeepEqual(commits, [
            {hash: 'abc1234', subject: 'Add self-update', raw: 'abc1234 Add self-update'},
            {hash: 'def5678', subject: 'Fix typo', raw: 'def5678 Fix typo'},
            {hash: '9999999', subject: '', raw: '9999999'},
        ]);
    });

    test('classifyUpdateComparison() classifies up-to-date, ahead, update-available, and diverged states', () => {
        const upToDate = classifyUpdateComparison({
            branch: 'main',
            upstreamRef: 'origin/main',
            ahead: 0,
            behind: 0,
        });
        assertEqual(upToDate.status, UPDATE_STATUS.UP_TO_DATE);
        assertEqual(upToDate.canUpdate, false);
        assert(upToDate.toastMessage.includes('up to date'));

        const ahead = classifyUpdateComparison({
            branch: 'main',
            upstreamRef: 'origin/main',
            ahead: 1,
            behind: 0,
        });
        assertEqual(ahead.status, UPDATE_STATUS.AHEAD);
        assertEqual(ahead.canUpdate, false);
        assert(ahead.title.includes('1 commit ahead'));

        const oneUpdate = classifyUpdateComparison({
            branch: 'main',
            upstreamRef: 'origin/main',
            ahead: 0,
            behind: 1,
            commits: [{hash: 'a1b2c3d', subject: 'Polish UI', raw: 'a1b2c3d Polish UI'}],
        });
        assertEqual(oneUpdate.status, UPDATE_STATUS.UPDATE_AVAILABLE);
        assertEqual(oneUpdate.canUpdate, true);
        assert(oneUpdate.title.includes('1 Nomon update available'));

        const multiUpdate = classifyUpdateComparison({
            branch: 'main',
            upstreamRef: 'origin/main',
            ahead: 0,
            behind: 3,
        });
        assertEqual(multiUpdate.status, UPDATE_STATUS.UPDATE_AVAILABLE);
        assertEqual(multiUpdate.canUpdate, true);
        assert(multiUpdate.title.includes('3 Nomon updates available'));

        const diverged = classifyUpdateComparison({
            branch: 'main',
            upstreamRef: 'origin/main',
            ahead: 2,
            behind: 4,
        });
        assertEqual(diverged.status, UPDATE_STATUS.DIVERGED);
        assertEqual(diverged.canUpdate, false);
        assert(diverged.detail.includes('Fast-forward update is not possible'));
    });

    test('classifyGitError() and extractConciseErrorLine() produce clear user-facing English messages', () => {
        assertEqual(extractConciseErrorLine('\nfatal: bad ref\nmore details'), 'fatal: bad ref');
        assert(
            classifyGitError('fatal: not a git repository (or any of the parent directories): .git')
                .includes('not a Git repository')
        );
        assert(
            classifyGitError('fatal: unable to access https://example.com/: Could not resolve host: example.com', {stage: 'fetch'})
                .includes('network connection')
        );
        assert(
            classifyGitError('fatal: Authentication failed for repo', {stage: 'fetch'})
                .includes('authentication failed')
        );
        assert(
            classifyGitError('fatal: Not possible to fast-forward, aborting.', {stage: 'pull'})
                .includes('diverged')
        );
    });

    test('formatCommitSummaryTooltip() and formatUpdateBannerState() format banner state accurately', () => {
        assertEqual(formatCommitSummaryTooltip([], 0), null);
        const tooltip = formatCommitSummaryTooltip(
            [{hash: '1111111', subject: 'First fix', raw: '1111111 First fix'}],
            3
        );
        assert(tooltip.includes('Incoming commits:'));
        assert(tooltip.includes('1111111 First fix'));
        assert(tooltip.includes('2 more commits'));

        assertEqual(formatUpdateBannerState(null).revealed, false);
        assertEqual(formatUpdateBannerState({status: UPDATE_STATUS.UP_TO_DATE}).revealed, false);
        assertEqual(formatUpdateBannerState({status: UPDATE_STATUS.AHEAD}).revealed, false);

        const availBanner = formatUpdateBannerState({
            status: UPDATE_STATUS.UPDATE_AVAILABLE,
            canUpdate: true,
            behind: 2,
            title: '2 Nomon updates available on main.',
            commits: [{hash: 'abc1234', subject: 'Update feature', raw: 'abc1234 Update feature'}],
        });
        assertEqual(availBanner.revealed, true);
        assertEqual(availBanner.canApply, true);
        assertEqual(availBanner.buttonLabel, 'Update Now');
        assert(availBanner.tooltip.includes('abc1234 Update feature'));

        const dirtyBanner = formatUpdateBannerState({
            status: UPDATE_STATUS.DIRTY_WORKTREE,
            canUpdate: false,
            title: 'Local uncommitted changes detected (2 changes).',
            detail: 'Commit or stash your local changes before updating Nomon.',
        });
        assertEqual(dirtyBanner.revealed, true);
        assertEqual(dirtyBanner.canApply, false);
        assertEqual(dirtyBanner.buttonLabel, '');
    });
});

describe('Nomon Manager Self-Update - SelfUpdateService Async Workflows', () => {
    test('checkForUpdates() handles non-git directories, missing git binary, dirty worktree, and detached HEAD', async () => {
        const emptyService = new SelfUpdateService({rootDir: ''});
        const emptyRes = await emptyService.checkForUpdates();
        assertEqual(emptyRes.status, UPDATE_STATUS.NOT_GIT_REPO);
        assertEqual(emptyRes.canUpdate, false);

        const noGitService = new SelfUpdateService({
            rootDir: '/tmp/nomon',
            exec: async () => {
                throw new Error('Failed to execute child process “git”');
            },
        });
        const noGitRes = await noGitService.checkForUpdates();
        assertEqual(noGitRes.status, UPDATE_STATUS.GIT_UNAVAILABLE);

        const nonGitMock = createMockExecSequence([
            {
                match: argv => argv[1] === 'rev-parse' && argv[2] === '--is-inside-work-tree',
                reply: {ok: false, exitStatus: 128, stdout: '', stderr: 'fatal: not a git repository'},
            },
        ]);
        const nonGitService = new SelfUpdateService({rootDir: '/tmp/not-git', exec: nonGitMock.exec});
        const nonGitRes = await nonGitService.checkForUpdates();
        assertEqual(nonGitRes.status, UPDATE_STATUS.NOT_GIT_REPO);
        assertEqual(nonGitMock.calls.length, 1);

        // Dirty worktree must stop BEFORE git fetch
        const dirtyMock = createMockExecSequence([
            {
                match: argv => argv[1] === 'rev-parse' && argv[2] === '--is-inside-work-tree',
                reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''},
            },
            {
                match: argv => argv[1] === 'status' && argv[2] === '--porcelain',
                reply: {ok: true, exitStatus: 0, stdout: ' M tools/manager.js\n?? draft.txt\n', stderr: ''},
            },
        ]);
        const dirtyService = new SelfUpdateService({rootDir: '/tmp/nomon', exec: dirtyMock.exec});
        const dirtyRes = await dirtyService.checkForUpdates();
        assertEqual(dirtyRes.status, UPDATE_STATUS.DIRTY_WORKTREE);
        assertEqual(dirtyRes.dirtyCount, 2);
        assertEqual(dirtyRes.canUpdate, false);
        assertEqual(dirtyMock.calls.length, 2);

        // Detached HEAD must stop BEFORE git fetch
        const detachedMock = createMockExecSequence([
            {
                match: argv => argv[1] === 'rev-parse' && argv[2] === '--is-inside-work-tree',
                reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''},
            },
            {
                match: argv => argv[1] === 'status',
                reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''},
            },
            {
                match: argv => argv[1] === 'symbolic-ref',
                reply: {ok: false, exitStatus: 1, stdout: '', stderr: ''},
            },
        ]);
        const detachedService = new SelfUpdateService({rootDir: '/tmp/nomon', exec: detachedMock.exec});
        const detachedRes = await detachedService.checkForUpdates();
        assertEqual(detachedRes.status, UPDATE_STATUS.DETACHED_HEAD);
        assertEqual(detachedMock.calls.length, 3);
    });

    test('checkForUpdates() handles missing upstream, origin fallback, fetch errors, and diverged branches', async () => {
        // Missing upstream and missing origin remote
        const noUpstreamMock = createMockExecSequence([
            {match: argv => argv[2] === '--is-inside-work-tree', reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''}},
            {match: argv => argv[1] === 'status', reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'symbolic-ref', reply: {ok: true, exitStatus: 0, stdout: 'feature\n', stderr: ''}},
            {match: argv => argv.includes('@{u}'), reply: {ok: false, exitStatus: 128, stdout: '', stderr: 'no upstream'}},
            {match: argv => argv[1] === 'remote' && argv[2] === 'get-url', reply: {ok: false, exitStatus: 2, stdout: '', stderr: 'No such remote'}},
        ]);
        const noUpstreamService = new SelfUpdateService({rootDir: '/tmp/nomon', exec: noUpstreamMock.exec});
        const noUpstreamRes = await noUpstreamService.checkForUpdates();
        assertEqual(noUpstreamRes.status, UPDATE_STATUS.NO_UPSTREAM);

        // Fallback to origin/<branch> when @{u} is unset
        const fallbackMock = createMockExecSequence([
            {match: argv => argv[2] === '--is-inside-work-tree', reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''}},
            {match: argv => argv[1] === 'status', reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'symbolic-ref', reply: {ok: true, exitStatus: 0, stdout: 'main\n', stderr: ''}},
            {match: argv => argv.includes('@{u}'), reply: {ok: false, exitStatus: 128, stdout: '', stderr: 'no upstream'}},
            {match: argv => argv[1] === 'remote' && argv[2] === 'get-url', reply: {ok: true, exitStatus: 0, stdout: 'https://github.com/bedwen/nomon.git\n', stderr: ''}},
            {match: argv => argv.includes('fetch'), reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'rev-list', reply: {ok: true, exitStatus: 0, stdout: '0\t2\n', stderr: ''}},
            {match: argv => argv[1] === 'log', reply: {ok: true, exitStatus: 0, stdout: 'aaa1111 First\nbbb2222 Second\n', stderr: ''}},
        ]);
        const fallbackService = new SelfUpdateService({rootDir: '/tmp/nomon', exec: fallbackMock.exec});
        const fallbackRes = await fallbackService.checkForUpdates();
        assertEqual(fallbackRes.status, UPDATE_STATUS.UPDATE_AVAILABLE);
        assertEqual(fallbackRes.hasConfiguredUpstream, false);
        assertEqual(fallbackRes.upstreamRef, 'origin/main');
        assertEqual(fallbackRes.behind, 2);
        assertEqual(fallbackRes.commits.length, 2);

        // Fetch failure (network error)
        const netMock = createMockExecSequence([
            {match: argv => argv[2] === '--is-inside-work-tree', reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''}},
            {match: argv => argv[1] === 'status', reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'symbolic-ref', reply: {ok: true, exitStatus: 0, stdout: 'main\n', stderr: ''}},
            {match: argv => argv.includes('@{u}'), reply: {ok: true, exitStatus: 0, stdout: 'origin/main\n', stderr: ''}},
            {match: argv => argv.includes('fetch'), reply: {ok: false, exitStatus: 128, stdout: '', stderr: 'fatal: Could not resolve host: github.com'}},
        ]);
        const netService = new SelfUpdateService({rootDir: '/tmp/nomon', exec: netMock.exec});
        const netRes = await netService.checkForUpdates();
        assertEqual(netRes.status, UPDATE_STATUS.ERROR);
        assert(netRes.toastMessage.includes('network connection'));
    });

    test('applyUpdate() runs git pull --ff-only and scripts/build.sh --install, refreshing Focus launcher only when installed', async () => {
        const buildHandlers = (pullReply, installReply, focusReply = {ok: true, exitStatus: 0, stdout: '', stderr: ''}) => [
            {match: argv => argv[2] === '--is-inside-work-tree', reply: {ok: true, exitStatus: 0, stdout: 'true\n', stderr: ''}},
            {match: argv => argv[1] === 'status', reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'symbolic-ref', reply: {ok: true, exitStatus: 0, stdout: 'main\n', stderr: ''}},
            {match: argv => argv.includes('@{u}'), reply: {ok: true, exitStatus: 0, stdout: 'origin/main\n', stderr: ''}},
            {match: argv => argv.includes('fetch'), reply: {ok: true, exitStatus: 0, stdout: '', stderr: ''}},
            {match: argv => argv[1] === 'rev-list', reply: {ok: true, exitStatus: 0, stdout: '0\t2\n', stderr: ''}},
            {match: argv => argv[1] === 'log', reply: {ok: true, exitStatus: 0, stdout: 'aaa1111 One\nbbb2222 Two\n', stderr: ''}},
            {match: argv => argv.includes('pull'), reply: pullReply},
            {match: argv => argv[0].endsWith('scripts/build.sh'), reply: installReply},
            {match: argv => argv[0].endsWith('scripts/install-focus-app.sh'), reply: focusReply},
        ];

        // 1. Happy path without Focus app installed
        const mockNoFocus = createMockExecSequence(buildHandlers(
            {ok: true, exitStatus: 0, stdout: 'Fast-forward\n', stderr: ''},
            {ok: true, exitStatus: 0, stdout: 'Installed all\n', stderr: ''}
        ));
        const svcNoFocus = new SelfUpdateService({
            rootDir: '/opt/nomon',
            exec: mockNoFocus.exec,
            pathExists: async () => false,
        });
        const resNoFocus = await svcNoFocus.applyUpdate();
        assertEqual(resNoFocus.ok, true);
        assertEqual(resNoFocus.pulled, true);
        assertEqual(resNoFocus.installedExtensions, true);
        assertEqual(resNoFocus.focusAppRefreshed, false);
        assert(
            !mockNoFocus.calls.some(c => c.argv[0].endsWith('install-focus-app.sh')),
            'Must not install Focus desktop launcher when not previously installed'
        );

        // 2. Happy path WITH Focus app installed
        const mockWithFocus = createMockExecSequence(buildHandlers(
            {ok: true, exitStatus: 0, stdout: 'Fast-forward\n', stderr: ''},
            {ok: true, exitStatus: 0, stdout: 'Installed all\n', stderr: ''}
        ));
        const svcWithFocus = new SelfUpdateService({
            rootDir: '/opt/nomon',
            exec: mockWithFocus.exec,
            pathExists: async p => p.endsWith('local.nomon.Focus.desktop'),
        });
        const resWithFocus = await svcWithFocus.applyUpdate();
        assertEqual(resWithFocus.ok, true);
        assertEqual(resWithFocus.focusAppRefreshed, true);
        assert(
            mockWithFocus.calls.some(c => c.argv[0].endsWith('install-focus-app.sh')),
            'Should refresh Focus desktop launcher when already installed'
        );

        // 3. Failure during git pull --ff-only must NOT run build.sh
        const mockPullFail = createMockExecSequence(buildHandlers(
            {ok: false, exitStatus: 1, stdout: '', stderr: 'fatal: Not possible to fast-forward, aborting.'},
            {ok: true, exitStatus: 0, stdout: '', stderr: ''}
        ));
        const svcPullFail = new SelfUpdateService({rootDir: '/opt/nomon', exec: mockPullFail.exec});
        const resPullFail = await svcPullFail.applyUpdate();
        assertEqual(resPullFail.ok, false);
        assertEqual(resPullFail.stage, 'pull');
        assertEqual(resPullFail.pulled, false);
        assert(!mockPullFail.calls.some(c => c.argv[0].endsWith('build.sh')));

        // 4. Failure during scripts/build.sh --install reports pulled=true and error details
        const mockInstallFail = createMockExecSequence(buildHandlers(
            {ok: true, exitStatus: 0, stdout: 'Fast-forward\n', stderr: ''},
            {ok: false, exitStatus: 1, stdout: '', stderr: 'glib-compile-schemas failed'}
        ));
        const svcInstallFail = new SelfUpdateService({rootDir: '/opt/nomon', exec: mockInstallFail.exec});
        const resInstallFail = await svcInstallFail.applyUpdate();
        assertEqual(resInstallFail.ok, false);
        assertEqual(resInstallFail.stage, 'install');
        assertEqual(resInstallFail.pulled, true);
        assert(resInstallFail.details.includes('glib-compile-schemas failed'));
    });

    test('checkForUpdates() propagates Gio.IOErrorEnum.CANCELLED without swallowing cancellation', async () => {
        const svc = new SelfUpdateService({
            rootDir: '/opt/nomon',
            exec: async () => {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Command cancelled',
                });
            },
        });

        let caught = null;
        try {
            await svc.checkForUpdates(new Gio.Cancellable());
        } catch (err) {
            caught = err;
        }
        assert(
            caught?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED),
            'Expected Gio.IOErrorEnum.CANCELLED to propagate'
        );
    });
});

describe('Nomon Manager Self-Update - App Orchestration & UI Integration', () => {
    test('NomonManagerApp is strictly offline-by-default on startup (zero automatic git/network calls)', async () => {
        let checkCalls = 0;
        let applyCalls = 0;
        const app = new NomonManagerApp('/tmp/nomon-test', {
            createProxy: async () => ({
                g_name_owner: null,
                connect() {
                    return 1;
                },
                disconnect() {},
            }),
            selfUpdateService: {
                async checkForUpdates() {
                    checkCalls += 1;
                    return {status: UPDATE_STATUS.UP_TO_DATE};
                },
                async applyUpdate() {
                    applyCalls += 1;
                    return {ok: true};
                },
            },
        });

        app._window = createMockUpdateWindow();
        app._refresh = async () => {};

        await app._initializeConnection();
        assertEqual(checkCalls, 0, 'Startup must never call checkForUpdates automatically');
        assertEqual(applyCalls, 0, 'Startup must never call applyUpdate automatically');

        app._onShutdown();
    });

    test('NomonManagerApp prevents concurrent update operations and cancels in-flight updates on shutdown', async () => {
        let resolveFirst = null;
        let capturedCancellable = null;
        let checkCount = 0;

        const app = new NomonManagerApp('/tmp/nomon-test', {
            selfUpdateService: {
                checkForUpdates(cancellable) {
                    checkCount += 1;
                    capturedCancellable = cancellable;
                    return new Promise((resolve, reject) => {
                        resolveFirst = resolve;
                        cancellable.connect(() => {
                            reject(new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.CANCELLED,
                                message: 'Cancelled on shutdown',
                            }));
                        });
                    });
                },
                async applyUpdate() {
                    throw new Error('Should not run while check is in flight');
                },
            },
        });
        const mockWin = createMockUpdateWindow();
        app._window = mockWin;

        const firstCheck = app._checkForUpdates().catch(err =>
            app._handleActionError('check for Nomon updates', err));

        // Overlapping check & apply calls must be ignored while busy
        const overlappedCheck = await app._checkForUpdates();
        const overlappedApply = await app._applySelfUpdate();
        assertEqual(overlappedCheck, null);
        assertEqual(overlappedApply, null);
        assertEqual(checkCount, 1);
        assertEqual(app._commandScopes.size, 1);
        assert(capturedCancellable instanceof Gio.Cancellable);
        assertEqual(capturedCancellable.is_cancelled(), false);

        // Closing the app cancels the in-flight operation cleanly without error toasts
        app._onShutdown();
        assertEqual(capturedCancellable.is_cancelled(), true);
        assertEqual(app._commandScopes.size, 0);

        await firstCheck;
        assertEqual(mockWin.toasts.length, 0);
        assertEqual(app._selfUpdateBusy, false);
        assert(typeof resolveFirst === 'function');
    });

    test('successful self-update reveals persistent reload warning banner, refreshes extensions, and keeps warning across re-checks', async () => {
        let refreshCount = 0;
        const app = new NomonManagerApp('/tmp/nomon-test', {
            selfUpdateService: {
                async checkForUpdates() {
                    return {
                        status: UPDATE_STATUS.UP_TO_DATE,
                        canUpdate: false,
                        title: 'Nomon is up to date (main).',
                        toastMessage: 'Nomon is up to date (main).',
                    };
                },
                async applyUpdate() {
                    return {
                        ok: true,
                        stage: 'complete',
                        status: UPDATE_STATUS.UPDATED,
                        pulled: true,
                        installedExtensions: true,
                        focusAppRefreshed: false,
                        message: 'Updated Nomon (2 commits) and reinstalled extensions.',
                        details: '',
                    };
                },
            },
        });

        const mockWin = createMockUpdateWindow();
        app._window = mockWin;
        app._refresh = async () => {
            refreshCount += 1;
        };

        await app._applySelfUpdate();

        assertEqual(refreshCount, 1);
        assertDeepEqual(mockWin.reloadStates, [true]);
        assertEqual(mockWin.bannerStates.at(-1).revealed, false);
        assert(mockWin.toasts.at(-1).message.includes('Updated Nomon'));

        // A subsequent update check must NOT clear the persistent reload warning banner
        await app._checkForUpdates();
        assertDeepEqual(mockWin.reloadStates, [true]);

        app._onShutdown();
    });

    test('failed self-update with output details shows toast and opens update error dialog', async () => {
        const app = new NomonManagerApp('/tmp/nomon-test', {
            selfUpdateService: {
                async applyUpdate() {
                    return {
                        ok: false,
                        stage: 'install',
                        status: UPDATE_STATUS.ERROR,
                        pulled: true,
                        installedExtensions: false,
                        message: 'Repository updated, but reinstalling extensions failed: schema error',
                        details: 'Error compiling schema: invalid key',
                    };
                },
            },
        });

        const mockWin = createMockUpdateWindow();
        let refreshCount = 0;
        app._window = mockWin;
        app._refresh = async () => {
            refreshCount += 1;
        };

        await app._applySelfUpdate();

        assertEqual(refreshCount, 1);
        assertEqual(mockWin.reloadStates.length, 0);
        assertEqual(mockWin.errorDialogs.length, 1);
        assertEqual(mockWin.errorDialogs[0].heading, 'Extension Reinstall Failed');
        assert(mockWin.errorDialogs[0].details.includes('Error compiling schema'));

        app._onShutdown();
    });

    test('NomonManagerWindow updates update banner, busy state, and persistent reload banner cleanly', () => {
        const tracker = new ResourceTracker();
        const win = Object.create(NomonManagerWindow.prototype);
        win._tracker = tracker;
        win._updateBusy = false;
        win._updateBannerState = null;
        win._reloadRequired = false;

        const btnClasses = new Set();
        win._updateBtn = {
            tooltip_text: '',
            add_css_class(cls) {
                btnClasses.add(cls);
            },
            remove_css_class(cls) {
                btnClasses.delete(cls);
            },
            set_tooltip_text(text) {
                this.tooltip_text = text;
            },
        };
        win._updateBanner = {
            title: '',
            button_label: '',
            tooltip: null,
            revealed: false,
            set_tooltip_text(text) {
                this.tooltip = text;
            },
        };
        win._reloadRequiredBanner = {
            revealed: false,
        };

        win.setUpdateBannerState({
            revealed: true,
            title: '2 Nomon updates available on main.',
            buttonLabel: 'Update Now',
            tooltip: 'Incoming commits:\n• abc1234 Fix',
            canApply: true,
        });
        assertEqual(win._updateBanner.revealed, true);
        assertEqual(win._updateBanner.button_label, 'Update Now');
        assertEqual(btnClasses.has('suggested-action'), true);

        // Busy state hides banner action button until complete
        win.setUpdateBusy(true);
        assertEqual(win._updateBanner.button_label, '');
        win.setUpdateBusy(false);
        assertEqual(win._updateBanner.button_label, 'Update Now');

        // Persistent reload banner stays revealed even after clearing update banner
        win.setReloadRequiredBanner(true);
        win.setUpdateBannerState(null);
        assertEqual(win._updateBanner.revealed, false);
        assertEqual(btnClasses.has('suggested-action'), false);
        assertEqual(win._reloadRequiredBanner.revealed, true);

        tracker.dispose();
    });
});

// Allow running this file standalone via `gjs -m tests/selfUpdate.test.js`
if (System.programInvocationName?.endsWith('selfUpdate.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;

    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.message ?? err}`);
                if (err?.stack)
                    printerr(err.stack);
                exitCode = 1;
            })
            .finally(() => {
                loop.quit();
            });
        return GLib.SOURCE_REMOVE;
    });

    loop.run();
    System.exit(exitCode);
}
