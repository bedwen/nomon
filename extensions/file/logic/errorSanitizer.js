/**
 * extensions/file/logic/errorSanitizer.js
 *
 * Pure error-sanitization, cancellation detection, and missing-tool messaging
 * helpers for Nomon File. Zero GI/Shell/UI/service dependencies.
 */

const MAX_SUBPROCESS_DETAIL_CHARS = 140;
const MAX_USER_MESSAGE_CHARS = 160;

// Matches ANSI CSI/OSC escape sequences (built via RegExp to avoid raw control-char lint issues)
const ANSI_ESCAPE_RE = new RegExp(
    '\\u001b(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\))',
    'g'
);
const CONTROL_CHARS_RE = new RegExp('[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]', 'g');
const TEMP_STAGE_PATH_RE = /\/(?:tmp|var\/tmp)\/nomon-[a-z0-9_-]+(?:\/[^\s:'",)]*)?/gi;

const BOILERPLATE_LINE_PATTERNS = [
    /^traceback\s*\(most recent call last\):?$/i,
    /^\s*file\s+"[^"]+",\s+line\s+\d+/i,
    /^\s*at\s+\S+\s*\([^)]+\)\s*$/i,
    /^\s*ffmpeg\s+version\b/i,
    /^\s*built\s+with\b/i,
    /^\s*configuration:\s*/i,
    /^\s*lib(?:av|sw|postproc)\w+\s+\d+\./i,
    /^\s*gpl\s+ghostscript\b/i,
    /^\s*copyright\s+\(c\)/i,
    /^\s*this\s+software\s+comes\s+with\s+no\s+warranty/i,
    /^\s*usage:\s+/i,
    /^\s*try\s+['"`]?--help/i,
    /^\s*[\^~]+\s*$/,
];

const HIGH_SIGNAL_LINE_RE = /\b(error|fatal|failed|invalid|unsupported|cannot|can't|unable|denied|not found|no such file|corrupt|encrypted|password|malformed|damaged|limit exceeded|out of memory|no space left)\b/i;

/**
 * Strips ANSI escape sequences and non-printable control characters.
 *
 * @param {string} text
 * @returns {string}
 */
function stripControlSequences(text) {
    return String(text ?? '')
        .replace(ANSI_ESCAPE_RE, '')
        .replace(CONTROL_CHARS_RE, ' ');
}

/**
 * Redacts internal temporary staging paths and collapses whitespace to a
 * single clean line.
 *
 * @param {string} line
 * @returns {string}
 */
function cleanSingleLine(line) {
    return stripControlSequences(line)
        .replace(TEMP_STAGE_PATH_RE, 'temporary file')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Truncates text cleanly to `maxChars` with a trailing ellipsis.
 *
 * @param {string} text
 * @param {number} maxChars
 * @returns {string}
 */
function truncateText(text, maxChars) {
    if (text.length <= maxChars)
        return text;
    return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Returns true if a stderr/stdout line is low-value boilerplate (banners,
 * stack traces, usage lines, etc.) that should not be shown to end users.
 *
 * @param {string} line
 * @returns {boolean}
 */
function isBoilerplateLine(line) {
    if (!line)
        return true;
    return BOILERPLATE_LINE_PATTERNS.some(re => re.test(line));
}

/**
 * Checks whether an error represents user-initiated or lifecycle cancellation.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isCancellationError(err) {
    if (!err)
        return false;
    if (typeof err === 'object') {
        if (err.cancelled === true)
            return true;
        const msg = typeof err.message === 'string' ? err.message : '';
        if (/^(?:command\s+|checksum\s+|operation\s+)?cancelled\b/i.test(msg.trim()))
            return true;
        if (/\boperation was cancelled\b/i.test(msg))
            return true;
    } else if (typeof err === 'string') {
        if (/^(?:command\s+|checksum\s+|operation\s+)?cancelled\b/i.test(err.trim()))
            return true;
    }
    return false;
}

/**
 * Converts raw subprocess output (`stderr`/`stdout`) and exit metadata into a
 * concise, single-line, user-safe error message without leaking raw multi-line
 * dumps, stack traces, ANSI escape codes, or temporary staging paths.
 *
 * @param {string} tool
 * @param {object} [result]
 * @param {string} [result.stderr='']
 * @param {string} [result.stdout='']
 * @param {number} [result.exitStatus=-1]
 * @param {boolean} [result.timedOut=false]
 * @returns {string}
 */
export function sanitizeSubprocessError(tool, result = {}) {
    const toolName = cleanSingleLine(tool || 'Tool') || 'Tool';
    if (result?.timedOut)
        return `${toolName} timed out before finishing.`;

    const raw = [result?.stderr, result?.stdout]
        .filter(v => typeof v === 'string' && v.trim().length > 0)
        .join('\n');

    const exitCode = Number.isInteger(result?.exitStatus) ? result.exitStatus : null;
    const fallback = exitCode !== null && exitCode >= 0
        ? `${toolName} failed (exit code ${exitCode}).`
        : `${toolName} failed to process the file.`;

    if (!raw)
        return fallback;

    const rawLines = stripControlSequences(raw)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const hasTraceback = rawLines.some(line => /^traceback\s*\(most recent call last\):?$/i.test(line));
    const meaningful = rawLines
        .filter(line => !isBoilerplateLine(line))
        .map(cleanSingleLine)
        .filter(Boolean);

    if (meaningful.length === 0)
        return fallback;

    let chosen;
    if (hasTraceback) {
        // For Python tracebacks (e.g. mat2/img2pdf), the final exception line is the summary.
        chosen = meaningful[meaningful.length - 1];
    } else {
        chosen = meaningful.find(line => HIGH_SIGNAL_LINE_RE.test(line)) ?? meaningful[0];
    }

    // Strip redundant leading "tool:" prefix if it duplicates toolName
    const prefixRe = new RegExp(`^${toolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*`, 'i');
    const stripped = chosen.replace(prefixRe, '').trim();
    const detail = stripped || chosen;

    if (!detail)
        return fallback;

    return truncateText(`${toolName}: ${detail}`, MAX_SUBPROCESS_DETAIL_CHARS);
}

/**
 * Sanitizes any thrown error or message string before displaying it in a
 * user-facing notification, guaranteeing a single-line, concise string free of
 * ANSI escapes, multi-line stderr dumps, and internal staging paths.
 *
 * @param {unknown} err
 * @param {string} [fallback='Could not process the selected file.']
 * @returns {string}
 */
export function sanitizeUserErrorMessage(err, fallback = 'Could not process the selected file.') {
    const raw = typeof err === 'string'
        ? err
        : (typeof err?.message === 'string' ? err.message : '');

    if (!raw.trim())
        return fallback;

    const lines = stripControlSequences(raw)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    const meaningful = lines
        .filter(line => !isBoilerplateLine(line))
        .map(cleanSingleLine)
        .filter(Boolean);

    const chosen = meaningful.find(line => HIGH_SIGNAL_LINE_RE.test(line)) ?? meaningful[0] ?? '';
    if (!chosen)
        return fallback;

    return truncateText(chosen, MAX_USER_MESSAGE_CHARS);
}

/**
 * Formats an actionable notification message when a user clicks a disabled
 * radial slice or sub-action whose CLI tool is missing or whose file type is
 * unsupported.
 *
 * @param {object} info
 * @param {string} [info.label]
 * @param {string} [info.sliceLabel]
 * @param {string|null} [info.missingPackage]
 * @returns {string}
 */
export function formatMissingToolMessage({label = '', sliceLabel = '', missingPackage = null} = {}) {
    const actionName = cleanSingleLine(label || sliceLabel || 'This action');
    const missing = cleanSingleLine(missingPackage || '');

    if (!missing)
        return `${actionName} is currently unavailable for this selection.`;

    if (missing === 'Unsupported type')
        return `${actionName} is not supported for the selected file type.`;

    if (missing === 'Image/PDF only')
        return `${actionName} is only available for image and PDF files.`;

    if (missing === 'Image/PDF/Video only')
        return `${actionName} is only available for image, PDF, and video files.`;

    return `${actionName} requires ${missing}. Install ${missing} to use this action.`;
}
