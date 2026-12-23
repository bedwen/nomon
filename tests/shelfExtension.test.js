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
    addItemToShelf,
    clampSlotCount,
    clearShelfItems,
    deserializeShelfState,
    findOrphanImageFiles,
    markMissingFiles,
    normalizeOverflowPolicy,
    removeItemById,
    resizeShelfCapacity,
    serializeShelfState,
    serializeStateIfChanged,
    togglePinItem,
} from '../extensions/shelf/logic/shelfStoreLogic.js';
import {ShelfStorageService} from '../extensions/shelf/services/shelfStorageService.js';
import {
    computeDropShelfRect,
    isPointerInShelfDropZone,
    parseDroppedPayloadText,
    resolveSlotIndexAtX,
    ShelfDragStateMachine,
    shouldRemoveItemOnDragOut,
    shouldShowExpandedShelf,
} from '../extensions/island/logic/shelfDropLogic.js';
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

            // Orphan image cleanup deletes unreferenced images while keeping active ones
            const removed = await storage.cleanupOrphanImages([{kind: ITEM_KINDS.IMAGE, imageFile: 'keep_1.png'}]);
            assert(removed.includes('orphan_2.jpg'), 'orphan_2.jpg should be removed');
            assert(removed.includes('sym_3.png'), 'sym_3.png should be removed');
            assert(!removed.includes('keep_1.png'), 'keep_1.png must be retained');
            assert(Gio.File.new_for_path(storage.getImagePath('keep_1.png')).query_exists(null),
                'keep_1.png should remain on disk');
            assert(!Gio.File.new_for_path(storage.getImagePath('orphan_2.jpg')).query_exists(null),
                'orphan_2.jpg should be deleted from disk');
        } finally {
            removeDirRecursive(tmpDir);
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
});

describe('Nomon Shelf - Metadata, Schema, Prefs & Decoupling Source Contracts', () => {
    test('metadata.json declares core UUID shelf@nomon.local for GNOME Shell 50 and 51', () => {
        const meta = JSON.parse(readRepoFile('extensions', 'shelf', 'metadata.json'));
        assertEqual(meta.uuid, 'shelf@nomon.local');
        assertDeepEqual(meta['shell-version'], ['50', '51']);
        assertEqual(meta.beta, true);
        assertEqual(Boolean(meta.experimental), false);
    });

    test('100% of nomon-shelf GSettings schema keys are exposed in extensions/shelf/prefs.js', () => {
        const schemaXml = readRepoFile(
            'extensions',
            'shelf',
            'schemas',
            'org.gnome.shell.extensions.nomon-shelf.gschema.xml'
        );
        const prefsSrc = readRepoFile('extensions', 'shelf', 'prefs.js');
        const keys = [...schemaXml.matchAll(/<key\s+name="([^"]+)"/g)].map(m => m[1]);
        assert(keys.length >= 4, 'shelf schema should define all expected keys');
        for (const key of keys)
            assert(prefsSrc.includes(`'${key}'`), `prefs.js must expose schema key '${key}'`);
    });

    test('extensions/shelf/ and extensions/island/ have zero cross-extension imports and follow GPU/DND rules', () => {
        const islandShelfSvc = readRepoFile('extensions', 'island', 'services', 'shelfExtensionService.js');
        const islandDropOverlay = readRepoFile('extensions', 'island', 'ui', 'shelfDropOverlay.js');
        const shelfExt = readRepoFile('extensions', 'shelf', 'extension.js');
        const shelfStorage = readRepoFile('extensions', 'shelf', 'services', 'shelfStorageService.js');

        assert(!/from\s+['"][^'"]*shelf\//.test(islandShelfSvc), 'Island service must not import extensions/shelf');
        assert(!/from\s+['"][^'"]*shelf\//.test(islandDropOverlay), 'Island overlay must not import extensions/shelf');
        assert(!/from\s+['"][^'"]*island\//.test(shelfExt), 'Shelf extension must not import extensions/island');

        // Owner-only permissions enforced in storage service (0o700 dirs + private atomic writes)
        assert(
            shelfStorage.includes('0o700') &&
            shelfStorage.includes('writeTextFile') &&
            shelfStorage.includes('writeBytesFile'),
            'ShelfStorageService must enforce 0700 dirs and private atomic writes'
        );

        // Drop overlay must use opacity: 255 on drop strip and never ease layout geometry
        assert(islandDropOverlay.includes('opacity: 255'), 'Drop strip must use opacity: 255');
        assert(!/\.ease\s*\(\s*\{[^}]*\b(?:x|y|width|height)\s*:/s.test(islandDropOverlay),
            'Drop overlay must only animate GPU-composited properties');
    });
});
