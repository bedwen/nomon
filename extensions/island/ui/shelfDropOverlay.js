/**
 * extensions/island/ui/shelfDropOverlay.js
 *
 * Wayland external and internal drag-and-drop coordinator + attached drop
 * shelf drawer for Nomon Island.
 *
 * - Strictly decoupled from extensions/shelf/ (zero cross-extension imports).
 * - Completely inert when shelf@nomon.local is not installed/enabled.
 * - Uses Main.xdndHandler + reactive addTopChrome drop strip (opacity: 255,
 *   background-color: transparent — never opacity: 0) with DND handleDragOver
 *   and acceptDrop.
 * - Animates exclusively with GPU-composited properties (opacity, scale_x,
 *   scale_y, translation_y) — never eases x, y, width, or height.
 * - Delegates Meta.Selection DND payload transfers to the injected
 *   DndTransferService (which streams via `new BoundedOutputStream(...)`,
 *   enforces `_transferInFlight` single-flight + timeout via ResourceTracker
 *   instead of raw `GLib.timeout_add(...)`, and parses text via
 *   `parseDroppedPayloadText(...)`).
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
    computeDropShelfRect,
    computeShelfSlotSignature,
    DEFAULT_SHELF_SLOTS,
    dispatchInternalDndSource,
    isPointerInShelfDropZone,
    MAX_SHELF_SLOTS,
    resolveSlotIndexAtX,
    ShelfDragStateMachine,
    ShelfExternalDropCoordinator,
} from '../logic/shelfDropLogic.js';
import {
    classifyShelfItemPreview,
    DEFAULT_SLOT_THUMB_SIZE,
    formatSlotTextPreview,
    SHELF_PREVIEW_KINDS,
} from '../logic/shelfPreviewLogic.js';
import {ISLAND_THEME_CLASSES} from '../logic/themeLogic.js';
import {getScaleFactor, isActorAlive} from './viewUtils.js';

const DRAWER_ANIM_MS = 160;
const FALLBACK_STRIP_WIDTH = 360;
const FALLBACK_STRIP_HEIGHT = 48;
const FALLBACK_DRAWER_WIDTH = 360;
const FALLBACK_DRAWER_HEIGHT = 74;

function iconNameForDropSlot(item) {
    if (!item)
        return 'list-add-symbolic';
    if (item.missing)
        return 'dialog-warning-symbolic';
    if (typeof item.iconName === 'string' && item.iconName.trim())
        return item.iconName.trim();
    return 'document-open-symbolic';
}

export class ShelfDropOverlay {
    constructor(tracker, {
        getAnchorRect = () => null,
        getMonitorRect = () => Main.layoutManager?.primaryMonitor ?? null,
        getRestingState = () => ({
            isMicroCapsule: false,
            isExpanded: false,
            editMode: false,
            hiddenForFullscreen: false,
            inOverview: false,
        }),
        onDragActiveChanged = null,
        onActivateItem = null,
        onMoveItem = null,
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
        expandedTarget = null,
        thumbnailService = null,
        readSelectionDndPayload = null,
        prefetchSelectionDndPayload = null,
        cancelActiveTransfer = null,
        getDuration = null,
        getPointerModifiers = () => {
            const pointer = typeof globalThis.global?.get_pointer === 'function'
                ? globalThis.global.get_pointer()
                : null;
            return Array.isArray(pointer) && pointer.length >= 3 && Number.isFinite(pointer[2])
                ? pointer[2]
                : 0;
        },
    } = {}) {
        this._tracker = tracker;
        this._getAnchorRect = getAnchorRect;
        this._getMonitorRect = getMonitorRect;
        this._getRestingState = getRestingState;
        this._onDragActiveChanged = onDragActiveChanged;
        this._onActivateItem = onActivateItem;
        this._onMoveItem = onMoveItem;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;
        this._expandedTarget = expandedTarget;
        this._thumbnailService = thumbnailService;
        this._readSelectionDndPayloadFn = readSelectionDndPayload;
        this._prefetchSelectionDndPayloadFn = prefetchSelectionDndPayload;
        this._cancelActiveTransferFn = cancelActiveTransfer;
        this._getDuration = typeof getDuration === 'function' ? getDuration : null;
        this._drawerAnimGeneration = 0;
        this._getPointerModifiers = getPointerModifiers;

        this._machine = new ShelfDragStateMachine();
        this._available = false;
        this._dropCoordinator = new ShelfExternalDropCoordinator({
            machine: this._machine,
            isAvailable: () => this._isAlive() && this._available,
            prefetchPayload: this._prefetchSelectionDndPayloadFn,
            cancelTransfer: () => this._cancelActiveTransfer(),
            onDropFileUri: this._onDropFileUri,
            onDropText: this._onDropText,
            onDropImageBase64: this._onDropImageBase64,
            getPointerModifiers: this._getPointerModifiers,
            primaryButtonMask: Clutter.ModifierType.BUTTON1_MASK,
        });
        this._state = {
            available: false,
            slotCount: DEFAULT_SHELF_SLOTS,
            overflowPolicy: 'fifo',
            items: [],
        };
        this._isInternalDragOver = false;
        this._themeClasses = [];
        this._xdndScope = null;
        this._keyScope = null;
        this._dropStrip = null;
        this._drawer = null;
        this._slotPool = [];
        this._slotActors = [];
        this._renderedSlotCount = 0;
        this._drawerSlotScope = null;
        this._lastDrawerRect = null;
        this._pinnedOpen = false;
        this._usingExpandedTarget = false;
        this._destroyed = false;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _isAlive() {
        return !this._destroyed;
    }

    _isExpandedMode() {
        const resting = this._getRestingState?.() ?? {};
        return Boolean(resting.isExpanded);
    }

    _isSuppressed() {
        if (Main.overview?.visible)
            return true;
        const resting = this._getRestingState?.() ?? {};
        return Boolean(
            resting.inOverview ||
            resting.editMode ||
            resting.hiddenForFullscreen
        );
    }

    get isPinnedOpen() {
        return this._pinnedOpen;
    }

    toggle() {
        if (!this._available || !this._isAlive())
            return false;
        if (this._pinnedOpen) {
            this.close();
            return true;
        }
        if (this._isSuppressed() || this._isExpandedMode())
            return false;

        this._pinnedOpen = true;
        this._usingExpandedTarget = false;
        const resting = this._getRestingState?.() ?? {};
        const result = this._machine.beginDrag({
            wasMicroCapsule: Boolean(resting.isMicroCapsule),
            wasExpanded: false,
            wasHiddenForFullscreen: Boolean(resting.hiddenForFullscreen),
            slotCount: this._state.slotCount,
        });
        if (!result.changed && !this._machine.active) {
            this._pinnedOpen = false;
            return false;
        }

        this._onDragActiveChanged?.(true, result);
        this._syncDrawerSlots();
        this._positionDrawer();
        this._showDrawer();
        this._attachEscapeListener();
        return true;
    }

    close() {
        if (!this._pinnedOpen && !this._machine.active)
            return;
        this._pinnedOpen = false;
        this._endDrag('cancel');
        this._dropCoordinator.resetCancelledFlag();
    }

    _canActivate() {
        return this._available &&
            this._isAlive() &&
            !this._dropCoordinator.cancelledCurrentDrag &&
            !this._isSuppressed();
    }

    setThemeState(themeState) {
        this._themeClasses = [];
        if (themeState?.isLight)
            this._themeClasses.push(ISLAND_THEME_CLASSES.LIGHT);
        if (themeState?.isHighContrast)
            this._themeClasses.push(ISLAND_THEME_CLASSES.HIGH_CONTRAST);

        if (isActorAlive(this._drawer)) {
            this._drawer.remove_style_class_name(ISLAND_THEME_CLASSES.LIGHT);
            this._drawer.remove_style_class_name(ISLAND_THEME_CLASSES.HIGH_CONTRAST);
            for (const cls of this._themeClasses)
                this._drawer.add_style_class_name(cls);
        }
    }

    updateShelfState(state) {
        if (!this._isAlive())
            return;

        const prevSlots = this._state.slotCount;
        const nextAvailable = Boolean(state?.available);
        const nextSlots = clampShelfSlotCount(state?.slotCount);
        this._state = {
            available: nextAvailable,
            slotCount: nextSlots,
            overflowPolicy: state?.overflowPolicy === 'reject' ? 'reject' : 'fifo',
            items: Array.isArray(state?.items) ? state.items : [],
        };
        this._machine.setSlotCount(nextSlots);

        if (nextAvailable && !this._available) {
            this._available = true;
            this._mountOverlay();
        } else if (!nextAvailable && this._available) {
            this._available = false;
            this._endDrag('unavailable');
            this._unmountOverlay();
        } else if (this._available && this._machine.active) {
            if (this._pinnedOpen && (this._isExpandedMode() || this._isSuppressed())) {
                this.close();
                return;
            }
            const slotCountChanged = nextSlots !== prevSlots || this._renderedSlotCount !== nextSlots;
            this._syncDrawerSlots();
            if (slotCountChanged || !this._lastDrawerRect)
                this._positionDrawer();
        }
    }

    syncAnchor() {
        if (!this._available || !this._isAlive())
            return;
        if (this._pinnedOpen && (this._isExpandedMode() || this._isSuppressed())) {
            this.close();
            return;
        }
        this._positionDropStrip();
        if (this._machine.active)
            this._positionDrawer();
    }

    _mountOverlay() {
        if (!this._isAlive() || this._dropStrip)
            return;

        // Reactive transparent drop strip over the pill corridor (opacity: 255, never 0)
        this._dropStrip = new St.Widget({
            style_class: 'nomon-island-shelf-drop-strip',
            reactive: true,
            opacity: 255,
            width: FALLBACK_STRIP_WIDTH,
            height: FALLBACK_STRIP_HEIGHT,
            visible: false,
        });
        this._dropStrip._delegate = this._createDropDelegate(this._dropStrip);

        // Attached drop-shelf drawer revealed beneath the compact pill during drag
        this._drawer = new St.BoxLayout({
            style_class: 'nomon-island-shelf-drop-drawer',
            reactive: true,
            width: FALLBACK_DRAWER_WIDTH,
            height: FALLBACK_DRAWER_HEIGHT,
            visible: false,
            opacity: 0,
        });
        this._drawer.set_pivot_point(0.5, 0.0);
        for (const cls of this._themeClasses)
            this._drawer.add_style_class_name(cls);
        this._drawer._delegate = this._createDropDelegate(this._drawer);
        this._initDrawerSlotPool();

        if (!isObjectDisposed(Main.layoutManager?.uiGroup)) {
            Main.layoutManager.addTopChrome(this._dropStrip, {
                affectsStruts: false,
                trackFullscreen: false,
            });
            Main.layoutManager.addTopChrome(this._drawer, {
                affectsStruts: false,
                trackFullscreen: false,
            });
        }

        this._positionDropStrip();
        this._attachXdndListeners();
    }

    _cancelActiveTransfer() {
        this._cancelActiveTransferFn?.();
    }

    _unmountOverlay() {
        this._dropCoordinator.reset();
        this._xdndScope?.dispose();
        this._xdndScope = null;
        this._keyScope?.dispose();
        this._keyScope = null;
        for (const slot of this._slotPool) {
            this._cancelDrawerSlotThumbnail(slot);
            slot.item = null;
            slot.signature = null;
        }
        this._drawerSlotScope?.dispose();
        this._drawerSlotScope = null;
        this._slotPool = [];
        this._slotActors = [];
        this._renderedSlotCount = 0;
        this._lastDrawerRect = null;
        this._pinnedOpen = false;
        this._usingExpandedTarget = false;

        for (const actor of [this._dropStrip, this._drawer]) {
            if (!actor)
                continue;
            actor._delegate = null;
            if (!isObjectDisposed(actor)) {
                try { actor.remove_all_transitions(); } catch { /* already gone */ }
                if (!isObjectDisposed(Main.layoutManager?.uiGroup) && actor.get_parent?.()) {
                    try { Main.layoutManager.removeChrome(actor); } catch { /* already removed */ }
                }
                if (!isObjectDisposed(actor))
                    try { actor.destroy(); } catch { /* already destroyed */ }
            }
        }
        this._dropStrip = null;
        this._drawer = null;
    }

    _handleDragStart() {
        this._dropCoordinator.onDragStart();
        if (!this._canActivate())
            return;
        this._positionDropStrip();
        if (isActorAlive(this._dropStrip))
            this._dropStrip.visible = true;
    }

    _handleDragFinish() {
        if (!this._isAlive())
            return;
        if (isActorAlive(this._dropStrip))
            this._dropStrip.visible = false;

        const outcome = this._dropCoordinator.handleExternalDragFinish();
        if (this._pinnedOpen) {
            this._machine.setHoveredSlot(-1);
            this._syncSlotHighlights();
            this._dropCoordinator.resetForNextDrop();
            return;
        }
        if (outcome.action === 'drop') {
            this._endDrag('drop');
            return;
        }
        if (outcome.action === 'cancel') {
            this._endDrag('cancel');
            this._dropCoordinator.resetCancelledFlag();
            return;
        }
        if (outcome.action === 'leave')
            this._endDrag('leave');
    }

    _attachXdndListeners() {
        this._xdndScope?.dispose();
        this._xdndScope = this._tracker.createScope();

        const xdnd = Main.xdndHandler;
        if (xdnd && typeof xdnd.connect === 'function') {
            this._xdndScope.connect(xdnd, 'drag-begin', () => {
                this._handleDragStart();
            });
            this._xdndScope.connect(xdnd, 'drag-end', () => {
                this._handleDragFinish();
            });
        }

        const metaDnd = globalThis.global?.backend?.get_dnd?.() ?? null;
        if (metaDnd && typeof metaDnd.connect === 'function') {
            this._xdndScope.connect(metaDnd, 'dnd-enter', () => {
                this._handleDragStart();
            });
            this._xdndScope.connect(metaDnd, 'dnd-position-change', (_dnd, x, y) => {
                this._handlePointerMove(x, y);
            });
            this._xdndScope.connect(metaDnd, 'dnd-leave', () => {
                this._handleDragFinish();
            });
        }
    }

    _toStageCoords(targetActor, localX, localY) {
        if (isActorAlive(targetActor) &&
            typeof targetActor.get_transformed_position === 'function' &&
            Number.isFinite(localX) &&
            Number.isFinite(localY)) {
            const [posX, posY] = targetActor.get_transformed_position();
            if (Number.isFinite(posX) && Number.isFinite(posY))
                return [posX + localX, posY + localY];
        }

        const pointer = typeof globalThis.global?.get_pointer === 'function'
            ? globalThis.global.get_pointer()
            : null;
        if (Array.isArray(pointer) && pointer.length >= 2 &&
            Number.isFinite(pointer[0]) && Number.isFinite(pointer[1])) {
            return [pointer[0], pointer[1]];
        }

        return [localX, localY];
    }

    _canAcceptDrop(source = null) {
        return canAcceptShelfDrop(this._state, {
            isInternalMove: Boolean(source?._shelfItem),
        });
    }

    _createDropDelegate(targetActor) {
        return {
            handleDragOver: (source, _actor, x, y) => {
                if (!this._canActivate())
                    return DND.DragMotionResult.CONTINUE;
                this._isInternalDragOver = Boolean(source?._shelfItem);
                const [stageX, stageY] = this._toStageCoords(targetActor, x, y);
                this._handlePointerMove(stageX, stageY);
                if (!this._canAcceptDrop(source))
                    return DND.DragMotionResult.NO_DROP;
                return DND.DragMotionResult.COPY_DROP;
            },
            acceptDrop: (source, _actor, x, y) => {
                if (!this._canActivate())
                    return false;
                this._dropCoordinator.prepareInternalAcceptDrop();
                const [stageX] = this._toStageCoords(targetActor, x, y);
                const slotIndex = this._resolveSlotIndex(stageX);
                const accepted = this._acceptDropPayload(source, slotIndex);
                this._endDrag('drop');
                return accepted;
            },
        };
    }

    _handlePointerMove(x, y) {
        if (!this._available || !this._isAlive() || this._dropCoordinator.cancelledCurrentDrag)
            return;

        if (this._isSuppressed()) {
            if (this._machine.active) {
                this._pinnedOpen = false;
                this._endDrag('suppressed');
            }
            return;
        }

        const isExpanded = this._isExpandedMode();
        const expandedRect = isExpanded ? (this._expandedTarget?.getDropRect?.() ?? null) : null;
        if (isExpanded && expandedRect) {
            const sf = getScaleFactor(this._drawer);
            const inExpanded = isPointerInShelfDropZone(x, y, null, expandedRect, {
                monitorY: this._getMonitorRect?.()?.y ?? 0,
                marginX: Math.round(28 * sf),
                marginY: Math.round(24 * sf),
            });
            if (inExpanded) {
                if (!this._machine.active)
                    this._beginDrag({useExpanded: true});
                const slotIdx = this._resolveExpandedSlotIndex(x, expandedRect);
                if (this._machine.setHoveredSlot(slotIdx))
                    this._expandedTarget?.setHoveredSlot?.(slotIdx);
            } else if (this._machine.active && this._usingExpandedTarget) {
                this._endDrag('leave');
            }
            return;
        }

        if (this._usingExpandedTarget && this._machine.active)
            this._endDrag('leave');

        const anchor = this._getAnchorRect?.();
        const monitor = this._getMonitorRect?.();
        const inZone = isPointerInShelfDropZone(x, y, anchor, this._lastDrawerRect, {
            monitorY: monitor?.y ?? 0,
            marginX: Math.round(40 * getScaleFactor(this._drawer)),
            marginY: Math.round(28 * getScaleFactor(this._drawer)),
        });

        if (inZone) {
            if (!this._machine.active)
                this._beginDrag({useExpanded: false});
            else if (this._pinnedOpen)
                this._dropCoordinator.startPrefetch();
            const slotIdx = this._resolveSlotIndex(x);
            if (this._machine.setHoveredSlot(slotIdx))
                this._syncSlotHighlights();
        } else if (this._machine.active && !this._pinnedOpen) {
            this._endDrag('leave');
        } else if (this._pinnedOpen && this._machine.setHoveredSlot(-1)) {
            this._syncSlotHighlights();
        }
    }

    _resolveExpandedSlotIndex(pointerX, expandedRect) {
        if (typeof this._expandedTarget?.resolveSlotAtX === 'function')
            return this._expandedTarget.resolveSlotAtX(pointerX);
        if (!expandedRect)
            return -1;
        return resolveSlotIndexAtX(
            pointerX,
            expandedRect.x,
            expandedRect.width,
            this._state.slotCount
        );
    }

    _resolveSlotIndex(pointerX) {
        if (!this._lastDrawerRect)
            return -1;
        return resolveSlotIndexAtX(
            pointerX,
            this._lastDrawerRect.x,
            this._lastDrawerRect.width,
            this._state.slotCount
        );
    }

    _beginDrag({useExpanded = false} = {}) {
        if (!this._canActivate())
            return;

        const resting = this._getRestingState?.() ?? {};
        const result = this._machine.beginDrag({
            wasMicroCapsule: Boolean(resting.isMicroCapsule),
            wasExpanded: Boolean(resting.isExpanded),
            wasHiddenForFullscreen: Boolean(resting.hiddenForFullscreen),
            slotCount: this._state.slotCount,
        });
        if (!result.changed)
            return;

        this._usingExpandedTarget = Boolean(useExpanded);
        if (this._usingExpandedTarget) {
            this._expandedTarget?.setHoveredSlot?.(-1);
        } else {
            this._onDragActiveChanged?.(true, result);
            this._syncDrawerSlots();
            this._positionDrawer();
            this._showDrawer();
            this._attachEscapeListener();
        }
        this._dropCoordinator.startPrefetch();
    }

    _endDrag(reason) {
        this._keyScope?.dispose();
        this._keyScope = null;

        this._dropCoordinator.onEndDrag(reason);

        const wasExpandedTarget = this._usingExpandedTarget;
        this._usingExpandedTarget = false;
        this._isInternalDragOver = false;
        this._pinnedOpen = false;

        if (wasExpandedTarget)
            this._expandedTarget?.setHoveredSlot?.(-1);

        if ((reason === 'cancel' || reason === 'drop') && isActorAlive(this._dropStrip))
            this._dropStrip.visible = false;

        const result = this._machine.endDrag(reason);
        if (!result.changed)
            return;

        if (!wasExpandedTarget) {
            this._hideDrawer();
            this._onDragActiveChanged?.(false, result);
        }
    }

    _attachEscapeListener() {
        this._keyScope?.dispose();
        this._keyScope = this._tracker.createScope();
        const stage = globalThis.global?.stage ?? null;
        if (stage && !isObjectDisposed(stage)) {
            this._keyScope.connect(stage, 'captured-event', (_s, event) => {
                if (!this._machine.active)
                    return Clutter.EVENT_PROPAGATE;
                const type = event.type();
                if (type === Clutter.EventType.KEY_PRESS &&
                    event.get_key_symbol() === Clutter.KEY_Escape) {
                    this._endDrag('cancel');
                    return Clutter.EVENT_PROPAGATE;
                }
                if (this._pinnedOpen && type === Clutter.EventType.BUTTON_PRESS) {
                    const [px, py] = event.get_coords?.() ?? [NaN, NaN];
                    const rect = this._lastDrawerRect;
                    const insideDrawer = rect &&
                        Number.isFinite(px) &&
                        Number.isFinite(py) &&
                        px >= rect.x &&
                        px <= rect.x + rect.width &&
                        py >= rect.y &&
                        py <= rect.y + rect.height;
                    if (!insideDrawer) {
                        this._endDrag('cancel');
                        this._dropCoordinator.resetCancelledFlag();
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
    }

    _positionDropStrip() {
        if (!isActorAlive(this._dropStrip))
            return;
        const anchor = this._getAnchorRect?.();
        const monitor = this._getMonitorRect?.();
        const sf = getScaleFactor(this._dropStrip);
        const padX = Math.round(32 * sf);
        const padBottom = Math.round(16 * sf);

        if (anchor && anchor.width > 0 && anchor.height > 0) {
            const topY = monitor ? Math.min(monitor.y, anchor.y) : anchor.y;
            this._dropStrip.set_position(Math.round(anchor.x - padX), Math.round(topY));
            this._dropStrip.set_size(
                Math.round(anchor.width + padX * 2),
                Math.round((anchor.y - topY) + anchor.height + padBottom)
            );
        } else if (monitor) {
            const width = Math.round(FALLBACK_STRIP_WIDTH * sf);
            this._dropStrip.set_position(
                Math.round(monitor.x + (monitor.width - width) / 2),
                Math.round(monitor.y)
            );
            this._dropStrip.set_size(width, Math.round(FALLBACK_STRIP_HEIGHT * sf));
        }
    }

    _positionDrawer() {
        if (!isActorAlive(this._drawer))
            return;
        const anchor = this._getAnchorRect?.();
        const monitor = this._getMonitorRect?.();
        const sf = getScaleFactor(this._drawer);
        const rect = computeDropShelfRect(anchor, monitor, this._state.slotCount, sf);
        this._lastDrawerRect = rect;
        this._drawer.set_position(rect.x, rect.y);
        this._drawer.set_size(rect.width, rect.height);
    }

    _initDrawerSlotPool() {
        if (!isActorAlive(this._drawer))
            return;
        this._drawerSlotScope?.dispose();
        this._drawerSlotScope = this._tracker.createScope();
        this._slotPool = [];
        this._slotActors = [];
        this._renderedSlotCount = 0;

        for (let i = 0; i < MAX_SHELF_SLOTS; i++) {
            const slot = {
                index: i,
                item: null,
                signature: null,
                button: null,
                thumbBox: null,
                textPreview: null,
                icon: null,
                label: null,
                thumbScope: null,
                thumbRequestToken: 0,
            };

            const slotContent = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const thumbBox = new St.Bin({
                style_class: 'nomon-island-shelf-slot-thumb nomon-island-shelf-drop-slot-thumb',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            slotContent.add_child(thumbBox);

            const textPreview = new St.Label({
                style_class: 'nomon-island-shelf-slot-text-preview nomon-island-shelf-drop-slot-text-preview',
                text: '',
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            textPreview.clutter_text.line_wrap = true;
            textPreview.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            textPreview.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            slotContent.add_child(textPreview);

            const icon = new St.Icon({
                style_class: 'nomon-island-shelf-drop-slot-icon',
                icon_name: 'list-add-symbolic',
                x_align: Clutter.ActorAlign.CENTER,
            });
            slotContent.add_child(icon);
            const label = new St.Label({
                style_class: 'nomon-island-shelf-drop-slot-label',
                text: `Slot ${i + 1}`,
                x_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            slotContent.add_child(label);

            const button = new St.Button({
                style_class: 'nomon-island-shelf-drop-slot',
                accessible_name: `Slot ${i + 1}`,
                reactive: false,
                can_focus: false,
                x_expand: true,
                y_expand: true,
                visible: false,
                child: slotContent,
            });
            this._drawerSlotScope.connect(button, 'clicked', () => {
                const currentItem = slot.item;
                if (!currentItem || !this._onActivateItem)
                    return;
                this._onActivateItem(currentItem.id, currentItem);
                if (this._pinnedOpen && (currentItem.kind === 'file' || currentItem.type === 'file') && !currentItem.missing)
                    this.close();
            });

            slot.button = button;
            slot.thumbBox = thumbBox;
            slot.textPreview = textPreview;
            slot.icon = icon;
            slot.label = label;
            this._slotPool.push(slot);
            this._drawer.add_child(button);
        }
    }

    _syncDrawerSlots() {
        if (!isActorAlive(this._drawer))
            return false;
        if (this._slotPool.length === 0)
            this._initDrawerSlotPool();

        const count = clampShelfSlotCount(this._state.slotCount);
        const items = this._state.items;
        const visibleActors = [];
        let changed = this._renderedSlotCount !== count;

        for (let i = 0; i < this._slotPool.length; i++) {
            const slot = this._slotPool[i];
            if (i >= count) {
                this._cancelDrawerSlotThumbnail(slot);
                if (isActorAlive(slot.button))
                    slot.button.visible = false;
                if (slot.item !== null || slot.signature !== null) {
                    slot.item = null;
                    slot.signature = null;
                    changed = true;
                }
                continue;
            }

            if (isActorAlive(slot.button))
                slot.button.visible = true;
            visibleActors.push(slot.button);

            const item = items[i] ?? null;
            const nextSig = computeShelfSlotSignature(item, i);
            if (slot.signature !== nextSig) {
                this._patchDrawerSlot(slot, item, nextSig);
                changed = true;
            }
        }

        this._slotActors = visibleActors;
        this._renderedSlotCount = count;
        this._syncSlotHighlights();
        return changed;
    }

    _cancelDrawerSlotThumbnail(slot) {
        if (!slot)
            return;
        slot.thumbRequestToken += 1;
        if (slot.thumbScope) {
            slot.thumbScope.dispose();
            slot.thumbScope = null;
        }
    }

    _patchDrawerSlot(slot, item, signature) {
        this._cancelDrawerSlotThumbnail(slot);
        slot.item = item;
        slot.signature = signature;
        if (!isActorAlive(slot.button))
            return;

        slot.button.remove_style_class_name('nomon-island-shelf-slot-has-thumb');
        slot.button.remove_style_class_name('nomon-island-shelf-slot-has-text');
        if (isActorAlive(slot.thumbBox)) {
            slot.thumbBox.set_style(null);
            slot.thumbBox.visible = false;
        }
        if (isActorAlive(slot.textPreview)) {
            slot.textPreview.text = '';
            slot.textPreview.visible = false;
        }

        const nextIcon = iconNameForDropSlot(item);
        if (slot.icon.icon_name !== nextIcon)
            slot.icon.icon_name = nextIcon;

        if (!item) {
            slot.button.remove_style_class_name('nomon-island-shelf-drop-slot-filled');
            slot.button.remove_style_class_name('nomon-island-shelf-slot-missing');
            slot.button.remove_style_class_name('nomon-island-shelf-slot-pinned');
            slot.button.reactive = false;
            slot.button.can_focus = false;
            const emptyText = `Slot ${slot.index + 1}`;
            slot.button.accessible_name = emptyText;
            slot.icon.visible = true;
            slot.label.visible = true;
            if (slot.label.text !== emptyText)
                slot.label.text = emptyText;
            return;
        }

        const itemLabel = item.label || item.preview || 'Item';
        slot.button.add_style_class_name('nomon-island-shelf-drop-slot-filled');
        if (item.missing)
            slot.button.add_style_class_name('nomon-island-shelf-slot-missing');
        else
            slot.button.remove_style_class_name('nomon-island-shelf-slot-missing');
        if (item.pinned)
            slot.button.add_style_class_name('nomon-island-shelf-slot-pinned');
        else
            slot.button.remove_style_class_name('nomon-island-shelf-slot-pinned');

        const canActivate = Boolean(this._onActivateItem);
        slot.button.reactive = canActivate;
        slot.button.can_focus = canActivate;
        slot.button.accessible_name = item.missing
            ? `Missing file: ${itemLabel}`
            : `Use shelf item: ${itemLabel}`;

        const classification = classifyShelfItemPreview(item);
        if (classification.kind === SHELF_PREVIEW_KINDS.TEXT) {
            const formatted = formatSlotTextPreview(item, {
                maxLines: 2,
                maxCharsPerLine: 14,
                maxTotalChars: 30,
            });
            slot.button.add_style_class_name('nomon-island-shelf-slot-has-text');
            slot.icon.visible = false;
            slot.textPreview.text = formatted.text || itemLabel;
            slot.textPreview.visible = true;
            slot.label.visible = false;
            return;
        }

        slot.icon.visible = true;
        slot.label.visible = true;
        if (slot.label.text !== itemLabel)
            slot.label.text = itemLabel;

        if ((classification.kind === SHELF_PREVIEW_KINDS.IMAGE_CACHE ||
            classification.kind === SHELF_PREVIEW_KINDS.IMAGE_FILE) &&
            this._thumbnailService &&
            this._drawerSlotScope) {
            this._loadDrawerSlotThumbnail(slot, item);
        }
    }

    _loadDrawerSlotThumbnail(slot, item) {
        const token = ++slot.thumbRequestToken;
        const thumbScope = this._drawerSlotScope.createScope();
        slot.thumbScope = thumbScope;
        const cancellable = thumbScope.createCancellable();
        const scale = getScaleFactor(slot.button);
        const targetSize = Math.round(DEFAULT_SLOT_THUMB_SIZE * scale);

        this._thumbnailService.loadThumbnail(item, {targetSize, cancellable})
            .then(result => {
                if (this._destroyed || thumbScope.disposed || slot.thumbRequestToken !== token)
                    return;
                if (!result?.uri || !isActorAlive(slot.thumbBox) || !isActorAlive(slot.button))
                    return;
                const safeUrl = sanitizeCssUrl(result.uri);
                if (!safeUrl)
                    return;
                slot.thumbBox.set_style(`background-image: url('${safeUrl}');`);
                slot.thumbBox.visible = true;
                if (isActorAlive(slot.icon))
                    slot.icon.visible = false;
                slot.button.add_style_class_name('nomon-island-shelf-slot-has-thumb');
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

    _syncSlotHighlights() {
        const hovered = this._machine.hoveredSlotIndex;
        const canAccept = canAcceptShelfDrop(this._state, {
            isInternalMove: this._isInternalDragOver,
        });
        for (let i = 0; i < this._slotActors.length; i++) {
            const actor = this._slotActors[i];
            if (!isActorAlive(actor))
                continue;
            if (i === hovered && canAccept) {
                actor.add_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-rejected');
            } else if (i === hovered && !canAccept) {
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.add_style_class_name('nomon-island-shelf-drop-slot-rejected');
            } else {
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-rejected');
            }
        }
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

    _showDrawer() {
        if (!isActorAlive(this._drawer))
            return;
        this._drawerAnimGeneration += 1;
        const wasVisibleWithOpacity = Boolean(this._drawer.visible) &&
            typeof this._drawer.opacity === 'number' &&
            this._drawer.opacity > 0;
        const offsetY = Math.round(-6 * getScaleFactor(this._drawer));
        const duration = this._resolveDuration(DRAWER_ANIM_MS);
        this._drawer.remove_all_transitions();
        this._drawer.visible = true;
        if (duration <= 0) {
            this._drawer.opacity = 255;
            this._drawer.scale_x = 1.0;
            this._drawer.scale_y = 1.0;
            this._drawer.translation_y = 0;
            return;
        }
        if (!wasVisibleWithOpacity) {
            this._drawer.opacity = 0;
            this._drawer.scale_x = 0.94;
            this._drawer.scale_y = 0.94;
            this._drawer.translation_y = offsetY;
        }
        this._drawer.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            translation_y: 0,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hideDrawer() {
        if (!isActorAlive(this._drawer))
            return;
        const gen = ++this._drawerAnimGeneration;
        const offsetY = Math.round(-6 * getScaleFactor(this._drawer));
        const duration = this._resolveDuration(DRAWER_ANIM_MS);
        this._drawer.remove_all_transitions();
        if (duration <= 0) {
            this._drawer.opacity = 0;
            this._drawer.scale_x = 0.94;
            this._drawer.scale_y = 0.94;
            this._drawer.translation_y = offsetY;
            this._drawer.visible = false;
            return;
        }
        this._drawer.ease({
            opacity: 0,
            scale_x: 0.94,
            scale_y: 0.94,
            translation_y: offsetY,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (isActorAlive(this._drawer) &&
                    this._drawerAnimGeneration === gen &&
                    !this._machine.active)
                    this._drawer.visible = false;
            },
        });
    }

    _readSelectionDndPayload(slotIndex) {
        if (!this._isAlive() || !this._available || typeof this._readSelectionDndPayloadFn !== 'function')
            return false;

        return Boolean(this._readSelectionDndPayloadFn(slotIndex, {
            isAvailable: () => this._isAlive() && this._available,
            onDropFileUri: this._onDropFileUri,
            onDropText: this._onDropText,
            onDropImageBase64: this._onDropImageBase64,
        }));
    }

    _acceptDropPayload(source, slotIndex) {
        const internal = dispatchInternalDndSource(source, slotIndex, {
            onMoveItem: this._onMoveItem,
            onDropFileUri: this._onDropFileUri,
            onDropText: this._onDropText,
            onDropImageBase64: this._onDropImageBase64,
        });
        if (internal.handled)
            return internal.accepted;

        return this._readSelectionDndPayload(slotIndex);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._available = false;
        this._dropCoordinator.onEndDrag('destroy');
        this._machine.endDrag('destroy');
        this._unmountOverlay();
    }
}
