/**
 * tests/focusExportLogic.test.js
 *
 * Unit tests for pure CSV/JSON focus session history export formatting
 * (RFC 4180 quoting, formula-injection neutralization, deterministic JSON schema)
 * and atomic async file export via FocusSessionFileService.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    CSV_HEADERS,
    EXPORT_FORMATS,
    EXPORT_SCHEMA_ID,
    EXPORT_SCHEMA_VERSION,
    escapeCsvField,
    formatSessionsAsCsv,
    formatSessionsAsJson,
    resolveExportFormat,
    sanitizeCsvFormulaCell,
} from '../shared/focusExportLogic.js';
import {readTextFile} from '../shared/async.js';
import {exportSessionsToFile} from '../tools/focus/services/focusSessionFileService.js';
import {assert, assertDeepEqual, assertEqual, describe, test} from './harness.js';

describe('shared/focusExportLogic', () => {
    test('formats empty history as header-only UTF-8 CSV and valid empty JSON schema', () => {
        const expectedHeader = `${CSV_HEADERS.join(',')}\n`;
        assertEqual(expectedHeader, 'id,started_at,ended_at,phase,duration_sec,tag,completed\n');
        assertEqual(formatSessionsAsCsv([]), expectedHeader);
        assertEqual(formatSessionsAsCsv(null), expectedHeader);

        const jsonStr = formatSessionsAsJson([]);
        const parsed = JSON.parse(jsonStr);
        assertEqual(parsed.schema, EXPORT_SCHEMA_ID);
        assertEqual(parsed.schemaVersion, EXPORT_SCHEMA_VERSION);
        assertEqual(parsed.sessionCount, 0);
        assertDeepEqual(parsed.sessions, []);
    });

    test('quotes commas, double quotes, and newlines per RFC 4180', () => {
        const sessions = [
            {
                id: 's-1',
                startedAt: '2026-12-28T09:00:00.000Z',
                endedAt: '2026-12-28T09:25:00.000Z',
                phase: 'focus',
                durationSec: 1500,
                tag: 'Plan, "Review"\nDeep Work',
                completed: true,
            },
        ];

        const csv = formatSessionsAsCsv(sessions);
        assertEqual(
            csv,
            'id,started_at,ended_at,phase,duration_sec,tag,completed\n' +
            's-1,2026-12-28T09:00:00.000Z,2026-12-28T09:25:00.000Z,focus,1500,"Plan, ""Review""\nDeep Work",true\n'
        );
    });

    test('neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR)', () => {
        assertEqual(sanitizeCsvFormulaCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
        assertEqual(sanitizeCsvFormulaCell('+1+2'), "'+1+2");
        assertEqual(sanitizeCsvFormulaCell('-2+3'), "'-2+3");
        assertEqual(sanitizeCsvFormulaCell('@cmd'), "'@cmd");
        assertEqual(sanitizeCsvFormulaCell('\t=1+1'), "'\t=1+1");
        assertEqual(sanitizeCsvFormulaCell('\r=1+1'), "'\r=1+1");
        assertEqual(sanitizeCsvFormulaCell('Deep Work'), 'Deep Work');

        // CR requires both formula neutralization and RFC 4180 quoting
        assertEqual(escapeCsvField('\r=1+1'), "\"'\r=1+1\"");

        const sessions = [
            {
                id: '=id1',
                startedAt: '2026-12-28T09:00:00.000Z',
                endedAt: '2026-12-28T09:25:00.000Z',
                phase: 'focus',
                durationSec: 1500,
                tag: '+budget, "Q4"',
                completed: true,
            },
            {
                id: 's-2',
                startedAt: '2026-12-28T10:00:00.000Z',
                endedAt: '2026-12-28T10:25:00.000Z',
                phase: 'focus',
                durationSec: 1500,
                tag: '@ops',
                completed: false,
            },
        ];

        const lines = formatSessionsAsCsv(sessions).trim().split('\n');
        assertEqual(lines.length, 3);
        assertEqual(
            lines[1],
            "'=id1,2026-12-28T09:00:00.000Z,2026-12-28T09:25:00.000Z,focus,1500,\"'+budget, \"\"Q4\"\"\",true"
        );
        assertEqual(
            lines[2],
            "s-2,2026-12-28T10:00:00.000Z,2026-12-28T10:25:00.000Z,focus,1500,'@ops,false"
        );
    });

    test('produces deterministic JSON schema output across repeated calls', () => {
        const sessions = [
            {
                id: 's-1',
                startedAt: '2026-12-28T09:00:00.000Z',
                endedAt: '2026-12-28T09:30:00.000Z',
                phase: 'focus',
                durationSec: 1800,
                tag: 'Coding',
                completed: true,
            },
        ];

        const first = formatSessionsAsJson(sessions);
        const second = formatSessionsAsJson(sessions);
        assertEqual(first, second);

        const parsed = JSON.parse(first);
        assertEqual(parsed.schema, EXPORT_SCHEMA_ID);
        assertEqual(parsed.schemaVersion, EXPORT_SCHEMA_VERSION);
        assertEqual(parsed.sessionCount, 1);
        assertEqual(parsed.sessions.length, 1);
        assertEqual(parsed.sessions[0].durationSec, 1800);
        assertEqual(parsed.sessions[0].tag, 'Coding');
    });

    test('resolves export format from explicit parameter or path extension', () => {
        assertEqual(resolveExportFormat('/tmp/history.csv'), EXPORT_FORMATS.CSV);
        assertEqual(resolveExportFormat('/tmp/history.JSON'), EXPORT_FORMATS.JSON);
        assertEqual(resolveExportFormat('/tmp/history.txt'), EXPORT_FORMATS.CSV);
        assertEqual(resolveExportFormat('/tmp/history.csv', 'json'), EXPORT_FORMATS.JSON);
        assertEqual(resolveExportFormat('/tmp/history.json', 'csv'), EXPORT_FORMATS.CSV);
    });

    test('exportSessionsToFile atomically writes CSV and JSON files', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-focus-export-XXXXXX');
        const csvPath = GLib.build_filenamev([tmpDir, 'history.csv']);
        const jsonPath = GLib.build_filenamev([tmpDir, 'history.json']);
        const sessions = [
            {
                id: 'exp-1',
                startedAt: '2026-12-28T11:00:00.000Z',
                endedAt: '2026-12-28T11:30:00.000Z',
                phase: 'focus',
                durationSec: 1800,
                tag: 'Deep Work',
                completed: true,
            },
        ];

        try {
            const csvRes = await exportSessionsToFile(csvPath, 'csv', sessions);
            assertEqual(csvRes.format, EXPORT_FORMATS.CSV);
            assertEqual(csvRes.count, 1);
            const csvText = await readTextFile(csvPath);
            assert(csvText.startsWith('id,started_at,ended_at,phase,duration_sec,tag,completed\n'), 'CSV header');
            assert(csvText.includes('exp-1'), 'CSV row');

            const jsonRes = await exportSessionsToFile(jsonPath, 'json', sessions);
            assertEqual(jsonRes.format, EXPORT_FORMATS.JSON);
            assertEqual(jsonRes.count, 1);
            const jsonText = await readTextFile(jsonPath);
            const parsed = JSON.parse(jsonText);
            assertEqual(parsed.schema, EXPORT_SCHEMA_ID);
            assertEqual(parsed.sessionCount, 1);
            assertEqual(parsed.sessions[0].id, 'exp-1');
        } finally {
            for (const p of [csvPath, jsonPath, tmpDir]) {
                try {
                    Gio.File.new_for_path(p).delete(null);
                } catch {
                    // Already removed
                }
            }
        }
    });
});
