/**
 * tests/shelfPreview.test.js
 *
 * Unit, async service, and source-contract tests for Nomon Shelf local
 * thumbnails, 2-line text preview cards, and the non-focus-stealing
 * quick-preview popover inside Nomon Island.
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
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    classifyShelfItemPreview,
    computeQuickPreviewPosition,
    computeScaledThumbnailDimensions,
    DEFAULT_MAX_THUMBNAIL_FILE_BYTES,
    extractFileExtension,
    formatByteSizeCompact,
    formatPopoverTextPreview,
    formatSlotTextPreview,
    hasSupportedRasterExtension,
    hasValidShelfImageMagicBytes,
    isSafeCachedImageFilename,
    isSafeLocalImagePath,
    isValidThumbnailFileSize,
    MAX_THUMBNAIL_FILE_BYTES,
    resolveShelfFallbackIcon,
    SHELF_PREVIEW_KINDS,
} from '../extensions/island/logic/shelfPreviewLogic.js';
import {
    computeShelfSlotSignature,
    normalizeShelfRemoteState,
} from '../extensions/island/logic/shelfDropLogic.js';
import {ShelfThumbnailService} from '../extensions/island/services/shelfThumbnailService.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function readRepoFile(...segments) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function removeDirRecursive(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return;

    let info;
    try {
        info = dir.query_info(
            'standard::type,standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
    } catch {
        return;
    }
    if (!info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = dir.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
        try {
            let child;
            while ((child = enumerator.next_file(null)) !== null)
                removeDirRecursive(GLib.build_filenamev([dirPath, child.get_name()]));
        } finally {
            enumerator.close(null);
        }
    }

    try {
        dir.delete(null);
    } catch {
        // Ignore already-deleted races during cleanup
    }
}

function createSyntheticImageBytes(format, width, height, rgba = 0x336699ff) {
    const hasAlpha = format !== 'jpeg';
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, hasAlpha, 8, width, height);
    pixbuf.fill(rgba);
    const [ok, bytes] = pixbuf.save_to_bufferv(format, [], []);
    assert(ok && bytes && bytes.length > 0, `expected valid ${format} bytes`);
    return bytes;
}

function writeBytesToPath(filePath, bytes) {
    const file = Gio.File.new_for_path(filePath);
    file.replace_contents(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    return file;
}

function waitMs(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

async function waitForCondition(predicate, timeoutMs = 2000, pollMs = 15) {
    const deadlineUs = GLib.get_monotonic_time() + (timeoutMs * 1000);
    while (true) {
        if (predicate())
            return true;
        if (GLib.get_monotonic_time() >= deadlineUs)
            return false;
        await waitMs(pollMs);
    }
}

describe('Nomon Island Shelf Preview - Pure Classification, Validation & Formatting Logic', () => {
    test('extractFileExtension() and hasSupportedRasterExtension() enforce PNG/JPEG/WebP allowlist', () => {
        assertEqual(extractFileExtension('/home/user/shot.PNG'), 'png');
        assertEqual(extractFileExtension('photo.jpeg'), 'jpeg');
        assertEqual(extractFileExtension('/tmp/card.webp'), 'webp');
        assertEqual(extractFileExtension('/tmp/noext'), '');
        assertEqual(extractFileExtension('/tmp/.hidden'), '');

        assertEqual(hasSupportedRasterExtension('/tmp/a.png'), true);
        assertEqual(hasSupportedRasterExtension('/tmp/a.jpg'), true);
        assertEqual(hasSupportedRasterExtension('/tmp/a.jpeg'), true);
        assertEqual(hasSupportedRasterExtension('/tmp/a.WEBP'), true);
        assertEqual(hasSupportedRasterExtension('/tmp/a.svg'), false);
        assertEqual(hasSupportedRasterExtension('/tmp/a.gif'), false);
        assertEqual(hasSupportedRasterExtension('/tmp/a.pdf'), false);
        assertEqual(hasSupportedRasterExtension('/tmp/a.mp4'), false);
        assertEqual(hasSupportedRasterExtension(null), false);
    });

    test('isSafeCachedImageFilename() accepts valid names and blocks traversal/control chars', () => {
        assertEqual(isSafeCachedImageFilename('img-1700000-1.png'), true);
        assertEqual(isSafeCachedImageFilename('shot_2.jpeg'), true);
        assertEqual(isSafeCachedImageFilename('clip.webp'), true);

        assertEqual(isSafeCachedImageFilename('../secret.png'), false);
        assertEqual(isSafeCachedImageFilename('sub/img.png'), false);
        assertEqual(isSafeCachedImageFilename('sub\\img.png'), false);
        assertEqual(isSafeCachedImageFilename('..png'), false);
        assertEqual(isSafeCachedImageFilename('.hidden.png'), false);
        assertEqual(isSafeCachedImageFilename('bad\x00.png'), false);
        assertEqual(isSafeCachedImageFilename('bidi\u202e.png'), false);
        assertEqual(isSafeCachedImageFilename('vector.svg'), false);
        assertEqual(isSafeCachedImageFilename(' spaced.png '), false);
        assertEqual(isSafeCachedImageFilename(''), false);
    });

    test('isSafeLocalImagePath() accepts absolute raster paths and blocks remote/traversal paths', () => {
        assertEqual(isSafeLocalImagePath('/home/user/Pictures/screen.png'), true);
        assertEqual(isSafeLocalImagePath('/tmp/my photo.jpg'), true);
        assertEqual(isSafeLocalImagePath('/var/tmp/frame.webp'), true);

        assertEqual(isSafeLocalImagePath('relative/screen.png'), false);
        assertEqual(isSafeLocalImagePath('/tmp/../etc/secret.png'), false);
        assertEqual(isSafeLocalImagePath('/tmp/./screen.png'), false);
        assertEqual(isSafeLocalImagePath('https://example.com/a.png'), false);
        assertEqual(isSafeLocalImagePath('http://example.com/a.jpg'), false);
        assertEqual(isSafeLocalImagePath('file:///tmp/a.png'), false);
        assertEqual(isSafeLocalImagePath('/tmp/bad\nname.png'), false);
        assertEqual(isSafeLocalImagePath('/tmp/doc.pdf'), false);
        assertEqual(isSafeLocalImagePath('/tmp/icon.svg'), false);
    });

    test('isValidThumbnailFileSize() and hasValidShelfImageMagicBytes() enforce strict bounds and headers', () => {
        assertEqual(isValidThumbnailFileSize(1), true);
        assertEqual(isValidThumbnailFileSize(DEFAULT_MAX_THUMBNAIL_FILE_BYTES), true);
        assertEqual(isValidThumbnailFileSize(DEFAULT_MAX_THUMBNAIL_FILE_BYTES + 1), false);
        assertEqual(isValidThumbnailFileSize(0), false);
        assertEqual(isValidThumbnailFileSize(-10), false);
        assertEqual(isValidThumbnailFileSize(Number.NaN), false);
        assertEqual(isValidThumbnailFileSize(MAX_THUMBNAIL_FILE_BYTES + 1, MAX_THUMBNAIL_FILE_BYTES * 2), false);

        const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
        const webpHeader = new Uint8Array([
            0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
            0x57, 0x45, 0x42, 0x50,
        ]);
        const gifHeader = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
        const svgHeader = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

        assertEqual(hasValidShelfImageMagicBytes(pngHeader), true);
        assertEqual(hasValidShelfImageMagicBytes(jpegHeader), true);
        assertEqual(hasValidShelfImageMagicBytes(webpHeader), true);
        assertEqual(hasValidShelfImageMagicBytes(gifHeader), false);
        assertEqual(hasValidShelfImageMagicBytes(svgHeader), false);
        assertEqual(hasValidShelfImageMagicBytes(new Uint8Array([0x89, 0x50])), false);
        assertEqual(hasValidShelfImageMagicBytes(null), false);
    });

    test('classifyShelfItemPreview() distinguishes cached images, local raster files, text, and icon fallbacks', () => {
        const cachedImg = classifyShelfItemPreview({
            id: 'img-1',
            kind: 'image',
            imageFile: 'shot-1.png',
            label: 'Screenshot.png',
        });
        assertEqual(cachedImg.kind, SHELF_PREVIEW_KINDS.IMAGE_CACHE);
        assertEqual(cachedImg.source, 'shot-1.png');
        assertEqual(cachedImg.cacheKey, 'cache:shot-1.png');

        const localImg = classifyShelfItemPreview({
            id: 'file-1',
            kind: 'file',
            path: '/home/user/photo.webp',
            label: 'photo.webp',
        });
        assertEqual(localImg.kind, SHELF_PREVIEW_KINDS.IMAGE_FILE);
        assertEqual(localImg.source, '/home/user/photo.webp');
        assertEqual(localImg.cacheKey, 'file:/home/user/photo.webp');

        const textItem = classifyShelfItemPreview({
            id: 'txt-1',
            kind: 'text',
            preview: 'Meeting notes for Friday release',
            label: 'Meeting notes...',
        });
        assertEqual(textItem.kind, SHELF_PREVIEW_KINDS.TEXT);
        assertEqual(textItem.source, 'Meeting notes for Friday release');

        const missingImg = classifyShelfItemPreview({
            id: 'file-missing',
            kind: 'file',
            path: '/home/user/deleted.png',
            missing: true,
        });
        assertEqual(missingImg.kind, SHELF_PREVIEW_KINDS.ICON);
        assertEqual(missingImg.fallbackIcon, 'dialog-warning-symbolic');

        const pdfItem = classifyShelfItemPreview({
            id: 'file-pdf',
            kind: 'file',
            path: '/home/user/report.pdf',
        });
        assertEqual(pdfItem.kind, SHELF_PREVIEW_KINDS.ICON);

        const traversalImg = classifyShelfItemPreview({
            id: 'img-bad',
            kind: 'image',
            imageFile: '../../etc/passwd.png',
        });
        assertEqual(traversalImg.kind, SHELF_PREVIEW_KINDS.ICON);
        assertEqual(resolveShelfFallbackIcon(null), 'list-add-symbolic');
    });

    test('formatSlotTextPreview() formats compact 2-line slot cards and truncates cleanly', () => {
        const short = formatSlotTextPreview({kind: 'text', preview: 'Quick note'});
        assertDeepEqual(short.lines, ['Quick note']);
        assertEqual(short.truncated, false);

        const multi = formatSlotTextPreview({
            kind: 'text',
            text: 'First line of notes\nSecond line of notes\nThird line overflow',
        }, {maxLines: 2, maxCharsPerLine: 16, maxTotalChars: 34});
        assertEqual(multi.lines.length, 2);
        assertEqual(multi.truncated, true);
        assert(multi.text.endsWith('\u2026'), 'overflowing 2-line card should end with ellipsis');
        for (const line of multi.lines)
            assert(line.length <= 16, `slot line exceeded maxCharsPerLine: "${line}"`);
    });

    test('formatPopoverTextPreview() builds wrapped text and metadata footers', () => {
        const textRes = formatPopoverTextPreview({
            kind: 'text',
            text: 'Line one\nLine two with details',
            isLink: false,
            pinned: true,
        });
        assertEqual(textRes.title, 'Text Snippet');
        assert(textRes.body.includes('Line one') && textRes.body.includes('Line two'));
        assert(textRes.footer.includes('Text'), 'footer should identify Text');
        assert(textRes.footer.includes('2 lines'), 'footer should include line count');
        assert(textRes.footer.includes('Pinned'), 'footer should include pinned indicator');

        const linkRes = formatPopoverTextPreview({
            kind: 'text',
            preview: 'https://gnome.org',
            isLink: true,
        });
        assertEqual(linkRes.title, 'Saved Link');
        assert(linkRes.footer.startsWith('Link'));

        const imgRes = formatPopoverTextPreview({
            kind: 'image',
            imageFile: 'shot.png',
            label: 'Screen Capture',
            byteLength: 4096,
        }, {imageMeta: {width: 240, height: 135, sizeBytes: 4096}});
        assertEqual(imgRes.title, 'Screen Capture');
        assert(imgRes.footer.includes('PNG'));
        assert(imgRes.footer.includes('240\u00d7135'));
        assert(imgRes.footer.includes('4 KB'));
        assertEqual(formatByteSizeCompact(2 * 1024 * 1024), '2.0 MB');
    });

    test('computeScaledThumbnailDimensions() and computeQuickPreviewPosition() clamp safely', () => {
        assertDeepEqual(computeScaledThumbnailDimensions(320, 160, 80), {width: 80, height: 40});
        assertDeepEqual(computeScaledThumbnailDimensions(40, 20, 80), {width: 40, height: 20});

        const monitor = {x: 0, y: 0, width: 1920, height: 1080};
        const below = computeQuickPreviewPosition({
            anchorX: 500,
            anchorY: 120,
            anchorWidth: 80,
            anchorHeight: 66,
            popoverWidth: 240,
            popoverHeight: 180,
            monitor,
        });
        assertEqual(below.x, 420);
        assertEqual(below.y, 194);

        const flipped = computeQuickPreviewPosition({
            anchorX: 1850,
            anchorY: 980,
            anchorWidth: 60,
            anchorHeight: 60,
            popoverWidth: 240,
            popoverHeight: 180,
            monitor,
        });
        assert(flipped.x <= 1920 - 240 - 10, 'popover must clamp inside monitor right edge');
        assert(flipped.y < 980, 'popover must flip above anchor near monitor bottom edge');
    });
});

describe('Nomon Island ShelfThumbnailService - Offline Async Loading, Security & LRU Lifecycle', () => {
    test('loads cached and local raster images, scales safely, and rejects symlinks/oversized/bad-magic files', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-shelf-thumb-test-XXXXXX');
        const imagesDir = GLib.build_filenamev([tmpRoot, 'images']);
        const cacheDir = GLib.build_filenamev([tmpRoot, 'cache']);
        const localDir = GLib.build_filenamev([tmpRoot, 'local']);
        GLib.mkdir_with_parents(imagesDir, 0o700);
        GLib.mkdir_with_parents(localDir, 0o700);

        const tracker = new ResourceTracker();
        try {
            const pngBytes = createSyntheticImageBytes('png', 160, 80, 0x2288ccff);
            const jpegBytes = createSyntheticImageBytes('jpeg', 120, 120, 0xcc6622ff);

            writeBytesToPath(GLib.build_filenamev([imagesDir, 'cached-1.png']), pngBytes);
            const localJpegPath = GLib.build_filenamev([localDir, 'photo.jpg']);
            writeBytesToPath(localJpegPath, jpegBytes);

            // Symlink pointing to valid local image must be rejected (NOFOLLOW_SYMLINKS)
            const symlinkPath = GLib.build_filenamev([localDir, 'link.jpg']);
            Gio.File.new_for_path(symlinkPath).make_symbolic_link(localJpegPath, null);

            // Corrupt / non-raster payload with .png extension must fail magic byte validation
            const fakePngPath = GLib.build_filenamev([localDir, 'fake.png']);
            writeBytesToPath(fakePngPath, new TextEncoder().encode('<svg>not a png</svg>'));

            // Oversized file exceeding custom maxBytes must be rejected
            const maxBytes = Math.max(pngBytes.length, jpegBytes.length) + 128;
            const oversizedPath = GLib.build_filenamev([localDir, 'huge.png']);
            const oversizedBytes = new Uint8Array(maxBytes + 512);
            oversizedBytes.set(pngBytes, 0);
            writeBytesToPath(oversizedPath, oversizedBytes);

            const svc = new ShelfThumbnailService(tracker, {
                imagesDir,
                cacheDir,
                maxBytes,
                maxEntries: 2,
                cleanupStaleOnInit: false,
            });

            // 1. Cached shelf image loads and scales to <= 64px preserving 2:1 aspect ratio
            const cachedRes = await svc.loadThumbnail(
                {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                {targetSize: 64}
            );
            assert(cachedRes !== null, 'cached shelf PNG should load');
            assert(cachedRes.uri.startsWith('file:///'), 'thumbnail URI must be local file://');
            assertEqual(cachedRes.width, 64);
            assertEqual(cachedRes.height, 32);
            const thumb1File = Gio.File.new_for_uri(cachedRes.uri);
            assertEqual(thumb1File.query_exists(null), true);

            // Cache hit returns same URI without creating a new entry
            const cachedHit = await svc.loadThumbnail(
                {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                {targetSize: 64}
            );
            assertEqual(cachedHit.uri, cachedRes.uri);
            assertEqual(svc.cacheSize, 1);

            // 2. Local JPEG file loads and scales
            const localRes = await svc.loadThumbnail(
                {id: 'f1', kind: 'file', path: localJpegPath},
                {targetSize: 48}
            );
            assert(localRes !== null, 'local JPEG file should load');
            assertEqual(localRes.width, 48);
            assertEqual(localRes.height, 48);
            assertEqual(svc.cacheSize, 2);

            // 3. Symlink, fake magic bytes, missing file, traversal, and oversized file all return null
            assertEqual(await svc.loadThumbnail({id: 's1', kind: 'file', path: symlinkPath}), null);
            assertEqual(await svc.loadThumbnail({id: 'b1', kind: 'file', path: fakePngPath}), null);
            assertEqual(await svc.loadThumbnail({id: 'm1', kind: 'file', path: `${localDir}/missing.png`}), null);
            assertEqual(await svc.loadThumbnail({id: 't1', kind: 'image', imageFile: '../local/photo.jpg'}), null);
            assertEqual(await svc.loadThumbnail({id: 'o1', kind: 'file', path: oversizedPath}), null);

            // 4. Pre-cancelled Gio.Cancellable returns null cleanly
            const cancelled = new Gio.Cancellable();
            cancelled.cancel();
            assertEqual(
                await svc.loadThumbnail({id: 'i1', kind: 'image', imageFile: 'cached-1.png'}, {
                    targetSize: 96,
                    cancellable: cancelled,
                }),
                null
            );

            // 5. Bounded LRU eviction (maxEntries = 2): loading a 3rd entry evicts oldest (cached-1.png)
            const popoverRes = await svc.loadThumbnail(
                {id: 'f1', kind: 'file', path: localJpegPath},
                {targetSize: 96}
            );
            assert(popoverRes !== null, 'third thumbnail should load and trigger LRU eviction');
            assertEqual(svc.cacheSize, 2);
            assert(
                await waitForCondition(() => !thumb1File.query_exists(null), 2000),
                'evicted LRU thumbnail file must be deleted'
            );

            // 6. syncItems() evicts removed items and deletes their cached files
            const localThumbFile = Gio.File.new_for_uri(localRes.uri);
            const popoverThumbFile = Gio.File.new_for_uri(popoverRes.uri);
            svc.syncItems([]);
            assertEqual(svc.cacheSize, 0);
            assert(
                await waitForCondition(
                    () => !localThumbFile.query_exists(null) && !popoverThumbFile.query_exists(null),
                    2000
                ),
                'syncItems must delete all cached thumbnail files for removed items'
            );

            // 7. tracker.dispose() clears remaining cache entries and deletes temp files
            const reloadRes = await svc.loadThumbnail(
                {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                {targetSize: 64}
            );
            assert(reloadRes !== null);
            const reloadFile = Gio.File.new_for_uri(reloadRes.uri);
            assertEqual(reloadFile.query_exists(null), true);
            tracker.dispose();
            assertEqual(svc.cacheSize, 0);
            assert(
                await waitForCondition(() => !reloadFile.query_exists(null), 2000),
                'tracker disposal must delete cached thumbnail files'
            );
        } finally {
            if (!tracker.disposed)
                tracker.dispose();
            removeDirRecursive(tmpRoot);
        }
    });
});

describe('Nomon Island Shelf Preview - Architecture & UI Contracts', () => {
    test('ShelfThumbnailService, ShelfSectionView, ShelfDropOverlay, and extension.js uphold layering, offline, and popover contracts', () => {
        const thumbSvcSrc = readRepoFile('extensions', 'island', 'services', 'shelfThumbnailService.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const overlaySrc = readRepoFile('extensions', 'island', 'ui', 'shelfDropOverlay.js');
        const extSrc = readRepoFile('extensions', 'island', 'extension.js');
        const cssSrc = readRepoFile('extensions', 'island', 'stylesheet.css');

        // Strictly offline thumbnail service with NOFOLLOW_SYMLINKS and zero cross-extension imports
        assert(!/from\s+['"]gi:\/\/Soup/.test(thumbSvcSrc), 'ShelfThumbnailService must not import Soup');
        assert(!thumbSvcSrc.includes('SocketClient'), 'ShelfThumbnailService must not use SocketClient');
        assert(!/from\s+['"][^'"]*extensions\/shelf/.test(thumbSvcSrc), 'ShelfThumbnailService must not import extensions/shelf');
        assert(thumbSvcSrc.includes('Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS'),
            'ShelfThumbnailService must use NOFOLLOW_SYMLINKS');

        // UI views must not import from services/ or extensions/shelf/
        assert(!/from\s+['"]\.\.\/services\//.test(sectionSrc), 'ShelfSectionView must not import from services/');
        assert(!/from\s+['"]\.\.\/services\//.test(overlaySrc), 'ShelfDropOverlay must not import from services/');
        assert(!/from\s+['"][^'"]*extensions\/shelf/.test(sectionSrc), 'ShelfSectionView must not import from extensions/shelf/');
        assert(!/from\s+['"][^'"]*extensions\/shelf/.test(overlaySrc), 'ShelfDropOverlay must not import from extensions/shelf/');

        // Quick-preview popover must be non-focus-stealing and dismiss on drag/close
        assert(sectionSrc.includes('reactive: false') && sectionSrc.includes('can_focus: false'),
            'Quick-preview popover must be non-reactive and non-focusable');
        assert(sectionSrc.includes('this.hideQuickPreview()'),
            'ShelfSectionView must dismiss quick-preview popover cleanly');
        assert(sectionSrc.includes('nomon-island-shelf-preview-popover'),
            'ShelfSectionView must use scoped popover style class');

        // Extension wiring and stylesheet coverage
        assert(extSrc.includes('new ShelfThumbnailService(this._tracker)'),
            'extension.js must construct ShelfThumbnailService with ResourceTracker');
        assert(extSrc.includes('shelfThumbnailService.syncItems('),
            'extension.js must sync thumbnail cache with shelf state');
        assert(cssSrc.includes('.nomon-island-shelf-slot-thumb') &&
            cssSrc.includes('.nomon-island-shelf-slot-text-preview') &&
            cssSrc.includes('.nomon-island-shelf-preview-popover'),
            'stylesheet.css must style thumbnails, text preview cards, and quick-preview popover');

        // normalizeShelfRemoteState preserves D-Bus boundary fields and computeShelfSlotSignature reacts to imageFile/path
        const norm = normalizeShelfRemoteState({
            slotCount: 5,
            items: [{
                id: 'img-1',
                kind: 'image',
                label: 'Shot.png',
                imageFile: 'shot-1.png',
                mimeType: 'image/png',
                path: null,
            }],
        });
        assertEqual(norm.items[0].imageFile, 'shot-1.png');
        assertEqual(norm.items[0].mimeType, 'image/png');
        const sigA = computeShelfSlotSignature(norm.items[0], 0);
        const sigB = computeShelfSlotSignature({...norm.items[0], imageFile: 'shot-2.png'}, 0);
        assert(sigA !== sigB, 'changing imageFile must update slot signature');
    });
});
