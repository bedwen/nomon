/**
 * shared/focusExportLogic.js
 *
 * Pure, zero-dependency CSV (RFC 4180 with formula-injection neutralization)
 * and deterministic JSON formatters for Nomon Focus session history exports.
 */

export const EXPORT_FORMATS = Object.freeze({
    CSV: 'csv',
    JSON: 'json',
});

export const EXPORT_SCHEMA_VERSION = 1;
export const EXPORT_SCHEMA_ID = 'nomon.focus.sessions.export';

export const CSV_HEADERS = Object.freeze([
    'id',
    'started_at',
    'ended_at',
    'phase',
    'duration_sec',
    'tag',
    'completed',
]);

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const CSV_NEEDS_QUOTING_RE = /[",\n\r]/;

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * by prepending a single quote so exported cells are treated as plain text.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeCsvFormulaCell(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (str.length > 0 && FORMULA_PREFIX_RE.test(str))
        return `'${str}`;
    return str;
}

/**
 * Formats a single value as an RFC 4180 CSV field, optionally neutralizing
 * leading formula-trigger characters first.
 *
 * @param {unknown} value
 * @param {object} [options]
 * @param {boolean} [options.neutralizeFormula=true]
 * @returns {string}
 */
export function escapeCsvField(value, {neutralizeFormula = true} = {}) {
    const raw = value === null || value === undefined ? '' : String(value);
    const safe = neutralizeFormula ? sanitizeCsvFormulaCell(raw) : raw;
    if (CSV_NEEDS_QUOTING_RE.test(safe))
        return `"${safe.replace(/"/g, '""')}"`;
    return safe;
}

/**
 * Normalizes a raw session object into a deterministic export record without
 * stripping characters that CSV formula neutralization needs to guard against.
 *
 * @param {unknown} raw
 * @returns {object|null}
 */
function toExportRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;

    const id = typeof raw.id === 'string'
        ? raw.id
        : (raw.id !== undefined && raw.id !== null ? String(raw.id) : '');
    const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : '';
    const endedAt = typeof raw.endedAt === 'string' ? raw.endedAt : '';
    const phase = typeof raw.phase === 'string' && raw.phase ? raw.phase : 'focus';
    const durationSec = typeof raw.durationSec === 'number' && Number.isFinite(raw.durationSec)
        ? Math.max(0, Math.round(raw.durationSec))
        : 0;
    const tag = typeof raw.tag === 'string'
        ? raw.tag
        : (raw.tag !== undefined && raw.tag !== null ? String(raw.tag) : '');
    const completed = raw.completed !== false;

    return {
        id,
        startedAt,
        endedAt,
        phase,
        durationSec,
        tag,
        completed,
    };
}

/**
 * Resolves the export format (`csv` or `json`) from an explicit format argument
 * or the target file extension.
 *
 * @param {string|null|undefined} targetPath
 * @param {string|null|undefined} [explicitFormat=null]
 * @returns {'csv'|'json'}
 */
export function resolveExportFormat(targetPath, explicitFormat = null) {
    if (typeof explicitFormat === 'string') {
        const normalized = explicitFormat.trim().toLowerCase();
        if (normalized === EXPORT_FORMATS.JSON)
            return EXPORT_FORMATS.JSON;
        if (normalized === EXPORT_FORMATS.CSV)
            return EXPORT_FORMATS.CSV;
    }

    if (typeof targetPath === 'string' && targetPath.trim().toLowerCase().endsWith('.json'))
        return EXPORT_FORMATS.JSON;

    return EXPORT_FORMATS.CSV;
}

/**
 * Formats focus session records as UTF-8 RFC 4180 CSV with formula-injection
 * neutralization on text columns.
 *
 * @param {Array<object>} [sessions=[]]
 * @returns {string}
 */
export function formatSessionsAsCsv(sessions = []) {
    const lines = [CSV_HEADERS.join(',')];

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const record = toExportRecord(sessions[i]);
            if (!record)
                continue;
            lines.push([
                escapeCsvField(record.id, {neutralizeFormula: true}),
                escapeCsvField(record.startedAt, {neutralizeFormula: true}),
                escapeCsvField(record.endedAt, {neutralizeFormula: true}),
                escapeCsvField(record.phase, {neutralizeFormula: true}),
                escapeCsvField(record.durationSec, {neutralizeFormula: false}),
                escapeCsvField(record.tag, {neutralizeFormula: true}),
                escapeCsvField(record.completed ? 'true' : 'false', {neutralizeFormula: false}),
            ].join(','));
        }
    }

    return `${lines.join('\n')}\n`;
}

/**
 * Formats focus session records as deterministic schema-versioned JSON.
 *
 * @param {Array<object>} [sessions=[]]
 * @param {object} [options]
 * @param {string|null} [options.exportedAt=null]
 * @returns {string}
 */
export function formatSessionsAsJson(sessions = [], {exportedAt = null} = {}) {
    const normalized = [];

    if (Array.isArray(sessions)) {
        for (let i = 0; i < sessions.length; i++) {
            const record = toExportRecord(sessions[i]);
            if (record)
                normalized.push(record);
        }
    }

    const payload = {
        schema: EXPORT_SCHEMA_ID,
        schemaVersion: EXPORT_SCHEMA_VERSION,
        sessionCount: normalized.length,
        ...(typeof exportedAt === 'string' && exportedAt ? {exportedAt} : {}),
        sessions: normalized,
    };

    return `${JSON.stringify(payload, null, 2)}\n`;
}
