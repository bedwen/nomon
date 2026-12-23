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
    MAX_SLOTS,
    MIN_SLOTS,
    parseUriList,
    validateFileUri,
    validateImagePayload,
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
        const e2 = machine.endDrag('cancel');
        assertEqual(e2.restoreMicroCapsule, false);
    });

    test('fullscreenPolicy temporarily expands micro-capsule while shelfDragActive is true', () => {
        assertEqual(
            shouldRestInMicroCapsule({microPillMode: true, mode: 'compact', shelfDragActive: false}),
            true
        );
        assertEqual(
            shouldRestInMicroCapsule({microPillMode: true, mode: 'compact', shelfDragActive: true}),
            false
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
