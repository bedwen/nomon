/**
 * tests/updatesChangelog.test.js
 *
 * Unit tests for the docs/updates.json release note parser, internal-only
 * false-positive path filter, deduplication/merge/sorting logic, and
 * OPSEC & schema validator.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {execCommand} from '../shared/async.js';
import {describe, test, assert, assertEqual, assertDeepEqual} from './harness.js';
import {
    AREA_DISPLAY_NAMES,
    MAX_DESCRIPTION_LENGTH,
    UPDATES_RECENT_LIMIT,
    UPDATES_RETENTION_LIMIT,
    applyRetentionWindow,
    containsRawHtmlTag,
    inferAreaTitle,
    isInternalOnlyChange,
    isValidIsoDate,
    mergeUpdatesPayload,
    normalizeCommitSha,
    parseCliArgs,
    parseDirectCommitNotes,
    parseReleaseNote,
    parseReleaseNotes,
    scanOpsecViolations,
    splitUpdatesPayload,
    truncateDescription,
    upsertUpdateEntries,
    upsertUpdateEntry,
    validateUpdatesData,
} from '../scripts/updates-logic.mjs';

const ROOT_DIR = GLib.path_get_dirname(
    GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path())
);

function removeDirRecursive(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    try {
        const info = dir.query_info('standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let child;
            while ((child = enumerator.next_file(null)) !== null)
                removeDirRecursive(GLib.build_filenamev([dirPath, child.get_name()]));
            enumerator.close(null);
        }
        dir.delete(null);
    } catch {
        // Ignore missing paths
    }
}

function writeTmpFile(filePath, content) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(filePath), 0o700);
    GLib.file_set_contents(filePath, content);
}

function listExtensionMetadata() {
    const extDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'extensions']));
    const enumerator = extDir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    const results = [];
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        if (info.get_file_type() !== Gio.FileType.DIRECTORY)
            continue;
        const slug = info.get_name();
        const metaPath = GLib.build_filenamev([ROOT_DIR, 'extensions', slug, 'metadata.json']);
        const metaFile = Gio.File.new_for_path(metaPath);
        if (!metaFile.query_exists(null))
            continue;
        const [, bytes] = metaFile.load_contents(null);
        const meta = JSON.parse(new TextDecoder('utf-8').decode(bytes));
        results.push({slug, meta});
    }
    enumerator.close(null);
    return results.sort((a, b) => a.slug.localeCompare(b.slug));
}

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

    test('stops release note section at any Markdown heading level including ### Screenshots', () => {
        const withScreenshotsSubheading = [
            '## Summary',
            'Added Nomon Shelf extension.',
            '',
            '## Release Note',
            'Title: Shelf & Island',
            'Description: Added Nomon Shelf, an offline drag-and-drop staging shelf for local files, text snippets, links, and images with 3–8 configurable slots and optional Nomon Island drop-shelf integration.',
            '',
            '### Screenshots',
            '![Shelf panel](https://example.com/shelf.png)',
            '![Preferences](https://example.com/prefs.png)',
        ].join('\n');

        assertDeepEqual(parseReleaseNote(withScreenshotsSubheading), {
            title: 'Shelf & Island',
            description: 'Added Nomon Shelf, an offline drag-and-drop staging shelf for local files, text snippets, links, and images with 3–8 configurable slots and optional Nomon Island drop-shelf integration.',
        });

        for (const heading of ['# Overview', '### Details', '#### Technical Notes', '##### Appendix', '###### Footnote']) {
            const body = [
                '## Release Note',
                'Title: Island',
                'Description: Improved compact pill spacing and hover responsiveness.',
                '',
                heading,
                'Trailing content that must not leak.',
            ].join('\n');

            assertDeepEqual(
                parseReleaseNote(body),
                {
                    title: 'Island',
                    description: 'Improved compact pill spacing and hover responsiveness.',
                },
                `Release note extractor should stop at "${heading}"`
            );
        }

        const emptyBeforeSubheading = [
            '## Release Note',
            '<!-- Leave blank for internal PRs. -->',
            '',
            '### Screenshots',
            '![Internal preview](https://example.com/preview.png)',
        ].join('\n');
        assertEqual(parseReleaseNote(emptyBeforeSubheading), null);

        const hashReferenceNotHeading = [
            '## Release Note',
            'Title: Inset',
            'Description: Refined edge margins.',
            '#81 follow-up alignment polish.',
        ].join('\n');
        assertDeepEqual(parseReleaseNote(hashReferenceNotHeading), {
            title: 'Inset',
            description: 'Refined edge margins. #81 follow-up alignment polish.',
        });
    });

    test('infers Manager, Focus, Shelf, Touchpad, and Website titles from repo paths', () => {
        assertEqual(inferAreaTitle(['tools/manager/app.js']), 'Manager');
        assertEqual(inferAreaTitle(['tools/focus/app.js']), 'Focus');
        assertEqual(inferAreaTitle(['extensions/shelf/extension.js']), 'Shelf');
        assertEqual(
            inferAreaTitle(['extensions/shelf/extension.js', 'extensions/island/extension.js']),
            'Shelf & Island'
        );
        assertEqual(inferAreaTitle(['extensions/touchpad/extension.js']), 'Touchpad');
        assertEqual(inferAreaTitle(['docs/app.js', 'docs/styles.css']), 'Website');
        assertEqual(inferAreaTitle(['docs/index.html']), 'Website');
        assertEqual(inferAreaTitle(['docs/assets/logo.svg']), 'Website');
        assertEqual(inferAreaTitle(['docs/updates.json']), 'Nomon Suite');
        assertEqual(
            inferAreaTitle(['extensions/clip/a.js', 'extensions/file/b.js', 'extensions/focus/c.js']),
            'Nomon Suite'
        );
    });

    test('parses plain area-prefixed bullets for Shelf, Touchpad, and Island into separate entries', () => {
        const body = [
            '## Release Note',
            '- Shelf: Improved drag-and-drop slot ordering and pinned item persistence.',
            '- Island: Refined drop-shelf hover target feedback during drags.',
            '- Touchpad: Improved edge slider hysteresis and gesture palm rejection.',
        ].join('\n');

        const notes = parseReleaseNotes(body, {
            changedFiles: [
                'extensions/shelf/extension.js',
                'extensions/island/extension.js',
                'extensions/touchpad/extension.js',
            ],
        });
        assertEqual(notes.length, 3);
        assertEqual(notes[0].title, 'Shelf');
        assertEqual(notes[1].title, 'Island');
        assertEqual(notes[2].title, 'Touchpad');
        const validation = validateUpdatesData(notes.map(n => ({date: '2026-12-24', ...n})));
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);
    });

    test('every extensions/*/metadata.json directory has a display name mapping in AREA_DISPLAY_NAMES', () => {
        const extensions = listExtensionMetadata();
        assert(extensions.length >= 6, 'Expected extensions/ to contain extension metadata.json files');
        for (const {slug} of extensions) {
            assert(
                AREA_DISPLAY_NAMES.has(slug),
                `Missing AREA_DISPLAY_NAMES mapping for extension "${slug}"`
            );
            const displayName = AREA_DISPLAY_NAMES.get(slug);
            assert(
                typeof displayName === 'string' && displayName.trim().length > 0,
                `AREA_DISPLAY_NAMES entry for "${slug}" must be a non-empty string`
            );
            assertEqual(
                inferAreaTitle([`extensions/${slug}/extension.js`]),
                displayName,
                `inferAreaTitle() should resolve extensions/${slug}/ to "${displayName}"`
            );
        }
    });

    test('truncates long descriptions cleanly at sentence or word boundaries', () => {
        const sentenceA = 'Improved window tiling alignment across multi-monitor setups and resolved edge spacing issues when floating panels are visible.';
        const sentenceB = 'Added smoother keyboard focus transitions between workspace tiles without triggering layout jitter during rapid window switching.';
        const sentenceC = 'Refined dock clearance heuristics for high-DPI displays so maximized windows stay neatly framed on every monitor configuration.';
        const combined = `${sentenceA} ${sentenceB} ${sentenceC}`;
        assert(combined.length > MAX_DESCRIPTION_LENGTH);

        const truncatedAtSentence = truncateDescription(combined, MAX_DESCRIPTION_LENGTH);
        assert(truncatedAtSentence.length <= MAX_DESCRIPTION_LENGTH);
        assertEqual(truncatedAtSentence, `${sentenceA} ${sentenceB}`);

        const oneLongSentence = 'Improved ' + Array(60).fill('smoothness').join(' ') + ' across all displays.';
        const truncatedAtWord = truncateDescription(oneLongSentence, MAX_DESCRIPTION_LENGTH);
        assert(truncatedAtWord.length <= MAX_DESCRIPTION_LENGTH);
        assert(truncatedAtWord.endsWith('…'), 'Word-boundary truncation should end with ellipsis');
        assert(!truncatedAtWord.slice(0, -1).endsWith(' '), 'Should not leave trailing space before ellipsis');

        const unbroken = 'x'.repeat(MAX_DESCRIPTION_LENGTH + 80);
        const truncatedUnbroken = truncateDescription(unbroken, MAX_DESCRIPTION_LENGTH);
        assertEqual(truncatedUnbroken.length, MAX_DESCRIPTION_LENGTH);
        assert(truncatedUnbroken.endsWith('…'));
    });

    test('caps long single-paragraph release notes so they pass schema validation', () => {
        const longText = [
            '## Release Note',
            'Title: Inset',
            `Description: ${Array(30).fill('Refined window framing and tiling spacing for dense layouts.').join(' ')}`,
        ].join('\n');

        const parsed = parseReleaseNote(longText);
        assert(parsed !== null);
        assertEqual(parsed.title, 'Inset');
        assert(parsed.description.length <= MAX_DESCRIPTION_LENGTH);
        const validation = validateUpdatesData([{date: '2026-12-22', ...parsed}]);
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);
    });

    test('parses multi-bullet area-prefixed release notes into separate valid entries', () => {
        const pr59Body = [
            '## Summary',
            'Fixes bugs found during testing.',
            '',
            '## Release Note',
            '',
            '- **Nomon Inset**: Newly opened windows that launch already maximized now respect `auto-pad-maximize` immediately, and dense BSP auto-tiling launches stay balanced without overlapping tiles or overflowing margins.',
            '- **Nomon Clip**: Empty search and filter views now clearly display "No matching entries", and updating keyboard shortcuts no longer logs GTK Pango markup warnings.',
            '- **Nomon Salah**: Next-prayer and countdown calculations now resolve reliably even when configured coordinates are far east or west of the system timezone.',
            '- **Nomon Manager & Focus**: Fixed the invisible "nomon" headerbar wordmark in Dark and High-Contrast Dark modes, eliminated the brief startup empty-state flash, and disabled Pango markup parsing in dynamic toast notifications.',
            '',
            '---',
            '*Automated PR footer*',
        ].join('\n');

        const context = {
            prTitle: 'fix(inset,clip,salah,manager,focus): resolve desktop bugs',
            changedFiles: [
                'extensions/inset/services/windowInsetService.js',
                'extensions/clip/ui/clipPaletteView.js',
                'shared/salah/salahSchedule.js',
                'tools/manager/ui/managerWindow.js',
                'tools/focus/ui/focusWindow.js',
            ],
        };

        const notes = parseReleaseNotes(pr59Body, context);
        assertEqual(notes.length, 4);
        assertEqual(notes[0].title, 'Inset');
        assert(notes[0].description.includes('auto-pad-maximize'));
        assert(!notes[0].description.includes('`'), 'Inline backticks should be stripped');
        assertEqual(notes[1].title, 'Clip');
        assertEqual(notes[2].title, 'Salah');
        assertEqual(notes[3].title, 'Manager & Focus');

        const validation = validateUpdatesData(notes.map(n => ({date: '2026-12-22', ...n})));
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);

        // Singular parseReleaseNote also remains valid and within MAX_DESCRIPTION_LENGTH
        const summary = parseReleaseNote(pr59Body, context);
        assert(summary !== null);
        assertEqual(summary.title, 'Nomon Suite');
        assert(summary.description.length <= MAX_DESCRIPTION_LENGTH);
        const summaryValidation = validateUpdatesData([{date: '2026-12-22', ...summary}]);
        assertDeepEqual(summaryValidation.errors, []);
    });

    test('handles plain multi-bullet lists and coalesces duplicate area bullets safely', () => {
        const plainBullets = [
            '## Release Note',
            '- Improved top bar hover responsiveness across multi-monitor setups with fractional scaling',
            '- Reduced animation latency when switching between compact and expanded panel layouts',
            '- Refined notification badge spacing and typography contrast in both light and dark themes',
            '- Fixed an edge case where fullscreen edge reveal could stall after waking from suspend',
            '- Updated panel tooltip positioning so hints stay cleanly inside monitor bounds',
        ].join('\n');

        const plainNotes = parseReleaseNotes(plainBullets, {
            changedFiles: ['extensions/island/ui/shell.js'],
        });
        assertEqual(plainNotes.length, 1);
        assertEqual(plainNotes[0].title, 'Island');
        assert(plainNotes[0].description.length <= MAX_DESCRIPTION_LENGTH);
        assertEqual(validateUpdatesData([{date: '2026-12-22', ...plainNotes[0]}]).valid, true);

        const duplicateAreaBullets = [
            '## Release Note',
            '- **Nomon Clip**: Fixed empty search placeholder text.',
            '- **Clip**: Disabled Pango markup parsing in shortcut toast notifications.',
        ].join('\n');

        const mergedNotes = parseReleaseNotes(duplicateAreaBullets);
        assertEqual(mergedNotes.length, 1);
        assertEqual(mergedNotes[0].title, 'Clip');
        assertEqual(
            mergedNotes[0].description,
            'Fixed empty search placeholder text. Disabled Pango markup parsing in shortcut toast notifications.'
        );
    });

    test('parses multiple Title/Description blocks into separate entries without leaking subsequent Title lines', () => {
        const multiBlock = [
            '## Summary',
            'Updates across Island and Clip.',
            '',
            '## Release Note',
            'Title: Island',
            'Description: Improved compact pill spacing and hover animations.',
            '',
            'Title: Clip',
            'Description: Fixed shortcut conflict warning for <Super>v in preferences.',
            'Also refined image thumbnail caching.',
            '',
            '## Verification',
            '- make check',
        ].join('\n');

        const notes = parseReleaseNotes(multiBlock);
        assertEqual(notes.length, 2);
        assertDeepEqual(notes[0], {
            title: 'Island',
            description: 'Improved compact pill spacing and hover animations.',
        });
        assertDeepEqual(notes[1], {
            title: 'Clip',
            description: 'Fixed shortcut conflict warning for <Super>v in preferences. Also refined image thumbnail caching.',
        });
        assert(!notes[0].description.includes('Title:'), 'Subsequent Title: line must not leak into first description');

        const validation = validateUpdatesData(notes.map(n => ({date: '2026-12-24', ...n})));
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);

        const summary = parseReleaseNote(multiBlock, {
            changedFiles: ['extensions/island/extension.js', 'extensions/clip/extension.js'],
        });
        assert(summary !== null);
        assertEqual(summary.title, 'Island & Clip');
        assert(summary.description.includes('Island:'));
        assert(summary.description.includes('Clip:'));
    });

    test('coalesces duplicate normalized titles across multiple Title/Description blocks and supports bulleted and description-only blocks', () => {
        const duplicateBlocks = [
            '## Release Note',
            '- **Title**: Nomon Clip',
            '- **Description**: Added <Super>v shortcut conflict detection.',
            '- **Title**: Clip',
            '- **Description**: Improved PNG thumbnail rendering in the clipboard palette.',
        ].join('\n');

        const merged = parseReleaseNotes(duplicateBlocks);
        assertEqual(merged.length, 1);
        assertDeepEqual(merged[0], {
            title: 'Clip',
            description: 'Added <Super>v shortcut conflict detection. Improved PNG thumbnail rendering in the clipboard palette.',
        });

        const descriptionOnly = [
            '## Release Note',
            'Description: Updated standalone <uuid>.shell-extension.zip install instructions.',
        ].join('\n');
        const inferred = parseReleaseNotes(descriptionOnly, {
            changedFiles: ['docs/index.html'],
        });
        assertEqual(inferred.length, 1);
        assertDeepEqual(inferred[0], {
            title: 'Website',
            description: 'Updated standalone <uuid>.shell-extension.zip install instructions.',
        });
    });
});

describe('Updates Changelog — Internal-Only Path Filter', () => {
    test('skips PRs that only touch tests/, scripts/, .github/, docs/updates.json, or non-live docs/', () => {
        assertEqual(isInternalOnlyChange([]), true);
        assertEqual(isInternalOnlyChange(['tests/focus.test.js']), true);
        assertEqual(isInternalOnlyChange(['scripts/check.sh', '.github/workflows/ci.yml']), true);
        assertEqual(isInternalOnlyChange(['docs/updates.json']), true);
        assertEqual(isInternalOnlyChange(['docs/updates-archive.json']), true);
        assertEqual(isInternalOnlyChange(['./tests/a.js', 'scripts/b.sh', 'docs/c.md']), true);
    });

    test('allows PRs that touch live website assets, extensions, tools, or shared files', () => {
        assertEqual(isInternalOnlyChange(['docs/app.js', 'docs/index.html', 'docs/styles.css']), false);
        assertEqual(isInternalOnlyChange(['docs/assets/logo.svg']), false);
        assertEqual(isInternalOnlyChange(['docs/index.html', 'docs/updates.json']), false);
        assertEqual(isInternalOnlyChange(['extensions/island/extension.js', 'tests/island.test.js']), false);
        assertEqual(isInternalOnlyChange(['tools/manager/ui/window.js']), false);
        assertEqual(isInternalOnlyChange(['shared/lifecycle.js', 'docs/updates.json']), false);
    });

    test('CLI --apply records live website PRs with a Release Note and skips blank or docs/updates.json-only PRs', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-changelog-website-XXXXXX');
        const scriptPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'update-changelog.mjs']);
        const updatesPath = GLib.build_filenamev([tmpDir, 'updates.json']);
        const bodyPath = GLib.build_filenamev([tmpDir, 'body.txt']);
        const filesPath = GLib.build_filenamev([tmpDir, 'files.txt']);

        try {
            writeTmpFile(updatesPath, '[]\n');

            // 1. Live website PR with explicit Release Note -> recorded as Website
            writeTmpFile(bodyPath, '## Summary\nImproved showcase.\n\n## Release Note\nAdded interactive keyboard navigation hints to the live showcase.\n');
            writeTmpFile(filesPath, 'docs/index.html\ndocs/app.js\ndocs/styles.css\n');

            const applyWebsite = await execCommand([
                'node',
                scriptPath,
                '--apply',
                `--updates=${updatesPath}`,
                '--date=2026-12-24',
                '--pr-number=901',
                '--pr-title=feat(site): add keyboard hints',
                `--pr-body-file=${bodyPath}`,
                `--files-file=${filesPath}`,
            ]);
            assertEqual(applyWebsite.ok, true, `Expected website PR apply to succeed: ${applyWebsite.stderr}`);
            assert(applyWebsite.stdout.includes('Changelog inserted: Website'), `Unexpected stdout: ${applyWebsite.stdout}`);

            const [, afterWebsiteBytes] = Gio.File.new_for_path(updatesPath).load_contents(null);
            const afterWebsite = JSON.parse(new TextDecoder('utf-8').decode(afterWebsiteBytes));
            assertEqual(afterWebsite.totalCount, 1);
            assertEqual(afterWebsite.archiveUrl, undefined);
            assertEqual(afterWebsite.entries.length, 1);
            assertEqual(afterWebsite.entries[0].title, 'Website');
            assertEqual(afterWebsite.entries[0].pr, 901);

            // 2. Live website PR with empty Release Note -> skipped
            writeTmpFile(bodyPath, '## Summary\nMinor CSS spacing tweak.\n\n## Release Note\n<!-- Leave blank -->\n');
            const applyBlankWebsite = await execCommand([
                'node',
                scriptPath,
                '--apply',
                `--updates=${updatesPath}`,
                '--date=2026-12-24',
                '--pr-number=902',
                '--pr-title=chore(site): tweak spacing',
                `--pr-body-file=${bodyPath}`,
                `--files-file=${filesPath}`,
            ]);
            assertEqual(applyBlankWebsite.ok, true, `Expected blank website PR to exit 0: ${applyBlankWebsite.stderr}`);
            assert(applyBlankWebsite.stdout.includes('[SKIP]'), `Expected [SKIP] for blank website PR: ${applyBlankWebsite.stdout}`);

            // 3. docs/updates.json-only PR even with Release Note -> skipped as internal-only
            writeTmpFile(bodyPath, '## Release Note\nTitle: Website\nDescription: Should never be applied for changelog-only PRs.\n');
            writeTmpFile(filesPath, 'docs/updates.json\n');
            const applyUpdatesJsonOnly = await execCommand([
                'node',
                scriptPath,
                '--apply',
                `--updates=${updatesPath}`,
                '--date=2026-12-24',
                '--pr-number=903',
                '--pr-title=docs: update changelog',
                `--pr-body-file=${bodyPath}`,
                `--files-file=${filesPath}`,
            ]);
            assertEqual(applyUpdatesJsonOnly.ok, true, `Expected docs/updates.json-only PR to exit 0: ${applyUpdatesJsonOnly.stderr}`);
            assert(applyUpdatesJsonOnly.stdout.includes('[SKIP]'), `Expected [SKIP] for docs/updates.json-only PR: ${applyUpdatesJsonOnly.stdout}`);

            const [, finalBytes] = Gio.File.new_for_path(updatesPath).load_contents(null);
            const finalPayload = JSON.parse(new TextDecoder('utf-8').decode(finalBytes));
            assertEqual(finalPayload.totalCount, 1, 'Blank website PR and docs/updates.json-only PR must not add entries');
            assertEqual(finalPayload.entries.length, 1, 'Blank website PR and docs/updates.json-only PR must not add entries');
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('CLI --apply skips docs/updates-archive.json-only PRs and writes valid compact split files when >12 entries', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-changelog-split-XXXXXX');
        const scriptPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'update-changelog.mjs']);
        const updatesPath = GLib.build_filenamev([tmpDir, 'updates.json']);
        const archivePath = GLib.build_filenamev([tmpDir, 'updates-archive.json']);
        const bodyPath = GLib.build_filenamev([tmpDir, 'body.txt']);
        const filesPath = GLib.build_filenamev([tmpDir, 'files.txt']);

        try {
            const seedEntries = [];
            for (let i = 0; i < UPDATES_RECENT_LIMIT; i++) {
                const day = String(20 - i).padStart(2, '0');
                seedEntries.push({
                    date: `2026-12-${day}`,
                    title: 'Island',
                    description: `Seeded changelog entry ${i + 1} with user-facing details.`,
                    pr: 800 - i,
                });
            }
            writeTmpFile(updatesPath, `${JSON.stringify({
                totalCount: seedEntries.length,
                entries: seedEntries,
            })}\n`);

            // 1. docs/updates-archive.json-only PR even with Release Note -> skipped as internal-only
            writeTmpFile(bodyPath, '## Release Note\nTitle: Website\nDescription: Should never be applied for archive-only PRs.\n');
            writeTmpFile(filesPath, 'docs/updates-archive.json\n');
            const applyArchiveOnly = await execCommand([
                'node',
                scriptPath,
                '--apply',
                `--updates=${updatesPath}`,
                '--date=2026-12-25',
                '--pr-number=910',
                '--pr-title=docs: update archive',
                `--pr-body-file=${bodyPath}`,
                `--files-file=${filesPath}`,
            ]);
            assertEqual(applyArchiveOnly.ok, true, `Expected docs/updates-archive.json-only PR to exit 0: ${applyArchiveOnly.stderr}`);
            assert(applyArchiveOnly.stdout.includes('[SKIP]'), `Expected [SKIP] for docs/updates-archive.json-only PR: ${applyArchiveOnly.stdout}`);
            assertEqual(Gio.File.new_for_path(archivePath).query_exists(null), false, 'Skipped archive-only PR must not create archive file');

            // 2. Adding a 13th entry splits into compact summary updates.json + updates-archive.json
            writeTmpFile(bodyPath, '## Release Note\nTitle: Website\nDescription: Added lazy archive loading for older changelog entries.\n');
            writeTmpFile(filesPath, 'docs/index.html\ndocs/js/updatesPanel.js\n');
            const applySplit = await execCommand([
                'node',
                scriptPath,
                '--apply',
                `--updates=${updatesPath}`,
                '--date=2026-12-25',
                '--pr-number=911',
                '--pr-title=feat(site): lazy-load archive',
                `--pr-body-file=${bodyPath}`,
                `--files-file=${filesPath}`,
            ]);
            assertEqual(applySplit.ok, true, `Expected split --apply to succeed: ${applySplit.stderr}`);

            const [, summaryBytes] = Gio.File.new_for_path(updatesPath).load_contents(null);
            const summaryRaw = new TextDecoder('utf-8').decode(summaryBytes);
            const summary = JSON.parse(summaryRaw);
            assertEqual(summaryRaw.trim().includes('\n'), false, 'CLI --apply must write compact minified updates.json');
            assertEqual(summary.totalCount, UPDATES_RECENT_LIMIT + 1);
            assertEqual(summary.archiveUrl, './updates-archive.json');
            assertEqual(summary.entries.length, UPDATES_RECENT_LIMIT);
            assertEqual(summary.entries[0].title, 'Website');
            assertEqual(summary.entries[0].pr, 911);

            const archiveFile = Gio.File.new_for_path(archivePath);
            assert(archiveFile.query_exists(null), 'CLI --apply must write updates-archive.json when >12 entries');
            const [, archiveBytes] = archiveFile.load_contents(null);
            const archiveRaw = new TextDecoder('utf-8').decode(archiveBytes);
            const archive = JSON.parse(archiveRaw);
            assertEqual(archiveRaw.trim().includes('\n'), false, 'CLI --apply must write compact minified updates-archive.json');
            assert(Array.isArray(archive) && archive.length === 1, 'Expected 1 archived entry when 13 total entries exist');
            assertEqual(archive[0].pr, 800 - (UPDATES_RECENT_LIMIT - 1));

            // 3. Both generated files must pass CLI --validate
            const validateSummary = await execCommand(['node', scriptPath, '--validate', updatesPath]);
            assertEqual(validateSummary.ok, true, `Generated summary updates.json failed --validate: ${validateSummary.stderr}`);
            const validateArchive = await execCommand(['node', scriptPath, '--validate', archivePath]);
            assertEqual(validateArchive.ok, true, `Generated updates-archive.json failed --validate: ${validateArchive.stderr}`);
        } finally {
            removeDirRecursive(tmpDir);
        }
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

    test('inserts a separate entry instead of truncating or dropping when same-day merge would exceed MAX_DESCRIPTION_LENGTH', () => {
        const firstDesc = 'Newly opened windows that launch already maximized now respect auto-pad-maximize immediately, and dense BSP auto-tiling launches stay balanced without overlapping tiles or overflowing margins across displays.';
        const secondDesc = 'Added smarter directional window swap fallbacks for multi-monitor setups, refined dock clearance margins during workspace switches, and improved shortcut capture responsiveness in preferences.';
        assert(firstDesc.length + secondDesc.length > MAX_DESCRIPTION_LENGTH);

        const initial = [
            {date: '2026-12-22', title: 'Inset', description: firstDesc, pr: 65},
        ];

        const res = upsertUpdateEntry(initial, {
            date: '2026-12-22',
            title: 'Inset',
            description: secondDesc,
            pr: 68,
        });

        assertEqual(res.changed, true);
        assertEqual(res.action, 'inserted');
        assertEqual(res.entries.length, 2);
        assertEqual(res.entries[0].description, secondDesc);
        assertEqual(res.entries[0].pr, 68);
        assertEqual(res.entries[1].description, firstDesc);
        assertEqual(res.entries[1].pr, 65);
        const validation = validateUpdatesData(res.entries);
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);

        // Re-applying the same PR remains idempotent
        const reapplyPr = upsertUpdateEntry(res.entries, {
            date: '2026-12-22',
            title: 'Inset',
            description: secondDesc,
            pr: 68,
        });
        assertEqual(reapplyPr.changed, false);
        assertEqual(reapplyPr.action, 'unchanged');
        assertEqual(reapplyPr.entries.length, 2);

        // Adding a note alongside an entry already at MAX_DESCRIPTION_LENGTH inserts cleanly rather than dropping
        const atLimitDesc = `${'A'.repeat(MAX_DESCRIPTION_LENGTH - 1)}.`;
        const fullRes = upsertUpdateEntry(
            [{date: '2026-12-22', title: 'Island', description: atLimitDesc, pr: 74}],
            {date: '2026-12-22', title: 'Island', description: 'Additional polish for tooltips.', pr: 77}
        );
        assertEqual(fullRes.changed, true);
        assertEqual(fullRes.action, 'inserted');
        assertEqual(fullRes.entries.length, 2);
        assertEqual(fullRes.entries[0].description, 'Additional polish for tooltips.');
        assertEqual(fullRes.entries[1].description, atLimitDesc);
        assertEqual(validateUpdatesData(fullRes.entries).valid, true);

        // Re-applying identical content without a PR number remains idempotent
        const reapplyContent = upsertUpdateEntry(fullRes.entries, {
            date: '2026-12-22',
            title: 'island',
            description: 'Additional polish for tooltips.',
        });
        assertEqual(reapplyContent.changed, false);
        assertEqual(reapplyContent.action, 'unchanged');
        assertEqual(reapplyContent.entries.length, 2);
    });

    test('preserves new PR release notes when existing same-day/same-area entry is 250-325 chars near MAX_DESCRIPTION_LENGTH', () => {
        const existingIsland = 'Added GNOME Light and High Contrast theme support, interactive notification banner action buttons, and inline volume feedback when scrolling over the compact capsule, alongside smoother fullscreen/Overview transitions and lower idle power usage.';
        const existingInset = 'Fixed GNOME Shell 50 and 51 OSD notifications, unmaximized half-tiled windows cleanly before resizing, improved multi-monitor keyboard move and dock connector tracking, eliminated backward jumps during rapid Wayland tiling animations, cached missing dock schemas, and added Auto-Tile floating reset with shortcut validation.';
        assert(existingIsland.length >= 245 && existingIsland.length <= 325);
        assert(existingInset.length >= 245 && existingInset.length <= 325);

        const initial = [
            {date: '2026-12-23', title: 'Island', description: existingIsland, pr: 74},
            {date: '2026-12-23', title: 'Inset', description: existingInset, pr: 68},
        ];

        const pr77Batch = [
            {
                date: '2026-12-23',
                title: 'Island',
                description: 'Hardened local and opt-in remote album art loading with file-type, DNS, redirect, and image-header checks, added interactive action buttons to the expanded notification list, and added shortcut reset and conflict warnings in preferences.',
                pr: 77,
            },
            {
                date: '2026-12-23',
                title: 'Inset',
                description: 'Extended keyboard shortcut conflict detection in preferences to check sibling Nomon extensions in addition to GNOME system shortcuts.',
                pr: 77,
            },
        ];

        const applied = upsertUpdateEntries(initial, pr77Batch);
        assertEqual(applied.changed, true);
        assertDeepEqual(
            applied.actions.map(a => `${a.title}:${a.action}`),
            ['Island:inserted', 'Inset:inserted']
        );
        assertEqual(applied.entries.length, 4);
        assertDeepEqual(
            applied.entries.map(e => `${e.title}:${e.pr}`),
            ['Island:77', 'Inset:77', 'Island:74', 'Inset:68']
        );
        assertEqual(applied.entries[0].description, pr77Batch[0].description);
        assertEqual(applied.entries[1].description, pr77Batch[1].description);
        assertEqual(applied.entries[2].description, existingIsland);
        assertEqual(applied.entries[3].description, existingInset);

        const validation = validateUpdatesData(applied.entries);
        assertDeepEqual(validation.errors, []);
        assertEqual(validation.valid, true);

        // Re-applying PR #77 is completely idempotent
        const reapplied = upsertUpdateEntries(applied.entries, pr77Batch);
        assertEqual(reapplied.changed, false);
        assertDeepEqual(
            reapplied.actions.map(a => `${a.title}:${a.action}`),
            ['Island:unchanged', 'Inset:unchanged']
        );
        assertDeepEqual(reapplied.entries, applied.entries);
    });

    test('upsertUpdateEntries preserves bullet order and is idempotent on re-apply', () => {
        const initial = [
            {date: '2026-12-22', title: 'Website', description: 'Added a live Updates changelog feed.'},
            {date: '2026-12-21', title: 'Inset', description: 'Decoupled automatic window tiling.'},
        ];

        const batch = [
            {date: '2026-12-22', title: 'Inset', description: 'Fixed auto-pad-maximize on newly opened maximized windows.'},
            {date: '2026-12-22', title: 'Clip', description: 'Clarified empty search state messaging.'},
            {date: '2026-12-22', title: 'Salah', description: 'Fixed next-prayer lookup across wide timezone offsets.'},
        ];

        const first = upsertUpdateEntries(initial, batch);
        assertEqual(first.changed, true);
        assertDeepEqual(
            first.entries.map(e => `${e.date}:${e.title}`),
            ['2026-12-22:Inset', '2026-12-22:Clip', '2026-12-22:Salah', '2026-12-22:Website', '2026-12-21:Inset']
        );
        assertEqual(validateUpdatesData(first.entries).valid, true);

        const second = upsertUpdateEntries(first.entries, batch);
        assertEqual(second.changed, false);
        assertDeepEqual(second.entries, first.entries);
    });

    test('preserves starred and pr metadata when prepending or merging entries', () => {
        const initial = [
            {
                date: '2026-12-22',
                title: 'Offline Audit',
                description: 'Remote art is now disabled by default so Nomon runs strictly offline.',
                starred: true,
                pr: 66,
            },
        ];

        const prepended = upsertUpdateEntry(initial, {
            date: '2026-12-23',
            title: 'Inset',
            description: 'Refined tiling spacing across secondary monitors.',
            pr: 67,
        });
        assertEqual(prepended.changed, true);
        assertEqual(prepended.entries.length, 2);
        assertEqual(prepended.entries[0].title, 'Inset');
        assertEqual(prepended.entries[0].pr, 67);
        assertEqual(prepended.entries[1].title, 'Offline Audit');
        assertEqual(prepended.entries[1].starred, true);
        assertEqual(prepended.entries[1].pr, 66);

        const merged = upsertUpdateEntry(initial, {
            date: '2026-12-22',
            title: 'Offline Audit',
            description: 'Added static CI offline checks.',
        });
        assertEqual(merged.changed, true);
        assertEqual(merged.action, 'merged');
        assertEqual(merged.entries[0].starred, true);
        assertEqual(merged.entries[0].pr, 66);
    });

    test('skips duplicate entries matching an existing pr number or identical title and description across dates', () => {
        const initial = [
            {
                date: '2026-12-22',
                title: 'Offline Audit',
                description: 'Remote art is now disabled by default so Nomon runs strictly offline.',
                starred: true,
                pr: 66,
            },
        ];

        const samePr = upsertUpdateEntry(initial, {
            date: '2026-12-23',
            title: 'Island',
            description: 'Different text from same PR.',
            pr: 66,
        });
        assertEqual(samePr.changed, false);
        assertEqual(samePr.action, 'unchanged');
        assertEqual(samePr.entries.length, 1);
        assertEqual(samePr.entries[0].starred, true);

        const sameContentLaterDate = upsertUpdateEntry(initial, {
            date: '2026-12-23',
            title: 'offline audit',
            description: 'Remote art is now disabled by default so Nomon runs strictly offline.',
        });
        assertEqual(sameContentLaterDate.changed, false);
        assertEqual(sameContentLaterDate.action, 'unchanged');
        assertEqual(sameContentLaterDate.entries.length, 1);
    });

    test('upsertUpdateEntries preserves all bullets sharing the same pr number and stays idempotent on re-apply', () => {
        const initial = [
            {date: '2026-12-22', title: 'Offline Audit', description: 'Remote art is disabled by default.', starred: true, pr: 66},
        ];

        const multiBulletPr = [
            {date: '2026-12-22', title: 'Inset', description: 'Fixed auto-pad-maximize on newly opened maximized windows.', pr: 67},
            {date: '2026-12-22', title: 'Clip', description: 'Clarified empty search state messaging.', pr: 67},
            {date: '2026-12-22', title: 'Salah', description: 'Fixed next-prayer lookup across wide timezone offsets.', pr: 67},
            {date: '2026-12-22', title: 'Manager & Focus', description: 'Fixed dark mode headerbar wordmark visibility.', pr: 67},
        ];

        const first = upsertUpdateEntries(initial, multiBulletPr);
        assertEqual(first.changed, true);
        assertDeepEqual(
            first.entries.map(e => `${e.title}:${e.pr}`),
            ['Inset:67', 'Clip:67', 'Salah:67', 'Manager & Focus:67', 'Offline Audit:66']
        );
        assertDeepEqual(
            first.actions.map(a => a.action),
            ['inserted', 'inserted', 'inserted', 'inserted']
        );
        assertEqual(validateUpdatesData(first.entries).valid, true);

        // Re-running with the same PR on the same day is completely idempotent
        const reappliedSameDay = upsertUpdateEntries(first.entries, multiBulletPr);
        assertEqual(reappliedSameDay.changed, false);
        assertDeepEqual(
            reappliedSameDay.actions.map(a => a.action),
            ['unchanged', 'unchanged', 'unchanged', 'unchanged']
        );
        assertDeepEqual(reappliedSameDay.entries, first.entries);

        // Re-running with the same PR on a later date or after manual title edit stays idempotent
        const manuallyRenamed = first.entries.map(e =>
            e.title === 'Clip' ? {...e, title: 'Clipboard Vault'} : e
        );
        const reappliedLater = upsertUpdateEntries(
            manuallyRenamed,
            multiBulletPr.map(e => ({...e, date: '2026-12-23'}))
        );
        assertEqual(reappliedLater.changed, false);
        assertDeepEqual(
            reappliedLater.actions.map(a => a.action),
            ['unchanged', 'unchanged', 'unchanged', 'unchanged']
        );
        assertDeepEqual(reappliedLater.entries, manuallyRenamed);
    });

    test('upsertUpdateEntries merges colliding same-day title from a different PR while inserting sibling bullets', () => {
        const initial = [
            {date: '2026-12-22', title: 'Inset', description: 'Added dock auto-hide option.', pr: 65},
        ];

        const incoming = [
            {date: '2026-12-22', title: 'Inset', description: 'Fixed newly opened maximized windows.', pr: 68},
            {date: '2026-12-22', title: 'Clip', description: 'Improved snippet search messaging.', pr: 68},
        ];

        const res = upsertUpdateEntries(initial, incoming);
        assertEqual(res.changed, true);
        assertDeepEqual(
            res.actions.map(a => `${a.title}:${a.action}`),
            ['Inset:merged', 'Clip:inserted']
        );
        assertEqual(res.entries.length, 2);
        const insetEntry = res.entries.find(e => e.title === 'Inset');
        const clipEntry = res.entries.find(e => e.title === 'Clip');
        assert(insetEntry.description.includes('Added dock auto-hide option.'));
        assert(insetEntry.description.includes('Fixed newly opened maximized windows.'));
        assertEqual(insetEntry.pr, 65);
        assertEqual(clipEntry.pr, 68);
        assertEqual(validateUpdatesData(res.entries).valid, true);
    });
});

describe('Updates Changelog — CLI Argument Parsing', () => {
    test('treats flag-like values for --pr-title as literal strings instead of boolean options', () => {
        const validateInjection = parseCliArgs([
            '--apply',
            '--updates', 'docs/updates.json',
            '--pr-title', '--validate',
            '--pr-number', '70',
        ]);
        assertEqual(validateInjection.apply, true);
        assertEqual(validateInjection.validate, undefined);
        assertEqual(validateInjection['pr-title'], '--validate');
        assertEqual(validateInjection['pr-number'], '70');
        assertEqual(validateInjection.updates, 'docs/updates.json');

        const applyInjection = parseCliArgs([
            '--validate',
            '--pr-title', '--apply',
            'docs/updates.json',
        ]);
        assertEqual(applyInjection.validate, true);
        assertEqual(applyInjection.apply, undefined);
        assertEqual(applyInjection['pr-title'], '--apply');
        assertDeepEqual(applyInjection._, ['docs/updates.json']);
    });

    test('supports --key=value syntax, positional targets, and -- end-of-options', () => {
        const eqArgs = parseCliArgs([
            '--apply',
            '--updates=docs/updates.json',
            '--date=2026-12-23',
            '--pr-title=--validate docs/updates.json',
            '--pr-number=71',
        ]);
        assertEqual(eqArgs.apply, true);
        assertEqual(eqArgs.validate, undefined);
        assertEqual(eqArgs.updates, 'docs/updates.json');
        assertEqual(eqArgs.date, '2026-12-23');
        assertEqual(eqArgs['pr-title'], '--validate docs/updates.json');
        assertEqual(eqArgs['pr-number'], '71');

        const validateEq = parseCliArgs(['--validate=docs/updates.json']);
        assertEqual(validateEq.validate, 'docs/updates.json');

        const afterDoubleDash = parseCliArgs(['--validate', '--', '--literal-path.json']);
        assertEqual(afterDoubleDash.validate, true);
        assertDeepEqual(afterDoubleDash._, ['--literal-path.json']);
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

    test('rejects local paths (including HTML-tag-adjacent paths), secrets, emails, IPv4 addresses, and internal terms', () => {
        assert(scanOpsecViolations('Saved log to /home/user/debug.log').length > 0);
        assert(scanOpsecViolations('Temp file in /tmp/test.txt').length > 0);
        assert(scanOpsecViolations('Path /Users/alice/work').length > 0);
        assert(scanOpsecViolations('Windows path C:\\Users\\dev').length > 0);
        assert(scanOpsecViolations('<code>/home/alice/secret</code>').includes('local filesystem path'));
        assert(scanOpsecViolations('<span>/tmp/build</span>').includes('local filesystem path'));
        assert(scanOpsecViolations('<span>~/private.key</span>').includes('local filesystem path'));
        assert(scanOpsecViolations(`Token ${'ghp_'}${'abcdefghijklmnopqrstuvwxyz123456'}`).length > 0);
        assert(scanOpsecViolations(`Key ${'AKIA'}${'IOSFODNN7EXAMPLE'}`).length > 0);
        assert(scanOpsecViolations('Contact dev@example.com for help').length > 0);
        assert(scanOpsecViolations('Connected to 192.168.1.42').length > 0);
        assert(scanOpsecViolations('Tested in headless sandbox harness').length > 0);
        assertDeepEqual(scanOpsecViolations('Improved Island animations and fullscreen reveal.'), []);
    });

    test('rejects invalid schema, unsorted dates, exact/same-PR duplicates, and raw HTML', () => {
        const badResult = validateUpdatesData([
            {date: '2026-12-19', title: 'Island', description: 'Older entry placed first.', starred: 'yes', pr: 0},
            {date: '2026-12-21', title: '<b>Clip</b>', description: 'Contains raw HTML tags.'},
            {date: '2026-12-21', title: '<b>Clip</b>', description: 'Contains raw HTML tags.'},
            {date: '2026-12-21', title: 'Focus', description: 'First bullet for PR #99.', pr: 99},
            {date: '2026-12-21', title: 'focus', description: 'Second conflicting bullet for PR #99.', pr: 99},
        ]);
        assertEqual(badResult.valid, false);
        assert(badResult.errors.some(e => e.includes('newest-first')));
        assert(badResult.errors.some(e => e.includes('HTML')));
        assert(badResult.errors.some(e => e.includes('duplicate entry for')));
        assert(badResult.errors.some(e => e.includes('duplicate entry for PR #99')));
        assert(badResult.errors.some(e => e.includes('"starred" must be a boolean')));
        assert(badResult.errors.some(e => e.includes('"pr" must be a positive integer')));

        // Distinct same-day/same-area entries from different PRs are valid
        const distinctSameDay = validateUpdatesData([
            {date: '2026-12-23', title: 'Island', description: 'Hardened album art loading and notification actions.', pr: 77},
            {date: '2026-12-23', title: 'Island', description: 'Added Light and High Contrast theme support.', pr: 74},
        ]);
        assertDeepEqual(distinctSameDay.errors, []);
        assertEqual(distinctSameDay.valid, true);
    });

    test('allows GNOME accelerators and technical placeholders while rejecting real raw HTML/SVG tags and comments', () => {
        const allowedStrings = [
            'Default shortcut <Super>v opens clipboard history cleanly.',
            'Added <Super><Alt>i and <Ctrl><Shift>c shortcuts in preferences.',
            'Download <uuid>.shell-extension.zip from GitHub Releases.',
            'Characters like &, <, or > display cleanly as plain text.',
        ];
        for (const text of allowedStrings) {
            assertEqual(containsRawHtmlTag(text), false, `Expected allowed text to pass containsRawHtmlTag: ${text}`);
        }

        const validEntries = validateUpdatesData([
            {
                date: '2026-12-24',
                title: 'Clip <Super>v Shortcut',
                description: 'Bound <Super>v, <Super><Alt>i, and <Ctrl><Shift>c cleanly and documented <uuid>.shell-extension.zip packaging.',
            },
        ]);
        assertDeepEqual(validEntries.errors, []);
        assertEqual(validEntries.valid, true);

        const rejectedStrings = [
            '<script>alert(1)</script>',
            '<a href="https://example.com">link</a>',
            '<b>bold text</b>',
            'Line break<br/>here',
            'Closing tag</div>',
            '<img src="x" onerror="alert(1)">',
            '<svg onload="alert(1)"></svg>',
            '<iframe src="https://example.com"></iframe>',
            '<!-- hidden comment -->',
            '<style>body { display: none; }</style>',
            '<meta name="referrer" content="no-referrer">',
            '<form><input type="text"><button>Go</button></form>',
            '<object data="x"></object>',
            '<embed src="x">',
        ];
        for (const text of rejectedStrings) {
            assertEqual(containsRawHtmlTag(text), true, `Expected raw HTML to be rejected by containsRawHtmlTag: ${text}`);
            const descCheck = validateUpdatesData([
                {date: '2026-12-24', title: 'Island', description: `Description with ${text} inside.`},
            ]);
            assertEqual(descCheck.valid, false, `validateUpdatesData must reject raw HTML in description: ${text}`);
            assert(descCheck.errors.some(e => e.includes('raw HTML tags')), `Expected HTML tag error for: ${text}`);
        }

        const titleHtmlCheck = validateUpdatesData([
            {date: '2026-12-24', title: '<em>Island</em>', description: 'Valid plain description text.'},
        ]);
        assertEqual(titleHtmlCheck.valid, false);
        assert(titleHtmlCheck.errors.some(e => e.includes('"title" must not contain raw HTML tags')));
    });

    test('committed docs/updates.json and docs/updates-archive.json use compact split format within retention bounds', () => {
        const updatesFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates.json']));
        const [, summaryBytes] = updatesFile.load_contents(null);
        const summaryRaw = new TextDecoder('utf-8').decode(summaryBytes);
        const summary = JSON.parse(summaryRaw);

        assert(!Array.isArray(summary) && typeof summary === 'object', 'docs/updates.json must be a summary object');
        assert(Array.isArray(summary.entries), 'docs/updates.json must contain an entries array');
        assert(summary.entries.length <= UPDATES_RECENT_LIMIT, `docs/updates.json must contain at most ${UPDATES_RECENT_LIMIT} recent entries`);
        assert(summaryBytes.length <= 6144, `docs/updates.json should stay compact (<= 6 KB), got ${summaryBytes.length} bytes`);
        assertEqual(summaryRaw.trim().includes('\n'), false, 'docs/updates.json must be compact minified JSON');

        const archiveFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates-archive.json']));
        assert(archiveFile.query_exists(null), 'docs/updates-archive.json must exist when archiveUrl is referenced');
        const [, archiveBytes] = archiveFile.load_contents(null);
        const archiveRaw = new TextDecoder('utf-8').decode(archiveBytes);
        const archive = JSON.parse(archiveRaw);

        assert(Array.isArray(archive) && archive.length > 0, 'docs/updates-archive.json must be a non-empty JSON array');
        assertEqual(archiveRaw.trim().includes('\n'), false, 'docs/updates-archive.json must be compact minified JSON');
        assertEqual(summary.archiveUrl, './updates-archive.json');
        assertEqual(summary.totalCount, summary.entries.length + archive.length);
        assert(summary.totalCount <= UPDATES_RETENTION_LIMIT, `Combined changelog window must stay bounded (<= ${UPDATES_RETENTION_LIMIT})`);
    });

    test('committed docs/updates.json and docs/updates-archive.json pass full cross-file schema, starred retention, and OPSEC validation', () => {
        const updatesFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates.json']));
        const [, summaryBytes] = updatesFile.load_contents(null);
        const summary = JSON.parse(new TextDecoder('utf-8').decode(summaryBytes));

        const archiveFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates-archive.json']));
        const [, archiveBytes] = archiveFile.load_contents(null);
        const archive = JSON.parse(new TextDecoder('utf-8').decode(archiveBytes));

        const result = validateUpdatesData(summary, {archive});
        assertDeepEqual(result.errors, [], 'Split changelog summary + archive must have zero validation or OPSEC errors');
        assertEqual(result.valid, true);

        const archiveOnly = validateUpdatesData(archive);
        assertDeepEqual(archiveOnly.errors, [], 'docs/updates-archive.json must pass standalone validation');
        assertEqual(archiveOnly.valid, true);

        const combined = mergeUpdatesPayload(summary, archive);
        assert(combined.length >= 12, 'Combined changelog should contain historical entries');

        const offlineAudit = combined.find(entry => entry.pr === 66);
        assert(offlineAudit !== undefined, 'Starred PR #66 offline audit entry must be preserved across bounded retention');
        assertEqual(offlineAudit.starred, true, 'Offline audit entry should remain starred');
    });

    test('splitUpdatesPayload and applyRetentionWindow bound total entries while preserving starred entries', () => {
        const entries = [];
        for (let i = 0; i < 75; i++) {
            const day = String(31 - Math.floor(i / 3)).padStart(2, '0');
            entries.push({
                date: `2026-12-${day}`,
                title: `Area ${i + 1}`,
                description: `Release note entry number ${i + 1} with plain user-facing summary text.`,
                ...(i === 72 ? {starred: true} : {}),
                pr: 300 - i,
            });
        }

        const retained = applyRetentionWindow(entries, 60);
        assertEqual(retained.length, 60, 'Retention window must cap total entries to 60');
        assert(retained.some(e => e.starred === true && e.pr === 228), 'Retention window must preserve older starred entry');

        const {summary, archive} = splitUpdatesPayload(entries);
        assertEqual(summary.entries.length, UPDATES_RECENT_LIMIT);
        assertEqual(archive.length, 48);
        assertEqual(summary.totalCount, 60);
        assertEqual(summary.archiveUrl, './updates-archive.json');
        assert(archive.some(e => e.starred === true && e.pr === 228), 'Archive must preserve starred entry');

        const check = validateUpdatesData(summary, {archive});
        assertEqual(check.valid, true, check.errors.join('; '));

        // <= 12 entries must omit archiveUrl
        const small = splitUpdatesPayload(entries.slice(0, 8));
        assertEqual(small.summary.totalCount, 8);
        assertEqual(small.summary.entries.length, 8);
        assertEqual(small.archive.length, 0);
        assertEqual(small.summary.archiveUrl, undefined);
        const smallCheck = validateUpdatesData(small.summary);
        assertEqual(smallCheck.valid, true, smallCheck.errors.join('; '));
    });

    test('validateUpdatesData catches cross-file ordering, count mismatch, archiveUrl errors, and archive OPSEC violations', () => {
        const recent = [
            {date: '2026-12-30', title: 'Island', description: 'Recent island update with valid text.'},
        ];
        const outOfOrderArchive = [
            {date: '2026-12-31', title: 'Inset', description: 'Newer date erroneously placed inside archive.'},
        ];
        const orderRes = validateUpdatesData(
            {totalCount: 2, archiveUrl: './updates-archive.json', entries: recent},
            {archive: outOfOrderArchive}
        );
        assertEqual(orderRes.valid, false);
        assert(orderRes.errors.some(e => e.includes('newest-first')), orderRes.errors.join('; '));

        const countRes = validateUpdatesData(
            {totalCount: 5, archiveUrl: './updates-archive.json', entries: recent},
            {archive: [{date: '2026-12-29', title: 'Inset', description: 'Older archived entry with valid text.'}]}
        );
        assertEqual(countRes.valid, false);
        assert(countRes.errors.some(e => e.includes('count mismatch')), countRes.errors.join('; '));

        const missingUrlRes = validateUpdatesData(
            {totalCount: 2, entries: recent},
            {archive: [{date: '2026-12-29', title: 'Inset', description: 'Older archived entry with valid text.'}]}
        );
        assertEqual(missingUrlRes.valid, false);
        assert(missingUrlRes.errors.some(e => e.includes('"archiveUrl" is required')), missingUrlRes.errors.join('; '));

        const opsecArchiveRes = validateUpdatesData(
            {totalCount: 2, archiveUrl: './updates-archive.json', entries: recent},
            {archive: [{date: '2026-12-29', title: 'Inset', description: 'Leaked path /home/alice/secret inside archive.'}]}
        );
        assertEqual(opsecArchiveRes.valid, false);
        assert(opsecArchiveRes.errors.some(e => e.includes('OPSEC violation')), opsecArchiveRes.errors.join('; '));
    });
});

describe('Docs Website — CSP, Links, OPSEC & Parity', () => {
    function readRepoText(...segments) {
        const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
        const [, bytes] = file.load_contents(null);
        return new TextDecoder('utf-8').decode(bytes);
    }

    test('docs/index.html declares a strict Content-Security-Policy meta tag and rel="noopener" on all external links', () => {
        const html = readRepoText('docs', 'index.html');

        const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
        const cspMeta = metaTags.find(tag =>
            /\bhttp-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(tag)
        );
        assert(cspMeta !== undefined, 'docs/index.html must include a Content-Security-Policy meta tag');
        assert(cspMeta.includes("default-src 'self'"), 'CSP must restrict default-src to self');
        assert(cspMeta.includes("script-src 'self'"), 'CSP must restrict script-src to self');
        assert(cspMeta.includes("connect-src 'self'"), 'CSP must allow self fetch for updates.json');
        assert(cspMeta.includes("object-src 'none'"), 'CSP must forbid plugins via object-src none');

        const blankLinks = (html.match(/<a\b[^>]*>/gi) || []).filter(tag =>
            /\btarget\s*=\s*(?:"_blank"|'_blank')/i.test(tag)
        );
        assert(blankLinks.length > 0, 'Expected at least one target="_blank" link in docs/index.html');
        for (const tag of blankLinks) {
            const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
            const relTokens = (relMatch ? (relMatch[1] ?? relMatch[2] ?? '') : '')
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean);
            assert(relTokens.includes('noopener'), `target="_blank" link must include rel="noopener": ${tag}`);
            assert(relTokens.includes('noreferrer'), `target="_blank" link must include rel="noreferrer": ${tag}`);
        }
    });

    test('docs/ files contain zero OPSEC-forbidden terms and match extension shell-version parity', () => {
        const forbiddenPatterns = [
            /\b(?:stitch|devbox|jules|sandbox|subagent|harness|xvfb|dbus-run-session|github_token|workflow_dispatch|jm\d+-[0-9a-f]{6,})\b/i,
            /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
            /\b(?:g\x6fd|tanr[i\u0131])\b/i,
        ];

        for (const rel of ['index.html', 'app.js', 'styles.css', 'updates.json', 'updates-archive.json']) {
            const content = readRepoText('docs', rel);
            for (const rx of forbiddenPatterns) {
                assertEqual(rx.test(content), false, `docs/${rel} must not match forbidden pattern ${rx}`);
            }
        }

        // Shell-version parity between extensions/*/metadata.json and docs/index.html
        const extDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'extensions']));
        const enumerator = extDir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        const versions = new Set();
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                continue;
            const metaPath = GLib.build_filenamev([ROOT_DIR, 'extensions', info.get_name(), 'metadata.json']);
            const metaFile = Gio.File.new_for_path(metaPath);
            if (!metaFile.query_exists(null))
                continue;
            const [, bytes] = metaFile.load_contents(null);
            const meta = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            for (const v of meta['shell-version'] ?? [])
                versions.add(String(v));
        }
        enumerator.close(null);

        const sorted = Array.from(versions).sort((a, b) => Number(a) - Number(b));
        assert(sorted.length >= 2, 'Expected extensions to declare shell-version entries');

        const html = readRepoText('docs', 'index.html');
        const rangeRx = new RegExp(`GNOME\\s+Shell\\s+${sorted[0]}\\s*(?:[\u2013\u2014-]|or|and)\\s*${sorted[sorted.length - 1]}`, 'i');
        assert(rangeRx.test(html), `docs/index.html must advertise GNOME Shell ${sorted[0]}\u2013${sorted[sorted.length - 1]}`);
    });

    test('docs/app.js decouples Auto-Tile from Inset padding and updates only timer nodes on 1s tick', () => {
        const appJs = readRepoText('docs', 'app.js');

        // Auto-Tile must not be disabled when insetEnabled is false
        assert(!appJs.includes('expAutoTileBtn.disabled = !state.insetEnabled'),
            'expAutoTileBtn must not be disabled when Inset padding is toggled off');
        assert(!appJs.includes('const autoTileActive = state.insetEnabled && state.inset'),
            'Auto-Tile active state must be independent of state.insetEnabled');

        // 1-second Focus tick must call renderFocusTick() instead of full render()
        assert(appJs.includes('function renderFocusTick()'), 'docs/app.js must define renderFocusTick()');
        const tickerMatch = appJs.match(/function ensureTicker\(\)[\s\S]*?\n\}/);
        assert(tickerMatch !== null, 'Expected ensureTicker() in docs/app.js');
        assert(tickerMatch[0].includes('renderFocusTick()'), 'ensureTicker() must call renderFocusTick() on 1s ticks');
        assert(!tickerMatch[0].includes('render();'), 'ensureTicker() must not call full render() every second');
    });

    test('docs/index.html and docs/app.js provide an accessible extension selector matching all extensions/*/metadata.json', () => {
        const html = readRepoText('docs', 'index.html');
        const appJs = readRepoText('docs', 'app.js');
        const extensions = listExtensionMetadata();
        assert(extensions.length >= 6, 'Expected extensions/ to contain extension metadata.json files');

        for (const {slug, meta} of extensions) {
            const isExperimental = meta.experimental === true;
            if (isExperimental) {
                const uncheckedRx = new RegExp(`<input\\s+type="checkbox"\\s+name="install-ext"\\s+value="${slug}">`);
                assert(
                    uncheckedRx.test(html),
                    `Expected experimental extension "${slug}" checkbox to be unchecked by default`
                );
            } else {
                const checkedRx = new RegExp(`<input\\s+type="checkbox"\\s+name="install-ext"\\s+value="${slug}"\\s+checked>`);
                assert(
                    checkedRx.test(html),
                    `Expected core extension "${slug}" checkbox to be checked by default`
                );
            }
        }

        // GitHub Releases link and standalone zip install instructions
        assert(html.includes('https://github.com/bedwen/nomon/releases'), 'docs/index.html must link to GitHub Releases');
        assert(html.includes('gnome-extensions install'), 'docs/index.html must document gnome-extensions install');
        assert(appJs.includes('function initInstallSelector()'), 'docs/app.js must define initInstallSelector()');
        assert(appJs.includes('initInstallSelector();'), 'docs/app.js must call initInstallSelector()');
    });

    test('scripts/check-docs.mjs validates extension checkbox/app.js parity and HTML-tag-adjacent OPSEC paths', async () => {
        const checkDocsPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'check-docs.mjs']);

        async function runFixture({
            htmlOverride = null,
            appJsOverride = null,
            extensions = [
                {slug: 'alpha', uuid: 'alpha@nomon.local', experimental: false},
                {slug: 'beta', uuid: 'beta@nomon.local', experimental: true},
            ],
        } = {}) {
            const tmpRoot = GLib.dir_make_tmp('nomon-docs-parity-XXXXXX');
            try {
                for (const ext of extensions) {
                    const meta = {
                        uuid: ext.uuid,
                        name: `Nomon ${ext.slug}`,
                        'shell-version': ['50', '51'],
                    };
                    if (ext.experimental)
                        meta.experimental = true;
                    writeTmpFile(
                        GLib.build_filenamev([tmpRoot, 'extensions', ext.slug, 'metadata.json']),
                        `${JSON.stringify(meta, null, 2)}\n`
                    );
                }

                const defaultHtml = [
                    '<!doctype html>',
                    '<html lang="en">',
                    '<head>',
                    '  <meta charset="utf-8">',
                    '  <meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'">',
                    '  <meta name="referrer" content="no-referrer">',
                    '  <link rel="stylesheet" href="./styles.css">',
                    '</head>',
                    '<body>',
                    '  <p>GNOME Shell 50–51</p>',
                    '  <span>~/Documents</span>',
                    '  <p>alpha@nomon.local beta@nomon.local</p>',
                    '  <input type="checkbox" name="install-ext" value="alpha" checked>',
                    '  <input type="checkbox" name="install-ext" value="beta">',
                    '  <script type="module" src="./app.js"></script>',
                    '</body>',
                    '</html>',
                    '',
                ].join('\n');

                const defaultAppJs = [
                    'const MANAGER_EXTS = [',
                    "    {id: 'alpha', name: 'Alpha', uuid: 'alpha@nomon.local', enabled: true, desc: 'Core [demo].'},",
                    "    {id: 'beta', name: 'Beta', uuid: 'beta@nomon.local', enabled: false, desc: 'Experimental.'},",
                    '];',
                    "const CORE_INSTALL_EXTS = ['alpha'];",
                    "const EXPERIMENTAL_INSTALL_EXTS = ['beta'];",
                    'const ALL_INSTALL_EXTS = [...CORE_INSTALL_EXTS, ...EXPERIMENTAL_INSTALL_EXTS];',
                    'void MANAGER_EXTS;',
                    'void ALL_INSTALL_EXTS;',
                    '',
                ].join('\n');

                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'index.html']), htmlOverride ?? defaultHtml);
                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'app.js']), appJsOverride ?? defaultAppJs);
                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'styles.css']), 'body { color: #111; }\n');

                return await execCommand(['node', checkDocsPath, tmpRoot]);
            } finally {
                removeDirRecursive(tmpRoot);
            }
        }

        // Baseline fixture passes including allowlisted <span>~/Documents</span>
        const okRes = await runFixture();
        assertEqual(okRes.ok, true, `Expected valid fixture to pass: ${okRes.stderr}`);

        // Missing install-ext checkbox
        const missingCheckbox = await runFixture({
            htmlOverride: [
                '<!doctype html><html><head>',
                '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                '<meta name="referrer" content="no-referrer">',
                '</head><body>',
                '<p>GNOME Shell 50–51</p>',
                '<p>alpha@nomon.local beta@nomon.local</p>',
                '<input type="checkbox" name="install-ext" value="alpha" checked>',
                '</body></html>',
            ].join('\n'),
        });
        assertEqual(missingCheckbox.ok, false, 'Missing install-ext checkbox must fail');
        assert(missingCheckbox.stderr.includes('missing install-ext checkbox for "beta"'), missingCheckbox.stderr);

        // Experimental extension erroneously checked
        const experimentalChecked = await runFixture({
            htmlOverride: [
                '<!doctype html><html><head>',
                '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                '<meta name="referrer" content="no-referrer">',
                '</head><body>',
                '<p>GNOME Shell 50–51</p>',
                '<p>alpha@nomon.local beta@nomon.local</p>',
                '<input type="checkbox" name="install-ext" value="alpha" checked>',
                '<input type="checkbox" name="install-ext" value="beta" checked>',
                '</body></html>',
            ].join('\n'),
        });
        assertEqual(experimentalChecked.ok, false, 'Checked experimental extension must fail');
        assert(experimentalChecked.stderr.includes('should be unchecked (experimental)'), experimentalChecked.stderr);

        // Extra unknown install-ext checkbox
        const extraCheckbox = await runFixture({
            htmlOverride: [
                '<!doctype html><html><head>',
                '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                '<meta name="referrer" content="no-referrer">',
                '</head><body>',
                '<p>GNOME Shell 50–51</p>',
                '<p>alpha@nomon.local beta@nomon.local</p>',
                '<input type="checkbox" name="install-ext" value="alpha" checked>',
                '<input type="checkbox" name="install-ext" value="beta">',
                '<input type="checkbox" name="install-ext" value="ghost">',
                '</body></html>',
            ].join('\n'),
        });
        assertEqual(extraCheckbox.ok, false, 'Unknown install-ext checkbox must fail');
        assert(extraCheckbox.stderr.includes('unknown install-ext checkbox "ghost"'), extraCheckbox.stderr);

        // Missing extension in MANAGER_EXTS and wrong enabled state
        const badManager = await runFixture({
            appJsOverride: [
                'const MANAGER_EXTS = [',
                "    {id: 'alpha', uuid: 'alpha@nomon.local', enabled: false},",
                '];',
                "const CORE_INSTALL_EXTS = ['alpha'];",
                "const ALL_INSTALL_EXTS = ['alpha', 'beta'];",
                '',
            ].join('\n'),
        });
        assertEqual(badManager.ok, false, 'MANAGER_EXTS mismatch must fail');
        assert(badManager.stderr.includes('missing "beta" in docs/app.js MANAGER_EXTS'), badManager.stderr);
        assert(badManager.stderr.includes('MANAGER_EXTS entry "alpha" has enabled=false'), badManager.stderr);

        // Mismatch in CORE_INSTALL_EXTS and ALL_INSTALL_EXTS
        const badInstallLists = await runFixture({
            appJsOverride: [
                'const MANAGER_EXTS = [',
                "    {id: 'alpha', uuid: 'alpha@nomon.local', enabled: true},",
                "    {id: 'beta', uuid: 'beta@nomon.local', enabled: false},",
                '];',
                "const CORE_INSTALL_EXTS = ['alpha', 'beta'];",
                "const ALL_INSTALL_EXTS = ['alpha'];",
                '',
            ].join('\n'),
        });
        assertEqual(badInstallLists.ok, false, 'CORE_INSTALL_EXTS / ALL_INSTALL_EXTS mismatch must fail');
        assert(badInstallLists.stderr.includes('unexpected "beta" in docs/app.js CORE_INSTALL_EXTS'), badInstallLists.stderr);
        assert(badInstallLists.stderr.includes('missing "beta" in docs/app.js ALL_INSTALL_EXTS'), badInstallLists.stderr);

        // HTML-tag-adjacent local paths caught by tightened OPSEC rule
        const leakedHome = await runFixture({
            htmlOverride: [
                '<!doctype html><html><head>',
                '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                '<meta name="referrer" content="no-referrer">',
                '</head><body>',
                '<p>GNOME Shell 50–51</p>',
                '<p>alpha@nomon.local beta@nomon.local</p>',
                '<code>/home/alice/secret</code>',
                '<input type="checkbox" name="install-ext" value="alpha" checked>',
                '<input type="checkbox" name="install-ext" value="beta">',
                '</body></html>',
            ].join('\n'),
        });
        assertEqual(leakedHome.ok, false, 'HTML-tag-adjacent /home/ path must fail OPSEC');
        assert(leakedHome.stderr.includes('local filesystem path'), leakedHome.stderr);

        // Non-allowlisted ~/Documents/... subpath must still fail OPSEC
        const leakedDocumentsSubpath = await runFixture({
            htmlOverride: [
                '<!doctype html><html><head>',
                '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                '<meta name="referrer" content="no-referrer">',
                '</head><body>',
                '<p>GNOME Shell 50–51</p>',
                '<p>alpha@nomon.local beta@nomon.local</p>',
                '<span>~/Documents/secret.txt</span>',
                '<input type="checkbox" name="install-ext" value="alpha" checked>',
                '<input type="checkbox" name="install-ext" value="beta">',
                '</body></html>',
            ].join('\n'),
        });
        assertEqual(leakedDocumentsSubpath.ok, false, 'Non-allowlisted ~/Documents subpath must fail OPSEC');
        assert(leakedDocumentsSubpath.stderr.includes('local filesystem path'), leakedDocumentsSubpath.stderr);

        // OPSEC leak inside docs/updates-archive.json must be caught by check-docs.mjs
        const tmpArchiveRoot = GLib.dir_make_tmp('nomon-docs-archive-opsec-XXXXXX');
        try {
            writeTmpFile(
                GLib.build_filenamev([tmpArchiveRoot, 'docs', 'index.html']),
                [
                    '<!doctype html><html><head>',
                    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
                    '<meta name="referrer" content="no-referrer">',
                    '</head><body><p>Clean</p></body></html>',
                ].join('\n')
            );
            writeTmpFile(GLib.build_filenamev([tmpArchiveRoot, 'docs', 'styles.css']), 'body { color: #fff; }\n');
            writeTmpFile(
                GLib.build_filenamev([tmpArchiveRoot, 'docs', 'updates-archive.json']),
                JSON.stringify([{date: '2026-12-20', title: 'Island', description: 'Leaked /home/alice/private path.'}])
            );
            const archiveOpsecRes = await execCommand(['node', checkDocsPath, tmpArchiveRoot]);
            assertEqual(archiveOpsecRes.ok, false, 'check-docs.mjs must catch OPSEC violations in docs/updates-archive.json');
            assert(
                archiveOpsecRes.stderr.includes('docs/updates-archive.json') &&
                archiveOpsecRes.stderr.includes('local filesystem path'),
                archiveOpsecRes.stderr
            );
        } finally {
            removeDirRecursive(tmpArchiveRoot);
        }
    });

    test('docs/js/ modules are treated as live website assets with Website area title', () => {
        assertEqual(isInternalOnlyChange(['docs/js/updatesPanel.js']), false);
        assertEqual(isInternalOnlyChange(['docs/js/stagePreview.js', 'tests/docsA11y.test.js']), false);
        assertEqual(inferAreaTitle(['docs/js/updatesPanel.js']), 'Website');
    });

    test('validateUpdatesData rejects titles and descriptions ending with trailing ellipsis', () => {
        const truncatedTitle = validateUpdatesData([
            {
                date: '2026-12-29',
                title: 'Truncated headline…',
                description: 'Complete description without any trailing ellipsis.',
            },
        ]);
        assertEqual(truncatedTitle.valid, false);
        assert(truncatedTitle.errors.some(e => e.includes('"title"') && e.includes('ellipsis')), truncatedTitle.errors.join('; '));

        const truncatedTitleAscii = validateUpdatesData([
            {
                date: '2026-12-29',
                title: 'Truncated headline...',
                description: 'Complete description without any trailing ellipsis.',
            },
        ]);
        assertEqual(truncatedTitleAscii.valid, false);
        assert(truncatedTitleAscii.errors.some(e => e.includes('"title"') && e.includes('ellipsis')), truncatedTitleAscii.errors.join('; '));

        const truncatedDesc = validateUpdatesData([
            {
                date: '2026-12-29',
                title: 'Website',
                description: 'This description ends mid-sentence with an ellipsis…',
            },
        ]);
        assertEqual(truncatedDesc.valid, false);
        assert(truncatedDesc.errors.some(e => e.includes('"description"') && e.includes('ellipsis')), truncatedDesc.errors.join('; '));

        const truncatedDescAscii = validateUpdatesData([
            {
                date: '2026-12-29',
                title: 'Website',
                description: 'This description ends mid-sentence with ASCII dots...',
            },
        ]);
        assertEqual(truncatedDescAscii.valid, false);
        assert(truncatedDescAscii.errors.some(e => e.includes('"description"') && e.includes('ellipsis')), truncatedDescAscii.errors.join('; '));
    });

    test('parseReleaseNotes supports plural Release Notes heading and comma-separated multi-area bold prefixes', () => {
        const notes = parseReleaseNotes([
            '## Summary',
            'Cross-extension responsiveness improvements.',
            '',
            '## Release Notes',
            '- **Clip, File, and Touchpad**: Faster clipboard search, parallel multi-file processing, and lower-latency gesture controls.',
        ].join('\n'));
        assertEqual(notes.length, 1);
        assertEqual(notes[0].title, 'Clip, File, and Touchpad');
        assert(notes[0].description.includes('Faster clipboard search'));
    });

    test('scanOpsecViolations enforces prohibited-word parity with check-docs.mjs', () => {
        const prohibitedWord = `g${String.fromCharCode(111)}d`;
        const violations = scanOpsecViolations(`Avoid using ${prohibitedWord} in public docs.`);
        assert(violations.includes('prohibited word'), `Expected prohibited word violation, got: ${violations.join(', ')}`);
    });
});

describe('Updates Changelog — Direct Main Commit Sync', () => {
    test('parseDirectCommitNotes extracts user-facing feat and docs(site) commits and skips PR/merge/bot/internal/chore commits', () => {
        const featNotes = parseDirectCommitNotes({
            sha: '96d53dcf91cc13a84853fe1d7d529a1f82ddf102',
            subject: 'feat(island): unify header quick actions and frosted capsule sliders',
            body: '',
            author: 'bedwen',
            changedFiles: ['extensions/island/ui/expandedView.js', 'extensions/island/stylesheet.css'],
        });
        assertEqual(featNotes.length, 1);
        assertDeepEqual(featNotes[0], {
            title: 'Island',
            description: 'Unify header quick actions and frosted capsule sliders.',
        });

        const multiScopeNotes = parseDirectCommitNotes({
            sha: '7e9f67687dc7b4b61541e1c380724a3963fc9fd5',
            subject: 'feat(clip,file,shelf): add smart transforms, safe chained workflows, and opt-in TTL',
            body: '',
            author: 'bedwen',
            changedFiles: ['extensions/clip/logic/textTransformLogic.js', 'extensions/file/logic/workflowLogic.js', 'extensions/shelf/logic/shelfStoreLogic.js'],
        });
        assertEqual(multiScopeNotes.length, 1);
        assertEqual(multiScopeNotes[0].title, 'Clip, File & Shelf');

        const siteNotes = parseDirectCommitNotes({
            sha: '2eda90aa927a1f8f9989cff6fcfa46091a9a33e4',
            subject: 'docs(site): refresh interactive previews, manager hub, and quick start guide',
            body: '',
            author: 'bedwen',
            changedFiles: ['docs/index.html', 'docs/js/managerPreview.js'],
        });
        assertEqual(siteNotes.length, 1);
        assertEqual(siteNotes[0].title, 'Website');

        const explicitBodyNotes = parseDirectCommitNotes({
            sha: 'abcdef1234567890',
            subject: 'feat(focus): update session analytics',
            body: '## Release Note\nTitle: Focus\nDescription: Added a visual tag heatmap for completed focus sessions.\n',
            author: 'bedwen',
            changedFiles: ['tools/focus/ui/heatmapWidget.js'],
        });
        assertEqual(explicitBodyNotes.length, 1);
        assertDeepEqual(explicitBodyNotes[0], {
            title: 'Focus',
            description: 'Added a visual tag heatmap for completed focus sessions.',
        });

        // Skipped cases: merge commit, squash PR commit, bot author, chore/ci/test/refactor/fix, internal-only paths
        assertDeepEqual(parseDirectCommitNotes({
            subject: 'Merge pull request #216 from bedwen/feature',
            author: 'bedwen',
            changedFiles: ['extensions/clip/extension.js'],
        }), []);
        assertDeepEqual(parseDirectCommitNotes({
            subject: 'feat(clip): add layout-aware virtual paste (#216)',
            author: 'bedwen',
            changedFiles: ['extensions/clip/extension.js'],
        }), []);
        assertDeepEqual(parseDirectCommitNotes({
            subject: 'feat(island): automated update',
            author: 'github-actions[bot]',
            changedFiles: ['extensions/island/extension.js'],
        }), []);
        for (const ignoredSubject of [
            'chore(deps): bump internal helper',
            'ci: tighten workflow caching',
            'test(clip): add unit tests',
            'refactor(inset): simplify layout helper',
            'fix(island): avoid duplicate redraw',
            'docs: update changelog for PR #216',
        ]) {
            assertDeepEqual(parseDirectCommitNotes({
                subject: ignoredSubject,
                author: 'bedwen',
                changedFiles: ['extensions/island/extension.js'],
            }), [], `Expected "${ignoredSubject}" to be ignored`);
        }
        assertDeepEqual(parseDirectCommitNotes({
            subject: 'feat(tests): add test helper',
            author: 'bedwen',
            changedFiles: ['tests/updatesChangelog.test.js', 'scripts/check.sh', 'docs/updates.json'],
        }), []);
    });

    test('commit metadata is validated and deduplicates repeat direct-commit upserts by short SHA prefix', () => {
        assertEqual(normalizeCommitSha('96D53DCF91CC'), '96d53dcf91cc');
        assertEqual(normalizeCommitSha('not-a-sha'), undefined);
        assertEqual(normalizeCommitSha('123456'), undefined);

        const initial = [
            {
                date: '2026-12-31',
                title: 'Island',
                description: 'Unified header quick actions and frosted capsule sliders.',
                commit: '96d53dc',
            },
        ];

        const validCheck = validateUpdatesData(initial);
        assertEqual(validCheck.valid, true, validCheck.errors.join('; '));

        const invalidShaCheck = validateUpdatesData([
            {
                date: '2026-12-31',
                title: 'Island',
                description: 'Unified header quick actions and frosted capsule sliders.',
                commit: 'INVALID!',
            },
        ]);
        assertEqual(invalidShaCheck.valid, false);
        assert(invalidShaCheck.errors.some(e => e.includes('"commit"')), invalidShaCheck.errors.join('; '));

        // Re-upserting with full 40-char SHA matching existing 7-char prefix must be idempotent
        const repeat = upsertUpdateEntries(initial, [
            {
                date: '2026-12-31',
                title: 'Island',
                description: 'Different summary text for the exact same commit.',
                commit: '96d53dcf91cc13a84853fe1d7d529a1f82ddf102',
            },
        ]);
        assertEqual(repeat.changed, false);
        assertEqual(repeat.entries.length, 1);
        assertEqual(repeat.actions[0].action, 'unchanged');
    });

    test('CLI --apply-commit records direct feature commits idempotently and --validate --file validates target path', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-changelog-commit-XXXXXX');
        const scriptPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'update-changelog.mjs']);
        const updatesPath = GLib.build_filenamev([tmpDir, 'updates.json']);
        const filesPath = GLib.build_filenamev([tmpDir, 'files.txt']);

        try {
            writeTmpFile(updatesPath, '[]\n');
            writeTmpFile(filesPath, 'extensions/island/ui/expandedView.js\nextensions/island/stylesheet.css\n');

            const firstApply = await execCommand([
                'node',
                scriptPath,
                '--apply-commit',
                `--updates=${updatesPath}`,
                '--date=2026-12-31',
                '--commit-sha=96d53dcf91cc13a84853fe1d7d529a1f82ddf102',
                '--commit-subject=feat(island): unify header quick actions and frosted capsule sliders',
                '--commit-author=bedwen',
                `--files-file=${filesPath}`,
            ]);
            assertEqual(firstApply.ok, true, `Expected --apply-commit to succeed: ${firstApply.stderr}`);
            assert(firstApply.stdout.includes('Changelog inserted: Island'), firstApply.stdout);

            // Second run with same SHA must be skipped as idempotent
            const secondApply = await execCommand([
                'node',
                scriptPath,
                '--apply-commit',
                `--updates=${updatesPath}`,
                '--date=2026-12-31',
                '--commit-sha=96d53dc',
                '--commit-subject=feat(island): unify header quick actions and frosted capsule sliders',
                '--commit-author=bedwen',
                `--files-file=${filesPath}`,
            ]);
            assertEqual(secondApply.ok, true, `Expected idempotent repeat --apply-commit to succeed: ${secondApply.stderr}`);
            assert(secondApply.stdout.includes('[SKIP]'), secondApply.stdout);

            // Squash-merged PR commit must be skipped
            const prCommit = await execCommand([
                'node',
                scriptPath,
                '--apply-commit',
                `--updates=${updatesPath}`,
                '--date=2026-12-31',
                '--commit-sha=1234567',
                '--commit-subject=feat(island): add something via PR (#220)',
                '--commit-author=bedwen',
                `--files-file=${filesPath}`,
            ]);
            assertEqual(prCommit.ok, true);
            assert(prCommit.stdout.includes('[SKIP]'), prCommit.stdout);

            // --validate --file <path> must validate the specified file
            const validateWithFileFlag = await execCommand([
                'node',
                scriptPath,
                '--validate',
                '--file',
                updatesPath,
            ]);
            assertEqual(validateWithFileFlag.ok, true, `Expected --validate --file to succeed: ${validateWithFileFlag.stderr}`);

            const [, bytes] = Gio.File.new_for_path(updatesPath).load_contents(null);
            const payload = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            assertEqual(payload.totalCount, 1);
            assertEqual(payload.entries[0].title, 'Island');
            assertEqual(payload.entries[0].commit, '96d53dc');
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('committed docs/updates.json and docs/updates-archive.json maintain valid direct-commit metadata within rolling retention bounds', () => {
        const updatesFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates.json']));
        const [, summaryBytes] = updatesFile.load_contents(null);
        const summary = JSON.parse(new TextDecoder('utf-8').decode(summaryBytes));

        const archiveFile = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'updates-archive.json']));
        const hasArchive = typeof summary.archiveUrl === 'string' && summary.archiveUrl.trim().length > 0;
        let archive = [];
        if (hasArchive) {
            assert(archiveFile.query_exists(null), 'docs/updates-archive.json must exist when archiveUrl is present');
            const [, archiveBytes] = archiveFile.load_contents(null);
            archive = JSON.parse(new TextDecoder('utf-8').decode(archiveBytes));
        }

        const validation = validateUpdatesData(summary, hasArchive ? {archive} : {});
        assertDeepEqual(validation.errors, [], 'Committed changelog summary and archive must pass schema and OPSEC validation');
        assertEqual(validation.valid, true);

        const combined = mergeUpdatesPayload(summary, archive);
        assert(summary.entries.length <= UPDATES_RECENT_LIMIT, `Summary entries must stay within ${UPDATES_RECENT_LIMIT}`);
        assert(combined.length <= UPDATES_RETENTION_LIMIT, `Combined entries must stay within ${UPDATES_RETENTION_LIMIT}`);
        assertEqual(summary.totalCount, combined.length, 'summary.totalCount must equal recent + archive entry count');

        // Any direct-to-main entries still inside the rolling window must have normalized 7-char lowercase SHAs
        for (const entry of combined) {
            if (entry.commit === undefined)
                continue;
            assertEqual(
                entry.commit,
                normalizeCommitSha(entry.commit)?.slice(0, 7),
                `Direct commit metadata must be a normalized 7-char lowercase SHA, got ${entry.commit}`
            );
            assertEqual(isValidIsoDate(entry.date), true, `Direct commit ${entry.commit} must have a valid ISO date`);
        }
    });

    test('CLI --apply-commit backfills multiple direct-to-main commits and rotates older unstarred entries at the retention cap', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-changelog-backfill-XXXXXX');
        const scriptPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'update-changelog.mjs']);
        const updatesPath = GLib.build_filenamev([tmpDir, 'updates.json']);
        const archivePath = GLib.build_filenamev([tmpDir, 'updates-archive.json']);
        const filesPath = GLib.build_filenamev([tmpDir, 'files.txt']);

        try {
            const seeded = [];
            for (let i = 0; i < UPDATES_RETENTION_LIMIT; i++) {
                const day = String(30 - Math.floor(i / 2)).padStart(2, '0');
                const entry = {
                    date: `2026-12-${day}`,
                    title: `Area ${i + 1}`,
                    description: `Seeded changelog entry ${i + 1} with user-facing details.`,
                };
                if (i === UPDATES_RETENTION_LIMIT - 3) {
                    entry.starred = true;
                    entry.pr = 66;
                } else if (i >= UPDATES_RETENTION_LIMIT - 2) {
                    entry.commit = i === UPDATES_RETENTION_LIMIT - 2 ? '5df9677' : '37478ed';
                } else {
                    entry.pr = 500 - i;
                }
                seeded.push(entry);
            }

            const initialSplit = splitUpdatesPayload(seeded);
            writeTmpFile(updatesPath, `${JSON.stringify(initialSplit.summary)}\n`);
            writeTmpFile(archivePath, `${JSON.stringify(initialSplit.archive)}\n`);

            writeTmpFile(filesPath, 'extensions/island/ui/expandedView.js\n');
            const firstBackfill = await execCommand([
                'node',
                scriptPath,
                '--apply-commit',
                `--updates=${updatesPath}`,
                '--date=2026-12-31',
                '--commit-sha=96d53dcf91cc13a84853fe1d7d529a1f82ddf102',
                '--commit-subject=feat(island): unify header quick actions and capsule sliders',
                '--commit-author=bedwen',
                `--files-file=${filesPath}`,
            ]);
            assertEqual(firstBackfill.ok, true, `First --apply-commit failed: ${firstBackfill.stderr}`);

            writeTmpFile(filesPath, 'docs/index.html\ndocs/js/managerPreview.js\n');
            const secondBackfill = await execCommand([
                'node',
                scriptPath,
                '--apply-commit',
                `--updates=${updatesPath}`,
                '--date=2026-12-31',
                '--commit-sha=2eda90aa927a1f8f9989cff6fcfa46091a9a33e4',
                '--commit-subject=docs(site): refresh interactive previews and quick start guide',
                '--commit-author=bedwen',
                `--files-file=${filesPath}`,
            ]);
            assertEqual(secondBackfill.ok, true, `Second --apply-commit failed: ${secondBackfill.stderr}`);

            const [, summaryBytes] = Gio.File.new_for_path(updatesPath).load_contents(null);
            const summary = JSON.parse(new TextDecoder('utf-8').decode(summaryBytes));
            const [, archiveBytes] = Gio.File.new_for_path(archivePath).load_contents(null);
            const archive = JSON.parse(new TextDecoder('utf-8').decode(archiveBytes));

            assertEqual(summary.entries.length, UPDATES_RECENT_LIMIT);
            assertEqual(archive.length, UPDATES_RETENTION_LIMIT - UPDATES_RECENT_LIMIT);
            assertEqual(summary.totalCount, UPDATES_RETENTION_LIMIT);
            assertEqual(summary.archiveUrl, './updates-archive.json');

            assertEqual(summary.entries[0].commit, '2eda90a');
            assertEqual(summary.entries[0].title, 'Website');
            assertEqual(summary.entries[1].commit, '96d53dc');
            assertEqual(summary.entries[1].title, 'Island');

            const combined = mergeUpdatesPayload(summary, archive);
            assertEqual(combined.length, UPDATES_RETENTION_LIMIT);
            assert(combined.some(e => e.starred === true && e.pr === 66), 'Starred entry must survive rolling rotation');
            assertEqual(combined.some(e => e.commit === '37478ed'), false, 'Oldest unstarred direct commit must rotate out at cap');
            assertEqual(combined.some(e => e.commit === '5df9677'), false, 'Second oldest unstarred direct commit must rotate out at cap');

            const validateSummary = await execCommand(['node', scriptPath, '--validate', updatesPath]);
            assertEqual(validateSummary.ok, true, `Rotated updates.json failed --validate: ${validateSummary.stderr}`);
            const validateArchive = await execCommand(['node', scriptPath, '--validate', archivePath]);
            assertEqual(validateArchive.ok, true, `Rotated updates-archive.json failed --validate: ${validateArchive.stderr}`);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });
});
