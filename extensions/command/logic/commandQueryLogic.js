/**
 * extensions/command/logic/commandQueryLogic.js
 *
 * Pure, GI-free query parser and fuzzy matcher for Nomon Command:
 * - Category prefix parsing (apps, windows, system, calculator, units, clip, shelf, focus, file)
 * - Case-insensitive fuzzy subsequence matching with deterministic scoring
 * - Result metadata helpers for category labels and prefix hints
 */

export const MAX_QUERY_LENGTH = 256;

export const COMMAND_CATEGORIES = Object.freeze({
    APPS: 'apps',
    WINDOWS: 'windows',
    SYSTEM: 'system',
    CALCULATOR: 'calculator',
    UNITS: 'units',
    CLIP: 'clip',
    SHELF: 'shelf',
    FOCUS: 'focus',
    FILE: 'file',
});

export const CATEGORY_LABELS = Object.freeze({
    [COMMAND_CATEGORIES.APPS]: 'App',
    [COMMAND_CATEGORIES.WINDOWS]: 'Window',
    [COMMAND_CATEGORIES.SYSTEM]: 'System',
    [COMMAND_CATEGORIES.CALCULATOR]: 'Calculator',
    [COMMAND_CATEGORIES.UNITS]: 'Units',
    [COMMAND_CATEGORIES.CLIP]: 'Clip',
    [COMMAND_CATEGORIES.SHELF]: 'Shelf',
    [COMMAND_CATEGORIES.FOCUS]: 'Focus',
    [COMMAND_CATEGORIES.FILE]: 'File',
});

export const CATEGORY_PREFIX_HINTS = Object.freeze([
    Object.freeze({category: COMMAND_CATEGORIES.APPS, prefix: 'a:', label: 'Apps'}),
    Object.freeze({category: COMMAND_CATEGORIES.WINDOWS, prefix: 'w:', label: 'Windows'}),
    Object.freeze({category: COMMAND_CATEGORIES.CALCULATOR, prefix: '=', label: 'Calc'}),
    Object.freeze({category: COMMAND_CATEGORIES.UNITS, prefix: 'u:', label: 'Units'}),
    Object.freeze({category: COMMAND_CATEGORIES.SYSTEM, prefix: 's:', label: 'System'}),
    Object.freeze({category: COMMAND_CATEGORIES.CLIP, prefix: 'c:', label: 'Clip'}),
    Object.freeze({category: COMMAND_CATEGORIES.SHELF, prefix: 'sh:', label: 'Shelf'}),
    Object.freeze({category: COMMAND_CATEGORIES.FOCUS, prefix: 'f:', label: 'Focus'}),
    Object.freeze({category: COMMAND_CATEGORIES.FILE, prefix: 'fl:', label: 'File'}),
]);

const COLON_PREFIX_MAP = Object.freeze({
    a: COMMAND_CATEGORIES.APPS,
    app: COMMAND_CATEGORIES.APPS,
    apps: COMMAND_CATEGORIES.APPS,
    w: COMMAND_CATEGORIES.WINDOWS,
    win: COMMAND_CATEGORIES.WINDOWS,
    window: COMMAND_CATEGORIES.WINDOWS,
    windows: COMMAND_CATEGORIES.WINDOWS,
    s: COMMAND_CATEGORIES.SYSTEM,
    sys: COMMAND_CATEGORIES.SYSTEM,
    system: COMMAND_CATEGORIES.SYSTEM,
    calc: COMMAND_CATEGORIES.CALCULATOR,
    math: COMMAND_CATEGORIES.CALCULATOR,
    u: COMMAND_CATEGORIES.UNITS,
    unit: COMMAND_CATEGORIES.UNITS,
    units: COMMAND_CATEGORIES.UNITS,
    c: COMMAND_CATEGORIES.CLIP,
    clip: COMMAND_CATEGORIES.CLIP,
    clipboard: COMMAND_CATEGORIES.CLIP,
    sh: COMMAND_CATEGORIES.SHELF,
    shelf: COMMAND_CATEGORIES.SHELF,
    f: COMMAND_CATEGORIES.FOCUS,
    focus: COMMAND_CATEGORIES.FOCUS,
    fl: COMMAND_CATEGORIES.FILE,
    file: COMMAND_CATEGORIES.FILE,
    files: COMMAND_CATEGORIES.FILE,
});

/**
 * Parses raw user input into a normalized query object with optional explicit
 * category filter prefix.
 *
 * Examples:
 * - `"= 12 * 4"` -> `{category: 'calculator', term: '12 * 4', prefix: '='}`
 * - `"w: term"` -> `{category: 'windows', term: 'term', prefix: 'w:'}`
 * - `"clip: invoice"` -> `{category: 'clip', term: 'invoice', prefix: 'clip:'}`
 * - `"42 km to mi"` -> `{category: null, term: '42 km to mi', prefix: null}`
 *
 * @param {unknown} rawInput
 * @returns {{
 *   raw: string,
 *   trimmed: string,
 *   category: string|null,
 *   prefix: string|null,
 *   term: string,
 *   isEmpty: boolean,
 * }}
 */
export function parseCommandQuery(rawInput) {
    const raw = typeof rawInput === 'string' ? rawInput.slice(0, MAX_QUERY_LENGTH) : '';
    const trimmed = raw.trim();

    if (!trimmed) {
        return {
            raw,
            trimmed: '',
            category: null,
            prefix: null,
            term: '',
            isEmpty: true,
        };
    }

    if (trimmed.startsWith('=')) {
        const term = trimmed.slice(1).trim();
        return {
            raw,
            trimmed,
            category: COMMAND_CATEGORIES.CALCULATOR,
            prefix: '=',
            term,
            isEmpty: false,
        };
    }

    const colonMatch = /^([a-z]{1,10}):(?:\s*(.*))?$/i.exec(trimmed);
    if (colonMatch) {
        const key = colonMatch[1].toLowerCase();
        const mapped = COLON_PREFIX_MAP[key] ?? null;
        if (mapped) {
            return {
                raw,
                trimmed,
                category: mapped,
                prefix: `${key}:`,
                term: (colonMatch[2] ?? '').trim(),
                isEmpty: false,
            };
        }
    }

    return {
        raw,
        trimmed,
        category: null,
        prefix: null,
        term: trimmed,
        isEmpty: false,
    };
}

function isWordBoundary(text, index) {
    if (index <= 0)
        return true;
    const prev = text[index - 1];
    return prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === '.' || prev === ':';
}

/**
 * Scores a case-insensitive fuzzy subsequence match of `needle` against `target`.
 * Returns `null` when `needle` is not a subsequence of `target`.
 * Returns `{score: number, indices: number[]}` on match (higher score = better match).
 *
 * @param {string} needle
 * @param {string} target
 * @returns {{score: number, indices: number[]}|null}
 */
export function fuzzyMatchScore(needle, target) {
    if (typeof target !== 'string' || !target)
        return null;

    const q = typeof needle === 'string' ? needle.trim().toLowerCase() : '';
    if (!q)
        return {score: 0, indices: []};

    const hay = target.toLowerCase();
    if (q.length > hay.length)
        return null;

    // Fast path: exact match
    if (hay === q) {
        const indices = [];
        for (let i = 0; i < q.length; i++)
            indices.push(i);
        return {score: 1000 + q.length * 10, indices};
    }

    // Fast path: prefix match
    if (hay.startsWith(q)) {
        const indices = [];
        for (let i = 0; i < q.length; i++)
            indices.push(i);
        const lengthBonus = Math.max(0, 60 - (hay.length - q.length));
        return {score: 800 + q.length * 8 + lengthBonus, indices};
    }

    // Substring match check (prefer contiguous matches over scattered subsequences)
    const subIdx = hay.indexOf(q);
    if (subIdx !== -1) {
        const indices = [];
        for (let i = 0; i < q.length; i++)
            indices.push(subIdx + i);
        const boundaryBonus = isWordBoundary(hay, subIdx) ? 120 : 0;
        const posPenalty = Math.min(subIdx * 2, 100);
        const lengthBonus = Math.max(0, 40 - (hay.length - q.length));
        return {
            score: 520 + boundaryBonus + q.length * 6 + lengthBonus - posPenalty,
            indices,
        };
    }

    // General fuzzy subsequence match
    const indices = [];
    let qi = 0;
    let score = 100;
    let prevMatchIdx = -2;
    let consecutiveRun = 0;

    for (let hi = 0; hi < hay.length && qi < q.length; hi++) {
        if (hay[hi] === q[qi]) {
            indices.push(hi);
            if (hi === prevMatchIdx + 1) {
                consecutiveRun += 1;
                score += 18 + consecutiveRun * 4;
            } else {
                consecutiveRun = 0;
                if (prevMatchIdx >= 0)
                    score -= Math.min(hi - prevMatchIdx - 1, 12);
            }

            if (isWordBoundary(hay, hi))
                score += 24;
            if (hi === 0)
                score += 30;

            prevMatchIdx = hi;
            qi += 1;
        }
    }

    if (qi !== q.length)
        return null;

    const span = indices[indices.length - 1] - indices[0] + 1;
    const compactnessBonus = Math.max(0, 30 - (span - q.length));
    const lengthPenalty = Math.min(Math.floor((hay.length - q.length) / 2), 40);

    return {
        score: Math.max(1, score + compactnessBonus - lengthPenalty),
        indices,
    };
}

/**
 * Evaluates a candidate with a primary title and optional secondary fields
 * (subtitle, keywords) against `queryTerm`, returning the best weighted score
 * or `null` when nothing matches.
 *
 * @param {string} queryTerm
 * @param {object} fields
 * @param {string} fields.title
 * @param {string} [fields.subtitle='']
 * @param {string[]} [fields.keywords=[]]
 * @returns {number|null}
 */
export function scoreCandidateFields(queryTerm, {title = '', subtitle = '', keywords = []} = {}) {
    const q = typeof queryTerm === 'string' ? queryTerm.trim() : '';
    if (!q)
        return 0;

    let best = null;
    const titleMatch = fuzzyMatchScore(q, title);
    if (titleMatch)
        best = titleMatch.score;

    if (typeof subtitle === 'string' && subtitle) {
        const subMatch = fuzzyMatchScore(q, subtitle);
        if (subMatch) {
            const weighted = Math.round(subMatch.score * 0.72);
            if (best === null || weighted > best)
                best = weighted;
        }
    }

    if (Array.isArray(keywords)) {
        for (const kw of keywords) {
            if (typeof kw !== 'string' || !kw)
                continue;
            const kwMatch = fuzzyMatchScore(q, kw);
            if (kwMatch) {
                const weighted = Math.round(kwMatch.score * 0.8);
                if (best === null || weighted > best)
                    best = weighted;
            }
        }
    }

    return best;
}

const COMPANION_CATEGORIES = Object.freeze(new Set([
    COMMAND_CATEGORIES.CLIP,
    COMMAND_CATEGORIES.SHELF,
    COMMAND_CATEGORIES.FOCUS,
    COMMAND_CATEGORIES.FILE,
]));

const ARGUMENT_PREFIX_HINTS = Object.freeze({
    [COMMAND_CATEGORIES.CALCULATOR]: Object.freeze({
        title: 'Inline Calculator',
        subtitle: 'Type an expression, e.g. "= 128 * 1.18" or "= sqrt(144) + 8".',
    }),
    [COMMAND_CATEGORIES.UNITS]: Object.freeze({
        title: 'Unit Converter',
        subtitle: 'Type a conversion, e.g. "u: 42 km to mi" or "u: 21 c to f".',
    }),
    [COMMAND_CATEGORIES.FILE]: Object.freeze({
        title: 'Nomon File',
        subtitle: 'Type a local file path or URI, e.g. "fl: ~/Documents/report.pdf".',
    }),
});

/**
 * Returns the short display label for a command category.
 *
 * @param {string|null|undefined} category
 * @returns {string}
 */
export function getCategoryLabel(category) {
    if (typeof category !== 'string')
        return 'Action';
    return CATEGORY_LABELS[category] ?? 'Action';
}

/**
 * Resolves a contextual empty-state title and subtitle for the command palette
 * when no results are returned.
 *
 * - Empty query -> idle prompt
 * - Prefix for a disabled provider or unavailable companion -> clear explanation
 * - Argument-expecting prefixes (`=`, `u:`, `fl:`) with an empty term -> usage example hint
 * - Other prefixes with an empty term -> category-specific empty prompt
 * - General non-empty query -> no-matches message
 *
 * @param {string|object|null|undefined} parsedOrRawQuery
 * @param {object} [options]
 * @param {Iterable<string>|null} [options.activeCategories=null]
 * @returns {{title: string, subtitle: string, kind: 'idle'|'hint'|'disabled'|'empty'}}
 */
export function resolveCommandEmptyState(parsedOrRawQuery, {activeCategories = null} = {}) {
    const parsed = (parsedOrRawQuery && typeof parsedOrRawQuery === 'object' && 'trimmed' in parsedOrRawQuery)
        ? parsedOrRawQuery
        : parseCommandQuery(parsedOrRawQuery);

    if (parsed.isEmpty) {
        return {
            title: 'Nomon Command',
            subtitle: 'Start typing to launch apps, switch windows, calculate, or run actions.',
            kind: 'idle',
        };
    }

    const activeSet = activeCategories instanceof Set
        ? activeCategories
        : (Array.isArray(activeCategories) ? new Set(activeCategories) : null);

    if (parsed.category) {
        const label = getCategoryLabel(parsed.category);
        const prefixText = parsed.prefix || `${parsed.category}:`;

        if (activeSet !== null && !activeSet.has(parsed.category)) {
            if (COMPANION_CATEGORIES.has(parsed.category)) {
                return {
                    title: `Nomon ${label} is unavailable`,
                    subtitle: `Enable the Nomon ${label} extension and its Command bridge to use "${prefixText}".`,
                    kind: 'disabled',
                };
            }
            return {
                title: `${label} provider is disabled`,
                subtitle: `Enable ${label} in Nomon Command settings to use "${prefixText}".`,
                kind: 'disabled',
            };
        }

        if (!parsed.term) {
            const argHint = ARGUMENT_PREFIX_HINTS[parsed.category];
            if (argHint) {
                return {
                    title: argHint.title,
                    subtitle: argHint.subtitle,
                    kind: 'hint',
                };
            }
            return {
                title: `No ${label.toLowerCase()} items available`,
                subtitle: `Type a search term after "${prefixText}" to filter ${label.toLowerCase()} results.`,
                kind: 'empty',
            };
        }
    }

    return {
        title: `No matches for "${parsed.trimmed}"`,
        subtitle: 'Try another term, arithmetic expression, or unit conversion.',
        kind: 'empty',
    };
}
