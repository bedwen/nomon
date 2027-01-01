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
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {sanitizeCssUrl} from '../logic/artUrlLogic.js';
import {
    canAcceptShelfDrop,
    clampShelfSlotCount,
    computeShelfSlotSignature,
    DEFAULT_SHELF_SLOTS,
    dispatchInternalDndSource,
    MAX_SHELF_SLOTS,
    resolveShelfBatchActionsState,
    resolveSlotIndexAtX,
    shouldRemoveItemOnDragOut,
    shouldShowExpandedShelf,
} from '../logic/shelfDropLogic.js';
import {
    classifyShelfItemPreview,
    computeQuickPreviewPosition,
    DEFAULT_POPOVER_PREVIEW_SIZE,
    DEFAULT_SLOT_THUMB_SIZE,
    formatPopoverTextPreview,
    formatSlotTextPreview,
    QUICK_PREVIEW_DELAY_MS,
    QUICK_PREVIEW_GAP_PX,
    QUICK_PREVIEW_MARGIN_PX,
    resolveShelfFallbackIcon,
    SHELF_PREVIEW_KINDS,
} from '../logic/shelfPreviewLogic.js';
import {ISLAND_THEME_CLASSES} from '../logic/themeLogic.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

const SHELF_SECTION_FALLBACK_HEIGHT = 104;
const SHELF_STATUS_FALLBACK_HEIGHT = 24;
const SHELF_STATUS_TIMEOUT_MS = 4000;
const SHELF_COPIED_FEEDBACK_MS = 1200;
const PREVIEW_FADE_MS = 110;

function iconNameForItem(item) {
    return resolveShelfFallbackIcon(item);
}

export class ShelfSectionView {
    constructor(tracker, {
        tooltip = null,
        thumbnailService = null,
        onActivateItem = null,
        onRemoveItem = null,
        onTogglePin = null,
        onMoveItem = null,
        onClear = null,
        onSendToFile = null,
        onTransformItem = null,
        onCopyAll = null,
        onAddFromClipboard = null,
        onRefreshStatus = null,
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
        onDragOutStarted = null,
        onDragOutEnded = null,
        onStatusVisibilityChanged = null,
        getDuration = null,
    } = {}) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._thumbnailService = thumbnailService;
        this._getDuration = typeof getDuration === 'function' ? getDuration : null;
        this._onActivateItem = onActivateItem;
        this._onRemoveItem = onRemoveItem;
        this._onTogglePin = onTogglePin;
        this._onMoveItem = onMoveItem;
        this._onClear = onClear;
        this._onSendToFile = onSendToFile;
        this._onTransformItem = onTransformItem;
        this._onCopyAll = onCopyAll;
        this._onAddFromClipboard = onAddFromClipboard;
        this._onRefreshStatus = onRefreshStatus;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;
        this._onDragOutStarted = onDragOutStarted;
        this._onDragOutEnded = onDragOutEnded;
        this._onStatusVisibilityChanged = onStatusVisibilityChanged;
        this._statusTimerId = 0;

        this._state = {
            available: false,
            slotCount: DEFAULT_SHELF_SLOTS,
            overflowPolicy: 'fifo',
            removeOnDragOut: true,
            items: [],
        };
        this._expandedVisible = false;
        this._hoveredDropSlot = -1;
        this._isInternalDragOver = false;
        this._renderedSlotCount = 0;
        this._slotPool = [];
        this._slotActors = [];
        this._slotsScope = null;
        this._themeState = {isLight: false, isHighContrast: false};
        this._previewPopover = null;
        this._previewImage = null;
        this._previewTitle = null;
        this._previewBody = null;
        this._previewFooter = null;
        this._previewTimerId = 0;
        this._previewLoadScope = null;
        this._previewPendingSlot = null;
        this._previewActiveSlot = null;
        this._previewRequestToken = 0;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-section nomon-island-shelf-section',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._tracker.connect(this.actor, 'key-press-event', (_actor, event) => this._onKeyPress(event));
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._disposePreviewPopover();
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

        this._pasteBtn = new St.Button({
            style_class: 'nomon-island-shelf-clear-btn nomon-island-shelf-action-btn',
            label: 'Paste',
            accessible_name: 'Paste clipboard content into shelf',
            reactive: true,
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._pasteBtn, 'clicked', () => {
            if (!this._state.available)
                return;
            this._onAddFromClipboard?.(-1);
        });
        this._tooltip?.attach(this._pasteBtn);
        header.add_child(this._pasteBtn);

        this._sendToFileBtn = new St.Button({
            style_class: 'nomon-island-shelf-clear-btn nomon-island-shelf-action-btn',
            label: 'Send to File',
            accessible_name: 'Send shelf files to Nomon File',
            reactive: true,
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._sendToFileBtn, 'clicked', () => {
            this._onSendToFile?.();
        });
        this._tooltip?.attach(this._sendToFileBtn);
        header.add_child(this._sendToFileBtn);

        this._copyAllBtn = new St.Button({
            style_class: 'nomon-island-shelf-clear-btn nomon-island-shelf-action-btn',
            label: 'Copy All',
            accessible_name: 'Copy all shelf items to clipboard',
            reactive: true,
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._copyAllBtn, 'clicked', () => {
            this._onCopyAll?.();
        });
        this._tooltip?.attach(this._copyAllBtn);
        header.add_child(this._copyAllBtn);

        this._clearBtn = new St.Button({
            style_class: 'nomon-island-shelf-clear-btn',
            label: 'Clear',
            accessible_name: 'Clear unpinned shelf items',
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

        this._statusLabel = new St.Label({
            style_class: 'nomon-island-shelf-status',
            text: '',
            accessible_name: '',
            x_expand: true,
            visible: false,
        });
        this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.actor.add_child(this._statusLabel);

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
            this._cancelStatusTimer();
            this._onAddFromClipboard = null;
            this._onStatusVisibilityChanged = null;
            if (this.actor)
                this.actor._delegate = null;
            if (this._slotsRow)
                this._slotsRow._delegate = null;
            this._disposePreviewPopover();
            this._disposeSlotPool();
        });
    }

    setThemeState({isLight = false, isHighContrast = false} = {}) {
        this._themeState = {
            isLight: Boolean(isLight),
            isHighContrast: Boolean(isHighContrast),
        };
        this._applyThemeToPreviewPopover();
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _onKeyPress(event) {
        if (!this._isAlive() || !this._state.available || !this.actor.visible)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const ctrlPressed = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
        const altOrSuper = Boolean(state & (Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK));
        if (ctrlPressed && !altOrSuper && (symbol === Clutter.KEY_v || symbol === Clutter.KEY_V)) {
            this._onAddFromClipboard?.(-1);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _createDropDelegate(defaultSlotIndex = -1) {
        return {
            handleDragOver: (source, _actor, x) => {
                if (!this._isAlive() || !this._state.available)
                    return DND.DragMotionResult.CONTINUE;
                const isInternalMove = Boolean(source?._shelfItem);
                let idx = defaultSlotIndex;
                if (idx < 0 && isActorAlive(this._slotsRow)) {
                    const [rowX] = this._slotsRow.get_transformed_position?.() ?? [0];
                    const rowW = this._slotsRow.width ?? 0;
                    idx = resolveSlotIndexAtX(rowX + x, rowX, rowW, this._state.slotCount);
                }
                this._isInternalDragOver = isInternalMove;
                this.setHoveredDropSlot(idx);
                if (!canAcceptShelfDrop(this._state, {isInternalMove}))
                    return DND.DragMotionResult.NO_DROP;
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
        if (next < 0)
            this._isInternalDragOver = false;
        if (this._hoveredDropSlot === next)
            return;
        this._hoveredDropSlot = next;
        if (next >= 0)
            this.hideQuickPreview();
        this._syncDropHighlights();
    }

    _syncDropHighlights() {
        const canAccept = canAcceptShelfDrop(this._state, {
            isInternalMove: this._isInternalDragOver,
        });
        for (let i = 0; i < this._slotActors.length; i++) {
            const actor = this._slotActors[i];
            if (!isActorAlive(actor))
                continue;
            if (i === this._hoveredDropSlot && canAccept) {
                actor.add_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-rejected');
            } else if (i === this._hoveredDropSlot && !canAccept) {
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.add_style_class_name('nomon-island-shelf-drop-slot-rejected');
            } else {
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-rejected');
            }
        }
    }

    _cancelStatusTimer() {
        if (this._statusTimerId) {
            this._tracker.removeSource(this._statusTimerId);
            this._statusTimerId = 0;
        }
    }

    showStatus(status, {durationMs = SHELF_STATUS_TIMEOUT_MS} = {}) {
        if (!this._isAlive() || isObjectDisposed(this._statusLabel))
            return false;

        const text = typeof status?.text === 'string' ? status.text.trim() : '';
        if (!text)
            return this.clearStatus({notify: true});

        const tone = status?.tone === 'error'
            ? 'error'
            : (status?.tone === 'warning' ? 'warning' : 'success');

        this._cancelStatusTimer();
        const wasVisible = this._statusLabel.visible;
        this._statusLabel.text = text;
        this._statusLabel.accessible_name = text;
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-success');
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-warning');
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-error');
        this._statusLabel.add_style_class_name(`nomon-island-shelf-status-${tone}`);
        this._statusLabel.visible = true;

        const timeoutMs = Number.isFinite(durationMs) && durationMs > 0
            ? Math.round(durationMs)
            : SHELF_STATUS_TIMEOUT_MS;
        this._statusTimerId = this._tracker.timeout(timeoutMs, () => {
            this._statusTimerId = 0;
            this.clearStatus({notify: true});
            return false;
        });

        if (!wasVisible)
            this._onStatusVisibilityChanged?.();
        return !wasVisible;
    }

    clearStatus({notify = true} = {}) {
        this._cancelStatusTimer();
        if (this._destroyed || isObjectDisposed(this._statusLabel))
            return false;

        const wasVisible = this._statusLabel.visible;
        this._statusLabel.visible = false;
        this._statusLabel.text = '';
        this._statusLabel.accessible_name = '';
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-success');
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-warning');
        this._statusLabel.remove_style_class_name('nomon-island-shelf-status-error');
        if (wasVisible && notify)
            this._onStatusVisibilityChanged?.();
        return wasVisible;
    }

    setVisible(visible) {
        const next = Boolean(visible);
        if (this._expandedVisible === next)
            return;
        this._expandedVisible = next;
        if (!next) {
            this.setHoveredDropSlot(-1);
            this.hideQuickPreview();
            this.clearStatus({notify: false});
            for (const slot of this._slotPool) {
                this._clearSlotCopiedFeedback(slot);
                if (slot.thumbScope !== null) {
                    const inFlightItem = slot.item;
                    this._cancelSlotThumbnail(slot);
                    if (inFlightItem)
                        slot.pendingThumbItem = inFlightItem;
                }
            }
        } else {
            this._flushPendingThumbnails();
        }
        if (next && this._state.available && this._state.items.length > 0)
            this._onRefreshStatus?.();
    }

    _flushPendingThumbnails() {
        if (!this._expandedVisible || this._destroyed || !this._thumbnailService || !this._slotsScope)
            return;
        for (const slot of this._slotPool) {
            if (!slot.pendingThumbItem || !isActorAlive(slot.slotBox) || !slot.slotBox.visible)
                continue;
            const pendingItem = slot.pendingThumbItem;
            slot.pendingThumbItem = null;
            this._loadSlotThumbnail(slot, pendingItem);
        }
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
            this.hideQuickPreview();
            this.clearStatus({notify: false});
            if (!isObjectDisposed(this._pasteBtn))
                this._pasteBtn.visible = false;
            this._hideAllSlots();
            return visibilityChanged;
        }

        const nextCountText = `${this._state.items.length}/${this._state.slotCount}`;
        if (!isObjectDisposed(this._countLabel) && this._countLabel.text !== nextCountText)
            this._countLabel.text = nextCountText;
        const nextPasteVisible = Boolean(this._state.available);
        if (!isObjectDisposed(this._pasteBtn) && this._pasteBtn.visible !== nextPasteVisible)
            this._pasteBtn.visible = nextPasteVisible;
        const batchState = resolveShelfBatchActionsState(this._state);
        if (!isObjectDisposed(this._sendToFileBtn) && this._sendToFileBtn.visible !== batchState.showSendToFile)
            this._sendToFileBtn.visible = batchState.showSendToFile;
        if (!isObjectDisposed(this._copyAllBtn) && this._copyAllBtn.visible !== batchState.showCopyAll)
            this._copyAllBtn.visible = batchState.showCopyAll;
        const nextClearVisible = this._state.items.some(item => !item?.pinned);
        if (!isObjectDisposed(this._clearBtn) && this._clearBtn.visible !== nextClearVisible)
            this._clearBtn.visible = nextClearVisible;

        const prevSlotCount = this._renderedSlotCount;
        this._syncSlots();
        const slotCountChanged = prevSlotCount !== this._renderedSlotCount;
        return visibilityChanged || slotCountChanged;
    }

    _cancelSlotThumbnail(slot) {
        if (!slot)
            return;
        slot.thumbRequestToken += 1;
        slot.pendingThumbItem = null;
        if (slot.thumbScope) {
            slot.thumbScope.dispose();
            slot.thumbScope = null;
        }
    }

    _clearSlotCopiedFeedback(slot) {
        if (!slot)
            return;
        if (slot.copiedTimerId) {
            this._tracker.removeSource(slot.copiedTimerId);
            slot.copiedTimerId = 0;
        }
        if (isActorAlive(slot.slotBox))
            slot.slotBox.remove_style_class_name('nomon-island-shelf-slot-copied');
        if (isActorAlive(slot.copiedBadge)) {
            slot.copiedBadge.remove_all_transitions();
            slot.copiedBadge.visible = false;
            slot.copiedBadge.opacity = 0;
        }
    }

    showCopiedFeedback(itemId, {durationMs = SHELF_COPIED_FEEDBACK_MS} = {}) {
        if (!this._isAlive() || !this._expandedVisible || typeof itemId !== 'string' || !itemId)
            return false;

        const slot = this._slotPool.find(
            entry => entry.item?.id === itemId && !entry.item.missing && isActorAlive(entry.slotBox) && entry.slotBox.visible
        );
        if (!slot || !isActorAlive(slot.copiedBadge))
            return false;

        this._clearSlotCopiedFeedback(slot);

        slot.slotBox.add_style_class_name('nomon-island-shelf-slot-copied');
        slot.copiedBadge.text = 'Copied';
        slot.copiedBadge.remove_all_transitions();
        const fadeDuration = this._resolveDuration(PREVIEW_FADE_MS);
        if (fadeDuration <= 0) {
            slot.copiedBadge.opacity = 255;
            slot.copiedBadge.visible = true;
        } else {
            slot.copiedBadge.opacity = 0;
            slot.copiedBadge.visible = true;
            slot.copiedBadge.ease({
                opacity: 255,
                duration: fadeDuration,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        const timeoutMs = Number.isFinite(durationMs) && durationMs > 0
            ? Math.round(durationMs)
            : SHELF_COPIED_FEEDBACK_MS;
        slot.copiedTimerId = this._tracker.timeout(timeoutMs, () => {
            slot.copiedTimerId = 0;
            this._clearSlotCopiedFeedback(slot);
            return false;
        });
        return true;
    }

    _disposeSlotPool() {
        for (const slot of this._slotPool) {
            this._clearSlotCopiedFeedback(slot);
            this._cancelSlotThumbnail(slot);
            slot.pendingThumbItem = null;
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
        this.hideQuickPreview();
        for (const slot of this._slotPool) {
            this._clearSlotCopiedFeedback(slot);
            this._cancelSlotThumbnail(slot);
            slot.pendingThumbItem = null;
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
            transformBtn: null,
            pinBtn: null,
            removeBtn: null,
            activateBtn: null,
            thumbBox: null,
            textPreview: null,
            icon: null,
            label: null,
            copiedBadge: null,
            copiedTimerId: 0,
            delegate: null,
            thumbScope: null,
            thumbRequestToken: 0,
            pendingThumbItem: null,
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

        const transformBtn = new St.Button({
            style_class: 'nomon-island-shelf-slot-pin nomon-island-shelf-slot-transform',
            accessible_name: 'Transform in Nomon File',
            reactive: true,
            can_focus: true,
            visible: false,
            child: new St.Icon({
                style_class: 'nomon-island-shelf-slot-action-icon',
                icon_name: 'applications-engineering-symbolic',
            }),
        });
        this._slotsScope.connect(transformBtn, 'clicked', () => {
            if (!slot.item)
                return;
            if (typeof this._onTransformItem === 'function')
                this._onTransformItem(slot.item.id, slot.item);
            else if (typeof this._onSendToFile === 'function')
                this._onSendToFile();
        });
        this._tooltip?.attach(transformBtn, {scope: this._slotsScope});
        actionsRow.add_child(transformBtn);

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

        const thumbBox = new St.Bin({
            style_class: 'nomon-island-shelf-slot-thumb',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        mainInner.add_child(thumbBox);

        const textPreview = new St.Label({
            style_class: 'nomon-island-shelf-slot-text-preview',
            text: '',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        textPreview.clutter_text.line_wrap = true;
        textPreview.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        textPreview.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        mainInner.add_child(textPreview);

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

        const mainStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        mainStack.add_child(mainInner);

        const copiedBadge = new St.Label({
            style_class: 'nomon-island-shelf-slot-copied-badge',
            text: 'Copied',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            opacity: 0,
            reactive: false,
        });
        mainStack.add_child(copiedBadge);
        activateBtn.set_child(mainStack);

        this._slotsScope.connect(activateBtn, 'clicked', () => {
            this.hideQuickPreview();
            if (slot.isDragging || !slot.item)
                return;
            this._onActivateItem?.(slot.item.id, slot.item);
        });
        this._tooltip?.attach(activateBtn, {scope: this._slotsScope});
        this._slotsScope.connect(activateBtn, 'button-press-event', () => {
            this.hideQuickPreview();
            return Clutter.EVENT_PROPAGATE;
        });
        this._slotsScope.connect(activateBtn, 'notify::hover', () => {
            if (this._destroyed || !isActorAlive(activateBtn))
                return;
            if (activateBtn.hover && slot.item && !slot.isDragging &&
                activateBtn.visible && activateBtn.mapped && activateBtn.reactive) {
                this._scheduleQuickPreview(slot);
            } else if (!activateBtn.has_key_focus?.() &&
                (this._previewPendingSlot === slot || this._previewActiveSlot === slot)) {
                this.hideQuickPreview();
            }
        });
        this._slotsScope.connect(activateBtn, 'key-focus-in', () => {
            if (this._destroyed || !isActorAlive(activateBtn))
                return;
            if (slot.item && !slot.isDragging &&
                activateBtn.visible && activateBtn.mapped && activateBtn.reactive) {
                this._scheduleQuickPreview(slot);
            }
        });
        this._slotsScope.connect(activateBtn, 'key-focus-out', () => {
            if (this._destroyed || !isActorAlive(activateBtn))
                return;
            if (!activateBtn.hover &&
                (this._previewPendingSlot === slot || this._previewActiveSlot === slot)) {
                this.hideQuickPreview();
            }
        });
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
                this.hideQuickPreview();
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
        slot.transformBtn = transformBtn;
        slot.pinBtn = pinBtn;
        slot.removeBtn = removeBtn;
        slot.activateBtn = activateBtn;
        slot.thumbBox = thumbBox;
        slot.textPreview = textPreview;
        slot.icon = icon;
        slot.label = label;
        slot.copiedBadge = copiedBadge;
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
                if (this._previewPendingSlot === slot || this._previewActiveSlot === slot)
                    this.hideQuickPreview();
                this._clearSlotCopiedFeedback(slot);
                this._cancelSlotThumbnail(slot);
                slot.pendingThumbItem = null;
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
        if (this._previewPendingSlot === slot || this._previewActiveSlot === slot)
            this.hideQuickPreview();

        this._clearSlotCopiedFeedback(slot);
        this._cancelSlotThumbnail(slot);
        slot.item = item;
        slot.signature = signature;
        if (slot.delegate)
            slot.delegate._shelfItem = item ? {...item} : null;

        const slotBox = slot.slotBox;
        if (!isActorAlive(slotBox))
            return;

        slotBox.remove_style_class_name('nomon-island-shelf-slot-has-thumb');
        slotBox.remove_style_class_name('nomon-island-shelf-slot-has-text');
        if (isActorAlive(slot.thumbBox)) {
            slot.thumbBox.set_style(null);
            slot.thumbBox.visible = false;
        }
        if (isActorAlive(slot.textPreview)) {
            slot.textPreview.text = '';
            slot.textPreview.visible = false;
        }

        if (!item) {
            slotBox.remove_style_class_name('nomon-island-shelf-drop-slot-filled');
            slotBox.remove_style_class_name('nomon-island-shelf-slot-missing');
            slotBox.remove_style_class_name('nomon-island-shelf-slot-pinned');
            slot.actionsRow.visible = false;
            if (isActorAlive(slot.transformBtn))
                slot.transformBtn.visible = false;
            slot.activateBtn.reactive = false;
            slot.activateBtn.can_focus = false;
            slot.activateBtn.accessible_name = `Slot ${slot.index + 1}`;
            slot.icon.visible = true;
            if (slot.icon.icon_name !== 'list-add-symbolic')
                slot.icon.icon_name = 'list-add-symbolic';
            slot.label.visible = true;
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
        if (isActorAlive(slot.transformBtn)) {
            const itemKind = item.kind ?? item.type;
            const isTransformable = !item.missing && (itemKind === 'file' || itemKind === 'image');
            const bridgeEnabled = this._state.synergyFileBridge !== false;
            const transformableCount = Array.isArray(this._state.items)
                ? this._state.items.filter(entry => {
                    const entryKind = entry?.kind ?? entry?.type;
                    return entry && !entry.missing && (entryKind === 'file' || entryKind === 'image');
                }).length
                : 0;
            const canInvoke = typeof this._onTransformItem === 'function' ||
                (transformableCount === 1 && typeof this._onSendToFile === 'function');
            slot.transformBtn.visible = Boolean(bridgeEnabled && isTransformable && canInvoke);
            slot.transformBtn.accessible_name = `Transform ${itemLabel} in Nomon File`;
        }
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

        const classification = classifyShelfItemPreview(item);
        const nextIcon = iconNameForItem(item);
        if (slot.icon.icon_name !== nextIcon)
            slot.icon.icon_name = nextIcon;

        if (classification.kind === SHELF_PREVIEW_KINDS.TEXT) {
            const formatted = formatSlotTextPreview(item, {
                maxLines: 2,
                maxCharsPerLine: 16,
                maxTotalChars: 34,
            });
            slotBox.add_style_class_name('nomon-island-shelf-slot-has-text');
            slot.icon.visible = false;
            slot.textPreview.text = formatted.text || itemLabel;
            slot.textPreview.visible = true;
            if (item.isLink) {
                slot.label.text = 'Link';
                slot.label.visible = true;
            } else {
                slot.label.visible = false;
            }
            return;
        }

        slot.icon.visible = true;
        slot.label.visible = true;
        if (slot.label.text !== itemLabel)
            slot.label.text = itemLabel;

        if ((classification.kind === SHELF_PREVIEW_KINDS.IMAGE_CACHE ||
            classification.kind === SHELF_PREVIEW_KINDS.IMAGE_FILE) &&
            this._thumbnailService &&
            this._slotsScope) {
            this._loadSlotThumbnail(slot, item);
        }
    }

    _loadSlotThumbnail(slot, item) {
        if (!this._expandedVisible) {
            this._cancelSlotThumbnail(slot);
            slot.pendingThumbItem = item;
            return;
        }

        this._cancelSlotThumbnail(slot);
        slot.pendingThumbItem = null;
        const token = ++slot.thumbRequestToken;
        const thumbScope = this._slotsScope.createScope();
        slot.thumbScope = thumbScope;
        const cancellable = thumbScope.createCancellable();
        const scale = getScaleFactor(slot.slotBox);
        const targetSize = Math.round(DEFAULT_SLOT_THUMB_SIZE * scale);

        this._thumbnailService.loadThumbnail(item, {targetSize, cancellable})
            .then(result => {
                if (this._destroyed || !this._expandedVisible ||
                    thumbScope.disposed || slot.thumbRequestToken !== token)
                    return;
                if (!result?.uri || !isActorAlive(slot.thumbBox) || !isActorAlive(slot.slotBox))
                    return;
                const safeUrl = sanitizeCssUrl(result.uri);
                if (!safeUrl)
                    return;
                slot.thumbBox.set_style(`background-image: url('${safeUrl}');`);
                slot.thumbBox.visible = true;
                if (isActorAlive(slot.icon))
                    slot.icon.visible = false;
                slot.slotBox.add_style_class_name('nomon-island-shelf-slot-has-thumb');
            })
            .catch(() => {
                // Keep symbolic icon fallback on thumbnail failure
            })
            .finally(() => {
                if (slot.thumbScope === thumbScope)
                    slot.thumbScope = null;
                thumbScope.dispose();
            });
    }

    _cancelQuickPreviewTimer() {
        if (this._previewTimerId) {
            this._tracker.removeSource(this._previewTimerId);
            this._previewTimerId = 0;
        }
    }

    _cancelQuickPreviewLoad() {
        this._previewRequestToken += 1;
        if (this._previewLoadScope) {
            this._previewLoadScope.dispose();
            this._previewLoadScope = null;
        }
    }

    _scheduleQuickPreview(slot) {
        if (this._destroyed || !slot?.item || !this._expandedVisible)
            return;
        this._tooltip?.hide();
        this._cancelQuickPreviewTimer();
        this._previewPendingSlot = slot;

        this._previewTimerId = this._tracker.timeout(QUICK_PREVIEW_DELAY_MS, () => {
            this._previewTimerId = 0;
            if (this._destroyed || this._previewPendingSlot !== slot)
                return false;
            this._showQuickPreviewForSlot(slot);
            return false;
        });
    }

    _ensurePreviewPopover() {
        if (isActorAlive(this._previewPopover))
            return this._previewPopover;

        const uiGroup = Main.layoutManager?.uiGroup;
        if (!isActorAlive(uiGroup))
            return null;

        this._previewPopover = new St.BoxLayout({
            style_class: 'nomon-island-shelf-preview-popover',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            can_focus: false,
            visible: false,
            opacity: 0,
        });

        this._previewImage = new St.Bin({
            style_class: 'nomon-island-shelf-preview-image',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._previewPopover.add_child(this._previewImage);

        this._previewTitle = new St.Label({
            style_class: 'nomon-island-shelf-preview-title',
            text: '',
            visible: false,
        });
        this._previewTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._previewPopover.add_child(this._previewTitle);

        this._previewBody = new St.Label({
            style_class: 'nomon-island-shelf-preview-body',
            text: '',
            visible: false,
        });
        this._previewBody.clutter_text.line_wrap = true;
        this._previewBody.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._previewBody.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._previewPopover.add_child(this._previewBody);

        this._previewFooter = new St.Label({
            style_class: 'nomon-island-shelf-preview-footer',
            text: '',
            visible: false,
        });
        this._previewFooter.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._previewPopover.add_child(this._previewFooter);

        this._tracker.connect(this._previewPopover, 'destroy', () => {
            this._previewPopover = null;
            this._previewImage = null;
            this._previewTitle = null;
            this._previewBody = null;
            this._previewFooter = null;
        });

        uiGroup.add_child(this._previewPopover);
        this._applyThemeToPreviewPopover();
        return this._previewPopover;
    }

    _applyThemeToPreviewPopover() {
        if (!isActorAlive(this._previewPopover))
            return;

        if (this._themeState.isLight)
            this._previewPopover.add_style_class_name(ISLAND_THEME_CLASSES.LIGHT);
        else
            this._previewPopover.remove_style_class_name(ISLAND_THEME_CLASSES.LIGHT);

        if (this._themeState.isHighContrast)
            this._previewPopover.add_style_class_name(ISLAND_THEME_CLASSES.HIGH_CONTRAST);
        else
            this._previewPopover.remove_style_class_name(ISLAND_THEME_CLASSES.HIGH_CONTRAST);
    }

    _findMonitorForPoint(x, y) {
        const monitors = Main.layoutManager?.monitors;
        if (Array.isArray(monitors)) {
            for (const m of monitors) {
                if (m && x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height)
                    return m;
            }
        }
        return Main.layoutManager?.primaryMonitor ?? null;
    }

    _positionPreviewPopover(anchorActor) {
        if (!isActorAlive(this._previewPopover) || !isActorAlive(anchorActor))
            return;

        const [anchorX, anchorY] = anchorActor.get_transformed_position();
        const [anchorWidth, anchorHeight] = anchorActor.get_transformed_size();
        const [, natW] = this._previewPopover.get_preferred_width(-1);
        const [, natH] = this._previewPopover.get_preferred_height(natW);
        const scale = getScaleFactor(anchorActor);
        const monitor = this._findMonitorForPoint(
            anchorX + anchorWidth / 2,
            anchorY + anchorHeight / 2
        );

        const {x, y} = computeQuickPreviewPosition({
            anchorX,
            anchorY,
            anchorWidth,
            anchorHeight,
            popoverWidth: natW,
            popoverHeight: natH,
            monitor,
            gap: Math.round(QUICK_PREVIEW_GAP_PX * scale),
            margin: Math.round(QUICK_PREVIEW_MARGIN_PX * scale),
        });
        this._previewPopover.set_position(x, y);
    }

    _resolveDuration(baseMs) {
        if (typeof this._getDuration === 'function')
            return Math.max(0, Math.round(Number(this._getDuration(baseMs)) || 0));
        try {
            const settings = St.Settings?.get?.();
            if (settings && typeof settings.enable_animations === 'boolean' && !settings.enable_animations)
                return 0;
        } catch {
            // Default to animations enabled when St.Settings is unavailable
        }
        return baseMs;
    }

    _showQuickPreviewForSlot(slot) {
        if (this._destroyed || !this._expandedVisible || !slot?.item || slot.isDragging)
            return;

        const anchor = slot.activateBtn;
        if (!isActorAlive(anchor) || !anchor.visible || !anchor.mapped || !anchor.reactive)
            return;
        if (!(anchor.hover || anchor.has_key_focus?.()))
            return;

        const popover = this._ensurePreviewPopover();
        if (!isActorAlive(popover))
            return;

        this._tooltip?.hide();
        this._cancelQuickPreviewLoad();
        const item = slot.item;
        const classification = classifyShelfItemPreview(item);
        const formatted = formatPopoverTextPreview(item);

        const uiGroup = Main.layoutManager?.uiGroup;
        if (isActorAlive(uiGroup) && typeof uiGroup.set_child_above_sibling === 'function')
            uiGroup.set_child_above_sibling(popover, null);

        popover.remove_all_transitions();

        this._previewImage.set_style(null);
        this._previewImage.visible = false;

        this._previewTitle.text = formatted.title;
        this._previewTitle.visible = Boolean(formatted.title);

        this._previewBody.text = formatted.body;
        this._previewBody.visible = Boolean(formatted.body);

        this._previewFooter.text = formatted.footer;
        this._previewFooter.visible = Boolean(formatted.footer);

        this._positionPreviewPopover(slot.slotBox);
        this._previewActiveSlot = slot;

        const duration = this._resolveDuration(PREVIEW_FADE_MS);
        if (duration <= 0) {
            popover.opacity = 255;
            popover.visible = true;
        } else {
            popover.opacity = 0;
            popover.visible = true;
            popover.ease({
                opacity: 255,
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        if ((classification.kind === SHELF_PREVIEW_KINDS.IMAGE_CACHE ||
            classification.kind === SHELF_PREVIEW_KINDS.IMAGE_FILE) &&
            this._thumbnailService) {
            const token = ++this._previewRequestToken;
            const loadScope = this._tracker.createScope();
            this._previewLoadScope = loadScope;
            const cancellable = loadScope.createCancellable();
            const scale = getScaleFactor(anchor);
            const targetSize = Math.round(DEFAULT_POPOVER_PREVIEW_SIZE * scale);

            this._thumbnailService.loadThumbnail(item, {targetSize, cancellable})
                .then(result => {
                    if (this._destroyed || loadScope.disposed ||
                        this._previewRequestToken !== token ||
                        this._previewActiveSlot !== slot) {
                        return;
                    }
                    if (!result?.uri || !isActorAlive(this._previewImage) || !isActorAlive(this._previewPopover))
                        return;
                    const safeUrl = sanitizeCssUrl(result.uri);
                    if (!safeUrl)
                        return;

                    const displayW = Math.max(
                        Math.round(72 * scale),
                        Math.min(Math.round(DEFAULT_POPOVER_PREVIEW_SIZE * scale), result.width)
                    );
                    const displayH = Math.max(
                        Math.round(48 * scale),
                        Math.min(Math.round(DEFAULT_POPOVER_PREVIEW_SIZE * scale), result.height)
                    );
                    this._previewImage.set_size(displayW, displayH);
                    this._previewImage.set_style(`background-image: url('${safeUrl}');`);
                    this._previewImage.visible = true;

                    const enriched = formatPopoverTextPreview(item, {imageMeta: result});
                    if (isActorAlive(this._previewFooter) && enriched.footer) {
                        this._previewFooter.text = enriched.footer;
                        this._previewFooter.visible = true;
                    }
                    this._positionPreviewPopover(slot.slotBox);
                })
                .catch(() => {
                    // Keep title/footer fallback when image preview cannot load
                })
                .finally(() => {
                    if (this._previewLoadScope === loadScope)
                        this._previewLoadScope = null;
                    loadScope.dispose();
                });
        }
    }

    hideQuickPreview() {
        this._cancelQuickPreviewTimer();
        this._cancelQuickPreviewLoad();
        this._previewPendingSlot = null;
        this._previewActiveSlot = null;

        if (isActorAlive(this._previewPopover)) {
            this._previewPopover.remove_all_transitions();
            this._previewPopover.visible = false;
            this._previewPopover.opacity = 0;
        }
    }

    _disposePreviewPopover() {
        this.hideQuickPreview();
        const popover = this._previewPopover;
        this._previewPopover = null;
        this._previewImage = null;
        this._previewTitle = null;
        this._previewBody = null;
        this._previewFooter = null;
        if (popover && !isObjectDisposed(popover)) {
            try {
                popover.remove_all_transitions();
                popover.destroy();
            } catch {
                // Popover already destroyed
            }
        }
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        const statusExtra = isActorAlive(this._statusLabel) && this._statusLabel.visible
            ? SHELF_STATUS_FALLBACK_HEIGHT
            : 0;
        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.round((SHELF_SECTION_FALLBACK_HEIGHT + statusExtra) * scaleFactor),
            {forWidth}
        );
    }
}
