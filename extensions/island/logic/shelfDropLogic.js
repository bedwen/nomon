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
 * Pure predicate deciding whether the Shelf can currently accept a drop.
 * Returns false when Shelf is unavailable or when it is full under the
 * 'reject' overflow policy (except for internal slot reordering).
 *
 * @param {object|null} shelfState
 * @param {object} [options]
 * @param {boolean} [options.isInternalMove=false]
 * @returns {boolean}
 */
export function canAcceptShelfDrop(shelfState, {isInternalMove = false} = {}) {
    if (!shelfState || shelfState.available !== true)
        return false;
    if (isInternalMove)
        return true;
    const slotCount = clampShelfSlotCount(shelfState.slotCount);
    const itemCount = Array.isArray(shelfState.items) ? shelfState.items.length : 0;
    if (shelfState.overflowPolicy === 'reject' && itemCount >= slotCount)
        return false;
    return true;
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
 * Pure parser for dropped text/uri-list, x-special/gnome-copied-files, or
 * text/plain strings. Deduplicates `file://` URI lists and caps the result
 * at `MAX_SHELF_SLOTS`.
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

    let uriLines = lines;
    if (lines.length > 1) {
        const action = lines[0].toLowerCase();
        if (action === 'copy' || action === 'cut')
            uriLines = lines.slice(1);
    }

    if (uriLines.length > 0 && uriLines.every(line => line.toLowerCase().startsWith('file://'))) {
        const cap = Number.isInteger(maxItems) && maxItems > 0
            ? Math.min(maxItems, MAX_SHELF_SLOTS)
            : MAX_SHELF_SLOTS;
        const unique = [];
        const seen = new Set();
        for (const uri of uriLines) {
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

/**
 * Pure dispatcher for a parsed DND payload object to Shelf drop callbacks.
 *
 * @param {{kind: 'file', uris: string[]}|{kind: 'text', text: string}|{kind: 'image', mimeType: string, base64: string, label: string}|null} payload
 * @param {number} slotIndex
 * @param {object} [callbacks]
 * @param {(uri: string, slotIndex: number) => unknown} [callbacks.onDropFileUri]
 * @param {(text: string, slotIndex: number) => unknown} [callbacks.onDropText]
 * @param {(mime: string, base64: string, label: string, slotIndex: number) => unknown} [callbacks.onDropImageBase64]
 * @returns {boolean}
 */
export function dispatchDndPayload(payload, slotIndex, {
    onDropFileUri = null,
    onDropText = null,
    onDropImageBase64 = null,
} = {}) {
    if (!payload || typeof payload !== 'object')
        return false;

    if (payload.kind === 'file' && Array.isArray(payload.uris)) {
        let any = false;
        for (let i = 0; i < payload.uris.length; i++) {
            const targetSlot = i === 0 ? slotIndex : -1;
            any = Boolean(onDropFileUri?.(payload.uris[i], targetSlot)) || any;
        }
        return any;
    }

    if (payload.kind === 'text' && typeof payload.text === 'string' && payload.text)
        return Boolean(onDropText?.(payload.text, slotIndex));

    if (payload.kind === 'image' && typeof payload.base64 === 'string' && payload.base64) {
        return Boolean(onDropImageBase64?.(
            payload.mimeType || 'image/png',
            payload.base64,
            payload.label || 'Dropped image',
            slotIndex
        ));
    }

    return false;
}

/**
 * Pure dispatcher for internal DND drag sources (re-dropped shelf items,
 * URI strings, text/uri-list strings, or base64 image sources).
 * Returns `{handled: boolean, accepted: boolean}` so callers know whether
 * to fall back to external Meta.Selection DND reads.
 */
export function dispatchInternalDndSource(source, slotIndex, {
    onMoveItem = null,
    onDropFileUri = null,
    onDropText = null,
    onDropImageBase64 = null,
} = {}) {
    if (source?._shelfItem) {
        source._droppedOnShelf = true;
        const item = source._shelfItem;
        if (typeof onMoveItem === 'function' && typeof item.id === 'string' && item.id)
            return {handled: true, accepted: Boolean(onMoveItem(item.id, slotIndex))};
        const kind = item.kind ?? item.type;
        if (kind === 'file' && item.uri)
            return {handled: true, accepted: Boolean(onDropFileUri?.(item.uri, slotIndex))};
        if (kind === 'text' && item.text)
            return {handled: true, accepted: Boolean(onDropText?.(item.text, slotIndex))};
        if (kind === 'image')
            return {handled: true, accepted: true};
        return {handled: true, accepted: false};
    }

    if (typeof source?.uri === 'string' && source.uri)
        return {handled: true, accepted: Boolean(onDropFileUri?.(source.uri, slotIndex))};

    if (typeof source?.text === 'string' && source.text.trim()) {
        const parsed = parseDroppedPayloadText(source.text, MAX_SHELF_SLOTS);
        if (parsed.kind === 'file') {
            let any = false;
            for (let i = 0; i < parsed.values.length; i++) {
                const targetSlot = i === 0 ? slotIndex : -1;
                any = Boolean(onDropFileUri?.(parsed.values[i], targetSlot)) || any;
            }
            return {handled: true, accepted: any};
        }
        if (parsed.kind === 'text')
            return {handled: true, accepted: Boolean(onDropText?.(parsed.values[0], slotIndex))};
    }

    if (source?.imageBase64 && typeof source.imageBase64 === 'string') {
        return {
            handled: true,
            accepted: Boolean(onDropImageBase64?.(
                source.mimeType || 'image/png',
                source.imageBase64,
                source.label || 'Dropped image',
                slotIndex
            )),
        };
    }

    return {handled: false, accepted: false};
}

/**
 * Pure coordinator for external Wayland DND prefetching and release-to-commit
 * lifecycle around `ShelfDragStateMachine`.
 *
 * On Mutter Wayland, releasing an external drag over a GNOME Shell St.Widget
 * clears `META_SELECTION_DND` before emitting `dnd-leave` / `drag-end` and
 * never invokes `acceptDrop()`. This coordinator prefetches the payload while
 * hovering in the Shelf drop zone, commits once on release over a hovered
 * slot (or defers commit if the transfer is still in-flight), discards/cancels
 * on leave/cancel/destroy, and prevents duplicate commits across `dnd-leave`,
 * `drag-end`, and internal `acceptDrop`.
 */
export class ShelfExternalDropCoordinator {
    constructor({
        machine,
        isAvailable = () => true,
        prefetchPayload = null,
        cancelTransfer = null,
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
        getPointerModifiers = () => 0,
        primaryButtonMask = 1 << 8,
    } = {}) {
        this._machine = machine;
        this._isAvailable = isAvailable;
        this._prefetchPayload = prefetchPayload;
        this._cancelTransfer = cancelTransfer;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;
        this._getPointerModifiers = getPointerModifiers;
        this._primaryButtonMask = Number.isFinite(primaryButtonMask) ? primaryButtonMask : (1 << 8);

        this._prefetchedPayload = null;
        this._prefetchInFlight = false;
        this._pendingCommitSlot = -1;
        this._dropHandled = false;
        this._cancelledCurrentDrag = false;
        this._generation = 0;
    }

    get cancelledCurrentDrag() {
        return this._cancelledCurrentDrag;
    }

    get dropHandled() {
        return this._dropHandled;
    }

    get prefetchedPayload() {
        return this._prefetchedPayload;
    }

    get prefetchInFlight() {
        return this._prefetchInFlight;
    }

    get pendingCommitSlot() {
        return this._pendingCommitSlot;
    }

    resetCancelledFlag() {
        this._cancelledCurrentDrag = false;
    }

    /**
     * Clears per-drag drop flags so a pinned-open Shelf drawer can accept
     * consecutive drops without cancelling an in-flight deferred commit.
     */
    resetForNextDrop() {
        this._dropHandled = false;
        this._cancelledCurrentDrag = false;
    }

    onDragStart() {
        if (!this._machine?.active) {
            this._dropHandled = false;
            this._cancelledCurrentDrag = false;
        }
    }

    startPrefetch() {
        this._dropHandled = false;
        if (this._prefetchInFlight || this._prefetchedPayload || this._pendingCommitSlot >= 0)
            return false;
        if (typeof this._prefetchPayload !== 'function')
            return false;

        const gen = ++this._generation;
        this._prefetchInFlight = true;
        const started = Boolean(this._prefetchPayload({
            isAvailable: () => Boolean(this._isAvailable?.()),
            onPayloadReady: payload => this._handlePrefetchReady(gen, payload),
            onTransferSettled: () => this._handlePrefetchSettled(gen),
        }));
        if (!started && this._generation === gen)
            this._prefetchInFlight = false;
        return started;
    }

    _handlePrefetchReady(gen, payload) {
        if (gen !== this._generation || !payload || !this._isAvailable?.())
            return;

        if (this._pendingCommitSlot >= 0) {
            const slot = this._pendingCommitSlot;
            this._pendingCommitSlot = -1;
            this._prefetchedPayload = null;
            this._prefetchInFlight = false;
            dispatchDndPayload(payload, slot, {
                onDropFileUri: this._onDropFileUri,
                onDropText: this._onDropText,
                onDropImageBase64: this._onDropImageBase64,
            });
            return;
        }

        if (!this._machine?.active || this._cancelledCurrentDrag || this._dropHandled)
            return;

        this._prefetchedPayload = payload;
    }

    _handlePrefetchSettled(gen) {
        if (gen !== this._generation)
            return;
        this._prefetchInFlight = false;
        if (this._pendingCommitSlot >= 0)
            this._pendingCommitSlot = -1;
    }

    discardPrefetch({cancelTransfer = true} = {}) {
        this._generation += 1;
        this._prefetchedPayload = null;
        this._pendingCommitSlot = -1;
        this._prefetchInFlight = false;
        if (cancelTransfer)
            this._cancelTransfer?.();
    }

    prepareInternalAcceptDrop() {
        this._dropHandled = true;
        this.discardPrefetch({cancelTransfer: true});
    }

    handleExternalDragFinish() {
        if (!this._cancelledCurrentDrag &&
            !this._dropHandled &&
            this._machine?.active &&
            this._machine.hoveredSlotIndex >= 0) {
            const modifiers = Number(this._getPointerModifiers?.() ?? 0);
            const primaryHeld = this._primaryButtonMask > 0 &&
                ((modifiers & this._primaryButtonMask) !== 0);
            if (primaryHeld) {
                this.discardPrefetch({cancelTransfer: true});
                this._cancelledCurrentDrag = false;
                return {action: 'cancel', committed: false, deferred: false, targetSlot: -1};
            }

            const targetSlot = this._machine.hoveredSlotIndex;
            this._dropHandled = true;
            this._cancelledCurrentDrag = false;

            if (this._prefetchedPayload) {
                const payload = this._prefetchedPayload;
                this._prefetchedPayload = null;
                const committed = dispatchDndPayload(payload, targetSlot, {
                    onDropFileUri: this._onDropFileUri,
                    onDropText: this._onDropText,
                    onDropImageBase64: this._onDropImageBase64,
                });
                return {action: 'drop', committed, deferred: false, targetSlot};
            }

            if (this._prefetchInFlight) {
                this._pendingCommitSlot = targetSlot;
                return {action: 'drop', committed: false, deferred: true, targetSlot};
            }

            return {action: 'drop', committed: false, deferred: false, targetSlot};
        }

        this._cancelledCurrentDrag = false;
        if (this._machine?.active) {
            this.discardPrefetch({cancelTransfer: true});
            return {action: 'leave', committed: false, deferred: false, targetSlot: -1};
        }

        if (this._pendingCommitSlot < 0)
            this.discardPrefetch({cancelTransfer: true});
        return {action: 'noop', committed: false, deferred: false, targetSlot: -1};
    }

    onEndDrag(reason) {
        if (reason === 'cancel')
            this._cancelledCurrentDrag = true;

        if (reason === 'drop') {
            if (this._pendingCommitSlot < 0)
                this._prefetchedPayload = null;
            return;
        }

        this.discardPrefetch({cancelTransfer: true});
    }

    reset() {
        this._cancelledCurrentDrag = false;
        this._dropHandled = false;
        this.discardPrefetch({cancelTransfer: true});
    }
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
        synergyFileBridge: parsed.synergyFileBridge !== false,
        usedSlots: items.length,
        isFull: items.length >= slotCount,
        items,
    };
}

/**
 * Computes a deterministic visual/interaction signature for a Shelf slot so UI
 * views can patch only slots whose rendered metadata actually changed.
 *
 * @param {object|null} item
 * @param {number} slotIndex
 * @returns {string}
 */
export function computeShelfSlotSignature(item, slotIndex) {
    const idx = Number.isInteger(slotIndex) ? slotIndex : -1;
    if (!item || typeof item !== 'object')
        return `empty:${idx}`;

    const kind = item.kind ?? item.type ?? 'text';
    return JSON.stringify([
        idx,
        typeof item.id === 'string' ? item.id : '',
        kind,
        typeof item.label === 'string' ? item.label : '',
        typeof item.subtitle === 'string' ? item.subtitle : '',
        typeof item.preview === 'string' ? item.preview : '',
        typeof item.iconName === 'string' ? item.iconName : '',
        typeof item.uri === 'string' ? item.uri : '',
        typeof item.path === 'string' ? item.path : '',
        typeof item.mimeType === 'string' ? item.mimeType : '',
        typeof item.imageFile === 'string' ? item.imageFile : '',
        Boolean(item.isLink),
        Boolean(item.missing),
        Boolean(item.pinned),
    ]);
}

/**
 * Determines visibility of batch Shelf header actions (`Send to File` and
 * `Copy All`) from the normalized remote shelf state.
 *
 * @param {{items?: Array<object>}|null|undefined} shelfState
 * @returns {{showSendToFile: boolean, showCopyAll: boolean}}
 */
export function resolveShelfBatchActionsState(shelfState) {
    const items = Array.isArray(shelfState?.items) ? shelfState.items : [];
    let showSendToFile = false;
    let showCopyAll = false;

    for (const item of items) {
        if (!item || typeof item !== 'object' || item.missing)
            continue;
        showCopyAll = true;
        const kind = item.kind ?? item.type;
        if (kind === 'file' || kind === 'image') {
            showSendToFile = true;
            break;
        }
    }

    return {showSendToFile, showCopyAll};
}

/**
 * Formats a Shelf batch action result (`copyAll`, `sendToFile`, or
 * `addFromClipboard`) into a concise status message and semantic tone for the
 * inline Shelf status bar.
 *
 * @param {'copyAll'|'sendToFile'|'addFromClipboard'} action
 * @param {{ok?: boolean, count?: number, skippedCount?: number, reason?: string}|null|undefined} result
 * @returns {{text: string, tone: 'success'|'warning'|'error'}|null}
 */
export function formatShelfActionStatus(action, result) {
    if (typeof action !== 'string' || !action)
        return null;

    const ok = Boolean(result?.ok);
    const count = Number.isInteger(result?.count) && result.count > 0 ? result.count : 0;
    const skipped = Number.isInteger(result?.skippedCount) && result.skippedCount > 0
        ? result.skippedCount
        : 0;
    const reason = typeof result?.reason === 'string' ? result.reason.trim().toLowerCase() : '';
    const skippedWord = skipped === 1 ? 'missing file' : 'missing files';

    if (action === 'copyAll') {
        if (ok) {
            const itemWord = count === 1 ? 'item' : 'items';
            if (skipped > 0) {
                return {
                    text: `Copied ${count} ${itemWord} (${skipped} ${skippedWord} skipped)`,
                    tone: 'warning',
                };
            }
            return {
                text: `Copied ${count} ${itemWord}`,
                tone: 'success',
            };
        }
        if (reason === 'clipboard-unavailable')
            return {text: 'Clipboard unavailable', tone: 'error'};
        if (reason === 'empty' && skipped > 0)
            return {text: 'All shelf files are missing', tone: 'error'};
        if (reason === 'empty')
            return {text: 'Nothing to copy', tone: 'warning'};
        return {text: 'Could not copy shelf items', tone: 'error'};
    }

    if (action === 'sendToFile') {
        if (ok) {
            const fileWord = count === 1 ? 'file' : 'files';
            if (skipped > 0) {
                return {
                    text: `Sent ${count} ${fileWord} to File (${skipped} ${skippedWord} skipped)`,
                    tone: 'warning',
                };
            }
            return {
                text: `Sent ${count} ${fileWord} to File`,
                tone: 'success',
            };
        }
        if (reason === 'no-files' && skipped > 0)
            return {text: 'All shelf files are missing', tone: 'error'};
        if (reason === 'no-files')
            return {text: 'No files to send', tone: 'warning'};
        if (reason === 'file-unavailable')
            return {text: 'Nomon File is unavailable', tone: 'error'};
        if (reason === 'disabled')
            return {text: 'File bridge is disabled', tone: 'warning'};
        return {text: 'Could not send files to File', tone: 'error'};
    }

    if (action === 'addFromClipboard') {
        if (ok) {
            const added = count > 0 ? count : 1;
            const itemWord = added === 1 ? 'item' : 'items';
            return {
                text: `Added ${added} ${itemWord} from clipboard`,
                tone: 'success',
            };
        }
        if (reason === 'empty')
            return {text: 'Clipboard is empty', tone: 'warning'};
        if (reason === 'full' || reason === 'shelf-full' || reason === 'rejected')
            return {text: 'Shelf is full', tone: 'warning'};
        if (reason === 'clipboard-unavailable')
            return {text: 'Clipboard unavailable', tone: 'error'};
        return {text: 'Could not paste from clipboard', tone: 'error'};
    }

    return null;
}
