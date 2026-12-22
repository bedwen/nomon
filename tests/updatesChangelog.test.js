/**
 * tests/updatesChangelog.test.js
 *
 * Unit tests for the docs/updates.json release note parser, internal-only
 * false-positive path filter, deduplication/merge/sorting logic, and
 * OPSEC & schema validator.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {describe, test, assert, assertEqual, assertDeepEqual} from './harness.js';
import {
    inferAreaTitle,
    isInternalOnlyChange,
    isValidIsoDate,
    parseReleaseNote,
    scanOpsecViolations,
    upsertUpdateEntry,
    validateUpdatesData,
} from '../scripts/updates-logic.mjs';

const ROOT_DIR = GLib.path_get_dirname(
    GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path())
);

describe('Updates Changelog — Release Note Parser', () => {
    test('returns null when PR body is missing or lacks ## Release Note section', () => {
        assertEqual(parseReleaseNote(''), null);
        assertEqual(parseReleaseNote(null), null);
        assertEqual(parseReleaseNote('## Summary\nFixed a minor issue.\n'), null);
    });

    test('ignores HTML comments and blank/placeholder release notes', () => {
        const commentOnly = [
            '## Summary',
            'Internal refactor.',
            '',
            '## Release Note',
            '<!--',
            'Leave blank for internal PRs.',
            '-->',
            '',
        ].join('\n');
        assertEqual(parseReleaseNote(commentOnly), null);

        for (const placeholder of ['N/A', 'None', 'none.', 'TBD', 'TODO', '---', 'No user-facing changes.']) {
            const body = `## Release Note\n${placeholder}\n`;
            assertEqual(parseReleaseNote(body), null, `Placeholder "${placeholder}" should be ignored`);
        }
    });

    test('parses structured Title and Description fields', () => {
        const body = [
            '## Summary',
            'Some technical details.',
            '',
            '## Release Note',
            '<!-- template hint -->',
            'Title: Island',
            'Description: Improved top bar animations and fullscreen edge reveal.',
            '',
            '## Verification',
            '- make check',
        ].join('\n');

        assertDeepEqual(parseReleaseNote(body), {
            title: 'Island',
            description: 'Improved top bar animations and fullscreen edge reveal.',
        });
    });

    test('parses inline Title — Description format', () => {
        const body = '## Release Note\nClip — Added PNG image thumbnails and improved auto-paste reliability.\n';
        assertDeepEqual(parseReleaseNote(body), {
            title: 'Clip',
            description: 'Added PNG image thumbnails and improved auto-paste reliability.',
        });
    });

    test('infers area title from changed files when release note is plain prose', () => {
        const body = '## Release Note\nDecoupled automatic window tiling from Inset framing and added dock auto-hide.\n';
        const parsed = parseReleaseNote(body, {
            prTitle: 'feat(inset): decouple tiling',
            changedFiles: ['extensions/inset/extension.js', 'extensions/island/ui/shell.js'],
        });
        assertDeepEqual(parsed, {
            title: 'Inset & Island',
            description: 'Decoupled automatic window tiling from Inset framing and added dock auto-hide.',
        });
    });

    test('stops release note section at trailing horizontal rules and automated footers', () => {
        const withDashRule = [
            '## Summary',
            'Website update.',
            '',
            '## Release Note',
            'Title: Website',
            'Description: Added a live Updates changelog feed and About section.',
            '',
            '---',
            '*Automated PR from [Stitch Loop](https://example.com/loop).*',
        ].join('\n');

        const parsed = parseReleaseNote(withDashRule);
        assertDeepEqual(parsed, {
            title: 'Website',
            description: 'Added a live Updates changelog feed and About section.',
        });
        assertDeepEqual(scanOpsecViolations(parsed.description), []);

        const withStarRule = [
            '## Release Note',
            'Title: Island',
            'Description: Improved fullscreen edge reveal.',
            '***   ',
            'Trailing footer text.',
        ].join('\n');
        assertDeepEqual(parseReleaseNote(withStarRule), {
            title: 'Island',
            description: 'Improved fullscreen edge reveal.',
        });

        const withUnderscoreRule = [
            '## Release Note',
            'Title: Clip',
            'Description: Improved image paste handling.',
            '___',
            'Trailing footer text.',
        ].join('\n');
        assertDeepEqual(parseReleaseNote(withUnderscoreRule), {
            title: 'Clip',
            description: 'Improved image paste handling.',
        });
    });

    test('returns null for empty or comment-only release note followed by horizontal rule footer', () => {
        const emptyWithFooter = [
            '## Summary',
            'Internal test tweak.',
            '',
            '## Release Note',
            '',
            '---',
            '*Automated PR footer*',
        ].join('\n');
        assertEqual(parseReleaseNote(emptyWithFooter), null);

        const commentOnlyWithFooter = [
            '## Release Note',
            '<!--',
            'Leave blank for internal PRs.',
            '-->',
            '',
            '---',
            '*Automated PR footer*',
        ].join('\n');
        assertEqual(parseReleaseNote(commentOnlyWithFooter), null);
    });

    test('infers Manager and Focus titles from tools/ paths', () => {
        assertEqual(inferAreaTitle(['tools/manager/app.js']), 'Manager');
        assertEqual(inferAreaTitle(['tools/focus/app.js']), 'Focus');
        assertEqual(
            inferAreaTitle(['extensions/clip/a.js', 'extensions/file/b.js', 'extensions/focus/c.js']),
            'Nomon Suite'
        );
    });
});

describe('Updates Changelog — Internal-Only Path Filter', () => {
    test('skips PRs that only touch tests/, scripts/, .github/, or docs/', () => {
        assertEqual(isInternalOnlyChange([]), true);
        assertEqual(isInternalOnlyChange(['tests/focus.test.js']), true);
        assertEqual(isInternalOnlyChange(['scripts/check.sh', '.github/workflows/ci.yml']), true);
        assertEqual(isInternalOnlyChange(['docs/index.html', 'docs/styles.css']), true);
        assertEqual(isInternalOnlyChange(['./tests/a.js', 'scripts/b.sh', 'docs/c.md']), true);
    });

    test('allows PRs that touch user-facing extension or tool files', () => {
        assertEqual(isInternalOnlyChange(['extensions/island/extension.js', 'tests/island.test.js']), false);
        assertEqual(isInternalOnlyChange(['tools/manager/ui/window.js']), false);
        assertEqual(isInternalOnlyChange(['shared/lifecycle.js', 'docs/updates.json']), false);
    });
});

describe('Updates Changelog — Deduplication, Merging & Ordering', () => {
    test('inserts new entries and sorts deterministically newest-first', () => {
        const initial = [
            {date: '2026-12-20', title: 'Clip', description: 'Improved clipboard search.'},
            {date: '2026-12-19', title: 'Island', description: 'Polished top bar animations.'},
        ];

        const res = upsertUpdateEntry(initial, {
            date: '2026-12-21',
            title: 'Inset',
            description: 'Decoupled window tiling from Inset framing.',
        });

        assertEqual(res.changed, true);
        assertEqual(res.action, 'inserted');
        assertEqual(res.entries.length, 3);
        assertEqual(res.entries[0].date, '2026-12-21');
        assertEqual(res.entries[0].title, 'Inset');
        assertEqual(res.entries[1].date, '2026-12-20');
        assertEqual(res.entries[2].date, '2026-12-19');
    });

    test('merges same-day entries for the same title case-insensitively', () => {
        const initial = [
            {date: '2026-12-21', title: 'Island', description: 'Simplified expanded panel.'},
        ];

        const res = upsertUpdateEntry(initial, {
            date: '2026-12-21',
            title: 'island',
            description: 'Refined micro-capsule fullscreen behavior.',
        });

        assertEqual(res.changed, true);
        assertEqual(res.action, 'merged');
        assertEqual(res.entries.length, 1);
        assertEqual(
            res.entries[0].description,
            'Simplified expanded panel. Refined micro-capsule fullscreen behavior.'
        );
    });

    test('is idempotent when identical description is already present', () => {
        const initial = [
            {date: '2026-12-21', title: 'Clip', description: 'Added PNG image thumbnails.'},
        ];

        const res = upsertUpdateEntry(initial, {
            date: '2026-12-21',
            title: 'Clip',
            description: 'Added PNG image thumbnails.',
        });

        assertEqual(res.changed, false);
        assertEqual(res.action, 'unchanged');
        assertEqual(res.entries.length, 1);
    });
});

describe('Updates Changelog — Schema & OPSEC Validation', () => {
    test('validates ISO calendar dates strictly', () => {
        assertEqual(isValidIsoDate('2026-12-21'), true);
        assertEqual(isValidIsoDate('2024-02-29'), true);
        assertEqual(isValidIsoDate('2026-02-30'), false);
        assertEqual(isValidIsoDate('2026-13-01'), false);
        assertEqual(isValidIsoDate('Dec 21, 2026'), false);
    });

    test('rejects local paths, secrets, emails, IPv4 addresses, and internal terms', () => {
        assert(scanOpsecViolations('Saved log to /home/user/debug.log').length > 0);
        assert(scanOpsecViolations('Temp file in /tmp/test.txt').length > 0);
        assert(scanOpsecViolations('Path /Users/alice/work').length > 0);
        assert(scanOpsecViolations('Windows path C:\\Users\\dev').length > 0);
        assert(scanOpsecViolations('Token ghp_abcdefghijklmnopqrstuvwxyz123456').length > 0);
        assert(scanOpsecViolations('Key AKIAIOSFODNN7EXAMPLE').length > 0);
        assert(scanOpsecViolations('Contact dev@example.com for help').length > 0);
        assert(scanOpsecViolations('Connected to 192.168.1.42').length > 0);
        assert(scanOpsecViolations('Tested in headless sandbox harness').length > 0);
        assertDeepEqual(scanOpsecViolations('Improved Island animations and fullscreen reveal.'), []);
    });

    test('rejects invalid schema, unsorted dates, duplicates, and raw HTML', () => {
        const badResult = validateUpdatesData([
            {date: '2026-12-19', title: 'Island', description: 'Older entry placed first.'},
            {date: '2026-12-21', title: '<b>Clip</b>', description: 'Contains raw HTML tags.'},
            {date: '2026-12-21', title: '<b>Clip</b>', description: 'Duplicate date and title.'},
        ]);
        assertEqual(badResult.valid, false);
        assert(badResult.errors.some(e => e.includes('newest-first')));
        assert(badResult.errors.some(e => e.includes('HTML')));
        assert(badResult.errors.some(e => e.includes('duplicate')));
    });

    test('committed docs/updates.json passes full schema and OPSEC validation', () => {
        const updatesFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates.json']));
        const [, bytes] = updatesFile.load_contents(null);
        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        assert(Array.isArray(parsed) && parsed.length >= 6, 'docs/updates.json should contain historical entries');
        const result = validateUpdatesData(parsed);
        assertDeepEqual(result.errors, [], 'docs/updates.json must have zero validation or OPSEC errors');
        assertEqual(result.valid, true);
    });
});
