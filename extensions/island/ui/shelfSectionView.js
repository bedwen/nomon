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
    DEFAULT_SHELF_SLOTS,
    dispatchInternalDndSource,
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
            this._slotsScope?.dispose();
            this._slotsScope = null;
            this._slotActors = [];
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

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            if (this.actor)
                this.actor._delegate = null;
            if (this._slotsRow)
                this._slotsRow._delegate = null;
            this._slotsScope?.dispose();
            this._slotsScope = null;
            this._slotActors = [];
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
            this._clearSlotWidgets();
            return visibilityChanged;
        }

        if (!isObjectDisposed(this._countLabel))
            this._countLabel.text = `${this._state.items.length}/${this._state.slotCount}`;
        if (!isObjectDisposed(this._clearBtn))
            this._clearBtn.visible = this._state.items.length > 0;

        this._rebuildSlots();
        return true;
    }

    _clearSlotWidgets() {
        this._slotsScope?.dispose();
        this._slotsScope = null;
        this._slotActors = [];
        if (isActorAlive(this._slotsRow))
            this._slotsRow.destroy_all_children();
    }

    _rebuildSlots() {
        this._clearSlotWidgets();
        if (!this._isAlive() || !isActorAlive(this._slotsRow))
            return;

        this._slotsScope = this._tracker.createScope();
        const count = clampShelfSlotCount(this._state.slotCount);
        for (let i = 0; i < count; i++) {
            const item = this._state.items[i] ?? null;
            const slotWidget = item
                ? this._buildFilledSlotWidget(item, i)
                : this._buildEmptySlotWidget(i);
            this._slotsRow.add_child(slotWidget);
            this._slotActors.push(slotWidget);
        }
        this._syncDropHighlights();
    }

    _buildEmptySlotWidget(slotIndex) {
        const slotBox = new St.BoxLayout({
            style_class: 'nomon-island-shelf-drop-slot nomon-island-shelf-window-slot',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            track_hover: true,
        });
        slotBox.add_child(new St.Icon({
            style_class: 'nomon-island-shelf-drop-slot-icon',
            icon_name: 'list-add-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        const lbl = new St.Label({
            style_class: 'nomon-island-shelf-drop-slot-label',
            text: `Slot ${slotIndex + 1}`,
            x_align: Clutter.ActorAlign.CENTER,
        });
        lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        slotBox.add_child(lbl);

        slotBox._delegate = this._createDropDelegate(slotIndex);
        this._slotsScope.addCleanup(() => {
            slotBox._delegate = null;
        });

        return slotBox;
    }

    _buildFilledSlotWidget(item, slotIndex) {
        const itemLabel = (typeof item.label === 'string' && item.label.trim())
            ? item.label.trim()
            : ((typeof item.preview === 'string' && item.preview.trim()) ? item.preview.trim() : 'Shelf item');

        const slotBox = new St.BoxLayout({
            style_class: `nomon-island-shelf-drop-slot nomon-island-shelf-drop-slot-filled nomon-island-shelf-window-slot${item.missing ? ' nomon-island-shelf-slot-missing' : ''}${item.pinned ? ' nomon-island-shelf-slot-pinned' : ''}`,
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            reactive: true,
            track_hover: true,
        });

        const actionsRow = new St.BoxLayout({
            style_class: 'nomon-island-shelf-window-actions',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });

        const pinBtn = new St.Button({
            style_class: `nomon-island-shelf-slot-pin${item.pinned ? ' nomon-island-shelf-slot-pin-active' : ''}`,
            accessible_name: item.pinned ? `Unpin ${itemLabel}` : `Pin ${itemLabel}`,
            reactive: true,
            can_focus: true,
            child: new St.Icon({
                style_class: 'nomon-island-shelf-slot-action-icon',
                icon_name: 'view-pin-symbolic',
            }),
        });
        this._slotsScope.connect(pinBtn, 'clicked', () => {
            this._onTogglePin?.(item.id);
        });
        this._tooltip?.attach(pinBtn, {scope: this._slotsScope});
        actionsRow.add_child(pinBtn);

        const removeBtn = new St.Button({
            style_class: 'nomon-island-shelf-slot-remove',
            accessible_name: `Remove ${itemLabel} from shelf`,
            reactive: true,
            can_focus: true,
            child: new St.Icon({
                style_class: 'nomon-island-shelf-slot-action-icon',
                icon_name: 'window-close-symbolic',
            }),
        });
        this._slotsScope.connect(removeBtn, 'clicked', () => {
            this._onRemoveItem?.(item.id);
        });
        this._tooltip?.attach(removeBtn, {scope: this._slotsScope});
        actionsRow.add_child(removeBtn);

        slotBox.add_child(actionsRow);

        const activateBtn = new St.Button({
            style_class: 'nomon-island-shelf-window-main',
            accessible_name: item.missing
                ? `Missing file: ${itemLabel}`
                : `Use shelf item: ${itemLabel}`,
            reactive: true,
            can_focus: true,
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
        mainInner.add_child(new St.Icon({
            style_class: 'nomon-island-shelf-drop-slot-icon',
            icon_name: iconNameForItem(item),
            x_align: Clutter.ActorAlign.CENTER,
        }));

        const label = new St.Label({
            style_class: 'nomon-island-shelf-drop-slot-label',
            text: itemLabel,
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        mainInner.add_child(label);
        activateBtn.set_child(mainInner);

        let isDragging = false;
        this._slotsScope.connect(activateBtn, 'clicked', () => {
            if (isDragging)
                return;
            this._onActivateItem?.(item.id, item);
        });
        this._tooltip?.attach(activateBtn, {scope: this._slotsScope});
        slotBox.add_child(activateBtn);

        const dropDelegate = this._createDropDelegate(slotIndex);
        const slotDelegate = {
            _shelfItem: {...item},
            _droppedOnShelf: false,
            handleDragOver: dropDelegate.handleDragOver,
            acceptDrop: dropDelegate.acceptDrop,
            getDragActor: () => {
                const ghost = new St.BoxLayout({
                    style_class: 'nomon-island-shelf-drag-ghost',
                });
                ghost.add_child(new St.Icon({
                    style_class: 'nomon-island-shelf-slot-icon',
                    icon_name: iconNameForItem(item),
                }));
                ghost.add_child(new St.Label({
                    style_class: 'nomon-island-shelf-slot-label',
                    text: itemLabel,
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
        });

        try {
            const draggable = DND.makeDraggable(activateBtn, {
                restoreOnSuccess: false,
                manualMode: false,
            });
            this._slotsScope.connect(draggable, 'drag-begin', () => {
                isDragging = true;
                slotDelegate._droppedOnShelf = false;
                this._onDragOutStarted?.(item);
            });
            this._slotsScope.connect(draggable, 'drag-end', (_d, _time, cancelled) => {
                isDragging = false;
                const modifiers = typeof globalThis.global?.get_pointer === 'function'
                    ? (globalThis.global.get_pointer()?.[2] ?? 0)
                    : 0;
                const shiftPressed = Boolean(modifiers & Clutter.ModifierType.SHIFT_MASK);
                const droppedOnShelf = Boolean(slotDelegate._droppedOnShelf);
                slotDelegate._droppedOnShelf = false;
                this._onDragOutEnded?.(item, {cancelled: Boolean(cancelled), shiftPressed, droppedOnShelf});
                if (!cancelled && !droppedOnShelf && shouldRemoveItemOnDragOut(item, {
                    removeOnDragOut: this._state.removeOnDragOut,
                    shiftPressed,
                })) {
                    this._onRemoveItem?.(item.id);
                }
            });
        } catch {
            // DND unavailable in headless tests
        }

        return slotBox;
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
