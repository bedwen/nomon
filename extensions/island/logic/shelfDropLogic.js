/**
 * extensions/island/logic/shelfDropLogic.js
 *
 * Pure, GNOME/Clutter-free state machine and geometry/payload helpers for
 * Nomon Shelf drag-and-drop and expanded Island Shelf integration.
 */

export const DEFAULT_SHELF_SLOTS = 5;
export const MIN_SHELF_SLOTS = 3;
export const MAX_SHELF_SLOTS = 8;

export const SHELF_DRAG_PHASES = Object.freeze({
    IDLE: 'idle',
    REVEALED: 'revealed',
});

export function clampShelfSlotCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return DEFAULT_SHELF_SLOTS;
    return Math.min(MAX_SHELF_SLOTS, Math.max(MIN_SHELF_SLOTS, Math.round(n)));
}

/**
 * Pure visibility predicate for the expanded Island Shelf strip.
 * Completely hidden (0 height / 0 space) when Shelf is unavailable or empty.
 */
export function shouldShowExpandedShelf(shelfState) {
    return Boolean(
        shelfState &&
        shelfState.available === true &&
        Array.isArray(shelfState.items) &&
        shelfState.items.length > 0
    );
}

/**
 * Pure policy deciding whether dragging an item out of a Shelf slot should
 * remove it after a successful drop.
 * Default removes unpinned items; pinned items or Shift-copy drags keep them.
 */
export function shouldRemoveItemOnDragOut(item, {
    removeOnDragOut = true,
    shiftPressed = false,
} = {}) {
    if (!item || typeof item !== 'object')
        return false;
    if (!removeOnDragOut)
        return false;
    if (item.pinned)
        return false;
    if (shiftPressed)
        return false;
    return true;
}

/**
 * Pure state machine tracking Nomon Shelf external/internal drag reveal and
 * preserving the Island's exact pre-drag resting state (micro-capsule vs
 * normal compact pill).
 */
export class ShelfDragStateMachine {
    constructor() {
        this._phase = SHELF_DRAG_PHASES.IDLE;
        this._preDragState = null;
        this._hoveredSlotIndex = -1;
        this._slotCount = DEFAULT_SHELF_SLOTS;
    }

    get phase() {
        return this._phase;
    }

    get active() {
        return this._phase === SHELF_DRAG_PHASES.REVEALED;
    }

    get hoveredSlotIndex() {
        return this._hoveredSlotIndex;
    }

    get preDragState() {
        return this._preDragState ? {...this._preDragState} : null;
    }

    get slotCount() {
        return this._slotCount;
    }

    setSlotCount(count) {
        this._slotCount = clampShelfSlotCount(count);
        if (this._hoveredSlotIndex >= this._slotCount)
            this._hoveredSlotIndex = -1;
    }

    beginDrag({
        wasMicroCapsule = false,
        wasExpanded = false,
        wasHiddenForFullscreen = false,
        slotCount = this._slotCount,
    } = {}) {
        this._slotCount = clampShelfSlotCount(slotCount);
        if (this._phase === SHELF_DRAG_PHASES.REVEALED)
            return {changed: false, revealCompactPill: false};

        this._preDragState = {
            wasMicroCapsule: Boolean(wasMicroCapsule),
            wasExpanded: Boolean(wasExpanded),
            wasHiddenForFullscreen: Boolean(wasHiddenForFullscreen),
        };
        this._phase = SHELF_DRAG_PHASES.REVEALED;
        this._hoveredSlotIndex = -1;

        return {
            changed: true,
            revealCompactPill: Boolean(wasMicroCapsule),
        };
    }

    setHoveredSlot(index) {
        if (this._phase !== SHELF_DRAG_PHASES.REVEALED)
            return false;

        const next = Number.isInteger(index) && index >= 0 && index < this._slotCount
            ? index
            : -1;
        if (this._hoveredSlotIndex === next)
            return false;
        this._hoveredSlotIndex = next;
        return true;
    }

    endDrag(reason = 'leave') {
        if (this._phase === SHELF_DRAG_PHASES.IDLE) {
            return {
                changed: false,
                reason,
                restoreMicroCapsule: false,
                restoreExpanded: false,
            };
        }

        const prev = this._preDragState ?? {
            wasMicroCapsule: false,
            wasExpanded: false,
            wasHiddenForFullscreen: false,
        };
        this._phase = SHELF_DRAG_PHASES.IDLE;
        this._preDragState = null;
        this._hoveredSlotIndex = -1;

        return {
            changed: true,
            reason,
            restoreMicroCapsule: Boolean(prev.wasMicroCapsule),
            restoreExpanded: Boolean(prev.wasExpanded),
        };
    }
}

/**
 * Pure hit-test deciding whether a drag pointer is within the Island pill's
 * top drop corridor or over the revealed Shelf drop drawer.
 */
export function isPointerInShelfDropZone(
    pointerX,
    pointerY,
    anchorRect,
    shelfRect = null,
    {
        monitorY = 0,
        marginX = 36,
        marginY = 24,
    } = {}
) {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY))
        return false;

    const safeMarginX = Math.max(0, Number.isFinite(marginX) ? marginX : 0);
    const safeMarginY = Math.max(0, Number.isFinite(marginY) ? marginY : 0);

    if (anchorRect &&
        Number.isFinite(anchorRect.x) &&
        Number.isFinite(anchorRect.y) &&
        Number.isFinite(anchorRect.width) &&
        Number.isFinite(anchorRect.height) &&
        anchorRect.width > 0 &&
        anchorRect.height > 0) {
        const minY = Number.isFinite(monitorY) ? Math.min(monitorY, anchorRect.y) : anchorRect.y;
        const inAnchorCorridor =
            pointerX >= anchorRect.x - safeMarginX &&
            pointerX <= anchorRect.x + anchorRect.width + safeMarginX &&
            pointerY >= minY &&
            pointerY <= anchorRect.y + anchorRect.height + safeMarginY;
        if (inAnchorCorridor)
            return true;
    }

    if (shelfRect &&
        Number.isFinite(shelfRect.x) &&
        Number.isFinite(shelfRect.y) &&
        Number.isFinite(shelfRect.width) &&
        Number.isFinite(shelfRect.height) &&
        shelfRect.width > 0 &&
        shelfRect.height > 0) {
        const inShelf =
            pointerX >= shelfRect.x - safeMarginX &&
            pointerX <= shelfRect.x + shelfRect.width + safeMarginX &&
            pointerY >= shelfRect.y - safeMarginY &&
            pointerY <= shelfRect.y + shelfRect.height + safeMarginY;
        if (inShelf)
            return true;
    }

    return false;
}

/**
 * Pure slot index resolver for a pointer X coordinate inside the drop shelf.
 */
export function resolveSlotIndexAtX(pointerX, shelfX, shelfWidth, slotCount = DEFAULT_SHELF_SLOTS) {
    const count = clampShelfSlotCount(slotCount);
    if (!Number.isFinite(pointerX) || !Number.isFinite(shelfX) || !Number.isFinite(shelfWidth) || shelfWidth <= 0)
        return -1;

    const rel = pointerX - shelfX;
    if (rel < 0 || rel > shelfWidth)
        return -1;

    const idx = Math.floor((rel / shelfWidth) * count);
    return Math.min(count - 1, Math.max(0, idx));
}

/**
 * Computes the centered drop-shelf drawer rectangle directly beneath the
 * compact pill anchor, clamped inside the primary monitor bounds.
 */
export function computeDropShelfRect(anchorRect, monitorRect, slotCount = DEFAULT_SHELF_SLOTS, scaleFactor = 1) {
    const sf = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const count = clampShelfSlotCount(slotCount);
    const slotWidth = Math.round(72 * sf);
    const gap = Math.round(6 * sf);
    const padX = Math.round(12 * sf);
    const height = Math.round(74 * sf);
    const overlapOffset = Math.round(4 * sf);

    const minWidth = anchorRect && Number.isFinite(anchorRect.width) ? Math.round(anchorRect.width) : 0;
    const contentWidth = count * slotWidth + Math.max(0, count - 1) * gap + padX * 2;
    let width = Math.max(minWidth, contentWidth);

    const margin = Math.round(12 * sf);
    if (monitorRect && Number.isFinite(monitorRect.width) && monitorRect.width > 0) {
        const maxMonitorWidth = Math.max(1, Math.round(monitorRect.width - margin * 2));
        width = Math.min(width, maxMonitorWidth);
    }

    const centerX = anchorRect && Number.isFinite(anchorRect.x) && Number.isFinite(anchorRect.width)
        ? anchorRect.x + anchorRect.width / 2
        : (monitorRect ? monitorRect.x + monitorRect.width / 2 : width / 2);

    let x = Math.round(centerX - width / 2);
    let y = anchorRect && Number.isFinite(anchorRect.y) && Number.isFinite(anchorRect.height)
        ? Math.round(anchorRect.y + anchorRect.height + overlapOffset)
        : Math.round(48 * sf);

    if (monitorRect && Number.isFinite(monitorRect.x) && Number.isFinite(monitorRect.width)) {
        const minX = monitorRect.x + margin;
        const maxX = Math.max(minX, monitorRect.x + monitorRect.width - width - margin);
        x = Math.min(maxX, Math.max(minX, x));
    }

    if (monitorRect && Number.isFinite(monitorRect.y) && Number.isFinite(monitorRect.height) && monitorRect.height > 0) {
        const minY = monitorRect.y + margin;
        const maxY = Math.max(minY, monitorRect.y + monitorRect.height - height - margin);
        y = Math.min(maxY, Math.max(minY, y));
    }

    return {x, y, width, height};
}

/**
 * Pure parser for dropped text/uri-list or text/plain strings.
 * Deduplicates `file://` URI lists and caps the result at `MAX_SHELF_SLOTS`.
 *
 * @param {string} rawText
 * @param {number} [maxItems=MAX_SHELF_SLOTS]
 * @returns {{kind: 'none'|'file'|'text', values: string[]}}
 */
export function parseDroppedPayloadText(rawText, maxItems = MAX_SHELF_SLOTS) {
    if (typeof rawText !== 'string')
        return {kind: 'none', values: []};

    const trimmed = rawText.trim();
    if (!trimmed)
        return {kind: 'none', values: []};

    const lines = trimmed
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.length > 0 && !line.startsWith('#'));

    if (lines.length > 0 && lines.every(line => line.toLowerCase().startsWith('file://'))) {
        const cap = Number.isInteger(maxItems) && maxItems > 0
            ? Math.min(maxItems, MAX_SHELF_SLOTS)
            : MAX_SHELF_SLOTS;
        const unique = [];
        const seen = new Set();
        for (const uri of lines) {
            if (seen.has(uri))
                continue;
            seen.add(uri);
            unique.push(uri);
            if (unique.length >= cap)
                break;
        }
        return {
            kind: 'file',
            values: unique,
        };
    }

    return {
        kind: 'text',
        values: [trimmed],
    };
}

const UNAVAILABLE_REMOTE_STATE = Object.freeze({
    available: false,
    slotCount: DEFAULT_SHELF_SLOTS,
    overflowPolicy: 'fifo',
    removeOnDragOut: true,
    usedSlots: 0,
    isFull: false,
    items: [],
});

/**
 * Pure normalizer for remote Shelf D-Bus state snapshots.
 * Caps `items` to `MAX_SHELF_SLOTS` to prevent unbounded UI/state fan-out.
 *
 * @param {unknown} parsed
 * @returns {object}
 */
export function normalizeShelfRemoteState(parsed) {
    if (!parsed || typeof parsed !== 'object')
        return {...UNAVAILABLE_REMOTE_STATE, items: []};

    const slotCount = clampShelfSlotCount(parsed.slotCount);
    const items = Array.isArray(parsed.items)
        ? parsed.items
            .filter(item => item && typeof item === 'object' && typeof item.id === 'string')
            .slice(0, MAX_SHELF_SLOTS)
            .map(item => {
                const rawKind = item.kind ?? item.type;
                const kind = rawKind === 'file' || rawKind === 'image' ? rawKind : 'text';
                return {
                    id: item.id,
                    kind,
                    type: kind,
                    label: typeof item.label === 'string' ? item.label : '',
                    subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
                    preview: typeof item.preview === 'string'
                        ? item.preview
                        : (typeof item.label === 'string' ? item.label : ''),
                    iconName: typeof item.iconName === 'string' ? item.iconName : null,
                    uri: typeof item.uri === 'string' ? item.uri : null,
                    path: typeof item.path === 'string' ? item.path : null,
                    text: typeof item.text === 'string' ? item.text : null,
                    isLink: Boolean(item.isLink),
                    mimeType: typeof item.mimeType === 'string' ? item.mimeType : null,
                    imageFile: typeof item.imageFile === 'string' ? item.imageFile : null,
                    missing: Boolean(item.missing),
                    pinned: Boolean(item.pinned),
                    createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
                };
            })
        : [];

    return {
        available: true,
        slotCount,
        overflowPolicy: parsed.overflowPolicy === 'reject' ? 'reject' : 'fifo',
        removeOnDragOut: parsed.removeOnDragOut !== false,
        usedSlots: items.length,
        isFull: items.length >= slotCount,
        items,
    };
}
