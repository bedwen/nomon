/**
 * tests/clipExtension.test.js
 *
 * Comprehensive unit tests for Nomon Clip pure logic modules and static
 * architectural boundary enforcement under extensions/clip/.
 */

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {listDirectory, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {animatePopupOpen, resolveMonitorScaleFactor} from '../shared/popupModal.js';
import {ClipStorageService} from '../extensions/clip/services/clipStorageService.js';
import {
    DEFAULT_FULL_PREVIEW_MAX_CHARS,
    DEFAULT_FULL_PREVIEW_MAX_LINES,
    classifyTextContent,
    extractLocalFileUris,
    extractUrlHost,
    formatFullPreviewText,
    formatGnomeCopiedFilesPayload,
    formatPreviewText,
    formatShelfHandoffNotice,
    isValidLocalFileUri,
    parseColorLiteral,
    preparePasteText,
} from '../extensions/clip/logic/clipClassifier.js';
import {
    DEFAULT_IMAGE_MIME,
    MAX_MEMORY_IMAGE_BYTES,
    MAX_PINNED_IMAGE_BYTES,
    MAX_PINNED_IMAGES,
    SUPPORTED_IMAGE_MIME_TYPES,
    VALID_TABS,
    ClipSearchCache,
    addClipItem,
    clearUnpinnedItems,
    computeSimpleHash,
    deserializeHistory,
    enforceImageMemoryBudget,
    filterClipItems,
    findOrphanImageFiles,
    getImageExtensionForMime,
    inferImageMimeFromFilename,
    isEditableClipKind,
    removeClipItem,
    resolveEmptyStateDetails,
    resolveEmptyStateMessage,
    resolveImageMime,
    resolveNextTabIndex,
    resolveQuickSelectIndex,
    selectSupportedImageMime,
    serializeHistory,
    togglePinItem,
    updateClipItemText,
} from '../extensions/clip/logic/clipStore.js';
import {
    DEFAULT_PALETTE_HEIGHT,
    DEFAULT_PALETTE_WIDTH,
    MAX_DETAIL_IMAGE_HEIGHT,
    MAX_DETAIL_SCROLL_HEIGHT,
    MIN_DETAIL_IMAGE_HEIGHT,
    MIN_DETAIL_SCROLL_HEIGHT,
    MIN_LIST_HEIGHT,
    MIN_VISIBLE_LIST_ROWS,
    computeDetailPanelBudget,
    computeHorizontalOverflow,
    computePaletteRect,
} from '../extensions/clip/logic/paletteGeometry.js';
import {
    normalizeAccelerator,
    resolveKeybindingConflict,
    restoreClaimedBindings,
    validateAccelerator,
} from '../extensions/clip/logic/keybindingConflict.js';
import {
    DEFAULT_IGNORED_WM_CLASSES,
    isIgnoredWmClass,
    isSensitiveMimeList,
    isTerminalWmClass,
    selectTextMimeCandidates,
    shouldIgnoreCapture,
} from '../extensions/clip/logic/privacyFilter.js';
import {
    KIND_ICONS,
    THUMBNAIL_MAX_SIZE,
    buildImageThumbnailStyle,
    isValidImageFilename,
    isValidLocalImagePath,
    resolveItemPreviewModel,
    resolveThumbnailPath,
    sanitizeCssUrl,
} from '../extensions/clip/logic/imagePreview.js';
import {
    computeRowReconciliationPlan,
    computeRowSignature,
    shouldResetScrollPosition,
} from '../extensions/clip/logic/rowReconciler.js';
import {
    AUTO_PASTE_STATUS_KEY,
    DEFAULT_AUTO_PASTE_SUBTITLE,
    EVDEV_KEY_LEFTCTRL,
    EVDEV_KEY_LEFTSHIFT,
    EVDEV_KEY_V,
    VirtualPasteController,
    buildPasteKeySequence,
    formatAutoPasteStatus,
    formatVirtualPasteErrorNotice,
    isNonQwertyLatinLayout,
    normalizeVirtualPasteError,
    resolveActiveXkbLayout,
    resolveDefaultSeat,
} from '../extensions/clip/logic/virtualPaste.js';
import {
    DEFAULT_MAX_TEXT_BYTES,
    QUICK_TEXT_TRANSFORMS,
    TRANSFORMABLE_CLIP_KINDS,
    applyTextTransform,
    computeTextByteLength,
    formatContextualFooterHint,
    formatSelectFooterHint,
    isTransformableClipKind,
    lowercaseText,
    resolveSelectBehavior,
    singleLineText,
    trimText,
    uppercaseText,
} from '../extensions/clip/logic/textTransformLogic.js';
import {
    COLOR_COPY_ACTIONS,
    convertCssColor,
    formatAllColorFormats,
    formatColorHex,
    formatColorHsl,
    formatColorRgb,
    parseCssColor,
} from '../extensions/clip/logic/colorFormatLogic.js';
import {
    PALETTE_FOCUS_TARGETS,
    flushPendingSearchQuery,
    resolveNextPaletteFocusTarget,
    resolveRowActionFocusStep,
} from '../extensions/clip/logic/paletteFocusLogic.js';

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
        assertEqual(DEFAULT_PALETTE_WIDTH, 560);
        assertEqual(DEFAULT_PALETTE_HEIGHT, 620);

        const rect = computePaletteRect({x: 0, y: 28, width: 1920, height: 1052});
        assertEqual(rect.width, 560);
        assertEqual(rect.height, 620);
        assertEqual(rect.x, 680);
        assertEqual(rect.y, 244);

        const small = computePaletteRect({x: 0, y: 0, width: 400, height: 320});
        assert(small.width <= 400 - 32);
        assert(small.height <= 320 - 32);

        const hidpi = computePaletteRect({x: 0, y: 56, width: 3840, height: 2104}, {scaleFactor: 2});
        assertEqual(hidpi.width, 1120);
        assertEqual(hidpi.height, 1240);
        assertEqual(hidpi.x, 1360);
        assertEqual(hidpi.y, 488);

        const smallHidpi = computePaletteRect({x: 0, y: 0, width: 800, height: 640}, {scaleFactor: 2});
        assert(smallHidpi.width <= 800 - 64);
        assert(smallHidpi.height <= 640 - 64);
    });

    test('computeDetailPanelBudget preserves at least 3 visible rows with preview, action bar, and incognito banner open', () => {
        const worstCaseDefault = computeDetailPanelBudget({
            paletteHeight: DEFAULT_PALETTE_HEIGHT,
            incognito: true,
            hasActionBar: true,
            mode: 'preview',
        });
        assert(worstCaseDefault.listMinHeight >= MIN_LIST_HEIGHT);
        assert(worstCaseDefault.remainingListHeight >= MIN_LIST_HEIGHT);
        assert(worstCaseDefault.visibleListRows >= MIN_VISIBLE_LIST_ROWS);
        assert(worstCaseDefault.detailScrollMaxHeight >= MIN_DETAIL_SCROLL_HEIGHT);
        assert(worstCaseDefault.detailScrollMaxHeight <= MAX_DETAIL_SCROLL_HEIGHT);
        assert(worstCaseDefault.detailImageMaxHeight >= MIN_DETAIL_IMAGE_HEIGHT);
        assert(worstCaseDefault.detailImageMaxHeight <= MAX_DETAIL_IMAGE_HEIGHT);

        // Compact display height (e.g. 540px) shrinks detail scroll to protect 3+ rows
        const compact = computeDetailPanelBudget({
            paletteHeight: 540,
            incognito: true,
            hasActionBar: true,
            mode: 'preview',
        });
        assert(compact.remainingListHeight >= MIN_LIST_HEIGHT);
        assert(compact.visibleListRows >= MIN_VISIBLE_LIST_ROWS);
        assert(compact.detailScrollMaxHeight < worstCaseDefault.detailScrollMaxHeight);

        // Without incognito or action bar, detail preview can use full max height
        const relaxed = computeDetailPanelBudget({
            paletteHeight: DEFAULT_PALETTE_HEIGHT,
            incognito: false,
            hasActionBar: false,
            mode: 'preview',
        });
        assertEqual(relaxed.detailScrollMaxHeight, MAX_DETAIL_SCROLL_HEIGHT);
        assert(relaxed.visibleListRows >= MIN_VISIBLE_LIST_ROWS);

        // Edit mode does not reserve transform bar overhead
        const editBudget = computeDetailPanelBudget({
            paletteHeight: 540,
            incognito: true,
            hasActionBar: true,
            mode: 'edit',
        });
        assert(editBudget.detailScrollMaxHeight > compact.detailScrollMaxHeight);

        // Invalid height falls back to DEFAULT_PALETTE_HEIGHT safely
        const fallback = computeDetailPanelBudget({paletteHeight: NaN, incognito: true, hasActionBar: true});
        assertEqual(fallback.detailScrollMaxHeight, worstCaseDefault.detailScrollMaxHeight);
    });

    test('computeHorizontalOverflow tracks filter chip scroll bounds accurately', () => {
        // Fits cleanly at 560px desktop width
        assertDeepEqual(
            computeHorizontalOverflow({value: 0, upper: 460, pageSize: 520}),
            {overflowing: false, canScrollLeft: false, canScrollRight: false}
        );

        // Narrow viewport overflowing at start, middle, and end
        assertDeepEqual(
            computeHorizontalOverflow({value: 0, upper: 520, pageSize: 380}),
            {overflowing: true, canScrollLeft: false, canScrollRight: true}
        );
        assertDeepEqual(
            computeHorizontalOverflow({value: 70, upper: 520, pageSize: 380}),
            {overflowing: true, canScrollLeft: true, canScrollRight: true}
        );
        assertDeepEqual(
            computeHorizontalOverflow({value: 140, upper: 520, pageSize: 380}),
            {overflowing: true, canScrollLeft: true, canScrollRight: false}
        );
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

    test('resolveEmptyStateMessage distinguishes truly empty history from active search or filter', async () => {
        assertEqual(resolveEmptyStateMessage(), 'No clipboard entries yet');
        assertEqual(resolveEmptyStateMessage({query: '', tab: 'all'}), 'No clipboard entries yet');
        assertEqual(resolveEmptyStateMessage({query: '   ', tab: 'all'}), 'No clipboard entries yet');
        assertEqual(resolveEmptyStateMessage({query: 'needle', tab: 'all'}), 'No matching entries');
        assertEqual(resolveEmptyStateMessage({query: '', tab: 'pinned'}), 'No matching entries');
        assertEqual(resolveEmptyStateMessage({query: '', tab: 'images'}), 'No matching entries');
        assertEqual(resolveEmptyStateMessage({query: 'foo', tab: 'links'}), 'No matching entries');

        const viewSrc = await readTextFile('extensions/clip/ui/clipPaletteView.js');
        assert(
            viewSrc.includes('resolveEmptyStateMessage('),
            'clipPaletteView.js must use resolveEmptyStateMessage() for empty state text'
        );
    });

    test('all St.Button instances in clipPaletteView define accessible_name', async () => {
        const src = await readTextFile('extensions/clip/ui/clipPaletteView.js');
        const buttonBlocks = [...src.matchAll(/new\s+St\.Button\(\{[\s\S]*?\}\)/g)];
        assertEqual(buttonBlocks.length, 17, 'Expected 17 St.Button instances in clipPaletteView.js');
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

    test('clipController and clipPaletteView delegate modal grab, TOUCH_BEGIN, Mtk.Rectangle lookup, chrome, and animations to shared/popupModal.js', async () => {
        const [src, viewSrc, sharedSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('shared/popupModal.js'),
        ]);

        // Delegation to shared/popupModal.js
        assert(
            src.includes("from '../lib/shared/popupModal.js'") &&
            src.includes('new PopupModalSession(') &&
            src.includes('getWorkAreaAtPointer('),
            'clipController must delegate modal grab and monitor lookup to ../lib/shared/popupModal.js'
        );
        assert(
            src.includes('overview: Main.overview') &&
            src.includes('layoutManager: Main.layoutManager') &&
            src.includes('if (!this._modal.acquire())'),
            'clipController must wire overview/layoutManager transitions and close on modal acquire failure'
        );
        assert(
            viewSrc.includes("from '../lib/shared/popupModal.js'") &&
            viewSrc.includes('animatePopupOpen(') &&
            viewSrc.includes('animatePopupClose(') &&
            viewSrc.includes('mountTopChromeActor(') &&
            viewSrc.includes('destroyTopChromeActor('),
            'clipPaletteView must delegate chrome and GPU animations to ../lib/shared/popupModal.js'
        );

        // Zero 1-argument ResourceTracker.disconnect(id) calls
        assert(
            sharedSrc.includes('this._tracker.disconnect(this._stage, this._stageCaptureId)'),
            'shared/popupModal.js must pass stage to ResourceTracker.disconnect'
        );
        assert(
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(src) &&
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(sharedSrc),
            'clipController and shared/popupModal.js must not call 1-arg ResourceTracker.disconnect(id)'
        );

        // Touchscreen dismissal alongside pointer press
        assert(
            sharedSrc.includes('eventTypes.TOUCH_BEGIN'),
            'shared/popupModal.js must dismiss popup on TOUCH_BEGIN outside taps'
        );

        // GNOME Shell 50/51 Mtk.Rectangle monitor lookup
        assert(src.includes("import Mtk from 'gi://Mtk'"), 'clipController must import gi://Mtk');
        assert(
            sharedSrc.includes('new Mtk.Rectangle(') && sharedSrc.includes('get_monitor_index_for_rect'),
            'shared/popupModal.js must use display.get_monitor_index_for_rect with Mtk.Rectangle'
        );
        assert(
            !src.includes('findMonitorIndexForRect') && !sharedSrc.includes('findMonitorIndexForRect'),
            'clipController and shared/popupModal.js must not call removed findMonitorIndexForRect'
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

describe('Nomon Clip - virtualPaste (evdev keycodes, lifecycle cleanup, error surfacing)', () => {
    const KEY_STATES = {RELEASED: 0, PRESSED: 1};

    function createFakeSettings(initial = {}) {
        const store = new Map(Object.entries(initial));
        return {
            get_string(key) {
                return store.get(key) ?? '';
            },
            set_string(key, value) {
                store.set(key, String(value));
            },
        };
    }

    function createManualTracker() {
        let nextId = 1;
        const timers = new Map();
        const cleanups = [];
        let disposed = false;

        return {
            get disposed() {
                return disposed;
            },
            get pendingTimerCount() {
                return timers.size;
            },
            timeout(_ms, cb) {
                if (disposed)
                    return 0;
                const id = nextId++;
                timers.set(id, cb);
                return id;
            },
            removeSource(id) {
                return timers.delete(id);
            },
            addCleanup(fn) {
                if (disposed) {
                    fn();
                    return;
                }
                cleanups.push(fn);
            },
            flushTimers() {
                const entries = Array.from(timers.entries());
                timers.clear();
                for (const [, cb] of entries) {
                    if (!disposed)
                        cb();
                }
            },
            dispose() {
                if (disposed)
                    return;
                disposed = true;
                timers.clear();
                for (let i = cleanups.length - 1; i >= 0; i--)
                    cleanups[i]();
                cleanups.length = 0;
            },
        };
    }

    function createMockDevice({throwOnKey = null} = {}) {
        const keyCalls = [];
        const keyvalCalls = [];
        let disposed = false;
        let disposeCount = 0;

        return {
            get keyCalls() {
                return keyCalls;
            },
            get keyvalCalls() {
                return keyvalCalls;
            },
            get disposed() {
                return disposed;
            },
            get disposeCount() {
                return disposeCount;
            },
            notify_key(timeUs, keycode, state) {
                if (throwOnKey)
                    throw throwOnKey;
                keyCalls.push({timeUs, keycode, state});
            },
            notify_keyval(...args) {
                keyvalCalls.push(args);
            },
            run_dispose() {
                disposed = true;
                disposeCount++;
            },
        };
    }

    test('buildPasteKeySequence emits evdev physical keycodes for Ctrl+V and Ctrl+Shift+V', () => {
        const standard = buildPasteKeySequence(100000, {useShift: false});
        assertDeepEqual(standard, [
            {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, pressed: true},
            {timeUs: 110000, keycode: EVDEV_KEY_V, pressed: true},
            {timeUs: 115000, keycode: EVDEV_KEY_V, pressed: false},
            {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, pressed: false},
        ]);
        assertEqual(EVDEV_KEY_LEFTCTRL, 29);
        assertEqual(EVDEV_KEY_LEFTSHIFT, 42);
        assertEqual(EVDEV_KEY_V, 47);

        const terminal = buildPasteKeySequence(200000, {useShift: true});
        assertDeepEqual(terminal, [
            {timeUs: 200000, keycode: EVDEV_KEY_LEFTCTRL, pressed: true},
            {timeUs: 205000, keycode: EVDEV_KEY_LEFTSHIFT, pressed: true},
            {timeUs: 210000, keycode: EVDEV_KEY_V, pressed: true},
            {timeUs: 215000, keycode: EVDEV_KEY_V, pressed: false},
            {timeUs: 220000, keycode: EVDEV_KEY_LEFTSHIFT, pressed: false},
            {timeUs: 225000, keycode: EVDEV_KEY_LEFTCTRL, pressed: false},
        ]);
    });

    test('VirtualPasteController injects physical evdev keycodes via notify_key and never calls notify_keyval', () => {
        const tracker = createManualTracker();
        const settings = createFakeSettings({[AUTO_PASTE_STATUS_KEY]: 'stale error'});
        const device = createMockDevice();
        let activeWmClass = 'org.gnome.TextEditor';
        let nowUs = 500000;

        const controller = new VirtualPasteController({
            tracker,
            settings,
            getSeat: () => ({create_virtual_device: () => device}),
            getMonotonicTimeUs: () => nowUs,
            getFocusWmClass: () => activeWmClass,
            isObjectDisposed: obj => Boolean(obj?.disposed),
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
        });

        assertEqual(controller.schedulePaste(), true);
        tracker.flushTimers();

        assertEqual(device.keyvalCalls.length, 0, 'notify_keyval must never be called');
        assertDeepEqual(device.keyCalls, [
            {timeUs: 500000, keycode: 29, state: 1},
            {timeUs: 510000, keycode: 47, state: 1},
            {timeUs: 515000, keycode: 47, state: 0},
            {timeUs: 525000, keycode: 29, state: 0},
        ]);
        assertEqual(controller.isAvailable, true);
        assertEqual(controller.lastError, null);
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), '');

        // Terminal window uses Ctrl+Shift+V with physical evdev keycodes
        device.keyCalls.length = 0;
        activeWmClass = 'Ptyxis';
        nowUs = 900000;
        controller.schedulePaste();
        tracker.flushTimers();

        assertEqual(device.keyvalCalls.length, 0);
        assertDeepEqual(device.keyCalls, [
            {timeUs: 900000, keycode: 29, state: 1},
            {timeUs: 905000, keycode: 42, state: 1},
            {timeUs: 910000, keycode: 47, state: 1},
            {timeUs: 915000, keycode: 47, state: 0},
            {timeUs: 920000, keycode: 42, state: 0},
            {timeUs: 925000, keycode: 29, state: 0},
        ]);

        tracker.dispose();
        assertEqual(device.disposeCount, 1);
    });

    test('VirtualPasteController disposes VirtualInputDevice and cancels pending timers across disable/lock cycles', () => {
        const createdDevices = [];

        // Simulate 3 enable -> paste -> disable (screen lock/unlock) cycles
        for (let cycle = 0; cycle < 3; cycle++) {
            const tracker = new ResourceTracker();
            const controller = new VirtualPasteController({
                tracker,
                getSeat: () => ({
                    create_virtual_device: () => {
                        const dev = createMockDevice();
                        createdDevices.push(dev);
                        return dev;
                    },
                }),
                getMonotonicTimeUs: () => 1000 * (cycle + 1),
                getFocusWmClass: () => 'firefox',
                isObjectDisposed: obj => Boolean(obj?.disposed),
                keyDeviceType: 1,
                keyStates: KEY_STATES,
                isTerminalWmClass,
                pasteDelayMs: 5000,
            });

            assertEqual(controller.checkAvailability(), true);
            assertEqual(createdDevices.length, cycle + 1);
            assertEqual(createdDevices[cycle].disposed, false);

            // Schedule a paste that will still be pending when disable() runs
            assertEqual(controller.schedulePaste(), true);
            assertEqual(controller.schedulePaste(), true);

            // Simulates extension.disable() on screen lock
            tracker.dispose();

            assertEqual(createdDevices[cycle].disposed, true);
            assertEqual(createdDevices[cycle].disposeCount, 1);
            // Calling dispose again is idempotent
            controller.dispose();
            assertEqual(createdDevices[cycle].disposeCount, 1);
            // Scheduling after disposal is ignored
            assertEqual(controller.schedulePaste(), false);
        }

        // No leaked or undisposed virtual devices across all cycles
        assertEqual(createdDevices.filter(d => !d.disposed).length, 0);
    });

    test('VirtualPasteController cancels earlier pending timer on rapid schedulePaste and recreates externally disposed device', () => {
        const tracker = createManualTracker();
        const devices = [];
        const controller = new VirtualPasteController({
            tracker,
            getSeat: () => ({
                create_virtual_device: () => {
                    const dev = createMockDevice();
                    devices.push(dev);
                    return dev;
                },
            }),
            getMonotonicTimeUs: () => 1000,
            getFocusWmClass: () => 'gedit',
            isObjectDisposed: obj => Boolean(obj?.disposed),
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
        });

        controller.schedulePaste();
        controller.schedulePaste();
        assertEqual(tracker.pendingTimerCount, 1, 'rapid schedulePaste must cancel previous pending timer');

        tracker.flushTimers();
        assertEqual(devices.length, 1);
        assertEqual(devices[0].keyCalls.length, 4);

        // Simulate device disposed externally by compositor; next paste recreates cleanly
        devices[0].run_dispose();
        controller.schedulePaste();
        tracker.flushTimers();
        assertEqual(devices.length, 2);
        assertEqual(devices[1].keyCalls.length, 4);

        // releaseDevice() disposes active device without permanently disabling controller
        controller.releaseDevice();
        assertEqual(devices[1].disposed, true);
        assertEqual(controller.checkAvailability(), true);
        assertEqual(devices.length, 3);

        tracker.dispose();
        assertEqual(devices[2].disposed, true);
    });

    test('VirtualPasteController logs warnings and persists/clears error state on backend failures', () => {
        const tracker = createManualTracker();
        const settings = createFakeSettings();
        const warnings = [];
        let mode = 'throw-create';

        const controller = new VirtualPasteController({
            tracker,
            settings,
            getSeat: () => {
                if (mode === 'no-seat')
                    return null;
                return {
                    create_virtual_device: () => {
                        if (mode === 'throw-create')
                            throw new Error('Wayland virtual keyboard denied');
                        if (mode === 'null-device')
                            return null;
                        if (mode === 'throw-notify')
                            return createMockDevice({throwOnKey: new Error('Seat disconnected')});
                        return createMockDevice();
                    },
                };
            },
            getMonotonicTimeUs: () => 42000,
            getFocusWmClass: () => 'firefox',
            isObjectDisposed: obj => Boolean(obj?.disposed),
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
            logWarning: msg => warnings.push(msg),
        });

        // 1. create_virtual_device throws
        assertEqual(controller.checkAvailability(), false);
        assertEqual(controller.isAvailable, false);
        assertEqual(controller.lastError, 'Wayland virtual keyboard denied');
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), 'Wayland virtual keyboard denied');
        assertEqual(warnings.length, 1);
        assert(warnings[0].includes('Wayland virtual keyboard denied'));

        // 2. Missing seat backend
        mode = 'no-seat';
        assertEqual(controller.checkAvailability(), false);
        assert(controller.lastError.includes('does not support virtual keyboard'));
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), controller.lastError);
        assertEqual(warnings.length, 2);

        // 3. Null device returned
        mode = 'null-device';
        assertEqual(controller.checkAvailability(), false);
        assert(controller.lastError.includes('no usable virtual keyboard'));
        assertEqual(warnings.length, 3);

        // 4. notify_key throws during paste -> releases device and records error
        mode = 'throw-notify';
        controller.schedulePaste();
        tracker.flushTimers();
        assertEqual(controller.isAvailable, false);
        assertEqual(controller.lastError, 'Seat disconnected');
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), 'Seat disconnected');
        assertEqual(warnings.length, 4);

        // 5. Subsequent recovery clears persisted error state
        mode = 'ok';
        assertEqual(controller.checkAvailability(), true);
        assertEqual(controller.isAvailable, true);
        assertEqual(controller.lastError, null);
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), '');

        tracker.dispose();
    });

    test('formatAutoPasteStatus and normalizeVirtualPasteError handle healthy, error, and long messages', () => {
        assertDeepEqual(formatAutoPasteStatus(''), {
            unavailable: false,
            subtitle: DEFAULT_AUTO_PASTE_SUBTITLE,
            tooltip: '',
        });
        assertDeepEqual(formatAutoPasteStatus('   '), {
            unavailable: false,
            subtitle: DEFAULT_AUTO_PASTE_SUBTITLE,
            tooltip: '',
        });

        const errStatus = formatAutoPasteStatus('Virtual device unsupported on nested backend');
        assertEqual(errStatus.unavailable, true);
        assert(errStatus.subtitle.includes('Auto-paste unavailable on this backend:'));
        assert(errStatus.subtitle.includes('Virtual device unsupported on nested backend'));
        assertEqual(errStatus.tooltip, 'Virtual device unsupported on nested backend');

        assertEqual(normalizeVirtualPasteError('  line1\n\tline2  '), 'line1 line2');
        assertEqual(normalizeVirtualPasteError(new Error('boom')), 'boom');
        assertEqual(normalizeVirtualPasteError(''), 'Virtual keyboard input is unavailable on this backend.');
        const longErr = normalizeVirtualPasteError('x'.repeat(300));
        assert(longErr.length <= 200 && longErr.endsWith('…'));
    });

    test('formatVirtualPasteErrorNotice and VirtualPasteController onError deduplicate and reset on recovery', () => {
        const defaultNotice = formatVirtualPasteErrorNotice('');
        assert(defaultNotice.includes('copied to the clipboard'), 'default notice must mention clipboard copy');
        assert(defaultNotice.includes('Ctrl+V'), 'default notice must mention Ctrl+V');

        const errNotice = formatVirtualPasteErrorNotice(new Error('Seat disconnected'));
        assert(errNotice.includes('Seat disconnected.'), 'error notice must include normalized error detail');
        assert(errNotice.includes('Ctrl+V'), 'error notice must instruct Ctrl+V fallback');

        const tracker = createManualTracker();
        const settings = createFakeSettings();
        const errors = [];
        let mode = 'throw-create';
        let allowTimer = true;

        const wrappedTracker = {
            get disposed() {
                return tracker.disposed;
            },
            addCleanup: fn => tracker.addCleanup(fn),
            removeSource: id => tracker.removeSource(id),
            timeout: (delayMs, fn) => (allowTimer ? tracker.timeout(delayMs, fn) : 0),
        };

        const controller = new VirtualPasteController({
            tracker: wrappedTracker,
            settings,
            getSeat: () => ({
                create_virtual_device: () => {
                    if (mode === 'throw-create')
                        throw new Error('Wayland virtual keyboard denied');
                    if (mode === 'throw-notify')
                        return createMockDevice({throwOnKey: new Error('Seat disconnected')});
                    return createMockDevice();
                },
            }),
            getMonotonicTimeUs: () => 50000,
            getFocusWmClass: () => 'firefox',
            isObjectDisposed: obj => Boolean(obj?.disposed),
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
            onError: msg => errors.push(msg),
        });

        // 1. Initial checkAvailability failure notifies once; identical repeat is deduplicated
        assertEqual(controller.checkAvailability(), false);
        assertEqual(controller.checkAvailability(), false);
        assertEqual(errors.length, 1);
        assertEqual(errors[0], 'Wayland virtual keyboard denied');

        // 2. Repeated notify_key failure notifies once even though device creation succeeds each time
        mode = 'throw-notify';
        controller.schedulePaste();
        tracker.flushTimers();
        controller.schedulePaste();
        tracker.flushTimers();
        assertEqual(errors.length, 2);
        assertEqual(errors[1], 'Seat disconnected');

        // 3. Recovery via successful paste clears deduplication state
        mode = 'ok';
        assertEqual(controller.schedulePaste(), true);
        tracker.flushTimers();
        assertEqual(controller.isAvailable, true);
        assertEqual(controller.lastError, null);
        assertEqual(settings.get_string(AUTO_PASTE_STATUS_KEY), '');

        // 4. Same error after recovery surfaces a fresh notification
        mode = 'throw-notify';
        controller.releaseDevice();
        controller.schedulePaste();
        tracker.flushTimers();
        assertEqual(errors.length, 3);
        assertEqual(errors[2], 'Seat disconnected');

        // 5. resetNotificationState() allows the same error to notify again (e.g. auto-paste toggle)
        controller.resetNotificationState();
        controller.schedulePaste();
        tracker.flushTimers();
        assertEqual(errors.length, 4);
        assertEqual(errors[3], 'Seat disconnected');

        // 6. Synchronous schedulePaste failure when timer cannot be scheduled notifies via onError
        allowTimer = false;
        assertEqual(controller.schedulePaste(), false);
        assertEqual(errors.length, 5);
        assertEqual(errors[4], 'Failed to schedule virtual paste.');

        // 7. Recovery via checkAvailability also clears deduplication state
        allowTimer = true;
        mode = 'ok';
        assertEqual(controller.checkAvailability(), true);
        mode = 'throw-create';
        controller.releaseDevice();
        assertEqual(controller.checkAvailability(), false);
        assertEqual(errors.length, 6);
        assertEqual(errors[5], 'Wayland virtual keyboard denied');

        tracker.dispose();
    });

    test('virtualPasteService, extension, prefs, and schema satisfy evdev, cleanup, and prefs status contracts', async () => {
        const [serviceSrc, extSrc, prefsSrc, schemaSrc] = await Promise.all([
            readTextFile('extensions/clip/services/virtualPasteService.js'),
            readTextFile('extensions/clip/extension.js'),
            readTextFile('tools/manager/ui/settings/clipSettingsPage.js'),
            readTextFile('extensions/clip/schemas/org.gnome.shell.extensions.nomon-clip.gschema.xml'),
        ]);

        assert(!serviceSrc.includes('notify_keyval'), 'virtualPasteService must not call notify_keyval directly');
        assert(serviceSrc.includes('VirtualPasteController'), 'virtualPasteService must delegate to VirtualPasteController');
        assert(
            !serviceSrc.includes('Main.inputSourceManager') && !serviceSrc.includes('ui/main.js'),
            'virtualPasteService must not reference Main.inputSourceManager or unused ui/main.js'
        );
        assert(
            serviceSrc.includes("resource:///org/gnome/shell/ui/status/keyboard.js") &&
            serviceSrc.includes('getInputSourceManager'),
            'virtualPasteService must import getInputSourceManager from ui/status/keyboard.js'
        );
        assert(
            serviceSrc.includes('resolveActiveXkbLayout(getInputSourceManager)'),
            'virtualPasteService must wire getActiveXkbLayout via resolveActiveXkbLayout(getInputSourceManager)'
        );
        assert(
            serviceSrc.includes('resolveDefaultSeat({globalObj: global, clutter: Clutter})'),
            'virtualPasteService must wire getSeat via resolveDefaultSeat fallback chain'
        );
        assert(
            serviceSrc.includes('keyvalV: Clutter.KEY_v'),
            'virtualPasteService must inject Clutter.KEY_v keyval'
        );
        assert(serviceSrc.includes('isObjectDisposed'), 'virtualPasteService must pass isObjectDisposed');
        assert(serviceSrc.includes('console.warn'), 'virtualPasteService must log warnings via console.warn');

        assert(
            extSrc.includes('new VirtualPasteService(this._tracker, this._settings'),
            'extension.js must pass settings to VirtualPasteService'
        );
        assert(
            extSrc.includes('this._virtualPaste?.dispose()'),
            'extension.js must dispose virtualPaste in disable()'
        );

        assert(
            prefsSrc.includes("'auto-paste-status'") && prefsSrc.includes('changed::auto-paste-status'),
            'prefs.js must read and observe auto-paste-status'
        );
        assert(
            prefsSrc.includes('Privacy &amp; Security'),
            'prefs.js must escape & as &amp; in Adw.PreferencesGroup title'
        );
        assert(!prefsSrc.includes('dim-label'), 'prefs.js must not use deprecated dim-label CSS class');
        assert(
            schemaSrc.includes('name="auto-paste-status"'),
            'nomon-clip GSettings schema must declare auto-paste-status key'
        );
    });

    test('resolveDefaultSeat walks GNOME 50/51 and legacy fallback chain, short-circuiting on first valid seat and recovering from throws', () => {
        const seat1 = {id: 'stage-get-context'};
        const seat2 = {id: 'stage-context'};
        const seat3 = {id: 'global-backend'};
        const seat4 = {id: 'clutter-default-backend'};

        // 1. Prefers global.stage.get_context().get_backend().get_default_seat() and stops immediately
        let step2Called = false;
        let step3Called = false;
        let step4Called = false;
        const firstHit = resolveDefaultSeat({
            globalObj: {
                stage: {
                    get_context: () => ({get_backend: () => ({get_default_seat: () => seat1})}),
                    get context() {
                        step2Called = true;
                        return {get_backend: () => ({get_default_seat: () => seat2})};
                    },
                },
                backend: {
                    get_default_seat: () => {
                        step3Called = true;
                        return seat3;
                    },
                },
            },
            clutter: {
                get_default_backend: () => {
                    step4Called = true;
                    return {get_default_seat: () => seat4};
                },
            },
        });
        assertEqual(firstHit, seat1, 'must return seat from stage.get_context() first');
        assertEqual(step2Called, false, 'must not evaluate stage.context after step 1 succeeds');
        assertEqual(step3Called, false, 'must not evaluate global.backend after step 1 succeeds');
        assertEqual(step4Called, false, 'must not evaluate Clutter.get_default_backend after step 1 succeeds');

        // 2. Falls back to stage.context when stage.get_context() throws, and stops before steps 3-4
        step3Called = false;
        step4Called = false;
        const secondHit = resolveDefaultSeat({
            globalObj: {
                stage: {
                    get_context: () => {
                        throw new Error('get_context unavailable');
                    },
                    context: {get_backend: () => ({get_default_seat: () => seat2})},
                },
                backend: {
                    get_default_seat: () => {
                        step3Called = true;
                        return seat3;
                    },
                },
            },
            clutter: {
                get_default_backend: () => {
                    step4Called = true;
                    return {get_default_seat: () => seat4};
                },
            },
        });
        assertEqual(secondHit, seat2, 'must fall back to stage.context when get_context() throws');
        assertEqual(step3Called, false, 'must not evaluate global.backend after step 2 succeeds');
        assertEqual(step4Called, false, 'must not evaluate Clutter.get_default_backend after step 2 succeeds');

        // 3. Falls back to global.backend when stage getter/context fail or return null, stopping before step 4
        step4Called = false;
        const thirdHit = resolveDefaultSeat({
            globalObj: {
                get stage() {
                    throw new Error('stage unavailable');
                },
                backend: {get_default_seat: () => seat3},
            },
            clutter: {
                get_default_backend: () => {
                    step4Called = true;
                    return {get_default_seat: () => seat4};
                },
            },
        });
        assertEqual(thirdHit, seat3, 'must fall back to global.backend when stage lookup throws');
        assertEqual(step4Called, false, 'must not evaluate Clutter.get_default_backend after step 3 succeeds');

        // 4. Falls back to Clutter.get_default_backend() when all GNOME 50/51 paths return null or throw
        const fourthHit = resolveDefaultSeat({
            globalObj: {
                stage: {
                    get_context: () => null,
                    context: {
                        get_backend: () => {
                            throw new Error('backend disposed');
                        },
                    },
                },
                backend: {
                    get_default_seat: () => {
                        throw new Error('global.backend seat error');
                    },
                },
            },
            clutter: {
                get_default_backend: () => ({get_default_seat: () => seat4}),
            },
        });
        assertEqual(fourthHit, seat4, 'must fall back to Clutter.get_default_backend() as final step');

        // 5. Returns null safely when all candidates fail, return null, or env is missing/null
        assertEqual(resolveDefaultSeat(), null);
        assertEqual(resolveDefaultSeat(null), null);
        assertEqual(resolveDefaultSeat({
            globalObj: {
                stage: {
                    get_context: () => {
                        throw new Error('err1');
                    },
                    context: {
                        get_backend: () => {
                            throw new Error('err2');
                        },
                    },
                },
                backend: {
                    get_default_seat: () => {
                        throw new Error('err3');
                    },
                },
            },
            clutter: {
                get_default_backend: () => {
                    throw new Error('err4');
                },
            },
        }), null, 'must return null when every seat lookup throws');
    });

    test('resolveActiveXkbLayout reads getInputSourceManager().currentSource.xkbId safely across edge cases', () => {
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: {xkbId: 'tr+f'}})), 'tr+f');
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: {xkbId: 'us+dvorak'}})), 'us+dvorak');
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: {xkbId: ''}})), '');

        // Missing, null, non-function, or non-string xkbId all fall back to empty string
        assertEqual(resolveActiveXkbLayout(), '');
        assertEqual(resolveActiveXkbLayout(null), '');
        assertEqual(resolveActiveXkbLayout({}), '');
        assertEqual(resolveActiveXkbLayout(() => null), '');
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: null})), '');
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: {}})), '');
        assertEqual(resolveActiveXkbLayout(() => ({currentSource: {xkbId: 42}})), '');

        // Exceptions from provider, currentSource getter, or xkbId getter are caught safely
        assertEqual(resolveActiveXkbLayout(() => {
            throw new Error('input source manager not initialized');
        }), '');
        assertEqual(resolveActiveXkbLayout(() => ({
            get currentSource() {
                throw new Error('currentSource getter failed');
            },
        })), '');
        assertEqual(resolveActiveXkbLayout(() => ({
            currentSource: {
                get xkbId() {
                    throw new Error('xkbId getter failed');
                },
            },
        })), '');
    });

    test('VirtualPasteController integrates resolveDefaultSeat and resolveActiveXkbLayout into keyval vs evdev paste flow', () => {
        const KEYVAL_V = 0x0076;
        const cases = [
            {
                name: 'stage.get_context() seat + Turkish F non-terminal',
                env: seat => ({
                    globalObj: {
                        stage: {get_context: () => ({get_backend: () => ({get_default_seat: () => seat})})},
                    },
                }),
                getInputSourceManager: () => ({currentSource: {xkbId: 'tr+f'}}),
                wmClass: 'org.gnome.TextEditor',
                expectKeyval: true,
                expectShift: false,
            },
            {
                name: 'stage.context fallback seat + Dvorak terminal',
                env: seat => ({
                    globalObj: {
                        stage: {
                            get_context: () => {
                                throw new Error('missing get_context');
                            },
                            context: {get_backend: () => ({get_default_seat: () => seat})},
                        },
                    },
                }),
                getInputSourceManager: () => ({currentSource: {xkbId: 'us+dvorak'}}),
                wmClass: 'Ptyxis',
                expectKeyval: true,
                expectShift: true,
            },
            {
                name: 'global.backend fallback seat + Workman',
                env: seat => ({
                    globalObj: {
                        stage: {},
                        backend: {get_default_seat: () => seat},
                    },
                }),
                getInputSourceManager: () => ({currentSource: {xkbId: 'us+workman'}}),
                wmClass: 'firefox',
                expectKeyval: true,
                expectShift: false,
            },
            {
                name: 'Clutter.get_default_backend fallback seat + QWERTY keeps physical evdev',
                env: seat => ({
                    globalObj: {stage: {}},
                    clutter: {get_default_backend: () => ({get_default_seat: () => seat})},
                }),
                getInputSourceManager: () => ({currentSource: {xkbId: 'us'}}),
                wmClass: 'firefox',
                expectKeyval: false,
                expectShift: false,
            },
            {
                name: 'throwing input source manager falls back safely to physical evdev',
                env: seat => ({
                    globalObj: {backend: {get_default_seat: () => seat}},
                }),
                getInputSourceManager: () => {
                    throw new Error('manager unavailable');
                },
                wmClass: 'firefox',
                expectKeyval: false,
                expectShift: false,
            },
        ];

        for (const tc of cases) {
            const tracker = createManualTracker();
            const device = createMockDevice();
            const seat = {create_virtual_device: () => device};
            const controller = new VirtualPasteController({
                tracker,
                getSeat: () => resolveDefaultSeat(tc.env(seat)),
                getMonotonicTimeUs: () => 100000,
                getFocusWmClass: () => tc.wmClass,
                getActiveXkbLayout: () => resolveActiveXkbLayout(tc.getInputSourceManager),
                keyvalV: KEYVAL_V,
                isObjectDisposed: obj => Boolean(obj?.disposed),
                keyDeviceType: 1,
                keyStates: KEY_STATES,
                isTerminalWmClass,
            });

            assertEqual(controller.checkAvailability(), true, `${tc.name}: seat must be available`);
            assertEqual(controller.schedulePaste(), true, `${tc.name}: paste must schedule`);
            tracker.flushTimers();

            if (tc.expectKeyval) {
                assertEqual(device.keyvalCalls.length, 2, `${tc.name}: must send v via notify_keyval`);
                assertDeepEqual(device.keyvalCalls, [
                    [110000, KEYVAL_V, 1],
                    [115000, KEYVAL_V, 0],
                ], `${tc.name}: keyval press/release must match KEY_v`);
                const expectedModifiers = tc.expectShift
                    ? [
                        {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
                        {timeUs: 105000, keycode: EVDEV_KEY_LEFTSHIFT, state: 1},
                        {timeUs: 120000, keycode: EVDEV_KEY_LEFTSHIFT, state: 0},
                        {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
                    ]
                    : [
                        {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
                        {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
                    ];
                assertDeepEqual(device.keyCalls, expectedModifiers, `${tc.name}: modifiers must use notify_key`);
            } else {
                assertEqual(device.keyvalCalls.length, 0, `${tc.name}: must not call notify_keyval`);
                assertDeepEqual(device.keyCalls, [
                    {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
                    {timeUs: 110000, keycode: EVDEV_KEY_V, state: 1},
                    {timeUs: 115000, keycode: EVDEV_KEY_V, state: 0},
                    {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
                ], `${tc.name}: must use physical EVDEV_KEY_V`);
            }

            tracker.dispose();
        }
    });
});

describe('Nomon Clip - Storage Hardening, Bounded Capture & UX Polish', () => {
    test('clipStorageService uses atomic PRIVATE | REPLACE_DESTINATION writes and orphan PNG cleanup', async () => {
        const [storageSrc, extSrc] = await Promise.all([
            readTextFile('extensions/clip/services/clipStorageService.js'),
            readTextFile('extensions/clip/extension.js'),
        ]);

        assert(
            storageSrc.includes('writeTextFile(') && storageSrc.includes('writeBytesFile('),
            'clipStorageService must delegate atomic private writes to shared writeTextFile/writeBytesFile'
        );
        assert(
            storageSrc.includes('{privateOnly: true}'),
            'clipStorageService must pass {privateOnly: true} to shared writers'
        );
        assert(
            !storageSrc.includes('function setModeAsync'),
            'clipStorageService must not keep a local setModeAsync copy'
        );
        assert(
            storageSrc.includes('OWNER_DIR_MODE = 0o700') && storageSrc.includes('ensureDirectoryAsync'),
            'clipStorageService must keep 0o700 directory creation'
        );
        assert(
            storageSrc.includes('async cleanupOrphanImages(') && storageSrc.includes('findOrphanImageFiles('),
            'clipStorageService must implement async cleanupOrphanImages using findOrphanImageFiles'
        );
        assert(
            extSrc.includes('storage.cleanupOrphanImages('),
            'extension.js must schedule orphan PNG cleanup'
        );
    });

    test('findOrphanImageFiles identifies unreferenced PNGs and ignores active, non-PNG, and unsafe names', () => {
        const activeItems = [
            {id: '1', kind: 'image', imageFile: 'keep-a.png'},
            {id: '2', kind: 'text', imageFile: null},
            {id: '3', kind: 'image', imageFile: 'keep-b.png'},
        ];
        const disk = [
            'keep-a.png',
            'orphan-2.png',
            'keep-b.png',
            'orphan-1.png',
            'notes.txt',
            '.DS_Store',
            '../escape.png',
            'sub/nested.png',
            'bad\0name.png',
        ];
        assertDeepEqual(findOrphanImageFiles(disk, activeItems), ['orphan-1.png', 'orphan-2.png']);
        assertDeepEqual(findOrphanImageFiles([], activeItems), []);
        assertDeepEqual(findOrphanImageFiles(['stale.png'], []), ['stale.png']);
    });

    test('selectTextMimeCandidates prioritizes UTF-8 text targets and clipboardMonitorService bounds text capture & deduplicates debounce timers', async () => {
        assertDeepEqual(
            selectTextMimeCandidates(['text/html', 'text/plain', 'UTF8_STRING', 'text/plain;charset=utf-8']),
            ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain']
        );
        assertDeepEqual(
            selectTextMimeCandidates(['text/html', 'UTF8_STRING']),
            ['UTF8_STRING']
        );
        assertDeepEqual(
            selectTextMimeCandidates(['image/png']),
            []
        );
        assertDeepEqual(
            selectTextMimeCandidates([]),
            ['text/plain;charset=utf-8', 'UTF8_STRING']
        );

        const src = await readTextFile('extensions/clip/services/clipboardMonitorService.js');
        assert(
            src.includes('this._debounceTimerId') && src.includes('this._cancelDebounceTimer()'),
            'clipboardMonitorService must track and cancel pending 40ms debounce timer on new owner-changed events'
        );
        assert(
            src.includes('selectTextMimeCandidates(') && src.includes('async _getBoundedTextAsync('),
            'clipboardMonitorService must prefer bounded Meta.Selection.transfer_async for UTF-8 text'
        );
        assert(
            src.includes('oversized: true') && src.includes('if (textResult.stale || textResult.oversized)'),
            'clipboardMonitorService must reject oversized text transfers without falling back to unbounded get_text'
        );
        assert(
            src.includes('this._getTextAsync()'),
            'clipboardMonitorService must keep St.Clipboard.get_text fallback when bounded transfer is unavailable'
        );
    });

    test('resolveEmptyStateDetails and resolveNextTabIndex support actionable empty states and wrap-around keyboard tab navigation', () => {
        const emptyDefault = resolveEmptyStateDetails({query: '', tab: 'all', incognito: false});
        assertEqual(emptyDefault.title, 'No clipboard entries yet');
        assertEqual(emptyDefault.iconName, 'edit-paste-symbolic');
        assert(emptyDefault.subtitle.includes('Copy text'));

        const emptyIncognito = resolveEmptyStateDetails({query: '', tab: 'all', incognito: true});
        assertEqual(emptyIncognito.title, 'No clipboard entries yet');
        assert(emptyIncognito.subtitle.includes('Incognito mode is active'));

        const emptySearch = resolveEmptyStateDetails({query: 'missing', tab: 'all'});
        assertEqual(emptySearch.title, 'No matching entries');
        assertEqual(emptySearch.iconName, 'edit-find-symbolic');
        assert(emptySearch.subtitle.includes('search term'));

        const emptyPinned = resolveEmptyStateDetails({query: '', tab: 'pinned'});
        assertEqual(emptyPinned.title, 'No matching entries');
        assertEqual(emptyPinned.iconName, 'view-pin-symbolic');
        assert(emptyPinned.subtitle.includes('Ctrl+P'));

        assertEqual(resolveNextTabIndex(0, 5, 'next'), 1);
        assertEqual(resolveNextTabIndex(4, 5, 'next'), 0);
        assertEqual(resolveNextTabIndex(0, 5, 'prev'), 4);
        assertEqual(resolveNextTabIndex(2, 5, 'prev'), 1);
        assertEqual(resolveNextTabIndex(3, 5, 'first'), 0);
        assertEqual(resolveNextTabIndex(1, 5, 'last'), 4);
        assertEqual(resolveNextTabIndex(0, 0, 'next'), -1);
    });

    test('clipPaletteView enforces two-step clear confirmation, keyboard-accessible filter tabs, and smooth chunked rendering', async () => {
        const [viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/stylesheet.css'),
        ]);

        // Two-step clear confirmation
        assert(
            viewSrc.includes('this._clearArmed') &&
            viewSrc.includes('this._setClearArmed(') &&
            viewSrc.includes('Confirm clear unpinned items') &&
            viewSrc.includes('nomon-clip-clear-confirm'),
            'clipPaletteView must require two-step confirmation before clearing unpinned history'
        );

        // Keyboard-accessible filter tabs
        assert(
            viewSrc.includes("import Atk from 'gi://Atk'") &&
            viewSrc.includes('accessible_role: Atk.Role.PAGE_TAB') &&
            viewSrc.includes('can_focus: true') &&
            viewSrc.includes('Clutter.KEY_Tab') &&
            viewSrc.includes('Clutter.KEY_Left') &&
            viewSrc.includes('Clutter.KEY_Right'),
            'clipPaletteView filter tabs must be focusable with Tab and Left/Right arrow navigation and accessible roles'
        );

        // Improved empty state & smooth rendering / deferred thumbnail hydration
        assert(
            viewSrc.includes('resolveEmptyStateDetails(') &&
            viewSrc.includes('nomon-clip-empty-subtitle'),
            'clipPaletteView must render contextual empty-state subtitle'
        );
        assert(
            viewSrc.includes('INITIAL_RENDER_BATCH') &&
            viewSrc.includes('_scheduleRemainingRows(') &&
            viewSrc.includes('_scheduleThumbnailHydration(') &&
            viewSrc.includes('SEARCH_DEBOUNCE_MS'),
            'clipPaletteView must use debounced search, chunked row rendering, and deferred thumbnail hydration'
        );

        assert(
            cssSrc.includes('.nomon-clip-chip:focus') &&
            cssSrc.includes('.nomon-clip-clear-confirm') &&
            cssSrc.includes('.nomon-clip-empty-subtitle'),
            'stylesheet.css must define focus, clear-confirm, and empty-subtitle styles'
        );
    });

    test('validateAccelerator rejects invalid shortcuts and prefs.js validates before persisting', async () => {
        assertDeepEqual(validateAccelerator('<Super>v'), {
            valid: true,
            normalized: '<Super>v',
            reason: null,
        });
        assertDeepEqual(validateAccelerator('  <Ctrl><Alt>v  '), {
            valid: true,
            normalized: '<Ctrl><Alt>v',
            reason: null,
        });
        assertDeepEqual(validateAccelerator('<Primary><Shift>F12'), {
            valid: true,
            normalized: '<Primary><Shift>F12',
            reason: null,
        });

        assertEqual(validateAccelerator('').valid, false);
        assertEqual(validateAccelerator('   ').valid, false);
        assertEqual(validateAccelerator('v').valid, false);
        assertEqual(validateAccelerator('<Super>').valid, false);
        assertEqual(validateAccelerator('<Super> v').valid, false);
        assertEqual(validateAccelerator('<InvalidMod>v').valid, false);
        assertEqual(validateAccelerator('<Super><Super>v').valid, false);
        assertEqual(validateAccelerator('<Super>v!').valid, false);

        // GTK parser integration: valid 3-tuple passes, invalid 3-tuple rejects
        assertEqual(
            validateAccelerator('<Super>v', {parseAccelerator: () => [true, 118, 67108864]}).valid,
            true
        );
        assertEqual(
            validateAccelerator('<Super>NotARealKey', {parseAccelerator: () => [false, 0, 0]}).valid,
            false
        );

        const prefsSrc = await readTextFile('tools/manager/ui/settings/clipSettingsPage.js');
        assert(
            prefsSrc.includes('createShortcutRecorderRow(') && prefsSrc.includes("'toggle-clip-shortcut'"),
            'clipSettingsPage.js must use visual shortcut recorder for toggle-clip-shortcut'
        );
        assert(
            !prefsSrc.includes('GTK accelerator'),
            'clipSettingsPage.js must not use raw accelerator text entry fields'
        );
    });

    test('deserializeHistory and resolveItemPreviewModel reject CSS injection colorValue and enforce bounds', async () => {
        const maliciousJson = JSON.stringify({
            version: 1,
            items: [
                {
                    id: 'evil-color',
                    kind: 'color',
                    text: '#ff0000',
                    preview: '#ff0000',
                    colorValue: 'red; background-image: url("file:///etc/passwd")',
                    hash: 'h-evil',
                },
                {
                    id: 'valid-color',
                    kind: 'color',
                    text: '#3584E4',
                    preview: '#3584E4',
                    colorValue: '  #3584E4  ',
                    hash: 'h-ok',
                },
            ],
        });

        const parsed = deserializeHistory(maliciousJson);
        assertEqual(parsed.length, 2);
        assertEqual(parsed[0].colorValue, null, 'CSS injection colorValue must be normalized to null');
        assertEqual(parsed[1].colorValue, '#3584e4', 'Valid colorValue must be preserved and normalized');

        // resolveItemPreviewModel must fall back to icon for invalid colorValue
        assertDeepEqual(
            resolveItemPreviewModel({kind: 'color', colorValue: 'red; background-image: url(x)'}),
            {type: 'icon', iconName: 'color-select-symbolic'}
        );

        // deserializeHistory enforces maxItems and maxTextLength bounds
        const manyItems = Array.from({length: 10}, (_, i) => ({
            id: `id-${i}`,
            kind: 'text',
            text: 'x'.repeat(200),
            preview: 'x'.repeat(200),
            hash: `h-${i}`,
        }));
        const bounded = deserializeHistory(JSON.stringify({version: 1, items: manyItems}), {
            maxItems: 3,
            maxTextLength: 50,
        });
        assertEqual(bounded.length, 3);
        assertEqual(bounded[0].text.length, 50);

        // clipboardMonitorService guards decodeURIComponent and uses GLib.filename_to_uri
        const monitorSrc = await readTextFile('extensions/clip/services/clipboardMonitorService.js');
        assert(monitorSrc.includes('safeDecodeUriComponent('), 'clipboardMonitorService must wrap decodeURIComponent safely');
        assert(monitorSrc.includes('GLib.filename_to_uri('), 'clipboardMonitorService must use GLib.filename_to_uri');
        assert(!monitorSrc.includes('`file://${path}`'), 'clipboardMonitorService must not build raw file:// URI strings');
    });

    test('clipboardMonitorService retains in-memory GLib.Bytes when persist-history is false, restores without disk, and releases on eviction/clear', async () => {
        const monitorSrc = await readTextFile('extensions/clip/services/clipboardMonitorService.js');
        assert(
            monitorSrc.includes('imageBytes: persistHistory ? null : bytes'),
            'clipboardMonitorService must retain in-memory GLib.Bytes when persist-history is false'
        );
        assert(
            monitorSrc.includes('const imageFile = persistHistory ? `${hash}${ext}` : null;'),
            'clipboardMonitorService must avoid bogus imageFile paths when persist-history is false'
        );
        assert(
            monitorSrc.includes('let bytes = item.imageBytes ?? null;') &&
            monitorSrc.includes('if (!bytes && item.imageFile)'),
            'restoreToClipboard must prefer in-memory imageBytes before loading from storage'
        );

        // Behavioral verification with real GLib.Bytes across capture, restore, eviction, deletion, and clear
        const pngA = new GLib.Bytes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]));
        const pngB = new GLib.Bytes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 5, 6, 7, 8]));
        const pngC = new GLib.Bytes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 9, 10, 11, 12]));

        let storageSaveCalls = 0;
        let storageLoadCalls = 0;
        const restoredPayloads = [];
        const tracker = new ResourceTracker();

        const makeCapturedImage = (id, bytes, persistHistory, updatedAt) => {
            const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
            if (persistHistory)
                storageSaveCalls++;
            return {
                id,
                kind: 'image',
                text: '',
                preview: `Image (${Math.max(1, Math.round(bytes.get_size() / 1024))} KB)`,
                colorValue: null,
                host: null,
                imageFile: persistHistory ? `${hash}.png` : null,
                imageBytes: persistHistory ? null : bytes,
                imageWidth: 0,
                imageHeight: 0,
                uris: [],
                pinned: false,
                byteSize: bytes.get_size(),
                hash,
                updatedAt,
            };
        };

        const restoreImage = async item => {
            if (item.kind !== 'image')
                return false;
            let bytes = item.imageBytes ?? null;
            if (bytes && typeof bytes.get_size === 'function' && bytes.get_size() <= 0)
                bytes = null;
            if (!bytes && item.imageFile) {
                storageLoadCalls++;
                bytes = pngA;
            }
            if (tracker.disposed || !bytes)
                return false;
            restoredPayloads.push(bytes);
            return true;
        };

        // 1. Capture when persist-history = false retains GLib.Bytes without touching disk
        let items = [];
        const itemA = makeCapturedImage('img-a', pngA, false, 100);
        assertEqual(storageSaveCalls, 0, 'Must not write image to disk when persist-history is false');
        assertEqual(itemA.imageFile, null);
        assert(itemA.imageBytes instanceof GLib.Bytes);
        items = addClipItem(items, itemA, {maxHistory: 2}).items;

        // 2. Restoration succeeds directly from in-memory GLib.Bytes without disk reads
        assertEqual(await restoreImage(items[0]), true);
        assertEqual(storageLoadCalls, 0, 'Must restore from in-memory GLib.Bytes without calling storage');
        assertEqual(restoredPayloads.length, 1);
        assertEqual(restoredPayloads[0].get_size(), pngA.get_size());

        // 3. Eviction drops oldest unpinned in-memory image while keeping newer entries intact
        items = addClipItem(items, makeCapturedImage('img-b', pngB, false, 200), {maxHistory: 2}).items;
        items = addClipItem(items, makeCapturedImage('img-c', pngC, false, 300), {maxHistory: 2}).items;
        assertEqual(items.length, 2);
        assertEqual(items.some(i => i.id === 'img-a'), false, 'Evicted image entry must be removed from history');
        assert(items.every(i => i.imageBytes instanceof GLib.Bytes), 'Retained entries keep their GLib.Bytes');

        // 4. Pinning protects one image while clearUnpinnedItems removes unpinned in-memory images
        items = togglePinItem(items, 'img-b');
        const cleared = clearUnpinnedItems(items);
        assertEqual(cleared.items.length, 1);
        assertEqual(cleared.items[0].id, 'img-b');
        assertEqual(await restoreImage(cleared.items[0]), true);

        // 5. removeClipItem removes entry and dispose blocks further restoration
        const afterRemove = removeClipItem(cleared.items, 'img-b');
        assertEqual(afterRemove.items.length, 0);
        tracker.dispose();
        assertEqual(await restoreImage(itemA), false, 'Disposed tracker must refuse restoration');
    });

    test('ClipStorageService.loadImageBytes rejects symlinks, non-regular files, and oversized PNGs while reading valid images', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-clip-storage-sec-XXXXXX');
        const removeRecursive = dirPath => {
            const file = Gio.File.new_for_path(dirPath);
            try {
                const info = file.query_info(
                    'standard::type,standard::is-symlink',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null
                );
                if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
                    const enumerator = file.enumerate_children(
                        'standard::name',
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        null
                    );
                    let child;
                    while ((child = enumerator.next_file(null)) !== null)
                        removeRecursive(GLib.build_filenamev([dirPath, child.get_name()]));
                    enumerator.close(null);
                }
                file.delete(null);
            } catch {
                // Ignore missing entries
            }
        };

        try {
            const storage = new ClipStorageService({baseDir: tmpRoot});
            const validPayload = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            const savedName = await storage.saveImageBytes('valid.png', new GLib.Bytes(validPayload));
            assertEqual(savedName, 'valid.png');

            // 1. Valid regular PNG succeeds with (filename, cancellable, maxBytes) and (filename, maxBytes)
            const loadedWithCancellable = await storage.loadImageBytes('valid.png', new Gio.Cancellable(), 64);
            assert(loadedWithCancellable instanceof GLib.Bytes, 'Valid regular PNG must load');
            assertEqual(loadedWithCancellable.get_size(), validPayload.length);

            const loadedWithNumericArg = await storage.loadImageBytes('valid.png', 64);
            assert(loadedWithNumericArg instanceof GLib.Bytes, 'Backwards-compatible numeric 2nd arg must load');
            assertEqual(loadedWithNumericArg.get_size(), validPayload.length);

            // 2. Oversized regular PNG is rejected
            const oversized = await storage.loadImageBytes('valid.png', null, validPayload.length - 1);
            assertEqual(oversized, null, 'Image exceeding maxBytes must return null');
            const oversizedNumeric = await storage.loadImageBytes('valid.png', validPayload.length - 1);
            assertEqual(oversizedNumeric, null, 'Image exceeding numeric maxBytes must return null');

            // 3. Symlink to a valid regular PNG is rejected
            const outsidePath = GLib.build_filenamev([tmpRoot, 'outside.png']);
            GLib.file_set_contents(outsidePath, validPayload);
            const symlinkPath = storage.getImagePath('link.png');
            Gio.File.new_for_path(symlinkPath).make_symbolic_link(outsidePath, null);
            const fromSymlink = await storage.loadImageBytes('link.png', null, 1024);
            assertEqual(fromSymlink, null, 'Symlink image must be rejected');

            // 4. Non-regular file (directory) is rejected
            const dirImagePath = storage.getImagePath('dir.png');
            GLib.mkdir_with_parents(dirImagePath, 0o700);
            const fromDir = await storage.loadImageBytes('dir.png', null, 1024);
            assertEqual(fromDir, null, 'Non-regular directory entry must be rejected');

            // 5. clipboardMonitorService passes max-image-bytes to loadImageBytes, and artLoader hardens cache writes
            const [monitorSrc, artLoaderSrc] = await Promise.all([
                readTextFile('extensions/clip/services/clipboardMonitorService.js'),
                readTextFile('extensions/island/services/artLoader.js'),
            ]);
            assert(
                /restoreToClipboard[\s\S]*?get_int\('max-image-bytes'\)[\s\S]*?loadImageBytes\(\s*item\.imageFile,\s*this\._cancellable,\s*maxImageBytes\s*\)/.test(monitorSrc),
                'restoreToClipboard must pass max-image-bytes to ClipStorageService.loadImageBytes'
            );
            assert(
                /function ensureCacheDirAsync[\s\S]*?Gio\.FileQueryInfoFlags\.NOFOLLOW_SYMLINKS/.test(artLoaderSrc),
                'artLoader.js ensureCacheDirAsync must use Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS'
            );
            assert(
                /function writeTempBytes[\s\S]*?Gio\.FileCreateFlags\.PRIVATE\s*\|\s*Gio\.FileCreateFlags\.REPLACE_DESTINATION/.test(artLoaderSrc),
                'artLoader.js writeTempBytes must use PRIVATE | REPLACE_DESTINATION'
            );
        } finally {
            removeRecursive(tmpRoot);
        }
    });

    test('ClipStorageService rejects symlinked directories and symlinked image files across read, write, delete, and cleanup', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-clip-symlink-sec-XXXXXX');
        const removeRecursive = dirPath => {
            const file = Gio.File.new_for_path(dirPath);
            try {
                const info = file.query_info(
                    'standard::type,standard::is-symlink',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null
                );
                if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
                    const enumerator = file.enumerate_children(
                        'standard::name',
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        null
                    );
                    let child;
                    while ((child = enumerator.next_file(null)) !== null)
                        removeRecursive(GLib.build_filenamev([dirPath, child.get_name()]));
                    enumerator.close(null);
                }
                file.delete(null);
            } catch {
                // Ignore
            }
        };

        try {
            const victimDir = GLib.build_filenamev([tmpRoot, 'victim']);
            GLib.mkdir_with_parents(victimDir, 0o700);
            const victimFile = GLib.build_filenamev([victimDir, 'keep.png']);
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 1, 2, 3, 4]);
            GLib.file_set_contents(victimFile, pngBytes);

            // 1. Real baseDir with symlinked images/ directory
            const baseA = GLib.build_filenamev([tmpRoot, 'base-a']);
            GLib.mkdir_with_parents(baseA, 0o700);
            Gio.File.new_for_path(GLib.build_filenamev([baseA, 'images'])).make_symbolic_link(victimDir, null);

            const storageA = new ClipStorageService({baseDir: baseA});
            let saveImgRejected = false;
            try {
                await storageA.saveImageBytes('new.png', new GLib.Bytes(pngBytes));
            } catch {
                saveImgRejected = true;
            }
            assertEqual(saveImgRejected, true,
                'saveImageBytes must refuse symlinked images directory');
            assertEqual(GLib.file_test(GLib.build_filenamev([victimDir, 'new.png']), GLib.FileTest.EXISTS), false,
                'saveImageBytes must not write into symlinked victim directory');
            const deletedA = await storageA.deleteImages(['keep.png']);
            assertEqual(deletedA.length, 0, 'deleteImages must refuse symlinked images directory');
            const cleanedA = await storageA.cleanupOrphanImages(new Set());
            assertEqual(cleanedA.length, 0, 'cleanupOrphanImages must refuse symlinked images directory');
            assertEqual(GLib.file_test(victimFile, GLib.FileTest.EXISTS), true,
                'Victim file outside symlinked images directory must remain untouched');

            // 2. Real baseDir and real images/ containing a symlinked image file
            const baseB = GLib.build_filenamev([tmpRoot, 'base-b']);
            const storageB = new ClipStorageService({baseDir: baseB});
            assertEqual(await storageB.saveImageBytes('real.png', new GLib.Bytes(pngBytes)), 'real.png');
            const linkPath = storageB.getImagePath('link.png');
            Gio.File.new_for_path(linkPath).make_symbolic_link(victimFile, null);
            const deletedB = await storageB.deleteImages(['link.png', 'real.png']);
            assertDeepEqual(deletedB, ['real.png'], 'deleteImages must skip symlinked file and delete regular file');
            assertEqual(GLib.file_test(victimFile, GLib.FileTest.EXISTS), true,
                'Victim file pointed to by symlink must remain untouched');

            // 3. Symlinked baseDir is rejected on saveHistory / loadHistory
            const baseLink = GLib.build_filenamev([tmpRoot, 'base-link']);
            Gio.File.new_for_path(baseLink).make_symbolic_link(victimDir, null);
            const storageC = new ClipStorageService({baseDir: baseLink});
            let saveHistRejected = false;
            try {
                await storageC.saveHistory([]);
            } catch {
                saveHistRejected = true;
            }
            assertEqual(saveHistRejected, true, 'saveHistory must refuse symlinked baseDir');
            assertDeepEqual(await storageC.loadHistory(), [],
                'loadHistory must refuse symlinked baseDir and return empty array');
        } finally {
            removeRecursive(tmpRoot);
        }
    });

    test('clipboardMonitorService uses BoundedClipboardOutputStream and clipStore enforces RAM and pinned image budgets', async () => {
        const monitorSrc = await readTextFile('extensions/clip/services/clipboardMonitorService.js');
        assert(monitorSrc.includes('BoundedClipboardOutputStream'),
            'clipboardMonitorService must stream clipboard payloads via BoundedClipboardOutputStream');
        assert(!monitorSrc.includes('MemoryOutputStream.new_resizable'),
            'clipboardMonitorService must not use unbounded Gio.MemoryOutputStream.new_resizable()');
        assert(monitorSrc.includes('_memoryImageBuffers') && monitorSrc.includes('MAX_MEMORY_IMAGE_BYTES'),
            'clipboardMonitorService must bound in-memory image buffers');

        // 1. RAM image memory budget evicts oldest imageBytes while preserving metadata
        const makeImg = (id, size, pinned = false, updatedAt = 1) => ({
            id,
            kind: 'image',
            text: '',
            preview: `Image ${id}`,
            imageFile: null,
            imageBytes: new GLib.Bytes(new Uint8Array(size)),
            byteSize: size,
            pinned,
            hash: `h-${id}`,
            updatedAt,
        });

        let items = [];
        items = addClipItem(items, makeImg('i1', 100, false, 1), {maxHistory: 10, maxMemoryImageBytes: 250}).items;
        items = addClipItem(items, makeImg('i2', 100, false, 2), {maxHistory: 10, maxMemoryImageBytes: 250}).items;
        items = addClipItem(items, makeImg('i3', 100, false, 3), {maxHistory: 10, maxMemoryImageBytes: 250}).items;

        const byId = id => items.find(i => i.id === id);
        assert(byId('i3').imageBytes !== null, 'Newest image keeps imageBytes');
        assert(byId('i2').imageBytes !== null, 'Second newest image keeps imageBytes');
        assertEqual(byId('i1').imageBytes, null, 'Oldest imageBytes must be evicted when RAM budget is exceeded');

        // Direct enforceImageMemoryBudget sanity check
        const budgeted = enforceImageMemoryBudget([
            makeImg('a', 60, false, 2),
            makeImg('b', 60, false, 1),
        ], {maxMemoryImageBytes: 100});
        assert(budgeted[0].imageBytes !== null, 'First image within budget retains imageBytes');
        assertEqual(budgeted[1].imageBytes, null, 'Overflow image has imageBytes cleared');

        // 2. Pinned image count cap and byte cap enforced in togglePinItem, addClipItem, and deserializeHistory
        assert(MAX_PINNED_IMAGES > 0 && MAX_PINNED_IMAGE_BYTES > 0 && MAX_MEMORY_IMAGE_BYTES > 0);
        let pinItems = [
            makeImg('p1', 100, true, 1),
            makeImg('p2', 100, true, 2),
            makeImg('u1', 100, false, 3),
        ];
        // Exceeding maxPinnedImages (2) keeps newly pinned item and unpins oldest pinned image
        const afterPinCount = togglePinItem(pinItems, 'u1', {maxPinnedImages: 2, maxPinnedImageBytes: 1000});
        assertEqual(afterPinCount.filter(i => i.pinned).length, 2,
            'togglePinItem must cap total pinned images at maxPinnedImages');
        assertEqual(afterPinCount.find(i => i.id === 'u1').pinned, true,
            'Newly pinned item should remain pinned');
        assertEqual(afterPinCount.find(i => i.id === 'p1').pinned, false,
            'Oldest pinned image should be unpinned when maxPinnedImages is exceeded');

        // Exceeding maxPinnedImageBytes (150) keeps newly pinned item and unpins oldest pinned image
        const afterPinBytes = togglePinItem([
            makeImg('p1', 100, true, 1),
            makeImg('u1', 100, false, 2),
        ], 'u1', {maxPinnedImages: 10, maxPinnedImageBytes: 150});
        assertEqual(afterPinBytes.filter(i => i.pinned).length, 1,
            'togglePinItem must cap total pinned image bytes at maxPinnedImageBytes');
        assertEqual(afterPinBytes.find(i => i.id === 'u1').pinned, true);
        assertEqual(afterPinBytes.find(i => i.id === 'p1').pinned, false);

        // deserializeHistory unpins excess pinned images beyond caps
        const rawPinned = JSON.stringify({
            version: 1,
            items: [
                {id: 'd1', kind: 'image', imageFile: 'd1.png', byteSize: 100, pinned: true, hash: 'd1', updatedAt: 3},
                {id: 'd2', kind: 'image', imageFile: 'd2.png', byteSize: 100, pinned: true, hash: 'd2', updatedAt: 2},
                {id: 'd3', kind: 'image', imageFile: 'd3.png', byteSize: 100, pinned: true, hash: 'd3', updatedAt: 1},
            ],
        });
        const restoredPinned = deserializeHistory(rawPinned, {maxPinnedImages: 2, maxPinnedImageBytes: 250});
        assertEqual(restoredPinned.filter(i => i.pinned).length, 2,
            'deserializeHistory must cap pinned images at maxPinnedImages');
    });
});

describe('Nomon Clip - Serialization Cache, Bounded Classifier & Incremental Search', () => {
    test('serializeHistory WeakMap cache matches JSON.stringify identically, preserves item references, and accelerates large histories', () => {
        const makeItem = (idx, text) => ({
            id: `id-${idx}`,
            kind: 'text',
            text,
            preview: text.slice(0, 120),
            colorValue: null,
            host: null,
            imageFile: null,
            imageWidth: 0,
            imageHeight: 0,
            uris: [],
            pinned: idx === 0,
            createdAt: 1000 + idx,
            updatedAt: 2000 + idx,
            byteSize: text.length,
            hash: computeSimpleHash(`${idx}:${text.slice(0, 64)}`),
        });

        let state = [
            makeItem(0, 'pinned-entry'),
            makeItem(1, 'alpha-entry'),
            makeItem(2, 'beta-entry'),
        ];
        const originalRef0 = state[0];
        const originalRef2 = state[2];

        // Exact JSON equivalence across add, togglePin, remove, clearUnpinned
        assertEqual(serializeHistory(state), JSON.stringify({version: 1, items: state}));

        const added = addClipItem(state, makeItem(3, 'gamma-entry'), {maxHistory: 10}).items;
        assert(added.includes(originalRef0), 'addClipItem must preserve unchanged item references');
        assert(added.includes(originalRef2), 'addClipItem must preserve unchanged item references');
        assertEqual(serializeHistory(added), JSON.stringify({version: 1, items: added}));

        const pinned = togglePinItem(added, 'id-1');
        assert(pinned.includes(originalRef0), 'togglePinItem must preserve unchanged item references');
        assertEqual(serializeHistory(pinned), JSON.stringify({version: 1, items: pinned}));

        const removed = removeClipItem(pinned, 'id-2').items;
        assert(removed.includes(originalRef0), 'removeClipItem must preserve unchanged item references');
        assertEqual(serializeHistory(removed), JSON.stringify({version: 1, items: removed}));

        const cleared = clearUnpinnedItems(removed).items;
        assert(cleared.includes(originalRef0), 'clearUnpinnedItems must preserve pinned item references');
        assertEqual(serializeHistory(cleared), JSON.stringify({version: 1, items: cleared}));

        // Performance regression: 100 x 16 KB history with a single new item added
        const payload = 'x'.repeat(16 * 1024);
        const largeHistory = Array.from({length: 100}, (_, i) => makeItem(i, `${payload}-${i}`));
        // Prime WeakMap cache
        const warmOut = serializeHistory(largeHistory);
        assertEqual(warmOut.startsWith('{"version":1,"items":['), true);

        const nextHistory = [makeItem(999, `${payload}-new`), ...largeHistory.slice(0, 99)];
        const t0 = GLib.get_monotonic_time();
        const cachedOut = serializeHistory(nextHistory);
        const cachedMs = (GLib.get_monotonic_time() - t0) / 1000;

        const t1 = GLib.get_monotonic_time();
        const uncachedOut = JSON.stringify({version: 1, items: nextHistory});
        const uncachedMs = (GLib.get_monotonic_time() - t1) / 1000;

        assertEqual(cachedOut, uncachedOut, 'Cached serializeHistory must match JSON.stringify byte-for-byte');
        assert(
            cachedMs < uncachedMs,
            `Expected WeakMap serializeHistory (${cachedMs.toFixed(2)}ms) to beat full JSON.stringify (${uncachedMs.toFixed(2)}ms)`
        );
    });

    test('clipClassifier handles edge cases identically and bounds 1 MB classification + preview latency', () => {
        // File URIs (CRLF, localhost, comments, mixed non-file lines)
        assertDeepEqual(
            extractLocalFileUris('copy\r\n# comment\r\nfile:///tmp/a.png\r\nFILE://localhost/tmp/b.pdf\r\nfile:///tmp/a.png'),
            ['file:///tmp/a.png', 'FILE://localhost/tmp/b.pdf']
        );
        assertEqual(classifyTextContent('cut\r\nfile:///tmp/a.png\r\nfile:///tmp/b.png').kind, 'files');
        assertEqual(classifyTextContent('file:///tmp/a.png\nnot a uri').kind, 'text');
        assertEqual(classifyTextContent('# comment\nfile:///tmp/a.png').kind, 'text');

        // Colors, URLs, single-line & multi-line code, plain text
        assertEqual(classifyTextContent('   rgba(10, 20, 30, 0.5)   ').kind, 'color');
        assertEqual(classifyTextContent('  https://Example.ORG/path?q=1  ').host, 'example.org');
        assertEqual(classifyTextContent('const a = 1;').kind, 'code');
        assertEqual(classifyTextContent('function foo()').kind, 'text');
        assertEqual(classifyTextContent('function foo()\nbar').kind, 'code');
        assertEqual(classifyTextContent('   \n\t  ').kind, 'text');

        // formatPreviewText edge cases
        assertEqual(formatPreviewText(''), '');
        assertEqual(formatPreviewText('   \t\n  '), '');
        assertEqual(formatPreviewText('abc   ', 3), 'abc');
        assertEqual(formatPreviewText('abc d', 3), 'ab…');
        assertEqual(formatPreviewText('ab  c', 3), 'ab…');
        assertEqual(formatPreviewText('ab c', 4), 'ab c');
        assertEqual(formatPreviewText('a', 1), 'a');
        assertEqual(formatPreviewText('ab', 1), 'a…');

        // 256 KB text bounded scan regression
        const bigText = `${'  hello   world  \n'.repeat(15000)}tail`;
        const t0 = GLib.get_monotonic_time();
        const cls = classifyTextContent(bigText);
        const preview = formatPreviewText(bigText, 140);
        const elapsedMs = (GLib.get_monotonic_time() - t0) / 1000;

        assertEqual(cls.kind, 'text');
        assertEqual(preview.length, 140);
        assert(preview.endsWith('…'));
        assert(preview.startsWith('hello world hello world'));
        assert(elapsedMs < 10, `Expected bounded 256 KB classify+preview < 10ms, took ${elapsedMs.toFixed(2)}ms`);
    });

    test('filterClipItems WeakMap cache and ClipSearchCache handle invalidation, incremental narrowing, and 500x100 KB latency', async () => {
        const items = [
            {id: '1', kind: 'text', text: 'Café Latte Recipe', preview: 'Café', pinned: true},
            {id: '2', kind: 'url', text: 'https://gnome.org', host: 'gnome.org', pinned: false},
            {id: '3', kind: 'color', text: '#78aeed', colorValue: '#78aeed', pinned: false},
            {id: '4', kind: 'files', text: '', uris: ['file:///home/user/report.pdf'], pinned: false},
            null,
        ];

        assertEqual(filterClipItems(items, {query: 'CAFÉ'}).length, 1);
        assertEqual(filterClipItems(items, {query: 'gnome.org', tab: 'links'}).length, 1);
        assertEqual(filterClipItems(items, {query: '#78aeed', tab: 'colors'}).length, 1);
        assertEqual(filterClipItems(items, {query: 'report.pdf'}).length, 1);

        // WeakMap cache must not attach own properties to items
        const keysBefore = Object.keys(items[0]).sort();
        filterClipItems(items, {query: 'latte'});
        assertDeepEqual(Object.keys(items[0]).sort(), keysBefore);

        // Field mutation invalidates WeakMap entry cleanly
        items[0].text = 'Espresso Shot';
        assertEqual(filterClipItems(items, {query: 'espresso'}).length, 1);
        assertEqual(filterClipItems(items, {query: 'latte'}).length, 0);

        // ClipSearchCache incremental narrowing, exact-hit reuse, and backspace fallback
        const cache = new ClipSearchCache();
        const r1 = cache.filter(items, {query: 'g', tab: 'all'});
        const r1Again = cache.filter(items, {query: 'G', tab: 'all'});
        assertEqual(r1, r1Again, 'Identical normalized query/tab/items must return cached array reference');
        const r2 = cache.filter(items, {query: 'gnome', tab: 'all'});
        assertEqual(r2.length, 1);
        assertEqual(r2[0].id, '2');
        const rBack = cache.filter(items, {query: 'g', tab: 'all'});
        assertEqual(rBack.length, r1.length);
        cache.reset();

        // Verify ClipController delegates to ClipSearchCache and resets on lifecycle boundaries
        const ctrlSrc = await readTextFile('extensions/clip/ui/clipController.js');
        assert(
            ctrlSrc.includes('new ClipSearchCache()') &&
            ctrlSrc.includes('this._searchCache.filter(') &&
            ctrlSrc.includes('this._searchCache.reset()'),
            'ClipController must delegate filtering to ClipSearchCache and reset it on open/close/cleanup'
        );

        // Performance regression: 100 x 16 KB corpus repeated searches
        const filler = 'lorem ipsum dolor sit amet '.repeat(600);
        const corpus = Array.from({length: 100}, (_, i) => ({
            id: `c-${i}`,
            kind: 'text',
            text: i === 99 ? `${filler} unique-needle-xyz` : `${filler} item-${i}`,
            preview: `item-${i}`,
            pinned: false,
        }));

        // First call populates WeakMap
        assertEqual(filterClipItems(corpus, {query: 'unique-needle-xyz'}).length, 1);

        const tWarm = GLib.get_monotonic_time();
        for (let i = 0; i < 5; i++)
            assertEqual(filterClipItems(corpus, {query: 'unique-needle-xyz'}).length, 1);
        const avgWarmMs = ((GLib.get_monotonic_time() - tWarm) / 1000) / 5;
        assert(avgWarmMs < 10, `Expected cached filterClipItems on 100x16 KB < 10ms, got ${avgWarmMs.toFixed(2)}ms`);
    });
});

describe('Nomon Clip - Inline Preview, Inline Text Editing & Numeric Quick-Select', () => {
    test('updateClipItemText updates in place, re-classifies, updates hash/size, and preserves pinned/createdAt', () => {
        const originalOther = {
            id: 'other',
            kind: 'text',
            text: 'untouched note',
            preview: 'untouched note',
            colorValue: null,
            host: null,
            uris: [],
            pinned: false,
            createdAt: 50,
            updatedAt: 150,
            byteSize: 14,
            hash: computeSimpleHash('untouched note'),
        };
        const target = {
            id: 'edit-1',
            kind: 'text',
            text: 'draft note',
            preview: 'draft note',
            colorValue: null,
            host: null,
            uris: [],
            pinned: true,
            createdAt: 100,
            updatedAt: 200,
            byteSize: 10,
            hash: computeSimpleHash('draft note'),
        };

        // 1. Re-classify text -> url
        const toUrl = updateClipItemText([target, originalOther], 'edit-1', 'https://gnome.org/docs', {now: 300});
        assertEqual(toUrl.updated, true);
        assertEqual(toUrl.merged, false);
        assertEqual(toUrl.reason, 'updated');
        assertEqual(toUrl.item.id, 'edit-1');
        assertEqual(toUrl.item.kind, 'url');
        assertEqual(toUrl.item.host, 'gnome.org');
        assertEqual(toUrl.item.preview, 'https://gnome.org/docs');
        assertEqual(toUrl.item.hash, computeSimpleHash('https://gnome.org/docs'));
        assertEqual(toUrl.item.byteSize, 22);
        assertEqual(toUrl.item.pinned, true);
        assertEqual(toUrl.item.createdAt, 100);
        assertEqual(toUrl.item.updatedAt, 300);
        assert(toUrl.items.includes(originalOther), 'Untouched item references must be preserved');

        // 2. Re-classify url -> color
        const toColor = updateClipItemText(toUrl.items, 'edit-1', '#78AEED', {now: 400});
        assertEqual(toColor.updated, true);
        assertEqual(toColor.item.kind, 'color');
        assertEqual(toColor.item.colorValue, '#78aeed');
        assertEqual(toColor.item.host, null);
        assertEqual(toColor.item.pinned, true);
        assertEqual(toColor.item.createdAt, 100);

        // 3. Re-classify color -> multiline code (with UTF-8 bytes)
        const codeText = 'const café = () => {\n  return 42;\n};';
        const toCode = updateClipItemText(toColor.items, 'edit-1', codeText, {now: 500});
        assertEqual(toCode.updated, true);
        assertEqual(toCode.item.kind, 'code');
        assertEqual(toCode.item.colorValue, null);
        assertEqual(toCode.item.preview, formatPreviewText(codeText));
        assertEqual(toCode.item.hash, computeSimpleHash(codeText));
        assertEqual(toCode.item.byteSize, new TextEncoder().encode(codeText).length);
        assertEqual(toCode.item.createdAt, 100);
    });

    test('updateClipItemText rejects empty/whitespace-only edits and non-editable items without mutating', () => {
        const textItem = {
            id: 't1',
            kind: 'text',
            text: 'keep me',
            preview: 'keep me',
            pinned: false,
            createdAt: 10,
            updatedAt: 20,
            byteSize: 7,
            hash: computeSimpleHash('keep me'),
        };
        const imageItem = {
            id: 'img1',
            kind: 'image',
            text: '',
            preview: 'Image (12 KB)',
            imageFile: 'shot.png',
            pinned: false,
            createdAt: 11,
            updatedAt: 21,
            byteSize: 12288,
            hash: 'img-hash',
        };
        const fileItem = {
            id: 'f1',
            kind: 'files',
            text: 'file:///tmp/a.txt',
            preview: 'a.txt',
            uris: ['file:///tmp/a.txt'],
            pinned: false,
            createdAt: 12,
            updatedAt: 22,
            byteSize: 17,
            hash: 'file-hash',
        };
        const list = [textItem, imageItem, fileItem];

        assertEqual(isEditableClipKind('text'), true);
        assertEqual(isEditableClipKind('code'), true);
        assertEqual(isEditableClipKind('url'), true);
        assertEqual(isEditableClipKind('color'), true);
        assertEqual(isEditableClipKind('image'), false);
        assertEqual(isEditableClipKind('files'), false);

        const emptyRes = updateClipItemText(list, 't1', '');
        assertEqual(emptyRes.updated, false);
        assertEqual(emptyRes.reason, 'empty');
        assertEqual(emptyRes.items.length, 3);
        assertEqual(emptyRes.items[0].text, 'keep me');

        const wsRes = updateClipItemText(list, 't1', '   \n\t  ');
        assertEqual(wsRes.updated, false);
        assertEqual(wsRes.reason, 'empty');
        assertEqual(wsRes.items.length, 3);
        assertEqual(wsRes.items[0].text, 'keep me');

        const imgRes = updateClipItemText(list, 'img1', 'cannot edit image');
        assertEqual(imgRes.updated, false);
        assertEqual(imgRes.reason, 'not-editable');

        const fileRes = updateClipItemText(list, 'f1', 'cannot edit files');
        assertEqual(fileRes.updated, false);
        assertEqual(fileRes.reason, 'not-editable');

        const missingRes = updateClipItemText(list, 'missing-id', 'hello');
        assertEqual(missingRes.updated, false);
        assertEqual(missingRes.reason, 'not-found');
    });

    test('updateClipItemText deduplicates hash collisions cleanly and preserves pinned if either item was pinned', () => {
        const makeText = (id, text, pinned, createdAt, updatedAt) => ({
            id,
            kind: 'text',
            text,
            preview: formatPreviewText(text),
            colorValue: null,
            host: null,
            uris: [],
            pinned,
            createdAt,
            updatedAt,
            byteSize: text.length,
            hash: computeSimpleHash(text),
        });

        // Unpinned item edited to match a pinned item -> single merged item, pinned preserved
        const listA = [
            makeText('p1', 'target snippet', true, 100, 200),
            makeText('u1', 'draft snippet', false, 150, 250),
            makeText('u2', 'unrelated', false, 160, 260),
        ];
        const mergedA = updateClipItemText(listA, 'u1', 'target snippet', {now: 400});
        assertEqual(mergedA.updated, true);
        assertEqual(mergedA.merged, true);
        assertEqual(mergedA.reason, 'merged');
        assertEqual(mergedA.items.length, 2, 'Duplicate entry must be removed on collision');
        assertEqual(mergedA.item.pinned, true, 'Merged entry must stay pinned if duplicate was pinned');
        assertEqual(mergedA.items.filter(i => i.text === 'target snippet').length, 1);

        // Pinned item edited to match an unpinned item -> single merged item, pinned preserved
        const listB = [
            makeText('p2', 'old pinned', true, 100, 200),
            makeText('u3', 'existing unpinned', false, 150, 250),
        ];
        const mergedB = updateClipItemText(listB, 'p2', 'existing unpinned', {now: 500});
        assertEqual(mergedB.updated, true);
        assertEqual(mergedB.merged, true);
        assertEqual(mergedB.items.length, 1);
        assertEqual(mergedB.item.pinned, true);
        assertEqual(mergedB.item.createdAt, 100);
    });

    test('formatFullPreviewText preserves multiline text and caps oversized characters and lines with truncation notice', () => {
        const empty = formatFullPreviewText('');
        assertEqual(empty.text, '');
        assertEqual(empty.truncated, false);
        assertEqual(empty.notice, null);

        const multi = formatFullPreviewText('line 1\r\nline 2\rline 3');
        assertEqual(multi.text, 'line 1\nline 2\nline 3');
        assertEqual(multi.truncated, false);
        assertEqual(multi.totalLines, 3);
        assertEqual(multi.shownLines, 3);

        // Oversized character payload (> 16 KB default)
        const huge = 'x'.repeat(DEFAULT_FULL_PREVIEW_MAX_CHARS + 500);
        const charCapped = formatFullPreviewText(huge);
        assertEqual(charCapped.truncated, true);
        assertEqual(charCapped.shownChars, DEFAULT_FULL_PREVIEW_MAX_CHARS);
        assertEqual(charCapped.totalChars, DEFAULT_FULL_PREVIEW_MAX_CHARS + 500);
        assert(charCapped.notice.includes('Truncated'), 'Truncated preview must provide a clear notice');
        assert(charCapped.text.includes(charCapped.notice));

        // Oversized line count (> DEFAULT_FULL_PREVIEW_MAX_LINES)
        const manyLines = Array.from({length: DEFAULT_FULL_PREVIEW_MAX_LINES + 25}, (_, i) => `row-${i}`).join('\n');
        const lineCapped = formatFullPreviewText(manyLines);
        assertEqual(lineCapped.truncated, true);
        assertEqual(lineCapped.shownLines, DEFAULT_FULL_PREVIEW_MAX_LINES);
        assertEqual(lineCapped.totalLines, DEFAULT_FULL_PREVIEW_MAX_LINES + 25);
        assert(lineCapped.notice.includes('lines'));
    });

    test('formatFullPreviewText handles CRLF at exact charLimit boundary, CR-only multiline text, and bounded 1 MiB runtime', () => {
        // CRLF straddling the exact charLimit boundary (fits cleanly without double-counting '\n')
        const exactBoundary = formatFullPreviewText('abcd\r\n', {maxChars: 5, maxLines: 10});
        assertEqual(exactBoundary.truncated, false);
        assertEqual(exactBoundary.text, 'abcd\n');
        assertEqual(exactBoundary.shownChars, 5);
        assertEqual(exactBoundary.totalChars, 5);
        assertEqual(exactBoundary.shownLines, 2);
        assertEqual(exactBoundary.totalLines, 2);
        assertEqual(exactBoundary.notice, null);

        // CRLF at charLimit boundary followed by extra characters
        const afterBoundary = formatFullPreviewText('abcd\r\nefg', {maxChars: 5, maxLines: 10});
        assertEqual(afterBoundary.truncated, true);
        assertEqual(afterBoundary.shownChars, 5);
        assertEqual(afterBoundary.shownLines, 2);
        assertEqual(afterBoundary.totalChars, 8);
        assert(afterBoundary.text.startsWith('abcd\n\n\n[Truncated'));
        assert(afterBoundary.notice.includes('characters'));

        // Standalone CR-only multiline text (untruncated and short line-truncated)
        const crOnlyFull = formatFullPreviewText('alpha\rbeta\rgamma', {maxChars: 100, maxLines: 10});
        assertEqual(crOnlyFull.truncated, false);
        assertEqual(crOnlyFull.text, 'alpha\nbeta\ngamma');
        assertEqual(crOnlyFull.shownLines, 3);
        assertEqual(crOnlyFull.totalLines, 3);

        const crOnlyCapped = formatFullPreviewText('r1\rr2\rr3\rr4', {maxChars: 100, maxLines: 2});
        assertEqual(crOnlyCapped.truncated, true);
        assertEqual(crOnlyCapped.shownLines, 2);
        assertEqual(crOnlyCapped.totalLines, 4);
        assert(crOnlyCapped.text.startsWith('r1\nr2\n\n[Truncated'));
        assert(crOnlyCapped.notice.includes('2 of 4 lines'));

        // Line truncation on input exceeding charLimit uses bounded notice without scanning tail
        const largeLines = 'line\r\n'.repeat(20000);
        const boundedLineCapped = formatFullPreviewText(largeLines, {maxChars: 1000, maxLines: 10});
        assertEqual(boundedLineCapped.truncated, true);
        assertEqual(boundedLineCapped.shownLines, 10);
        assert(boundedLineCapped.notice.includes('Truncated'));
        assert(boundedLineCapped.notice.includes('lines'));

        // Bounded runtime on a ~1 MiB CRLF payload
        const oneMibCrlf = '0123456789abcdef\r\n'.repeat(60000); // ~1.08 MiB
        const startMs = Date.now();
        const hugeResult = formatFullPreviewText(oneMibCrlf);
        const elapsedMs = Date.now() - startMs;
        assertEqual(hugeResult.truncated, true);
        assertEqual(hugeResult.shownLines, DEFAULT_FULL_PREVIEW_MAX_LINES);
        assert(hugeResult.notice.includes('Truncated'));
        assert(hugeResult.notice.includes('lines'));
        assert(elapsedMs < 50, `Expected bounded preview formatting under 50ms on 1 MiB CRLF input, took ${elapsedMs}ms`);
    });

    test('clipPaletteView caches formatted full preview per item and skips redundant Up/Down preview refreshes', async () => {
        const viewSrc = await readTextFile('extensions/clip/ui/clipPaletteView.js');
        assert(
            viewSrc.includes('this._previewCache = new WeakMap();'),
            'clipPaletteView must initialize and reset _previewCache as a WeakMap'
        );
        const weakMapMatches = viewSrc.match(/this\._previewCache\s*=\s*new WeakMap\(\);/g) || [];
        assert(
            weakMapMatches.length >= 2,
            'clipPaletteView must initialize _previewCache in constructor and reset it in _destroy()'
        );
        assert(
            viewSrc.includes('this._previewCache.get(item)') &&
            viewSrc.includes('cached.rawContent === rawContent') &&
            viewSrc.includes('this._previewCache.set(item, {rawContent, text: previewText})'),
            'clipPaletteView._openPreviewPanel must cache formatted preview text keyed by item with rawContent validation'
        );
        assert(
            viewSrc.includes('if (nextIndex !== this._selectedIndex)'),
            'clipPaletteView._onKeyPress must skip redundant preview refreshes when Up/Down does not change _selectedIndex'
        );
    });

    test('resolveQuickSelectIndex maps 1..9 to 0..8 and rejects out-of-range digits or shorter lists', () => {
        assertEqual(resolveQuickSelectIndex(1, 9), 0);
        assertEqual(resolveQuickSelectIndex(5, 9), 4);
        assertEqual(resolveQuickSelectIndex(9, 9), 8);
        assertEqual(resolveQuickSelectIndex(9, 25), 8);

        assertEqual(resolveQuickSelectIndex(1, 0), -1);
        assertEqual(resolveQuickSelectIndex(4, 3), -1);
        assertEqual(resolveQuickSelectIndex(0, 9), -1);
        assertEqual(resolveQuickSelectIndex(10, 20), -1);
        assertEqual(resolveQuickSelectIndex(-1, 5), -1);
        assertEqual(resolveQuickSelectIndex(1.5, 5), -1);
        assertEqual(resolveQuickSelectIndex(NaN, 5), -1);
        assertEqual(resolveQuickSelectIndex(1, -2), -1);
    });

    test('clipPaletteView, clipController, extension, and stylesheet satisfy preview/edit, Ctrl+1..9, and layering contracts', async () => {
        const [viewSrc, ctrlSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/extension.js'),
            readTextFile('extensions/clip/stylesheet.css'),
        ]);

        // Plain-text rendering only (never Pango markup)
        assert(!viewSrc.includes('set_markup') && !viewSrc.includes('use_markup'),
            'clipPaletteView must never use Pango markup for clipboard text');

        // Preview/edit panel, image validation, and keyboard shortcuts
        assert(
            viewSrc.includes('formatFullPreviewText(') &&
            viewSrc.includes('isEditableClipKind(') &&
            viewSrc.includes('resolveItemPreviewModel(') &&
            viewSrc.includes('Clutter.KEY_F2') &&
            viewSrc.includes('Clutter.KEY_space'),
            'clipPaletteView must wire full preview, inline edit, F2, and Ctrl+Space'
        );

        // Numeric quick-select Ctrl+1..9 (top row & numpad) + modifier guards + index badge
        assert(
            viewSrc.includes('resolveQuickSelectIndex(') &&
            viewSrc.includes('Clutter.KEY_1') &&
            viewSrc.includes('Clutter.KEY_9') &&
            viewSrc.includes('Clutter.KEY_KP_1') &&
            viewSrc.includes('Clutter.KEY_KP_9') &&
            viewSrc.includes('Clutter.ModifierType.MOD1_MASK') &&
            viewSrc.includes('Clutter.ModifierType.SUPER_MASK') &&
            viewSrc.includes("style_class: 'nomon-clip-item-index'"),
            'clipPaletteView must handle Ctrl+1..9 (top row & numpad) with Alt/Super guards and render .nomon-clip-item-index'
        );

        // Wiring from view -> controller -> extension -> persistDebounced
        assert(
            ctrlSrc.includes('onUpdateItemText') &&
            ctrlSrc.includes('dismissOnEscape: false'),
            'clipController must forward onUpdateItemText and delegate Escape handling to ClipPaletteView'
        );
        assert(
            extSrc.includes('updateClipItemText(') &&
            extSrc.includes('onUpdateItemText:'),
            'extension.js must wire updateClipItemText and persistDebounced'
        );

        // Layering: zero ../services/ imports in ui/
        assert(!/from\s+['"]\.\.\/services\//.test(viewSrc), 'clipPaletteView must not import ../services/');
        assert(!/from\s+['"]\.\.\/services\//.test(ctrlSrc), 'clipController must not import ../services/');

        // CSS prefixing: all custom classes in stylesheet.css must use .nomon-clip-
        const classTokens = [...cssSrc.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map(m => m[1]);
        const nonPrefixed = classTokens.filter(cls => !cls.startsWith('nomon-clip-') && cls !== 'hint-text');
        assertDeepEqual(nonPrefixed, [], 'stylesheet.css must use only .nomon-clip- class prefixes');
        assert(
            cssSrc.includes('.nomon-clip-item-index') &&
            cssSrc.includes('.nomon-clip-detail') &&
            cssSrc.includes('.nomon-clip-detail-editor'),
            'stylesheet.css must style index badges and inline preview/edit panel'
        );
    });
});

describe('Nomon Clip - Native File Clipboard Restore & Files/Code Filter Tabs', () => {
    test('isValidLocalFileUri and formatGnomeCopiedFilesPayload validate local file URIs and reject unsafe inputs', () => {
        // Valid local file URIs (single, multiple, localhost, benign double dots in filename)
        assertEqual(isValidLocalFileUri('file:///tmp/report.pdf'), true);
        assertEqual(isValidLocalFileUri('file://localhost/tmp/photo%201.png'), true);
        assertEqual(isValidLocalFileUri('file://LOCALHOST/tmp/archive..2026.tar.gz'), true);
        assertEqual(isValidLocalFileUri('  file:///tmp/spaced-trim.txt  '), true);

        // Invalid schemes, empty inputs, NUL bytes, line breaks, and parent traversal segments
        assertEqual(isValidLocalFileUri(''), false);
        assertEqual(isValidLocalFileUri('   '), false);
        assertEqual(isValidLocalFileUri(null), false);
        assertEqual(isValidLocalFileUri(42), false);
        assertEqual(isValidLocalFileUri('https://example.org/file.txt'), false);
        assertEqual(isValidLocalFileUri('http://example.org/file.txt'), false);
        assertEqual(isValidLocalFileUri('smb://server/share/file.txt'), false);
        assertEqual(isValidLocalFileUri('file://remote-host/share/file.txt'), false);
        assertEqual(isValidLocalFileUri('/tmp/plain-path.txt'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/bad\0name.txt'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/bad%00name.txt'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/line1\nfile:///tmp/line2'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/line1\rfile:///tmp/line2'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/../etc/passwd'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/sub/..'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/%2e%2e/etc/passwd'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/.%2E/etc/passwd'), false);
        assertEqual(isValidLocalFileUri('file:///tmp/%2e./etc/passwd'), false);

        // Payload formatting and deduplication
        assertEqual(
            formatGnomeCopiedFilesPayload(['file:///tmp/a.pdf']),
            'copy\nfile:///tmp/a.pdf'
        );
        assertEqual(
            formatGnomeCopiedFilesPayload([
                'file:///tmp/a.pdf',
                'file:///tmp/b%202.png',
                'file:///tmp/a.pdf',
                'https://example.org/skip',
                'file:///tmp/../escape',
                'file:///tmp/nul\0byte',
            ]),
            'copy\nfile:///tmp/a.pdf\nfile:///tmp/b%202.png'
        );
        assertEqual(
            formatGnomeCopiedFilesPayload(['file://localhost/tmp/cut-item.txt'], 'cut'),
            'cut\nfile://localhost/tmp/cut-item.txt'
        );

        // Reject completely invalid or empty lists
        assertEqual(formatGnomeCopiedFilesPayload([]), null);
        assertEqual(formatGnomeCopiedFilesPayload(null), null);
        assertEqual(formatGnomeCopiedFilesPayload(['', 'https://example.org', 'file:///tmp/../bad']), null);
    });

    test('ClipboardMonitorService.restoreToClipboard writes x-special/gnome-copied-files via set_content and falls back safely to set_text', async () => {
        const {ClipboardMonitorService} = await import('../extensions/clip/services/clipboardMonitorService.js');
        const tracker = new ResourceTracker();
        const decoder = new TextDecoder('utf-8');

        // 1. Primary path: valid files item writes x-special/gnome-copied-files via set_content
        const contentCalls = [];
        const textCalls = [];
        const mockClipboard = {
            set_content(type, mime, bytes) {
                contentCalls.push({type, mime, payload: decoder.decode(bytes.get_data())});
            },
            set_text(type, text) {
                textCalls.push({type, text});
            },
        };
        const service = new ClipboardMonitorService(tracker, null, null, {
            onItemCaptured: () => {},
            clipboard: mockClipboard,
        });

        const fileItem = {
            id: 'files-1',
            kind: 'files',
            text: 'file:///tmp/doc%201.pdf\nfile:///tmp/notes.md',
            uris: ['file:///tmp/doc%201.pdf', 'file:///tmp/notes.md'],
        };
        const restored = await service.restoreToClipboard(fileItem);
        assertEqual(restored, true);
        assertEqual(service._ignoreNextOwnerChange, true, 'Must suppress owner-changed capture loop');
        assertEqual(contentCalls.length, 1);
        assertEqual(contentCalls[0].mime, 'x-special/gnome-copied-files');
        assertEqual(
            contentCalls[0].payload,
            'copy\nfile:///tmp/doc%201.pdf\nfile:///tmp/notes.md'
        );
        assertEqual(textCalls.length, 0);

        // 2. Fallback path: set_content throws -> falls back safely to set_text without crashing
        const throwFallbackTexts = [];
        const throwingService = new ClipboardMonitorService(tracker, null, null, {
            onItemCaptured: () => {},
            clipboard: {
                set_content() {
                    throw new Error('MIME content write unsupported');
                },
                set_text(type, text) {
                    throwFallbackTexts.push({type, text});
                },
            },
        });
        const restoredAfterThrow = await throwingService.restoreToClipboard(fileItem);
        assertEqual(restoredAfterThrow, true);
        assertEqual(throwingService._ignoreNextOwnerChange, true);
        assertEqual(throwFallbackTexts.length, 1);
        assertEqual(throwFallbackTexts[0].text, 'file:///tmp/doc%201.pdf\nfile:///tmp/notes.md');

        // 3. Fallback path: set_content unavailable -> uses set_text
        const textOnlyCalls = [];
        const textOnlyService = new ClipboardMonitorService(tracker, null, null, {
            onItemCaptured: () => {},
            clipboard: {
                set_text(type, text) {
                    textOnlyCalls.push({type, text});
                },
            },
        });
        const restoredTextOnly = await textOnlyService.restoreToClipboard(fileItem);
        assertEqual(restoredTextOnly, true);
        assertEqual(textOnlyService._ignoreNextOwnerChange, true);
        assertEqual(textOnlyCalls.length, 1);
        assertEqual(textOnlyCalls[0].text, 'file:///tmp/doc%201.pdf\nfile:///tmp/notes.md');

        // 4. Invalid/traversal URIs never call set_content
        const invalidContentCalls = [];
        const invalidTextCalls = [];
        const invalidService = new ClipboardMonitorService(tracker, null, null, {
            onItemCaptured: () => {},
            clipboard: {
                set_content(type, mime, bytes) {
                    invalidContentCalls.push({type, mime, bytes});
                },
                set_text(type, text) {
                    invalidTextCalls.push({type, text});
                },
            },
        });
        await invalidService.restoreToClipboard({
            id: 'bad-files',
            kind: 'files',
            text: 'file:///tmp/../etc/passwd',
            uris: ['file:///tmp/../etc/passwd', 'https://example.org/x'],
        });
        assertEqual(invalidContentCalls.length, 0, 'Invalid file URIs must never be written via set_content');
        assertEqual(invalidTextCalls.length, 1);

        // 5. Neither set_content nor set_text available -> returns false and clears ignore flag
        const emptyClipboardService = new ClipboardMonitorService(tracker, null, null, {
            onItemCaptured: () => {},
            clipboard: {
                set_content() {
                    throw new Error('unsupported');
                },
            },
        });
        assertEqual(await emptyClipboardService.restoreToClipboard(fileItem), false);
        assertEqual(emptyClipboardService._ignoreNextOwnerChange, false);

        tracker.dispose();
    });

    test('VALID_TABS, filterClipItems, ClipSearchCache, and resolveEmptyStateDetails support files and code tabs', () => {
        assertEqual(VALID_TABS.has('files'), true);
        assertEqual(VALID_TABS.has('code'), true);
        assertEqual(VALID_TABS.size, 7);

        const items = [
            {id: 'f1', kind: 'files', text: 'file:///tmp/budget.csv', preview: 'budget.csv', uris: ['file:///tmp/budget.csv'], pinned: false},
            {id: 'f2', kind: 'files', text: 'file:///tmp/slides.pdf', preview: 'slides.pdf', uris: ['file:///tmp/slides.pdf'], pinned: true},
            {id: 'c1', kind: 'code', text: 'const sum = (a, b) => a + b;', preview: 'const sum = (a, b) => a + b;', pinned: false},
            {id: 'c2', kind: 'code', text: 'function greet(name) { return name; }', preview: 'function greet(name) { return name; }', pinned: true},
            {id: 't1', kind: 'text', text: 'Plain reminder about budget', preview: 'Plain reminder about budget', pinned: false},
            {id: 'u1', kind: 'url', text: 'https://example.org/code', preview: 'https://example.org/code', host: 'example.org', pinned: false},
        ];

        // Tab filtering
        const filesOnly = filterClipItems(items, {tab: 'files'});
        assertDeepEqual(filesOnly.map(i => i.id), ['f1', 'f2']);

        const codeOnly = filterClipItems(items, {tab: 'code'});
        assertDeepEqual(codeOnly.map(i => i.id), ['c1', 'c2']);

        // Tab + search query
        assertDeepEqual(filterClipItems(items, {tab: 'files', query: 'budget'}).map(i => i.id), ['f1']);
        assertDeepEqual(filterClipItems(items, {tab: 'code', query: 'greet'}).map(i => i.id), ['c2']);

        // ClipSearchCache incremental narrowing, exact-hit reuse, and tab switching
        const cache = new ClipSearchCache();
        const filesAll = cache.filter(items, {tab: 'files', query: ''});
        assertDeepEqual(filesAll.map(i => i.id), ['f1', 'f2']);
        assertEqual(cache.filter(items, {tab: 'files', query: ''}), filesAll, 'Exact hit must reuse cached reference');
        const filesNarrow = cache.filter(items, {tab: 'files', query: 'slide'});
        assertDeepEqual(filesNarrow.map(i => i.id), ['f2']);

        const codeAll = cache.filter(items, {tab: 'code', query: ''});
        assertDeepEqual(codeAll.map(i => i.id), ['c1', 'c2']);
        const codeNarrow1 = cache.filter(items, {tab: 'code', query: 'const'});
        assertDeepEqual(codeNarrow1.map(i => i.id), ['c1']);
        const codeNarrow2 = cache.filter(items, {tab: 'code', query: 'const sum'});
        assertDeepEqual(codeNarrow2.map(i => i.id), ['c1']);
        const codeBackspaced = cache.filter(items, {tab: 'code', query: 'return'});
        assertDeepEqual(codeBackspaced.map(i => i.id), ['c2']);

        // Empty state messages & details
        assertEqual(resolveEmptyStateMessage({query: '', tab: 'files'}), 'No matching entries');
        assertEqual(resolveEmptyStateMessage({query: '', tab: 'code'}), 'No matching entries');

        const emptyFiles = resolveEmptyStateDetails({query: '', tab: 'files'});
        assertEqual(emptyFiles.title, 'No matching entries');
        assertEqual(emptyFiles.iconName, KIND_ICONS.files);
        assert(emptyFiles.subtitle.includes('Files'), 'Files empty state subtitle should mention Files');

        const emptyCode = resolveEmptyStateDetails({query: '', tab: 'code'});
        assertEqual(emptyCode.title, 'No matching entries');
        assertEqual(emptyCode.iconName, KIND_ICONS.code);
        assert(emptyCode.subtitle.includes('Code'), 'Code empty state subtitle should mention Code');

        const emptyFilesQuery = resolveEmptyStateDetails({query: 'missing', tab: 'files'});
        assertEqual(emptyFilesQuery.iconName, 'edit-find-symbolic');
        assert(emptyFilesQuery.subtitle.includes('All'));

        // Keyboard tab navigation wrap-around across all 7 tabs
        assertEqual(resolveNextTabIndex(0, 7, 'prev'), 6);
        assertEqual(resolveNextTabIndex(5, 7, 'next'), 6);
        assertEqual(resolveNextTabIndex(6, 7, 'next'), 0);
        assertEqual(resolveNextTabIndex(3, 7, 'first'), 0);
        assertEqual(resolveNextTabIndex(1, 7, 'last'), 6);
    });

    test('clipPaletteView exposes all 7 filter tabs with narrow-screen horizontal scrolling', async () => {
        const [viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/stylesheet.css'),
        ]);

        for (const tabEntry of [
            "{id: 'all', label: 'All'}",
            "{id: 'pinned', label: 'Pinned'}",
            "{id: 'images', label: 'Images'}",
            "{id: 'links', label: 'Links'}",
            "{id: 'colors', label: 'Colors'}",
            "{id: 'files', label: 'Files'}",
            "{id: 'code', label: 'Code'}",
        ]) {
            assert(viewSrc.includes(tabEntry), `clipPaletteView.js must define filter tab ${tabEntry}`);
        }

        assert(
            viewSrc.includes("style_class: 'nomon-clip-chips-scroll'") &&
            viewSrc.includes('hscrollbar_policy: St.PolicyType.EXTERNAL') &&
            viewSrc.includes('vscrollbar_policy: St.PolicyType.NEVER') &&
            viewSrc.includes('_scrollTabIntoView('),
            'clipPaletteView.js must wrap the 7-tab chip bar in a horizontal St.ScrollView with active-tab scrolling'
        );
        assert(
            cssSrc.includes('.nomon-clip-chips-scroll'),
            'stylesheet.css must style .nomon-clip-chips-scroll'
        );
    });
});

describe('Nomon Clip - Shift+Enter Auto-Paste Inversion & Quick Text Transforms', () => {
    test('pure text transform functions handle whitespace, multiline CRLF, Unicode, empty, and non-string inputs', () => {
        // trimText
        assertEqual(trimText('  hello world  \n\t'), 'hello world');
        assertEqual(trimText('\r\n  line 1\n  line 2  \r\n'), 'line 1\n  line 2');
        assertEqual(trimText('   \t\r\n  '), '');
        assertEqual(trimText(''), '');
        assertEqual(trimText(null), '');
        assertEqual(trimText(undefined), '');

        // singleLineText
        assertEqual(singleLineText('  hello\r\n\t  world\n\n  again  '), 'hello world again');
        assertEqual(singleLineText('single'), 'single');
        assertEqual(singleLineText('   \n\t\r  '), '');
        assertEqual(singleLineText(''), '');
        assertEqual(singleLineText(42), '');

        // uppercaseText & lowercaseText
        assertEqual(uppercaseText('Hello Café 123'), 'HELLO CAFÉ 123');
        assertEqual(lowercaseText('HELLO CAFÉ 123'), 'hello café 123');
        assertEqual(uppercaseText(''), '');
        assertEqual(lowercaseText(''), '');
        assertEqual(uppercaseText(null), '');
        assertEqual(lowercaseText(undefined), '');
    });

    test('applyTextTransform validates transforms, rejects empty/whitespace results, and enforces maxBytes limits', () => {
        assertDeepEqual(applyTextTransform('  hello\n  world  ', 'trim'), {
            ok: true,
            text: 'hello\n  world',
            byteSize: 13,
            reason: null,
        });
        assertDeepEqual(applyTextTransform('  hello\r\n\t  world  ', 'single-line'), {
            ok: true,
            text: 'hello world',
            byteSize: 11,
            reason: null,
        });
        assertDeepEqual(applyTextTransform('hello café', 'uppercase'), {
            ok: true,
            text: 'HELLO CAFÉ',
            byteSize: computeTextByteLength('HELLO CAFÉ'),
            reason: null,
        });
        assertDeepEqual(applyTextTransform('HTTPS://EXAMPLE.ORG/Path', 'lowercase'), {
            ok: true,
            text: 'https://example.org/path',
            byteSize: 24,
            reason: null,
        });

        // Empty and whitespace-only inputs are rejected cleanly
        for (const id of ['trim', 'single-line', 'uppercase', 'lowercase']) {
            const emptyRes = applyTextTransform('', id);
            assertEqual(emptyRes.ok, false);
            assertEqual(emptyRes.reason, 'empty');

            const wsRes = applyTextTransform('   \t\r\n  ', id);
            assertEqual(wsRes.ok, false);
            assertEqual(wsRes.reason, 'empty');

            const nullRes = applyTextTransform(null, id);
            assertEqual(nullRes.ok, false);
            assertEqual(nullRes.reason, 'empty');
        }

        // Unknown transform ID is rejected
        assertDeepEqual(applyTextTransform('hello', 'reverse'), {
            ok: false,
            text: '',
            byteSize: 0,
            reason: 'unknown-transform',
        });

        // Exact maxBytes fit succeeds; exceeding maxBytes on input is rejected
        assertEqual(DEFAULT_MAX_TEXT_BYTES, 262144);
        assertEqual(applyTextTransform('abcd', 'uppercase', {maxBytes: 4}).ok, true);
        const oversizedInput = applyTextTransform('abcde', 'uppercase', {maxBytes: 4});
        assertEqual(oversizedInput.ok, false);
        assertEqual(oversizedInput.reason, 'too-large');

        // Output byte expansion beyond maxBytes (U+0390 is 2 UTF-8 bytes, uppercases to 6 UTF-8 bytes)
        const expanded = applyTextTransform('\u0390', 'uppercase', {maxBytes: 3});
        assertEqual(expanded.ok, false);
        assertEqual(expanded.reason, 'too-large');
    });

    test('isTransformableClipKind and QUICK_TEXT_TRANSFORMS cover text, code, and URL items only', () => {
        assertEqual(TRANSFORMABLE_CLIP_KINDS.size, 3);
        assertEqual(isTransformableClipKind('text'), true);
        assertEqual(isTransformableClipKind('code'), true);
        assertEqual(isTransformableClipKind('url'), true);
        assertEqual(isTransformableClipKind('color'), false);
        assertEqual(isTransformableClipKind('image'), false);
        assertEqual(isTransformableClipKind('files'), false);
        assertEqual(isTransformableClipKind(null), false);

        assertEqual(QUICK_TEXT_TRANSFORMS.length, 4);
        assertDeepEqual(
            QUICK_TEXT_TRANSFORMS.map(t => ({id: t.id, label: t.label})),
            [
                {id: 'trim', label: 'Trim'},
                {id: 'single-line', label: '1-Line'},
                {id: 'uppercase', label: 'UPPER'},
                {id: 'lowercase', label: 'lower'},
            ]
        );
        for (const entry of QUICK_TEXT_TRANSFORMS)
            assert(typeof entry.accessibleName === 'string' && entry.accessibleName.length > 0);
    });

    test('resolveSelectBehavior and formatSelectFooterHint handle Shift+Enter auto-paste inversion', () => {
        assertDeepEqual(resolveSelectBehavior(), {
            autoPaste: false,
            mode: 'copy',
            inverted: false,
        });
        assertDeepEqual(resolveSelectBehavior({autoPaste: false, shiftPressed: false}), {
            autoPaste: false,
            mode: 'copy',
            inverted: false,
        });
        assertDeepEqual(resolveSelectBehavior({autoPaste: false, shiftPressed: true}), {
            autoPaste: true,
            mode: 'paste',
            inverted: true,
        });
        assertDeepEqual(resolveSelectBehavior({autoPaste: true, shiftPressed: false}), {
            autoPaste: true,
            mode: 'paste',
            inverted: false,
        });
        assertDeepEqual(resolveSelectBehavior({autoPaste: true, shiftPressed: true}), {
            autoPaste: false,
            mode: 'copy',
            inverted: true,
        });

        assertEqual(formatSelectFooterHint(false), 'Enter Copy · Shift Paste');
        assertEqual(formatSelectFooterHint(true), 'Enter Paste · Shift Copy');

        assertEqual(
            formatContextualFooterHint({mode: 'list', autoPaste: false}),
            'Enter Copy · Shift Paste · Ctrl+Space Preview · F2 Edit · Esc Close'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'list', autoPaste: true}),
            'Enter Paste · Shift Copy · Ctrl+Space Preview · F2 Edit · Esc Close'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'preview', editable: true}),
            'Ctrl+Space Close · F2 Edit · Esc Back'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'preview', editable: false}),
            'Ctrl+Space Close · Ctrl+P Pin · Esc Back'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'edit'}),
            'Ctrl+Enter Save · Esc Cancel'
        );
    });

    test('clipPaletteView, clipController, extension, and stylesheet satisfy Shift+Enter and quick transform bar contracts', async () => {
        const [viewSrc, ctrlSrc, extSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/extension.js'),
            readTextFile('extensions/clip/stylesheet.css'),
        ]);

        // Shift+Enter modifier forwarding and contextual single-line footer hint
        assert(
            viewSrc.includes('Clutter.ModifierType.SHIFT_MASK') &&
            viewSrc.includes('onSelectItem?.(item, {invertAutoPaste: shift})') &&
            viewSrc.includes('formatContextualFooterHint(') &&
            viewSrc.includes('_syncFooterHint('),
            'clipPaletteView must forward Shift modifier as invertAutoPaste and format contextual footer hint'
        );

        // Adaptive detail budget, chip overflow indicators, and decluttered focusable row actions
        assert(
            viewSrc.includes('computeDetailPanelBudget(') &&
            viewSrc.includes('computeHorizontalOverflow(') &&
            viewSrc.includes("style_class: 'nomon-clip-chips-nav-btn'") &&
            viewSrc.includes("style_class: 'nomon-clip-row-pin-indicator'") &&
            viewSrc.includes('_syncRowActionVisibility('),
            'clipPaletteView must wire detail height budgeting, chip overflow indicators, and decluttered focusable row actions'
        );
        assert(
            cssSrc.includes('.nomon-clip-chips-nav-btn:focus') &&
            cssSrc.includes('.nomon-clip-row-pin-indicator') &&
            cssSrc.includes('.nomon-clip-row-btn:focus'),
            'stylesheet.css must style chip nav buttons, resting pin indicator, and row button focus rings'
        );

        // Quick transform bar in detail preview panel with ResourceTracker scope signal cleanup
        assert(
            viewSrc.includes('getContextualTransforms(') &&
            viewSrc.includes('isTransformableClipKind(') &&
            viewSrc.includes('applyTextTransform(') &&
            viewSrc.includes('this._detailTransformBar') &&
            viewSrc.includes('_applyQuickTransform(') &&
            viewSrc.includes("this._transformScope.connect(btn, 'clicked'") &&
            viewSrc.includes('this._detailTransformBar = null;') &&
            viewSrc.includes('this._transformButtons = [];'),
            'clipPaletteView must build, wire via ResourceTracker scope, and clean up the contextual transform bar'
        );

        // Controller and extension one-shot inversion + strip-trailing-newline preservation
        assert(
            ctrlSrc.includes("from '../logic/textTransformLogic.js'") &&
            ctrlSrc.includes('resolveSelectBehavior(') &&
            ctrlSrc.includes('invertAutoPaste:') &&
            ctrlSrc.includes('getMaxTextBytes:'),
            'clipController must resolve one-shot auto-paste inversion and forward getMaxTextBytes'
        );
        assert(
            extSrc.includes("from './logic/textTransformLogic.js'") &&
            extSrc.includes('resolveSelectBehavior(') &&
            extSrc.includes("get_int('max-text-bytes')") &&
            extSrc.includes('monitor.restoreToClipboard(item, {stripTrailingNewline})') &&
            extSrc.includes('virtualPaste.schedulePaste()'),
            'extension.js must preserve strip-trailing-newline and honor one-shot auto-paste inversion'
        );

        // Stylesheet classes strictly prefixed with .nomon-clip-
        assert(
            cssSrc.includes('.nomon-clip-transform-bar') &&
            cssSrc.includes('.nomon-clip-transform-btn') &&
            cssSrc.includes('.nomon-clip-footer-row'),
            'stylesheet.css must style the quick transform bar and footer rows with .nomon-clip- prefixes'
        );
    });
});

describe('Nomon Clip - Color Format Quick Actions (colorFormatLogic)', () => {
    test('parses shorthand #rgb/#rgba, #rrggbb/#rrggbbaa, rgb/rgba, and hsl/hsla with whitespace, decimals, and percentages', () => {
        assertDeepEqual(parseCssColor('#f0a'), {r: 255, g: 0, b: 170, a: 1});
        assertDeepEqual(parseCssColor('  #78AEED  '), {r: 120, g: 174, b: 237, a: 1});
        assertDeepEqual(parseCssColor('#0f08'), {r: 0, g: 255, b: 0, a: 136 / 255});
        assertDeepEqual(parseCssColor('#78aeed80'), {r: 120, g: 174, b: 237, a: 128 / 255});

        assertDeepEqual(parseCssColor('rgb( 255 , 128 , 0 )'), {r: 255, g: 128, b: 0, a: 1});
        assertDeepEqual(parseCssColor('RGB(100%, 50%, 0%)'), {r: 255, g: 128, b: 0, a: 1});
        assertDeepEqual(parseCssColor('rgb(120.4, 174.6, 237.0)'), {r: 120, g: 175, b: 237, a: 1});
        assertDeepEqual(parseCssColor('rgba(120, 174, 237, .5)'), {r: 120, g: 174, b: 237, a: 0.5});
        assertDeepEqual(parseCssColor('rgba(100%, 0%, 50%, 50%)'), {r: 255, g: 0, b: 128, a: 0.5});
        assertDeepEqual(parseCssColor('rgb(120 174 237 / 25%)'), {r: 120, g: 174, b: 237, a: 0.25});

        assertDeepEqual(parseCssColor('hsl(0, 100%, 50%)'), {r: 255, g: 0, b: 0, a: 1});
        assertDeepEqual(parseCssColor('hsl(360, 100%, 50%)'), {r: 255, g: 0, b: 0, a: 1});
        assertDeepEqual(parseCssColor('hsl(120deg, 100%, 50%)'), {r: 0, g: 255, b: 0, a: 1});
        assertDeepEqual(parseCssColor('hsl(240, 100%, 50%)'), {r: 0, g: 0, b: 255, a: 1});
        assertDeepEqual(parseCssColor('hsla( 212 , 76% , 70% , 0.75 )'), {r: 120, g: 175, b: 237, a: 0.75});
        assertDeepEqual(parseCssColor('hsl(0 0% 0% / 0)'), {r: 0, g: 0, b: 0, a: 0});
    });

    test('HEX, RGB, and HSL conversions round-trip accurately for primaries, grayscale, and mid-tones', () => {
        const cases = [
            {
                input: '#ff0000',
                hex: '#ff0000',
                rgb: 'rgb(255, 0, 0)',
                hsl: 'hsl(0, 100%, 50%)',
            },
            {
                input: '#0f0',
                hex: '#00ff00',
                rgb: 'rgb(0, 255, 0)',
                hsl: 'hsl(120, 100%, 50%)',
            },
            {
                input: 'rgb(0, 0, 255)',
                hex: '#0000ff',
                rgb: 'rgb(0, 0, 255)',
                hsl: 'hsl(240, 100%, 50%)',
            },
            {
                input: '#000',
                hex: '#000000',
                rgb: 'rgb(0, 0, 0)',
                hsl: 'hsl(0, 0%, 0%)',
            },
            {
                input: '#fff',
                hex: '#ffffff',
                rgb: 'rgb(255, 255, 255)',
                hsl: 'hsl(0, 0%, 100%)',
            },
            {
                input: '#78AEED',
                hex: '#78aeed',
                rgb: 'rgb(120, 174, 237)',
                hsl: 'hsl(212, 76%, 70%)',
            },
        ];

        for (const c of cases) {
            const all = formatAllColorFormats(c.input);
            assertEqual(all.hex, c.hex);
            assertEqual(all.rgb, c.rgb);
            assertEqual(all.hsl, c.hsl);
            assertEqual(typeof all.rgba, 'string');
            assertEqual(typeof all.hsla, 'string');

            // Round-trip from each formatted output back to HEX/RGB/HSL
            assertEqual(convertCssColor(all.hex, 'rgb').value, c.rgb);
            assertEqual(convertCssColor(all.rgb, 'hex').value, c.hex);
            assertEqual(convertCssColor(all.rgb, 'hsl').value, c.hsl);
            assertEqual(convertCssColor(all.hsl, 'hsl').value, c.hsl);
        }
    });

    test('preserves translucent alpha and clamps out-of-range alpha values cleanly', () => {
        assertDeepEqual(formatAllColorFormats('rgba(255, 0, 0, 0.5)'), {
            hex: '#ff000080',
            rgb: 'rgba(255, 0, 0, 0.5)',
            hsl: 'hsla(0, 100%, 50%, 0.5)',
            rgba: 'rgba(255, 0, 0, 0.5)',
            hsla: 'hsla(0, 100%, 50%, 0.5)',
        });

        assertDeepEqual(formatAllColorFormats('rgba(255, 0, 0, 0)'), {
            hex: '#ff000000',
            rgb: 'rgba(255, 0, 0, 0)',
            hsl: 'hsla(0, 100%, 50%, 0)',
            rgba: 'rgba(255, 0, 0, 0)',
            hsla: 'hsla(0, 100%, 50%, 0)',
        });

        // Alpha clamping below 0 and above 1 (and percentages > 100% or < 0%)
        assertDeepEqual(formatAllColorFormats('rgba(0, 255, 0, -0.4)'), {
            hex: '#00ff0000',
            rgb: 'rgba(0, 255, 0, 0)',
            hsl: 'hsla(120, 100%, 50%, 0)',
            rgba: 'rgba(0, 255, 0, 0)',
            hsla: 'hsla(120, 100%, 50%, 0)',
        });
        assertDeepEqual(formatAllColorFormats('rgba(0, 255, 0, 1.8)'), {
            hex: '#00ff00',
            rgb: 'rgb(0, 255, 0)',
            hsl: 'hsl(120, 100%, 50%)',
            rgba: 'rgba(0, 255, 0, 1)',
            hsla: 'hsla(120, 100%, 50%, 1)',
        });
        assertDeepEqual(formatAllColorFormats('hsla(240, 100%, 50%, 150%)'), {
            hex: '#0000ff',
            rgb: 'rgb(0, 0, 255)',
            hsl: 'hsl(240, 100%, 50%)',
            rgba: 'rgba(0, 0, 255, 1)',
            hsla: 'hsla(240, 100%, 50%, 1)',
        });
        assertDeepEqual(formatAllColorFormats('hsla(240, 100%, 50%, -25%)'), {
            hex: '#0000ff00',
            rgb: 'rgba(0, 0, 255, 0)',
            hsl: 'hsla(240, 100%, 50%, 0)',
            rgba: 'rgba(0, 0, 255, 0)',
            hsla: 'hsla(240, 100%, 50%, 0)',
        });

        // Direct formatter clamping safety
        assertEqual(formatColorHex({r: 300, g: -5, b: 128, a: 1}), '#ff0080');
        assertEqual(formatColorRgb({r: 255, g: 0, b: 0, a: 0.25}), 'rgba(255, 0, 0, 0.25)');
        assertEqual(formatColorHsl({r: 255, g: 0, b: 0, a: 0.25}), 'hsla(0, 100%, 50%, 0.25)');
    });

    test('rejects invalid color strings and unknown format IDs cleanly', () => {
        const invalidInputs = [
            null,
            undefined,
            '',
            '   ',
            42,
            '#12',
            '#12345',
            '#1234567',
            '#123456789',
            '#ggg',
            '78aeed',
            'rgb(256, 0, 0)',
            'rgb(-1, 0, 0)',
            'rgb(101%, 0%, 0%)',
            'rgb(10, 20)',
            'rgb(10, 20, 30, 1, 2)',
            'rgb(10, 20, 30, )',
            'rgb(10 20, 30)',
            'rgb(10, 20, 30, nope)',
            'hsl(361, 50%, 50%)',
            'hsl(-10, 50%, 50%)',
            'hsl(120, 50, 50)',
            'hsl(120, 101%, 50%)',
            'hsl(120, 50%, 105%)',
            'not-a-color',
            `#${'f'.repeat(200)}`,
        ];

        for (const bad of invalidInputs) {
            assertEqual(parseCssColor(bad), null, `Expected null for invalid input: ${String(bad)}`);
            assertEqual(formatAllColorFormats(bad), null);
            const res = convertCssColor(bad, 'hex');
            assertEqual(res.ok, false);
            assertEqual(res.reason, 'invalid-color');
        }

        assertDeepEqual(convertCssColor('#78aeed', 'cmyk'), {
            ok: false,
            format: null,
            value: '',
            reason: 'unknown-format',
        });
        assertDeepEqual(convertCssColor('#78aeed', null), {
            ok: false,
            format: null,
            value: '',
            reason: 'unknown-format',
        });
    });

    test('COLOR_COPY_ACTIONS metadata and clipPaletteView/clipController/extension/stylesheet color quick action contracts', async () => {
        assertEqual(COLOR_COPY_ACTIONS.length, 5);
        assertDeepEqual(
            COLOR_COPY_ACTIONS.map(a => ({id: a.id, label: a.label})),
            [
                {id: 'hex', label: 'Copy HEX'},
                {id: 'rgb', label: 'Copy RGB'},
                {id: 'hsl', label: 'Copy HSL'},
                {id: 'rgba', label: 'Copy RGBA'},
                {id: 'hsla', label: 'Copy HSLA'},
            ]
        );
        for (const action of COLOR_COPY_ACTIONS)
            assert(typeof action.accessibleName === 'string' && action.accessibleName.length > 0);

        const [viewSrc, ctrlSrc, extSrc, cssSrc, logicFiles] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/extension.js'),
            readTextFile('extensions/clip/stylesheet.css'),
            listDirectory('extensions/clip/logic'),
        ]);

        assert(
            viewSrc.includes("from '../logic/colorFormatLogic.js'") &&
            viewSrc.includes('getContextualColorCopyActions(') &&
            viewSrc.includes('convertCssColor(') &&
            viewSrc.includes('this._detailColorActionBar') &&
            viewSrc.includes('_copyColorFormat(') &&
            viewSrc.includes('this._detailColorActionBar = null;') &&
            viewSrc.includes('this._colorActionButtons = [];') &&
            viewSrc.includes('nomon-clip-detail-feedback-success'),
            'clipPaletteView must build, wire via ResourceTracker scope, show feedback for, and clean up the color quick action bar'
        );

        assert(
            ctrlSrc.includes('onCopyText:'),
            'clipController must forward onCopyText without closing the palette'
        );
        assert(
            extSrc.includes('onCopyText:') && extSrc.includes('monitor.restoreToClipboard('),
            'extension.js must wire onCopyText via monitor.restoreToClipboard'
        );

        assert(
            cssSrc.includes('.nomon-clip-color-action-bar') &&
            cssSrc.includes('.nomon-clip-color-action-btn') &&
            cssSrc.includes('.nomon-clip-detail-feedback-success'),
            'stylesheet.css must define .nomon-clip- scoped color action bar, button, and success feedback styles'
        );

        // Verify URL quick actions were NOT added (scope isolation)
        assert(!logicFiles.includes('urlActionLogic.js'), 'urlActionLogic.js must not exist');
        assert(!viewSrc.includes('launch_default_for_uri'), 'clipPaletteView must not launch URIs');
    });
});

describe('Nomon Clip - Pre-Generated Thumbnails, Deferred Hydration & Keyed Row Reconciliation', () => {
    function createTestPngBytes(width, height) {
        const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, width, height);
        pixbuf.fill(0x3366ccff);
        const [ok, buf] = pixbuf.save_to_bufferv('png', [], []);
        assertEqual(ok, true, 'Test PNG encoding must succeed');
        return new GLib.Bytes(buf);
    }

    function removeRecursiveSync(dirPath) {
        const file = Gio.File.new_for_path(dirPath);
        try {
            const info = file.query_info(
                'standard::type,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
                const enumerator = file.enumerate_children(
                    'standard::name',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null
                );
                let child;
                while ((child = enumerator.next_file(null)) !== null)
                    removeRecursiveSync(GLib.build_filenamev([dirPath, child.get_name()]));
                enumerator.close(null);
            }
            file.delete(null);
        } catch {
            // Ignore missing entries
        }
    }

    test('resolveThumbnailPath and resolveItemPreviewModel prefer thumbnail paths and sanitize file:// URIs', () => {
        assertEqual(THUMBNAIL_MAX_SIZE, 68);
        assertEqual(isValidImageFilename('abc123.png'), true);
        assertEqual(isValidImageFilename('../evil.png'), false);
        assertEqual(isValidImageFilename('sub/a.png'), false);
        assertEqual(isValidImageFilename('a\\b.png'), false);
        assertEqual(isValidImageFilename('a\0b.png'), false);
        assertEqual(isValidImageFilename(''), false);

        const resolved = resolveThumbnailPath('shot.png', {
            resolveThumbPath: f => `/home/user/.local/share/nomon-clip/thumbs/${f}`,
            resolveImagePath: f => `/home/user/.local/share/nomon-clip/images/${f}`,
        });
        assertDeepEqual(resolved, {
            path: '/home/user/.local/share/nomon-clip/thumbs/shot.png',
            thumbPath: '/home/user/.local/share/nomon-clip/thumbs/shot.png',
            fullPath: '/home/user/.local/share/nomon-clip/images/shot.png',
            isThumbnail: true,
        });

        const fallback = resolveThumbnailPath('shot.png', {
            resolveThumbPath: () => null,
            resolveImagePath: f => `/home/user/.local/share/nomon-clip/images/${f}`,
        });
        assertEqual(fallback.path, '/home/user/.local/share/nomon-clip/images/shot.png');
        assertEqual(fallback.isThumbnail, false);

        const invalid = resolveThumbnailPath('../escape.png', {
            resolveThumbPath: f => `/tmp/thumbs/${f}`,
        });
        assertEqual(invalid.path, null);
        assertEqual(invalid.isThumbnail, false);

        const preview = resolveItemPreviewModel(
            {kind: 'image', imageFile: 'clip (1).png'},
            {
                resolveThumbPath: f => `/tmp/nomon-clip/thumbs/${f}`,
                resolveImagePath: f => `/tmp/nomon-clip/images/${f}`,
                pathToFileUri: p => `file://${encodeURI(p)}`,
            }
        );
        assertEqual(preview.type, 'image');
        assertEqual(preview.isThumbnail, true);
        assertEqual(preview.imagePath, '/tmp/nomon-clip/thumbs/clip (1).png');
        assertEqual(
            preview.style,
            'background-image: url("file:///tmp/nomon-clip/thumbs/clip%20%281%29.png");'
        );
    });

    test('ClipStorageService generates 68x68 PNG thumbnails with 0700/0600 permissions, lazy legacy generation, and orphan cleanup', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-clip-thumbs-XXXXXX');
        try {
            const storage = new ClipStorageService({baseDir: tmpRoot});
            const largePng = createTestPngBytes(320, 160);

            // 1. Capture-time saveImageBytes + saveThumbnailFromBytes
            const savedName = await storage.saveImageBytes('hero.png', largePng);
            assertEqual(savedName, 'hero.png');
            const thumbPath = await storage.saveThumbnailFromBytes('hero.png', largePng);
            assertEqual(thumbPath, storage.getThumbPath('hero.png'));

            // Verify 0700 dir and 0600 file permissions
            const thumbsDirInfo = Gio.File.new_for_path(storage.thumbsDir).query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(thumbsDirInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700,
                'thumbs/ directory must have 0700 permissions');

            const thumbFileInfo = Gio.File.new_for_path(thumbPath).query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(thumbFileInfo.get_attribute_uint32('unix::mode') & 0o777, 0o600,
                'thumbnail PNG file must have 0600 permissions');

            // Verify thumbnail dimensions are <= 68x68 with preserved aspect ratio (320x160 -> 68x34)
            const thumbPixbuf = GdkPixbuf.Pixbuf.new_from_file(thumbPath);
            assert(thumbPixbuf.get_width() <= 68 && thumbPixbuf.get_height() <= 68,
                'Thumbnail dimensions must be at most 68x68px');
            assertEqual(thumbPixbuf.get_width(), 68);
            assertEqual(thumbPixbuf.get_height(), 34);

            // Verify full-resolution original in images/ is untouched
            const origPixbuf = GdkPixbuf.Pixbuf.new_from_file(storage.getImagePath('hero.png'));
            assertEqual(origPixbuf.get_width(), 320);
            assertEqual(origPixbuf.get_height(), 160);

            // 2. Lazy on-demand ensureThumbnail for legacy entry missing thumbs/<hash>.png
            const legacyPng = createTestPngBytes(120, 240);
            await storage.saveImageBytes('legacy.png', legacyPng);
            assertEqual(GLib.file_test(storage.getThumbPath('legacy.png'), GLib.FileTest.EXISTS), false);

            const [ensuredA, ensuredB] = await Promise.all([
                storage.ensureThumbnail('legacy.png'),
                storage.ensureThumbnail('legacy.png'),
            ]);
            assertEqual(ensuredA, storage.getThumbPath('legacy.png'));
            assertEqual(ensuredB, storage.getThumbPath('legacy.png'));
            const legacyThumb = GdkPixbuf.Pixbuf.new_from_file(ensuredA);
            assertEqual(legacyThumb.get_width(), 34);
            assertEqual(legacyThumb.get_height(), 68);

            // 3. Safe null fallback on corrupt PNG and missing file
            await storage.saveImageBytes('corrupt.png', new GLib.Bytes(new Uint8Array([1, 2, 3, 4])));
            assertEqual(await storage.ensureThumbnail('corrupt.png'), null);
            assertEqual(await storage.ensureThumbnail('does-not-exist.png'), null);

            // 4. deleteImages removes both images/ and thumbs/ files
            const deleted = await storage.deleteImages(['hero.png']);
            assertDeepEqual(deleted, ['hero.png']);
            assertEqual(GLib.file_test(storage.getImagePath('hero.png'), GLib.FileTest.EXISTS), false);
            assertEqual(GLib.file_test(storage.getThumbPath('hero.png'), GLib.FileTest.EXISTS), false);

            // 5. cleanupOrphanImages removes orphans in both images/ and thumbs/ (including thumbs-only orphans)
            await storage.saveThumbnailFromBytes('orphan-thumb-only.png', legacyPng);
            const activeItems = [{id: '1', kind: 'image', imageFile: 'legacy.png'}];
            const cleaned = await storage.cleanupOrphanImages(activeItems);
            assert(cleaned.includes('corrupt.png'), 'cleanupOrphanImages must remove orphan in images/');
            assert(cleaned.includes('orphan-thumb-only.png'), 'cleanupOrphanImages must remove orphan in thumbs/');
            assertEqual(GLib.file_test(storage.getImagePath('legacy.png'), GLib.FileTest.EXISTS), true);
            assertEqual(GLib.file_test(storage.getThumbPath('legacy.png'), GLib.FileTest.EXISTS), true);
            assertEqual(GLib.file_test(storage.getThumbPath('orphan-thumb-only.png'), GLib.FileTest.EXISTS), false);

            // 6. Symlinked thumbs/ directory is refused cleanly
            const symlinkRoot = GLib.build_filenamev([tmpRoot, 'symlink-thumbs-test']);
            const victimDir = GLib.build_filenamev([tmpRoot, 'victim-thumbs']);
            GLib.mkdir_with_parents(symlinkRoot, 0o700);
            GLib.mkdir_with_parents(victimDir, 0o700);
            Gio.File.new_for_path(GLib.build_filenamev([symlinkRoot, 'thumbs']))
                .make_symbolic_link(victimDir, null);
            const symlinkStorage = new ClipStorageService({baseDir: symlinkRoot});
            let rejected = false;
            try {
                await symlinkStorage.saveThumbnailFromBytes('x.png', legacyPng);
            } catch {
                rejected = true;
            }
            assertEqual(rejected, true, 'saveThumbnailFromBytes must refuse symlinked thumbs/ directory');
            assertEqual(GLib.file_test(GLib.build_filenamev([victimDir, 'x.png']), GLib.FileTest.EXISTS), false);
        } finally {
            removeRecursiveSync(tmpRoot);
        }
    });

    test('rowReconciler reuses unchanged rows, tracks moves/updates/removals, and resets scroll only on tab or query change', () => {
        const itemA = {id: 'a', kind: 'image', preview: 'Image 1', imageFile: 'a.png', pinned: false, byteSize: 2048};
        const itemB = {id: 'b', kind: 'text', preview: 'Hello', pinned: false, byteSize: 5};
        const itemC = {id: 'c', kind: 'url', preview: 'https://gnome.org', host: 'gnome.org', pinned: false, byteSize: 17};

        // Initial render creates all 3 rows
        const initialPlan = computeRowReconciliationPlan([], [itemA, itemB, itemC]);
        assertDeepEqual(initialPlan.removedIds, []);
        assertDeepEqual(initialPlan.operations.map(op => op.action), ['create', 'create', 'create']);

        const mountedRows = initialPlan.operations.map(op => ({
            id: op.id,
            kind: op.item.kind,
            signature: op.signature,
        }));

        // Pinning itemC moves it to index 0; itemA and itemB are reused (not recreated!)
        const pinnedC = {...itemC, pinned: true};
        const pinPlan = computeRowReconciliationPlan(mountedRows, [pinnedC, itemA, itemB]);
        assertDeepEqual(pinPlan.removedIds, []);
        assertDeepEqual(pinPlan.operations.map(op => ({id: op.id, action: op.action, moved: op.moved})), [
            {id: 'c', action: 'reuse', moved: true},
            {id: 'a', action: 'reuse', moved: true},
            {id: 'b', action: 'reuse', moved: true},
        ]);
        assertEqual(pinPlan.operations[0].changed, true, 'Pinned item signature must change');

        // Deleting itemB removes only 'b' and reuses 'c' and 'a' without moving them
        const mountedAfterPin = pinPlan.operations.map(op => ({
            id: op.id,
            kind: op.item.kind,
            signature: op.signature,
        }));
        const deletePlan = computeRowReconciliationPlan(mountedAfterPin, [pinnedC, itemA]);
        assertDeepEqual(deletePlan.removedIds, ['b']);
        assertDeepEqual(deletePlan.operations.map(op => ({
            id: op.id,
            action: op.action,
            changed: op.changed,
            moved: op.moved,
        })), [
            {id: 'c', action: 'reuse', changed: false, moved: false},
            {id: 'a', action: 'reuse', changed: false, moved: false},
        ]);

        // Kind change (e.g. text edited into color) triggers recreate for that row only
        const kindChangePlan = computeRowReconciliationPlan(
            [{id: 'b', kind: 'text', signature: computeRowSignature(itemB, 0)}],
            [{...itemB, kind: 'color', colorValue: '#ff0000'}]
        );
        assertEqual(kindChangePlan.operations[0].action, 'create');
        assertEqual(kindChangePlan.operations[0].kindChanged, true);

        // Scroll reset rules
        assertEqual(shouldResetScrollPosition(null, {query: '', tab: 'all'}), true);
        assertEqual(shouldResetScrollPosition({query: '', tab: 'all'}, {query: '', tab: 'all'}), false);
        assertEqual(shouldResetScrollPosition({query: 'foo', tab: 'all'}, {query: 'foo', tab: 'all'}), false);
        assertEqual(shouldResetScrollPosition({query: '', tab: 'all'}, {query: 'a', tab: 'all'}), true);
        assertEqual(shouldResetScrollPosition({query: '', tab: 'all'}, {query: '', tab: 'pinned'}), true);
    });

    test('animatePopupOpen defers onComplete until transition ends when animations are enabled and fires immediately when disabled', () => {
        // 1. Animations enabled: onComplete is passed to actor.ease and NOT invoked synchronously
        let easeOptions = null;
        let completedCount = 0;
        const animatedActor = {
            opacity: 0,
            remove_all_transitions() {},
            show() {},
            set_scale() {},
            ease(opts) {
                easeOptions = opts;
            },
        };
        const enabledSt = {Settings: {get: () => ({enable_animations: true})}};
        animatePopupOpen(animatedActor, {
            St: enabledSt,
            duration: 180,
            onComplete: () => {
                completedCount++;
            },
        });
        assertEqual(completedCount, 0, 'onComplete must not run before ease transition completes');
        assertEqual(typeof easeOptions?.onComplete, 'function', 'actor.ease must receive onComplete callback');
        easeOptions.onComplete();
        assertEqual(completedCount, 1, 'onComplete must run once ease transition finishes');

        // 2. Animations disabled: onComplete fires immediately so hydration starts on first idle cycle
        let disabledCompleted = 0;
        const staticActor = {
            opacity: 0,
            remove_all_transitions() {},
            show() {},
            set_scale() {},
            ease() {
                throw new Error('ease should not be called when animations are disabled');
            },
        };
        const disabledSt = {Settings: {get: () => ({enable_animations: false})}};
        animatePopupOpen(staticActor, {
            St: disabledSt,
            duration: 180,
            onComplete: () => {
                disabledCompleted++;
            },
        });
        assertEqual(disabledCompleted, 1, 'onComplete must fire immediately when animations are disabled');
    });

    test('ClipPaletteView, ClipController, extension.js, and ClipboardMonitorService uphold thumbnail and keyed reconciliation contracts', async () => {
        const [viewSrc, ctrlSrc, extSrc, monitorSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/extension.js'),
            readTextFile('extensions/clip/services/clipboardMonitorService.js'),
        ]);

        // Deferred hydration guarded by _openTransitionActive and animatePopupOpen onComplete
        assert(
            viewSrc.includes('this._openTransitionActive = true;') &&
            viewSrc.includes('onComplete: () => {') &&
            viewSrc.includes('if (this._openTransitionActive || this._thumbHydrationScheduled'),
            'ClipPaletteView must defer thumbnail hydration until animatePopupOpen completes'
        );

        // Keyed reconciliation with per-row ResourceTracker child scopes and scroll preservation
        assert(
            viewSrc.includes('computeRowReconciliationPlan(') &&
            viewSrc.includes('shouldResetScrollPosition(') &&
            viewSrc.includes('this._ensureRowScope().createScope()') &&
            viewSrc.includes('rowScope.createCancellable()') &&
            viewSrc.includes('set_child_at_index(') &&
            !viewSrc.includes('this._listBox.destroy_all_children()'),
            'ClipPaletteView must use keyed in-place reconciliation instead of destroy_all_children()'
        );

        // Strict architectural boundary: callbacks injected from extension.js -> ClipController -> ClipPaletteView
        assert(
            extSrc.includes('resolveThumbPath: imageFile => storage.getThumbPath(imageFile)') &&
            extSrc.includes('ensureThumbnail: (imageFile, cancellable) => storage.ensureThumbnail('),
            'extension.js must inject resolveThumbPath and ensureThumbnail into ClipController'
        );
        assert(
            ctrlSrc.includes('resolveThumbPath:') && ctrlSrc.includes('ensureThumbnail:'),
            'ClipController must forward resolveThumbPath and ensureThumbnail to ClipPaletteView'
        );

        // Capture-time thumbnail generation respects persist-history and incognito-mode
        assert(
            monitorSrc.includes('if (persistHistory && !incognito)') &&
            monitorSrc.includes('saveThumbnailFromBytes'),
            'ClipboardMonitorService must generate thumbnails only when persist-history is enabled and incognito is off'
        );
    });
});

describe('Nomon Clip - Unified Keyboard Focus Cycle & Synchronous Search Flush', () => {
    test('resolveNextPaletteFocusTarget cycles forward and backward across top-bar controls, tabs, and row actions', () => {
        assertDeepEqual(PALETTE_FOCUS_TARGETS, ['search', 'incognito', 'clear', 'tab', 'rowActions']);

        // Forward cycle with focusable row actions
        const forwardWithActions = [];
        let cursor = 'search';
        for (let i = 0; i < 5; i++) {
            cursor = resolveNextPaletteFocusTarget(cursor, 'forward', {hasRowActions: true});
            forwardWithActions.push(cursor);
        }
        assertDeepEqual(forwardWithActions, ['incognito', 'clear', 'tab', 'rowActions', 'search']);

        // Exact reverse (Shift+Tab) with focusable row actions
        const backwardWithActions = [];
        cursor = 'search';
        for (let i = 0; i < 5; i++) {
            cursor = resolveNextPaletteFocusTarget(cursor, 'backward', {hasRowActions: true});
            backwardWithActions.push(cursor);
        }
        assertDeepEqual(backwardWithActions, ['rowActions', 'tab', 'clear', 'incognito', 'search']);

        // Forward cycle when list is empty or selected row has no focusable actions
        const forwardNoActions = [];
        cursor = 'search';
        for (let i = 0; i < 4; i++) {
            cursor = resolveNextPaletteFocusTarget(cursor, 'forward', {hasRowActions: false});
            forwardNoActions.push(cursor);
        }
        assertDeepEqual(forwardNoActions, ['incognito', 'clear', 'tab', 'search']);

        // Exact reverse (Shift+Tab) when list is empty or selected row has no focusable actions
        const backwardNoActions = [];
        cursor = 'search';
        for (let i = 0; i < 4; i++) {
            cursor = resolveNextPaletteFocusTarget(cursor, 'backward', {hasRowActions: false});
            backwardNoActions.push(cursor);
        }
        assertDeepEqual(backwardNoActions, ['tab', 'clear', 'incognito', 'search']);

        // Leaving rowActions after list becomes empty or actions disappear
        assertEqual(resolveNextPaletteFocusTarget('rowActions', 'forward', {hasRowActions: false}), 'search');
        assertEqual(resolveNextPaletteFocusTarget('rowActions', 'backward', {hasRowActions: false}), 'tab');

        // Unknown or null targets safely recover to search
        assertEqual(resolveNextPaletteFocusTarget('unknown', 'forward', {hasRowActions: true}), 'search');
        assertEqual(resolveNextPaletteFocusTarget(null, 'backward', {hasRowActions: false}), 'search');
    });

    test('resolveRowActionFocusStep navigates within selected row actions and exits cleanly to search or tab', () => {
        // Multi-button row forward
        assertDeepEqual(resolveRowActionFocusStep(0, 3, 'forward'), {target: 'rowAction', index: 1});
        assertDeepEqual(resolveRowActionFocusStep(1, 3, 'forward'), {target: 'rowAction', index: 2});
        assertDeepEqual(resolveRowActionFocusStep(2, 3, 'forward'), {target: 'search', index: -1});

        // Multi-button row backward
        assertDeepEqual(resolveRowActionFocusStep(2, 3, 'backward'), {target: 'rowAction', index: 1});
        assertDeepEqual(resolveRowActionFocusStep(1, 3, 'backward'), {target: 'rowAction', index: 0});
        assertDeepEqual(resolveRowActionFocusStep(0, 3, 'backward'), {target: 'tab', index: -1});

        // Single-button row
        assertDeepEqual(resolveRowActionFocusStep(0, 1, 'forward'), {target: 'search', index: -1});
        assertDeepEqual(resolveRowActionFocusStep(0, 1, 'backward'), {target: 'tab', index: -1});

        // Empty or invalid action count/index
        assertDeepEqual(resolveRowActionFocusStep(0, 0, 'forward'), {target: 'search', index: -1});
        assertDeepEqual(resolveRowActionFocusStep(0, 0, 'backward'), {target: 'tab', index: -1});
        assertDeepEqual(resolveRowActionFocusStep(-1, 3, 'forward'), {target: 'search', index: -1});
        assertDeepEqual(resolveRowActionFocusStep(5, 3, 'backward'), {target: 'tab', index: -1});
    });

    test('flushPendingSearchQuery cancels pending debounce and updates filtered items synchronously before shortcuts', () => {
        const allItems = [
            {id: 'stale-first', kind: 'text', text: 'Alpha notes', preview: 'Alpha notes', pinned: false},
            {id: 'fresh-match', kind: 'text', text: 'Vienna train ticket', preview: 'Vienna train ticket', pinned: false},
        ];
        const searchCache = new ClipSearchCache();
        let visibleItems = searchCache.filter(allItems, {query: '', tab: 'all'});
        let selectedIndex = 0;
        let queryText = '';
        let pendingTimerId = 0;
        let cancelCount = 0;
        let queryCallbackCount = 0;

        const scheduleSearch = text => {
            queryText = text;
            pendingTimerId = 101;
        };
        const applyQuery = query => {
            queryCallbackCount++;
            visibleItems = searchCache.filter(allItems, {query, tab: 'all'});
            selectedIndex = Math.min(selectedIndex, Math.max(0, visibleItems.length - 1));
        };

        // 1. User types "Vienna" (50 ms debounce pending); before timer fires, Enter/Ctrl+P/etc. runs
        scheduleSearch('Vienna');
        assertEqual(visibleItems[selectedIndex].id, 'stale-first', 'Before flush, list still holds stale item');

        const flushed = flushPendingSearchQuery({
            isPending: Boolean(pendingTimerId),
            cancel: () => {
                cancelCount++;
                pendingTimerId = 0;
            },
            isActive: () => true,
            getQuery: () => queryText,
            onQueryChanged: applyQuery,
        });

        assertEqual(flushed, true, 'Pending search must flush synchronously');
        assertEqual(pendingTimerId, 0, 'Pending debounce timer must be cleared');
        assertEqual(cancelCount, 1, 'Cancel callback must run exactly once');
        assertEqual(queryCallbackCount, 1, 'onQueryChanged must run synchronously once');
        assertEqual(visibleItems.length, 1);
        assertEqual(visibleItems[selectedIndex].id, 'fresh-match', 'Shortcut must target the freshly filtered item');

        // 2. Subsequent flush when nothing is pending is a no-op
        const secondFlush = flushPendingSearchQuery({
            isPending: Boolean(pendingTimerId),
            cancel: () => {
                cancelCount++;
            },
            isActive: () => true,
            getQuery: () => queryText,
            onQueryChanged: applyQuery,
        });
        assertEqual(secondFlush, false);
        assertEqual(cancelCount, 1);
        assertEqual(queryCallbackCount, 1);

        // 3. Pending query matches zero items -> fresh list is empty so shortcut acts on nothing
        scheduleSearch('no-matching-clip');
        const emptyFlushed = flushPendingSearchQuery({
            isPending: Boolean(pendingTimerId),
            cancel: () => {
                cancelCount++;
                pendingTimerId = 0;
            },
            isActive: () => true,
            getQuery: () => queryText,
            onQueryChanged: applyQuery,
        });
        assertEqual(emptyFlushed, true);
        assertEqual(visibleItems.length, 0, 'Fresh filtered list must be empty');
        assertEqual(visibleItems[selectedIndex], undefined, 'Shortcut must not target any stale item');

        // 4. Inactive/disposed view cancels timer without invoking onQueryChanged
        scheduleSearch('Alpha');
        const inactiveFlush = flushPendingSearchQuery({
            isPending: Boolean(pendingTimerId),
            cancel: () => {
                cancelCount++;
                pendingTimerId = 0;
            },
            isActive: () => false,
            getQuery: () => queryText,
            onQueryChanged: applyQuery,
        });
        assertEqual(inactiveFlush, false);
        assertEqual(pendingTimerId, 0);
        assertEqual(queryCallbackCount, 2, 'Inactive view must not invoke onQueryChanged');
    });

    test('ClipPaletteView wires top-bar focus cycle and flushes pending search before all item shortcuts', async () => {
        const [viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/stylesheet.css'),
        ]);

        // Both top-bar icon buttons must be focusable and use the existing focus ring style
        const incognitoIdx = viewSrc.indexOf('this._incognitoBtn = new St.Button({');
        const clearIdx = viewSrc.indexOf('this._clearBtn = new St.Button({');
        assert(incognitoIdx !== -1 && clearIdx !== -1, 'Top-bar buttons must exist in ClipPaletteView');
        const incognitoBlock = viewSrc.slice(incognitoIdx, incognitoIdx + 320);
        const clearBlock = viewSrc.slice(clearIdx, clearIdx + 320);
        assert(incognitoBlock.includes('can_focus: true'), '_incognitoBtn must set can_focus: true');
        assert(clearBlock.includes('can_focus: true'), '_clearBtn must set can_focus: true');
        assert(cssSrc.includes('.nomon-clip-icon-btn:focus'), 'stylesheet.css must define .nomon-clip-icon-btn:focus');

        // Top-bar buttons and row actions must wire key-press-event and use paletteFocusLogic helpers
        assert(
            viewSrc.includes("from '../logic/paletteFocusLogic.js'") &&
            viewSrc.includes('resolveNextPaletteFocusTarget(') &&
            viewSrc.includes('resolveRowActionFocusStep(') &&
            viewSrc.includes("this._onHeaderButtonKeyPress('incognito', event)") &&
            viewSrc.includes("this._onHeaderButtonKeyPress('clear', event)") &&
            viewSrc.includes('this._onRowActionKeyPress(entry, btn, event)'),
            'ClipPaletteView must wire top-bar and row-action focus cycle via paletteFocusLogic'
        );

        // 50 ms search debounce preserved and flushed synchronously before all 9 item-targeting shortcut branches
        assert(viewSrc.includes('const SEARCH_DEBOUNCE_MS = 50;'), '50 ms search debounce must be preserved');
        assert(viewSrc.includes('flushPendingSearchQuery({'), '_flushPendingSearch must delegate to flushPendingSearchQuery');

        const onKeyPressStart = viewSrc.indexOf('_onKeyPress(event) {');
        const onKeyPressEnd = viewSrc.indexOf('_destroy() {', onKeyPressStart);
        assert(onKeyPressStart !== -1 && onKeyPressEnd !== -1, '_onKeyPress method must exist');
        const onKeyPressSrc = viewSrc.slice(onKeyPressStart, onKeyPressEnd);
        const flushCalls = onKeyPressSrc.match(/this\._flushPendingSearch\(\);/g) ?? [];
        assertEqual(flushCalls.length, 9, '_onKeyPress must flush pending search before all 9 item-targeting shortcut branches');

        // Inline edit mode guard must remain before all item shortcuts and search flushes
        const editGuardIdx = onKeyPressSrc.indexOf("if (this._panelMode === 'edit')");
        const firstFlushIdx = onKeyPressSrc.indexOf('this._flushPendingSearch();');
        assert(editGuardIdx !== -1 && firstFlushIdx !== -1 && editGuardIdx < firstFlushIdx,
            'Inline edit mode guard must precede all item shortcuts and search flushes');
    });
});

describe('Nomon Clip - Layout-Aware Virtual Paste & Multi-MIME Images', () => {
    const KEY_STATES = {RELEASED: 0, PRESSED: 1};
    const KEYVAL_V = 0x0076;

    function createManualTracker() {
        let nextId = 1;
        const timers = new Map();
        const cleanups = [];
        let disposed = false;

        return {
            get disposed() {
                return disposed;
            },
            timeout(_ms, cb) {
                if (disposed)
                    return 0;
                const id = nextId++;
                timers.set(id, cb);
                return id;
            },
            removeSource(id) {
                return timers.delete(id);
            },
            addCleanup(fn) {
                if (disposed) {
                    fn();
                    return;
                }
                cleanups.push(fn);
            },
            flushTimers() {
                const entries = Array.from(timers.entries());
                timers.clear();
                for (const [, cb] of entries) {
                    if (!disposed)
                        cb();
                }
            },
            dispose() {
                if (disposed)
                    return;
                disposed = true;
                timers.clear();
                for (let i = cleanups.length - 1; i >= 0; i--)
                    cleanups[i]();
                cleanups.length = 0;
            },
        };
    }

    function createMockDevice({withKeyval = true} = {}) {
        const keyCalls = [];
        const keyvalCalls = [];
        const device = {
            get keyCalls() {
                return keyCalls;
            },
            get keyvalCalls() {
                return keyvalCalls;
            },
            notify_key(timeUs, keycode, state) {
                keyCalls.push({timeUs, keycode, state});
            },
            run_dispose() {},
        };
        if (withKeyval) {
            device.notify_keyval = (timeUs, keyval, state) => {
                keyvalCalls.push({timeUs, keyval, state});
            };
        }
        return device;
    }

    test('isNonQwertyLatinLayout classifies non-QWERTY Latin layouts while preserving physical keycodes for QWERTY and non-Latin scripts', () => {
        // Non-QWERTY Latin layouts that relocate 'v'
        for (const id of [
            'tr+f',
            'TR+F',
            'tr+f_alt',
            'us+dvorak',
            'us+dvorak-intl',
            'us+dvp',
            'gb+dvorak',
            'us+workman',
            'us+workman-intl',
            'fr+bepo',
            'fr+bepo_latin9',
            'de+neo',
            'de+neo_base',
            'dvorak',
            'workman',
            'bepo',
            'neo',
        ]) {
            assertEqual(isNonQwertyLatinLayout(id), true, `Expected ${id} to be classified as non-QWERTY Latin`);
        }

        // QWERTY / QWERTZ / AZERTY / Colemak / Cyrillic / Greek / Arabic / unknown
        for (const id of [
            'us',
            'us+intl',
            'us+colemak',
            'tr',
            'tr+q',
            'de',
            'de+neo_qwerty',
            'fr',
            'gb',
            'ru',
            'ru+phonetic',
            'ua',
            'bg',
            'gr',
            'ara',
            'il',
            'unknown',
            '',
            '   ',
            null,
            undefined,
        ]) {
            assertEqual(isNonQwertyLatinLayout(id), false, `Expected ${String(id)} to keep physical EVDEV_KEY_V`);
        }
    });

    test('buildPasteKeySequence emits keyval for v only when useKeyval and valid keyvalV are set', () => {
        const keyvalSeq = buildPasteKeySequence(100000, {
            useShift: true,
            useKeyval: true,
            keyvalV: KEYVAL_V,
        });
        assertDeepEqual(keyvalSeq, [
            {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, pressed: true},
            {timeUs: 105000, keycode: EVDEV_KEY_LEFTSHIFT, pressed: true},
            {timeUs: 110000, keyval: KEYVAL_V, pressed: true},
            {timeUs: 115000, keyval: KEYVAL_V, pressed: false},
            {timeUs: 120000, keycode: EVDEV_KEY_LEFTSHIFT, pressed: false},
            {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, pressed: false},
        ]);

        // Missing or invalid keyvalV falls back to physical EVDEV_KEY_V
        const fallbackSeq = buildPasteKeySequence(100000, {
            useShift: false,
            useKeyval: true,
            keyvalV: null,
        });
        assertDeepEqual(fallbackSeq, [
            {timeUs: 100000, keycode: EVDEV_KEY_LEFTCTRL, pressed: true},
            {timeUs: 110000, keycode: EVDEV_KEY_V, pressed: true},
            {timeUs: 115000, keycode: EVDEV_KEY_V, pressed: false},
            {timeUs: 125000, keycode: EVDEV_KEY_LEFTCTRL, pressed: false},
        ]);
    });

    test('VirtualPasteController adapts between notify_key and notify_keyval based on active XKB layout and falls back safely', () => {
        const tracker = createManualTracker();
        let activeLayout = 'us';
        let activeWmClass = 'org.gnome.TextEditor';
        let device = createMockDevice({withKeyval: true});

        const controller = new VirtualPasteController({
            tracker,
            getSeat: () => ({create_virtual_device: () => device}),
            getMonotonicTimeUs: () => 500000,
            getFocusWmClass: () => activeWmClass,
            getActiveXkbLayout: () => activeLayout,
            keyvalV: KEYVAL_V,
            isObjectDisposed: () => false,
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
        });

        // 1. QWERTY ('us') and Cyrillic ('ru') use physical EVDEV_KEY_V via notify_key
        for (const layout of ['us', 'ru', 'gr', 'ara']) {
            device.keyCalls.length = 0;
            device.keyvalCalls.length = 0;
            activeLayout = layout;
            controller.schedulePaste();
            tracker.flushTimers();

            assertEqual(device.keyvalCalls.length, 0, `${layout} must not invoke notify_keyval`);
            assertDeepEqual(device.keyCalls, [
                {timeUs: 500000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
                {timeUs: 510000, keycode: EVDEV_KEY_V, state: 1},
                {timeUs: 515000, keycode: EVDEV_KEY_V, state: 0},
                {timeUs: 525000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
            ]);
        }

        // 2. Non-QWERTY Latin layouts use notify_key for modifiers and notify_keyval for 'v'
        for (const layout of ['tr+f', 'us+dvorak', 'us+workman', 'fr+bepo', 'de+neo']) {
            device.keyCalls.length = 0;
            device.keyvalCalls.length = 0;
            activeLayout = layout;
            activeWmClass = 'org.gnome.TextEditor';
            controller.schedulePaste();
            tracker.flushTimers();

            assertDeepEqual(device.keyCalls, [
                {timeUs: 500000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
                {timeUs: 525000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
            ], `${layout} must keep notify_key for Ctrl`);
            assertDeepEqual(device.keyvalCalls, [
                {timeUs: 510000, keyval: KEYVAL_V, state: 1},
                {timeUs: 515000, keyval: KEYVAL_V, state: 0},
            ], `${layout} must send notify_keyval for v`);
        }

        // 3. Terminal window on Turkish F sends Ctrl+Shift via notify_key and v via notify_keyval
        device.keyCalls.length = 0;
        device.keyvalCalls.length = 0;
        activeLayout = 'tr+f';
        activeWmClass = 'Ptyxis';
        controller.schedulePaste();
        tracker.flushTimers();

        assertDeepEqual(device.keyCalls, [
            {timeUs: 500000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
            {timeUs: 505000, keycode: EVDEV_KEY_LEFTSHIFT, state: 1},
            {timeUs: 520000, keycode: EVDEV_KEY_LEFTSHIFT, state: 0},
            {timeUs: 525000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
        ]);
        assertDeepEqual(device.keyvalCalls, [
            {timeUs: 510000, keyval: KEYVAL_V, state: 1},
            {timeUs: 515000, keyval: KEYVAL_V, state: 0},
        ]);

        // 4. Fallback to EVDEV_KEY_V when device.notify_keyval is unavailable
        controller.releaseDevice();
        device = createMockDevice({withKeyval: false});
        activeWmClass = 'org.gnome.TextEditor';
        activeLayout = 'us+dvorak';
        controller.schedulePaste();
        tracker.flushTimers();

        assertDeepEqual(device.keyCalls, [
            {timeUs: 500000, keycode: EVDEV_KEY_LEFTCTRL, state: 1},
            {timeUs: 510000, keycode: EVDEV_KEY_V, state: 1},
            {timeUs: 515000, keycode: EVDEV_KEY_V, state: 0},
            {timeUs: 525000, keycode: EVDEV_KEY_LEFTCTRL, state: 0},
        ]);

        // 5. Fallback to EVDEV_KEY_V when getActiveXkbLayout throws
        const throwingTracker = createManualTracker();
        const throwingDevice = createMockDevice({withKeyval: true});
        const throwingController = new VirtualPasteController({
            tracker: throwingTracker,
            getSeat: () => ({create_virtual_device: () => throwingDevice}),
            getMonotonicTimeUs: () => 500000,
            getFocusWmClass: () => 'org.gnome.TextEditor',
            getActiveXkbLayout: () => {
                throw new Error('inputSourceManager unavailable');
            },
            keyvalV: KEYVAL_V,
            isObjectDisposed: () => false,
            keyDeviceType: 1,
            keyStates: KEY_STATES,
            isTerminalWmClass,
        });
        throwingController.schedulePaste();
        throwingTracker.flushTimers();
        assertEqual(throwingDevice.keyvalCalls.length, 0);
        assertEqual(throwingDevice.keyCalls.length, 4);

        tracker.dispose();
        throwingTracker.dispose();
    });

    test('clipStore image MIME helpers prioritize PNG > JPEG > WebP, map extensions, and round-trip history', () => {
        assertDeepEqual(SUPPORTED_IMAGE_MIME_TYPES, ['image/png', 'image/jpeg', 'image/webp']);
        assertEqual(DEFAULT_IMAGE_MIME, 'image/png');

        assertEqual(selectSupportedImageMime(['image/webp', 'image/jpeg', 'image/png']), 'image/png');
        assertEqual(selectSupportedImageMime(['image/webp', 'IMAGE/JPEG']), 'image/jpeg');
        assertEqual(selectSupportedImageMime(['text/plain', 'image/webp']), 'image/webp');
        assertEqual(selectSupportedImageMime(['text/plain', 'image/gif']), null);
        assertEqual(selectSupportedImageMime(null), null);

        assertEqual(getImageExtensionForMime('image/png'), '.png');
        assertEqual(getImageExtensionForMime('image/jpeg'), '.jpg');
        assertEqual(getImageExtensionForMime('image/webp'), '.webp');
        assertEqual(getImageExtensionForMime('image/unknown'), '.png');

        assertEqual(inferImageMimeFromFilename('abc.png'), 'image/png');
        assertEqual(inferImageMimeFromFilename('abc.jpg'), 'image/jpeg');
        assertEqual(inferImageMimeFromFilename('abc.JPEG'), 'image/jpeg');
        assertEqual(inferImageMimeFromFilename('abc.webp'), 'image/webp');
        assertEqual(inferImageMimeFromFilename('notes.txt'), null);

        assertEqual(resolveImageMime('image/webp', 'abc.png'), 'image/webp');
        assertEqual(resolveImageMime('invalid/type', 'abc.jpg'), 'image/jpeg');
        assertEqual(resolveImageMime(null, 'abc.jpeg'), 'image/jpeg');
        assertEqual(resolveImageMime(undefined, 'abc.webp'), 'image/webp');
        assertEqual(resolveImageMime(null, null), 'image/png');

        // deserializeHistory round-trips image/jpeg, image/webp, and legacy entries
        const raw = serializeHistory([
            {id: 'img-jpg', kind: 'image', hash: 'h-jpg', imageFile: 'h-jpg.jpg', imageMime: 'image/jpeg'},
            {id: 'img-webp', kind: 'image', hash: 'h-webp', imageFile: 'h-webp.webp', imageMime: 'image/webp'},
            {id: 'img-legacy-jpg', kind: 'image', hash: 'h-ljpg', imageFile: 'h-ljpg.jpeg'},
            {id: 'img-legacy-default', kind: 'image', hash: 'h-ldef', imageFile: null},
            {id: 'img-bad-mime', kind: 'image', hash: 'h-bad', imageFile: 'h-bad.webp', imageMime: 'text/html'},
            {id: 'txt-1', kind: 'text', text: 'hello', hash: 'h-txt'},
        ]);
        const loaded = deserializeHistory(raw);
        assertEqual(loaded.length, 6);
        assertEqual(loaded.find(i => i.id === 'img-jpg').imageMime, 'image/jpeg');
        assertEqual(loaded.find(i => i.id === 'img-webp').imageMime, 'image/webp');
        assertEqual(loaded.find(i => i.id === 'img-legacy-jpg').imageMime, 'image/jpeg');
        assertEqual(loaded.find(i => i.id === 'img-legacy-default').imageMime, 'image/png');
        assertEqual(loaded.find(i => i.id === 'img-bad-mime').imageMime, 'image/webp');
        assertEqual(loaded.find(i => i.id === 'txt-1').imageMime, null);
    });

    test('findOrphanImageFiles cleans up unreferenced .png, .jpg, .jpeg, and .webp files while skipping active and unsafe entries', () => {
        const activeItems = [
            {id: '1', kind: 'image', imageFile: 'keep.png'},
            {id: '2', kind: 'image', imageFile: 'keep.jpg'},
            {id: '3', kind: 'image', imageFile: 'keep.webp'},
        ];
        const disk = [
            'keep.png',
            'keep.jpg',
            'keep.webp',
            'stale.png',
            'stale.jpg',
            'stale.jpeg',
            'stale.webp',
            'notes.txt',
            'history.json',
            '../escape.jpg',
            'sub/nested.webp',
            'bad\0name.jpeg',
        ];
        assertDeepEqual(
            findOrphanImageFiles(disk, activeItems),
            ['stale.jpeg', 'stale.jpg', 'stale.png', 'stale.webp']
        );
    });

    test('ClipboardMonitorService captures and restores JPEG and WebP images with matching extensions and MIME types', async () => {
        const {ClipboardMonitorService} = await import('../extensions/clip/services/clipboardMonitorService.js');
        const tracker = new ResourceTracker();

        const jpegPayload = new GLib.Bytes(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4]));
        const webpPayload = new GLib.Bytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 5, 6, 7, 8]));
        const pngPayload = new GLib.Bytes(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 9, 10, 11, 12]));

        const captured = [];
        const savedFiles = [];
        const setContentCalls = [];
        let advertisedMimes = [];
        let currentPayload = null;

        const fakeSettings = {
            get_boolean(key) {
                if (key === 'persist-history')
                    return true;
                return false;
            },
            get_strv() {
                return [];
            },
            get_int(key) {
                if (key === 'max-image-bytes')
                    return 10 * 1024 * 1024;
                return 256 * 1024;
            },
        };

        const fakeStorage = {
            async saveImageBytes(filename, bytes) {
                savedFiles.push({filename, size: bytes.get_size()});
                return filename;
            },
            async loadImageBytes(filename) {
                if (filename.endsWith('.jpg') || filename.endsWith('.jpeg'))
                    return jpegPayload;
                if (filename.endsWith('.webp'))
                    return webpPayload;
                return pngPayload;
            },
        };

        const fakeClipboard = {
            get_mimetypes() {
                return advertisedMimes;
            },
            set_content(type, mime, bytes) {
                setContentCalls.push({type, mime, size: bytes.get_size()});
            },
        };

        const service = new ClipboardMonitorService(tracker, fakeSettings, fakeStorage, {
            onItemCaptured: item => captured.push(item),
            clipboard: fakeClipboard,
        });
        service._getMimeTypes = () => advertisedMimes;
        service._getContentAsync = async () => currentPayload;

        // 1. Capture JPEG-only clipboard payload
        advertisedMimes = ['image/jpeg'];
        currentPayload = jpegPayload;
        await service._captureCurrentClipboard(service._captureSeq);

        assertEqual(captured.length, 1);
        assertEqual(captured[0].kind, 'image');
        assertEqual(captured[0].imageMime, 'image/jpeg');
        assert(captured[0].imageFile.endsWith('.jpg'), 'JPEG image must persist with .jpg extension');
        assertEqual(savedFiles[0].filename, captured[0].imageFile);

        // 2. Capture WebP-only clipboard payload
        advertisedMimes = ['image/webp'];
        currentPayload = webpPayload;
        await service._captureCurrentClipboard(service._captureSeq);

        assertEqual(captured.length, 2);
        assertEqual(captured[1].kind, 'image');
        assertEqual(captured[1].imageMime, 'image/webp');
        assert(captured[1].imageFile.endsWith('.webp'), 'WebP image must persist with .webp extension');
        assertEqual(savedFiles[1].filename, captured[1].imageFile);

        // 3. Restore JPEG, WebP, and legacy extension-only image items with matching MIME types
        assertEqual(await service.restoreToClipboard(captured[0]), true);
        assertEqual(setContentCalls[0].mime, 'image/jpeg');

        assertEqual(await service.restoreToClipboard(captured[1]), true);
        assertEqual(setContentCalls[1].mime, 'image/webp');

        assertEqual(await service.restoreToClipboard({
            id: 'legacy-webp',
            kind: 'image',
            imageFile: 'legacy.webp',
        }), true);
        assertEqual(setContentCalls[2].mime, 'image/webp');

        assertEqual(await service.restoreToClipboard({
            id: 'legacy-png',
            kind: 'image',
            imageFile: 'legacy.png',
        }), true);
        assertEqual(setContentCalls[3].mime, 'image/png');

        tracker.dispose();
    });

    test('formatSelectFooterHint and formatContextualFooterHint reflect autoPasteAvailable fallback', () => {
        assertEqual(formatSelectFooterHint(true, true), 'Enter Paste · Shift Copy');
        assertEqual(formatSelectFooterHint(true, false), 'Enter Copy · Auto-paste unavailable');
        assertEqual(formatSelectFooterHint(false, false), 'Enter Copy · Shift Paste');

        assertEqual(
            formatContextualFooterHint({mode: 'list', autoPaste: true, autoPasteAvailable: false}),
            'Enter Copy · Auto-paste unavailable · Ctrl+Space Preview · F2 Edit · Esc Close'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'list', autoPaste: true, autoPasteAvailable: true}),
            'Enter Paste · Shift Copy · Ctrl+Space Preview · F2 Edit · Esc Close'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'preview', autoPaste: true, autoPasteAvailable: false, editable: true}),
            'Ctrl+Space Close · F2 Edit · Esc Back'
        );
        assertEqual(
            formatContextualFooterHint({mode: 'edit', autoPaste: true, autoPasteAvailable: false}),
            'Ctrl+Enter Save · Esc Cancel'
        );
    });

    test('formatShelfHandoffNotice maps all structured Shelf failure reasons and unknown fallback', () => {
        const expectedReasons = [
            'shelf-unavailable',
            'disabled',
            'image-missing',
            'empty-image',
            'image-read-failed',
            'no-files',
            'empty-text',
            'invalid-reply',
            'full',
            'image-too-large',
            'text-too-large',
            'cache-limit-exceeded',
            'rate-limited',
            'invalid-item',
        ];

        const fallback = formatShelfHandoffNotice('some-unknown-reason');
        assertEqual(fallback, 'Could not send this item to Nomon Shelf.');
        assertEqual(formatShelfHandoffNotice(null), fallback);
        assertEqual(formatShelfHandoffNotice(undefined), fallback);
        assertEqual(formatShelfHandoffNotice(''), fallback);

        const seenMessages = new Set();
        for (const reason of expectedReasons) {
            const notice = formatShelfHandoffNotice(reason);
            assert(typeof notice === 'string' && notice.length > 0, `expected non-empty notice for ${reason}`);
            assert(notice !== fallback, `expected specific notice for ${reason}, got generic fallback`);
            assert(!seenMessages.has(notice), `expected distinct notice for ${reason}`);
            seenMessages.add(notice);
        }
    });

    test('extension, clipController, clipPaletteView, and virtualPasteService wire error feedback contracts', async () => {
        const [extSrc, ctrlSrc, viewSrc, serviceSrc] = await Promise.all([
            readTextFile('extensions/clip/extension.js'),
            readTextFile('extensions/clip/ui/clipController.js'),
            readTextFile('extensions/clip/ui/clipPaletteView.js'),
            readTextFile('extensions/clip/services/virtualPasteService.js'),
        ]);

        assert(
            extSrc.includes('formatVirtualPasteErrorNotice(') &&
            extSrc.includes('formatShelfHandoffNotice(') &&
            extSrc.includes('isAutoPasteAvailable') &&
            extSrc.includes('changed::${AUTO_PASTE_STATUS_KEY}') &&
            extSrc.includes("res?.reason !== 'disposed'"),
            'extension.js must wire virtual paste notices, auto-paste-status footer sync, and Shelf handoff notices'
        );
        assert(
            ctrlSrc.includes('autoPasteAvailable:') &&
            ctrlSrc.includes('setAutoPasteState('),
            'clipController.js must forward autoPasteAvailable and expose setAutoPasteState()'
        );
        assert(
            viewSrc.includes('this._autoPasteAvailable') &&
            viewSrc.includes('autoPasteAvailable: this._autoPasteAvailable'),
            'clipPaletteView.js must track autoPasteAvailable and pass it to formatContextualFooterHint()'
        );
        assert(
            serviceSrc.includes('onError') &&
            serviceSrc.includes('resetNotificationState()'),
            'virtualPasteService.js must forward onError and expose resetNotificationState()'
        );
    });

    test('ClipPaletteView resolves target workArea monitor scale via resolveMonitorScaleFactor in mixed-DPI setups', async () => {
        const viewSrc = await readTextFile('extensions/clip/ui/clipPaletteView.js');

        assert(
            viewSrc.includes("import Mtk from 'gi://Mtk';"),
            'clipPaletteView.js must import Mtk for monitor lookup'
        );
        assert(
            viewSrc.includes('getMonitorAtPoint') &&
            viewSrc.includes('resolveMonitorScaleFactor'),
            'clipPaletteView.js must import getMonitorAtPoint and resolveMonitorScaleFactor from popupModal.js'
        );
        assert(
            viewSrc.includes('_getScaleFactor(workArea = this._lastWorkArea)') &&
            viewSrc.includes('const scaleFactor = this._getScaleFactor(workArea);') &&
            viewSrc.includes('return resolveMonitorScaleFactor({monitor, stageScaleFactor});'),
            'clipPaletteView.js must resolve target monitor scale for workArea in _getScaleFactor and pass it to _applyLayout'
        );

        // Verify mixed-DPI palette rect and logical height stay at 1x on a 100% monitor when stage scale is 2
        const externalWorkArea = {x: 2880, y: 32, width: 1920, height: 1048};
        const cappedScale = resolveMonitorScaleFactor({
            monitor: {geometry_scale: 1},
            stageScaleFactor: 2,
        });
        assertEqual(cappedScale, 1);

        const rect = computePaletteRect(externalWorkArea, {scaleFactor: cappedScale});
        const expected1x = computePaletteRect(externalWorkArea, {scaleFactor: 1});
        assertDeepEqual(rect, expected1x, '100% external monitor palette rect must match 1x geometry');
        assertEqual(
            Math.round(rect.height / cappedScale),
            expected1x.height,
            '_logicalPaletteHeight must remain uninflated on 100% external monitor'
        );

        // Verify logical fractional scaling mode (stageScaleFactor = 1, geometry_scale = 2)
        const fractionalScale = resolveMonitorScaleFactor({
            monitor: {geometry_scale: 2},
            stageScaleFactor: 1,
        });
        assertEqual(fractionalScale, 1);
    });
});
