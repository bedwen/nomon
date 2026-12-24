/**
 * extensions/island/ui/shelfSectionView.js
 *
 * Compact single-row Nomon Shelf strip rendered at the bottom of the expanded
 * Nomon Island card ONLY when Shelf is available and holds at least one item.
 * Completely hidden (0 height / 0 space) when empty or when shelf@nomon.local
 * is not installed/active.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    clampShelfSlotCount,
    DEFAULT_SHELF_SLOTS,
    shouldRemoveItemOnDragOut,
    shouldShowExpandedShelf,
} from '../logic/shelfDropLogic.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

const SHELF_SECTION_FALLBACK_HEIGHT = 86;

function iconNameForItem(item) {
    if (item?.missing)
        return 'dialog-warning-symbolic';
    if (typeof item?.iconName === 'string' && item.iconName.trim())
        return item.iconName.trim();
    if (item?.type === 'file' || item?.kind === 'file')
        return 'text-x-generic-symbolic';
    if (item?.type === 'image' || item?.kind === 'image')
        return 'image-x-generic-symbolic';
    if (item?.isLink)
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
        this._slotsScope = null;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-section nomon-island-shelf-section',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._slotsScope?.dispose();
            this._slotsScope = null;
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
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._clearBtn, 'clicked', () => {
            this._onClear?.();
        });
        this._tooltip?.attach(this._clearBtn);
        header.add_child(this._clearBtn);

        this.actor.add_child(header);

        this._slotsScroll = new St.ScrollView({
            style_class: 'nomon-island-shelf-scroll',
            x_expand: true,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
        });
        this._tracker.connect(this._slotsScroll, 'scroll-event', (_actor, event) => {
            const hadj = this._slotsScroll?.hadjustment;
            if (!hadj)
                return Clutter.EVENT_PROPAGATE;
            const dir = event.get_scroll_direction?.();
            let delta = 0;
            if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
                delta = -48;
            } else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
                delta = 48;
            } else if (dir === Clutter.ScrollDirection.SMOOTH) {
                const [dx, dy] = event.get_scroll_delta?.() ?? [0, 0];
                const primary = Math.abs(dx) > Math.abs(dy) ? dx : dy;
                delta = primary * 48;
            }
            if (delta === 0)
                return Clutter.EVENT_PROPAGATE;
            const maxVal = Math.max(hadj.lower, hadj.upper - hadj.page_size);
            const nextVal = Math.min(maxVal, Math.max(hadj.lower, hadj.value + delta));
            hadj.value = nextVal;
            return Clutter.EVENT_STOP;
        });

        this._slotsRow = new St.BoxLayout({
            style_class: 'nomon-island-shelf-slots-row',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._slotsScroll.set_child(this._slotsRow);
        this.actor.add_child(this._slotsScroll);

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            this._slotsScope?.dispose();
            this._slotsScope = null;
        });
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    setVisible(visible) {
        const next = Boolean(visible);
        if (this._expandedVisible === next)
            return;
        this._expandedVisible = next;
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

        this._rebuildSlots();
        return true;
    }

    _clearSlotWidgets() {
        this._slotsScope?.dispose();
        this._slotsScope = null;
        if (isActorAlive(this._slotsRow))
            this._slotsRow.destroy_all_children();
    }

    _rebuildSlots() {
        this._clearSlotWidgets();
        if (!this._isAlive() || !isActorAlive(this._slotsRow))
            return;

        this._slotsScope = this._tracker.createScope();
        for (const item of this._state.items) {
            const slotWidget = this._buildSlotWidget(item);
            this._slotsRow.add_child(slotWidget);
        }
    }

    _buildSlotWidget(item) {
        const itemLabel = (typeof item.label === 'string' && item.label.trim())
            ? item.label.trim()
            : ((typeof item.preview === 'string' && item.preview.trim()) ? item.preview.trim() : 'Shelf item');

        const slotBox = new St.BoxLayout({
            style_class: `nomon-island-shelf-slot${item.missing ? ' nomon-island-shelf-slot-missing' : ''}${item.pinned ? ' nomon-island-shelf-slot-pinned' : ''}`,
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: false,
            reactive: true,
            track_hover: true,
        });

        const topRow = new St.BoxLayout({
            style_class: 'nomon-island-shelf-slot-top',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const activateBtn = new St.Button({
            style_class: 'nomon-island-shelf-slot-main',
            accessible_name: item.missing
                ? `Missing file: ${itemLabel}`
                : `Use shelf item: ${itemLabel}`,
            reactive: true,
            can_focus: true,
            x_expand: true,
        });

        const mainInner = new St.BoxLayout({
            style_class: 'nomon-island-shelf-slot-content',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        mainInner.add_child(new St.Icon({
            style_class: 'nomon-island-shelf-slot-icon',
            icon_name: iconNameForItem(item),
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const label = new St.Label({
            style_class: 'nomon-island-shelf-slot-label',
            text: itemLabel,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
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
        topRow.add_child(activateBtn);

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
        topRow.add_child(pinBtn);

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
        topRow.add_child(removeBtn);

        slotBox.add_child(topRow);

        // Attach drag-out delegate on activateBtn (and slotBox) so dragging from
        // the primary slot button initiates DND without click swallowing, and
        // internal re-drops onto the Shelf itself never self-delete.
        const slotDelegate = {
            _shelfItem: {...item},
            _droppedOnShelf: false,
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
