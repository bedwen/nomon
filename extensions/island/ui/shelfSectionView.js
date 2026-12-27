/**
 * extensions/island/ui/shelfSectionView.js
 *
 * Windowed Nomon Shelf slot drawer rendered inside the expanded Nomon Island
 * card whenever shelf@nomon.local is installed, active, and contains at least
 * one item. Mirrors the floating drop drawer slot grid (filled item cards +
 * empty `Slot N` drop targets) and supports both external Wayland DND drop
 * coordination and internal GNOME Shell DND drops/drag-outs.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    clampShelfSlotCount,
    computeShelfSlotSignature,
    DEFAULT_SHELF_SLOTS,
    dispatchInternalDndSource,
    MAX_SHELF_SLOTS,
    resolveSlotIndexAtX,
    shouldRemoveItemOnDragOut,
    shouldShowExpandedShelf,
} from '../logic/shelfDropLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const SHELF_SECTION_FALLBACK_HEIGHT = 104;

function iconNameForItem(item) {
    if (!item)
        return 'list-add-symbolic';
    if (item.missing)
        return 'dialog-warning-symbolic';
    if (typeof item.iconName === 'string' && item.iconName.trim())
        return item.iconName.trim();
    if (item.type === 'file' || item.kind === 'file')
        return 'text-x-generic-symbolic';
    if (item.type === 'image' || item.kind === 'image')
        return 'image-x-generic-symbolic';
    if (item.isLink)
        return 'web-browser-symbolic';
    return 'edit-paste-symbolic';
}

export class ShelfSectionView {
    constructor(tracker, {
        tooltip = null,
        onActivateItem = null,
        onRemoveItem = null,
        onTogglePin = null,
        onMoveItem = null,
        onClear = null,
        onRefreshStatus = null,
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
        onDragOutStarted = null,
        onDragOutEnded = null,
    } = {}) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._onActivateItem = onActivateItem;
        this._onRemoveItem = onRemoveItem;
        this._onTogglePin = onTogglePin;
        this._onMoveItem = onMoveItem;
        this._onClear = onClear;
        this._onRefreshStatus = onRefreshStatus;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;
        this._onDragOutStarted = onDragOutStarted;
        this._onDragOutEnded = onDragOutEnded;

        this._state = {
            available: false,
            slotCount: DEFAULT_SHELF_SLOTS,
            overflowPolicy: 'fifo',
            removeOnDragOut: true,
            items: [],
        };
        this._expandedVisible = false;
        this._hoveredDropSlot = -1;
        this._renderedSlotCount = 0;
        this._slotPool = [];
        this._slotActors = [];
        this._slotsScope = null;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-section nomon-island-shelf-section',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            reactive: true,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._disposeSlotPool();
        });

        const header = new St.BoxLayout({
            style_class: 'nomon-island-shelf-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'nomon-island-shelf-title',
            text: 'Shelf',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._titleLabel);

        this._countLabel = new St.Label({
            style_class: 'nomon-island-shelf-count',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._countLabel);

        this._clearBtn = new St.Button({
            style_class: 'nomon-island-shelf-clear-btn',
            label: 'Clear',
            accessible_name: 'Clear all shelf items',
            reactive: true,
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._clearBtn, 'clicked', () => {
            this._onClear?.();
        });
        this._tooltip?.attach(this._clearBtn);
        header.add_child(this._clearBtn);

        this.actor.add_child(header);

        this._slotsRow = new St.BoxLayout({
            style_class: 'nomon-island-shelf-slots-row nomon-island-shelf-window-row',
            x_expand: true,
            reactive: true,
        });
        this.actor.add_child(this._slotsRow);

        const containerDelegate = this._createDropDelegate(-1);
        this.actor._delegate = containerDelegate;
        this._slotsRow._delegate = containerDelegate;

        this._initSlotPool();

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            if (this.actor)
                this.actor._delegate = null;
            if (this._slotsRow)
                this._slotsRow._delegate = null;
            this._disposeSlotPool();
        });
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _createDropDelegate(defaultSlotIndex = -1) {
        return {
            handleDragOver: (_source, _actor, x) => {
                if (!this._isAlive() || !this._state.available)
                    return DND.DragMotionResult.CONTINUE;
                let idx = defaultSlotIndex;
                if (idx < 0 && isActorAlive(this._slotsRow)) {
                    const [rowX] = this._slotsRow.get_transformed_position?.() ?? [0];
                    const rowW = this._slotsRow.width ?? 0;
                    idx = resolveSlotIndexAtX(rowX + x, rowX, rowW, this._state.slotCount);
                }
                this.setHoveredDropSlot(idx);
                return DND.DragMotionResult.COPY_DROP;
            },
            acceptDrop: (source, _actor, x) => {
                if (!this._isAlive() || !this._state.available)
                    return false;
                let idx = defaultSlotIndex;
                if (idx < 0 && isActorAlive(this._slotsRow)) {
                    const [rowX] = this._slotsRow.get_transformed_position?.() ?? [0];
                    idx = resolveSlotIndexAtX(rowX + x, rowX, this._slotsRow.width, this._state.slotCount);
                }
                this.setHoveredDropSlot(-1);
                return this._acceptInternalDrop(source, idx);
            },
        };
    }

    _acceptInternalDrop(source, slotIndex) {
        const res = dispatchInternalDndSource(source, slotIndex, {
            onMoveItem: this._onMoveItem,
            onDropFileUri: this._onDropFileUri,
            onDropText: this._onDropText,
            onDropImageBase64: this._onDropImageBase64,
        });
        return res.handled && res.accepted;
    }

    getDropRect() {
        if (!this._isAlive() || !this.actor.visible || !isActorAlive(this._slotsRow))
            return null;
        const [x, y] = this._slotsRow.get_transformed_position?.() ?? [NaN, NaN];
        const width = this._slotsRow.width;
        const height = this._slotsRow.height;
        if (!Number.isFinite(x) || !Number.isFinite(y) || width <= 0 || height <= 0)
            return null;
        return {x, y, width, height};
    }

    resolveSlotAtX(pointerX) {
        const rect = this.getDropRect();
        if (!rect)
            return -1;
        return resolveSlotIndexAtX(pointerX, rect.x, rect.width, this._state.slotCount);
    }

    setHoveredDropSlot(slotIndex) {
        const next = Number.isInteger(slotIndex) && slotIndex >= 0 && slotIndex < this._state.slotCount
            ? slotIndex
            : -1;
        if (this._hoveredDropSlot === next)
            return;
        this._hoveredDropSlot = next;
        this._syncDropHighlights();
    }

    _syncDropHighlights() {
        for (let i = 0; i < this._slotActors.length; i++) {
            const actor = this._slotActors[i];
            if (!isActorAlive(actor))
                continue;
            if (i === this._hoveredDropSlot)
                actor.add_style_class_name('nomon-island-shelf-drop-slot-hover');
            else
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
        }
    }

    setVisible(visible) {
        const next = Boolean(visible);
        if (this._expandedVisible === next)
            return;
        this._expandedVisible = next;
        if (!next)
            this.setHoveredDropSlot(-1);
        if (next && this._state.available && this._state.items.length > 0)
            this._onRefreshStatus?.();
    }

    updateState(state) {
        if (!this._isAlive())
            return false;

        this._state = {
            available: Boolean(state?.available),
            slotCount: clampShelfSlotCount(state?.slotCount),
            overflowPolicy: state?.overflowPolicy === 'reject' ? 'reject' : 'fifo',
            removeOnDragOut: state?.removeOnDragOut !== false,
            items: Array.isArray(state?.items) ? state.items : [],
        };

        const shouldShow = shouldShowExpandedShelf(this._state);
        const visibilityChanged = this.actor.visible !== shouldShow;
        this.actor.visible = shouldShow;

        if (!shouldShow) {
            this._hideAllSlots();
            return visibilityChanged;
        }

        const nextCountText = `${this._state.items.length}/${this._state.slotCount}`;
        if (!isObjectDisposed(this._countLabel) && this._countLabel.text !== nextCountText)
            this._countLabel.text = nextCountText;
        const nextClearVisible = this._state.items.length > 0;
        if (!isObjectDisposed(this._clearBtn) && this._clearBtn.visible !== nextClearVisible)
            this._clearBtn.visible = nextClearVisible;

        const prevSlotCount = this._renderedSlotCount;
        this._syncSlots();
        const slotCountChanged = prevSlotCount !== this._renderedSlotCount;
        return visibilityChanged || slotCountChanged;
    }

    _disposeSlotPool() {
        for (const slot of this._slotPool) {
            slot.item = null;
            slot.signature = null;
            if (slot.delegate)
                slot.delegate._shelfItem = null;
        }
        this._slotsScope?.dispose();
        this._slotsScope = null;
        this._slotPool = [];
        this._slotActors = [];
        this._renderedSlotCount = 0;
    }

    _hideAllSlots() {
        for (const slot of this._slotPool) {
            if (isActorAlive(slot.slotBox))
                slot.slotBox.visible = false;
            slot.item = null;
            slot.signature = null;
            if (slot.delegate)
                slot.delegate._shelfItem = null;
        }
        this._slotActors = [];
        this._renderedSlotCount = 0;
    }

    _initSlotPool() {
        this._slotsScope = this._tracker.createScope();
        for (let i = 0; i < MAX_SHELF_SLOTS; i++) {
            const slot = this._createPooledSlot(i);
            this._slotPool.push(slot);
            this._slotsRow.add_child(slot.slotBox);
        }
    }

    _createPooledSlot(slotIndex) {
        const slot = {
            index: slotIndex,
            item: null,
            signature: null,
            isDragging: false,
            slotBox: null,
            actionsRow: null,
            pinBtn: null,
            removeBtn: null,
            activateBtn: null,
            icon: null,
            label: null,
            delegate: null,
        };

        const slotBox = new St.BoxLayout({
            style_class: 'nomon-island-shelf-drop-slot nomon-island-shelf-window-slot',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
            visible: false,
        });

        const actionsRow = new St.BoxLayout({
            style_class: 'nomon-island-shelf-window-actions',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            visible: false,
        });

        const pinBtn = new St.Button({
            style_class: 'nomon-island-shelf-slot-pin',
            accessible_name: 'Pin shelf item',
            reactive: true,
            can_focus: true,
            child: new St.Icon({
                style_class: 'nomon-island-shelf-slot-action-icon',
                icon_name: 'view-pin-symbolic',
            }),
        });
        this._slotsScope.connect(pinBtn, 'clicked', () => {
            if (slot.item)
                this._onTogglePin?.(slot.item.id);
        });
        this._tooltip?.attach(pinBtn, {scope: this._slotsScope});
        actionsRow.add_child(pinBtn);

        const removeBtn = new St.Button({
            style_class: 'nomon-island-shelf-slot-remove',
            accessible_name: 'Remove shelf item',
            reactive: true,
            can_focus: true,
            child: new St.Icon({
                style_class: 'nomon-island-shelf-slot-action-icon',
                icon_name: 'window-close-symbolic',
            }),
        });
        this._slotsScope.connect(removeBtn, 'clicked', () => {
            if (slot.item)
                this._onRemoveItem?.(slot.item.id);
        });
        this._tooltip?.attach(removeBtn, {scope: this._slotsScope});
        actionsRow.add_child(removeBtn);

        slotBox.add_child(actionsRow);

        const activateBtn = new St.Button({
            style_class: 'nomon-island-shelf-window-main',
            accessible_name: `Slot ${slotIndex + 1}`,
            reactive: false,
            can_focus: false,
            x_expand: true,
            y_expand: true,
        });

        const mainInner = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'nomon-island-shelf-window-content',
        });

        const icon = new St.Icon({
            style_class: 'nomon-island-shelf-drop-slot-icon',
            icon_name: 'list-add-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
        });
        mainInner.add_child(icon);

        const label = new St.Label({
            style_class: 'nomon-island-shelf-drop-slot-label',
            text: `Slot ${slotIndex + 1}`,
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        mainInner.add_child(label);
        activateBtn.set_child(mainInner);

        this._slotsScope.connect(activateBtn, 'clicked', () => {
            if (slot.isDragging || !slot.item)
                return;
            this._onActivateItem?.(slot.item.id, slot.item);
        });
        this._tooltip?.attach(activateBtn, {scope: this._slotsScope});
        slotBox.add_child(activateBtn);

        const dropDelegate = this._createDropDelegate(slotIndex);
        const slotDelegate = {
            _shelfItem: null,
            _droppedOnShelf: false,
            handleDragOver: dropDelegate.handleDragOver,
            acceptDrop: dropDelegate.acceptDrop,
            getDragActor: () => {
                const currentItem = slot.item;
                const dragLabel = this._resolveItemLabel(currentItem, slotIndex);
                const ghost = new St.BoxLayout({
                    style_class: 'nomon-island-shelf-drag-ghost',
                });
                ghost.add_child(new St.Icon({
                    style_class: 'nomon-island-shelf-slot-icon',
                    icon_name: iconNameForItem(currentItem),
                }));
                ghost.add_child(new St.Label({
                    style_class: 'nomon-island-shelf-slot-label',
                    text: dragLabel,
                }));
                return ghost;
            },
            getDragActorSource: () => slotBox,
        };
        slotBox._delegate = slotDelegate;
        activateBtn._delegate = slotDelegate;
        this._slotsScope.addCleanup(() => {
            slotBox._delegate = null;
            activateBtn._delegate = null;
            slotDelegate._shelfItem = null;
        });

        try {
            const draggable = DND.makeDraggable(activateBtn, {
                restoreOnSuccess: false,
                manualMode: false,
            });
            this._slotsScope.connect(draggable, 'drag-begin', () => {
                if (!slot.item)
                    return;
                slot.isDragging = true;
                slotDelegate._droppedOnShelf = false;
                this._onDragOutStarted?.(slot.item);
            });
            this._slotsScope.connect(draggable, 'drag-end', (_d, _time, cancelled) => {
                const draggedItem = slot.item;
                slot.isDragging = false;
                const droppedOnShelf = Boolean(slotDelegate._droppedOnShelf);
                slotDelegate._droppedOnShelf = false;
                if (!draggedItem)
                    return;
                const modifiers = typeof globalThis.global?.get_pointer === 'function'
                    ? (globalThis.global.get_pointer()?.[2] ?? 0)
                    : 0;
                const shiftPressed = Boolean(modifiers & Clutter.ModifierType.SHIFT_MASK);
                this._onDragOutEnded?.(draggedItem, {
                    cancelled: Boolean(cancelled),
                    shiftPressed,
                    droppedOnShelf,
                });
                if (!cancelled && !droppedOnShelf && shouldRemoveItemOnDragOut(draggedItem, {
                    removeOnDragOut: this._state.removeOnDragOut,
                    shiftPressed,
                })) {
                    this._onRemoveItem?.(draggedItem.id);
                }
            });
        } catch {
            // DND unavailable in headless tests
        }

        slot.slotBox = slotBox;
        slot.actionsRow = actionsRow;
        slot.pinBtn = pinBtn;
        slot.removeBtn = removeBtn;
        slot.activateBtn = activateBtn;
        slot.icon = icon;
        slot.label = label;
        slot.delegate = slotDelegate;
        return slot;
    }

    _resolveItemLabel(item, slotIndex) {
        if (!item)
            return `Slot ${slotIndex + 1}`;
        if (typeof item.label === 'string' && item.label.trim())
            return item.label.trim();
        if (typeof item.preview === 'string' && item.preview.trim())
            return item.preview.trim();
        return 'Shelf item';
    }

    _syncSlots() {
        if (!this._isAlive() || !isActorAlive(this._slotsRow))
            return;

        const count = clampShelfSlotCount(this._state.slotCount);
        const visibleActors = [];
        for (let i = 0; i < this._slotPool.length; i++) {
            const slot = this._slotPool[i];
            if (i >= count) {
                if (isActorAlive(slot.slotBox))
                    slot.slotBox.visible = false;
                if (slot.item !== null || slot.signature !== null) {
                    slot.item = null;
                    slot.signature = null;
                    if (slot.delegate)
                        slot.delegate._shelfItem = null;
                }
                continue;
            }

            if (isActorAlive(slot.slotBox))
                slot.slotBox.visible = true;
            visibleActors.push(slot.slotBox);

            const item = this._state.items[i] ?? null;
            const nextSig = computeShelfSlotSignature(item, i);
            if (slot.signature !== nextSig)
                this._patchSlot(slot, item, nextSig);
        }

        this._slotActors = visibleActors;
        this._renderedSlotCount = count;
        this._syncDropHighlights();
    }

    _patchSlot(slot, item, signature) {
        slot.item = item;
        slot.signature = signature;
        if (slot.delegate)
            slot.delegate._shelfItem = item ? {...item} : null;

        const slotBox = slot.slotBox;
        if (!isActorAlive(slotBox))
            return;

        if (!item) {
            slotBox.remove_style_class_name('nomon-island-shelf-drop-slot-filled');
            slotBox.remove_style_class_name('nomon-island-shelf-slot-missing');
            slotBox.remove_style_class_name('nomon-island-shelf-slot-pinned');
            slot.actionsRow.visible = false;
            slot.activateBtn.reactive = false;
            slot.activateBtn.can_focus = false;
            slot.activateBtn.accessible_name = `Slot ${slot.index + 1}`;
            if (slot.icon.icon_name !== 'list-add-symbolic')
                slot.icon.icon_name = 'list-add-symbolic';
            const emptyText = `Slot ${slot.index + 1}`;
            if (slot.label.text !== emptyText)
                slot.label.text = emptyText;
            return;
        }

        const itemLabel = this._resolveItemLabel(item, slot.index);
        slotBox.add_style_class_name('nomon-island-shelf-drop-slot-filled');
        if (item.missing)
            slotBox.add_style_class_name('nomon-island-shelf-slot-missing');
        else
            slotBox.remove_style_class_name('nomon-island-shelf-slot-missing');
        if (item.pinned)
            slotBox.add_style_class_name('nomon-island-shelf-slot-pinned');
        else
            slotBox.remove_style_class_name('nomon-island-shelf-slot-pinned');

        slot.actionsRow.visible = true;
        if (item.pinned)
            slot.pinBtn.add_style_class_name('nomon-island-shelf-slot-pin-active');
        else
            slot.pinBtn.remove_style_class_name('nomon-island-shelf-slot-pin-active');
        slot.pinBtn.accessible_name = item.pinned ? `Unpin ${itemLabel}` : `Pin ${itemLabel}`;
        slot.removeBtn.accessible_name = `Remove ${itemLabel} from shelf`;

        slot.activateBtn.reactive = true;
        slot.activateBtn.can_focus = true;
        slot.activateBtn.accessible_name = item.missing
            ? `Missing file: ${itemLabel}`
            : `Use shelf item: ${itemLabel}`;

        const nextIcon = iconNameForItem(item);
        if (slot.icon.icon_name !== nextIcon)
            slot.icon.icon_name = nextIcon;
        if (slot.label.text !== itemLabel)
            slot.label.text = itemLabel;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.round(SHELF_SECTION_FALLBACK_HEIGHT * scaleFactor),
            {forWidth}
        );
    }
}
