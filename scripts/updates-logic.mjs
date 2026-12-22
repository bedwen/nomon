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
    'docs/',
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

const AREA_DISPLAY_NAMES = new Map([
    ['island', 'Island'],
    ['inset', 'Inset'],
    ['file', 'File'],
    ['clip', 'Clip'],
    ['focus', 'Focus'],
    ['salah', 'Salah'],
    ['manager', 'Manager'],
]);

const OPSEC_RULES = [
    {
        name: 'local filesystem path',
        pattern: /(?:^|[\s(`"'])(?:\/(?:home|tmp|Users|var|etc|root|app|opt|mnt)\/|~\/|[A-Za-z]:\\)/,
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
];

const HTML_TAG_PATTERN = /<\/?[a-z][^>]*>/i;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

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
 * Ensures a sentence ends with terminal punctuation.
 *
 * @param {string} text
 * @returns {string}
 */
function ensureTerminalPunctuation(text) {
    const trimmed = cleanSingleLine(text);
    if (!trimmed)
        return '';
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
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
 * Returns true if the PR only touches internal directories
 * (tests/, scripts/, .github/, docs/) or has no changed files.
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

    return normalized.every(path =>
        INTERNAL_ONLY_PREFIXES.some(prefix => path.startsWith(prefix))
    );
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
 * Extracts and parses the `## Release Note` section from a PR description.
 * Returns `{ title, description }` or `null` when missing, empty, or placeholder-only.
 *
 * @param {string} prBody
 * @param {{ prTitle?: string, changedFiles?: string[] }} [context]
 * @returns {{ title: string, description: string } | null}
 */
export function parseReleaseNote(prBody, context = {}) {
    if (typeof prBody !== 'string' || !prBody.trim())
        return null;

    const normalizedBody = prBody.replace(/\r\n?/g, '\n');
    const headingRegex = /^##[ \t]+Release[ \t]+Note[ \t]*$/im;
    const match = headingRegex.exec(normalizedBody);
    if (!match)
        return null;

    const afterHeading = normalizedBody.slice(match.index + match[0].length);
    const nextHeading = /^##[ \t]+\S/m.exec(afterHeading);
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
        return null;

    const joinedCheck = cleanSingleLine(rawLines.join(' '));
    if (!joinedCheck || PLACEHOLDER_PATTERNS.some(rx => rx.test(joinedCheck)))
        return null;

    let title = '';
    const descLines = [];

    for (const rawLine of rawLines) {
        const line = rawLine.replace(/^[-*]\s+/, '').trim();
        if (!line)
            continue;

        const titleMatch = /^(?:\*\*)?Title(?:\*\*)?\s*:\s*(.+)$/i.exec(line);
        if (titleMatch && !title) {
            title = cleanSingleLine(titleMatch[1].replace(/^\*\*|\*\*$/g, ''));
            continue;
        }

        const descMatch = /^(?:\*\*)?Description(?:\*\*)?\s*:\s*(.+)$/i.exec(line);
        if (descMatch) {
            descLines.push(cleanSingleLine(descMatch[1]));
            continue;
        }

        descLines.push(line);
    }

    if (!title && descLines.length === 1) {
        const inlineMatch = /^([A-Za-z0-9 &/+-]{2,48})\s+[—–]\s+(.+)$/.exec(descLines[0]);
        if (inlineMatch) {
            title = cleanSingleLine(inlineMatch[1].replace(/^\*\*|\*\*$/g, ''));
            descLines[0] = cleanSingleLine(inlineMatch[2]);
        }
    }

    const description = cleanSingleLine(descLines.join(' '));
    if (!description || PLACEHOLDER_PATTERNS.some(rx => rx.test(description)))
        return null;

    const resolvedTitle = title || inferAreaTitle(context.changedFiles, context.prTitle);
    if (!resolvedTitle || PLACEHOLDER_PATTERNS.some(rx => rx.test(resolvedTitle)))
        return null;

    return {
        title: resolvedTitle,
        description,
    };
}

/**
 * Inserts or merges an update entry into an existing list of updates.
 * Same-day entries with the same title (case-insensitive) are merged cleanly
 * without duplicating identical descriptions. Result is sorted newest-first.
 *
 * @param {Array<{ date: string, title: string, description: string }>} entries
 * @param {{ date: string, title: string, description: string }} newEntry
 * @returns {{ entries: Array<{ date: string, title: string, description: string }>, changed: boolean, action: 'inserted' | 'merged' | 'unchanged' }}
 */
export function upsertUpdateEntry(entries, newEntry) {
    const list = Array.isArray(entries)
        ? entries.map(item => ({
            date: String(item.date ?? '').trim(),
            title: cleanSingleLine(item.title),
            description: cleanSingleLine(item.description),
        }))
        : [];

    const incoming = {
        date: String(newEntry?.date ?? '').trim(),
        title: cleanSingleLine(newEntry?.title),
        description: cleanSingleLine(newEntry?.description),
    };

    const targetKey = incoming.title.toLowerCase();
    const existingIndex = list.findIndex(
        item => item.date === incoming.date && item.title.toLowerCase() === targetKey
    );

    let action = 'inserted';
    let changed = true;

    if (existingIndex !== -1) {
        const existing = list[existingIndex];
        const existingLower = existing.description.toLowerCase();
        const incomingLower = incoming.description.toLowerCase();

        if (existingLower === incomingLower || existingLower.includes(incomingLower)) {
            action = 'unchanged';
            changed = false;
        } else {
            const mergedDesc = `${ensureTerminalPunctuation(existing.description)} ${ensureTerminalPunctuation(incoming.description)}`;
            list[existingIndex] = {
                date: existing.date,
                title: existing.title,
                description: mergedDesc,
            };
            action = 'merged';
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
 * Validates the schema, ordering, uniqueness, and OPSEC cleanliness of
 * `docs/updates.json` data.
 *
 * @param {unknown} data
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateUpdatesData(data) {
    const errors = [];

    if (!Array.isArray(data)) {
        return {
            valid: false,
            errors: ['Root value must be a JSON array of update entries.'],
        };
    }

    const allowedKeys = new Set(['date', 'title', 'description']);
    const seenPairs = new Set();
    let prevDate = null;

    data.forEach((entry, index) => {
        const prefix = `Entry #${index + 1}`;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            errors.push(`${prefix}: must be a plain object.`);
            return;
        }

        for (const key of Object.keys(entry)) {
            if (!allowedKeys.has(key))
                errors.push(`${prefix}: unexpected property "${key}".`);
        }

        const {date, title, description} = entry;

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
            if (/[\r\n]/.test(title))
                errors.push(`${prefix}: "title" must be single-line.`);
            if (title.trim().length < 2 || title.trim().length > 80)
                errors.push(`${prefix}: "title" length must be between 2 and 80 characters.`);
            if (HTML_TAG_PATTERN.test(title))
                errors.push(`${prefix}: "title" must not contain raw HTML tags.`);
            for (const violation of scanOpsecViolations(title))
                errors.push(`${prefix}: OPSEC violation in title (${violation}).`);
        }

        if (typeof description !== 'string' || !description.trim()) {
            errors.push(`${prefix}: "description" must be a non-empty string.`);
        } else {
            if (/[\r\n]/.test(description))
                errors.push(`${prefix}: "description" must be single-line.`);
            if (description.trim().length < 10 || description.trim().length > 360)
                errors.push(`${prefix}: "description" length must be between 10 and 360 characters.`);
            if (HTML_TAG_PATTERN.test(description))
                errors.push(`${prefix}: "description" must not contain raw HTML tags.`);
            for (const violation of scanOpsecViolations(description))
                errors.push(`${prefix}: OPSEC violation in description (${violation}).`);
        }

        if (typeof date === 'string' && typeof title === 'string' && title.trim()) {
            const pairKey = `${date}::${title.trim().toLowerCase()}`;
            if (seenPairs.has(pairKey))
                errors.push(`${prefix}: duplicate same-day entry for "${title.trim()}" on ${date}.`);
            seenPairs.add(pairKey);
        }
    });

    return {
        valid: errors.length === 0,
        errors,
    };
}
