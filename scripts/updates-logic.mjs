/**
 * scripts/updates-logic.mjs
 *
 * Pure, zero-dependency logic for parsing PR release notes, filtering
 * internal-only changes, merging/sorting docs/updates.json entries, and
 * enforcing strict schema and OPSEC validation.
 *
 * Compatible with both Node.js ESM and GJS ESM (`gjs -m`).
 */

const INTERNAL_ONLY_PREFIXES = [
    'tests/',
    'scripts/',
    '.github/',
];

const LIVE_WEBSITE_FILES = new Set([
    'docs/index.html',
    'docs/app.js',
    'docs/styles.css',
]);

const LIVE_WEBSITE_PREFIXES = [
    'docs/assets/',
    'docs/js/',
];

const PLACEHOLDER_PATTERNS = [
    /^n\/?a\.?$/i,
    /^none\.?$/i,
    /^nothing\.?$/i,
    /^no\s+(?:user[- ]facing\s+)?(?:changes?|updates?|release\s+notes?)\.?$/i,
    /^(?:tbd|todo)\.?$/i,
    /^[-–—\s]+$/,
    /^leave\s+(?:this\s+section\s+)?blank\b/i,
];

export const AREA_DISPLAY_NAMES = new Map([
    ['island', 'Island'],
    ['inset', 'Inset'],
    ['file', 'File'],
    ['clip', 'Clip'],
    ['command', 'Command'],
    ['focus', 'Focus'],
    ['shelf', 'Shelf'],
    ['salah', 'Salah'],
    ['touchpad', 'Touchpad'],
    ['manager', 'Manager'],
    ['website', 'Website'],
]);

export const PROHIBITED_WORD_PATTERN = /\b(?:g\x6fd|tanr[i\u0131])\b/i;

export const OPSEC_RULES = [
    {
        name: 'local filesystem path',
        pattern: /(?:^|[\s(`"'>])(?:\/(?:home|tmp|Users|var|etc|root|app|opt|mnt)\/|~\/|[A-Za-z]:\\)/,
    },
    {
        name: 'GitHub token',
        pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    },
    {
        name: 'cloud or API secret',
        pattern: /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
    },
    {
        name: 'private key block',
        pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
    },
    {
        name: 'bearer credential',
        pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/,
    },
    {
        name: 'email address or internal identifier',
        pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    },
    {
        name: 'IPv4 address',
        pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/,
    },
    {
        name: 'internal automation or session term',
        pattern: /\b(?:stitch|devbox|jules|sandbox|subagent|harness|xvfb|dbus-run-session|github_token|workflow_dispatch|jm\d+-[0-9a-f]{6,})\b/i,
    },
    {
        name: 'prohibited word',
        pattern: PROHIBITED_WORD_PATTERN,
    },
];

export const MIN_TITLE_LENGTH = 2;
export const MAX_TITLE_LENGTH = 80;
export const MIN_DESCRIPTION_LENGTH = 10;
export const MAX_DESCRIPTION_LENGTH = 360;
export const UPDATES_RECENT_LIMIT = 12;
export const UPDATES_RETENTION_LIMIT = 60;
export const DEFAULT_ARCHIVE_URL = './updates-archive.json';

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const KNOWN_AREA_NAMES = Array.from(new Set([
    ...AREA_DISPLAY_NAMES.values(),
    'Website',
    'Nomon Suite',
]));

const KNOWN_AREA_PATTERN_FRAGMENT = KNOWN_AREA_NAMES.map(escapeRegExp).join('|');

const KNOWN_AREA_PREFIX_PATTERN = new RegExp(
    `^((?:Nomon\\s+)?(?:${KNOWN_AREA_PATTERN_FRAGMENT})(?:\\s*(?:&|and|,)\\s*(?:Nomon\\s+)?(?:${KNOWN_AREA_PATTERN_FRAGMENT}))*)\\s*:\\s+(.+)$`,
    'i'
);

const BOLD_AREA_PREFIX_PATTERN = /^\*\*([A-Za-z0-9 &/+,-]{2,60})\*\*\s*(?::|[—–-])\s+(.+)$/;
const DASH_AREA_PREFIX_PATTERN = /^([A-Za-z0-9 &/+-]{2,48})\s+[—–]\s+(.+)$/;
const TRAILING_ELLIPSIS_PATTERN = /(?:\u2026|\.{3})$/;

const RAW_HTML_TAG_NAMES = new Set([
    'a', 'abbr', 'applet', 'area', 'article', 'aside', 'audio',
    'b', 'base', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button',
    'canvas', 'caption', 'cite', 'code', 'col', 'colgroup',
    'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt',
    'em', 'embed',
    'fieldset', 'figcaption', 'figure', 'footer', 'form',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html',
    'i', 'iframe', 'img', 'input', 'ins',
    'kbd',
    'legend', 'li', 'link',
    'main', 'map', 'mark', 'marquee', 'math', 'menu', 'meta', 'meter',
    'nav', 'noscript',
    'object', 'ol', 'optgroup', 'option', 'output',
    'p', 'param', 'picture', 'pre', 'progress',
    'q',
    'rp', 'rt', 'ruby',
    's', 'samp', 'script', 'search', 'section', 'select', 'slot', 'small',
    'span', 'strong', 'style', 'sub', 'summary', 'sup', 'svg',
    'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead',
    'tr', 'track',
    'u', 'ul',
    'video', 'wbr',
]);

const RAW_HTML_TAG_REGEX = /<\/?([a-z][a-z0-9]*)(?=[\s/>])[^>]*>/gi;
const RAW_HTML_COMMENT_REGEX = /<!--/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;
const BOT_AUTHOR_PATTERN = /\[bot\]$/i;
const MERGE_COMMIT_SUBJECT_PATTERN = /^Merge\s+(?:pull request|branch|remote-tracking branch)\b/i;
const PR_SUFFIX_SUBJECT_PATTERN = /\(#\d+\)\s*$/;
const CONVENTIONAL_DIRECT_FEAT_PATTERN = /^feat(?:\(([^)]+)\))?(!)?:\s+(.+)$/i;
const CONVENTIONAL_DIRECT_SITE_DOCS_PATTERN = /^docs\((site|website)\)(!)?:\s+(.+)$/i;

/**
 * Returns true if the text contains a known raw HTML/SVG tag or HTML comment
 * marker (`<!--`), while allowing non-HTML angle-bracket tokens such as GNOME
 * accelerators (`<Super>v`, `<Super><Alt>i`) and technical placeholders
 * (`<uuid>.shell-extension.zip`).
 *
 * @param {string} value
 * @returns {boolean}
 */
export function containsRawHtmlTag(value) {
    const text = String(value ?? '');
    if (!text.includes('<'))
        return false;
    if (RAW_HTML_COMMENT_REGEX.test(text))
        return true;

    RAW_HTML_TAG_REGEX.lastIndex = 0;
    let match;
    while ((match = RAW_HTML_TAG_REGEX.exec(text)) !== null) {
        if (RAW_HTML_TAG_NAMES.has(match[1].toLowerCase()))
            return true;
    }
    return false;
}

/**
 * Normalizes a repository-relative file path.
 *
 * @param {string} filePath
 * @returns {string}
 */
function normalizePath(filePath) {
    return String(filePath ?? '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .replace(/^\/+/, '');
}

/**
 * Collapses whitespace and strips leading markdown list markers.
 *
 * @param {string} value
 * @returns {string}
 */
function cleanSingleLine(value) {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Strips simple inline Markdown wrappers (**bold**, `code`) for plain-text changelog entries.
 *
 * @param {string} value
 * @returns {string}
 */
function stripInlineMarkdown(value) {
    return cleanSingleLine(
        String(value ?? '')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/`([^`]+)`/g, '$1')
    );
}

/**
 * Ensures a sentence ends with terminal punctuation.
 *
 * @param {string} text
 * @returns {string}
 */
function ensureTerminalPunctuation(text) {
    const trimmed = cleanSingleLine(text);
    if (!trimmed)
        return '';
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Safely truncates a title to fit within maxLength on a word boundary when possible.
 *
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string}
 */
function truncateTitle(text, maxLength = MAX_TITLE_LENGTH) {
    const cleaned = cleanSingleLine(text);
    if (cleaned.length <= maxLength)
        return cleaned;
    if (maxLength <= 1)
        return cleaned.slice(0, Math.max(0, maxLength));

    const limit = maxLength - 1;
    let slice = cleaned.slice(0, limit);
    if (cleaned[limit] && !/\s/.test(cleaned[limit])) {
        const lastSpace = slice.lastIndexOf(' ');
        if (lastSpace >= Math.floor(limit * 0.4))
            slice = slice.slice(0, lastSpace);
    }

    const trimmed = slice.replace(/[\s,;:\-–—(]+$/, '').trim();
    if (!trimmed)
        return `${cleaned.slice(0, limit).trimEnd()}…`;
    return `${trimmed}…`;
}

/**
 * Normalizes an area title (strips surrounding Markdown and optional "Nomon " prefix
 * for specific areas while preserving "Nomon Suite").
 *
 * @param {string} rawTitle
 * @returns {string}
 */
function normalizeAreaTitle(rawTitle) {
    let cleaned = stripInlineMarkdown(rawTitle);
    if (/^Nomon\s+/i.test(cleaned) && !/^Nomon\s+Suite$/i.test(cleaned))
        cleaned = cleaned.replace(/^Nomon\s+/i, '').trim();
    return truncateTitle(cleaned, MAX_TITLE_LENGTH);
}

/**
 * Safely truncates a changelog description to fit within `maxLength` characters.
 * Prefers a clean sentence boundary in the upper portion of the budget, otherwise
 * truncates at a word boundary with an ellipsis (`…`).
 *
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string}
 */
export function truncateDescription(text, maxLength = MAX_DESCRIPTION_LENGTH) {
    const cleaned = cleanSingleLine(text);
    if (cleaned.length <= maxLength)
        return cleaned;
    if (maxLength <= 1)
        return cleaned.slice(0, Math.max(0, maxLength));

    const minSentenceEnd = Math.max(MIN_DESCRIPTION_LENGTH, Math.floor(maxLength * 0.6));
    const head = cleaned.slice(0, maxLength);
    let lastSentenceEnd = -1;
    const sentenceRegex = /[.!?](?=\s|$)/g;
    let sentenceMatch;
    while ((sentenceMatch = sentenceRegex.exec(head)) !== null) {
        const endIdx = sentenceMatch.index + 1;
        if (endIdx <= maxLength)
            lastSentenceEnd = endIdx;
    }

    if (lastSentenceEnd >= minSentenceEnd)
        return head.slice(0, lastSentenceEnd).trim();

    const limit = maxLength - 1;
    let slice = cleaned.slice(0, limit);
    if (cleaned[limit] && !/\s/.test(cleaned[limit])) {
        const lastSpace = slice.lastIndexOf(' ');
        if (lastSpace >= Math.floor(limit * 0.4))
            slice = slice.slice(0, lastSpace);
    }

    const trimmed = slice.replace(/[\s,;:\-–—(]+$/, '').trim();
    if (!trimmed)
        return `${cleaned.slice(0, limit).trimEnd()}…`;
    if (/[.!?…]$/.test(trimmed))
        return trimmed;
    return `${trimmed}…`;
}

/**
 * Attempts to parse an area-prefixed release note line (e.g. `**Nomon Inset**: ...`,
 * `Clip — ...`, or `Inset: ...`).
 *
 * @param {string} line
 * @returns {{ title: string, description: string } | null}
 */
function parseAreaPrefixedLine(line) {
    let match = BOLD_AREA_PREFIX_PATTERN.exec(line);
    if (!match)
        match = DASH_AREA_PREFIX_PATTERN.exec(line);
    if (!match)
        match = KNOWN_AREA_PREFIX_PATTERN.exec(line);
    if (!match)
        return null;

    const title = normalizeAreaTitle(match[1]);
    const description = truncateDescription(stripInlineMarkdown(match[2]), MAX_DESCRIPTION_LENGTH);
    if (!title || !description)
        return null;
    if (PLACEHOLDER_PATTERNS.some(rx => rx.test(title) || rx.test(description)))
        return null;

    return {title, description};
}

/**
 * Checks whether an ISO date string (YYYY-MM-DD) is a valid calendar date.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isValidIsoDate(value) {
    if (typeof value !== 'string')
        return false;
    const match = ISO_DATE_PATTERN.exec(value);
    if (!match)
        return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31)
        return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
}

/**
 * Returns true if the normalized repository-relative path is a live public
 * website asset (docs/index.html, docs/app.js, docs/styles.css, docs/assets/*,
 * or docs/js/*).
 *
 * @param {string} path
 * @returns {boolean}
 */
function isLiveWebsitePath(path) {
    return LIVE_WEBSITE_FILES.has(path) ||
        LIVE_WEBSITE_PREFIXES.some(prefix => path.startsWith(prefix));
}

/**
 * Returns true if the normalized repository-relative path is internal-only
 * (tests/, scripts/, .github/, docs/updates.json, or non-live docs/ files).
 *
 * @param {string} path
 * @returns {boolean}
 */
function isInternalOnlyPath(path) {
    if (INTERNAL_ONLY_PREFIXES.some(prefix => path.startsWith(prefix)))
        return true;
    if (path.startsWith('docs/'))
        return !isLiveWebsitePath(path);
    return false;
}

/**
 * Returns true if the PR only touches internal paths
 * (tests/, scripts/, .github/, docs/updates.json, or non-live docs/ files)
 * or has no changed files.
 *
 * @param {string[]} changedFiles
 * @returns {boolean}
 */
export function isInternalOnlyChange(changedFiles) {
    if (!Array.isArray(changedFiles))
        return true;

    const normalized = changedFiles
        .map(normalizePath)
        .filter(Boolean);

    if (normalized.length === 0)
        return true;

    return normalized.every(isInternalOnlyPath);
}

/**
 * Infers a concise area title from changed repository file paths or PR title.
 *
 * @param {string[]} changedFiles
 * @param {string} [prTitle]
 * @returns {string}
 */
export function inferAreaTitle(changedFiles = [], prTitle = '') {
    const areas = [];
    const seen = new Set();

    for (const rawPath of Array.isArray(changedFiles) ? changedFiles : []) {
        const path = normalizePath(rawPath);
        let slug = null;

        const extMatch = /^extensions\/([^/]+)\//.exec(path);
        if (extMatch) {
            slug = extMatch[1].toLowerCase();
        } else if (path.startsWith('tools/manager')) {
            slug = 'manager';
        } else if (path.startsWith('tools/focus')) {
            slug = 'focus';
        } else if (isLiveWebsitePath(path)) {
            slug = 'website';
        }

        if (slug && AREA_DISPLAY_NAMES.has(slug) && !seen.has(slug)) {
            seen.add(slug);
            areas.push(AREA_DISPLAY_NAMES.get(slug));
        }
    }

    if (areas.length === 1)
        return areas[0];
    if (areas.length === 2)
        return `${areas[0]} & ${areas[1]}`;
    if (areas.length > 2)
        return 'Nomon Suite';

    const cleanedPr = cleanSingleLine(
        String(prTitle ?? '')
            .replace(/^(?:feat|fix|polish|perf|chore|refactor|docs)(?:\([^)]*\))?:\s*/i, '')
    );
    if (cleanedPr.length >= 2 && cleanedPr.length <= 60)
        return cleanedPr;

    return 'Nomon Suite';
}

/**
 * Coalesces parsed release note entries sharing the same normalized title
 * (case-insensitive) in order, deduplicating identical or substring descriptions.
 *
 * @param {Array<{ title: string, description: string }>} entries
 * @returns {Array<{ title: string, description: string }>}
 */
function coalesceParsedNotes(entries) {
    const coalesced = [];
    const byKey = new Map();
    for (const entry of entries) {
        const key = entry.title.toLowerCase();
        if (byKey.has(key)) {
            const existing = byKey.get(key);
            const existingLower = existing.description.toLowerCase();
            const incomingLower = entry.description.toLowerCase();
            if (existingLower !== incomingLower && !existingLower.includes(incomingLower)) {
                existing.description = truncateDescription(
                    `${ensureTerminalPunctuation(existing.description)} ${ensureTerminalPunctuation(entry.description)}`,
                    MAX_DESCRIPTION_LENGTH
                );
            }
        } else {
            const copy = {title: entry.title, description: entry.description};
            byKey.set(key, copy);
            coalesced.push(copy);
        }
    }
    return coalesced;
}

/**
 * Extracts and parses the `## Release Note` section from a PR description into
 * one or more `{ title, description }` entries. Supports:
 * - Single or multi-block structured `Title:` / `Description:` entries
 * - Multi-bullet area-prefixed notes (e.g. `- **Nomon Inset**: ...`)
 * - Inline `Title — Description` notes
 * - Plain prose or plain bullet lists (with inferred area title)
 *
 * Every returned entry is stripped of simple inline Markdown and safely bounded
 * within `MAX_TITLE_LENGTH` and `MAX_DESCRIPTION_LENGTH`.
 *
 * @param {string} prBody
 * @param {{ prTitle?: string, changedFiles?: string[] }} [context]
 * @returns {Array<{ title: string, description: string }>}
 */
export function parseReleaseNotes(prBody, context = {}) {
    if (typeof prBody !== 'string' || !prBody.trim())
        return [];

    const normalizedBody = prBody.replace(/\r\n?/g, '\n');
    const headingRegex = /^##[ \t]+Release[ \t]+Notes?[ \t]*$/im;
    const match = headingRegex.exec(normalizedBody);
    if (!match)
        return [];

    const afterHeading = normalizedBody.slice(match.index + match[0].length);
    const nextHeading = /^#{1,6}[ \t]+/m.exec(afterHeading);
    let section = nextHeading ? afterHeading.slice(0, nextHeading.index) : afterHeading;

    // Strip HTML comments (including multiline comments)
    section = section.replace(/<!--[\s\S]*?-->/g, '');

    // Stop at a Markdown horizontal rule (e.g., trailing automated PR footers)
    const horizontalRule = /^[ \t]*(?:---+|\*\*\*+|___+)[ \t]*$/m.exec(section);
    if (horizontalRule)
        section = section.slice(0, horizontalRule.index);

    const rawLines = section
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

    if (rawLines.length === 0)
        return [];

    const joinedCheck = cleanSingleLine(rawLines.join(' '));
    if (!joinedCheck || PLACEHOLDER_PATTERNS.some(rx => rx.test(joinedCheck)))
        return [];

    let hasExplicitFields = false;
    let sawBulletLine = false;
    const blocks = [];
    let currentBlock = {title: '', descLines: []};

    for (const rawLine of rawLines) {
        if (/^[-*]\s+/.test(rawLine))
            sawBulletLine = true;
        const line = rawLine.replace(/^[-*]\s+/, '').trim();
        if (!line)
            continue;

        const titleMatch = /^(?:\*\*)?Title(?:\*\*)?\s*:\s*(.+)$/i.exec(line);
        if (titleMatch) {
            hasExplicitFields = true;
            const parsedTitle = normalizeAreaTitle(titleMatch[1]);
            if (currentBlock.title || currentBlock.descLines.length > 0) {
                blocks.push(currentBlock);
                currentBlock = {title: parsedTitle, descLines: []};
            } else {
                currentBlock.title = parsedTitle;
            }
            continue;
        }

        const descMatch = /^(?:\*\*)?Description(?:\*\*)?\s*:\s*(.+)$/i.exec(line);
        if (descMatch) {
            hasExplicitFields = true;
            currentBlock.descLines.push(cleanSingleLine(descMatch[1]));
            continue;
        }

        currentBlock.descLines.push(line);
    }

    if (currentBlock.title || currentBlock.descLines.length > 0)
        blocks.push(currentBlock);

    if (hasExplicitFields) {
        const parsedEntries = [];
        for (const block of blocks) {
            if (block.descLines.length === 0)
                continue;
            const description = truncateDescription(
                stripInlineMarkdown(block.descLines.join(' ')),
                MAX_DESCRIPTION_LENGTH
            );
            if (!description || PLACEHOLDER_PATTERNS.some(rx => rx.test(description)))
                continue;

            const resolvedTitle = block.title || truncateTitle(
                inferAreaTitle(context.changedFiles, context.prTitle),
                MAX_TITLE_LENGTH
            );
            if (!resolvedTitle || PLACEHOLDER_PATTERNS.some(rx => rx.test(resolvedTitle)))
                continue;

            parsedEntries.push({
                title: resolvedTitle,
                description,
            });
        }
        return coalesceParsedNotes(parsedEntries);
    }

    const descLines = blocks.length > 0 ? blocks[0].descLines : [];
    if (descLines.length === 0)
        return [];

    // Multi-line or single-line area-prefixed bullets (when no explicit Title/Description fields)
    const parsedPerLine = descLines.map(parseAreaPrefixedLine);
    if (parsedPerLine.every(Boolean))
        return coalesceParsedNotes(parsedPerLine);

    const joinedDesc = sawBulletLine && descLines.length > 1
        ? descLines.map(line => ensureTerminalPunctuation(stripInlineMarkdown(line))).join(' ')
        : stripInlineMarkdown(descLines.join(' '));
    const description = truncateDescription(joinedDesc, MAX_DESCRIPTION_LENGTH);
    if (!description || PLACEHOLDER_PATTERNS.some(rx => rx.test(description)))
        return [];

    const resolvedTitle = truncateTitle(
        inferAreaTitle(context.changedFiles, context.prTitle),
        MAX_TITLE_LENGTH
    );
    if (!resolvedTitle || PLACEHOLDER_PATTERNS.some(rx => rx.test(resolvedTitle)))
        return [];

    return [{
        title: resolvedTitle,
        description,
    }];
}

/**
 * Extracts and parses the `## Release Note` section from a PR description.
 * Returns `{ title, description }` or `null` when missing, empty, or placeholder-only.
 * If multiple area-prefixed bullets are present, returns a safely truncated combined summary.
 *
 * @param {string} prBody
 * @param {{ prTitle?: string, changedFiles?: string[] }} [context]
 * @returns {{ title: string, description: string } | null}
 */
export function parseReleaseNote(prBody, context = {}) {
    const notes = parseReleaseNotes(prBody, context);
    if (notes.length === 0)
        return null;
    if (notes.length === 1)
        return notes[0];

    const combinedTitle = truncateTitle(
        inferAreaTitle(context.changedFiles, context.prTitle),
        MAX_TITLE_LENGTH
    );
    const combinedDesc = truncateDescription(
        notes.map(n => `${n.title}: ${ensureTerminalPunctuation(n.description)}`).join(' '),
        MAX_DESCRIPTION_LENGTH
    );
    return {
        title: combinedTitle,
        description: combinedDesc,
    };
}

/**
 * Normalizes an optional git commit SHA (7–40 hex chars) to lowercase.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeCommitSha(value) {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    if (!COMMIT_SHA_PATTERN.test(trimmed))
        return undefined;
    return trimmed.toLowerCase();
}

function getCommitDedupeKey(sha) {
    const normalized = normalizeCommitSha(sha);
    return normalized ? normalized.slice(0, 7) : undefined;
}

/**
 * Resolves a concise area title from a conventional commit scope list
 * (e.g. `island,inset` -> `Island & Inset`, `clip,file,shelf` -> `Clip, File & Shelf`,
 * `site` -> `Website`, `synergy` -> `Nomon Suite`).
 *
 * @param {string} rawScope
 * @returns {string | null}
 */
function inferAreaTitleFromScope(rawScope) {
    if (typeof rawScope !== 'string' || !rawScope.trim())
        return null;

    const tokens = rawScope
        .split(/[,/+]+/)
        .map(part => part.trim().toLowerCase())
        .filter(Boolean);

    if (tokens.length === 0)
        return null;

    if (tokens.includes('synergy') || tokens.includes('suite'))
        return 'Nomon Suite';

    const areas = [];
    const seen = new Set();
    for (const token of tokens) {
        const slug = token === 'site' ? 'website' : token;
        if (AREA_DISPLAY_NAMES.has(slug) && !seen.has(slug)) {
            seen.add(slug);
            areas.push(AREA_DISPLAY_NAMES.get(slug));
        }
    }

    if (areas.length === 1)
        return areas[0];
    if (areas.length === 2)
        return `${areas[0]} & ${areas[1]}`;
    if (areas.length === 3)
        return `${areas[0]}, ${areas[1]} & ${areas[2]}`;
    if (areas.length > 3)
        return 'Nomon Suite';

    return null;
}

/**
 * Extracts user-facing changelog entries from a direct-to-`main` commit.
 * Skips automation bots, merge commits, squash-merged PR commits (`(#123)`),
 * internal-only file changes, and non-feature commit types (`chore`, `ci`,
 * `test`, `refactor`, `style`, `build`, `fix`, `revert`, non-site `docs`).
 *
 * If the commit body includes a `## Release Note` section, it is parsed with
 * `parseReleaseNotes()`. Otherwise, conventional `feat(...)` and `docs(site)`
 * subjects are converted into a clean, bounded changelog entry.
 *
 * @param {{
 *   sha?: string,
 *   subject?: string,
 *   body?: string,
 *   author?: string,
 *   changedFiles?: string[],
 * }} commit
 * @returns {Array<{ title: string, description: string }>}
 */
export function parseDirectCommitNotes(commit = {}) {
    const author = cleanSingleLine(commit?.author);
    if (author && BOT_AUTHOR_PATTERN.test(author))
        return [];

    const subject = cleanSingleLine(commit?.subject);
    if (!subject)
        return [];
    if (MERGE_COMMIT_SUBJECT_PATTERN.test(subject) || PR_SUFFIX_SUBJECT_PATTERN.test(subject))
        return [];

    const changedFiles = Array.isArray(commit?.changedFiles) ? commit.changedFiles : [];
    if (isInternalOnlyChange(changedFiles))
        return [];

    const body = typeof commit?.body === 'string' ? commit.body : '';
    if (body.trim()) {
        const explicitNotes = parseReleaseNotes(body, {prTitle: subject, changedFiles});
        if (explicitNotes.length > 0)
            return explicitNotes;
    }

    let scope = '';
    let summary = '';
    const featMatch = CONVENTIONAL_DIRECT_FEAT_PATTERN.exec(subject);
    if (featMatch) {
        scope = featMatch[1] || '';
        summary = featMatch[3] || '';
    } else {
        const siteDocsMatch = CONVENTIONAL_DIRECT_SITE_DOCS_PATTERN.exec(subject);
        if (!siteDocsMatch)
            return [];
        scope = siteDocsMatch[1] || 'website';
        summary = siteDocsMatch[3] || '';
    }

    const strippedSummary = stripInlineMarkdown(summary);
    if (!strippedSummary || PLACEHOLDER_PATTERNS.some(rx => rx.test(strippedSummary)))
        return [];

    const capitalized = strippedSummary[0].toUpperCase() + strippedSummary.slice(1);
    const description = truncateDescription(ensureTerminalPunctuation(capitalized), MAX_DESCRIPTION_LENGTH);
    if (
        description.length < MIN_DESCRIPTION_LENGTH ||
        TRAILING_ELLIPSIS_PATTERN.test(description) ||
        containsRawHtmlTag(description) ||
        scanOpsecViolations(description).length > 0
    )
        return [];

    const title = truncateTitle(
        inferAreaTitleFromScope(scope) || inferAreaTitle(changedFiles, subject),
        MAX_TITLE_LENGTH
    );
    if (
        title.length < MIN_TITLE_LENGTH ||
        TRAILING_ELLIPSIS_PATTERN.test(title) ||
        containsRawHtmlTag(title) ||
        scanOpsecViolations(title).length > 0
    )
        return [];

    return [{title, description}];
}

/**
 * Normalizes an update entry object while preserving optional `starred`, `pr`, and `commit` metadata.
 *
 * @param {object} item
 * @param {{ truncate?: boolean }} [options]
 * @returns {{ date: string, title: string, description: string, starred?: boolean, pr?: number, commit?: string }}
 */
function normalizeUpdateEntry(item, {truncate = false} = {}) {
    const out = {
        date: String(item?.date ?? '').trim(),
        title: truncate
            ? truncateTitle(item?.title, MAX_TITLE_LENGTH)
            : cleanSingleLine(item?.title),
        description: truncate
            ? truncateDescription(item?.description, MAX_DESCRIPTION_LENGTH)
            : cleanSingleLine(item?.description),
    };
    if (item?.starred === true)
        out.starred = true;
    if (Number.isInteger(item?.pr) && item.pr > 0)
        out.pr = item.pr;
    const normalizedCommit = normalizeCommitSha(item?.commit);
    if (normalizedCommit !== undefined)
        out.commit = normalizedCommit;
    return out;
}

const CLI_VALUE_OPTIONS = new Set([
    'file',
    'updates',
    'date',
    'pr-number',
    'pr-title',
    'pr-body',
    'pr-body-file',
    'commit-sha',
    'commit-subject',
    'commit-body',
    'commit-body-file',
    'commit-author',
    'files',
    'files-file',
]);

const CLI_BOOLEAN_FLAGS = new Set([
    'apply',
    'apply-commit',
    'validate',
    'help',
]);

/**
 * Parses update-changelog CLI arguments safely without allowing option-like
 * values (such as `--pr-title "--validate"`) to be misinterpreted as flags.
 *
 * Supports `--key value`, `--key=value`, boolean flags, and `--` end-of-options.
 *
 * @param {string[]} argv
 * @returns {Record<string, string | boolean | string[]> & { _: string[] }}
 */
export function parseCliArgs(argv) {
    const tokens = Array.isArray(argv) ? argv : [];
    const args = {_: []};
    let endOfOptions = false;

    for (let i = 0; i < tokens.length; i++) {
        const token = String(tokens[i]);
        if (endOfOptions) {
            args._.push(token);
            continue;
        }
        if (token === '--') {
            endOfOptions = true;
            continue;
        }
        if (!token.startsWith('--') || token.length === 2) {
            args._.push(token);
            continue;
        }

        const raw = token.slice(2);
        const eqIndex = raw.indexOf('=');
        if (eqIndex !== -1) {
            const key = raw.slice(0, eqIndex);
            const value = raw.slice(eqIndex + 1);
            args[key] = value;
            continue;
        }

        const key = raw;
        if (CLI_VALUE_OPTIONS.has(key)) {
            if (i + 1 < tokens.length) {
                args[key] = String(tokens[i + 1]);
                i += 1;
            } else {
                args[key] = '';
            }
            continue;
        }

        if (CLI_BOOLEAN_FLAGS.has(key)) {
            args[key] = true;
            continue;
        }

        const next = tokens[i + 1];
        if (next !== undefined && !String(next).startsWith('--')) {
            args[key] = String(next);
            i += 1;
        } else {
            args[key] = true;
        }
    }

    return args;
}

/**
 * Internal single-entry upsert helper. When `checkExistingPr` is false,
 * sibling entries from the same PR in a batch can all be inserted without
 * overwriting or suppressing one another.
 *
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} entries
 * @param {{ date: string, title: string, description: string, starred?: boolean, pr?: number }} newEntry
 * @param {{ checkExistingPr?: boolean }} [options]
 * @returns {{ entries: Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>, changed: boolean, action: 'inserted' | 'merged' | 'unchanged' }}
 */
function upsertSingleEntry(entries, newEntry, {checkExistingPr = true, checkExistingCommit = true} = {}) {
    const list = Array.isArray(entries)
        ? entries.map(item => normalizeUpdateEntry(item))
        : [];

    const incoming = normalizeUpdateEntry(newEntry, {truncate: true});
    const targetKey = incoming.title.toLowerCase();
    const incomingLower = incoming.description.toLowerCase();
    const incomingCommitKey = getCommitDedupeKey(incoming.commit);

    const samePrIndex = checkExistingPr && incoming.pr !== undefined
        ? list.findIndex(item => item.pr === incoming.pr)
        : -1;
    const sameCommitIndex = checkExistingCommit && incomingCommitKey !== undefined
        ? list.findIndex(item => getCommitDedupeKey(item.commit) === incomingCommitKey)
        : -1;
    const sameContentIndex = list.findIndex(
        item => item.title.toLowerCase() === targetKey && item.description.toLowerCase() === incomingLower
    );
    const sameDaySameTitleIndices = [];
    for (let i = 0; i < list.length; i++) {
        if (list[i].date === incoming.date && list[i].title.toLowerCase() === targetKey)
            sameDaySameTitleIndices.push(i);
    }

    let action = 'inserted';
    let changed = true;

    if (samePrIndex !== -1 || sameCommitIndex !== -1 || sameContentIndex !== -1) {
        action = 'unchanged';
        changed = false;
    } else if (sameDaySameTitleIndices.some(idx => {
        const existingLower = list[idx].description.toLowerCase();
        return existingLower === incomingLower || existingLower.includes(incomingLower);
    })) {
        action = 'unchanged';
        changed = false;
    } else if (sameDaySameTitleIndices.length > 0) {
        let mergeIndex = -1;
        let combinedDesc = '';
        for (const idx of sameDaySameTitleIndices) {
            const candidate = `${ensureTerminalPunctuation(list[idx].description)} ${ensureTerminalPunctuation(incoming.description)}`;
            if (candidate.length <= MAX_DESCRIPTION_LENGTH) {
                mergeIndex = idx;
                combinedDesc = candidate;
                break;
            }
        }

        if (mergeIndex !== -1) {
            const existing = list[mergeIndex];
            const merged = {
                ...existing,
                description: combinedDesc,
            };
            if (incoming.starred === true)
                merged.starred = true;
            if (incoming.pr !== undefined && merged.pr === undefined)
                merged.pr = incoming.pr;
            if (incoming.commit !== undefined && merged.commit === undefined)
                merged.commit = incoming.commit;
            list[mergeIndex] = merged;
            action = 'merged';
        } else {
            list.unshift(incoming);
            action = 'inserted';
        }
    } else {
        list.unshift(incoming);
    }

    // Stable sort by date descending (newest first)
    const indexed = list.map((item, idx) => ({item, idx}));
    indexed.sort((a, b) => {
        const cmp = b.item.date.localeCompare(a.item.date);
        return cmp !== 0 ? cmp : a.idx - b.idx;
    });

    return {
        entries: indexed.map(x => x.item),
        changed,
        action,
    };
}

/**
 * Inserts or merges an update entry into an existing list of updates.
 * Same-day entries with the same title (case-insensitive) are merged when the
 * combined description fits within `MAX_DESCRIPTION_LENGTH`; otherwise the
 * incoming update is inserted as a separate entry so release notes are never
 * silently dropped or truncated. Existing optional metadata (`starred`, `pr`)
 * is preserved, and entries matching an already-recorded `pr` number or
 * identical title + description are skipped. Result is sorted newest-first.
 *
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} entries
 * @param {{ date: string, title: string, description: string, starred?: boolean, pr?: number }} newEntry
 * @returns {{ entries: Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>, changed: boolean, action: 'inserted' | 'merged' | 'unchanged' }}
 */
export function upsertUpdateEntry(entries, newEntry) {
    return upsertSingleEntry(entries, newEntry, {checkExistingPr: true});
}

/**
 * Inserts or merges multiple update entries into an existing list while preserving
 * incoming visual order for newly inserted same-day entries and forward merge order
 * for duplicate same-day titles.
 *
 * PR deduplication is snapshotted against the initial `entries` list so all bullets
 * from a newly merged PR are preserved while re-applying an already-recorded PR
 * remains idempotent.
 *
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} entries
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} newEntries
 * @returns {{ entries: Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>, changed: boolean, actions: Array<{ title: string, date: string, action: 'inserted' | 'merged' | 'unchanged' }> }}
 */
export function upsertUpdateEntries(entries, newEntries) {
    const incomingList = Array.isArray(newEntries) ? newEntries : [];
    const coalesced = [];
    const byKey = new Map();

    for (const raw of incomingList) {
        const item = normalizeUpdateEntry(raw, {truncate: true});
        const key = `${item.date}::${item.title.toLowerCase()}`;
        const bucket = byKey.get(key);
        if (bucket) {
            const incomingLower = item.description.toLowerCase();
            if (bucket.some(existing => {
                const existingLower = existing.description.toLowerCase();
                return existingLower === incomingLower || existingLower.includes(incomingLower);
            }))
                continue;

            const samePrExisting = item.pr !== undefined
                ? bucket.find(existing => existing.pr === item.pr)
                : undefined;
            if (samePrExisting) {
                samePrExisting.description = truncateDescription(
                    `${ensureTerminalPunctuation(samePrExisting.description)} ${ensureTerminalPunctuation(item.description)}`,
                    MAX_DESCRIPTION_LENGTH
                );
                if (item.starred === true)
                    samePrExisting.starred = true;
                continue;
            }

            let mergedIntoExisting = false;
            for (const existing of bucket) {
                const candidate = `${ensureTerminalPunctuation(existing.description)} ${ensureTerminalPunctuation(item.description)}`;
                if (candidate.length <= MAX_DESCRIPTION_LENGTH) {
                    existing.description = candidate;
                    if (item.starred === true)
                        existing.starred = true;
                    if (item.pr !== undefined && existing.pr === undefined)
                        existing.pr = item.pr;
                    mergedIntoExisting = true;
                    break;
                }
            }
            if (!mergedIntoExisting) {
                bucket.push(item);
                coalesced.push(item);
            }
        } else {
            byKey.set(key, [item]);
            coalesced.push(item);
        }
    }

    const initialEntries = Array.isArray(entries) ? entries : [];
    const existingPrs = new Set();
    const existingCommits = new Set();
    for (const entry of initialEntries) {
        if (Number.isInteger(entry?.pr) && entry.pr > 0)
            existingPrs.add(entry.pr);
        const commitKey = getCommitDedupeKey(entry?.commit);
        if (commitKey !== undefined)
            existingCommits.add(commitKey);
    }

    let current = initialEntries;
    let anyChanged = false;
    const actions = [];

    // Apply in reverse order so newly inserted entries preserve their original top-to-bottom order
    for (let i = coalesced.length - 1; i >= 0; i--) {
        const item = coalesced[i];
        const itemCommitKey = getCommitDedupeKey(item.commit);
        if (
            (item.pr !== undefined && existingPrs.has(item.pr)) ||
            (itemCommitKey !== undefined && existingCommits.has(itemCommitKey))
        ) {
            actions.unshift({title: item.title, date: item.date, action: 'unchanged'});
            continue;
        }
        const res = upsertSingleEntry(current, item, {checkExistingPr: false, checkExistingCommit: false});
        current = res.entries;
        if (res.changed)
            anyChanged = true;
        actions.unshift({title: item.title, date: item.date, action: res.action});
    }

    return {
        entries: current,
        changed: anyChanged,
        actions,
    };
}

/**
 * Scans a string for OPSEC violations.
 *
 * @param {string} text
 * @returns {string[]} List of matched violation descriptions
 */
export function scanOpsecViolations(text) {
    const violations = [];
    const value = String(text ?? '');
    for (const rule of OPSEC_RULES) {
        if (rule.pattern.test(value))
            violations.push(rule.name);
    }
    return violations;
}

/**
 * Applies a bounded retention window to newest-first changelog entries while
 * always preserving `starred: true` entries in chronological order.
 *
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} entries
 * @param {number} [maxEntries]
 * @returns {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>}
 */
export function applyRetentionWindow(entries, maxEntries = UPDATES_RETENTION_LIMIT) {
    const list = Array.isArray(entries) ? entries.slice() : [];
    const cap = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : UPDATES_RETENTION_LIMIT;
    if (list.length <= cap)
        return list;

    let starredCount = 0;
    for (const entry of list) {
        if (entry?.starred === true)
            starredCount += 1;
    }

    const nonStarredBudget = Math.max(0, cap - starredCount);
    let keptNonStarred = 0;
    const retained = [];
    for (const entry of list) {
        if (entry?.starred === true) {
            retained.push(entry);
        } else if (keptNonStarred < nonStarredBudget) {
            retained.push(entry);
            keptNonStarred += 1;
        }
    }
    return retained;
}

/**
 * Splits changelog entries into a compact recent summary object and an archive
 * array while enforcing bounded retention (preserving `starred: true` entries).
 *
 * @param {Array<{ date: string, title: string, description: string, starred?: boolean, pr?: number }>} entries
 * @param {{ recentLimit?: number, maxEntries?: number, archiveUrl?: string }} [options]
 * @returns {{ summary: { totalCount: number, archiveUrl?: string, entries: Array<object> }, archive: Array<object>, retained: Array<object> }}
 */
export function splitUpdatesPayload(entries, options = {}) {
    const recentLimit = Number.isInteger(options.recentLimit) && options.recentLimit > 0
        ? options.recentLimit
        : UPDATES_RECENT_LIMIT;
    const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0
        ? options.maxEntries
        : UPDATES_RETENTION_LIMIT;
    const archiveUrl = typeof options.archiveUrl === 'string' && options.archiveUrl.trim()
        ? options.archiveUrl.trim()
        : DEFAULT_ARCHIVE_URL;

    const retained = applyRetentionWindow(entries, maxEntries);
    const recent = retained.slice(0, recentLimit);
    const archive = retained.slice(recentLimit);
    const summary = {
        totalCount: retained.length,
        ...(archive.length > 0 ? {archiveUrl} : {}),
        entries: recent,
    };

    return {summary, archive, retained};
}

/**
 * Merges a summary object (or legacy plain array) and an optional archive array
 * into a single flat list of changelog entries.
 *
 * @param {unknown} summaryOrArray
 * @param {unknown} [archiveArray]
 * @returns {Array<object>}
 */
export function mergeUpdatesPayload(summaryOrArray, archiveArray = []) {
    if (Array.isArray(summaryOrArray))
        return summaryOrArray.slice();
    if (summaryOrArray && typeof summaryOrArray === 'object' && Array.isArray(summaryOrArray.entries)) {
        const archive = Array.isArray(archiveArray) ? archiveArray : [];
        return [...summaryOrArray.entries, ...archive];
    }
    return [];
}

/**
 * Validates the schema, ordering, uniqueness, and OPSEC cleanliness of
 * `docs/updates.json` (summary object or legacy array) and optional
 * `docs/updates-archive.json` array data.
 *
 * @param {unknown} data
 * @param {{ archive?: unknown }} [options]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateUpdatesData(data, options = {}) {
    const errors = [];
    const hasArchiveOption = Object.prototype.hasOwnProperty.call(options, 'archive') && options.archive !== undefined;
    let combinedEntries = null;

    if (Array.isArray(data)) {
        combinedEntries = data;
    } else if (data && typeof data === 'object' && !Array.isArray(data)) {
        const allowedRootKeys = new Set(['totalCount', 'archiveUrl', 'entries']);
        for (const key of Object.keys(data)) {
            if (!allowedRootKeys.has(key))
                errors.push(`Summary root: unexpected property "${key}".`);
        }

        const {totalCount, archiveUrl, entries} = data;
        if (!Array.isArray(entries)) {
            errors.push('Summary root: "entries" must be a JSON array of update entries.');
        } else if (entries.length > UPDATES_RECENT_LIMIT) {
            errors.push(`Summary root: "entries" must contain at most ${UPDATES_RECENT_LIMIT} recent entries.`);
        }

        if (!Number.isInteger(totalCount) || totalCount < 0) {
            errors.push('Summary root: "totalCount" must be a non-negative integer.');
        } else if (Array.isArray(entries) && totalCount < entries.length) {
            errors.push(`Summary root: "totalCount" (${totalCount}) cannot be smaller than entries.length (${entries.length}).`);
        }

        const hasMoreThanRecent = Number.isInteger(totalCount) && Array.isArray(entries) && totalCount > entries.length;
        if (archiveUrl !== undefined) {
            if (typeof archiveUrl !== 'string') {
                errors.push('Summary root: "archiveUrl" must be a string when present.');
            } else if (archiveUrl.trim()) {
                const trimmedUrl = archiveUrl.trim();
                if (!trimmedUrl.startsWith('./') || trimmedUrl.includes('..') || /^(?:https?:)?\/\//i.test(trimmedUrl))
                    errors.push('Summary root: "archiveUrl" must be a safe local relative path starting with "./".');
                for (const violation of scanOpsecViolations(trimmedUrl))
                    errors.push(`Summary root: OPSEC violation in archiveUrl (${violation}).`);
            }
        }

        if (hasMoreThanRecent && (typeof archiveUrl !== 'string' || !archiveUrl.trim()))
            errors.push('Summary root: "archiveUrl" is required when totalCount exceeds entries.length.');
        if (!hasMoreThanRecent && typeof archiveUrl === 'string' && archiveUrl.trim())
            errors.push('Summary root: "archiveUrl" must be omitted or empty when totalCount <= entries.length.');

        let archiveEntries = [];
        if (hasArchiveOption) {
            if (!Array.isArray(options.archive)) {
                errors.push('Archive root: must be a JSON array of update entries.');
            } else {
                archiveEntries = options.archive;
                if (Array.isArray(entries) && Number.isInteger(totalCount) && entries.length + archiveEntries.length !== totalCount) {
                    errors.push(
                        `Summary/archive count mismatch: entries (${entries.length}) + archive (${archiveEntries.length}) !== totalCount (${totalCount}).`
                    );
                }
            }
        }

        combinedEntries = Array.isArray(entries) ? [...entries, ...archiveEntries] : [];
    } else {
        return {
            valid: false,
            errors: ['Root value must be a JSON array or summary object with an "entries" array.'],
        };
    }

    const allowedKeys = new Set(['date', 'title', 'description', 'starred', 'pr', 'commit']);
    const seenEntries = new Set();
    const seenPrTitles = new Set();
    const seenCommitTitles = new Set();
    let prevDate = null;

    combinedEntries.forEach((entry, index) => {
        const prefix = `Entry #${index + 1}`;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            errors.push(`${prefix}: must be a plain object.`);
            return;
        }

        for (const key of Object.keys(entry)) {
            if (!allowedKeys.has(key))
                errors.push(`${prefix}: unexpected property "${key}".`);
        }

        const {date, title, description, starred, pr, commit} = entry;

        if (starred !== undefined && typeof starred !== 'boolean')
            errors.push(`${prefix}: "starred" must be a boolean.`);

        if (pr !== undefined && (!Number.isInteger(pr) || pr <= 0))
            errors.push(`${prefix}: "pr" must be a positive integer.`);

        if (commit !== undefined && (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(commit)))
            errors.push(`${prefix}: "commit" must be a lowercase 7-40 character hexadecimal SHA.`);

        if (!isValidIsoDate(date)) {
            errors.push(`${prefix}: "date" must be a valid YYYY-MM-DD calendar date.`);
        } else {
            if (prevDate !== null && date > prevDate)
                errors.push(`${prefix}: dates must be sorted newest-first (${date} appears after ${prevDate}).`);
            prevDate = date;
        }

        if (typeof title !== 'string' || !title.trim()) {
            errors.push(`${prefix}: "title" must be a non-empty string.`);
        } else {
            const trimmedTitle = title.trim();
            if (/[\r\n]/.test(title))
                errors.push(`${prefix}: "title" must be single-line.`);
            if (trimmedTitle.length < MIN_TITLE_LENGTH || trimmedTitle.length > MAX_TITLE_LENGTH)
                errors.push(`${prefix}: "title" length must be between ${MIN_TITLE_LENGTH} and ${MAX_TITLE_LENGTH} characters.`);
            if (TRAILING_ELLIPSIS_PATTERN.test(trimmedTitle))
                errors.push(`${prefix}: "title" must not be truncated with a trailing ellipsis.`);
            if (containsRawHtmlTag(title))
                errors.push(`${prefix}: "title" must not contain raw HTML tags.`);
            for (const violation of scanOpsecViolations(title))
                errors.push(`${prefix}: OPSEC violation in title (${violation}).`);
        }

        if (typeof description !== 'string' || !description.trim()) {
            errors.push(`${prefix}: "description" must be a non-empty string.`);
        } else {
            const trimmedDescription = description.trim();
            if (/[\r\n]/.test(description))
                errors.push(`${prefix}: "description" must be single-line.`);
            if (trimmedDescription.length < MIN_DESCRIPTION_LENGTH || trimmedDescription.length > MAX_DESCRIPTION_LENGTH)
                errors.push(`${prefix}: "description" length must be between ${MIN_DESCRIPTION_LENGTH} and ${MAX_DESCRIPTION_LENGTH} characters.`);
            if (TRAILING_ELLIPSIS_PATTERN.test(trimmedDescription))
                errors.push(`${prefix}: "description" must not be truncated with a trailing ellipsis.`);
            if (containsRawHtmlTag(description))
                errors.push(`${prefix}: "description" must not contain raw HTML tags.`);
            for (const violation of scanOpsecViolations(description))
                errors.push(`${prefix}: OPSEC violation in description (${violation}).`);
        }

        if (
            typeof date === 'string' &&
            typeof title === 'string' && title.trim() &&
            typeof description === 'string' && description.trim()
        ) {
            const contentKey = `${date}::${title.trim().toLowerCase()}::${description.trim().toLowerCase()}`;
            if (seenEntries.has(contentKey))
                errors.push(`${prefix}: duplicate entry for "${title.trim()}" on ${date}.`);
            seenEntries.add(contentKey);
        }

        if (Number.isInteger(pr) && pr > 0 && typeof title === 'string' && title.trim()) {
            const prTitleKey = `${pr}::${title.trim().toLowerCase()}`;
            if (seenPrTitles.has(prTitleKey))
                errors.push(`${prefix}: duplicate entry for PR #${pr} and "${title.trim()}".`);
            seenPrTitles.add(prTitleKey);
        }

        const commitKey = getCommitDedupeKey(commit);
        if (commitKey !== undefined && typeof title === 'string' && title.trim()) {
            const commitTitleKey = `${commitKey}::${title.trim().toLowerCase()}`;
            if (seenCommitTitles.has(commitTitleKey))
                errors.push(`${prefix}: duplicate entry for commit ${commitKey} and "${title.trim()}".`);
            seenCommitTitles.add(commitTitleKey);
        }
    });

    return {
        valid: errors.length === 0,
        errors,
    };
}
