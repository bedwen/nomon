/**
 * tools/manager/services/selfUpdateService.js
 *
 * Asynchronous, manual-only Git self-update & reinstall service for Nomon Manager.
 * Uses only shared/async.js and Gio async APIs (zero synchronous I/O, zero UI imports).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {execCommand} from '../../../shared/async.js';
import {
    DEFAULT_COMMIT_SUMMARY_LIMIT,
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
    parseAheadBehindCounts,
    parseCommitSummaries,
    parsePorcelainStatus,
    parseUpstreamRef,
} from '../logic/selfUpdateModel.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

export const SELF_UPDATE_TIMEOUT_MS = 60_000;

/**
 * Checks asynchronously whether a filesystem path exists.
 *
 * @param {string} path
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<boolean>}
 */
export async function pathExistsAsync(path, cancellable = null) {
    if (typeof path !== 'string' || !path)
        return false;

    try {
        const file = Gio.File.new_for_path(path);
        await file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return true;
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        return false;
    }
}

function isCancelledError(err) {
    return Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
}

function isTimeoutError(err) {
    return Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT));
}

function getDefaultFocusDesktopPath() {
    return GLib.build_filenamev([
        GLib.get_user_data_dir(),
        'applications',
        'local.nomon.Focus.desktop',
    ]);
}

function getDefaultFocusBinPath() {
    return GLib.build_filenamev([
        GLib.get_home_dir(),
        '.local',
        'bin',
        'nomon-focus',
    ]);
}

/**
 * Single responsibility: performs manual-only Git update checks and safe
 * fast-forward updates + local reinstalls for a Nomon repository checkout.
 */
export class SelfUpdateService {
    /**
     * @param {object} options
     * @param {string} options.rootDir Nomon workspace root directory.
     * @param {typeof execCommand} [options.exec=execCommand] Async command runner.
     * @param {typeof pathExistsAsync} [options.pathExists=pathExistsAsync] Async file existence checker.
     * @param {number} [options.timeoutMs=SELF_UPDATE_TIMEOUT_MS] Subprocess timeout in ms.
     * @param {number} [options.commitSummaryLimit=DEFAULT_COMMIT_SUMMARY_LIMIT] Max commit summary lines.
     * @param {string} [options.focusDesktopPath] Optional override for Focus .desktop path.
     * @param {string} [options.focusBinPath] Optional override for Focus launcher binary path.
     */
    constructor({
        rootDir,
        exec = execCommand,
        pathExists = pathExistsAsync,
        timeoutMs = SELF_UPDATE_TIMEOUT_MS,
        commitSummaryLimit = DEFAULT_COMMIT_SUMMARY_LIMIT,
        focusDesktopPath = getDefaultFocusDesktopPath(),
        focusBinPath = getDefaultFocusBinPath(),
    } = {}) {
        this._rootDir = typeof rootDir === 'string' ? rootDir.trim() : '';
        this._exec = exec;
        this._pathExists = pathExists;
        this._timeoutMs = timeoutMs;
        this._commitSummaryLimit = commitSummaryLimit;
        this._focusDesktopPath = focusDesktopPath;
        this._focusBinPath = focusBinPath;
    }

    async _run(argv, cancellable = null) {
        return this._exec(argv, {
            cwd: this._rootDir,
            cancellable,
            timeoutMs: this._timeoutMs,
        });
    }

    /**
     * Runs manual pre-flight checks and fetches remote refs to determine if
     * fast-forward updates are available. Never modifies working tree files.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<object>}
     */
    async checkForUpdates(cancellable = null) {
        if (!this._rootDir) {
            return {
                status: UPDATE_STATUS.NOT_GIT_REPO,
                canUpdate: false,
                title: 'Nomon workspace directory is not configured.',
                detail: 'Launch Nomon Manager from a Git checkout to enable self-updates.',
                toastMessage: 'This Nomon workspace is not a Git repository checkout.',
            };
        }

        // 1. Verify valid Git work tree
        let repoCheck;
        try {
            repoCheck = await this._run(buildGitCheckRepoArgs(), cancellable);
        } catch (err) {
            if (isCancelledError(err) || isTimeoutError(err))
                throw err;
            return {
                status: UPDATE_STATUS.GIT_UNAVAILABLE,
                canUpdate: false,
                title: 'Git is not available on this system.',
                detail: err?.message || 'Install Git to check for Nomon updates.',
                toastMessage: 'Git is not installed or could not be executed.',
            };
        }

        if (!repoCheck.ok || repoCheck.stdout.trim() !== 'true') {
            return {
                status: UPDATE_STATUS.NOT_GIT_REPO,
                canUpdate: false,
                title: 'This Nomon workspace is not a Git repository checkout.',
                detail: extractConciseErrorLine(repoCheck.stderr) || 'Self-update requires a Git clone of Nomon.',
                toastMessage: 'This Nomon workspace is not a Git repository checkout.',
            };
        }

        // 2. Refuse safely on dirty working tree
        const statusRes = await this._run(buildGitStatusArgs(), cancellable);
        if (!statusRes.ok) {
            const message = classifyGitError(statusRes.stderr, {stage: 'check'});
            return {
                status: UPDATE_STATUS.ERROR,
                canUpdate: false,
                title: message,
                detail: [statusRes.stdout, statusRes.stderr].filter(Boolean).join('\n').trim(),
                toastMessage: message,
            };
        }

        const worktree = parsePorcelainStatus(statusRes.stdout);
        if (worktree.isDirty) {
            const noun = worktree.count === 1 ? 'change' : 'changes';
            const message = `Working tree has ${worktree.count} uncommitted ${noun}. Commit or stash your local changes before updating Nomon.`;
            return {
                status: UPDATE_STATUS.DIRTY_WORKTREE,
                canUpdate: false,
                dirtyCount: worktree.count,
                dirtyEntries: worktree.entries,
                title: `Local uncommitted changes detected (${worktree.count} ${noun}).`,
                detail: message,
                toastMessage: message,
            };
        }

        // 3. Detect detached HEAD
        const branchRes = await this._run(buildGitBranchArgs(), cancellable);
        const branch = branchRes.ok ? branchRes.stdout.trim() : '';
        if (!branch || branch === 'HEAD') {
            const message = 'Repository is in a detached HEAD state. Check out a branch before updating Nomon.';
            return {
                status: UPDATE_STATUS.DETACHED_HEAD,
                canUpdate: false,
                title: 'Detached HEAD — cannot update automatically.',
                detail: message,
                toastMessage: message,
            };
        }

        // 4. Resolve configured upstream or fallback origin/<branch>
        const upstreamRes = await this._run(buildGitUpstreamArgs(), cancellable);
        let upstream = upstreamRes.ok ? parseUpstreamRef(upstreamRes.stdout) : null;
        let hasConfiguredUpstream = Boolean(upstream);

        if (!upstream) {
            const originRes = await this._run(buildGitRemoteUrlArgs('origin'), cancellable);
            if (!originRes.ok || !originRes.stdout.trim()) {
                const message = `No upstream branch or origin remote is configured for "${branch}".`;
                return {
                    status: UPDATE_STATUS.NO_UPSTREAM,
                    canUpdate: false,
                    branch,
                    title: `No upstream remote configured for "${branch}".`,
                    detail: message,
                    toastMessage: message,
                };
            }
            upstream = {
                upstreamRef: `origin/${branch}`,
                remote: 'origin',
                remoteBranch: branch,
            };
            hasConfiguredUpstream = false;
        }

        // 5. Fetch remote refs (manual-only network operation)
        const fetchRes = await this._run(buildGitFetchArgs(upstream.remote), cancellable);
        if (!fetchRes.ok) {
            const message = classifyGitError(fetchRes.stderr, {stage: 'fetch'});
            return {
                status: UPDATE_STATUS.ERROR,
                canUpdate: false,
                branch,
                upstreamRef: upstream.upstreamRef,
                remote: upstream.remote,
                title: message,
                detail: [fetchRes.stdout, fetchRes.stderr].filter(Boolean).join('\n').trim(),
                toastMessage: message,
            };
        }

        // 6. Compare HEAD against upstream ref
        const revListRes = await this._run(buildGitRevListArgs(upstream.upstreamRef), cancellable);
        if (!revListRes.ok) {
            if (!hasConfiguredUpstream) {
                const message = `Remote branch "${upstream.upstreamRef}" was not found. Set an upstream tracking branch to enable updates.`;
                return {
                    status: UPDATE_STATUS.NO_UPSTREAM,
                    canUpdate: false,
                    branch,
                    upstreamRef: upstream.upstreamRef,
                    title: `Remote branch "${upstream.upstreamRef}" not found.`,
                    detail: message,
                    toastMessage: message,
                };
            }
            const message = classifyGitError(revListRes.stderr, {stage: 'check'});
            return {
                status: UPDATE_STATUS.ERROR,
                canUpdate: false,
                branch,
                upstreamRef: upstream.upstreamRef,
                title: message,
                detail: [revListRes.stdout, revListRes.stderr].filter(Boolean).join('\n').trim(),
                toastMessage: message,
            };
        }

        const counts = parseAheadBehindCounts(revListRes.stdout);
        if (!counts) {
            return {
                status: UPDATE_STATUS.ERROR,
                canUpdate: false,
                branch,
                upstreamRef: upstream.upstreamRef,
                title: 'Could not determine branch update status.',
                detail: `Unexpected git rev-list output: ${revListRes.stdout.trim()}`,
                toastMessage: 'Could not determine branch update status.',
            };
        }

        // 7. Fetch concise commit summaries when clean fast-forward updates exist
        let commits = [];
        if (counts.behind > 0 && counts.ahead === 0) {
            const logRes = await this._run(
                buildGitLogSummaryArgs(upstream.upstreamRef, this._commitSummaryLimit),
                cancellable
            );
            if (logRes.ok)
                commits = parseCommitSummaries(logRes.stdout);
        }

        return classifyUpdateComparison({
            branch,
            upstreamRef: upstream.upstreamRef,
            remote: upstream.remote,
            hasConfiguredUpstream,
            ahead: counts.ahead,
            behind: counts.behind,
            commits,
        });
    }

    /**
     * Safely applies a fast-forward update (`git pull --ff-only`) after
     * re-running pre-flight checks, then rebuilds and reinstalls extensions
     * (and refreshes the Focus desktop launcher if already installed).
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<object>}
     */
    async applyUpdate(cancellable = null) {
        const checkResult = await this.checkForUpdates(cancellable);
        if (checkResult.status !== UPDATE_STATUS.UPDATE_AVAILABLE || !checkResult.canUpdate) {
            return {
                ok: false,
                stage: 'preflight',
                status: checkResult.status,
                pulled: false,
                installedExtensions: false,
                focusAppRefreshed: false,
                checkResult,
                message: checkResult.toastMessage || checkResult.title,
                details: checkResult.detail || '',
            };
        }

        const pullArgs = buildGitPullArgs({
            remote: checkResult.remote,
            branch: checkResult.branch,
            hasConfiguredUpstream: checkResult.hasConfiguredUpstream,
        });
        const pullRes = await this._run(pullArgs, cancellable);
        if (!pullRes.ok) {
            const message = classifyGitError(pullRes.stderr, {stage: 'pull'});
            return {
                ok: false,
                stage: 'pull',
                status: UPDATE_STATUS.ERROR,
                pulled: false,
                installedExtensions: false,
                focusAppRefreshed: false,
                checkResult,
                message,
                details: [pullRes.stdout, pullRes.stderr].filter(Boolean).join('\n').trim(),
            };
        }

        const installRes = await this._run(buildInstallExtensionsArgs(this._rootDir), cancellable);
        if (!installRes.ok) {
            const details = [installRes.stdout, installRes.stderr].filter(Boolean).join('\n').trim();
            const firstLine = extractConciseErrorLine(installRes.stderr, installRes.stdout);
            return {
                ok: false,
                stage: 'install',
                status: UPDATE_STATUS.ERROR,
                pulled: true,
                installedExtensions: false,
                focusAppRefreshed: false,
                checkResult,
                message: firstLine
                    ? `Repository updated, but reinstalling extensions failed: ${firstLine}`
                    : 'Repository updated, but reinstalling extensions failed.',
                details,
            };
        }

        // Refresh Focus desktop launcher only if the user previously installed it
        let focusAppRefreshed = false;
        let focusAppWarning = null;
        const [hasDesktopEntry, hasBinWrapper] = await Promise.all([
            this._pathExists(this._focusDesktopPath, cancellable),
            this._pathExists(this._focusBinPath, cancellable),
        ]);

        if (hasDesktopEntry || hasBinWrapper) {
            const focusRes = await this._run(buildInstallFocusAppArgs(this._rootDir), cancellable);
            if (focusRes.ok) {
                focusAppRefreshed = true;
            } else {
                const detailLine = extractConciseErrorLine(focusRes.stderr, focusRes.stdout);
                focusAppWarning = detailLine
                    ? `Nomon Focus launcher refresh failed: ${detailLine}`
                    : 'Nomon Focus launcher refresh failed.';
            }
        }

        const updateNoun = checkResult.behind === 1 ? 'commit' : 'commits';
        return {
            ok: true,
            stage: 'complete',
            status: UPDATE_STATUS.UPDATED,
            pulled: true,
            installedExtensions: true,
            focusAppRefreshed,
            focusAppWarning,
            branch: checkResult.branch,
            upstreamRef: checkResult.upstreamRef,
            behind: checkResult.behind,
            commits: checkResult.commits,
            message: `Updated Nomon (${checkResult.behind} ${updateNoun}) and reinstalled extensions.`,
            details: '',
        };
    }
}
