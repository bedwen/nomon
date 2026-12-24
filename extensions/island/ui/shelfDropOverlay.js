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
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    clampShelfSlotCount,
    computeDropShelfRect,
    DEFAULT_SHELF_SLOTS,
    isPointerInShelfDropZone,
    MAX_SHELF_SLOTS,
    parseDroppedPayloadText,
    resolveSlotIndexAtX,
    ShelfDragStateMachine,
} from '../logic/shelfDropLogic.js';
import {BoundedOutputStream} from './boundedOutputStream.js';
import {getScaleFactor, isActorAlive} from './viewUtils.js';

const DRAWER_ANIM_MS = 160;
const FALLBACK_STRIP_WIDTH = 360;
const FALLBACK_STRIP_HEIGHT = 48;
const FALLBACK_DRAWER_WIDTH = 360;
const FALLBACK_DRAWER_HEIGHT = 74;
const MAX_DND_TEXT_BYTES = 256 * 1024;
const MAX_DND_IMAGE_BYTES = 25 * 1024 * 1024;
const DND_TRANSFER_TIMEOUT_MS = 4000;
const PREFERRED_DND_MIMES = Object.freeze([
    'text/uri-list',
    'image/png',
    'image/jpeg',
    'text/plain;charset=utf-8',
    'text/plain',
]);
const textDecoder = new TextDecoder('utf-8');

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
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
    } = {}) {
        this._tracker = tracker;
        this._getAnchorRect = getAnchorRect;
        this._getMonitorRect = getMonitorRect;
        this._getRestingState = getRestingState;
        this._onDragActiveChanged = onDragActiveChanged;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;

        this._machine = new ShelfDragStateMachine();
        this._available = false;
        this._cancelledCurrentDrag = false;
        this._state = {
            available: false,
            slotCount: DEFAULT_SHELF_SLOTS,
            items: [],
        };
        this._themeClasses = [];
        this._xdndScope = null;
        this._keyScope = null;
        this._dropStrip = null;
        this._drawer = null;
        this._slotActors = [];
        this._lastDrawerRect = null;
        this._transferInFlight = false;
        this._activeTransferCancellable = null;
        this._activeTransferTimeoutId = 0;
        this._destroyed = false;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _isAlive() {
        return !this._destroyed;
    }

    _isSuppressed() {
        if (Main.overview?.visible)
            return true;
        const resting = this._getRestingState?.() ?? {};
        return Boolean(
            resting.inOverview ||
            resting.editMode ||
            resting.isExpanded ||
            resting.hiddenForFullscreen
        );
    }

    _canActivate() {
        return this._available &&
            this._isAlive() &&
            !this._cancelledCurrentDrag &&
            !this._isSuppressed();
    }

    setThemeState(themeState) {
        this._themeClasses = [];
        if (themeState?.isLight)
            this._themeClasses.push('nomon-island-light');
        if (themeState?.isHighContrast)
            this._themeClasses.push('nomon-island-high-contrast');

        if (isActorAlive(this._drawer)) {
            this._drawer.remove_style_class_name('nomon-island-light');
            this._drawer.remove_style_class_name('nomon-island-high-contrast');
            for (const cls of this._themeClasses)
                this._drawer.add_style_class_name(cls);
        }
    }

    updateShelfState(state) {
        if (!this._isAlive())
            return;

        const nextAvailable = Boolean(state?.available);
        const nextSlots = clampShelfSlotCount(state?.slotCount);
        this._state = {
            available: nextAvailable,
            slotCount: nextSlots,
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
            this._rebuildDrawerSlots();
            this._positionDrawer();
        }
    }

    syncAnchor() {
        if (!this._available || !this._isAlive())
            return;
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
        const timeoutId = this._activeTransferTimeoutId;
        this._activeTransferTimeoutId = 0;
        if (timeoutId) {
            try {
                GLib.Source.remove(timeoutId);
            } catch {
                // Source already removed
            }
        }

        const cancellable = this._activeTransferCancellable;
        this._activeTransferCancellable = null;
        this._transferInFlight = false;
        if (cancellable) {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            this._tracker.releaseCancellable(cancellable);
        }
    }

    _unmountOverlay() {
        this._cancelActiveTransfer();
        this._xdndScope?.dispose();
        this._xdndScope = null;
        this._keyScope?.dispose();
        this._keyScope = null;
        this._slotActors = [];
        this._lastDrawerRect = null;
        this._cancelledCurrentDrag = false;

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
        if (!this._canActivate())
            return;
        this._positionDropStrip();
        if (isActorAlive(this._dropStrip))
            this._dropStrip.visible = true;
    }

    _handleDragFinish() {
        if (!this._isAlive())
            return;
        this._cancelledCurrentDrag = false;
        if (isActorAlive(this._dropStrip))
            this._dropStrip.visible = false;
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

    _createDropDelegate(targetActor) {
        return {
            handleDragOver: (_source, _actor, x, y) => {
                if (!this._canActivate())
                    return DND.DragMotionResult.CONTINUE;
                const [stageX, stageY] = this._toStageCoords(targetActor, x, y);
                this._handlePointerMove(stageX, stageY);
                return DND.DragMotionResult.COPY_DROP;
            },
            acceptDrop: (source, _actor, x, y) => {
                if (!this._canActivate())
                    return false;
                const [stageX] = this._toStageCoords(targetActor, x, y);
                const slotIndex = this._resolveSlotIndex(stageX);
                const accepted = this._acceptDropPayload(source, slotIndex);
                this._endDrag('drop');
                return accepted;
            },
        };
    }

    _handlePointerMove(x, y) {
        if (!this._available || !this._isAlive() || this._cancelledCurrentDrag)
            return;

        if (this._isSuppressed()) {
            if (this._machine.active)
                this._endDrag('suppressed');
            return;
        }

        const anchor = this._getAnchorRect?.();
        const monitor = this._getMonitorRect?.();
        const inZone = isPointerInShelfDropZone(x, y, anchor, this._lastDrawerRect, {
            monitorY: monitor?.y ?? 0,
            marginX: Math.round(40 * getScaleFactor(this._drawer)),
            marginY: Math.round(28 * getScaleFactor(this._drawer)),
        });

        if (inZone) {
            if (!this._machine.active)
                this._beginDrag();
            const slotIdx = this._resolveSlotIndex(x);
            if (this._machine.setHoveredSlot(slotIdx))
                this._syncSlotHighlights();
        } else if (this._machine.active) {
            this._endDrag('leave');
        }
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

    _beginDrag() {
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

        this._onDragActiveChanged?.(true, result);
        this._rebuildDrawerSlots();
        this._positionDrawer();
        this._showDrawer();
        this._attachEscapeListener();
    }

    _endDrag(reason) {
        this._keyScope?.dispose();
        this._keyScope = null;

        if (reason === 'cancel')
            this._cancelledCurrentDrag = true;

        if ((reason === 'cancel' || reason === 'drop') && isActorAlive(this._dropStrip))
            this._dropStrip.visible = false;

        const result = this._machine.endDrag(reason);
        if (!result.changed)
            return;

        this._hideDrawer();
        this._onDragActiveChanged?.(false, result);
    }

    _attachEscapeListener() {
        this._keyScope?.dispose();
        this._keyScope = this._tracker.createScope();
        const stage = globalThis.global?.stage ?? null;
        if (stage && !isObjectDisposed(stage)) {
            this._keyScope.connect(stage, 'captured-event', (_s, event) => {
                if (!this._machine.active)
                    return Clutter.EVENT_PROPAGATE;
                if (event.type() === Clutter.EventType.KEY_PRESS &&
                    event.get_key_symbol() === Clutter.KEY_Escape) {
                    this._endDrag('cancel');
                    return Clutter.EVENT_PROPAGATE;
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

    _rebuildDrawerSlots() {
        if (!isActorAlive(this._drawer))
            return;
        this._drawer.destroy_all_children();
        this._slotActors = [];

        const count = clampShelfSlotCount(this._state.slotCount);
        const items = this._state.items;

        for (let i = 0; i < count; i++) {
            const item = items[i] ?? null;
            const slot = new St.BoxLayout({
                style_class: `nomon-island-shelf-drop-slot${item ? ' nomon-island-shelf-drop-slot-filled' : ''}`,
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.CENTER,
            });
            slot.add_child(new St.Icon({
                style_class: 'nomon-island-shelf-drop-slot-icon',
                icon_name: iconNameForDropSlot(item),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            const lbl = new St.Label({
                style_class: 'nomon-island-shelf-drop-slot-label',
                text: item ? (item.label || 'Item') : `Slot ${i + 1}`,
                x_align: Clutter.ActorAlign.CENTER,
            });
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            slot.add_child(lbl);

            this._drawer.add_child(slot);
            this._slotActors.push(slot);
        }
        this._syncSlotHighlights();
    }

    _syncSlotHighlights() {
        const hovered = this._machine.hoveredSlotIndex;
        for (let i = 0; i < this._slotActors.length; i++) {
            const actor = this._slotActors[i];
            if (!isActorAlive(actor))
                continue;
            if (i === hovered)
                actor.add_style_class_name('nomon-island-shelf-drop-slot-hover');
            else
                actor.remove_style_class_name('nomon-island-shelf-drop-slot-hover');
        }
    }

    _showDrawer() {
        if (!isActorAlive(this._drawer))
            return;
        const offsetY = Math.round(-6 * getScaleFactor(this._drawer));
        this._drawer.remove_all_transitions();
        this._drawer.visible = true;
        this._drawer.opacity = 0;
        this._drawer.scale_x = 0.94;
        this._drawer.scale_y = 0.94;
        this._drawer.translation_y = offsetY;
        this._drawer.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            translation_y: 0,
            duration: DRAWER_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hideDrawer() {
        if (!isActorAlive(this._drawer))
            return;
        const offsetY = Math.round(-6 * getScaleFactor(this._drawer));
        this._drawer.remove_all_transitions();
        this._drawer.ease({
            opacity: 0,
            scale_x: 0.94,
            scale_y: 0.94,
            translation_y: offsetY,
            duration: DRAWER_ANIM_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (isActorAlive(this._drawer) && !this._machine.active)
                    this._drawer.visible = false;
            },
        });
    }

    _readSelectionDndPayload(slotIndex) {
        if (!this._isAlive() || !this._available || this._transferInFlight)
            return false;

        const selection = globalThis.global?.display?.get_selection?.() ?? null;
        if (!selection ||
            typeof selection.get_mimetypes !== 'function' ||
            typeof selection.transfer_async !== 'function') {
            return false;
        }

        const selectionType = Meta.SelectionType?.SELECTION_DND;
        if (selectionType === undefined)
            return false;

        let availableMimes;
        try {
            availableMimes = selection.get_mimetypes(selectionType) ?? [];
        } catch {
            return false;
        }

        const chosenMime = PREFERRED_DND_MIMES.find(mime => availableMimes.includes(mime));
        if (!chosenMime)
            return false;

        const isImage = chosenMime === 'image/png' || chosenMime === 'image/jpeg';
        const maxBytes = isImage ? MAX_DND_IMAGE_BYTES : MAX_DND_TEXT_BYTES;
        const cancellable = this._tracker.createCancellable();
        const stream = new BoundedOutputStream(maxBytes, cancellable);
        this._transferInFlight = true;
        this._activeTransferCancellable = cancellable;

        let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DND_TRANSFER_TIMEOUT_MS, () => {
            if (this._activeTransferTimeoutId === timeoutId)
                this._activeTransferTimeoutId = 0;
            timeoutId = 0;
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            return GLib.SOURCE_REMOVE;
        });
        this._activeTransferTimeoutId = timeoutId;

        const cleanupTransfer = () => {
            const activeTimeout = timeoutId;
            timeoutId = 0;
            if (activeTimeout) {
                if (this._activeTransferTimeoutId === activeTimeout)
                    this._activeTransferTimeoutId = 0;
                try {
                    GLib.Source.remove(activeTimeout);
                } catch {
                    // Source already removed
                }
            }
            if (this._activeTransferCancellable === cancellable) {
                this._activeTransferCancellable = null;
                this._transferInFlight = false;
            }
            this._tracker.releaseCancellable(cancellable);
        };

        try {
            selection.transfer_async(selectionType, chosenMime, stream, cancellable, (sel, res) => {
                let rawBytes = null;
                try {
                    sel.transfer_finish(res);
                    if (!stream.exceeded)
                        rawBytes = stream.toUint8Array();
                } catch {
                    return;
                } finally {
                    try {
                        stream.close(null);
                    } catch {
                        // Stream already closed
                    }
                    cleanupTransfer();
                }

                if (!this._isAlive() || !this._available || stream.exceeded || !rawBytes || rawBytes.length === 0)
                    return;

                if (isImage) {
                    if (rawBytes.length > MAX_DND_IMAGE_BYTES)
                        return;
                    const base64Data = GLib.base64_encode(rawBytes);
                    const label = chosenMime === 'image/jpeg' ? 'Dropped image.jpg' : 'Dropped image.png';
                    this._onDropImageBase64?.(chosenMime, base64Data, label, slotIndex);
                    return;
                }

                if (rawBytes.length > MAX_DND_TEXT_BYTES)
                    return;
                const decodedText = textDecoder.decode(rawBytes);
                const parsed = parseDroppedPayloadText(decodedText, MAX_SHELF_SLOTS);
                if (parsed.kind === 'file') {
                    for (const uri of parsed.values)
                        this._onDropFileUri?.(uri, slotIndex);
                } else if (parsed.kind === 'text') {
                    this._onDropText?.(parsed.values[0], slotIndex);
                }
            });
            return true;
        } catch {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            try {
                stream.close(null);
            } catch {
                // Stream already closed
            }
            cleanupTransfer();
            return false;
        }
    }

    _acceptDropPayload(source, slotIndex) {
        if (source?._shelfItem) {
            source._droppedOnShelf = true;
            const item = source._shelfItem;
            const kind = item.kind ?? item.type;
            if (kind === 'file' && item.uri)
                return Boolean(this._onDropFileUri?.(item.uri, slotIndex));
            if (kind === 'text' && item.text)
                return Boolean(this._onDropText?.(item.text, slotIndex));
            if (kind === 'image')
                return true;
            return false;
        }

        if (typeof source?.uri === 'string' && source.uri)
            return Boolean(this._onDropFileUri?.(source.uri, slotIndex));

        if (typeof source?.text === 'string' && source.text.trim()) {
            const parsed = parseDroppedPayloadText(source.text, MAX_SHELF_SLOTS);
            if (parsed.kind === 'file') {
                let any = false;
                for (const uri of parsed.values)
                    any = Boolean(this._onDropFileUri?.(uri, slotIndex)) || any;
                return any;
            }
            if (parsed.kind === 'text')
                return Boolean(this._onDropText?.(parsed.values[0], slotIndex));
        }

        if (source?.imageBase64 && typeof source.imageBase64 === 'string') {
            return Boolean(this._onDropImageBase64?.(
                source.mimeType || 'image/png',
                source.imageBase64,
                source.label || 'Dropped image',
                slotIndex
            ));
        }

        return this._readSelectionDndPayload(slotIndex);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._available = false;
        this._cancelledCurrentDrag = false;
        this._machine.endDrag('destroy');
        this._unmountOverlay();
    }
}
