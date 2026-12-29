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
import {
    READ_CHUNK_SIZE,
    readStreamWithLimitAsync,
    ShelfThumbnailService,
} from '../extensions/island/services/shelfThumbnailService.js';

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

function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            timeoutId = 0;
            if (settled)
                return GLib.SOURCE_REMOVE;
            settled = true;
            print(`::error::shelfPreview timeout: ${label}`);
            reject(new Error(`Timed out after ${ms}ms waiting for: ${label}`));
            return GLib.SOURCE_REMOVE;
        });

        Promise.resolve(promise).then(
            value => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    GLib.Source.remove(timeoutId);
                    timeoutId = 0;
                }
                resolve(value);
            },
            err => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    GLib.Source.remove(timeoutId);
                    timeoutId = 0;
                }
                reject(err);
            }
        );
    });
}

function decodePixbufFromStreamAsync(stream) {
    return new Promise((resolve, reject) => {
        GdkPixbuf.Pixbuf.new_from_stream_async(stream, null, (_source, res) => {
            try {
                resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res));
            } catch (err) {
                reject(err);
            }
        });
    });
}

function listDirEntries(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return [];
    const names = [];
    const enumerator = dir.enumerate_children(
        'standard::name',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null
    );
    try {
        let child;
        while ((child = enumerator.next_file(null)) !== null)
            names.push(child.get_name());
    } finally {
        enumerator.close(null);
    }
    return names;
}

function createMockChunkInputStream(chunkArrays) {
    let index = 0;
    let reads = 0;
    let closed = false;

    const stream = {
        get reads() {
            return reads;
        },
        get closed() {
            return closed;
        },
        read_bytes_async(_count, _priority, cancellable, callback) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (cancellable?.is_cancelled()) {
                    callback(stream, {
                        cancelled: true,
                    });
                    return GLib.SOURCE_REMOVE;
                }
                if (index < chunkArrays.length) {
                    reads += 1;
                    const chunk = chunkArrays[index++];
                    callback(stream, {bytes: new GLib.Bytes(chunk)});
                } else {
                    callback(stream, {bytes: new GLib.Bytes(new Uint8Array(0))});
                }
                return GLib.SOURCE_REMOVE;
            });
        },
        read_bytes_finish(res) {
            if (res.cancelled)
                throw new Error('Mock stream cancelled');
            return res.bytes;
        },
        close_async(_priority, _cancellable, callback) {
            closed = true;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                callback(stream, {});
                return GLib.SOURCE_REMOVE;
            });
        },
        close_finish() {
            return true;
        },
    };

    return stream;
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
        try {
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
                const cachedRes = await withTimeout(
                    svc.loadThumbnail(
                        {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                        {targetSize: 64}
                    ),
                    10000,
                    'load cached-1.png @64'
                );
                assert(cachedRes !== null, 'cached shelf PNG should load');
                assert(cachedRes.uri.startsWith('file:///'), 'thumbnail URI must be local file://');
                assertEqual(cachedRes.width, 64);
                assertEqual(cachedRes.height, 32);
                const thumb1File = Gio.File.new_for_uri(cachedRes.uri);
                assertEqual(thumb1File.query_exists(null), true);

                // Cache hit returns same URI without creating a new entry
                const cachedHit = await withTimeout(
                    svc.loadThumbnail(
                        {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                        {targetSize: 64}
                    ),
                    10000,
                    'cache hit cached-1.png @64'
                );
                assertEqual(cachedHit.uri, cachedRes.uri);
                assertEqual(svc.cacheSize, 1);

                // 2. Local JPEG file loads and scales
                const localRes = await withTimeout(
                    svc.loadThumbnail(
                        {id: 'f1', kind: 'file', path: localJpegPath},
                        {targetSize: 48}
                    ),
                    10000,
                    'load local photo.jpg @48'
                );
                assert(localRes !== null, 'local JPEG file should load');
                assertEqual(localRes.width, 48);
                assertEqual(localRes.height, 48);
                assertEqual(svc.cacheSize, 2);

                // 3. Symlink, fake magic bytes, missing file, traversal, and oversized file all return null
                assertEqual(
                    await withTimeout(svc.loadThumbnail({id: 's1', kind: 'file', path: symlinkPath}), 10000, 'reject symlink'),
                    null
                );
                assertEqual(
                    await withTimeout(svc.loadThumbnail({id: 'b1', kind: 'file', path: fakePngPath}), 10000, 'reject fake.png'),
                    null
                );
                assertEqual(
                    await withTimeout(svc.loadThumbnail({id: 'm1', kind: 'file', path: `${localDir}/missing.png`}), 10000, 'reject missing.png'),
                    null
                );
                assertEqual(
                    await withTimeout(svc.loadThumbnail({id: 't1', kind: 'image', imageFile: '../local/photo.jpg'}), 10000, 'reject traversal'),
                    null
                );
                assertEqual(
                    await withTimeout(svc.loadThumbnail({id: 'o1', kind: 'file', path: oversizedPath}), 10000, 'reject oversized.png'),
                    null
                );

                // 4. Pre-cancelled Gio.Cancellable returns null cleanly
                const cancelled = new Gio.Cancellable();
                cancelled.cancel();
                assertEqual(
                    await withTimeout(
                        svc.loadThumbnail({id: 'i1', kind: 'image', imageFile: 'cached-1.png'}, {
                            targetSize: 96,
                            cancellable: cancelled,
                        }),
                        10000,
                        'pre-cancelled loadThumbnail'
                    ),
                    null
                );

                // 5. Bounded LRU eviction (maxEntries = 2): loading a 3rd entry evicts oldest (cached-1.png)
                const popoverRes = await withTimeout(
                    svc.loadThumbnail(
                        {id: 'f1', kind: 'file', path: localJpegPath},
                        {targetSize: 96}
                    ),
                    10000,
                    'load local photo.jpg @96 (LRU eviction)'
                );
                assert(popoverRes !== null, 'third thumbnail should load and trigger LRU eviction');
                assertEqual(svc.cacheSize, 2);
                assert(
                    await withTimeout(
                        waitForCondition(() => !thumb1File.query_exists(null), 2000),
                        10000,
                        'wait for LRU eviction file deletion'
                    ),
                    'evicted LRU thumbnail file must be deleted'
                );

                // 6. syncItems() evicts removed items and deletes their cached files
                const localThumbFile = Gio.File.new_for_uri(localRes.uri);
                const popoverThumbFile = Gio.File.new_for_uri(popoverRes.uri);
                svc.syncItems([]);
                assertEqual(svc.cacheSize, 0);
                assert(
                    await withTimeout(
                        waitForCondition(
                            () => !localThumbFile.query_exists(null) && !popoverThumbFile.query_exists(null),
                            2000
                        ),
                        10000,
                        'wait for syncItems file deletion'
                    ),
                    'syncItems must delete all cached thumbnail files for removed items'
                );

                // 7. tracker.dispose() clears remaining cache entries and deletes temp files
                const reloadRes = await withTimeout(
                    svc.loadThumbnail(
                        {id: 'i1', kind: 'image', imageFile: 'cached-1.png'},
                        {targetSize: 64}
                    ),
                    10000,
                    'reload cached-1.png @64'
                );
                assert(reloadRes !== null);
                const reloadFile = Gio.File.new_for_uri(reloadRes.uri);
                assertEqual(reloadFile.query_exists(null), true);
                tracker.dispose();
                assertEqual(svc.cacheSize, 0);
                assert(
                    await withTimeout(
                        waitForCondition(() => !reloadFile.query_exists(null), 2000),
                        10000,
                        'wait for tracker.dispose file deletion'
                    ),
                    'tracker disposal must delete cached thumbnail files'
                );
            } finally {
                if (!tracker.disposed)
                    tracker.dispose();
                removeDirRecursive(tmpRoot);
            }
        } catch (err) {
            print(`::error::shelfPreview error: ${err?.message ?? err}`);
            throw err;
        }
    });

    test('readStreamWithLimitAsync() uses 256-512 KiB chunks, rejects bad magic bytes on first chunk, and enforces maxBytes', async () => {
        try {
            assert(
                READ_CHUNK_SIZE >= 256 * 1024 && READ_CHUNK_SIZE <= 512 * 1024,
                `READ_CHUNK_SIZE must be between 256 KiB and 512 KiB (got ${READ_CHUNK_SIZE})`
            );

            // 1. Invalid magic bytes must abort on the very first chunk without reading remaining chunks
            const invalidChunk1 = new Uint8Array(READ_CHUNK_SIZE);
            invalidChunk1.set(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 0);
            const unusedChunk = new Uint8Array(READ_CHUNK_SIZE);
            const badStream = createMockChunkInputStream([invalidChunk1, unusedChunk, unusedChunk, unusedChunk]);

            let badRejected = false;
            try {
                await withTimeout(
                    readStreamWithLimitAsync(badStream, 4 * READ_CHUNK_SIZE, null),
                    10000,
                    'readStreamWithLimitAsync bad magic chunk 1'
                );
            } catch (err) {
                assert(!err.message.startsWith('Timed out'), err.message);
                badRejected = true;
            }
            assertEqual(badRejected, true);
            assertEqual(badStream.reads, 1);
            assertEqual(badStream.closed, true);

            // 2. Oversized stream with valid PNG header must abort as soon as maxBytes is exceeded
            const pngBytes = createSyntheticImageBytes('png', 32, 32, 0x336699ff);
            const oversizedChunk1 = new Uint8Array(READ_CHUNK_SIZE);
            oversizedChunk1.set(pngBytes.subarray(0, Math.min(pngBytes.length, READ_CHUNK_SIZE)), 0);
            const oversizedChunk2 = new Uint8Array(READ_CHUNK_SIZE);
            const oversizedStream = createMockChunkInputStream([oversizedChunk1, oversizedChunk2, unusedChunk]);

            let sizeRejected = false;
            try {
                await withTimeout(
                    readStreamWithLimitAsync(oversizedStream, READ_CHUNK_SIZE + 1024, null),
                    10000,
                    'readStreamWithLimitAsync oversized stream'
                );
            } catch (err) {
                assert(!err.message.startsWith('Timed out'), err.message);
                sizeRejected = true;
            }
            assertEqual(sizeRejected, true);
            assertEqual(oversizedStream.reads, 2);
            assertEqual(oversizedStream.closed, true);

            // 3. Valid multi-chunk stream (including a short 4-byte first chunk) returns Gio.MemoryInputStream
            const part1 = pngBytes.subarray(0, 4);
            const part2 = pngBytes.subarray(4, 16);
            const part3 = pngBytes.subarray(16);
            const validStream = createMockChunkInputStream([part1, part2, part3]);
            const memStream = await withTimeout(
                readStreamWithLimitAsync(validStream, 1024 * 1024, null),
                10000,
                'readStreamWithLimitAsync valid 3-chunk stream'
            );
            assert(memStream instanceof Gio.MemoryInputStream, 'readStreamWithLimitAsync must return Gio.MemoryInputStream');
            assertEqual(validStream.reads, 3);
            const pixbuf = await withTimeout(
                decodePixbufFromStreamAsync(memStream),
                10000,
                'decode 3-chunk Gio.MemoryInputStream'
            );
            memStream.close(null);
            assertEqual(pixbuf.get_width(), 32);
            assertEqual(pixbuf.get_height(), 32);

            // 4. Mid-flight cancellation rejects immediately and defers inputStream close until pending read settles
            let pendingReadCallback = null;
            let closedWhilePending = false;
            let closedAfterRead = false;
            let readInFlight = false;
            const slowStream = {
                read_bytes_async(_count, _priority, _cancellable, callback) {
                    readInFlight = true;
                    pendingReadCallback = callback;
                },
                read_bytes_finish() {
                    readInFlight = false;
                    throw new Error('Cancelled read');
                },
                close_async(_priority, _cancellable, callback) {
                    if (readInFlight)
                        closedWhilePending = true;
                    else
                        closedAfterRead = true;
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        callback(slowStream, {});
                        return GLib.SOURCE_REMOVE;
                    });
                },
                close_finish() {
                    return true;
                },
            };
            const cancelToken = new Gio.Cancellable();
            const cancelReadPromise = readStreamWithLimitAsync(slowStream, 1024 * 1024, cancelToken);
            cancelToken.cancel();
            let cancelRejected = false;
            try {
                await withTimeout(cancelReadPromise, 10000, 'readStreamWithLimitAsync mid-flight cancel');
            } catch (err) {
                assert(!err.message.startsWith('Timed out'), err.message);
                cancelRejected = true;
            }
            assertEqual(cancelRejected, true);
            assertEqual(closedWhilePending, false);
            assert(typeof pendingReadCallback === 'function', 'expected pending read callback');
            pendingReadCallback(slowStream, {});
            assertEqual(closedAfterRead, true);
        } catch (err) {
            print(`::error::shelfPreview error: ${err?.message ?? err}`);
            throw err;
        }
    });

    test('cancellation and decode failures leave zero partial .png files in cacheDir', async () => {
        try {
            const tmpRoot = GLib.dir_make_tmp('nomon-shelf-thumb-cancel-XXXXXX');
            const imagesDir = GLib.build_filenamev([tmpRoot, 'images']);
            const cacheDir = GLib.build_filenamev([tmpRoot, 'cache']);
            const localDir = GLib.build_filenamev([tmpRoot, 'local']);
            GLib.mkdir_with_parents(imagesDir, 0o700);
            GLib.mkdir_with_parents(localDir, 0o700);

            const tracker = new ResourceTracker();
            try {
                const largePngBytes = createSyntheticImageBytes('png', 512, 512, 0x4488aaff);
                const largePngPath = GLib.build_filenamev([localDir, 'large.png']);
                writeBytesToPath(largePngPath, largePngBytes);

                // Corrupt payload with valid PNG magic header so it passes header check but fails decode
                const corruptPngPath = GLib.build_filenamev([localDir, 'corrupt.png']);
                const corruptBytes = new Uint8Array([
                    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
                    0x00, 0x00, 0x00, 0x0d, 0xff, 0xff, 0xff, 0xff,
                ]);
                writeBytesToPath(corruptPngPath, corruptBytes);

                const svc = new ShelfThumbnailService(tracker, {
                    imagesDir,
                    cacheDir,
                    cleanupStaleOnInit: false,
                });

                // Corrupt PNG returns null and leaves no partial files
                assertEqual(
                    await withTimeout(
                        svc.loadThumbnail({id: 'c1', kind: 'file', path: corruptPngPath}),
                        10000,
                        'reject corrupt.png'
                    ),
                    null
                );

                // Mid-flight cancellations at staggered timings return null and leave no partial files
                for (const delayMs of [0, 1, 2]) {
                    const cancellable = new Gio.Cancellable();
                    let timeoutId = 0;
                    const promise = svc.loadThumbnail(
                        {id: `cancel-${delayMs}`, kind: 'file', path: largePngPath},
                        {targetSize: 240 + delayMs, cancellable}
                    );
                    if (delayMs === 0) {
                        cancellable.cancel();
                    } else {
                        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
                            timeoutId = 0;
                            cancellable.cancel();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                    try {
                        const res = await withTimeout(
                            promise,
                            10000,
                            `mid-flight cancel large.png (delay=${delayMs}ms)`
                        );
                        assertEqual(res, null);
                    } finally {
                        if (timeoutId)
                            GLib.Source.remove(timeoutId);
                    }
                }

                // Disposing tracker mid-flight also leaves no partial files
                const disposedPromise = svc.loadThumbnail(
                    {id: 'dispose-1', kind: 'file', path: largePngPath},
                    {targetSize: 320}
                );
                tracker.dispose();
                assertEqual(
                    await withTimeout(disposedPromise, 10000, 'mid-flight tracker.dispose() large.png'),
                    null
                );

                assert(
                    await withTimeout(
                        waitForCondition(() => listDirEntries(cacheDir).length === 0, 2000),
                        10000,
                        'wait for empty cacheDir after cancellation/failure'
                    ),
                    `expected empty cacheDir after cancellation/failure, found: ${listDirEntries(cacheDir).join(', ')}`
                );
            } finally {
                if (!tracker.disposed)
                    tracker.dispose();
                removeDirRecursive(tmpRoot);
            }
        } catch (err) {
            print(`::error::shelfPreview error: ${err?.message ?? err}`);
            throw err;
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

    test('ShelfThumbnailService uses off-main-thread async PNG stream encoding and zero-copy chunked reading', () => {
        const thumbSvcSrc = readRepoFile('extensions', 'island', 'services', 'shelfThumbnailService.js');

        // Zero synchronous PNG encoding or sync file I/O
        assert(!thumbSvcSrc.includes('save_to_bufferv'),
            'ShelfThumbnailService must not call synchronous pixbuf.save_to_bufferv()');
        assert(!thumbSvcSrc.includes('writeTempPngAsync'),
            'ShelfThumbnailService must replace writeTempPngAsync() with async stream encoding');
        assert(!thumbSvcSrc.includes('new Uint8Array(totalBytes)'),
            'ShelfThumbnailService must not allocate a merged Uint8Array copy');
        assert(!thumbSvcSrc.includes('bytes.toArray()'),
            'ShelfThumbnailService must not copy full GLib.Bytes chunks via bytes.toArray()');

        // Async stream PNG encoding & zero-copy Gio.MemoryInputStream contracts
        assert(thumbSvcSrc.includes('Gio.MemoryInputStream.new()'),
            'ShelfThumbnailService must construct Gio.MemoryInputStream directly');
        assert(thumbSvcSrc.includes('memStream.add_bytes(bytes)'),
            'ShelfThumbnailService must feed GLib.Bytes chunks directly into Gio.MemoryInputStream.add_bytes()');
        assert(thumbSvcSrc.includes('targetFile.replace_async('),
            'ShelfThumbnailService must open temp files with targetFile.replace_async()');
        assert(thumbSvcSrc.includes('Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION'),
            'ShelfThumbnailService must preserve PRIVATE | REPLACE_DESTINATION flags');
        assert(thumbSvcSrc.includes('pixbuf.save_to_streamv_async('),
            'ShelfThumbnailService must encode PNGs asynchronously via pixbuf.save_to_streamv_async()');
        assert(thumbSvcSrc.includes('GdkPixbuf.Pixbuf.save_to_stream_finish('),
            'ShelfThumbnailService must finish stream encoding with GdkPixbuf.Pixbuf.save_to_stream_finish()');
        assert(thumbSvcSrc.includes('outStream.close_async('),
            'ShelfThumbnailService must close output streams asynchronously');
    });

    test('ShelfSectionView gates thumbnail loading on _expandedVisible and recovers cleanly on fast collapse/re-expand', () => {
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');

        // Pooled slot tracks pendingThumbItem and clears it in all cleanup paths
        assert(sectionSrc.includes('pendingThumbItem: null,'),
            'ShelfSectionView._createPooledSlot() must initialize pendingThumbItem: null');

        const cancelMatch = sectionSrc.match(/_cancelSlotThumbnail\(slot\)\s*\{[\s\S]*?\n    \}/);
        assert(cancelMatch && cancelMatch[0].includes('slot.pendingThumbItem = null;'),
            '_cancelSlotThumbnail() must clear slot.pendingThumbItem');

        const disposeMatch = sectionSrc.match(/_disposeSlotPool\(\)\s*\{[\s\S]*?\n    \}/);
        assert(disposeMatch && disposeMatch[0].includes('slot.pendingThumbItem = null;'),
            '_disposeSlotPool() must clear slot.pendingThumbItem');

        const hideAllMatch = sectionSrc.match(/_hideAllSlots\(\)\s*\{[\s\S]*?\n    \}/);
        assert(hideAllMatch && hideAllMatch[0].includes('slot.pendingThumbItem = null;'),
            '_hideAllSlots() must clear slot.pendingThumbItem');

        const syncSlotsMatch = sectionSrc.match(/_syncSlots\(\)\s*\{[\s\S]*?\n    \}/);
        assert(syncSlotsMatch && syncSlotsMatch[0].includes('slot.pendingThumbItem = null;'),
            '_syncSlots() hidden-slot cleanup must clear slot.pendingThumbItem');

        // _loadSlotThumbnail() defers while collapsed and guards async resolution on _expandedVisible
        const loadMatch = sectionSrc.match(/_loadSlotThumbnail\(slot, item\)\s*\{[\s\S]*?\n    \}/);
        assert(loadMatch, 'ShelfSectionView must define _loadSlotThumbnail(slot, item)');
        const loadBody = loadMatch[0];
        const guardIdx = loadBody.indexOf('if (!this._expandedVisible)');
        const callIdx = loadBody.indexOf('this._thumbnailService.loadThumbnail(');
        assert(guardIdx !== -1 && callIdx !== -1 && guardIdx < callIdx,
            '_loadSlotThumbnail() must guard on !this._expandedVisible before calling loadThumbnail()');
        assert(loadBody.includes('slot.pendingThumbItem = item;'),
            '_loadSlotThumbnail() must store slot.pendingThumbItem = item while collapsed');
        assert(loadBody.includes('slot.pendingThumbItem = null;'),
            '_loadSlotThumbnail() must clear slot.pendingThumbItem when loading');
        assert(
            loadBody.includes('this._destroyed || !this._expandedVisible ||') &&
            loadBody.includes('thumbScope.disposed || slot.thumbRequestToken !== token'),
            '_loadSlotThumbnail() .then() callback must guard on _expandedVisible, _destroyed, thumbScope.disposed, and token'
        );

        // setVisible() cancels and re-queues in-flight loads on hide and flushes pending loads on show
        const setVisibleMatch = sectionSrc.match(/setVisible\(visible\)\s*\{[\s\S]*?\n    \}/);
        assert(setVisibleMatch, 'ShelfSectionView must define setVisible(visible)');
        const setVisibleBody = setVisibleMatch[0];
        assert(setVisibleBody.includes('if (slot.thumbScope !== null)'),
            'setVisible(false) must only cancel and re-queue slots with an in-flight load');
        assert(setVisibleBody.includes('this._cancelSlotThumbnail(slot);'),
            'setVisible(false) must cancel in-flight thumbnail loads');
        assert(setVisibleBody.includes('slot.pendingThumbItem = inFlightItem;'),
            'setVisible(false) must re-store pendingThumbItem for cancelled in-flight loads');
        assert(setVisibleBody.includes('this._flushPendingThumbnails();'),
            'setVisible(true) must call _flushPendingThumbnails()');

        const flushMatch = sectionSrc.match(/_flushPendingThumbnails\(\)\s*\{[\s\S]*?\n    \}/);
        assert(flushMatch, 'ShelfSectionView must define _flushPendingThumbnails()');
        const flushBody = flushMatch[0];
        assert(
            flushBody.includes('!this._expandedVisible') &&
            flushBody.includes('!this._thumbnailService') &&
            flushBody.includes('!this._slotsScope'),
            '_flushPendingThumbnails() must guard on _expandedVisible, _thumbnailService, and _slotsScope'
        );
        assert(flushBody.includes('this._loadSlotThumbnail(slot, pendingItem);'),
            '_flushPendingThumbnails() must trigger _loadSlotThumbnail() for pending visible slots');
    });
});
