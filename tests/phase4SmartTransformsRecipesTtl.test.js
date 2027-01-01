/**
 * tests/phase4SmartTransformsRecipesTtl.test.js
 *
 * Phase 4 unit and contract tests covering:
 * - Nomon Clip smart contextual transforms & RGBA/HSLA color preservation
 * - Nomon File safe chained workflow recipes (strict allowlist, zero shell strings, schema, builder UI)
 * - Nomon Shelf opt-in TTL (default 0 OFF, clear-on-logout default false, pinned exemption, tooltip metadata)
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';

import {
    applyTextTransform,
    cleanUrlTrackingParams,
    decodeBase64Utf8,
    encodeBase64Utf8,
    getContextualTransforms,
    hasMarkdownSyntax,
    isDecodableBase64Text,
    isValidHttpUrl,
    isValidJsonText,
    markdownToPlainText,
    minifyJson,
    prettyPrintJson,
} from '../extensions/clip/logic/textTransformLogic.js';
import {
    convertCssColor,
    formatAllColorFormats,
    formatColorHsla,
    formatColorRgba,
    getContextualColorCopyActions,
} from '../extensions/clip/logic/colorFormatLogic.js';

import {
    ALLOWED_WORKFLOW_STEP_IDS,
    BUILTIN_WORKFLOWS,
    buildRecipesSlice,
    getMatchingWorkflows,
    isAllowedWorkflowStep,
    parseCustomWorkflowsJson,
    planWorkflowSteps,
    serializeWorkflowsJson,
    validateWorkflow,
} from '../extensions/file/logic/workflowLogic.js';

import {
    ITEM_KINDS,
    createShelfItem,
} from '../extensions/shelf/logic/shelfItemLogic.js';
import {
    attachRemainingTtlMetadata,
    computeItemRemainingTtlMs,
    formatRemainingTtl,
    projectShelfDbusState,
    resolveClearOnLogoutItems,
} from '../extensions/shelf/logic/shelfStoreLogic.js';
import {ShelfManagerService} from '../extensions/shelf/services/shelfManagerService.js';
import {ShelfStorageService} from '../extensions/shelf/services/shelfStorageService.js';

function removeDirRecursive(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return;
    const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const child = GLib.build_filenamev([dirPath, info.get_name()]);
            if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                removeDirRecursive(child);
            } else {
                try {
                    Gio.File.new_for_path(child).delete(null);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        throw e;
                }
            }
        }
    } finally {
        enumerator.close(null);
    }
    try {
        dir.delete(null);
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw e;
    }
}

describe('Phase 4 - Nomon Clip smart transforms & contextual actions', () => {
    test('json-pretty and json-minify detect valid JSON and reject invalid input', () => {
        const raw = '  {"a":1,"b":[2,3]}  ';
        assertEqual(isValidJsonText(raw), true);
        assertEqual(isValidJsonText('{broken'), false);
        assertEqual(prettyPrintJson(raw), '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
        assertEqual(minifyJson('{\n  "a": 1,\n  "b": [2, 3]\n}'), '{"a":1,"b":[2,3]}');

        const okPretty = applyTextTransform(raw, 'json-pretty');
        assertEqual(okPretty.ok, true);
        assert(okPretty.text.includes('\n  "a": 1'));

        const badPretty = applyTextTransform('{broken', 'json-pretty');
        assertEqual(badPretty.ok, false);
        assertEqual(badPretty.reason, 'invalid-input');

        const tooBig = applyTextTransform('{"k":"abcdef"}', 'json-pretty', {maxBytes: 8});
        assertEqual(tooBig.ok, false);
        assertEqual(tooBig.reason, 'too-large');
    });

    test('url-clean strips tracking params with pure URL parsing and keeps other params/fragments', () => {
        const dirty = 'https://example.org/docs/page?keep=1&utm_source=news&utm_medium=email&fbclid=abc&gclid=xyz&mc_cid=11&mc_eid=22&ref=home&lang=en#intro';
        assertEqual(isValidHttpUrl(dirty), true);
        assertEqual(isValidHttpUrl('ftp://example.org/file'), false);
        assertEqual(isValidHttpUrl('not a url'), false);

        const cleaned = cleanUrlTrackingParams(dirty);
        assertEqual(cleaned, 'https://example.org/docs/page?keep=1&lang=en#intro');

        const allTracking = cleanUrlTrackingParams('https://example.org/?utm_campaign=x&ref=nav');
        assertEqual(allTracking, 'https://example.org/');

        const res = applyTextTransform(dirty, 'url-clean');
        assertEqual(res.ok, true);
        assertEqual(res.text, 'https://example.org/docs/page?keep=1&lang=en#intro');

        const invalid = applyTextTransform('file:///etc/passwd', 'url-clean');
        assertEqual(invalid.ok, false);
        assertEqual(invalid.reason, 'invalid-input');
    });

    test('base64-encode and base64-decode handle UTF-8 safely without gi:// imports', () => {
        const samples = ['hello world', 'café résumé', '日本語テスト', 'Nomon 🚀✨'];
        for (const s of samples) {
            const encoded = encodeBase64Utf8(s);
            assertEqual(isDecodableBase64Text(encoded), true, `Expected valid base64 for: ${s}`);
            assertEqual(decodeBase64Utf8(encoded), s);

            const encRes = applyTextTransform(s, 'base64-encode');
            assertEqual(encRes.ok, true);
            assertEqual(encRes.text, encoded);

            const decRes = applyTextTransform(encoded, 'base64-decode');
            assertEqual(decRes.ok, true);
            assertEqual(decRes.text, s);
        }

        // Plain words / invalid base64 / invalid UTF-8 bytes are rejected
        assertEqual(isDecodableBase64Text('hello'), false);
        assertEqual(isDecodableBase64Text('not base64!'), false);
        assertEqual(isDecodableBase64Text('test'), false);
        assertEqual(applyTextTransform('not base64!', 'base64-decode').reason, 'invalid-input');

        // Output size bound enforced on decode
        const longB64 = encodeBase64Utf8('abcdefghijkl');
        assertEqual(applyTextTransform(longB64, 'base64-decode', {maxBytes: 6}).reason, 'too-large');
    });

    test('markdown-to-plain detects Markdown and strips formatting cleanly in linear time', () => {
        const md = [
            '# Title Heading',
            '',
            'Paragraph with **bold**, *italic*, ~~strike~~, `code`, and [Link](https://example.org).',
            '- Item one',
            '2. Item two',
            '> Quoted note',
            '```js',
            'const x = 1;',
            '```',
            '![Banner](https://example.org/banner.png)',
            'snake_case_identifier stays intact',
        ].join('\n');

        assertEqual(hasMarkdownSyntax(md), true);
        assertEqual(hasMarkdownSyntax('Just a normal sentence.'), false);

        const plain = markdownToPlainText(md);
        assert(plain.includes('Title Heading'));
        assert(plain.includes('Paragraph with bold, italic, strike, code, and Link.'));
        assert(plain.includes('Item one'));
        assert(plain.includes('Item two'));
        assert(plain.includes('Quoted note'));
        assert(plain.includes('const x = 1;'));
        assert(plain.includes('Banner'));
        assert(plain.includes('snake_case_identifier stays intact'));
        assert(!plain.includes('```'));
        assert(!plain.includes('https://example.org'));

        // Adversarial long unclosed delimiters finish instantaneously
        const nasty = `${'['.repeat(5000)}text${'*'.repeat(5000)}`;
        const t0 = Date.now();
        hasMarkdownSyntax(nasty);
        markdownToPlainText(nasty);
        assert(Date.now() - t0 < 500, 'Markdown parser must stay linear-time with zero catastrophic backtracking');
    });

    test('getContextualTransforms returns only relevant chips for the selected item', () => {
        const plainIds = getContextualTransforms({kind: 'text', text: 'simple note'}).map(t => t.id);
        assert(!plainIds.includes('json-pretty'));
        assert(!plainIds.includes('url-clean'));
        assert(!plainIds.includes('base64-decode'));
        assert(!plainIds.includes('markdown-to-plain'));
        assert(plainIds.includes('base64-encode'));

        const jsonIds = getContextualTransforms({kind: 'code', text: '{"ok":true}'}).map(t => t.id);
        assert(jsonIds.includes('json-pretty') && jsonIds.includes('json-minify'));
        assert(!jsonIds.includes('url-clean'));

        const urlIds = getContextualTransforms({kind: 'url', text: 'https://example.org/?utm_source=x'}).map(t => t.id);
        assert(urlIds.includes('url-clean'));
        assert(!urlIds.includes('json-pretty'));

        const b64Ids = getContextualTransforms({kind: 'text', text: encodeBase64Utf8('secret note')}).map(t => t.id);
        assert(b64Ids.includes('base64-decode'));

        const mdIds = getContextualTransforms({kind: 'text', text: '## Hello **world**'}).map(t => t.id);
        assert(mdIds.includes('markdown-to-plain'));

        assertDeepEqual(getContextualTransforms({kind: 'image', text: ''}), []);
    });

    test('colorFormatLogic supports explicit rgba/hsla formatting and contextual alpha-preserving actions', () => {
        assertEqual(formatColorRgba({r: 120, g: 174, b: 237, a: 1}), 'rgba(120, 174, 237, 1)');
        assertEqual(formatColorRgba({r: 120, g: 174, b: 237, a: 0.4}), 'rgba(120, 174, 237, 0.4)');
        assertEqual(formatColorHsla({r: 255, g: 0, b: 0, a: 1}), 'hsla(0, 100%, 50%, 1)');
        assertEqual(formatColorHsla({r: 255, g: 0, b: 0, a: 0.25}), 'hsla(0, 100%, 50%, 0.25)');

        assertEqual(convertCssColor('rgba(10, 20, 30, 0.5)', 'rgba').value, 'rgba(10, 20, 30, 0.5)');
        assertEqual(convertCssColor('rgba(10, 20, 30, 0.5)', 'hsla').value, 'hsla(210, 50%, 8%, 0.5)');
        assertEqual(convertCssColor('#78aeed80', 'rgba').value, 'rgba(120, 174, 237, 0.502)');
        assert(formatAllColorFormats('hsla(120, 100%, 50%, 0.6)').hsla === 'hsla(120, 100%, 50%, 0.6)');

        assertDeepEqual(
            getContextualColorCopyActions('#78aeed').map(a => a.id),
            ['hex', 'rgb', 'hsl']
        );
        assertDeepEqual(
            getContextualColorCopyActions('rgba(120, 174, 237, 0.5)').map(a => a.id),
            ['hex', 'rgba', 'hsla']
        );
    });
});

describe('Phase 4 - Nomon File safe chained workflow recipes', () => {
    test('strictly enforces the 9 allowlisted built-in step IDs and rejects arbitrary shell commands', () => {
        assertDeepEqual([...ALLOWED_WORKFLOW_STEP_IDS], [
            'strip-metadata',
            'resize-image',
            'convert-webp',
            'convert-pdf',
            'compress-pdf',
            'compress-video',
            'create-zip',
            'copy-path',
            'send-to-shelf',
        ]);

        assertEqual(isAllowedWorkflowStep('strip-metadata'), true);
        assertEqual(isAllowedWorkflowStep('rm -rf /'), false);
        assertEqual(isAllowedWorkflowStep('sh -c id'), false);
        assertEqual(isAllowedWorkflowStep('__proto__'), false);

        // Rejects unknown step ID
        const badStep = validateWorkflow({
            id: 'evil',
            name: 'Evil Recipe',
            steps: ['strip-metadata', 'sh -c echo pwned'],
        });
        assertEqual(badStep.ok, false);

        // Rejects unsafe extra fields (command, shell, argv, exec)
        for (const field of ['command', 'shell', 'exec', 'argv', 'script']) {
            const badField = validateWorkflow({
                id: 'sneaky',
                name: 'Sneaky',
                steps: ['strip-metadata'],
                [field]: 'whoami',
            });
            assertEqual(badField.ok, false, `Must reject unsafe field: ${field}`);
        }

        // Valid custom workflow round-trips cleanly
        const valid = [
            {
                id: 'web-and-shelf',
                name: 'Web + Shelf',
                steps: ['strip-metadata', 'resize-image', 'convert-webp', 'send-to-shelf'],
                fileKinds: ['image'],
                enabled: true,
            },
        ];
        const serialized = serializeWorkflowsJson(valid);
        assertEqual(serialized.ok, true);
        const parsed = parseCustomWorkflowsJson(serialized.json);
        assertEqual(parsed.ok, true);
        assertEqual(parsed.workflows.length, 1);
        assertDeepEqual(parsed.workflows[0].steps, valid[0].steps);
    });

    test('includes built-in starter recipes and matches them cleanly by file type', () => {
        const names = BUILTIN_WORKFLOWS.map(w => w.name);
        assert(names.includes('Prepare for Web'));
        assert(names.includes('Safe Share PDF'));
        assert(names.includes('Quick Archive'));

        const allTools = {magick: true, mat2: true, gs: true, qpdf: true, zip: true, ffmpeg: true};
        const imageMatches = getMatchingWorkflows(['/tmp/photo.jpg'], [], allTools);
        assert(imageMatches.some(w => w.label === 'Prepare for Web' && w.enabled));
        assert(imageMatches.some(w => w.label === 'Quick Archive' && w.enabled));
        assert(!imageMatches.some(w => w.label === 'Safe Share PDF'));

        const pdfMatches = getMatchingWorkflows(['/tmp/doc.pdf'], [], allTools);
        assert(pdfMatches.some(w => w.label === 'Safe Share PDF' && w.enabled));
        assert(!pdfMatches.some(w => w.label === 'Prepare for Web'));

        const slice = buildRecipesSlice(['/tmp/photo.png'], [], allTools);
        assert(slice !== null);
        assertEqual(slice.id, 'recipes');
        assertEqual(slice.label, 'Recipes');
        assertEqual(buildRecipesSlice([], [], allTools), null);
    });

    test('planWorkflowSteps chains extensions and labels Step X/Y accurately', () => {
        const plan = planWorkflowSteps(BUILTIN_WORKFLOWS[0], {
            filePaths: ['/tmp/shot.jpg'],
            presets: {imageResizePreset: '1920'},
        });
        assertEqual(plan.ok, true);
        assertEqual(plan.finalExt, 'webp');
        assertDeepEqual(plan.steps.map(s => s.stepLabel), ['Step 1/3', 'Step 2/3', 'Step 3/3']);
        assertEqual(plan.steps[0].inputExt, 'jpg');
        assertEqual(plan.steps[1].action.preset, '1920');
        assertEqual(plan.steps[2].outputExt, 'webp');
    });

    test('workflowLogic, schema, fileProcessorService, and fileSettingsPage satisfy security & layering contracts', async () => {
        const [wfSrc, schemaXml, procSrc, pageSrc] = await Promise.all([
            readTextFile('extensions/file/logic/workflowLogic.js'),
            readTextFile('extensions/file/schemas/org.gnome.shell.extensions.nomon-file.gschema.xml'),
            readTextFile('extensions/file/services/fileProcessorService.js'),
            readTextFile('tools/manager/ui/settings/fileSettingsPage.js'),
        ]);

        assert(!/from\s+['"](gi:\/\/|\.\.\/ui\/|\.\.\/services\/)/.test(wfSrc), 'workflowLogic must remain pure');
        assert(!/sh\s+-c|spawn_command_line/.test(wfSrc), 'workflowLogic must not contain shell strings');
        assert(
            /<key\s+name="custom-workflows-json"\s+type="s">[\s\S]*?<default>'\[\]'<\/default>/.test(schemaXml),
            'schema must define custom-workflows-json (type="s") with default []'
        );
        assert(
            procSrc.includes('_executeWorkflow(') &&
            procSrc.includes('Step ${step.index + 1}/${totalSteps}') &&
            procSrc.includes('0o700'),
            'fileProcessorService must run workflows sequentially in 0700 temp dirs with Step X/Y progress'
        );
        assert(
            pageSrc.includes('Custom Recipes') &&
            pageSrc.includes('custom-workflows-json') &&
            pageSrc.includes('WORKFLOW_STEP_OPTIONS'),
            'fileSettingsPage must expose visual Custom Recipes step builder bound to custom-workflows-json'
        );

        // Verify Manager step IDs match File allowlist exactly
        for (const stepId of ALLOWED_WORKFLOW_STEP_IDS)
            assert(pageSrc.includes(`id: '${stepId}'`), `Manager step builder missing allowlisted step: ${stepId}`);
    });
});

describe('Phase 4 - Nomon Shelf opt-in TTL & clear-on-logout', () => {
    test('remaining TTL metadata exempts pinned items and formats concise tooltip labels', () => {
        const nowMs = 10_000_000;
        const ttlMs = 60 * 60 * 1000;
        const unpinned = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'temp'}, {id: 'u1', now: nowMs - 15 * 60 * 1000}).item;
        const pinned = {
            ...createShelfItem({kind: ITEM_KINDS.TEXT, text: 'keep'}, {id: 'p1', now: nowMs - 55 * 60 * 1000}).item,
            pinned: true,
        };

        assertEqual(computeItemRemainingTtlMs(pinned, {nowMs, ttlMs}), null);
        assertEqual(computeItemRemainingTtlMs(unpinned, {nowMs, ttlMs}), 45 * 60 * 1000);
        assertEqual(computeItemRemainingTtlMs(unpinned, {nowMs, ttlMs: 0}), null);

        assertEqual(formatRemainingTtl(45 * 60 * 1000), 'Expires in 45m');
        assertEqual(formatRemainingTtl(135 * 60 * 1000), 'Expires in 2h 15m');
        assertEqual(formatRemainingTtl(30 * 1000), 'Expires in <1m');
        assertEqual(formatRemainingTtl(0), 'Expires soon');
        assertEqual(formatRemainingTtl(null), null);

        const withMeta = attachRemainingTtlMetadata([unpinned, pinned], {nowMs, ttlMs, clearOnLogout: false});
        assertEqual(withMeta[0].expiresLabel, 'Expires in 45m');
        assertEqual(withMeta[1].expiresLabel, 'Pinned');
        assertEqual(withMeta[1].remainingTtlMs, null);

        const projected = projectShelfDbusState({
            available: true,
            slotCount: 5,
            autoExpireMinutes: 60,
            clearOnLogout: true,
            items: withMeta,
        });
        assertEqual(projected.autoExpireMinutes, 60);
        assertEqual(projected.clearOnLogout, true);
        assertEqual(projected.items[0].expiresLabel, 'Expires in 45m');
        assertEqual(projected.items[0].remainingTtlMs, 45 * 60 * 1000);
        assertEqual(projected.items[1].expiresLabel, 'Pinned');

        const logoutCleared = resolveClearOnLogoutItems([unpinned, pinned], {clearOnLogout: true});
        assertDeepEqual(logoutCleared.items.map(i => i.id), ['p1']);
        assertDeepEqual(logoutCleared.removed.map(i => i.id), ['u1']);

        const logoutOff = resolveClearOnLogoutItems([unpinned, pinned], {clearOnLogout: false});
        assertEqual(logoutOff.items.length, 2);
        assertEqual(logoutOff.removed.length, 0);
    });

    test('ShelfManagerService clearUnpinnedOnLogout removes only unpinned items and persists pinned items', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-logout-XXXXXX');
        const tracker = new ResourceTracker();
        let manager = null;
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            const settings = {
                get_int: key => (key === 'slot-count' ? 5 : key === 'max-image-size-mb' ? 10 : 0),
                get_string: () => 'fifo',
                get_boolean: key => key === 'persist-items' || key === 'clear-on-logout',
            };

            manager = new ShelfManagerService(tracker, settings, storage);
            await manager._persistPromise;

            const u = manager.addText('ephemeral note');
            const p = manager.addText('pinned note');
            manager.togglePin(p.item.id);
            await manager._persistPromise;
            assertEqual(manager.getState().clearOnLogout, true);
            assertEqual(manager.getState().items.find(i => i.id === u.item.id).expiresLabel, 'Clears on logout');
            assertEqual(manager.getState().items.find(i => i.id === p.item.id).expiresLabel, 'Pinned');

            const removed = await manager.clearUnpinnedOnLogout();
            assertDeepEqual(removed.map(i => i.id), [u.item.id]);
            assertDeepEqual(manager.getState().items.map(i => i.id), [p.item.id]);

            const persisted = await storage.loadItems();
            assertDeepEqual(persisted.map(i => i.id), [p.item.id]);
        } finally {
            tracker.dispose();
            await manager?._persistPromise?.catch(() => {});
            removeDirRecursive(tmpDir);
        }
    });
});
