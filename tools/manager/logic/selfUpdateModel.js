/**
 * tools/manager/logic/selfUpdateModel.js
 *
 * Pure, framework-agnostic logic for Nomon Manager's manual-only self-update
 * workflow. Contains zero gi://, ui/, or services/ imports.
 */

export const UPDATE_STATUS = Object.freeze({
    IDLE: 'idle',
    CHECKING: 'checking',
    UP_TO_DATE: 'up-to-date',
    UPDATE_AVAILABLE: 'update-available',
    AHEAD: 'ahead',
    DIRTY_WORKTREE: 'dirty-worktree',
    DETACHED_HEAD: 'detached-head',
    DIVERGED: 'diverged',
    NO_UPSTREAM: 'no-upstream',
    NOT_GIT_REPO: 'not-git-repo',
    GIT_UNAVAILABLE: 'git-unavailable',
    ERROR: 'error',
    UPDATING: 'updating',
    UPDATED: 'updated',
});

export const DEFAULT_COMMIT_SUMMARY_LIMIT = 10;

const GIT_NON_INTERACTIVE_ARGS = Object.freeze([
    '-c',
    'credential.interactive=never',
]);

/**
 * Strips trailing path separators while preserving root '/'.
 *
 * @param {string} path
 * @returns {string}
 */
function stripTrailingSlashes(path) {
    if (typeof path !== 'string')
        return '';
    const trimmed = path.trim();
    if (!trimmed)
        return '';
    if (trimmed === '/')
        return '/';
    return trimmed.replace(/\/+$/, '');
}

/**
 * Joins a workspace root directory with relative POSIX path segments.
 *
 * @param {string} rootDir
 * @param {...string} segments
 * @returns {string}
 */
function joinWorkspacePath(rootDir, ...segments) {
    const base = stripTrailingSlashes(rootDir);
    const cleaned = segments
        .filter(seg => typeof seg === 'string' && seg.length > 0)
        .map(seg => seg.replace(/^\/+|\/+$/g, ''));

    if (!base)
        return cleaned.join('/');
    if (base === '/')
        return `/${cleaned.join('/')}`;
    return [base, ...cleaned].join('/');
}

/**
 * @returns {string[]}
 */
export function buildGitCheckRepoArgs() {
    return ['git', 'rev-parse', '--is-inside-work-tree'];
}

/**
 * @returns {string[]}
 */
export function buildGitStatusArgs() {
    return ['git', 'status', '--porcelain'];
}

/**
 * @returns {string[]}
 */
export function buildGitBranchArgs() {
    return ['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'];
}

/**
 * @returns {string[]}
 */
export function buildGitUpstreamArgs() {
    return ['git', 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'];
}

/**
 * @param {string} [remote='origin']
 * @returns {string[]}
 */
export function buildGitRemoteUrlArgs(remote = 'origin') {
    return ['git', 'remote', 'get-url', remote];
}

/**
 * @param {string} [remote='origin']
 * @returns {string[]}
 */
export function buildGitFetchArgs(remote = 'origin') {
    return ['git', ...GIT_NON_INTERACTIVE_ARGS, 'fetch', '--quiet', remote];
}

/**
 * @param {string} upstreamRef
 * @returns {string[]}
 */
export function buildGitRevListArgs(upstreamRef) {
    return ['git', 'rev-list', '--left-right', '--count', `HEAD...${upstreamRef}`];
}

/**
 * @param {string} upstreamRef
 * @param {number} [limit=DEFAULT_COMMIT_SUMMARY_LIMIT]
 * @returns {string[]}
 */
export function buildGitLogSummaryArgs(upstreamRef, limit = DEFAULT_COMMIT_SUMMARY_LIMIT) {
    const normalizedLimit = Number.isInteger(limit) && limit > 0
        ? limit
        : DEFAULT_COMMIT_SUMMARY_LIMIT;
    return ['git', 'log', '--oneline', '-n', String(normalizedLimit), `HEAD..${upstreamRef}`];
}

/**
 * Builds arguments for a safe fast-forward-only git pull.
 *
 * @param {object} [options]
 * @param {string|null} [options.remote=null]
 * @param {string|null} [options.branch=null]
 * @param {boolean} [options.hasConfiguredUpstream=true]
 * @returns {string[]}
 */
export function buildGitPullArgs({
    remote = null,
    branch = null,
    hasConfiguredUpstream = true,
} = {}) {
    if (hasConfiguredUpstream || !remote || !branch)
        return ['git', ...GIT_NON_INTERACTIVE_ARGS, 'pull', '--ff-only'];
    return ['git', ...GIT_NON_INTERACTIVE_ARGS, 'pull', '--ff-only', remote, branch];
}

/**
 * @param {string} rootDir
 * @returns {string[]}
 */
export function buildInstallExtensionsArgs(rootDir) {
    return [joinWorkspacePath(rootDir, 'scripts', 'build.sh'), '--install'];
}

/**
 * @param {string} rootDir
 * @returns {string[]}
 */
export function buildInstallFocusAppArgs(rootDir) {
    return [joinWorkspacePath(rootDir, 'scripts', 'install-focus-app.sh'), '--install'];
}

/**
 * Parses `git status --porcelain` output without trimming significant leading
 * status columns.
 *
 * @param {string|null|undefined} stdout
 * @returns {{isDirty: boolean, count: number, entries: Array<{status: string, path: string, raw: string}>}}
 */
export function parsePorcelainStatus(stdout) {
    if (typeof stdout !== 'string' || stdout.length === 0)
        return {isDirty: false, count: 0, entries: []};

    const entries = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
        if (!rawLine || rawLine.trim().length === 0)
            continue;
        const status = rawLine.slice(0, 2);
        const path = rawLine.length > 3 ? rawLine.slice(3).trim() : rawLine.trim();
        entries.push({status, path, raw: rawLine});
    }

    return {
        isDirty: entries.length > 0,
        count: entries.length,
        entries,
    };
}

/**
 * Parses `git rev-parse --abbrev-ref --symbolic-full-name @{u}` output
 * (e.g. `origin/main` or `upstream/release/v2`).
 *
 * @param {string|null|undefined} stdout
 * @returns {{upstreamRef: string, remote: string, remoteBranch: string}|null}
 */
export function parseUpstreamRef(stdout) {
    if (typeof stdout !== 'string')
        return null;

    const trimmed = stdout.trim();
    if (!trimmed)
        return null;

    const slashIndex = trimmed.indexOf('/');
    if (slashIndex <= 0 || slashIndex === trimmed.length - 1)
        return null;

    const remote = trimmed.slice(0, slashIndex).trim();
    const remoteBranch = trimmed.slice(slashIndex + 1).trim();
    if (!remote || !remoteBranch)
        return null;

    return {
        upstreamRef: `${remote}/${remoteBranch}`,
        remote,
        remoteBranch,
    };
}

/**
 * Parses `git rev-list --left-right --count HEAD...<upstream>` output
 * formatted as `<ahead>\t<behind>`.
 *
 * @param {string|null|undefined} stdout
 * @returns {{ahead: number, behind: number}|null}
 */
export function parseAheadBehindCounts(stdout) {
    if (typeof stdout !== 'string')
        return null;

    const match = stdout.trim().match(/^(\d+)\s+(\d+)$/);
    if (!match)
        return null;

    return {
        ahead: Number.parseInt(match[1], 10),
        behind: Number.parseInt(match[2], 10),
    };
}

/**
 * Parses `git log --oneline` output into structured commit summaries.
 *
 * @param {string|null|undefined} stdout
 * @returns {Array<{hash: string, subject: string, raw: string}>}
 */
export function parseCommitSummaries(stdout) {
    if (typeof stdout !== 'string' || !stdout.trim())
        return [];

    const commits = [];
    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const spaceIdx = trimmed.indexOf(' ');
        if (spaceIdx <= 0) {
            commits.push({hash: trimmed, subject: '', raw: trimmed});
        } else {
            commits.push({
                hash: trimmed.slice(0, spaceIdx),
                subject: trimmed.slice(spaceIdx + 1).trim(),
                raw: trimmed,
            });
        }
    }
    return commits;
}

/**
 * Extracts the first non-empty error line from stderr/stdout for concise UI messages.
 *
 * @param {string|null|undefined} stderr
 * @param {string|null|undefined} [stdout='']
 * @returns {string}
 */
export function extractConciseErrorLine(stderr, stdout = '') {
    const combined = [stderr, stdout]
        .filter(part => typeof part === 'string' && part.trim().length > 0)
        .join('\n');
    if (!combined)
        return '';

    const firstLine = combined
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line.length > 0);
    return firstLine ?? '';
}

/**
 * Classifies a Git subprocess error into a clear, user-facing English message.
 *
 * @param {string|null|undefined} stderr
 * @param {object} [options]
 * @param {string} [options.stage='check']
 * @returns {string}
 */
export function classifyGitError(stderr, {stage = 'check'} = {}) {
    const raw = typeof stderr === 'string' ? stderr.trim() : '';
    const lower = raw.toLowerCase();

    if (lower.includes('not a git repository'))
        return 'This Nomon workspace is not a Git repository checkout.';

    if (
        lower.includes('could not resolve host') ||
        lower.includes('failed to connect') ||
        lower.includes('unable to access') ||
        lower.includes('network is unreachable') ||
        lower.includes('connection timed out') ||
        lower.includes('temporary failure in name resolution')
    ) {
        return 'Unable to reach the remote Git repository. Check your network connection and try again.';
    }

    if (
        lower.includes('authentication failed') ||
        lower.includes('permission denied (publickey)') ||
        lower.includes('could not read username') ||
        lower.includes('terminal prompts disabled')
    ) {
        return 'Git authentication failed. Verify your remote credentials and try again.';
    }

    if (lower.includes('not possible to fast-forward') || lower.includes('diverging branches'))
        return 'Fast-forward update is not possible because the local branch has diverged. Resolve it manually with Git.';

    const firstLine = extractConciseErrorLine(raw);
    if (stage === 'fetch') {
        return firstLine
            ? `Failed to fetch remote updates: ${firstLine}`
            : 'Failed to fetch updates from the remote Git repository.';
    }
    if (stage === 'pull') {
        return firstLine
            ? `Failed to apply fast-forward pull: ${firstLine}`
            : 'Failed to pull updates from the remote Git repository.';
    }
    return firstLine || 'Git operation failed.';
}

/**
 * Classifies the relationship between HEAD and its upstream branch into a
 * structured update status model.
 *
 * @param {object} params
 * @param {string} params.branch
 * @param {string} params.upstreamRef
 * @param {string|null} [params.remote=null]
 * @param {boolean} [params.hasConfiguredUpstream=true]
 * @param {number} params.ahead
 * @param {number} params.behind
 * @param {Array<{hash: string, subject: string, raw: string}>} [params.commits=[]]
 * @returns {object}
 */
export function classifyUpdateComparison({
    branch,
    upstreamRef,
    remote = null,
    hasConfiguredUpstream = true,
    ahead,
    behind,
    commits = [],
}) {
    const safeCommits = Array.isArray(commits) ? commits : [];

    if (behind === 0 && ahead === 0) {
        return {
            status: UPDATE_STATUS.UP_TO_DATE,
            canUpdate: false,
            branch,
            upstreamRef,
            remote,
            hasConfiguredUpstream,
            ahead: 0,
            behind: 0,
            commits: [],
            title: `Nomon is up to date (${branch}).`,
            detail: `Branch "${branch}" matches ${upstreamRef}.`,
            toastMessage: `Nomon is up to date (${branch}).`,
        };
    }

    if (behind === 0 && ahead > 0) {
        const noun = ahead === 1 ? 'commit' : 'commits';
        return {
            status: UPDATE_STATUS.AHEAD,
            canUpdate: false,
            branch,
            upstreamRef,
            remote,
            hasConfiguredUpstream,
            ahead,
            behind: 0,
            commits: [],
            title: `Local branch "${branch}" is ${ahead} ${noun} ahead of ${upstreamRef}.`,
            detail: 'No remote updates to pull.',
            toastMessage: `No remote updates — "${branch}" is ${ahead} ${noun} ahead of ${upstreamRef}.`,
        };
    }

    if (behind > 0 && ahead === 0) {
        const updateNoun = behind === 1 ? 'update' : 'updates';
        const commitNoun = behind === 1 ? 'commit' : 'commits';
        return {
            status: UPDATE_STATUS.UPDATE_AVAILABLE,
            canUpdate: true,
            branch,
            upstreamRef,
            remote,
            hasConfiguredUpstream,
            ahead: 0,
            behind,
            commits: safeCommits,
            title: `${behind} Nomon ${updateNoun} available on ${branch}.`,
            detail: `${behind} ${commitNoun} behind ${upstreamRef}.`,
            toastMessage: `${behind} Nomon ${updateNoun} available — click Update Now to install.`,
        };
    }

    const aheadNoun = ahead === 1 ? 'commit' : 'commits';
    const behindNoun = behind === 1 ? 'commit' : 'commits';
    return {
        status: UPDATE_STATUS.DIVERGED,
        canUpdate: false,
        branch,
        upstreamRef,
        remote,
        hasConfiguredUpstream,
        ahead,
        behind,
        commits: [],
        title: `Branch "${branch}" has diverged from ${upstreamRef} (${ahead} ahead, ${behind} behind).`,
        detail: `Local branch is ${ahead} ${aheadNoun} ahead and ${behind} ${behindNoun} behind ${upstreamRef}. Fast-forward update is not possible; resolve manually with Git.`,
        toastMessage: `Cannot fast-forward: "${branch}" diverged from ${upstreamRef} (${ahead} ahead, ${behind} behind).`,
    };
}

/**
 * Formats incoming commit summaries into a readable tooltip string.
 *
 * @param {Array<{hash: string, subject: string, raw: string}>} commits
 * @param {number} totalBehind
 * @returns {string|null}
 */
export function formatCommitSummaryTooltip(commits, totalBehind = 0) {
    if (!Array.isArray(commits) || commits.length === 0)
        return null;

    const lines = ['Incoming commits:'];
    for (const commit of commits) {
        const text = commit.subject ? `${commit.hash} ${commit.subject}` : commit.raw;
        lines.push(`• ${text}`);
    }

    const remaining = totalBehind - commits.length;
    if (remaining > 0)
        lines.push(`…and ${remaining} more ${remaining === 1 ? 'commit' : 'commits'}.`);

    return lines.join('\n');
}

/**
 * Maps a self-update check result into an Adw.Banner view model.
 *
 * @param {object|null|undefined} result
 * @returns {{revealed: boolean, title: string, buttonLabel: string, tooltip: string|null, canApply: boolean}}
 */
export function formatUpdateBannerState(result) {
    if (!result || !result.status) {
        return {
            revealed: false,
            title: '',
            buttonLabel: '',
            tooltip: null,
            canApply: false,
        };
    }

    if (result.status === UPDATE_STATUS.UPDATE_AVAILABLE && result.canUpdate) {
        const tooltip = formatCommitSummaryTooltip(result.commits, result.behind) || result.detail || null;
        return {
            revealed: true,
            title: result.title || 'Nomon updates are available.',
            buttonLabel: 'Update Now',
            tooltip,
            canApply: true,
        };
    }

    if (
        result.status === UPDATE_STATUS.DIRTY_WORKTREE ||
        result.status === UPDATE_STATUS.DIVERGED ||
        result.status === UPDATE_STATUS.DETACHED_HEAD ||
        result.status === UPDATE_STATUS.NO_UPSTREAM ||
        result.status === UPDATE_STATUS.NOT_GIT_REPO ||
        result.status === UPDATE_STATUS.GIT_UNAVAILABLE ||
        result.status === UPDATE_STATUS.ERROR
    ) {
        return {
            revealed: true,
            title: result.title || result.toastMessage || 'Unable to check for Nomon updates.',
            buttonLabel: '',
            tooltip: result.detail || null,
            canApply: false,
        };
    }

    return {
        revealed: false,
        title: '',
        buttonLabel: '',
        tooltip: null,
        canApply: false,
    };
}
