/**
 * tests/clipExtension.test.js
 *
 * Comprehensive unit tests for Nomon Clip pure logic modules and static
 * architectural boundary enforcement under extensions/clip/.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {listDirectory, readTextFile} from '../shared/async.js';
import {
    classifyTextContent,
    extractLocalFileUris,
    extractUrlHost,
    formatPreviewText,
    parseColorLiteral,
    preparePasteText,
} from '../extensions/clip/logic/clipClassifier.js';
import {
    addClipItem,
    clearUnpinnedItems,
    computeSimpleHash,
    deserializeHistory,
    filterClipItems,
    removeClipItem,
    serializeHistory,
    togglePinItem,
} from '../extensions/clip/logic/clipStore.js';
import {computePaletteRect} from '../extensions/clip/logic/paletteGeometry.js';
import {
    normalizeAccelerator,
    resolveKeybindingConflict,
    restoreClaimedBindings,
} from '../extensions/clip/logic/keybindingConflict.js';
import {
    DEFAULT_IGNORED_WM_CLASSES,
    isIgnoredWmClass,
    isSensitiveMimeList,
    isTerminalWmClass,
    shouldIgnoreCapture,
} from '../extensions/clip/logic/privacyFilter.js';
import {
    KIND_ICONS,
    buildImageThumbnailStyle,
    isValidLocalImagePath,
    resolveItemPreviewModel,
    sanitizeCssUrl,
} from '../extensions/clip/logic/imagePreview.js';

describe('Nomon Clip - privacyFilter', () => {
    test('detects password-manager MIME hints and ignored WM_CLASS entries', () => {
        assertEqual(isSensitiveMimeList(['text/plain', 'x-kde-passwordManagerHint']), true);
        assertEqual(isSensitiveMimeList(['text/plain', 'text/html']), false);
        assertEqual(isIgnoredWmClass('org.keepassxc.KeePassXC', DEFAULT_IGNORED_WM_CLASSES), true);
        assertEqual(isIgnoredWmClass('bitwarden', DEFAULT_IGNORED_WM_CLASSES), true);
        assertEqual(isIgnoredWmClass('firefox', DEFAULT_IGNORED_WM_CLASSES), false);
    });

    test('shouldIgnoreCapture enforces incognito, password managers, empty, and max byte caps', () => {
        assertEqual(shouldIgnoreCapture({incognito: true, byteSize: 10}), true);
        assertEqual(shouldIgnoreCapture({mimeTypes: ['x-kde-passwordManagerHint'], byteSize: 10}), true);
        assertEqual(shouldIgnoreCapture({wmClass: 'Bitwarden', byteSize: 10}), true);
        assertEqual(shouldIgnoreCapture({wmClass: 'Bitwarden', ignorePasswordManagers: false, byteSize: 10}), false);
        assertEqual(shouldIgnoreCapture({byteSize: 0}), true);
        assertEqual(shouldIgnoreCapture({byteSize: 500, maxBytes: 100}), true);
        assertEqual(shouldIgnoreCapture({wmClass: 'gedit', byteSize: 42, maxBytes: 1024}), false);
    });

    test('detects common terminal emulator WM_CLASS names', () => {
        assertEqual(isTerminalWmClass('Ptyxis'), true);
        assertEqual(isTerminalWmClass('org.gnome.Terminal'), true);
        assertEqual(isTerminalWmClass('alacritty'), true);
        assertEqual(isTerminalWmClass('org.gnome.TextEditor'), false);
    });
});

describe('Nomon Clip - clipClassifier', () => {
    test('classifies colors, URLs, files, code, and plain text', () => {
        assertEqual(parseColorLiteral('#78AEED'), '#78aeed');
        assertEqual(parseColorLiteral('rgb(255, 0, 128)'), 'rgb(255, 0, 128)');
        assertEqual(parseColorLiteral('rgb(999, 0, 0)'), null);

        assertEqual(classifyTextContent('#78aeed').kind, 'color');
        const url = classifyTextContent('https://github.com/bedwen/nomon');
        assertEqual(url.kind, 'url');
        assertEqual(url.host, 'github.com');
        assertEqual(extractUrlHost('https://sub.example.org:8080/path'), 'sub.example.org');

        const files = classifyTextContent('copy\nfile:///home/user/a.png\nfile:///home/user/b.pdf');
        assertEqual(files.kind, 'files');
        assertDeepEqual(extractLocalFileUris('copy\nfile:///a.png\nfile:///a.png'), ['file:///a.png']);

        assertEqual(classifyTextContent('const x = () => {\n  return 42;\n};').kind, 'code');
        assertEqual(classifyTextContent('Hello world note').kind, 'text');
    });

    test('formatPreviewText collapses whitespace and preparePasteText strips trailing newlines', () => {
        assertEqual(formatPreviewText('  hello\n\n   world  '), 'hello world');
        assert(formatPreviewText('a'.repeat(200), 20).endsWith('…'));
        assertEqual(preparePasteText('ls -la\n', {stripTrailingNewline: true}), 'ls -la');
        assertEqual(preparePasteText('ls -la\n', {stripTrailingNewline: false}), 'ls -la\n');
    });
});

describe('Nomon Clip - clipStore & paletteGeometry', () => {
    test('addClipItem deduplicates, protects pinned items from eviction, and filters cleanly', () => {
        let state = [];
        const make = (id, kind, text, updatedAt, extra = {}) => ({
            id,
            kind,
            text,
            preview: text,
            hash: computeSimpleHash(text),
            updatedAt,
            ...extra,
        });

        state = addClipItem(state, make('1', 'text', 'secret-template', 100), {maxHistory: 2}).items;
        state = togglePinItem(state, '1');
        state = addClipItem(state, make('2', 'text', 'second', 200), {maxHistory: 2}).items;
        state = addClipItem(state, make('3', 'url', 'https://gnome.org', 300, {host: 'gnome.org'}), {maxHistory: 2}).items;

        const evicted = addClipItem(
            state,
            make('4', 'image', '', 400, {hash: 'img001', imageFile: 'old.png'}),
            {maxHistory: 2}
        );
        state = evicted.items;

        // Pinned item '1' must never be evicted
        assert(state.some(i => i.id === '1' && i.pinned));
        // Total unpinned capped at maxHistory (2)
        assertEqual(state.filter(i => !i.pinned).length, 2);

        // Deduplicating promotes existing item and preserves pinned status
        const deduped = addClipItem(state, make('99', 'text', 'secret-template', 500), {maxHistory: 2}).items;
        assertEqual(deduped.find(i => i.text === 'secret-template').id, '1');
        assertEqual(deduped.find(i => i.text === 'secret-template').pinned, true);

        assertEqual(filterClipItems(state, {tab: 'pinned'}).length, 1);
        assertEqual(filterClipItems(state, {tab: 'links'}).length, 1);
        assertEqual(filterClipItems(state, {query: 'gnome'}).length, 1);

        const cleared = clearUnpinnedItems(state);
        assertEqual(cleared.items.length, 1);
        assertEqual(cleared.items[0].id, '1');
        assertDeepEqual(cleared.removedImageFiles, ['old.png']);

        const removed = removeClipItem(state, '4');
        assertEqual(removed.removedImageFile, 'old.png');
    });

    test('serializeHistory / deserializeHistory round-trip safely and reject bad paths', () => {
        const raw = serializeHistory([
            {id: 'a', kind: 'color', text: '#ffffff', preview: '#ffffff', colorValue: '#ffffff', hash: 'h1', imageFile: '../evil.png', pinned: true, createdAt: 1, updatedAt: 2},
            {bad: true},
        ]);
        const loaded = deserializeHistory(raw);
        assertEqual(loaded.length, 1);
        assertEqual(loaded[0].imageFile, null);
        assertEqual(loaded[0].pinned, true);
        assertDeepEqual(deserializeHistory('{corrupt json'), []);
    });

    test('computePaletteRect centers and clamps within small monitor work areas', () => {
        const rect = computePaletteRect({x: 0, y: 28, width: 1920, height: 1052});
        assertEqual(rect.width, 480);
        assertEqual(rect.height, 540);
        assertEqual(rect.x, 720);
        assertEqual(rect.y, 284);

        const small = computePaletteRect({x: 0, y: 0, width: 400, height: 320});
        assert(small.width <= 400 - 32);
        assert(small.height <= 320 - 32);

        const hidpi = computePaletteRect({x: 0, y: 56, width: 3840, height: 2104}, {scaleFactor: 2});
        assertEqual(hidpi.width, 960);
        assertEqual(hidpi.height, 1080);
        assertEqual(hidpi.x, 1440);
        assertEqual(hidpi.y, 568);

        const smallHidpi = computePaletteRect({x: 0, y: 0, width: 800, height: 640}, {scaleFactor: 2});
        assert(smallHidpi.width <= 800 - 64);
        assert(smallHidpi.height <= 640 - 64);
    });

    test('resolveKeybindingConflict claims colliding accelerators and restores cleanly without duplicates', () => {
        assertEqual(normalizeAccelerator(' <Super>V '), '<super>v');

        const {claimed, remaining} = resolveKeybindingConflict(
            ['<Super>v'],
            ['<Super>v', '<Super>m']
        );
        assertDeepEqual(claimed, ['<Super>v']);
        assertDeepEqual(remaining, ['<Super>m']);

        const noConflict = resolveKeybindingConflict(
            ['<Super><Shift>v'],
            ['<Super>v', '<Super>m']
        );
        assertDeepEqual(noConflict.claimed, []);
        assertDeepEqual(noConflict.remaining, ['<Super>v', '<Super>m']);

        assertDeepEqual(
            restoreClaimedBindings(['<Super>m'], ['<Super>v']),
            ['<Super>m', '<Super>v']
        );
        assertDeepEqual(
            restoreClaimedBindings(['<Super>m', '<super>v'], ['<Super>v']),
            ['<Super>m', '<super>v']
        );
    });

    test('all St.Button instances in clipPaletteView define accessible_name', async () => {
        const src = await readTextFile('extensions/clip/ui/clipPaletteView.js');
        const buttonBlocks = [...src.matchAll(/new\s+St\.Button\(\{[\s\S]*?\}\)/g)];
        assertEqual(buttonBlocks.length, 6, 'Expected 6 St.Button instances in clipPaletteView.js');
        for (const match of buttonBlocks)
            assert(match[0].includes('accessible_name:'), `St.Button missing accessible_name:\n${match[0]}`);
    });

    test('enforces strict unidirectional layering and zero subprocesses inside extensions/clip/', async () => {
        const [logicFiles, serviceFiles, uiFiles] = await Promise.all([
            listDirectory('extensions/clip/logic'),
            listDirectory('extensions/clip/services'),
            listDirectory('extensions/clip/ui'),
        ]);

        assert(logicFiles.length >= 4);
        assert(serviceFiles.length >= 5);
        assert(uiFiles.length >= 2);

        for (const f of logicFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/clip/logic/${f}`);
            assert(!/from\s+['"](gi:\/\/|\.\.\/ui\/|\.\.\/services\/)/.test(src), `logic/${f} must remain pure`);
        }
        for (const f of serviceFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/clip/services/${f}`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `services/${f} must not import ui/`);
            assert(!/\bexecCommand\b|\bSubprocess\b/.test(src), `services/${f} must not spawn subprocesses`);
        }
        for (const f of uiFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/clip/ui/${f}`);
            assert(!/from\s+['"]\.\.\/services\//.test(src), `ui/${f} must not import services/`);
        }
    });

    test('clipController disconnects global.stage with 2 args, supports TOUCH_BEGIN, uses Mtk.Rectangle, and aligns auto-paste delay', async () => {
        const src = await readTextFile('extensions/clip/ui/clipController.js');

        // Zero 1-argument ResourceTracker.disconnect(id) calls
        assert(
            src.includes('this._tracker.disconnect(global.stage, this._stageCaptureId)'),
            'clipController must pass global.stage to ResourceTracker.disconnect'
        );
        assert(
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(src),
            'clipController must not call 1-arg ResourceTracker.disconnect(id)'
        );

        // Touchscreen dismissal alongside pointer press
        assert(
            src.includes('Clutter.EventType.TOUCH_BEGIN'),
            'clipController must dismiss palette on TOUCH_BEGIN outside taps'
        );

        // GNOME Shell 50/51 Mtk.Rectangle monitor lookup
        assert(src.includes("import Mtk from 'gi://Mtk'"), 'clipController must import gi://Mtk');
        assert(
            src.includes('new Mtk.Rectangle(') && src.includes('get_monitor_index_for_rect'),
            'clipController must use global.display.get_monitor_index_for_rect with Mtk.Rectangle'
        );
        assert(
            !src.includes('findMonitorIndexForRect'),
            'clipController must not call removed findMonitorIndexForRect'
        );

        // Auto-paste scheduling aligned past close animation (NOMON_MOTION.microMs = 120 ms)
        assert(
            src.includes('AUTO_PASTE_CLOSE_DELAY_MS = NOMON_MOTION.microMs + 20'),
            'clipController must delay auto-paste past NOMON_MOTION.microMs'
        );
    });

    test('clipboardMonitorService uses native GLib SHA-256, per-transfer cancellable timeout, and stale-capture guards', async () => {
        const src = await readTextFile('extensions/clip/services/clipboardMonitorService.js');

        assert(
            src.includes('GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes)'),
            'clipboardMonitorService must hash image bytes natively via GLib.compute_checksum_for_bytes'
        );
        assert(
            !src.includes('computeSimpleHash(rawData)'),
            'clipboardMonitorService must not run JS FNV-1a loop on image bytes'
        );
        assert(
            src.includes('TRANSFER_TIMEOUT_MS') && src.includes('this._cancelActiveTransfer()'),
            'clipboardMonitorService must enforce per-transfer cancellable timeout and cancellation'
        );
        assert(
            src.includes('this._tracker.disposed || seq !== this._captureSeq'),
            'clipboardMonitorService must guard post-await continuations with disposed and _captureSeq'
        );
    });

    test('imagePreview validates local image paths, sanitizes file:// CSS URIs, and falls back safely', () => {
        assertEqual(isValidLocalImagePath('/home/user/.local/share/nomon-clip/images/a.png'), true);
        assertEqual(isValidLocalImagePath('/tmp/my screenshot (1).png'), true);
        assertEqual(isValidLocalImagePath('relative/path.png'), false);
        assertEqual(isValidLocalImagePath('/tmp/../etc/passwd'), false);
        assertEqual(isValidLocalImagePath('/tmp/bad\npath.png'), false);
        assertEqual(isValidLocalImagePath(''), false);
        assertEqual(isValidLocalImagePath(null), false);

        assertEqual(
            sanitizeCssUrl('file:///tmp/shot%20(1)\'"\\.png'),
            'file:///tmp/shot%20%281%29%27%22%5C.png'
        );
        assertEqual(sanitizeCssUrl('https://example.com/a.png'), null);
        assertEqual(sanitizeCssUrl('file:///tmp/bad\n.png'), null);
        assertEqual(
            buildImageThumbnailStyle('file:///tmp/thumb.png'),
            'background-image: url("file:///tmp/thumb.png");'
        );
        assertEqual(buildImageThumbnailStyle('javascript:alert(1)'), null);

        const fakePathToUri = p => `file://${encodeURI(p)}`;

        const directImage = resolveItemPreviewModel(
            {kind: 'image', imagePath: '/tmp/clip/img (1).png'},
            {pathToFileUri: fakePathToUri}
        );
        assertEqual(directImage.type, 'image');
        assertEqual(directImage.style, 'background-image: url("file:///tmp/clip/img%20%281%29.png");');

        const resolvedImage = resolveItemPreviewModel(
            {kind: 'image', imageFile: 'abc123.png'},
            {
                resolveImagePath: f => `/home/user/.local/share/nomon-clip/images/${f}`,
                pathToFileUri: fakePathToUri,
            }
        );
        assertEqual(resolvedImage.type, 'image');
        assertEqual(
            resolvedImage.style,
            'background-image: url("file:///home/user/.local/share/nomon-clip/images/abc123.png");'
        );

        const missingImage = resolveItemPreviewModel(
            {kind: 'image', imagePath: null, imageFile: null},
            {pathToFileUri: fakePathToUri}
        );
        assertDeepEqual(missingImage, {type: 'icon', iconName: KIND_ICONS.image});

        const invalidTraversal = resolveItemPreviewModel(
            {kind: 'image', imagePath: '/tmp/../secret.png'},
            {pathToFileUri: fakePathToUri}
        );
        assertDeepEqual(invalidTraversal, {type: 'icon', iconName: KIND_ICONS.image});

        const throwingUri = resolveItemPreviewModel(
            {kind: 'image', imagePath: '/tmp/ok.png'},
            {pathToFileUri: () => { throw new Error('boom'); }}
        );
        assertDeepEqual(throwingUri, {type: 'icon', iconName: KIND_ICONS.image});

        assertDeepEqual(
            resolveItemPreviewModel({kind: 'color', colorValue: '#78aeed'}),
            {type: 'color', colorValue: '#78aeed'}
        );
        assertDeepEqual(
            resolveItemPreviewModel({kind: 'url'}),
            {type: 'icon', iconName: 'web-browser-symbolic'}
        );
        assertDeepEqual(
            resolveItemPreviewModel({kind: 'unknown'}),
            {type: 'icon', iconName: 'text-x-generic-symbolic'}
        );
    });

    test('clipPaletteView uses document-save-symbolic, renders .nomon-clip-thumb via Gio.File.get_uri, and wires resolveImagePath', async () => {
        const [viewSrc, cssSrc, extSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/stylesheet.css'),
            readTextFile('extensions/clip/extension.js'),
        ]);

        assert(
            viewSrc.includes("icon_name: 'document-save-symbolic'"),
            'clipPaletteView must use document-save-symbolic for the export/open button'
        );
        assert(
            !viewSrc.includes('document-export-symbolic'),
            'clipPaletteView must not reference missing GNOME 50 icon document-export-symbolic'
        );
        assert(
            viewSrc.includes('Gio.File.new_for_path(imagePath).get_uri()'),
            'clipPaletteView must build file:// URIs via Gio.File.new_for_path(...).get_uri()'
        );
        assert(
            viewSrc.includes("style_class: 'nomon-clip-thumb'"),
            'clipPaletteView must render image thumbnails with .nomon-clip-thumb'
        );
        assert(
            cssSrc.includes('.nomon-clip-thumb') &&
            cssSrc.includes('background-size: cover') &&
            cssSrc.includes('border-radius: 6px'),
            'stylesheet.css must style .nomon-clip-thumb with cover sizing and rounded corners'
        );
        assert(
            extSrc.includes('resolveImagePath: imageFile => storage.getImagePath(imageFile)'),
            'extension.js must inject resolveImagePath into ClipController'
        );
    });
});
