/**
 * tests/shelfExtension.test.js
 *
 * Unit and architectural contract tests for Nomon Shelf (shelf@nomon.local)
 * and its decoupled Nomon Island integration.
 */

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
    buildTextPreview,
    createShelfItem,
    DEFAULT_MAX_IMAGE_BYTES,
    DEFAULT_SLOTS,
    isLinkText,
    ITEM_KINDS,
    MAX_FILE_URI_LENGTH,
    MAX_LABEL_INPUT_LENGTH,
    MAX_SLOTS,
    MAX_TEXT_BYTES,
    MIN_SLOTS,
    parseUriList,
    validateBase64ImageInput,
    validateFileUri,
    validateImagePayload,
    verifyImageMagicBytes,
} from '../extensions/shelf/logic/shelfItemLogic.js';
import {
    MAX_BATCH_FILE_URIS,
    addItemToShelf,
    buildBatchCopyPayload,
    buildBatchCopyPlan,
    buildSessionToken,
    clampSlotCount,
    clearShelfItems,
    collectBatchFileUris,
    computeNextExpiryDelaySeconds,
    deserializeShelfState,
    findOrphanImageFiles,
    formatDropRejectionMessage,
    formatGnomeCopiedFilesPayload,
    markMissingFiles,
    moveItemToSlot,
    normalizeOverflowPolicy,
    projectShelfDbusState,
    pruneExpiredShelfItems,
    removeItemById,
    resizeShelfCapacity,
    serializeShelfState,
    serializeStateIfChanged,
    shouldClearOnLogoutHydrate,
    togglePinItem,
} from '../extensions/shelf/logic/shelfStoreLogic.js';
import {OPEN_PREFERENCES_COOLDOWN_MS, ShelfDbusService} from '../extensions/shelf/services/shelfDbusService.js';
import {ShelfManagerService} from '../extensions/shelf/services/shelfManagerService.js';
import {ShelfStorageService} from '../extensions/shelf/services/shelfStorageService.js';
import {
    canAcceptShelfDrop,
    computeDropShelfRect,
    computeShelfSlotSignature,
    dispatchDndPayload,
    dispatchInternalDndSource,
    formatShelfActionStatus,
    isPointerInShelfDropZone,
    MAX_SHELF_SLOTS,
    normalizeShelfRemoteState,
    parseDroppedPayloadText,
    resolveShelfBatchActionsState,
    resolveSlotIndexAtX,
    ShelfDragStateMachine,
    ShelfExternalDropCoordinator,
    shouldRemoveItemOnDragOut,
    shouldShowExpandedShelf,
} from '../extensions/island/logic/shelfDropLogic.js';
import {DndTransferService} from '../extensions/island/services/dndTransferService.js';
import {BoundedOutputStream} from '../extensions/island/ui/boundedOutputStream.js';
import {
    canHoverExpand,
    resolveMicroCapsuleState,
    shouldRestInMicroCapsule,
} from '../extensions/island/logic/fullscreenPolicy.js';
import {
    CompanionRegistry,
    createCompanionDescriptors,
} from '../extensions/island/services/companionRegistry.js';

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

    const info = dir.query_info(
        'standard::type,standard::is-symlink',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null
    );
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

    dir.delete(null);
}

describe('Nomon Shelf - Pure Item Parsing & Validation Logic', () => {
    test('validateFileUri() accepts valid local file:// URIs and rejects remote/unsafe schemes', () => {
        const local = validateFileUri('file:///home/user/My%20Report.pdf');
        assertEqual(local.valid, true);
        assertEqual(local.path, '/home/user/My Report.pdf');
        assertEqual(local.displayName, 'My Report.pdf');

        const localhost = validateFileUri('file://localhost/tmp/notes.txt');
        assertEqual(localhost.valid, true);
        assertEqual(localhost.path, '/tmp/notes.txt');

        assertEqual(validateFileUri('https://example.com/file.pdf').valid, false);
        assertEqual(validateFileUri('http://example.com/a').valid, false);
        assertEqual(validateFileUri('file://remote-host/etc/passwd').valid, false);
        assertEqual(validateFileUri('file:///tmp/bad%00name').valid, false);
        assertEqual(validateFileUri('').valid, false);
        assertEqual(validateFileUri(null).valid, false);
    });

    test('parseUriList() ignores comment and empty lines and filters invalid URIs', () => {
        const uris = parseUriList([
            '# Nautilus drag list',
            'file:///tmp/alpha.txt',
            '',
            'https://not-local.example/ignored',
            'file:///tmp/beta%202.png',
        ].join('\r\n'));

        assertEqual(uris.length, 2);
        assertEqual(uris[0].path, '/tmp/alpha.txt');
        assertEqual(uris[1].path, '/tmp/beta 2.png');
    });

    test('createShelfItem() classifies links offline without network fetches and truncates previews', () => {
        assertEqual(isLinkText('https://gnome.org/design'), true);
        assertEqual(isLinkText('just some notes'), false);
        assert(buildTextPreview('A'.repeat(120)).length <= 48, 'preview should be bounded');

        const linkRes = createShelfItem({
            kind: ITEM_KINDS.TEXT,
            text: 'https://gnome.org/design/hig',
        }, {id: 't1', now: 100});
        assertEqual(linkRes.ok, true);
        assertEqual(linkRes.item.kind, ITEM_KINDS.TEXT);
        assertEqual(linkRes.item.isLink, true);
        assertEqual(linkRes.item.text, 'https://gnome.org/design/hig');

        const emptyRes = createShelfItem({kind: ITEM_KINDS.TEXT, text: '   '});
        assertEqual(emptyRes.ok, false);
    });

    test('validateImagePayload() enforces PNG/JPEG MIME allowlist and 10 MB byte limit', () => {
        assertEqual(validateImagePayload({mimeType: 'image/png', byteLength: 4096}).valid, true);
        assertEqual(validateImagePayload({mimeType: 'image/jpeg', byteLength: 4096}).valid, true);
        assertEqual(validateImagePayload({mimeType: 'image/svg+xml', byteLength: 100}).valid, false);
        assertEqual(validateImagePayload({mimeType: 'image/png', byteLength: DEFAULT_MAX_IMAGE_BYTES + 1}).valid, false);
        assertEqual(validateImagePayload({mimeType: 'image/jpeg', byteLength: 0}).valid, false);
    });

    test('validateFileUri() rejects control chars, BiDi overrides, path traversal, and oversized URIs', () => {
        assertEqual(validateFileUri('file:///tmp/bad\u0007bell.txt').valid, false);
        assertEqual(validateFileUri('file:///tmp/bad\u007fdel.txt').valid, false);
        assertEqual(validateFileUri('file:///tmp/bidi\u202ename.txt').valid, false);
        assertEqual(validateFileUri('file:///tmp/a/../etc/passwd').valid, false);
        assertEqual(validateFileUri('file:///tmp/%2e%2e/secret').valid, false);
        assertEqual(validateFileUri(`file:///tmp/${'a'.repeat(MAX_FILE_URI_LENGTH)}`).valid, false);
    });

    test('createShelfItem() enforces untrimmed whitespace, UTF-8 byte cap, NUL rejection, and label cap', () => {
        const oversizedWhitespace = ' '.repeat(MAX_TEXT_BYTES * 2 + 10) + 'hi';
        assertEqual(createShelfItem({kind: ITEM_KINDS.TEXT, text: oversizedWhitespace}).ok, false);

        // 4-byte UTF-8 emoji repeated exceeds MAX_TEXT_BYTES in bytes even when JS length is smaller
        const heavyUtf8 = '🔥'.repeat(Math.floor(MAX_TEXT_BYTES / 3) + 10);
        assertEqual(createShelfItem({kind: ITEM_KINDS.TEXT, text: heavyUtf8}).ok, false);

        assertEqual(createShelfItem({kind: ITEM_KINDS.TEXT, text: 'hello\u0000world'}).ok, false);

        const longLabelRes = createShelfItem({
            kind: ITEM_KINDS.TEXT,
            text: 'short snippet',
            label: 'L'.repeat(MAX_LABEL_INPUT_LENGTH + 200),
        }, {id: 'lbl1', now: 1});
        assertEqual(longLabelRes.ok, true);
        assert(longLabelRes.item.label.length <= 48, 'label should be safely truncated');
    });

    test('validateBase64ImageInput() and verifyImageMagicBytes() enforce pre-decode cap, charset, and PNG/JPEG magic bytes', () => {
        const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00]);
        const validJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
        const badBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x00]);

        assertEqual(verifyImageMagicBytes('image/png', validPng), true);
        assertEqual(verifyImageMagicBytes('image/jpeg', validJpeg), true);
        assertEqual(verifyImageMagicBytes('image/jpeg', validPng), false);
        assertEqual(verifyImageMagicBytes('image/png', validJpeg), false);
        assertEqual(verifyImageMagicBytes('image/png', badBytes), false);
        assertEqual(verifyImageMagicBytes('image/png', new Uint8Array([0x89, 0x50])), false);

        const smallB64 = GLib.base64_encode(validPng);
        assertEqual(validateBase64ImageInput('image/png', smallB64, 1024).valid, true);
        assertEqual(validateBase64ImageInput('image/svg+xml', smallB64, 1024).valid, false);
        assertEqual(validateBase64ImageInput('image/png', 'not!valid*base64$$', 1024).valid, false);
        assertEqual(validateBase64ImageInput('image/png', 'A'.repeat(2000), 64).valid, false);
    });

    test('serializeShelfState() / deserializeShelfState() round-trip and drop malformed entries', () => {
        const fileItem = createShelfItem({kind: ITEM_KINDS.FILE, uri: 'file:///tmp/doc.txt'}, {id: 'f1', now: 10}).item;
        const textItem = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'hello world'}, {id: 't1', now: 20}).item;

        const raw = serializeShelfState([fileItem, textItem]);
        const parsed = deserializeShelfState(raw);
        assertEqual(parsed.length, 2);
        assertEqual(parsed[0].id, 'f1');
        assertEqual(parsed[1].id, 't1');

        const noisy = JSON.stringify({
            version: 1,
            items: [fileItem, null, {id: 'bad', kind: 'unknown'}, {id: 'bad-file', kind: 'file', uri: 'https://remote'}],
        });
        const sanitized = deserializeShelfState(noisy);
        assertEqual(sanitized.length, 1);
        assertEqual(sanitized[0].id, 'f1');
    });
});

describe('Nomon Shelf - Slot Capacity, Overflow Policies, Pinning & Orphan Cleanup', () => {
    test('clampSlotCount() and normalizeOverflowPolicy() enforce valid bounds', () => {
        assertEqual(clampSlotCount(undefined), DEFAULT_SLOTS);
        assertEqual(clampSlotCount(1), MIN_SLOTS);
        assertEqual(clampSlotCount(20), MAX_SLOTS);
        assertEqual(clampSlotCount(6), 6);

        assertEqual(normalizeOverflowPolicy('fifo'), 'fifo');
        assertEqual(normalizeOverflowPolicy('reject'), 'reject');
        assertEqual(normalizeOverflowPolicy('invalid'), 'fifo');
    });

    test('addItemToShelf() evicts oldest unpinned item under FIFO and preserves pinned items', () => {
        let items = [];
        for (let i = 1; i <= 3; i++) {
            const item = createShelfItem({kind: ITEM_KINDS.TEXT, text: `item-${i}`}, {id: `id-${i}`, now: i}).item;
            const res = addItemToShelf(items, item, {slotCount: 3, overflowPolicy: 'fifo'});
            assertEqual(res.ok, true);
            items = res.items;
        }

        // Pin id-1 so FIFO must evict id-2 instead
        items = togglePinItem(items, 'id-1').items;
        const item4 = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'item-4'}, {id: 'id-4', now: 4}).item;
        const res4 = addItemToShelf(items, item4, {slotCount: 3, overflowPolicy: 'fifo'});
        assertEqual(res4.ok, true);
        assertEqual(res4.evicted.length, 1);
        assertEqual(res4.evicted[0].id, 'id-2');
        assertDeepEqual(res4.items.map(i => i.id), ['id-1', 'id-4', 'id-3']);
    });

    test('addItemToShelf() rejects when full under reject policy', () => {
        let items = [];
        for (let i = 1; i <= 3; i++) {
            const item = createShelfItem({kind: ITEM_KINDS.TEXT, text: `item-${i}`}, {id: `id-${i}`, now: i}).item;
            items = addItemToShelf(items, item, {slotCount: 3, overflowPolicy: 'reject'}).items;
        }

        const item4 = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'item-4'}, {id: 'id-4', now: 4}).item;
        const rejected = addItemToShelf(items, item4, {slotCount: 3, overflowPolicy: 'reject'});
        assertEqual(rejected.ok, false);
        assertEqual(rejected.reason, 'full');
        assertEqual(rejected.items.length, 3);
    });

    test('resizeShelfCapacity(), removeItemById(), clearShelfItems(), markMissingFiles(), and orphan detection', () => {
        const items = [
            createShelfItem({kind: ITEM_KINDS.FILE, uri: 'file:///tmp/a.txt'}, {id: 'a', now: 1}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'b'}, {id: 'b', now: 2}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'c'}, {id: 'c', now: 3}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'd'}, {id: 'd', now: 4}).item,
        ];

        const marked = markMissingFiles(items, new Set(['a']));
        assertEqual(marked.changed, true);
        assertEqual(marked.items[0].missing, true);

        const shrunk = resizeShelfCapacity(marked.items, 3);
        assertEqual(shrunk.items.length, 3);
        assertEqual(shrunk.evicted.length, 1);
        assertEqual(shrunk.evicted[0].id, 'a');

        const removed = removeItemById(shrunk.items, 'c');
        assert(removed.removed !== null, 'removed item should be returned');
        assertEqual(removed.removed.id, 'c');
        assertDeepEqual(removed.items.map(i => i.id), ['b', 'd']);

        const cleared = clearShelfItems(removed.items);
        assertEqual(cleared.items.length, 0);
        assertEqual(cleared.removed.length, 2);

        const orphans = findOrphanImageFiles(
            ['keep.png', 'stale.jpg'],
            [{kind: ITEM_KINDS.IMAGE, imageFile: 'keep.png'}]
        );
        assertDeepEqual(orphans, ['stale.jpg']);

        const s1 = serializeStateIfChanged(null, {slotCount: 5, items: []});
        assertEqual(s1.changed, true);
        const s2 = serializeStateIfChanged(s1.json, {slotCount: 5, items: []});
        assertEqual(s2.changed, false);
    });

    test('addItemToShelf() handles all-pinned FIFO eviction, explicit targetSlotIndex, and duplicate refresh preserving pinned', () => {
        let items = [
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'one'}, {id: 'id-1', now: 1}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'two'}, {id: 'id-2', now: 2}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'three'}, {id: 'id-3', now: 3}).item,
        ];
        items = togglePinItem(items, 'id-1').items;
        items = togglePinItem(items, 'id-2').items;
        items = togglePinItem(items, 'id-3').items;

        // All-pinned FIFO falls back to evicting the oldest item (id-1)
        const four = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'four'}, {id: 'id-4', now: 4}).item;
        const allPinnedRes = addItemToShelf(items, four, {slotCount: 3, overflowPolicy: 'fifo'});
        assertEqual(allPinnedRes.ok, true);
        assertEqual(allPinnedRes.evicted.length, 1);
        assertEqual(allPinnedRes.evicted[0].id, 'id-1');
        assertDeepEqual(allPinnedRes.items.map(i => i.id), ['id-4', 'id-2', 'id-3']);

        // Duplicate refresh preserves pinned flag
        const dupTwo = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'two'}, {id: 'dup-2', now: 5}).item;
        const dupRes = addItemToShelf(allPinnedRes.items, dupTwo, {slotCount: 3, overflowPolicy: 'fifo'});
        assertEqual(dupRes.ok, true);
        assertEqual(dupRes.item.id, 'id-2');
        assertEqual(dupRes.item.pinned, true);

        // Explicit targetSlotIndex replaces an unpinned slot directly
        const five = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'five'}, {id: 'id-5', now: 6}).item;
        const targetRes = addItemToShelf(dupRes.items, five, {
            slotCount: 3,
            overflowPolicy: 'fifo',
            targetSlotIndex: 0,
        });
        assertEqual(targetRes.ok, true);
        assertEqual(targetRes.evicted[0].id, 'id-4');
        assertDeepEqual(targetRes.items.map(i => i.id), ['id-5', 'id-2', 'id-3']);
    });

    test('clearShelfItems({keepPinned: true}) and resizeShelfCapacity() preserve pinned items', () => {
        let items = [
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'p1'}, {id: 'p1', now: 1}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'u1'}, {id: 'u1', now: 2}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'p2'}, {id: 'p2', now: 3}).item,
            createShelfItem({kind: ITEM_KINDS.TEXT, text: 'u2'}, {id: 'u2', now: 4}).item,
        ];
        items = togglePinItem(items, 'p1').items;
        items = togglePinItem(items, 'p2').items;

        const shrunk = resizeShelfCapacity(items, 3);
        assertEqual(shrunk.items.length, 3);
        assertEqual(shrunk.evicted.length, 1);
        assertEqual(shrunk.evicted[0].id, 'u1');
        assert(shrunk.items.some(i => i.id === 'p1') && shrunk.items.some(i => i.id === 'p2'),
            'pinned items must survive capacity shrink');

        const kept = clearShelfItems(items, {keepPinned: true});
        assertDeepEqual(kept.items.map(i => i.id), ['p1', 'p2']);
        assertDeepEqual(kept.removed.map(i => i.id), ['u1', 'u2']);
    });
});

describe('Nomon Shelf - ShelfStorageService Runtime Persistence & Symlink Hardening', () => {
    test('handles missing file, save/load round-trip, corrupt JSON, symlink rejection, oversized image, path traversal, and orphan cleanup', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-test-XXXXXX');
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});

            // Missing items.json returns []
            const initial = await storage.loadItems();
            assertDeepEqual(initial, []);

            // Valid save + load round-trip
            const textItem = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'persisted'}, {id: 's1', now: 10}).item;
            await storage.saveItems([textItem]);
            const loaded = await storage.loadItems();
            assertEqual(loaded.length, 1);
            assertEqual(loaded[0].id, 's1');
            assertEqual(loaded[0].text, 'persisted');

            // Corrupt JSON returns []
            const stateFile = Gio.File.new_for_path(storage.statePath);
            stateFile.replace_contents(
                new TextEncoder().encode('{not valid json'),
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
            assertDeepEqual(await storage.loadItems(), []);

            // Symlink items.json is rejected
            stateFile.delete(null);
            const targetPath = GLib.build_filenamev([tmpDir, 'real-items.json']);
            Gio.File.new_for_path(targetPath).replace_contents(
                new TextEncoder().encode(serializeShelfState([textItem])),
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
            stateFile.make_symbolic_link(targetPath, null);
            assertDeepEqual(await storage.loadItems(), []);
            stateFile.delete(null);

            // Path traversal & invalid extension rejected in getImagePath and saveImageBytes
            assertEqual(storage.getImagePath('../escape.png'), null);
            assertEqual(storage.getImagePath('nested/img.png'), null);
            assertEqual(storage.getImagePath('vector.svg'), null);
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            assertEqual(await storage.saveImageBytes('../escape.png', pngBytes), null);

            // Save image, verify loadImageBytes, oversized cap, and symlink rejection
            assertEqual(await storage.saveImageBytes('keep_1.png', pngBytes), 'keep_1.png');
            assertEqual(await storage.saveImageBytes('orphan_2.jpg', pngBytes), 'orphan_2.jpg');

            const okBytes = await storage.loadImageBytes('keep_1.png', 1024);
            assert(okBytes !== null && okBytes.get_size() === pngBytes.length, 'valid image should load');
            assertEqual(await storage.loadImageBytes('keep_1.png', 4), null, 'oversized image must be rejected');

            const symImgPath = GLib.build_filenamev([storage.imagesDir, 'sym_3.png']);
            Gio.File.new_for_path(symImgPath).make_symbolic_link(targetPath, null);
            assertEqual(await storage.loadImageBytes('sym_3.png', 1024), null, 'symlinked image must be rejected');

            // Orphan image cleanup deletes regular unreferenced images while keeping active ones and skipping symlinks
            const removed = await storage.cleanupOrphanImages([{kind: ITEM_KINDS.IMAGE, imageFile: 'keep_1.png'}]);
            assert(removed.includes('orphan_2.jpg'), 'orphan_2.jpg should be removed');
            assert(!removed.includes('sym_3.png'), 'symlinked sym_3.png must not be deleted');
            assert(!removed.includes('keep_1.png'), 'keep_1.png must be retained');
            assert(Gio.File.new_for_path(storage.getImagePath('keep_1.png')).query_exists(null),
                'keep_1.png should remain on disk');
            assert(!Gio.File.new_for_path(storage.getImagePath('orphan_2.jpg')).query_exists(null),
                'orphan_2.jpg should be deleted from disk');
            assert(Gio.File.new_for_path(symImgPath).query_info(
                'standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            ).get_is_symlink(), 'symlinked sym_3.png should remain untouched by deleteImages()');
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('cleanupOrphanImages() and deleteImages() refuse symlinked images/ and baseDir directories', async () => {
        const tmpRoot = GLib.dir_make_tmp('nomon-shelf-symlink-dir-XXXXXX');
        try {
            const victimDir = GLib.build_filenamev([tmpRoot, 'victim']);
            GLib.mkdir_with_parents(victimDir, 0o700);
            const victimImgPath = GLib.build_filenamev([victimDir, 'precious_1.png']);
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 9, 8, 7]);
            Gio.File.new_for_path(victimImgPath).replace_contents(
                pngBytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );

            // Case 1: images/ is a symlink to victimDir
            const baseWithSymImages = GLib.build_filenamev([tmpRoot, 'base-sym-images']);
            GLib.mkdir_with_parents(baseWithSymImages, 0o700);
            Gio.File.new_for_path(GLib.build_filenamev([baseWithSymImages, 'images']))
                .make_symbolic_link(victimDir, null);

            const storage1 = new ShelfStorageService({baseDir: baseWithSymImages});
            const removed1 = await storage1.cleanupOrphanImages([]);
            assertDeepEqual(removed1, [], 'cleanupOrphanImages() must delete zero files in symlinked images/');
            assertDeepEqual(await storage1.deleteImages(['precious_1.png']), [],
                'deleteImages() must refuse symlinked images/');
            assert(Gio.File.new_for_path(victimImgPath).query_exists(null),
                'file in symlinked victim directory must remain untouched');

            // Case 2: baseDir itself is a symlink to a real directory containing images/
            const realBase = GLib.build_filenamev([tmpRoot, 'real-base']);
            const realImages = GLib.build_filenamev([realBase, 'images']);
            GLib.mkdir_with_parents(realImages, 0o700);
            const realImgPath = GLib.build_filenamev([realImages, 'kept_2.png']);
            Gio.File.new_for_path(realImgPath).replace_contents(
                pngBytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
            const symBase = GLib.build_filenamev([tmpRoot, 'sym-base']);
            Gio.File.new_for_path(symBase).make_symbolic_link(realBase, null);

            const storage2 = new ShelfStorageService({baseDir: symBase});
            const removed2 = await storage2.cleanupOrphanImages([]);
            assertDeepEqual(removed2, [], 'cleanupOrphanImages() must delete zero files when baseDir is a symlink');
            assertDeepEqual(await storage2.deleteImages(['kept_2.png']), [],
                'deleteImages() must refuse symlinked baseDir');
            assert(Gio.File.new_for_path(realImgPath).query_exists(null),
                'file under symlinked baseDir must remain untouched');
        } finally {
            removeDirRecursive(tmpRoot);
        }
    });

    test('ShelfManagerService.addImageBase64() deletes orphaned file directly when disposed during saveImageBytes()', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-disposed-img-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            let writtenFilename = null;
            const originalSave = storage.saveImageBytes.bind(storage);
            storage.saveImageBytes = async (filename, bytes, cancellable) => {
                const res = await originalSave(filename, bytes, cancellable);
                writtenFilename = res;
                // Simulate extension disable/dispose racing right after file write completes
                tracker.dispose();
                return res;
            };

            const manager = new ShelfManagerService(tracker, null, storage);
            const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            const result = await manager.addImageBase64('image/png', GLib.base64_encode(validPng), 'Race.png', 0);
            assertEqual(result.ok, false);
            assertEqual(result.reason, 'disposed');
            assert(writtenFilename !== null, 'saveImageBytes should have written the image file');
            const imagePath = storage.getImagePath(writtenFilename);
            assert(!Gio.File.new_for_path(imagePath).query_exists(null),
                'orphaned image file must be deleted directly even after tracker.dispose()');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });
});

describe('Nomon Shelf - Trust Boundary Hardening, Rate Limiting & Lifecycle', () => {
    test('buildTextPreview() strips BiDi override/isolation and control characters while preserving whitespace', () => {
        const dirty = 'Hello\u202e\u202aWorld\u2066\u2069\u0007\u001b\u007f!\nNext\tLine';
        assertEqual(buildTextPreview(dirty), 'HelloWorld! Next Line');
        assertEqual(buildTextPreview('\u202e\u2066\u0000\u0007\u007f'), '');

        const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        const imgRes = createShelfItem({
            kind: ITEM_KINDS.IMAGE,
            mimeType: 'image/png',
            imageFile: 'img_1.png',
            byteLength: validPng.length,
            label: '\u202e\u2066\u0007',
        }, {id: 'img-bidi', now: 1});
        assertEqual(imgRes.ok, true);
        assertEqual(imgRes.item.label, 'Image.png', 'BiDi-only image label should fall back cleanly');
    });

    test('parseDroppedPayloadText() deduplicates file:// URIs and caps at MAX_SHELF_SLOTS', () => {
        const lines = [];
        for (let i = 0; i < 200; i++) {
            lines.push(`file:///tmp/item-${i % 25}.txt`);
            if (i % 10 === 0)
                lines.push('# comment line');
        }

        const parsed = parseDroppedPayloadText(lines.join('\r\n'));
        assertEqual(parsed.kind, 'file');
        assertEqual(parsed.values.length, MAX_SHELF_SLOTS,
            'file URI list must be capped at MAX_SHELF_SLOTS');
        assertEqual(new Set(parsed.values).size, parsed.values.length,
            'file URI list must be deduplicated');
        assertDeepEqual(parsed.values.slice(0, 3), [
            'file:///tmp/item-0.txt',
            'file:///tmp/item-1.txt',
            'file:///tmp/item-2.txt',
        ]);

        // Duplicate-heavy small list deduplicates cleanly
        const deduped = parseDroppedPayloadText(
            'file:///tmp/a.txt\nfile:///tmp/a.txt\nfile:///tmp/b.txt\nfile:///tmp/a.txt'
        );
        assertDeepEqual(deduped.values, ['file:///tmp/a.txt', 'file:///tmp/b.txt']);

        // Explicit cap above MAX_SHELF_SLOTS is still clamped to MAX_SHELF_SLOTS
        const overCap = parseDroppedPayloadText(lines.join('\n'), 50);
        assertEqual(overCap.values.length, MAX_SHELF_SLOTS);

        // Explicit smaller cap is respected
        const smallCap = parseDroppedPayloadText(lines.join('\n'), 3);
        assertEqual(smallCap.values.length, 3);

        // x-special/gnome-copied-files copy/cut leading action line with file:// URIs
        const gnomeCopy = parseDroppedPayloadText('copy\nfile:///tmp/one.txt\nfile:///tmp/two.txt\nfile:///tmp/one.txt');
        assertEqual(gnomeCopy.kind, 'file');
        assertDeepEqual(gnomeCopy.values, ['file:///tmp/one.txt', 'file:///tmp/two.txt']);

        const gnomeCut = parseDroppedPayloadText('cut\r\nfile:///tmp/moved.pdf\r\n');
        assertEqual(gnomeCut.kind, 'file');
        assertDeepEqual(gnomeCut.values, ['file:///tmp/moved.pdf']);

        // Plain text starting with copy/cut without file:// URIs remains text
        assertDeepEqual(parseDroppedPayloadText('copy'), {kind: 'text', values: ['copy']});
        assertDeepEqual(parseDroppedPayloadText('cut\nnot a file uri'), {
            kind: 'text',
            values: ['cut\nnot a file uri'],
        });
    });

    test('normalizeShelfRemoteState() caps items array at MAX_SHELF_SLOTS', () => {
        const manyItems = [];
        for (let i = 0; i < 40; i++)
            manyItems.push({id: `item-${i}`, kind: 'text', label: `L${i}`, text: `T${i}`});

        const normalized = normalizeShelfRemoteState({
            slotCount: 5,
            items: manyItems,
        });
        assertEqual(normalized.available, true);
        assertEqual(normalized.items.length, MAX_SHELF_SLOTS,
            'remote state items must be capped at MAX_SHELF_SLOTS');
        assertEqual(normalized.usedSlots, MAX_SHELF_SLOTS);
        assertEqual(normalized.items[0].id, 'item-0');
        assertEqual(normalized.items[MAX_SHELF_SLOTS - 1].id, `item-${MAX_SHELF_SLOTS - 1}`);
    });

    test('BoundedOutputStream enforces byte cap during async splice and cancels Gio.Cancellable on overflow', async () => {
        // Within exact boundary succeeds
        const okPayload = new Uint8Array(32);
        for (let i = 0; i < okPayload.length; i++)
            okPayload[i] = i + 1;
        const okCancellable = new Gio.Cancellable();
        const okStream = new BoundedOutputStream(32, okCancellable);
        const okSrc = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(okPayload));

        await new Promise((resolve, reject) => {
            okStream.splice_async(
                okSrc,
                Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
                GLib.PRIORITY_DEFAULT,
                okCancellable,
                (st, res) => {
                    try {
                        st.splice_finish(res);
                        resolve();
                    } catch (err) {
                        reject(err);
                    }
                }
            );
        });
        assertEqual(okStream.exceeded, false);
        assertEqual(okCancellable.is_cancelled(), false);
        const collected = okStream.toUint8Array();
        assertEqual(collected.length, 32);
        assertEqual(collected[0], 1);
        assertEqual(collected[31], 32);

        // Exceeding limit aborts transfer, cancels cancellable, and releases buffered chunks
        const bigPayload = new Uint8Array(64 * 1024);
        const overCancellable = new Gio.Cancellable();
        const overStream = new BoundedOutputStream(1024, overCancellable);
        const overSrc = Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bigPayload));

        let spliceFailed = false;
        await new Promise(resolve => {
            overStream.splice_async(
                overSrc,
                Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET,
                GLib.PRIORITY_DEFAULT,
                overCancellable,
                (st, res) => {
                    try {
                        st.splice_finish(res);
                    } catch {
                        spliceFailed = true;
                    }
                    resolve();
                }
            );
        });
        assertEqual(spliceFailed, true, 'oversized splice must fail');
        assertEqual(overStream.exceeded, true, 'stream must mark exceeded=true');
        assertEqual(overCancellable.is_cancelled(), true, 'overflow must cancel linked Gio.Cancellable');
        assertEqual(overStream.toUint8Array().length, 0, 'overflow must discard buffered bytes');
    });

    test('ShelfDbusService enforces in-process mutation concurrency and rate limiting', async () => {
        const tracker = new ResourceTracker();
        try {
            let fakeNow = 1000;
            const pendingResolvers = [];
            let addTextCount = 0;

            const svc = new ShelfDbusService(tracker, {
                autoExport: false,
                maxConcurrentMutations: 2,
                maxMutationsPerWindow: 4,
                rateWindowMs: 500,
                nowMs: () => fakeNow,
                getState: () => ({slotCount: 5, items: []}),
                onAddText: text => {
                    addTextCount += 1;
                    return {ok: true, text};
                },
                onAddFileUri: () => new Promise(resolve => {
                    pendingResolvers.push(() => resolve({ok: true}));
                }),
                onRemoveItem: () => true,
            });

            const replies = [];
            const makeInvocation = () => ({
                return_value: variant => {
                    const [json] = variant.deepUnpack();
                    replies.push(JSON.parse(json));
                },
            });

            // Start 2 concurrent async mutations (fills concurrency cap of 2)
            svc._impl.AddFileUriAsync(['file:///tmp/1.txt', -1], makeInvocation());
            svc._impl.AddFileUriAsync(['file:///tmp/2.txt', -1], makeInvocation());

            // 3rd concurrent async mutation is immediately throttled
            svc._impl.AddFileUriAsync(['file:///tmp/3.txt', -1], makeInvocation());
            assertEqual(replies.length, 1);
            assertEqual(replies[0].ok, false);
            assertEqual(replies[0].reason, 'rate-limited');

            // Read-only GetState remains unthrottled even at concurrency limit
            assertEqual(JSON.parse(svc._impl.GetState()).slotCount, 5);

            // Allow microtasks to enter onAddFileUri handlers, then resolve both in-flight mutations
            await Promise.resolve();
            assertEqual(pendingResolvers.length, 2, 'two async mutations should be in flight');
            while (pendingResolvers.length > 0)
                pendingResolvers.shift()();
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
            assertEqual(replies.length, 3);
            assertEqual(replies[1].ok, true);
            assertEqual(replies[2].ok, true);

            // 2 mutations already consumed in window; 2 more sync mutations succeed, 5th is rate-limited
            assertEqual(JSON.parse(svc._impl.AddText('a', -1)).ok, true);
            assertEqual(JSON.parse(svc._impl.AddText('b', -1)).ok, true);
            const throttledText = JSON.parse(svc._impl.AddText('c', -1));
            assertEqual(throttledText.ok, false);
            assertEqual(throttledText.reason, 'rate-limited');
            assertEqual(svc._impl.RemoveItem('id-1'), false);
            assertEqual(addTextCount, 2);

            // Advancing past the rate window allows mutations again
            fakeNow += 600;
            assertEqual(JSON.parse(svc._impl.AddText('after-window', -1)).ok, true);
            assertEqual(addTextCount, 3);
        } finally {
            tracker.dispose();
        }
    });

    test('child ResourceTracker scope prevents signal accumulation across repeated slot rebuilds', () => {
        const tracker = new ResourceTracker();
        try {
            const tooltipScope = tracker.createScope();
            const makeFakeActor = () => {
                let nextId = 1;
                const handlers = new Map();
                return {
                    connect: (_sig, cb) => {
                        const id = nextId++;
                        handlers.set(id, cb);
                        return id;
                    },
                    disconnect: id => handlers.delete(id),
                    handlerCount: () => handlers.size,
                };
            };
            const attachTooltip = (actor, {scope = null} = {}) => {
                const target = scope ?? tooltipScope;
                for (const sig of ['notify::hover', 'key-focus-in', 'key-focus-out', 'clicked', 'button-press-event', 'notify::visible', 'destroy'])
                    target.connect(actor, sig, () => {});
            };

            // Permanent button attaches to tooltipScope
            attachTooltip(makeFakeActor());
            const baselineSignals = tooltipScope._signals.length;
            assertEqual(baselineSignals, 7);

            // Simulate 10 _rebuildSlots() cycles attaching activateBtn, pinBtn, removeBtn with {scope: slotsScope}
            let slotsScope = null;
            for (let cycle = 0; cycle < 10; cycle++) {
                slotsScope?.dispose();
                slotsScope = tracker.createScope();
                for (let slot = 0; slot < 5; slot++) {
                    attachTooltip(makeFakeActor(), {scope: slotsScope});
                    attachTooltip(makeFakeActor(), {scope: slotsScope});
                    attachTooltip(makeFakeActor(), {scope: slotsScope});
                }
            }

            assertEqual(tooltipScope._signals.length, baselineSignals,
                'parent tooltip scope must not accumulate signals across slot rebuilds');
            assertEqual(slotsScope._signals.length, 5 * 3 * 7,
                'active slotsScope should hold only current cycle signals');

            slotsScope.dispose();
            assertEqual(slotsScope._signals.length, 0);
        } finally {
            tracker.dispose();
        }
    });
});

describe('Nomon Island - Shelf Drop Logic, Micro-Capsule Preservation & Companion Decoupling', () => {
    test('ShelfDragStateMachine preserves exact pre-drag resting state across drop, leave, and Esc cancel', () => {
        const machine = new ShelfDragStateMachine();

        // Resting in micro-capsule -> drag reveals compact pill -> leave restores micro-capsule
        const b1 = machine.beginDrag({wasMicroCapsule: true, slotCount: 5});
        assertEqual(b1.changed, true);
        assertEqual(b1.revealCompactPill, true);
        assertEqual(machine.active, true);
        assertEqual(machine.setHoveredSlot(2), true);
        assertEqual(machine.hoveredSlotIndex, 2);

        const e1 = machine.endDrag('leave');
        assertEqual(e1.changed, true);
        assertEqual(e1.restoreMicroCapsule, true);
        assertEqual(machine.active, false);
        assertEqual(machine.hoveredSlotIndex, -1);

        // Resting in normal compact pill -> Esc cancel returns to normal compact pill
        const b2 = machine.beginDrag({wasMicroCapsule: false, slotCount: 6});
        assertEqual(b2.revealCompactPill, false);
        // Re-entrant beginDrag is ignored while active
        assertEqual(machine.beginDrag({wasMicroCapsule: true, slotCount: 6}).changed, false);
        // Out-of-range setHoveredSlot resets/ignores invalid indices
        assertEqual(machine.setHoveredSlot(3), true);
        assertEqual(machine.setHoveredSlot(99), true);
        assertEqual(machine.hoveredSlotIndex, -1);
        assertEqual(machine.setHoveredSlot(-5), false);
        const e2 = machine.endDrag('cancel');
        assertEqual(e2.restoreMicroCapsule, false);
        // Inactive endDrag is a no-op
        assertEqual(machine.endDrag('drop').changed, false);

        // Drop reason restores micro-capsule when drag started from micro-capsule
        assertEqual(machine.beginDrag({wasMicroCapsule: true, slotCount: 5}).changed, true);
        const e3 = machine.endDrag('drop');
        assertEqual(e3.changed, true);
        assertEqual(e3.reason, 'drop');
        assertEqual(e3.restoreMicroCapsule, true);
    });

    test('fullscreenPolicy temporarily expands micro-capsule and blocks hover-expand while shelfDragActive is true', () => {
        assertEqual(
            shouldRestInMicroCapsule({microPillMode: true, mode: 'compact', shelfDragActive: false}),
            true
        );
        assertEqual(
            shouldRestInMicroCapsule({microPillMode: true, mode: 'compact', shelfDragActive: true}),
            false
        );
        assertEqual(
            canHoverExpand({
                mode: 'compact',
                hoverExpandEnabled: true,
                hoverSuppressUntil: 0,
                nowUs: 1000,
                shelfDragActive: true,
            }),
            false
        );
        assertEqual(
            canHoverExpand({
                mode: 'compact',
                hoverExpandEnabled: true,
                hoverSuppressUntil: 0,
                nowUs: 1000,
                shelfDragActive: false,
            }),
            true
        );

        const duringDrag = resolveMicroCapsuleState({
            userMicroPillMode: true,
            mode: 'compact',
            shelfDragActive: true,
        });
        assertEqual(duringDrag.shouldRestMicro, false);

        const afterDrag = resolveMicroCapsuleState({
            userMicroPillMode: true,
            mode: 'compact',
            shelfDragActive: false,
        });
        assertEqual(afterDrag.shouldRestMicro, true);
    });

    test('shouldShowExpandedShelf(), shouldRemoveItemOnDragOut(), drop-zone hit-test, and slot math', () => {
        assertEqual(shouldShowExpandedShelf(null), false);
        assertEqual(shouldShowExpandedShelf({available: false, items: [{id: '1'}]}), false);
        assertEqual(shouldShowExpandedShelf({available: true, items: []}), false);
        assertEqual(shouldShowExpandedShelf({available: true, items: [{id: '1'}]}), true);

        assertEqual(shouldRemoveItemOnDragOut({id: '1', pinned: false}), true);
        assertEqual(shouldRemoveItemOnDragOut({id: '1', pinned: true}), false);
        assertEqual(shouldRemoveItemOnDragOut({id: '1', pinned: false}, {shiftPressed: true}), false);
        assertEqual(shouldRemoveItemOnDragOut({id: '1', pinned: false}, {removeOnDragOut: false}), false);

        const anchor = {x: 800, y: 8, width: 320, height: 34};
        const monitor = {x: 0, y: 0, width: 1920, height: 1080};
        const drawer = computeDropShelfRect(anchor, monitor, 5, 1);
        assert(drawer.y > anchor.y + anchor.height, 'drawer should sit directly beneath pill');
        assertEqual(isPointerInShelfDropZone(900, 20, anchor, drawer), true);
        assertEqual(isPointerInShelfDropZone(100, 600, anchor, drawer), false);
        assertEqual(resolveSlotIndexAtX(drawer.x + 10, drawer.x, drawer.width, 5), 0);
        assertEqual(resolveSlotIndexAtX(drawer.x + drawer.width - 10, drawer.x, drawer.width, 5), 4);

        const parsedFiles = parseDroppedPayloadText('file:///tmp/a.txt\nfile:///tmp/b.txt');
        assertEqual(parsedFiles.kind, 'file');
        assertEqual(parsedFiles.values.length, 2);

        const parsedText = parseDroppedPayloadText('hello shelf');
        assertEqual(parsedText.kind, 'text');
        assertEqual(parsedText.values[0], 'hello shelf');

        // computeDropShelfRect clamps width and y within narrow/low monitor bounds
        const narrowMonitor = {x: 100, y: 50, width: 320, height: 240};
        const lowAnchor = {x: 120, y: 260, width: 200, height: 32};
        const clamped = computeDropShelfRect(lowAnchor, narrowMonitor, 8, 1);
        assert(clamped.width <= narrowMonitor.width, 'drawer width must not exceed monitor width');
        assert(clamped.x >= narrowMonitor.x, 'drawer x must stay inside monitor left bound');
        assert(clamped.x + clamped.width <= narrowMonitor.x + narrowMonitor.width,
            'drawer right edge must stay inside monitor right bound');
        assert(clamped.y >= narrowMonitor.y, 'drawer y must stay inside monitor top bound');
        assert(clamped.y + clamped.height <= narrowMonitor.y + narrowMonitor.height,
            'drawer bottom edge must stay inside monitor bottom bound');
    });

    test('CompanionRegistry handles Shelf descriptor with null sectionKey cleanly', () => {
        const tracker = new ResourceTracker();
        let setSectionEnabledCalled = false;
        const registry = new CompanionRegistry(tracker, createCompanionDescriptors({
            createInsetView: () => ({setSectionEnabled: () => false}),
            createFocusView: () => ({setSectionEnabled: () => false}),
            createSalahView: () => ({setSectionEnabled: () => false}),
            createShelfView: () => ({
                setSectionEnabled: () => {
                    setSectionEnabledCalled = true;
                    return true;
                },
            }),
        }));
        registry.initViews();
        registry.applyExpandedSections(new Set(['inset', 'focus']));
        assertEqual(setSectionEnabledCalled, false, 'Shelf view should not be toggled by expanded-sections');
        tracker.dispose();
    });

    test('ShelfExternalDropCoordinator commits prefetched Wayland payload once on dnd-leave + drag-end without acceptDrop', () => {
        const tracker = new ResourceTracker();
        try {
            const BUTTON1_MASK = 1 << 8;
            const droppedFiles = [];
            const droppedTexts = [];
            const droppedImages = [];
            let modifiers = 0;

            const fakeSelection = {
                get_mimetypes: () => ['text/uri-list'],
                transfer_async(_type, _mime, _size, stream, cancellable, cb) {
                    stream.write(new TextEncoder().encode('file:///tmp/report.pdf\n'), cancellable);
                    cb(fakeSelection, 'ok');
                },
                transfer_finish: () => true,
            };

            const transferSvc = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: 2,
            });
            const machine = new ShelfDragStateMachine();
            const coordinator = new ShelfExternalDropCoordinator({
                machine,
                isAvailable: () => true,
                prefetchPayload: callbacks => transferSvc.prefetchSelectionDndPayload(callbacks),
                cancelTransfer: () => transferSvc.cancelActiveTransfer(),
                onDropFileUri: (uri, slot) => {
                    droppedFiles.push({uri, slot});
                    return true;
                },
                onDropText: (text, slot) => {
                    droppedTexts.push({text, slot});
                    return true;
                },
                onDropImageBase64: (mime, b64, label, slot) => {
                    droppedImages.push({mime, b64, label, slot});
                    return true;
                },
                getPointerModifiers: () => modifiers,
                primaryButtonMask: BUTTON1_MASK,
            });

            // Hover enters drop zone -> drawer opens & prefetch runs, nothing committed during hover
            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            machine.setHoveredSlot(3);
            assertEqual(droppedFiles.length, 0, 'Hovering must never commit to Shelf');
            assertDeepEqual(coordinator.prefetchedPayload, {
                kind: 'file',
                uris: ['file:///tmp/report.pdf'],
            });

            // MetaDnd::dnd-leave fires on release over slot 3 (no acceptDrop)
            const firstFinish = coordinator.handleExternalDragFinish();
            assertEqual(firstFinish.action, 'drop');
            assertEqual(firstFinish.committed, true);
            assertEqual(firstFinish.targetSlot, 3);
            coordinator.onEndDrag('drop');
            machine.endDrag('drop');

            assertDeepEqual(droppedFiles, [{uri: 'file:///tmp/report.pdf', slot: 3}]);

            // XdndHandler::drag-end fires immediately afterward for the same drag -> must not duplicate
            const secondFinish = coordinator.handleExternalDragFinish();
            assertEqual(secondFinish.action, 'noop');
            assertEqual(droppedFiles.length, 1, 'Duplicate drag-end must not double-commit');
            assertEqual(droppedTexts.length, 0);
            assertEqual(droppedImages.length, 0);
        } finally {
            tracker.dispose();
        }
    });

    test('ShelfExternalDropCoordinator defers commit on fast release while prefetch is in-flight and commits once transfer completes', () => {
        const tracker = new ResourceTracker();
        try {
            const droppedTexts = [];
            let completeTransfer = null;
            let transferCancelled = false;

            const fakeSelection = {
                get_mimetypes: () => ['text/plain'],
                transfer_async(_type, _mime, _size, stream, cancellable, cb) {
                    completeTransfer = () => {
                        if (cancellable.is_cancelled()) {
                            transferCancelled = true;
                            cb(fakeSelection, 'cancelled');
                            return;
                        }
                        stream.write(new TextEncoder().encode('fast drop snippet'), cancellable);
                        cb(fakeSelection, 'ok');
                    };
                },
                transfer_finish: () => true,
            };

            const transferSvc = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: 2,
            });
            const machine = new ShelfDragStateMachine();
            const coordinator = new ShelfExternalDropCoordinator({
                machine,
                isAvailable: () => true,
                prefetchPayload: callbacks => transferSvc.prefetchSelectionDndPayload(callbacks),
                cancelTransfer: () => transferSvc.cancelActiveTransfer(),
                onDropText: (text, slot) => {
                    droppedTexts.push({text, slot});
                    return true;
                },
            });

            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            machine.setHoveredSlot(1);
            assertEqual(coordinator.prefetchInFlight, true);

            // Fast release on dnd-leave before transfer_async finishes
            const leaveOutcome = coordinator.handleExternalDragFinish();
            assertEqual(leaveOutcome.action, 'drop');
            assertEqual(leaveOutcome.deferred, true);
            assertEqual(leaveOutcome.targetSlot, 1);
            coordinator.onEndDrag('drop');
            machine.endDrag('drop');
            assertEqual(transferSvc.transferInFlight, true, 'Deferred drop must keep in-flight transfer alive');

            // Duplicate drag-end while transfer is still in-flight must NOT cancel it
            const dragEndOutcome = coordinator.handleExternalDragFinish();
            assertEqual(dragEndOutcome.action, 'noop');
            assertEqual(transferSvc.transferInFlight, true, 'Duplicate drag-end must not cancel deferred transfer');
            assertEqual(droppedTexts.length, 0);

            // Transfer completes -> commits once to slot 1
            completeTransfer();
            assertEqual(transferCancelled, false);
            assertEqual(coordinator.pendingCommitSlot, -1);
            assertEqual(coordinator.prefetchInFlight, false);
            assertDeepEqual(droppedTexts, [{text: 'fast drop snippet', slot: 1}]);
        } finally {
            tracker.dispose();
        }
    });

    test('ShelfExternalDropCoordinator cancels/discards prefetch on !inZone leave, Escape cancel, BUTTON1_MASK held, and destroy', () => {
        const tracker = new ResourceTracker();
        try {
            const BUTTON1_MASK = 1 << 8;
            const droppedFiles = [];
            let modifiers = 0;
            let cancelCount = 0;
            let available = true;
            let pendingComplete = null;

            const fakeSelection = {
                get_mimetypes: () => ['text/uri-list'],
                transfer_async(_type, _mime, _size, stream, cancellable, cb) {
                    pendingComplete = () => {
                        if (!cancellable.is_cancelled())
                            stream.write(new TextEncoder().encode('file:///tmp/ghost.txt'), cancellable);
                        cb(fakeSelection, 'ok');
                    };
                },
                transfer_finish: () => true,
            };

            const transferSvc = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: 2,
            });
            const machine = new ShelfDragStateMachine();
            const coordinator = new ShelfExternalDropCoordinator({
                machine,
                isAvailable: () => available,
                prefetchPayload: callbacks => transferSvc.prefetchSelectionDndPayload(callbacks),
                cancelTransfer: () => {
                    cancelCount++;
                    transferSvc.cancelActiveTransfer();
                },
                onDropFileUri: (uri, slot) => {
                    droppedFiles.push({uri, slot});
                    return true;
                },
                getPointerModifiers: () => modifiers,
                primaryButtonMask: BUTTON1_MASK,
            });

            // Case 1: Drag across drop zone and leave (!inZone) before release
            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            machine.setHoveredSlot(2);
            coordinator.onEndDrag('leave');
            machine.endDrag('leave');
            pendingComplete();
            assertEqual(coordinator.prefetchedPayload, null);
            assertEqual(coordinator.handleExternalDragFinish().action, 'noop');
            assertEqual(droppedFiles.length, 0, 'Leaving drop zone before release must commit nothing');
            assert(cancelCount >= 1, 'Leaving drop zone must cancel in-flight transfer');

            // Case 2: Escape cancel via captured-event (_endDrag('cancel'))
            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            pendingComplete();
            machine.setHoveredSlot(0);
            assert(coordinator.prefetchedPayload !== null);
            coordinator.onEndDrag('cancel');
            machine.endDrag('cancel');
            assertEqual(coordinator.cancelledCurrentDrag, true);
            assertEqual(coordinator.prefetchedPayload, null);
            assertEqual(coordinator.handleExternalDragFinish().action, 'noop');
            assertEqual(coordinator.cancelledCurrentDrag, false, 'Finish resets cancelled flag for next drag');
            assertEqual(droppedFiles.length, 0, 'Escape cancel must commit nothing');

            // Case 3: Escape cancel detected via BUTTON1_MASK still held on dnd-leave
            modifiers = BUTTON1_MASK;
            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            pendingComplete();
            machine.setHoveredSlot(4);
            const maskOutcome = coordinator.handleExternalDragFinish();
            assertEqual(maskOutcome.action, 'cancel');
            coordinator.onEndDrag('cancel');
            machine.endDrag('cancel');
            coordinator.resetCancelledFlag();
            assertEqual(droppedFiles.length, 0, 'BUTTON1_MASK still held on dnd-leave must cancel instead of dropping');

            // Case 4: Destroy/unavailable while deferred commit is in-flight cancels transfer and commits nothing
            modifiers = 0;
            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            machine.setHoveredSlot(2);
            const deferredOutcome = coordinator.handleExternalDragFinish();
            assertEqual(deferredOutcome.deferred, true);
            coordinator.onEndDrag('drop');
            machine.endDrag('drop');
            available = false;
            coordinator.onEndDrag('destroy');
            pendingComplete();
            assertEqual(droppedFiles.length, 0, 'Destroy during deferred transfer must commit nothing');
        } finally {
            tracker.dispose();
        }
    });

    test('ShelfExternalDropCoordinator preserves internal acceptDrop without double-committing on subsequent dnd-leave', () => {
        const tracker = new ResourceTracker();
        try {
            const droppedFiles = [];
            const fakeSelection = {
                get_mimetypes: () => ['text/uri-list'],
                transfer_async(_type, _mime, _size, stream, cancellable, cb) {
                    stream.write(new TextEncoder().encode('file:///tmp/external-stale.txt'), cancellable);
                    cb(fakeSelection, 'ok');
                },
                transfer_finish: () => true,
            };

            const transferSvc = new DndTransferService(tracker, {
                getSelection: () => fakeSelection,
                selectionType: 2,
            });
            const machine = new ShelfDragStateMachine();
            const coordinator = new ShelfExternalDropCoordinator({
                machine,
                isAvailable: () => true,
                prefetchPayload: callbacks => transferSvc.prefetchSelectionDndPayload(callbacks),
                cancelTransfer: () => transferSvc.cancelActiveTransfer(),
                onDropFileUri: (uri, slot) => {
                    droppedFiles.push({uri, slot});
                    return true;
                },
            });

            coordinator.onDragStart();
            machine.beginDrag({slotCount: 5});
            coordinator.startPrefetch();
            machine.setHoveredSlot(2);

            // Internal GNOME Shell DND acceptDrop runs
            coordinator.prepareInternalAcceptDrop();
            assertEqual(coordinator.dropHandled, true);
            assertEqual(coordinator.prefetchedPayload, null);
            assertEqual(
                dispatchDndPayload({kind: 'file', uris: ['file:///tmp/internal.txt']}, 2, {
                    onDropFileUri: (uri, slot) => {
                        droppedFiles.push({uri, slot});
                        return true;
                    },
                }),
                true
            );
            coordinator.onEndDrag('drop');
            machine.endDrag('drop');

            // Subsequent dnd-leave / drag-end must not double-commit
            assertEqual(coordinator.handleExternalDragFinish().action, 'noop');
            assertDeepEqual(droppedFiles, [{uri: 'file:///tmp/internal.txt', slot: 2}]);
        } finally {
            tracker.dispose();
        }
    });
});

describe('Nomon Shelf - Metadata, Schema, Prefs & Decoupling Source Contracts', () => {
    test('metadata.json declares core UUID shelf@nomon.local for GNOME Shell 50 and 51', () => {
        const meta = JSON.parse(readRepoFile('extensions', 'shelf', 'metadata.json'));
        assertEqual(meta.uuid, 'shelf@nomon.local');
        assertDeepEqual(meta['shell-version'], ['50', '51']);
        assertEqual(meta.beta, true);
        assertEqual(Boolean(meta.experimental), false);
    });

    test('100% of nomon-shelf GSettings schema keys are exposed in shelfSettingsPage.js', () => {
        const schemaXml = readRepoFile(
            'extensions',
            'shelf',
            'schemas',
            'org.gnome.shell.extensions.nomon-shelf.gschema.xml'
        );
        const prefsSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'shelfSettingsPage.js');
        const keys = [...schemaXml.matchAll(/<key\s+name="([^"]+)"/g)].map(m => m[1]);
        assert(keys.length >= 4, 'shelf schema should define all expected keys');
        for (const key of keys)
            assert(prefsSrc.includes(`'${key}'`), `shelfSettingsPage.js must expose schema key '${key}'`);
    });

    test('extensions/shelf/ and extensions/island/ have zero cross-extension imports and follow GPU/DND rules', () => {
        const islandShelfSvc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const islandDropOverlay = readRepoFile('extensions', 'island', 'ui', 'shelfDropOverlay.js');
        const shelfExt = readRepoFile('extensions', 'shelf', 'extension.js');
        const shelfManager = readRepoFile('extensions', 'shelf', 'services', 'shelfManagerService.js');
        const shelfStorage = readRepoFile('extensions', 'shelf', 'services', 'shelfStorageService.js');

        assert(!/from\s+['"][^'"]*shelf\//.test(islandShelfSvc), 'Island service must not import extensions/shelf');
        assert(!/from\s+['"][^'"]*shelf\//.test(islandDropOverlay), 'Island overlay must not import extensions/shelf');
        assert(!/from\s+['"][^'"]*island\//.test(shelfExt), 'Shelf extension must not import extensions/island');

        assert(
            shelfManager.includes("from './sharedAsyncLoader.js'") &&
            shelfStorage.includes("from './sharedAsyncLoader.js'"),
            'Shelf services must share ensureAsyncHelpers via ./sharedAsyncLoader.js'
        );
        assert(
            !shelfManager.includes('function ensureAsyncHelpers(') &&
            !shelfStorage.includes('function ensureAsyncHelpers('),
            'Shelf services must not duplicate ensureAsyncHelpers()'
        );

        // Owner-only permissions enforced in storage service (0o700 dirs + private atomic writes)
        assert(
            shelfStorage.includes('0o700') &&
            shelfStorage.includes('writeTextFile') &&
            shelfStorage.includes('writeBytesFile'),
            'ShelfStorageService must enforce 0700 dirs and private atomic writes'
        );

        // Drop overlay must use opacity: 255 on drop strip, bounded stream + timeout + single-flight guard, and never ease layout geometry
        assert(islandDropOverlay.includes('opacity: 255'), 'Drop strip must use opacity: 255');
        assert(!/\.ease\s*\(\s*\{[^}]*\b(?:x|y|width|height)\s*:/s.test(islandDropOverlay),
            'Drop overlay must only animate GPU-composited properties');
        assert(!islandDropOverlay.includes('MemoryOutputStream.new_resizable'),
            'Drop overlay must not use unbounded Gio.MemoryOutputStream.new_resizable()');
        assert(islandDropOverlay.includes('new BoundedOutputStream('),
            'Drop overlay must stream DND transfers through BoundedOutputStream');
        assert(islandDropOverlay.includes('GLib.timeout_add(') && islandDropOverlay.includes('_transferInFlight'),
            'Drop overlay must enforce transfer timeout and single-flight guard');
        assert(
            islandDropOverlay.includes('dispatchInternalDndSource('),
            'Drop overlay must delegate internal/source payload dispatch to dispatchInternalDndSource()'
        );
        const shelfSectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        assert(
            shelfSectionSrc.includes('dispatchInternalDndSource('),
            'ShelfSectionView must delegate internal drop dispatch to dispatchInternalDndSource()'
        );
        assert(
            islandDropOverlay.includes("(reason === 'cancel' || reason === 'drop') && isActorAlive(this._dropStrip)"),
            'Drop overlay _endDrag() must defensively hide _dropStrip on drop as well as cancel'
        );

        // ShelfDbusService and SalahDbusService must not allow local bus name hijacking
        const shelfDbusSrc = readRepoFile('extensions', 'shelf', 'services', 'shelfDbusService.js');
        assert(!shelfDbusSrc.includes('ALLOW_REPLACEMENT'),
            'ShelfDbusService must not pass ALLOW_REPLACEMENT to Gio.bus_own_name()');
        const salahDbusSrc = readRepoFile('extensions', 'salah', 'services', 'salahDbusService.js');
        assert(!salahDbusSrc.includes('ALLOW_REPLACEMENT'),
            'SalahDbusService must not pass ALLOW_REPLACEMENT to Gio.bus_own_name()');

        // ShelfExtensionService must pin outgoing calls and verify g-signal sender against localUniqueName
        assert(islandShelfSvc.includes('this._pinnedBusName = localUniqueName'),
            'ShelfExtensionService must store verified localUniqueName');
        assert(islandShelfSvc.includes('sender !== this._pinnedBusName'),
            'ShelfExtensionService must validate g-signal sender against pinned localUniqueName');
        assert(!/dbusCall\s*\(\s*SHELF_DBUS_NAME\b/.test(islandShelfSvc),
            'ShelfExtensionService must pin outgoing dbusCall() invocations to localUniqueName');

        // ShelfSectionView must hide when empty via shouldShowExpandedShelf()
        assert(
            shelfSectionSrc.includes('shouldShowExpandedShelf(') &&
            !shelfSectionSrc.includes('const shouldShow = Boolean(this._state.available);'),
            'ShelfSectionView must gate visibility on shouldShowExpandedShelf(this._state)'
        );
        // ShelfDropOverlay must fall back to the floating drawer when expanded Island has an empty (hidden) Shelf
        assert(
            islandDropOverlay.includes('if (isExpanded && expandedRect) {'),
            'ShelfDropOverlay._handlePointerMove must fall back to the drop drawer when expandedRect is null'
        );

        // ShelfSectionView must bind slot button tooltips to _slotsScope
        assert(shelfSectionSrc.includes('_tooltip?.attach(activateBtn, {scope: this._slotsScope})'),
            'activateBtn tooltip must bind to _slotsScope');
        assert(shelfSectionSrc.includes('_tooltip?.attach(pinBtn, {scope: this._slotsScope})'),
            'pinBtn tooltip must bind to _slotsScope');
        assert(shelfSectionSrc.includes('_tooltip?.attach(removeBtn, {scope: this._slotsScope})'),
            'removeBtn tooltip must bind to _slotsScope');
    });

    test('dispatchInternalDndSource and ShelfExternalDropCoordinator.resetForNextDrop handle consecutive pinned drops', () => {
        const events = [];
        const cbs = {
            onDropFileUri: (uri, slot) => { events.push(['file', uri, slot]); return true; },
            onDropText: (text, slot) => { events.push(['text', text, slot]); return true; },
            onDropImageBase64: (mime, b64, label, slot) => { events.push(['img', mime, b64, label, slot]); return true; },
        };

        const shelfSrc = {_shelfItem: {kind: 'file', uri: 'file:///tmp/a.txt'}, _droppedOnShelf: false};
        assertDeepEqual(dispatchInternalDndSource(shelfSrc, 1, cbs), {handled: true, accepted: true});
        assertEqual(shelfSrc._droppedOnShelf, true);

        assertDeepEqual(dispatchInternalDndSource({uri: 'file:///tmp/b.txt'}, 2, cbs), {handled: true, accepted: true});
        assertDeepEqual(dispatchInternalDndSource({text: 'file:///tmp/c.txt\nfile:///tmp/d.txt'}, 0, cbs), {handled: true, accepted: true});
        assertDeepEqual(dispatchInternalDndSource({text: 'plain note'}, 3, cbs), {handled: true, accepted: true});
        assertDeepEqual(dispatchInternalDndSource({imageBase64: 'AAAA', mimeType: 'image/png', label: 'shot'}, 4, cbs), {handled: true, accepted: true});
        assertDeepEqual(dispatchInternalDndSource({}, 0, cbs), {handled: false, accepted: false});
        assertEqual(events.length, 6);

        const machine = new ShelfDragStateMachine();
        const drops = [];
        const coord = new ShelfExternalDropCoordinator({
            machine,
            onDropText: (text, slot) => { drops.push([text, slot]); return true; },
        });
        machine.beginDrag({slotCount: 5});
        machine.setHoveredSlot(0);
        coord.resetForNextDrop();
        assertEqual(coord.dropHandled, false);
        assertEqual(coord.cancelledCurrentDrag, false);

        // Simulate two consecutive drops via direct prefetch + resetForNextDrop
        let readyCb = null;
        const coord2 = new ShelfExternalDropCoordinator({
            machine,
            prefetchPayload: ({onPayloadReady}) => { readyCb = onPayloadReady; return true; },
            onDropText: (text, slot) => { drops.push([text, slot]); return true; },
        });
        coord2.startPrefetch();
        readyCb({kind: 'text', text: 'first'});
        assertEqual(coord2.handleExternalDragFinish().committed, true);
        coord2.resetForNextDrop();
        machine.setHoveredSlot(2);
        coord2.startPrefetch();
        readyCb({kind: 'text', text: 'second'});
        assertEqual(coord2.handleExternalDragFinish().committed, true);
        assertDeepEqual(drops, [['first', 0], ['second', 2]]);
    });

    test('extensions/shelf/prefs.js thin bridge cleans up signals via ResourceTracker on destroy', () => {
        const prefsSrc = readRepoFile('extensions', 'shelf', 'prefs.js');
        const bridgeSrc = readRepoFile('shared', 'prefsBridge.js');
        assert(prefsSrc.includes('fillManagerBridgePreferencesWindow('),
            'shelf/prefs.js must delegate to fillManagerBridgePreferencesWindow');
        assert(bridgeSrc.includes("tracker.connect(window, 'destroy'") && bridgeSrc.includes('tracker.dispose()'),
            'prefsBridge.js must dispose ResourceTracker on window destroy');
    });

    test('ShelfDbusService enforces local shell sender verification and rate limits on ActivateItemAsync and OpenPreferencesAsync', async () => {
        const tracker = new ResourceTracker();
        let nowMs = 10_000;
        let localUniqueName = ':1.42';
        const activated = [];
        let openPrefsCalls = 0;

        const makeInvocation = sender => {
            const results = [];
            let resolveDone;
            const done = new Promise(resolve => {
                resolveDone = resolve;
            });
            return {
                get_sender: () => sender,
                return_value(variant) {
                    results.push(variant ? variant.deep_unpack() : null);
                    resolveDone();
                },
                results,
                done,
            };
        };

        try {
            const svc = new ShelfDbusService(tracker, {
                autoExport: false,
                nowMs: () => nowMs,
                getLocalUniqueName: () => localUniqueName,
                maxMutationsPerWindow: 4,
                rateWindowMs: 1000,
                maxConcurrentMutations: 1,
                openPreferencesCooldownMs: OPEN_PREFERENCES_COOLDOWN_MS,
                onActivateItem: async itemId => {
                    activated.push(itemId);
                    return true;
                },
                onOpenPreferences: () => {
                    openPrefsCalls += 1;
                },
            });

            // 1. External sender is rejected on both ActivateItemAsync and OpenPreferencesAsync
            const extAct = makeInvocation(':1.999');
            await svc._impl.ActivateItemAsync(['item-1'], extAct);
            assertDeepEqual(extAct.results, [[false]]);
            assertEqual(activated.length, 0);

            const extPrefs = makeInvocation(':1.999');
            svc._impl.OpenPreferencesAsync([], extPrefs);
            assertDeepEqual(extPrefs.results, [[false]]);
            assertEqual(openPrefsCalls, 0);

            // 2. Missing sender is rejected fail-closed
            const nullSenderAct = makeInvocation(null);
            await svc._impl.ActivateItemAsync(['item-1'], nullSenderAct);
            assertDeepEqual(nullSenderAct.results, [[false]]);
            assertEqual(activated.length, 0);

            // 3. Null localUniqueName fails closed even when sender is present
            localUniqueName = null;
            const noLocalAct = makeInvocation(':1.42');
            await svc._impl.ActivateItemAsync(['item-1'], noLocalAct);
            assertDeepEqual(noLocalAct.results, [[false]]);
            const noLocalPrefs = makeInvocation(':1.42');
            svc._impl.OpenPreferencesAsync([], noLocalPrefs);
            assertEqual(openPrefsCalls, 0);

            // 4. Matching local shell sender succeeds
            localUniqueName = ':1.42';
            const okAct = makeInvocation(':1.42');
            svc._impl.ActivateItemAsync(['item-1'], okAct);
            await okAct.done;
            await Promise.resolve();
            await Promise.resolve();
            assertDeepEqual(okAct.results, [[true]]);
            assertDeepEqual(activated, ['item-1']);

            // 5. OpenPreferencesAsync succeeds once, then respects 1500ms cooldown
            const okPrefs1 = makeInvocation(':1.42');
            svc._impl.OpenPreferencesAsync([], okPrefs1);
            assertEqual(openPrefsCalls, 1);

            nowMs += 500;
            const throttledPrefs = makeInvocation(':1.42');
            svc._impl.OpenPreferencesAsync([], throttledPrefs);
            assertEqual(openPrefsCalls, 1, 'OpenPreferencesAsync must be throttled within cooldown window');

            nowMs += OPEN_PREFERENCES_COOLDOWN_MS;
            const okPrefs2 = makeInvocation(':1.42');
            svc._impl.OpenPreferencesAsync([], okPrefs2);
            assertEqual(openPrefsCalls, 2, 'OpenPreferencesAsync must succeed after cooldown elapses');
        } finally {
            tracker.dispose();
        }
    });

    test('projectShelfDbusState and ShelfDbusService strip raw text payloads (< 2048 bytes for 8x256KiB slots) while preserving full text in ShelfManagerService', async () => {
        const tracker = new ResourceTracker();
        const clipboardCalls = [];
        const emittedSignals = [];
        const fakeExported = {
            emit_signal(name, variant) {
                emittedSignals.push({name, payload: variant.deep_unpack()[0]});
            },
            unexport() {},
        };
        const fakeSettings = {
            get_int: key => (key === 'slot-count' ? 8 : (key === 'auto-expire-minutes' ? 0 : 10)),
            get_string: () => 'fifo',
            get_boolean: key => key !== 'persist-items' && key !== 'clear-on-logout',
        };

        try {
            const manager = new ShelfManagerService(tracker, fakeSettings, null, {
                setClipboardText: text => clipboardCalls.push(text),
            });

            const payload256k = 'A'.repeat(256 * 1024 - 8);
            for (let i = 0; i < 8; i++) {
                const res = manager.addText(`slot-${i}:${payload256k}`);
                assertEqual(res.ok, true);
            }

            // Full state inside ShelfManagerService retains raw text for ActivateItem and persistence
            const fullState = manager.getState();
            assertEqual(fullState.items.length, 8);
            assertEqual(fullState.items[0].text.startsWith('slot-0:'), true);
            assert(fullState.items[0].text.length > 200_000, 'ShelfManagerService must retain full raw text');

            const okActivate = await manager.activateItem(fullState.items[0].id);
            assertEqual(okActivate, true);
            assertEqual(clipboardCalls.length, 1);
            assertEqual(clipboardCalls[0], fullState.items[0].text,
                'ActivateItem must still copy full raw text to clipboard');

            // Projected D-Bus state strips raw text and stays well below 2048 bytes
            const projected = projectShelfDbusState(fullState);
            assertEqual(projected.items.length, 8);
            for (const item of projected.items)
                assertEqual('text' in item, false, 'projected D-Bus item must not contain raw text field');

            const dbusSvc = new ShelfDbusService(tracker, {
                exported: fakeExported,
                autoExport: false,
                getState: () => manager.getState(),
            });

            const getStateJson = dbusSvc._impl.GetState();
            assert(getStateJson.length < 2048,
                `GetState JSON for 8x256KiB text slots must be < 2048 bytes (got ${getStateJson.length})`);
            const parsedGet = JSON.parse(getStateJson);
            assertEqual(parsedGet.items.length, 8);
            assertEqual('text' in parsedGet.items[0], false);
            assert(parsedGet.items[0].label.startsWith('slot-0:'),
                'projected item must keep preview label');
            const normalizedGet = normalizeShelfRemoteState(parsedGet);
            assert(normalizedGet.items[0].preview.startsWith('slot-0:'),
                'normalized remote item must preserve preview summary');

            const emitted = dbusSvc.emitStateChanged(fullState);
            assertEqual(emitted, true);
            assertEqual(emittedSignals.length, 1);
            assertEqual(emittedSignals[0].name, 'StateChanged');
            assert(emittedSignals[0].payload.length < 2048,
                `StateChanged JSON for 8x256KiB text slots must be < 2048 bytes (got ${emittedSignals[0].payload.length})`);
            const parsedSignal = JSON.parse(emittedSignals[0].payload);
            assertEqual('text' in parsedSignal.items[0], false);

            // Duplicate emit with unchanged projected metadata is suppressed
            assertEqual(dbusSvc.emitStateChanged(fullState), false);
        } finally {
            tracker.dispose();
        }
    });

    test('moveItemToSlot, ShelfManagerService.moveItem, ShelfDbusService.MoveItem, and dispatchInternalDndSource support metadata-only slot moves with legacy fallback', () => {
        const items = [
            {id: 'a', kind: 'text', label: 'A'},
            {id: 'b', kind: 'text', label: 'B'},
            {id: 'c', kind: 'text', label: 'C'},
        ];

        const moved = moveItemToSlot(items, 'c', 0, {slotCount: 5});
        assertEqual(moved.ok, true);
        assertEqual(moved.changed, true);
        assertDeepEqual(moved.items.map(i => i.id), ['c', 'a', 'b']);

        const noop = moveItemToSlot(items, 'b', 1, {slotCount: 5});
        assertEqual(noop.ok, true);
        assertEqual(noop.changed, false);

        const missing = moveItemToSlot(items, 'unknown', 0, {slotCount: 5});
        assertEqual(missing.ok, false);

        const tracker = new ResourceTracker();
        let stateEmits = 0;
        const fakeSettings = {
            get_int: () => 5,
            get_string: () => 'fifo',
            get_boolean: key => key !== 'persist-items',
        };
        try {
            const manager = new ShelfManagerService(tracker, fakeSettings, null, {
                onStateChanged: () => { stateEmits += 1; },
            });
            const a = manager.addText('alpha').item;
            const b = manager.addText('beta').item;
            const c = manager.addText('gamma').item;
            const emitsBeforeMove = stateEmits;

            const dbusSvc = new ShelfDbusService(tracker, {
                autoExport: false,
                onMoveItem: (id, slotIdx) => manager.moveItem(id, slotIdx),
            });

            assertEqual(dbusSvc._impl.MoveItem(c.id, 0), true);
            assertDeepEqual(manager.getState().items.map(i => i.id), [c.id, a.id, b.id]);
            assertEqual(stateEmits, emitsBeforeMove + 1);

            // Moving to same slot is a no-op without extra state emission
            assertEqual(dbusSvc._impl.MoveItem(c.id, 0), true);
            assertEqual(stateEmits, emitsBeforeMove + 1);
            assertEqual(dbusSvc._impl.MoveItem('missing-id', 1), false);
        } finally {
            tracker.dispose();
        }

        // dispatchInternalDndSource prefers onMoveItem(id, slotIndex) over raw text/URI re-add
        const moveCalls = [];
        const fallbackCalls = [];
        const src = {_shelfItem: {id: 'text-1', kind: 'text', label: 'Note'}, _droppedOnShelf: false};
        assertDeepEqual(
            dispatchInternalDndSource(src, 2, {
                onMoveItem: (id, slot) => { moveCalls.push([id, slot]); return true; },
                onDropText: (text, slot) => { fallbackCalls.push([text, slot]); return true; },
            }),
            {handled: true, accepted: true}
        );
        assertEqual(src._droppedOnShelf, true);
        assertDeepEqual(moveCalls, [['text-1', 2]]);
        assertEqual(fallbackCalls.length, 0);

        // Legacy fallback when onMoveItem is absent still uses item.text
        const legacySrc = {_shelfItem: {id: 'text-2', kind: 'text', text: 'legacy body'}, _droppedOnShelf: false};
        assertDeepEqual(
            dispatchInternalDndSource(legacySrc, 1, {
                onDropText: (text, slot) => { fallbackCalls.push([text, slot]); return true; },
            }),
            {handled: true, accepted: true}
        );
        assertDeepEqual(fallbackCalls, [['legacy body', 1]]);

        // normalizeShelfRemoteState works cleanly without item.text
        const norm = normalizeShelfRemoteState({
            slotCount: 5,
            items: [{id: 't1', kind: 'text', label: 'Preview', preview: 'Preview', pinned: true}],
        });
        assertEqual(norm.items[0].id, 't1');
        assertEqual(norm.items[0].preview, 'Preview');
        assertEqual('text' in norm.items[0], false);
    });

    test('computeShelfSlotSignature and Island Shelf views use fixed slot pools without destroy_all_children', () => {
        const sigEmpty0 = computeShelfSlotSignature(null, 0);
        const sigEmpty1 = computeShelfSlotSignature(null, 1);
        assert(sigEmpty0 !== sigEmpty1, 'empty slot signatures must distinguish slot index');

        const baseItem = {
            id: 'item-1',
            kind: 'text',
            label: 'Hello',
            preview: 'Hello',
            iconName: 'edit-paste-symbolic',
            uri: null,
            isLink: false,
            missing: false,
            pinned: false,
        };
        const sigUnpinned = computeShelfSlotSignature(baseItem, 0);
        const sigSame = computeShelfSlotSignature({...baseItem}, 0);
        const sigPinned = computeShelfSlotSignature({...baseItem, pinned: true}, 0);
        assertEqual(sigUnpinned, sigSame);
        assert(sigUnpinned !== sigPinned, 'toggling pinned must change slot signature');

        const shelfSectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const shelfOverlaySrc = readRepoFile('extensions', 'island', 'ui', 'shelfDropOverlay.js');
        const shelfSvcSrc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const islandExtSrc = readRepoFile('extensions', 'island', 'extension.js');

        assert(!shelfSectionSrc.includes('destroy_all_children'),
            'ShelfSectionView must reuse a fixed slot pool instead of calling destroy_all_children');
        assert(
            shelfSectionSrc.includes('this._slotPool') &&
            shelfSectionSrc.includes('computeShelfSlotSignature(') &&
            shelfSectionSrc.includes('return visibilityChanged || slotCountChanged;'),
            'ShelfSectionView must patch pooled slots by signature and return visibilityChanged || slotCountChanged'
        );

        assert(!shelfOverlaySrc.includes('destroy_all_children'),
            'ShelfDropOverlay must reuse a fixed drawer slot pool instead of calling destroy_all_children');
        assert(
            shelfOverlaySrc.includes('this._slotPool') &&
            shelfOverlaySrc.includes('computeShelfSlotSignature(') &&
            shelfOverlaySrc.includes('if (slotCountChanged || !this._lastDrawerRect)'),
            'ShelfDropOverlay must patch pooled drawer slots by signature and skip redundant repositioning'
        );

        assert(
            shelfSvcSrc.includes("this._invokeBool(\n            'MoveItem'"),
            'ShelfExtensionService must expose MoveItem over the pinned D-Bus bridge'
        );
        assert(
            islandExtSrc.includes('onMoveItem: (id, slotIndex) => getService()?.moveItem(id, slotIndex)') &&
            islandExtSrc.includes("onMoveItem: (id, slotIndex) => companions?.getService('shelf')?.moveItem(id, slotIndex)"),
            'Island extension.js must wire onMoveItem to ShelfSectionView and ShelfDropOverlay'
        );
    });

    test('ShelfManagerService.clear() preserves pinned items and cached images, and handles all-pinned shelves gracefully', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-clear-pinned-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            let stateEmits = 0;
            const fakeSettings = {
                get_int: key => (key === 'slot-count' ? 5 : 10),
                get_string: () => 'fifo',
                get_boolean: () => true,
            };
            const manager = new ShelfManagerService(tracker, fakeSettings, storage, {
                onStateChanged: () => { stateEmits += 1; },
            });

            const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            const pngB64 = GLib.base64_encode(validPng);

            const pinnedText = manager.addText('keep-text').item;
            const unpinnedText = manager.addText('drop-text').item;
            const pinnedImg = (await manager.addImageBase64('image/png', pngB64, 'Pinned.png')).item;
            const unpinnedImg = (await manager.addImageBase64('image/png', pngB64, 'Temp.png')).item;

            assertEqual(manager.togglePin(pinnedText.id), true);
            assertEqual(manager.togglePin(pinnedImg.id), true);

            const pinnedImgPath = storage.getImagePath(pinnedImg.imageFile);
            const unpinnedImgPath = storage.getImagePath(unpinnedImg.imageFile);
            assertEqual(Gio.File.new_for_path(pinnedImgPath).query_exists(null), true);
            assertEqual(Gio.File.new_for_path(unpinnedImgPath).query_exists(null), true);

            // Default clear() removes only unpinned items and deletes only unpinned cached images
            assertEqual(manager.clear(), true);
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));

            const afterClear = manager.getState().items;
            assertDeepEqual(afterClear.map(i => i.id), [pinnedText.id, pinnedImg.id]);
            assert(!afterClear.some(i => i.id === unpinnedText.id), 'unpinned text must be removed');
            assertEqual(Gio.File.new_for_path(pinnedImgPath).query_exists(null), true,
                'pinned cached image must remain on disk after clear()');
            assertEqual(Gio.File.new_for_path(unpinnedImgPath).query_exists(null), false,
                'unpinned cached image must be deleted on clear()');

            // Calling clear() again when all remaining items are pinned is a graceful no-op
            const emitsBeforeSecondClear = stateEmits;
            assertEqual(manager.clear(), true);
            assertDeepEqual(manager.getState().items.map(i => i.id), [pinnedText.id, pinnedImg.id]);
            assertEqual(stateEmits, emitsBeforeSecondClear,
                'all-pinned clear() must not emit redundant state changes');
            assertEqual(Gio.File.new_for_path(pinnedImgPath).query_exists(null), true,
                'pinned cached image must remain untouched on all-pinned clear()');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('multi-file drops place first URI at target slot and subsequent URIs via -1 without overwriting on FIFO or reject shelves', async () => {
        // 1. Pure dispatchers send slotIndex only for the first URI and -1 for subsequent URIs
        const dndCalls = [];
        assertEqual(
            dispatchDndPayload(
                {kind: 'file', uris: ['file:///tmp/1.txt', 'file:///tmp/2.txt', 'file:///tmp/3.txt']},
                1,
                {
                    onDropFileUri: (uri, slot) => {
                        dndCalls.push([uri, slot]);
                        return true;
                    },
                }
            ),
            true
        );
        assertDeepEqual(dndCalls, [
            ['file:///tmp/1.txt', 1],
            ['file:///tmp/2.txt', -1],
            ['file:///tmp/3.txt', -1],
        ]);

        const internalCalls = [];
        assertDeepEqual(
            dispatchInternalDndSource(
                {text: 'file:///tmp/a.txt\nfile:///tmp/b.txt\nfile:///tmp/c.txt'},
                2,
                {
                    onDropFileUri: (uri, slot) => {
                        internalCalls.push([uri, slot]);
                        return true;
                    },
                }
            ),
            {handled: true, accepted: true}
        );
        assertDeepEqual(internalCalls, [
            ['file:///tmp/a.txt', 2],
            ['file:///tmp/b.txt', -1],
            ['file:///tmp/c.txt', -1],
        ]);

        // 2. End-to-end ShelfManagerService: multi-file drop onto full FIFO shelf preserves all dropped files
        const tracker = new ResourceTracker();
        try {
            let policy = 'fifo';
            const rejections = [];
            const fakeSettings = {
                get_int: key => (key === 'slot-count' ? 3 : 10),
                get_string: () => policy,
                get_boolean: key => key !== 'persist-items',
            };
            const manager = new ShelfManagerService(tracker, fakeSettings, null, {
                onDropRejected: info => rejections.push(info),
            });

            manager.addText('old-1');
            manager.addText('old-2');
            manager.addText('old-3');

            const batchRes = await manager.addFileUris(
                ['file:///tmp/new-1.txt', 'file:///tmp/new-2.txt'],
                0
            );
            assertEqual(batchRes.ok, true);
            assertEqual(batchRes.items.length, 2);
            assertEqual(batchRes.rejected.length, 0);
            const urisAfterFifo = manager.getState().items.map(i => i.uri ?? i.text);
            assert(urisAfterFifo.includes('file:///tmp/new-1.txt'), 'first dropped file must not be overwritten');
            assert(urisAfterFifo.includes('file:///tmp/new-2.txt'), 'second dropped file must be placed in shelf');
            assertEqual(urisAfterFifo[0], 'file:///tmp/new-1.txt', 'first dropped file should occupy target slot 0');
            assertEqual(rejections.length, 0);

            // 3. Reject policy: multi-file drop exceeding capacity adds what fits and notifies once for overflow
            policy = 'reject';
            const rejectManager = new ShelfManagerService(tracker, fakeSettings, null, {
                onDropRejected: info => rejections.push(info),
            });
            rejectManager.addText('existing-1');
            rejectManager.addText('existing-2');
            const partialRes = await rejectManager.addFileUris(
                ['file:///tmp/fit.txt', 'file:///tmp/overflow.txt'],
                0
            );
            assertEqual(partialRes.ok, true);
            assertEqual(partialRes.items.length, 1);
            assertEqual(partialRes.rejected.length, 1);
            assertEqual(partialRes.rejected[0].reason, 'full');
            assertEqual(rejections.length, 1);
            assertEqual(rejections[0].reason, 'full');
            assert(rejections[0].message.includes('3/3'), 'rejection message should mention capacity');
        } finally {
            tracker.dispose();
        }
    });

    test('canAcceptShelfDrop(), formatDropRejectionMessage(), and drop-rejection feedback cover full/size limits and UI contracts', async () => {
        // Pure canAcceptShelfDrop predicate
        assertEqual(canAcceptShelfDrop(null), false);
        assertEqual(canAcceptShelfDrop({available: false, slotCount: 3, overflowPolicy: 'fifo', items: []}), false);
        assertEqual(canAcceptShelfDrop({available: true, slotCount: 3, overflowPolicy: 'fifo', items: [1, 2, 3]}), true);
        assertEqual(canAcceptShelfDrop({available: true, slotCount: 3, overflowPolicy: 'reject', items: [1, 2]}), true);
        assertEqual(canAcceptShelfDrop({available: true, slotCount: 3, overflowPolicy: 'reject', items: [1, 2, 3]}), false);
        assertEqual(
            canAcceptShelfDrop({available: true, slotCount: 3, overflowPolicy: 'reject', items: [1, 2, 3]}, {isInternalMove: true}),
            true
        );

        // Pure rejection message formatting
        assert(formatDropRejectionMessage('full', {slotCount: 5}).includes('5/5'));
        assert(formatDropRejectionMessage('image-too-large', {maxImageBytes: 4 * 1024 * 1024}).includes('4.0 MB'));
        assert(formatDropRejectionMessage('text-too-large').includes('256 KB'));
        assert(formatDropRejectionMessage('cache-limit-exceeded').includes('cache'));
        assertEqual(formatDropRejectionMessage('disposed'), null);
        assertEqual(formatDropRejectionMessage('empty-text'), null);

        // ShelfManagerService notifies on full shelf, oversized text, oversized image, and deduplicates within cooldown
        const tracker = new ResourceTracker();
        try {
            let fakeNow = 1000;
            const notifications = [];
            const fakeSettings = {
                get_int: key => (key === 'slot-count' ? 3 : 1),
                get_string: () => 'reject',
                get_boolean: key => key !== 'persist-items',
            };
            const manager = new ShelfManagerService(tracker, fakeSettings, null, {
                onDropRejected: info => notifications.push(info),
                nowMs: () => fakeNow,
                rejectionNotifyCooldownMs: 1500,
            });

            // Oversized text triggers user-visible feedback
            assertEqual(manager.addText('X'.repeat(MAX_TEXT_BYTES + 16)).ok, false);
            assertEqual(notifications.length, 1);
            assertEqual(notifications[0].reason, 'text-too-large');

            // Oversized image triggers user-visible feedback
            const oversizedB64 = 'A'.repeat(2 * 1024 * 1024);
            assertEqual((await manager.addImageBase64('image/png', oversizedB64, 'Big.png')).ok, false);
            assertEqual(notifications.length, 2);
            assertEqual(notifications[1].reason, 'image-too-large');

            // Fill shelf to 3/3 under reject policy; consecutive full rejections coalesce within cooldown
            assertEqual(manager.addText('one').ok, true);
            assertEqual(manager.addText('two').ok, true);
            assertEqual(manager.addText('three').ok, true);
            assertEqual(manager.addText('four').ok, false);
            assertEqual(manager.addText('five').ok, false);
            assertEqual(notifications.length, 3, 'rapid identical full rejections should be coalesced');
            assertEqual(notifications[2].reason, 'full');

            // After cooldown elapses, another full rejection notifies again
            fakeNow += 2000;
            assertEqual(manager.addText('six').ok, false);
            assertEqual(notifications.length, 4);
            assertEqual(notifications[3].reason, 'full');
        } finally {
            tracker.dispose();
        }

        // UI & extension source contracts for rejected drop highlights and Main.notify wiring
        const shelfExtSrc = readRepoFile('extensions', 'shelf', 'extension.js');
        const overlaySrc = readRepoFile('extensions', 'island', 'ui', 'shelfDropOverlay.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const cssSrc = readRepoFile('extensions', 'island', 'stylesheet.css');

        assert(shelfExtSrc.includes('Main.notify(') && shelfExtSrc.includes('onDropRejected'),
            'extensions/shelf/extension.js must wire onDropRejected to Main.notify');
        assert(overlaySrc.includes('canAcceptShelfDrop(') && overlaySrc.includes('DND.DragMotionResult.NO_DROP'),
            'ShelfDropOverlay must reject full reject-policy drag-over with NO_DROP');
        assert(overlaySrc.includes('nomon-island-shelf-drop-slot-rejected'),
            'ShelfDropOverlay must distinguish rejected full targets from valid drop highlights');
        assert(sectionSrc.includes('canAcceptShelfDrop(') && sectionSrc.includes('DND.DragMotionResult.NO_DROP'),
            'ShelfSectionView must reject full reject-policy drag-over with NO_DROP');
        assert(cssSrc.includes('.nomon-island-shelf-drop-slot-rejected'),
            'Island stylesheet.css must style rejected Shelf drop targets');
    });
});

describe('Nomon Shelf - batch Send to File and Copy All', () => {
    test('collectBatchFileUris deduplicates, skips missing, resolves images, and caps at 64', () => {
        const items = [
            {id: 'f1', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/a.txt', path: '/tmp/a.txt', missing: false},
            {id: 'f2', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/a.txt', path: '/tmp/a.txt', missing: false},
            {id: 'f3', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/missing.txt', path: '/tmp/missing.txt', missing: true},
            {id: 'i1', kind: ITEM_KINDS.IMAGE, imageFile: 'img-1.png', missing: false},
            {id: 't1', kind: ITEM_KINDS.TEXT, text: 'hello world'},
        ];
        const resolveImg = name => `/cache/${name}`;
        assertDeepEqual(collectBatchFileUris(items, resolveImg), [
            'file:///tmp/a.txt',
            'file:///cache/img-1.png',
        ]);

        const many = Array.from({length: 80}, (_v, i) => ({
            id: `f-${i}`,
            kind: ITEM_KINDS.FILE,
            uri: `file:///tmp/file-${i}.txt`,
            path: `/tmp/file-${i}.txt`,
            missing: false,
        }));
        assertEqual(collectBatchFileUris(many, null).length, MAX_BATCH_FILE_URIS);
        assertEqual(MAX_BATCH_FILE_URIS, 64);
    });

    test('buildBatchCopyPayload joins non-missing file paths, image paths, and text items', () => {
        const items = [
            {id: 'f1', kind: ITEM_KINDS.FILE, path: '/tmp/doc.pdf', uri: 'file:///tmp/doc.pdf', missing: false},
            {id: 'f2', kind: ITEM_KINDS.FILE, path: '/tmp/gone.pdf', uri: 'file:///tmp/gone.pdf', missing: true},
            {id: 'i1', kind: ITEM_KINDS.IMAGE, imageFile: 'shot.png', missing: false},
            {id: 't1', kind: ITEM_KINDS.TEXT, text: 'note one'},
        ];
        assertEqual(
            buildBatchCopyPayload(items, name => `/cache/${name}`),
            '/tmp/doc.pdf\n/cache/shot.png\nnote one'
        );
    });

    test('resolveShelfBatchActionsState computes header button visibility', () => {
        assertDeepEqual(resolveShelfBatchActionsState({items: []}), {
            showSendToFile: false,
            showCopyAll: false,
        });
        assertDeepEqual(resolveShelfBatchActionsState({
            items: [{kind: 'text', missing: false}],
        }), {
            showSendToFile: false,
            showCopyAll: true,
        });
        assertDeepEqual(resolveShelfBatchActionsState({
            items: [{kind: 'file', missing: true}],
        }), {
            showSendToFile: false,
            showCopyAll: false,
        });
        assertDeepEqual(resolveShelfBatchActionsState({
            items: [{kind: 'image', missing: false}],
        }), {
            showSendToFile: true,
            showCopyAll: true,
        });
    });

    test('ShelfManagerService.sendAllToNomonFile and copyAll verify existence and keep items', async () => {
        const tracker = new ResourceTracker();
        try {
            const copied = [];
            const sentBatches = [];
            const storage = {
                getImagePath: name => `/tmp/shelf-cache/${name}`,
                checkFileExistsAsync: async path => ({exists: path !== '/tmp/gone.txt', isDirectory: false}),
                cleanupOrphanImages: async () => {},
            };
            const settings = {
                get_int: key => (key === 'slot-count' ? 6 : 5),
                get_string: () => 'fifo',
                get_boolean: key => key !== 'persist-items',
            };
            const manager = new ShelfManagerService(tracker, settings, storage, {
                setClipboardText: text => copied.push(text),
                openInNomonFile: async uris => {
                    sentBatches.push(uris);
                    return {ok: true, count: uris.length};
                },
            });

            await manager.addFileUri('file:///tmp/keep.txt');
            await manager.addFileUri('file:///tmp/gone.txt');
            manager.addText('copied snippet');

            const sendRes = await manager.sendAllToNomonFile();
            assertDeepEqual(sendRes, {ok: true, count: 1, skippedCount: 1, reason: ''});
            assertDeepEqual(sentBatches, [['file:///tmp/keep.txt']]);
            assertEqual(manager.getState().items.length, 3, 'sendAllToNomonFile must not delete shelf items');

            const copyRes = await manager.copyAll();
            assertDeepEqual(copyRes, {ok: true, count: 2, skippedCount: 1, reason: ''});
            assertEqual(copied[0], '/tmp/keep.txt\ncopied snippet');
        } finally {
            tracker.dispose();
        }
    });

    test('ShelfDbusService enforces local-sender gate on SendAllToFileAsync and CopyAllAsync', async () => {
        const tracker = new ResourceTracker();
        try {
            let sendCalls = 0;
            let copyCalls = 0;
            const dbus = new ShelfDbusService(tracker, {
                autoExport: false,
                getLocalUniqueName: () => ':1.100',
                onSendAllToFile: async () => {
                    sendCalls++;
                    return {ok: true, count: 2, reason: ''};
                },
                onCopyAll: async () => {
                    copyCalls++;
                    return {ok: true, count: 3, reason: ''};
                },
            });

            const invoke = async (method, sender) => new Promise(resolve => {
                dbus._impl[method]([], {
                    get_sender: () => sender,
                    return_value: variant => resolve(JSON.parse(variant.deepUnpack()[0])),
                });
            });

            const deniedSend = await invoke('SendAllToFileAsync', ':1.999');
            assertEqual(deniedSend.ok, false);
            assertEqual(deniedSend.reason, 'unauthorized');
            const deniedCopy = await invoke('CopyAllAsync', null);
            assertEqual(deniedCopy.ok, false);
            assertEqual(deniedCopy.reason, 'unauthorized');
            assertEqual(sendCalls, 0);
            assertEqual(copyCalls, 0);

            const allowedSend = await invoke('SendAllToFileAsync', ':1.100');
            assertDeepEqual(allowedSend, {ok: true, count: 2, reason: ''});
            const allowedCopy = await invoke('CopyAllAsync', ':1.100');
            assertDeepEqual(allowedCopy, {ok: true, count: 3, reason: ''});
            assertEqual(sendCalls, 1);
            assertEqual(copyCalls, 1);
        } finally {
            tracker.dispose();
        }
    });

    test('Shelf extension notifies when Nomon File is inactive and Island wires batch header buttons', () => {
        const shelfExtSrc = readRepoFile('extensions', 'shelf', 'extension.js');
        const islandExtSrc = readRepoFile('extensions', 'island', 'extension.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const cssSrc = readRepoFile('extensions', 'island', 'stylesheet.css');

        assert(shelfExtSrc.includes("'OpenForUris'") && shelfExtSrc.includes('Nomon File is unavailable'),
            'extensions/shelf/extension.js must call OpenForUris and notify when Nomon File is unavailable');
        assert(sectionSrc.includes('_sendToFileBtn') && sectionSrc.includes('_copyAllBtn'),
            'ShelfSectionView must render Send to File and Copy All buttons');
        assert(!sectionSrc.includes('destroy_all_children'),
            'ShelfSectionView must continue avoiding destroy_all_children');
        assert(islandExtSrc.includes('onSendToFile') && islandExtSrc.includes('onCopyAll'),
            'extensions/island/extension.js must wire batch shelf callbacks');
        assert(cssSrc.includes('.nomon-island-shelf-action-btn'),
            'Island stylesheet.css must style shelf header batch action buttons');
    });
});

describe('Nomon Shelf - Native File Clipboard Copy & AddFromClipboard', () => {
    test('formatGnomeCopiedFilesPayload formats validated local file:// URIs and filters invalid entries', () => {
        assertEqual(formatGnomeCopiedFilesPayload([]), '');
        assertEqual(formatGnomeCopiedFilesPayload(['https://example.com/a.txt', 'file://remote/a.txt']), '');

        const payload = formatGnomeCopiedFilesPayload([
            'file:///tmp/alpha.txt',
            'file:///tmp/alpha.txt',
            'https://example.com/ignored.txt',
            'file:///tmp/beta%20file.pdf',
        ]);
        assertEqual(payload, 'copy\nfile:///tmp/alpha.txt\nfile:///tmp/beta%20file.pdf');

        const cutPayload = formatGnomeCopiedFilesPayload(['file:///tmp/move.txt'], {action: 'cut'});
        assertEqual(cutPayload, 'cut\nfile:///tmp/move.txt');
    });

    test('buildBatchCopyPlan selects native file mode for file/image shelves and text fallback for mixed shelves', () => {
        const resolveImg = name => `/cache/${name}`;

        const fileAndImage = [
            {id: 'f1', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/doc.pdf', path: '/tmp/doc.pdf', missing: false},
            {id: 'f2', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/gone.pdf', path: '/tmp/gone.pdf', missing: true},
            {id: 'i1', kind: ITEM_KINDS.IMAGE, imageFile: 'shot.png', missing: false},
        ];
        assertDeepEqual(buildBatchCopyPlan(fileAndImage, resolveImg), {
            mode: 'files',
            uris: ['file:///tmp/doc.pdf', 'file:///cache/shot.png'],
            text: '/tmp/doc.pdf\n/cache/shot.png',
        });

        const mixed = [
            ...fileAndImage,
            {id: 't1', kind: ITEM_KINDS.TEXT, text: 'release notes'},
        ];
        assertDeepEqual(buildBatchCopyPlan(mixed, resolveImg), {
            mode: 'text',
            uris: [],
            text: '/tmp/doc.pdf\n/cache/shot.png\nrelease notes',
        });

        const textOnly = [{id: 't1', kind: ITEM_KINDS.TEXT, text: 'plain note'}];
        assertDeepEqual(buildBatchCopyPlan(textOnly, resolveImg), {
            mode: 'text',
            uris: [],
            text: 'plain note',
        });

        const allMissing = [
            {id: 'f2', kind: ITEM_KINDS.FILE, uri: 'file:///tmp/gone.pdf', path: '/tmp/gone.pdf', missing: true},
        ];
        assertDeepEqual(buildBatchCopyPlan(allMissing, resolveImg), {
            mode: 'empty',
            uris: [],
            text: '',
        });
        assertDeepEqual(buildBatchCopyPlan([], resolveImg), {
            mode: 'empty',
            uris: [],
            text: '',
        });
    });

    test('ShelfManagerService.activateItem and copyAll use setClipboardFiles with safe text fallback', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-native-copy-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            storage.checkFileExistsAsync = async path => ({
                exists: path !== '/tmp/missing.pdf',
                isDirectory: false,
            });
            const settings = {
                get_int: key => (key === 'slot-count' ? 6 : 5),
                get_string: () => 'fifo',
                get_boolean: key => key !== 'persist-items',
            };

            let allowNativeFileCopy = true;
            const copiedFiles = [];
            const copiedTexts = [];
            const openedUris = [];

            const manager = new ShelfManagerService(tracker, settings, storage, {
                setClipboardFiles: uris => {
                    copiedFiles.push([...uris]);
                    return allowNativeFileCopy;
                },
                setClipboardText: text => copiedTexts.push(text),
                openLocalUri: uri => openedUris.push(uri),
            });

            const existingFile = (await manager.addFileUri('file:///tmp/report.pdf')).item;
            const missingFile = (await manager.addFileUri('file:///tmp/missing.pdf')).item;
            const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            const cachedImg = (await manager.addImageBase64('image/png', GLib.base64_encode(validPng), 'Clip.png')).item;

            // Existing file activation uses native file clipboard copy
            assertEqual(await manager.activateItem(existingFile.id), true);
            assertDeepEqual(copiedFiles[0], ['file:///tmp/report.pdf']);
            assertEqual(copiedTexts.length, 0);
            assertDeepEqual(openedUris, ['file:///tmp/report.pdf']);

            // Missing file activation preserves plain-text fallback
            assertEqual(await manager.activateItem(missingFile.id), false);
            assertEqual(copiedFiles.length, 1);
            assertEqual(copiedTexts[0], '/tmp/missing.pdf');

            // copyAll on file + cached image shelf uses native file clipboard copy
            const batchNative = await manager.copyAll();
            assertDeepEqual(batchNative, {ok: true, count: 2, skippedCount: 1, reason: ''});
            assertEqual(copiedFiles.length, 2);
            assertEqual(copiedFiles[1][0], 'file:///tmp/report.pdf');
            assert(copiedFiles[1][1].startsWith('file://') && copiedFiles[1][1].endsWith(cachedImg.imageFile),
                'cached image should be included as local file:// URI');

            // When setClipboardFiles fails (returns false), activateItem and copyAll fall back to text
            allowNativeFileCopy = false;
            assertEqual(await manager.activateItem(existingFile.id), true);
            assertEqual(copiedTexts[copiedTexts.length - 1], '/tmp/report.pdf');

            const batchFallback = await manager.copyAll();
            assertDeepEqual(batchFallback, {ok: true, count: 2, skippedCount: 1, reason: ''});
            assert(copiedTexts[copiedTexts.length - 1].includes('/tmp/report.pdf'),
                'copyAll fallback should write newline-separated paths');

            // Adding a text item switches copyAll back to mixed text fallback without calling setClipboardFiles
            allowNativeFileCopy = true;
            const fileCallsBeforeMixed = copiedFiles.length;
            manager.addText('summary note');
            const batchMixed = await manager.copyAll();
            assertDeepEqual(batchMixed, {ok: true, count: 3, skippedCount: 1, reason: ''});
            assertEqual(copiedFiles.length, fileCallsBeforeMixed);
            assert(copiedTexts[copiedTexts.length - 1].endsWith('\nsummary note'),
                'mixed shelf copyAll must preserve newline-separated text fallback');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfManagerService.stageFromClipboard stages file URIs, PNG images, and text with limit enforcement', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-stage-clip-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            storage.checkFileExistsAsync = async () => ({exists: true, isDirectory: false});

            let policy = 'fifo';
            let slotCount = 4;
            const notifications = [];
            let nextPayload = {kind: 'empty'};

            const settings = {
                get_int: key => (key === 'slot-count' ? slotCount : 1),
                get_string: () => policy,
                get_boolean: key => key !== 'persist-items',
            };

            const manager = new ShelfManagerService(tracker, settings, storage, {
                onDropRejected: info => notifications.push(info),
                readClipboardPayload: async () => nextPayload,
            });

            // 1. Empty clipboard
            assertDeepEqual(await manager.stageFromClipboard(), {ok: false, count: 0, reason: 'empty'});

            // 2. File URIs (deduplicated)
            nextPayload = {
                kind: 'files',
                uris: ['file:///tmp/one.txt', 'file:///tmp/one.txt', 'file:///tmp/two.txt'],
            };
            const fileRes = await manager.stageFromClipboard(0);
            assertDeepEqual(fileRes, {ok: true, count: 2, reason: ''});
            assertEqual(manager.getState().items.length, 2);
            assertEqual(manager.getState().items[0].uri, 'file:///tmp/one.txt');
            assertEqual(manager.getState().items[1].uri, 'file:///tmp/two.txt');

            // 3. PNG image payload
            const validPng = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 4, 5, 6, 7]);
            nextPayload = {kind: 'image', mimeType: 'image/png', bytes: validPng, label: 'Screenshot.png'};
            const imgRes = await manager.stageFromClipboard(-1);
            assertDeepEqual(imgRes, {ok: true, count: 1, reason: ''});
            const imgItem = manager.getState().items.find(i => i.kind === ITEM_KINDS.IMAGE);
            assert(imgItem !== undefined, 'PNG clipboard payload should create an image shelf item');
            assertEqual(Gio.File.new_for_path(storage.getImagePath(imgItem.imageFile)).query_exists(null), true);

            // 4. Plain UTF-8 text payload
            nextPayload = {kind: 'text', text: 'staged from clipboard'};
            const textRes = await manager.stageFromClipboard(-1);
            assertDeepEqual(textRes, {ok: true, count: 1, reason: ''});
            assertEqual(manager.getState().items.length, 4);

            // 5. Oversized image/text clipboard payloads trigger rejection notification
            nextPayload = {kind: 'image-too-large'};
            assertDeepEqual(await manager.stageFromClipboard(), {ok: false, count: 0, reason: 'image-too-large'});
            nextPayload = {kind: 'text-too-large'};
            assertDeepEqual(await manager.stageFromClipboard(), {ok: false, count: 0, reason: 'text-too-large'});
            assert(notifications.some(n => n.reason === 'image-too-large'), 'should notify on oversized image');
            assert(notifications.some(n => n.reason === 'text-too-large'), 'should notify on oversized text');

            // 6. Reject policy enforced when shelf is full
            policy = 'reject';
            slotCount = 3;
            const rejectManager = new ShelfManagerService(tracker, settings, storage, {
                readClipboardPayload: async () => ({kind: 'text', text: 'overflow'}),
            });
            rejectManager.addText('a');
            rejectManager.addText('b');
            rejectManager.addText('c');
            assertDeepEqual(await rejectManager.stageFromClipboard(), {ok: false, count: 0, reason: 'full'});

            // 7. Unavailable clipboard callback and cancelled cancellable
            const noClipManager = new ShelfManagerService(tracker, settings, storage);
            assertDeepEqual(await noClipManager.stageFromClipboard(), {
                ok: false,
                count: 0,
                reason: 'clipboard-unavailable',
            });
            const cancelled = new Gio.Cancellable();
            cancelled.cancel();
            assertDeepEqual(await manager.stageFromClipboard(-1, cancelled), {
                ok: false,
                count: 0,
                reason: 'cancelled',
            });
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfDbusService enforces local-sender gate and rate limiting on AddFromClipboardAsync', async () => {
        const tracker = new ResourceTracker();
        try {
            let fakeNow = 1000;
            const receivedSlots = [];
            const pendingResolvers = [];

            const dbus = new ShelfDbusService(tracker, {
                autoExport: false,
                maxConcurrentMutations: 1,
                maxMutationsPerWindow: 2,
                rateWindowMs: 500,
                nowMs: () => fakeNow,
                getLocalUniqueName: () => ':1.100',
                onAddFromClipboard: slotIndex => {
                    receivedSlots.push(slotIndex);
                    return new Promise(resolve => {
                        pendingResolvers.push(() => resolve({ok: true, count: 1, reason: ''}));
                    });
                },
            });

            const invoke = (slotIndex, sender) => new Promise(resolve => {
                dbus._impl.AddFromClipboardAsync([slotIndex], {
                    get_sender: () => sender,
                    return_value: variant => resolve(JSON.parse(variant.deepUnpack()[0])),
                });
            });

            // Remote or null sender is rejected
            assertDeepEqual(await invoke(-1, ':1.999'), {ok: false, count: 0, reason: 'unauthorized'});
            assertDeepEqual(await invoke(0, null), {ok: false, count: 0, reason: 'unauthorized'});
            assertEqual(receivedSlots.length, 0);

            // Local sender enters async mutation; concurrent second call is rate-limited
            const firstPromise = invoke(2, ':1.100');
            const secondPromise = invoke(-1, ':1.100');
            assertDeepEqual(await secondPromise, {ok: false, count: 0, reason: 'rate-limited'});

            await Promise.resolve();
            assertEqual(pendingResolvers.length, 1);
            pendingResolvers.shift()();
            assertDeepEqual(await firstPromise, {ok: true, count: 1, reason: ''});
            assertDeepEqual(receivedSlots, [2]);
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));

            // 2nd call in window succeeds; 3rd is rate-limited until window advances
            const thirdPromise = invoke(-1, ':1.100');
            await Promise.resolve();
            pendingResolvers.shift()();
            assertDeepEqual(await thirdPromise, {ok: true, count: 1, reason: ''});
            await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));

            assertDeepEqual(await invoke(-1, ':1.100'), {ok: false, count: 0, reason: 'rate-limited'});

            fakeNow += 600;
            const afterWindowPromise = invoke(1, ':1.100');
            await Promise.resolve();
            pendingResolvers.shift()();
            assertDeepEqual(await afterWindowPromise, {ok: true, count: 1, reason: ''});
            assertDeepEqual(receivedSlots, [2, -1, 1]);
        } finally {
            tracker.dispose();
        }
    });

    test('Shelf and Island source contracts wire native file copy, async clipboard read, Paste button, and Ctrl+V', () => {
        const shelfExtSrc = readRepoFile('extensions', 'shelf', 'extension.js');
        const islandSvcSrc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const islandExtSrc = readRepoFile('extensions', 'island', 'extension.js');

        assert(
            shelfExtSrc.includes('setClipboardFiles') &&
            shelfExtSrc.includes("'x-special/gnome-copied-files'") &&
            shelfExtSrc.includes('clipboard.set_content(') &&
            shelfExtSrc.includes('clipboard.set_text('),
            'extensions/shelf/extension.js must define setClipboardFiles with set_content and set_text fallback'
        );
        assert(
            shelfExtSrc.includes('readClipboardPayloadAsync') &&
            shelfExtSrc.includes('text/uri-list') &&
            shelfExtSrc.includes('image/png'),
            'extensions/shelf/extension.js must define async readClipboardPayloadAsync for files, PNG images, and text'
        );
        assert(
            islandSvcSrc.includes('addFromClipboard(') &&
            islandSvcSrc.includes("'AddFromClipboard'") &&
            !/^\s*import\b.*extensions\/shelf/m.test(islandSvcSrc),
            'ShelfExtensionService must call AddFromClipboard over D-Bus without importing from extensions/shelf/'
        );
        assert(
            sectionSrc.includes('_pasteBtn') &&
            sectionSrc.includes("label: 'Paste'") &&
            sectionSrc.includes('accessible_name:') &&
            sectionSrc.includes('Clutter.KEY_v') &&
            sectionSrc.includes('key-press-event'),
            'ShelfSectionView must render accessible Paste button and handle Ctrl+V'
        );
        assert(
            islandExtSrc.includes('onAddFromClipboard'),
            'extensions/island/extension.js must wire onAddFromClipboard'
        );
    });
});

describe('Nomon Shelf - Optional Unpinned Auto-Expiration (TTL)', () => {
    test('pruneExpiredShelfItems() keeps everything when ttlMs <= 0 and never removes pinned items', () => {
        const nowMs = 1_000_000;
        const ttlMs = 15 * 60 * 1000;
        const oldPinned = {
            ...createShelfItem({kind: ITEM_KINDS.TEXT, text: 'pinned'}, {id: 'p1', now: 1000}).item,
            pinned: true,
        };
        const oldUnpinned = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'old'}, {id: 'u1', now: 2000}).item;
        const items = [oldPinned, oldUnpinned];

        // Disabled (0, negative, NaN) keeps everything unchanged
        for (const disabledTtl of [0, -1000, NaN]) {
            const res = pruneExpiredShelfItems(items, {nowMs, ttlMs: disabledTtl});
            assertEqual(res.expired.length, 0);
            assertDeepEqual(res.items.map(i => i.id), ['p1', 'u1']);
        }

        // Enabled TTL removes only expired unpinned items and preserves pinned items
        const pruned = pruneExpiredShelfItems(items, {nowMs, ttlMs});
        assertDeepEqual(pruned.items.map(i => i.id), ['p1']);
        assertDeepEqual(pruned.expired.map(i => i.id), ['u1']);
    });

    test('pruneExpiredShelfItems() handles exact boundary timestamps, backwards clock skew, and non-finite createdAt safely', () => {
        const ttlMs = 60_000;
        const nowMs = 500_000;
        const exactBoundary = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'exact'}, {id: 'exact', now: nowMs - ttlMs}).item;
        const justBefore = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'fresh'}, {id: 'fresh', now: nowMs - ttlMs + 1}).item;
        const futureSkew = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'skew'}, {id: 'skew', now: nowMs + 30_000}).item;
        const badCreatedAt = {
            ...createShelfItem({kind: ITEM_KINDS.TEXT, text: 'bad-ts'}, {id: 'bad', now: 1}).item,
            createdAt: NaN,
        };

        const res = pruneExpiredShelfItems([exactBoundary, justBefore, futureSkew, badCreatedAt], {nowMs, ttlMs});
        assertDeepEqual(res.expired.map(i => i.id), ['exact']);
        assertDeepEqual(res.items.map(i => i.id), ['fresh', 'skew', 'bad']);
    });

    test('computeNextExpiryDelaySeconds() returns null when disabled, empty, or pinned-only, and positive integer delay otherwise', () => {
        const nowMs = 1_000_000;
        const ttlMs = 60_000;
        const pinned = {
            ...createShelfItem({kind: ITEM_KINDS.TEXT, text: 'p'}, {id: 'p1', now: 0}).item,
            pinned: true,
        };
        const unpinnedLater = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'u2'}, {id: 'u2', now: nowMs - 10_000}).item;
        const unpinnedSoon = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'u1'}, {id: 'u1', now: nowMs - 58_500}).item;

        assertEqual(computeNextExpiryDelaySeconds([], {nowMs, ttlMs}), null);
        assertEqual(computeNextExpiryDelaySeconds([pinned], {nowMs, ttlMs}), null);
        assertEqual(computeNextExpiryDelaySeconds([unpinnedSoon], {nowMs, ttlMs: 0}), null);
        assertEqual(computeNextExpiryDelaySeconds([unpinnedSoon], {nowMs, ttlMs: -5000}), null);

        // 1500ms remaining -> ceil(1.5) = 2s (ignores older pinned item)
        assertEqual(computeNextExpiryDelaySeconds([pinned, unpinnedLater, unpinnedSoon], {nowMs, ttlMs}), 2);

        // Sub-second remaining and already-expired clamp to at least 1s
        const subSecond = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'sub'}, {id: 'sub', now: nowMs - 59_800}).item;
        assertEqual(computeNextExpiryDelaySeconds([subSecond], {nowMs, ttlMs}), 1);
        const overdue = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'old'}, {id: 'old', now: nowMs - 120_000}).item;
        assertEqual(computeNextExpiryDelaySeconds([overdue], {nowMs, ttlMs}), 1);

        // Backwards clock skew (nowMs < createdAt) yields positive safe delay
        const futureSkew = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'skew'}, {id: 'skew', now: nowMs + 5_000}).item;
        assertEqual(computeNextExpiryDelaySeconds([futureSkew], {nowMs, ttlMs}), 65);
    });

    test('ShelfManagerService keeps everything and schedules zero timers when auto-expire-minutes is 0 (default)', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-ttl-off-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            let fakeWallMs = 10_000_000;
            const oldItem = createShelfItem({kind: ITEM_KINDS.TEXT, text: 'ancient'}, {id: 'old-1', now: 1_000}).item;
            await storage.saveItems([oldItem]);

            const settings = {
                get_int: key => {
                    if (key === 'slot-count')
                        return 5;
                    if (key === 'max-image-size-mb')
                        return 10;
                    if (key === 'auto-expire-minutes')
                        return 0;
                    return 0;
                },
                get_string: () => 'fifo',
                get_boolean: key => key === 'persist-items',
            };

            let resolveHydrated;
            const hydrated = new Promise(resolve => {
                resolveHydrated = resolve;
            });
            const manager = new ShelfManagerService(tracker, settings, storage, {
                wallClockMs: () => fakeWallMs,
                onStateChanged: () => resolveHydrated(),
            });
            await hydrated;
            await manager._persistPromise;

            assertDeepEqual(manager.getState().items.map(i => i.id), ['old-1']);
            assertEqual(manager._expiryTimerId, 0, 'no expiry timer should be scheduled when auto-expire-minutes is 0');
            assertEqual(tracker._sources.size, 0, 'ResourceTracker must hold zero timer sources when disabled');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfManagerService prunes expired unpinned items and cached images on startup while preserving pinned items', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-ttl-startup-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            await storage.saveImageBytes('expired_img.png', pngBytes);
            await storage.saveImageBytes('pinned_img.png', pngBytes);

            const nowMs = 5_000_000;
            const ttlMs = 15 * 60 * 1000;
            const expiredImage = createShelfItem({
                kind: ITEM_KINDS.IMAGE,
                mimeType: 'image/png',
                imageFile: 'expired_img.png',
                byteLength: pngBytes.length,
                label: 'Old.png',
            }, {id: 'exp-img', now: nowMs - ttlMs - 5_000}).item;
            const pinnedExpiredImage = {
                ...createShelfItem({
                    kind: ITEM_KINDS.IMAGE,
                    mimeType: 'image/png',
                    imageFile: 'pinned_img.png',
                    byteLength: pngBytes.length,
                    label: 'Pinned.png',
                }, {id: 'pin-img', now: nowMs - ttlMs - 60_000}).item,
                pinned: true,
            };
            const freshText = createShelfItem(
                {kind: ITEM_KINDS.TEXT, text: 'fresh note'},
                {id: 'fresh-1', now: nowMs - 60_000}
            ).item;

            await storage.saveItems([expiredImage, pinnedExpiredImage, freshText]);

            const settings = {
                get_int: key => {
                    if (key === 'slot-count')
                        return 5;
                    if (key === 'max-image-size-mb')
                        return 10;
                    if (key === 'auto-expire-minutes')
                        return 15;
                    return 0;
                },
                get_string: () => 'fifo',
                get_boolean: key => key === 'persist-items',
            };

            let resolveHydrated;
            const hydrated = new Promise(resolve => {
                resolveHydrated = resolve;
            });
            const manager = new ShelfManagerService(tracker, settings, storage, {
                wallClockMs: () => nowMs,
                onStateChanged: () => resolveHydrated(),
            });

            await hydrated;
            await manager._persistPromise;
            // Allow async fire-and-forget deleteImages() microtasks to finish
            for (let i = 0; i < 4; i++) {
                await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                }));
            }

            assertDeepEqual(manager.getState().items.map(i => i.id), ['pin-img', 'fresh-1']);
            assertEqual(
                Gio.File.new_for_path(storage.getImagePath('expired_img.png')).query_exists(null),
                false,
                'cached image for expired unpinned item must be deleted'
            );
            assertEqual(
                Gio.File.new_for_path(storage.getImagePath('pinned_img.png')).query_exists(null),
                true,
                'cached image for expired pinned item must be preserved'
            );

            const persisted = await storage.loadItems();
            assertDeepEqual(persisted.map(i => i.id), ['pin-img', 'fresh-1']);
            assert(manager._expiryTimerId > 0, 'single-shot expiry timer should be scheduled for remaining unpinned item');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfManagerService schedules single-shot timer only for unpinned items and cancels on pin, clear, disable, or setting=0', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-ttl-lifecycle-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            let fakeWallMs = 2_000_000;
            let autoExpireMinutes = 15;
            const handlers = new Map();
            let nextSigId = 1;

            const settings = {
                get_int: key => {
                    if (key === 'slot-count')
                        return 5;
                    if (key === 'max-image-size-mb')
                        return 10;
                    if (key === 'auto-expire-minutes')
                        return autoExpireMinutes;
                    return 0;
                },
                get_string: () => 'fifo',
                get_boolean: key => key !== 'persist-items',
                connect: (sig, cb) => {
                    const id = nextSigId++;
                    handlers.set(id, {sig, cb});
                    return id;
                },
                disconnect: id => handlers.delete(id),
            };
            const emitSetting = key => {
                for (const {sig, cb} of handlers.values()) {
                    if (sig === `changed::${key}`)
                        cb(settings, key);
                }
            };

            const manager = new ShelfManagerService(tracker, settings, storage, {
                wallClockMs: () => fakeWallMs,
            });
            // Allow watchSettings async import to register signal connections
            for (let i = 0; i < 4; i++) {
                await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    resolve();
                    return GLib.SOURCE_REMOVE;
                }));
            }

            // Empty shelf -> no background timer
            assertEqual(manager._expiryTimerId, 0);
            assertEqual(tracker._sources.size, 0);

            // Adding an unpinned item schedules a single-shot timer
            const added = manager.addText('ephemeral');
            assertEqual(added.ok, true);
            assert(manager._expiryTimerId > 0, 'unpinned item with TTL > 0 must schedule single-shot timer');
            assertEqual(tracker._sources.size, 1);

            // Pinning the only item cancels the timer immediately
            assertEqual(manager.togglePin(added.item.id), true);
            assertEqual(manager._expiryTimerId, 0, 'pinned-only shelf must not keep a background timer');
            assertEqual(tracker._sources.size, 0);

            // Unpinning reschedules the timer
            assertEqual(manager.togglePin(added.item.id), true);
            assert(manager._expiryTimerId > 0, 'unpinning an item must reschedule the expiry timer');

            // Disabling via GSettings (0) cancels the timer without removing items
            autoExpireMinutes = 0;
            emitSetting('auto-expire-minutes');
            assertEqual(manager._expiryTimerId, 0, 'setting auto-expire-minutes=0 must cancel expiry timer');
            assertEqual(tracker._sources.size, 0);
            assertEqual(manager.getState().items.length, 1);

            // Advance wall clock past 15 minutes and re-enable -> prunes immediately and keeps zero timers
            fakeWallMs += 20 * 60 * 1000;
            autoExpireMinutes = 15;
            emitSetting('auto-expire-minutes');
            assertEqual(manager.getState().items.length, 0);
            assertEqual(manager._expiryTimerId, 0);
            assertEqual(tracker._sources.size, 0);

            // Add another item, then dispose -> timer and GSettings signals are all cleaned up
            manager.addText('before-disable');
            assert(manager._expiryTimerId > 0);
            tracker.dispose();
            assertEqual(manager._expiryTimerId, 0);
            assertEqual(tracker._sources.size, 0);
            assertEqual(handlers.size, 0, 'all GSettings signal connections must be disconnected on dispose');
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('Shelf schema and shelfSettingsPage.js expose auto-expire-minutes (default 0) and clear-on-logout (default false) with expected options', () => {
        const schemaXml = readRepoFile(
            'extensions',
            'shelf',
            'schemas',
            'org.gnome.shell.extensions.nomon-shelf.gschema.xml'
        );
        const prefsSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'shelfSettingsPage.js');

        assert(
            /<key\s+name="auto-expire-minutes"\s+type="i">[\s\S]*?<default>0<\/default>/.test(schemaXml),
            'schema must define auto-expire-minutes (type="i") with default 0'
        );
        assert(
            /<key\s+name="clear-on-logout"\s+type="b">[\s\S]*?<default>false<\/default>/.test(schemaXml),
            'schema must define clear-on-logout (type="b") with default false'
        );
        assert(
            prefsSrc.includes('Auto-expire unpinned items') &&
            prefsSrc.includes("'auto-expire-minutes'") &&
            prefsSrc.includes("'clear-on-logout'") &&
            prefsSrc.includes("label: 'Off'") &&
            prefsSrc.includes("label: '1h'") &&
            prefsSrc.includes("label: '6h'") &&
            prefsSrc.includes("label: '24h'") &&
            prefsSrc.includes("label: 'On Logout'"),
            'shelfSettingsPage.js must expose Auto-expire unpinned items with Off, 1h, 6h, 24h, and On Logout options'
        );
    });
});

describe('Nomon Shelf - Bounded Batch Concurrency & Single Persist/Emit', () => {
    const delayMs = (ms, cancellable = null) => new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled?.()) {
            reject(new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Cancelled',
            }));
            return;
        }
        let cancelId = 0;
        let timerId = 0;
        const finish = (isErr, err = null) => {
            if (timerId) {
                GLib.Source.remove(timerId);
                timerId = 0;
            }
            if (cancelId && cancellable) {
                const id = cancelId;
                cancelId = 0;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    try {
                        cancellable.disconnect(id);
                    } catch {
                        // Already disconnected
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
            if (isErr)
                reject(err);
            else
                resolve();
        };
        if (cancellable) {
            cancelId = cancellable.connect(() => {
                finish(true, new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Cancelled',
                }));
            });
        }
        timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            timerId = 0;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });
    });

    test('addFileUris() bounds checkFileExistsAsync to 4 concurrent workers (>1), emits/persists once, and preserves order, slotIndex, MAX_SLOTS=8, and per-item error isolation', async () => {
        const tracker = new ResourceTracker();
        try {
            let inFlight = 0;
            let maxInFlight = 0;
            let saveCalls = 0;
            let stateEmits = 0;
            const deletedImageBatches = [];
            const rejectionReasons = [];

            const mockStorage = {
                loadItems: async () => [],
                cleanupOrphanImages: async () => [],
                saveItems: async () => {
                    saveCalls += 1;
                },
                deleteStateFile: async () => {},
                deleteImages: async filenames => {
                    deletedImageBatches.push([...filenames]);
                    return filenames;
                },
                checkFileExistsAsync: async (path, cancellable) => {
                    inFlight += 1;
                    if (inFlight > maxInFlight)
                        maxInFlight = inFlight;
                    try {
                        // Stagger delays inversely so later items finish earlier
                        const idx = Number((path.match(/file-(\d+)/) || [])[1] ?? 0);
                        await delayMs(Math.max(5, 35 - idx * 3), cancellable);
                        if (path.includes('file-2'))
                            throw new Error('transient I/O error');
                        return {exists: !path.includes('file-4'), isDirectory: path.includes('file-1')};
                    } finally {
                        inFlight -= 1;
                    }
                },
            };

            const settings = {
                get_int: key => (key === 'slot-count' ? MAX_SLOTS : 10),
                get_string: () => 'reject',
                get_boolean: key => key === 'persist-items',
            };

            const manager = new ShelfManagerService(tracker, settings, mockStorage, {
                onStateChanged: () => { stateEmits += 1; },
                onDropRejected: info => { rejectionReasons.push(info.reason); },
            });
            // Let initial _hydrateAsync settle
            await delayMs(20);
            stateEmits = 0;
            saveCalls = 0;

            // Pre-populate slot 0 so we can verify slotIndex targeting on first URI
            manager.addText('existing-slot-0');
            await manager._persistPromise;
            stateEmits = 0;
            saveCalls = 0;

            // 9 valid file URIs + 1 invalid URI: shelf has 1 item + MAX_SLOTS=8 -> 7 added, 3 rejected (1 invalid + 2 full)
            const batchUris = [
                'file:///tmp/file-0.txt',
                'file:///tmp/file-1.dir',
                'file:///tmp/file-2.txt',
                'https://example.com/rejected.txt',
                'file:///tmp/file-3.txt',
                'file:///tmp/file-4.txt',
                'file:///tmp/file-5.txt',
                'file:///tmp/file-6.txt',
                'file:///tmp/file-7.txt',
                'file:///tmp/file-8.txt',
            ];

            const res = await manager.addFileUris(batchUris, 1);
            await manager._persistPromise;

            assertEqual(res.ok, true);
            assertEqual(res.items.length, 7, 'Should add 7 items up to MAX_SLOTS = 8');
            assertEqual(res.rejected.length, 3, 'Should reject 1 invalid URI and 2 overflow URIs');
            assertEqual(res.rejected[0].reason, 'unsupported-scheme');
            assertEqual(res.rejected[1].reason, 'full');
            assertEqual(res.rejected[2].reason, 'full');
            assertDeepEqual(rejectionReasons, ['unsupported-scheme']);

            // Concurrency proof: bounded at 4 and strictly > 1
            assert(maxInFlight > 1, `Expected >1 concurrent checkFileExistsAsync workers, got ${maxInFlight}`);
            assert(maxInFlight <= 4, `Expected <=4 concurrent checkFileExistsAsync workers, got ${maxInFlight}`);

            // Single emit and single persist for the entire batch
            assertEqual(stateEmits, 1, 'Batch addFileUris must emit state change exactly once');
            assertEqual(saveCalls, 1, 'Batch addFileUris must call saveItems exactly once');

            // Input order preserved despite staggered completion delays
            assertDeepEqual(
                res.items.map(i => i.path),
                [
                    '/tmp/file-0.txt',
                    '/tmp/file-1.dir',
                    '/tmp/file-2.txt',
                    '/tmp/file-3.txt',
                    '/tmp/file-4.txt',
                    '/tmp/file-5.txt',
                    '/tmp/file-6.txt',
                ]
            );
            // Slot targeting on first item (index 1)
            assertEqual(manager.getState().items[1].path, '/tmp/file-0.txt');
            // Directory flag and per-item error isolation (file-2 threw -> missing: true; file-4 !exists -> missing: true)
            assertEqual(res.items[1].isDirectory, true);
            assertEqual(res.items[2].missing, true, 'Throwing checkFileExistsAsync must isolate error and mark item missing');
            assertEqual(res.items[4].missing, true);
            assertEqual(res.items[0].missing, false);
            assertEqual(res.items[3].missing, false);
        } finally {
            tracker.dispose();
        }
    });

    test('addFileUris() returns disposed without mutating state when disposed while checks are in flight', async () => {
        const tracker = new ResourceTracker();
        let stateEmits = 0;
        let startedCount = 0;
        const mockStorage = {
            loadItems: async () => [],
            cleanupOrphanImages: async () => [],
            saveItems: async () => {},
            deleteStateFile: async () => {},
            deleteImages: async () => [],
            checkFileExistsAsync: async (_path, cancellable) => {
                startedCount += 1;
                if (startedCount === 2)
                    tracker.dispose();
                await delayMs(40, cancellable);
                return {exists: true, isDirectory: false};
            },
        };
        const settings = {
            get_int: key => (key === 'slot-count' ? 6 : 10),
            get_string: () => 'fifo',
            get_boolean: () => true,
        };
        const manager = new ShelfManagerService(tracker, settings, mockStorage, {
            onStateChanged: () => { stateEmits += 1; },
        });
        await delayMs(15);
        stateEmits = 0;

        const res = await manager.addFileUris([
            'file:///tmp/d-0.txt',
            'file:///tmp/d-1.txt',
            'file:///tmp/d-2.txt',
            'file:///tmp/d-3.txt',
        ]);
        assertDeepEqual(res, {ok: false, reason: 'disposed', items: [], rejected: []});
        assertEqual(manager.getState().items.length, 0, 'Disposed batch must not mutate in-memory items');
        assertEqual(stateEmits, 0, 'Disposed batch must not emit state changes');
    });

    test('refreshFileStatus() checks file items with concurrency <= 4 (>1) and handles cancellation cleanly', async () => {
        const tracker = new ResourceTracker();
        try {
            let inFlight = 0;
            let maxInFlight = 0;
            let mode = 'add';
            let cancelDuringRefresh = null;

            const mockStorage = {
                loadItems: async () => [],
                cleanupOrphanImages: async () => [],
                saveItems: async () => {},
                deleteStateFile: async () => {},
                deleteImages: async () => [],
                checkFileExistsAsync: async (path, cancellable) => {
                    if (mode === 'add')
                        return {exists: true, isDirectory: false};

                    inFlight += 1;
                    if (inFlight > maxInFlight)
                        maxInFlight = inFlight;
                    try {
                        if (mode === 'cancel' && cancelDuringRefresh && path.includes('r-1'))
                            cancelDuringRefresh.cancel();
                        await delayMs(25, cancellable);
                        return {exists: !path.includes('r-3') && !path.includes('r-6'), isDirectory: false};
                    } finally {
                        inFlight -= 1;
                    }
                },
            };

            const settings = {
                get_int: key => (key === 'slot-count' ? 8 : 10),
                get_string: () => 'fifo',
                get_boolean: () => false,
            };
            const manager = new ShelfManagerService(tracker, settings, mockStorage);
            await delayMs(15);

            const uris = [];
            for (let i = 0; i < 8; i++)
                uris.push(`file:///tmp/r-${i}.txt`);
            const added = await manager.addFileUris(uris);
            assertEqual(added.ok, true);
            assertEqual(added.items.length, 8);

            // Concurrent refresh
            mode = 'refresh';
            const refreshed = await manager.refreshFileStatus();
            assertEqual(refreshed, true);
            assert(maxInFlight > 1, `Expected >1 concurrent refresh workers, got ${maxInFlight}`);
            assert(maxInFlight <= 4, `Expected <=4 concurrent refresh workers, got ${maxInFlight}`);

            const itemsAfter = manager.getState().items;
            assertEqual(itemsAfter.find(i => i.path === '/tmp/r-3.txt').missing, true);
            assertEqual(itemsAfter.find(i => i.path === '/tmp/r-6.txt').missing, true);
            assertEqual(itemsAfter.find(i => i.path === '/tmp/r-0.txt').missing, false);

            // Cancelled refresh via _refreshFileStatusWithCancellable returns false cleanly
            mode = 'cancel';
            cancelDuringRefresh = new Gio.Cancellable();
            const cancelRes = await manager._refreshFileStatusWithCancellable(cancelDuringRefresh);
            assertEqual(cancelRes, false);
            assertEqual(tracker._cancellables.size, 0);
        } finally {
            tracker.dispose();
        }
    });

    test('ShelfStorageService.deleteImages() runs deleteFileNoFollowAsync with concurrency <= 4 (>1), preserves input order, and returns partial deletions on cancellation without throwing', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-del-conc-XXXXXX');
        try {
            const imagesDir = GLib.build_filenamev([tmpDir, 'images']);
            GLib.mkdir_with_parents(imagesDir, 0o700);

            const filenames = [];
            for (let i = 0; i < 8; i++) {
                const name = `img_${i}.png`;
                filenames.push(name);
                GLib.file_set_contents(GLib.build_filenamev([imagesDir, name]), `PNG-${i}`);
            }

            let inFlight = 0;
            let maxInFlight = 0;
            const storage = new ShelfStorageService({
                baseDir: tmpDir,
                deleteFileNoFollowAsync: async (file, cancellable) => {
                    inFlight += 1;
                    if (inFlight > maxInFlight)
                        maxInFlight = inFlight;
                    try {
                        const base = GLib.path_get_basename(file.get_path());
                        const idx = Number((base.match(/img_(\d+)/) || [])[1] ?? 0);
                        // Inverse delay to verify input ordering is preserved
                        await delayMs(Math.max(5, 35 - idx * 3), cancellable);
                        return idx !== 3; // simulate img_3 already absent
                    } finally {
                        inFlight -= 1;
                    }
                },
            });

            const deleted = await storage.deleteImages(filenames);
            assert(maxInFlight > 1, `Expected >1 concurrent delete workers, got ${maxInFlight}`);
            assert(maxInFlight <= 4, `Expected <=4 concurrent delete workers, got ${maxInFlight}`);
            assertDeepEqual(deleted, [
                'img_0.png',
                'img_1.png',
                'img_2.png',
                'img_4.png',
                'img_5.png',
                'img_6.png',
                'img_7.png',
            ]);

            // Cancellation returns filenames deleted so far without throwing
            const cancellable = new Gio.Cancellable();
            const cancelStorage = new ShelfStorageService({
                baseDir: tmpDir,
                deleteFileNoFollowAsync: async (file, workerCancellable) => {
                    const base = GLib.path_get_basename(file.get_path());
                    const idx = Number((base.match(/img_(\d+)/) || [])[1] ?? 0);
                    if (idx === 0) {
                        await delayMs(5, workerCancellable);
                        cancellable.cancel();
                        return true;
                    }
                    await delayMs(60, workerCancellable);
                    return true;
                },
            });

            const partialDeleted = await cancelStorage.deleteImages(filenames, cancellable);
            assertDeepEqual(partialDeleted, ['img_0.png']);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });
});

describe('Nomon Shelf - Skipped Count & Inline Status Feedback', () => {
    test('formatShelfActionStatus formats success, partial-skip, and error messages for batch actions', () => {
        assertDeepEqual(
            formatShelfActionStatus('copyAll', {ok: true, count: 2, skippedCount: 0, reason: ''}),
            {text: 'Copied 2 items', tone: 'success'}
        );
        assertDeepEqual(
            formatShelfActionStatus('copyAll', {ok: true, count: 2, skippedCount: 1, reason: ''}),
            {text: 'Copied 2 items (1 missing file skipped)', tone: 'warning'}
        );
        assertDeepEqual(
            formatShelfActionStatus('copyAll', {ok: false, count: 0, skippedCount: 2, reason: 'empty'}),
            {text: 'All shelf files are missing', tone: 'error'}
        );

        assertDeepEqual(
            formatShelfActionStatus('sendToFile', {ok: true, count: 1, skippedCount: 0, reason: ''}),
            {text: 'Sent 1 file to File', tone: 'success'}
        );
        assertDeepEqual(
            formatShelfActionStatus('sendToFile', {ok: true, count: 2, skippedCount: 1, reason: ''}),
            {text: 'Sent 2 files to File (1 missing file skipped)', tone: 'warning'}
        );
        assertDeepEqual(
            formatShelfActionStatus('sendToFile', {ok: false, count: 0, skippedCount: 0, reason: 'file-unavailable'}),
            {text: 'Nomon File is unavailable', tone: 'error'}
        );

        assertDeepEqual(
            formatShelfActionStatus('addFromClipboard', {ok: true, count: 1, reason: ''}),
            {text: 'Added 1 item from clipboard', tone: 'success'}
        );
        assertDeepEqual(
            formatShelfActionStatus('addFromClipboard', {ok: false, count: 0, reason: 'empty'}),
            {text: 'Clipboard is empty', tone: 'warning'}
        );
        assertDeepEqual(
            formatShelfActionStatus('addFromClipboard', {ok: false, count: 0, reason: 'shelf-full'}),
            {text: 'Shelf is full', tone: 'warning'}
        );
    });

    test('ShelfManagerService reports skippedCount for all-missing and zero-missing batches', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-skip-count-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const storage = new ShelfStorageService({baseDir: tmpDir});
            storage.checkFileExistsAsync = async path => ({
                exists: path === '/tmp/present.txt',
                isDirectory: false,
            });
            const settings = {
                get_int: key => (key === 'slot-count' ? 6 : 5),
                get_string: () => 'fifo',
                get_boolean: key => key !== 'persist-items',
            };
            const manager = new ShelfManagerService(tracker, settings, storage, {
                setClipboardText: () => {},
                openInNomonFile: async uris => ({ok: true, count: uris.length}),
            });

            await manager.addFileUri('file:///tmp/gone-a.txt');
            await manager.addFileUri('file:///tmp/gone-b.txt');

            const allMissingCopy = await manager.copyAll();
            assertDeepEqual(allMissingCopy, {ok: false, count: 0, skippedCount: 2, reason: 'empty'});

            const allMissingSend = await manager.sendAllToNomonFile();
            assertDeepEqual(allMissingSend, {ok: false, count: 0, skippedCount: 2, reason: 'no-files'});

            manager.clear({keepPinned: false});
            await manager.addFileUri('file:///tmp/present.txt');
            const zeroMissingSend = await manager.sendAllToNomonFile();
            assertDeepEqual(zeroMissingSend, {ok: true, count: 1, skippedCount: 0, reason: ''});
        } finally {
            tracker.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfSectionView, ShelfExtensionService, extension.js, and stylesheet.css wire inline status feedback', () => {
        const serviceSrc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const extSrc = readRepoFile('extensions', 'island', 'extension.js');
        const cssSrc = readRepoFile('extensions', 'island', 'stylesheet.css');

        assert(serviceSrc.includes('skippedCount'), 'ShelfExtensionService must forward skippedCount from D-Bus responses');
        assert(
            sectionSrc.includes('nomon-island-shelf-status') &&
            sectionSrc.includes('showStatus(') &&
            sectionSrc.includes('clearStatus(') &&
            sectionSrc.includes('this._tracker.timeout('),
            'ShelfSectionView must render a ResourceTracker-managed inline status bar'
        );
        assert(
            extSrc.includes('formatShelfActionStatus') &&
            extSrc.includes("companions?.getView('shelf')?.showStatus?.("),
            'extensions/island/extension.js must display inline feedback for shelf batch actions'
        );
        assert(
            cssSrc.includes('.nomon-island-shelf-status') &&
            cssSrc.includes('.nomon-island-shelf-status-warning') &&
            cssSrc.includes('.nomon-island-shelf-status-error'),
            'Island stylesheet.css must style shelf inline status tones'
        );
    });

    test('ShelfExtensionService.activateItem returns D-Bus (b) result and Shelf prefs/schema/UI uphold honest copy-focused contracts', () => {
        const serviceSrc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const sectionSrc = readRepoFile('extensions', 'island', 'ui', 'shelfSectionView.js');
        const extSrc = readRepoFile('extensions', 'island', 'extension.js');
        const cssSrc = readRepoFile('extensions', 'island', 'stylesheet.css');
        const schemaSrc = readRepoFile('extensions', 'shelf', 'schemas', 'org.gnome.shell.extensions.nomon-shelf.gschema.xml');
        const prefsSrc = readRepoFile('extensions', 'shelf', 'prefs.js');
        const managerPageSrc = readRepoFile('tools', 'manager', 'ui', 'settings', 'shelfSettingsPage.js');

        // Honest copy: no misleading promises of dragging out to external apps
        assert(
            !schemaSrc.toLowerCase().includes('dragging them out to another app') &&
            !schemaSrc.toLowerCase().includes('another app'),
            'Shelf gschema must not promise dragging items out to another app'
        );
        assert(
            !managerPageSrc.toLowerCase().includes('dragging out to another app') &&
            !managerPageSrc.toLowerCase().includes('another app'),
            'Manager shelfSettingsPage must not promise dragging items out to another app'
        );
        assert(
            !prefsSrc.toLowerCase().includes('another app'),
            'Shelf prefs.js must not promise dragging items out to another app'
        );

        // ShelfExtensionService.activateItem awaits D-Bus (b) reply instead of fire-and-forget invoke
        const activateMatch = serviceSrc.match(/async activateItem\(id\)\s*\{[\s\S]*?\n    \}/);
        assert(activateMatch !== null, 'ShelfExtensionService.activateItem must be async');
        assert(
            activateMatch[0].includes("this._bridge.call('ActivateItem'") &&
            activateMatch[0].includes("replyType: '(b)'") &&
            activateMatch[0].includes('deepUnpack'),
            'ShelfExtensionService.activateItem must await D-Bus (b) reply via _bridge.call'
        );

        // ShelfSectionView visual Copied confirmation (~1200ms, ResourceTracker-managed, cleaned on redraw/hide/dispose)
        assert(
            sectionSrc.includes('SHELF_COPIED_FEEDBACK_MS = 1200') &&
            sectionSrc.includes('showCopiedFeedback(') &&
            sectionSrc.includes('_clearSlotCopiedFeedback(') &&
            sectionSrc.includes("slot.copiedBadge.text = 'Copied'") &&
            sectionSrc.includes('nomon-island-shelf-slot-copied-badge') &&
            sectionSrc.includes('this._tracker.timeout(timeoutMs,'),
            'ShelfSectionView must provide a ResourceTracker-managed 1200ms Copied confirmation'
        );

        // extension.js shows Copied confirmation only when ActivateItem resolves true for non-missing text/image
        assert(
            extSrc.includes('Promise.resolve(svc.activateItem(id)).then(ok =>') &&
            extSrc.includes("if (ok && !isFile && !item?.missing)") &&
            extSrc.includes("companions?.getView('shelf')?.showCopiedFeedback?.(id)"),
            'extension.js must show Copied visual confirmation only when ActivateItem returns true'
        );

        // Dark, light, and high-contrast styles for Copied badge
        assert(
            cssSrc.includes('.nomon-island-shelf-slot-copied') &&
            cssSrc.includes('.nomon-island-shelf-slot-copied-badge') &&
            cssSrc.includes('.nomon-island-theme-light .nomon-island-shelf-slot-copied-badge') &&
            cssSrc.includes('.nomon-island-theme-high-contrast .nomon-island-shelf-slot-copied-badge') &&
            cssSrc.includes('.nomon-island-theme-light.nomon-island-theme-high-contrast .nomon-island-shelf-slot-copied-badge'),
            'Island stylesheet.css must style shelf slot Copied confirmation across dark, light, and high-contrast themes'
        );
    });
});

describe('Nomon Shelf - Screen-Lock Guard & Session-Scoped Clear-on-Logout', () => {
    const flushAsync = async (cycles = 4) => {
        for (let i = 0; i < cycles; i++) {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
        }
    };

    test('buildSessionToken prioritizes XDG_SESSION_ID, supports deterministic fallbacks, and strips control chars', () => {
        assertEqual(
            buildSessionToken({
                XDG_SESSION_ID: '  42\n ',
                WAYLAND_DISPLAY: 'wayland-0',
                DISPLAY: ':0',
            }),
            'xdg-session:42',
            'XDG_SESSION_ID must take priority over fallback env values'
        );

        const fallbackA = buildSessionToken({
            XDG_SESSION_ID: '   ',
            DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
            WAYLAND_DISPLAY: 'wayland-0',
            XDG_RUNTIME_DIR: '/run/user/1000',
            USER: 'alice',
        });
        const fallbackB = buildSessionToken({
            DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
            WAYLAND_DISPLAY: 'wayland-0',
            XDG_RUNTIME_DIR: '/run/user/1000',
            LOGNAME: 'alice',
        });
        assertEqual(fallbackA, fallbackB, 'fallback token must be deterministic across USER and LOGNAME');
        assert(fallbackA.startsWith('fallback:'), 'fallback token must use fallback: prefix');
        assert(fallbackA.includes('wayland=wayland-0'), 'fallback token must include available session values');

        const differentFallback = buildSessionToken({
            DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus-2',
            WAYLAND_DISPLAY: 'wayland-1',
        });
        assert(fallbackA !== differentFallback, 'different fallback environments must yield different tokens');

        assertEqual(
            buildSessionToken({}),
            'fallback:default',
            'empty environment must yield deterministic default fallback token'
        );
        assertEqual(
            buildSessionToken(null),
            'fallback:default',
            'null environment must yield deterministic default fallback token'
        );
    });

    test('shouldClearOnLogoutHydrate distinguishes same-session unlock from new login session', () => {
        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: false,
                storedSessionToken: null,
                currentSessionToken: 'xdg-session:2',
            }),
            false,
            'must never clear when clearOnLogout is false'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: 'xdg-session:2',
                currentSessionToken: 'xdg-session:2',
            }),
            false,
            'matching session marker must not clear unpinned items on unlock'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: '  xdg-session:2\n',
                currentSessionToken: 'xdg-session:2',
            }),
            false,
            'matching session marker with surrounding whitespace must not clear'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: null,
                currentSessionToken: 'xdg-session:2',
            }),
            true,
            'missing session marker must trigger clear on new login'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: '   ',
                currentSessionToken: 'xdg-session:2',
            }),
            true,
            'blank session marker must trigger clear'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: 'xdg-session:2',
                currentSessionToken: 'xdg-session:3',
            }),
            true,
            'mismatched session marker must trigger clear on new login'
        );

        assertEqual(
            shouldClearOnLogoutHydrate({
                clearOnLogout: true,
                storedSessionToken: 'xdg-session:2',
                currentSessionToken: '',
            }),
            true,
            'missing current session token must fail safe to clearing'
        );
    });

    test('ShelfStorageService reads, writes (0700/0600), and deletes runtime session marker without following symlinks', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-session-marker-XXXXXX');
        try {
            const baseDir = GLib.build_filenamev([tmpDir, 'data']);
            const runtimeDir = GLib.build_filenamev([tmpDir, 'runtime']);
            const storage = new ShelfStorageService({baseDir, runtimeDir});

            assertEqual(await storage.readSessionMarker(), null, 'missing marker must return null');

            const wrote = await storage.writeSessionMarker('xdg-session:7');
            assertEqual(wrote, true, 'writeSessionMarker must succeed');
            assertEqual(await storage.readSessionMarker(), 'xdg-session:7');

            const markerFile = Gio.File.new_for_path(storage.sessionMarkerPath);
            const markerInfo = markerFile.query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(
                markerInfo.get_attribute_uint32('unix::mode') & 0o777,
                0o600,
                'session marker file must be owner-only (0600)'
            );

            const dirInfo = markerFile.get_parent().query_info(
                'unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            assertEqual(
                dirInfo.get_attribute_uint32('unix::mode') & 0o777,
                0o700,
                'session marker runtime directory must be owner-only (0700)'
            );

            const deleted = await storage.deleteSessionMarker();
            assertEqual(deleted, true, 'deleteSessionMarker must remove regular marker file');
            assertEqual(await storage.readSessionMarker(), null, 'deleted marker must read back as null');

            // Symlink refusal on read and delete
            const decoyPath = GLib.build_filenamev([tmpDir, 'decoy.txt']);
            GLib.file_set_contents(decoyPath, 'xdg-session:spoofed\n');
            markerFile.make_symbolic_link(decoyPath, null);

            assertEqual(
                await storage.readSessionMarker(),
                null,
                'readSessionMarker must reject symlinked marker'
            );
            assertEqual(
                await storage.deleteSessionMarker(),
                false,
                'deleteSessionMarker must refuse symlinked marker'
            );
            assertEqual(
                Gio.File.new_for_path(decoyPath).query_exists(null),
                true,
                'symlink target must remain untouched'
            );

            // Empty runtimeDir (restricted environment) must degrade cleanly without throwing
            const restrictedStorage = new ShelfStorageService({baseDir, runtimeDir: ''});
            assertEqual(restrictedStorage.sessionMarkerPath, null);
            assertEqual(await restrictedStorage.readSessionMarker(), null);
            assertEqual(await restrictedStorage.writeSessionMarker('xdg-session:7'), false);
            assertEqual(await restrictedStorage.deleteSessionMarker(), false);
        } finally {
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfManagerService preserves unpinned items and cached images across same-session screen lock/unlock', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-lock-unlock-XXXXXX');
        let tracker1 = new ResourceTracker();
        let tracker2 = new ResourceTracker();
        try {
            const baseDir = GLib.build_filenamev([tmpDir, 'data']);
            const runtimeDir = GLib.build_filenamev([tmpDir, 'runtime']);
            const storage = new ShelfStorageService({baseDir, runtimeDir});
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4]);
            const pngBase64 = GLib.base64_encode(pngBytes);

            const makeSettings = () => ({
                get_int: key => (key === 'slot-count' ? 5 : key === 'max-image-size-mb' ? 10 : 0),
                get_string: () => 'fifo',
                get_boolean: key => key === 'persist-items' || key === 'clear-on-logout',
            });

            // 1. Initial login session
            let resolveHydrated1;
            const hydrated1 = new Promise(resolve => {
                resolveHydrated1 = resolve;
            });
            const manager1 = new ShelfManagerService(tracker1, makeSettings(), storage, {
                getSessionToken: () => 'xdg-session:10',
                onStateChanged: () => resolveHydrated1(),
            });
            await hydrated1;
            assertEqual(
                await storage.readSessionMarker(),
                'xdg-session:10',
                'initial hydration with clear-on-logout enabled must write session marker'
            );

            const unpinnedText = manager1.addText('keep across lock');
            const pinnedText = manager1.addText('pinned note');
            manager1.togglePin(pinnedText.item.id);
            const unpinnedImage = await manager1.addImageBase64('image/png', pngBase64, 'shot.png');
            assertEqual(unpinnedImage.ok, true);
            await manager1._persistPromise;

            const cachedImagePath = storage.getImagePath(unpinnedImage.item.imageFile);
            assertEqual(Gio.File.new_for_path(cachedImagePath).query_exists(null), true);

            // 2. Simulate screen lock: disable() skips clearUnpinnedOnLogout() and disposes tracker
            tracker1.dispose();
            assertEqual(
                await storage.readSessionMarker(),
                'xdg-session:10',
                'screen lock must leave session marker intact'
            );

            // 3. Simulate screen unlock in the same session: enable() constructs a new ShelfManagerService
            let resolveHydrated2;
            const hydrated2 = new Promise(resolve => {
                resolveHydrated2 = resolve;
            });
            const manager2 = new ShelfManagerService(tracker2, makeSettings(), storage, {
                getSessionToken: () => 'xdg-session:10',
                onStateChanged: () => resolveHydrated2(),
            });
            await hydrated2;
            await manager2._persistPromise;
            await flushAsync();

            const unlockedIds = manager2.getState().items.map(i => i.id);
            assertDeepEqual(
                unlockedIds,
                [unpinnedText.item.id, pinnedText.item.id, unpinnedImage.item.id],
                'same-session unlock must preserve unpinned text, pinned text, and unpinned image'
            );
            assertEqual(
                Gio.File.new_for_path(cachedImagePath).query_exists(null),
                true,
                'same-session unlock must preserve cached image file on disk'
            );
        } finally {
            tracker1.dispose();
            tracker2.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('ShelfManagerService clears unpinned items and cached images on new login session (marker mismatch or missing) and on logout', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-new-session-XXXXXX');
        let tracker1 = new ResourceTracker();
        let tracker2 = new ResourceTracker();
        let tracker3 = new ResourceTracker();
        try {
            const baseDir = GLib.build_filenamev([tmpDir, 'data']);
            const runtimeDir = GLib.build_filenamev([tmpDir, 'runtime']);
            const storage = new ShelfStorageService({baseDir, runtimeDir});
            const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 5, 6, 7, 8]);
            const pngBase64 = GLib.base64_encode(pngBytes);

            const makeSettings = () => ({
                get_int: key => (key === 'slot-count' ? 5 : key === 'max-image-size-mb' ? 10 : 0),
                get_string: () => 'fifo',
                get_boolean: key => key === 'persist-items' || key === 'clear-on-logout',
            });

            // Session A starts and stages unpinned text, unpinned image, and pinned text
            let resolveHydrated1;
            const hydrated1 = new Promise(resolve => {
                resolveHydrated1 = resolve;
            });
            const manager1 = new ShelfManagerService(tracker1, makeSettings(), storage, {
                getSessionToken: () => 'xdg-session:10',
                onStateChanged: () => resolveHydrated1(),
            });
            await hydrated1;

            const unpinned1 = manager1.addText('ephemeral session A');
            const pinned1 = manager1.addText('pinned forever');
            manager1.togglePin(pinned1.item.id);
            const img1 = await manager1.addImageBase64('image/png', pngBase64, 'ephemeral.png');
            await manager1._persistPromise;
            const img1Path = storage.getImagePath(img1.item.imageFile);
            assertEqual(Gio.File.new_for_path(img1Path).query_exists(null), true);

            // Simulate abrupt session end (SIGKILL without clearUnpinnedOnLogout) -> next login has new XDG_SESSION_ID
            tracker1.dispose();

            let resolveHydrated2;
            const hydrated2 = new Promise(resolve => {
                resolveHydrated2 = resolve;
            });
            const manager2 = new ShelfManagerService(tracker2, makeSettings(), storage, {
                getSessionToken: () => 'xdg-session:11',
                onStateChanged: () => resolveHydrated2(),
            });
            await hydrated2;
            await manager2._persistPromise;
            await flushAsync();

            assertDeepEqual(
                manager2.getState().items.map(i => i.id),
                [pinned1.item.id],
                'new login session with different XDG_SESSION_ID must clear unpinned items and keep pinned items'
            );
            assertEqual(
                Gio.File.new_for_path(img1Path).query_exists(null),
                false,
                'cached image for unpinned item must be deleted on new login session'
            );
            assertEqual(
                await storage.readSessionMarker(),
                'xdg-session:11',
                'new login session must update the runtime session marker'
            );

            // Add another unpinned item in session B, then perform a clean logout via clearUnpinnedOnLogout()
            const unpinned2 = manager2.addText('ephemeral session B');
            await manager2._persistPromise;
            const removedOnLogout = await manager2.clearUnpinnedOnLogout();
            assertDeepEqual(removedOnLogout.map(i => i.id), [unpinned2.item.id]);
            assertEqual(
                await storage.readSessionMarker(),
                null,
                'clearUnpinnedOnLogout must delete the runtime session marker'
            );
            tracker2.dispose();

            // Even if an unpinned item somehow remained on disk without a marker (e.g. wiped $XDG_RUNTIME_DIR),
            // hydrating with missing marker clears unpinned items and writes the new marker
            await storage.saveItems([unpinned1.item, {...pinned1.item, pinned: true}]);
            let resolveHydrated3;
            const hydrated3 = new Promise(resolve => {
                resolveHydrated3 = resolve;
            });
            const manager3 = new ShelfManagerService(tracker3, makeSettings(), storage, {
                getSessionToken: () => 'xdg-session:12',
                onStateChanged: () => resolveHydrated3(),
            });
            await hydrated3;
            await manager3._persistPromise;
            await flushAsync();

            assertDeepEqual(
                manager3.getState().items.map(i => i.id),
                [pinned1.item.id],
                'missing runtime session marker must clear unpinned items on hydrate'
            );
            assertEqual(await storage.readSessionMarker(), 'xdg-session:12');
        } finally {
            tracker1.dispose();
            tracker2.dispose();
            tracker3.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('Enabling clear-on-logout mid-session immediately writes session marker so subsequent lock/unlock keeps items', async () => {
        const tmpDir = GLib.dir_make_tmp('nomon-shelf-toggle-logout-XXXXXX');
        const tracker1 = new ResourceTracker();
        const tracker2 = new ResourceTracker();
        try {
            const baseDir = GLib.build_filenamev([tmpDir, 'data']);
            const runtimeDir = GLib.build_filenamev([tmpDir, 'runtime']);
            const storage = new ShelfStorageService({baseDir, runtimeDir});

            let clearOnLogout = false;
            const handlers = new Map();
            let nextSigId = 1;
            const settings = {
                get_int: key => (key === 'slot-count' ? 5 : key === 'max-image-size-mb' ? 10 : 0),
                get_string: () => 'fifo',
                get_boolean: key => {
                    if (key === 'persist-items')
                        return true;
                    if (key === 'clear-on-logout')
                        return clearOnLogout;
                    return false;
                },
                connect: (sig, cb) => {
                    const id = nextSigId++;
                    handlers.set(id, {sig, cb});
                    return id;
                },
                disconnect: id => handlers.delete(id),
            };
            const emitSetting = key => {
                for (const {sig, cb} of handlers.values()) {
                    if (sig === `changed::${key}`)
                        cb(settings, key);
                }
            };

            const manager1 = new ShelfManagerService(tracker1, settings, storage, {
                getSessionToken: () => 'xdg-session:20',
            });
            await flushAsync();

            assertEqual(
                await storage.readSessionMarker(),
                null,
                'session marker should not be written while clear-on-logout is false'
            );

            const staged = manager1.addText('staged before enabling clear-on-logout');
            await manager1._persistPromise;

            // User enables clear-on-logout mid-session -> marker is written immediately
            clearOnLogout = true;
            emitSetting('clear-on-logout');
            await flushAsync();
            assertEqual(
                await storage.readSessionMarker(),
                'xdg-session:20',
                'enabling clear-on-logout must immediately write the current session marker'
            );

            // Simulate screen lock/unlock in the same session -> item survives
            tracker1.dispose();

            let resolveHydrated2;
            const hydrated2 = new Promise(resolve => {
                resolveHydrated2 = resolve;
            });
            const manager2 = new ShelfManagerService(tracker2, settings, storage, {
                getSessionToken: () => 'xdg-session:20',
                onStateChanged: () => resolveHydrated2(),
            });
            await hydrated2;
            assertDeepEqual(
                manager2.getState().items.map(i => i.id),
                [staged.item.id],
                'item staged before toggling clear-on-logout must survive same-session lock/unlock'
            );

            // Turning clear-on-logout back off cleans up the runtime session marker
            await flushAsync();
            clearOnLogout = false;
            emitSetting('clear-on-logout');
            await flushAsync();
            assertEqual(
                await storage.readSessionMarker(),
                null,
                'disabling clear-on-logout must delete the runtime session marker'
            );
        } finally {
            tracker1.dispose();
            tracker2.dispose();
            removeDirRecursive(tmpDir);
        }
    });

    test('Shelf extension.js disable() guards clearUnpinnedOnLogout() with Main.sessionMode lock check', () => {
        const extSrc = readRepoFile('extensions', 'shelf', 'extension.js');
        const disableMatch = extSrc.match(/disable\(\)\s*\{[\s\S]*?\n    \}/);
        assert(disableMatch !== null, 'NomonShelfExtension must define disable()');

        const disableBody = disableMatch[0];
        assert(
            disableBody.includes('Main.sessionMode?.isLocked') &&
            disableBody.includes("Main.sessionMode?.currentMode === 'unlock-dialog'"),
            'disable() must check Main.sessionMode?.isLocked and unlock-dialog before calling clearUnpinnedOnLogout()'
        );
        assert(
            /if\s*\(!isScreenLocked\)\s*\n\s*this\._manager\?\.clearUnpinnedOnLogout\?\.\(\)/.test(disableBody),
            'disable() must skip clearUnpinnedOnLogout() when screen is locked'
        );
    });
});
