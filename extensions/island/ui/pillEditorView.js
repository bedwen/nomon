/**
 * ui/pillEditorView.js
 *
 * Single responsibility: render the in-Island compact pill customization UI
 * (active pill preview strip with pointer drag-and-drop reordering/insertion,
 * accessible click/keyboard move & remove controls, available module/icon
 * picker tray, slot limit feedback, and one-click Reset).
 *
 * All dynamic child signals and drag-session listeners are scoped through
 * ResourceTracker child scopes and guarded with isObjectDisposed().
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_PILL_ITEMS,
    MAX_PILL_ITEMS,
    MIN_PILL_ITEMS,
    addPillItem,
    arePillItemListsEqual,
    computeDropInsertionIndex,
    getAvailablePillItems,
    getPillItemDefinition,
    insertOrMovePillItem,
    movePillItem,
    removePillItem,
    sanitizePillItems,
} from './pillCustomizationLogic.js';

const DRAG_THRESHOLD_PX = 6;
const STRIP_DROP_VERTICAL_MARGIN_PX = 28;
const EDITOR_FALLBACK_HEIGHT = 276;

function getScaleFactor() {
    if (isObjectDisposed(global.stage))
        return 1;
    const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export class PillEditorView {
    constructor(tracker, {onChangeItems, onResetItems} = {}) {
        this._tracker = tracker;
        this._onChangeItems = onChangeItems;
        this._onResetItems = onResetItems;
        this._items = [...DEFAULT_PILL_ITEMS];
        this._selectedId = this._items[0] ?? null;
        this._contentScope = null;
        this._dragScope = null;
        this._dragState = null;
        this._activeChipRecords = [];
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-editor',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });

        this._tracker.connect(this.actor, 'destroy', () => {
            this._handleDestroy();
        });
        this._tracker.addCleanup(() => {
            this._handleDestroy();
        });

        this._buildSkeleton();
        this._rebuildContent();
    }

    _isAlive() {
        return !this._destroyed && !isObjectDisposed(this.actor);
    }

    _handleDestroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this.cancelDrag();
        if (this._contentScope) {
            this._contentScope.dispose();
            this._contentScope = null;
        }
        this._activeChipRecords = [];
    }

    _buildSkeleton() {
        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-editor-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleBox = new St.BoxLayout({
            style_class: 'nomon-island-editor-title-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleLabel = new St.Label({
            style_class: 'nomon-island-editor-title',
            text: 'Customize Pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleBox.add_child(titleLabel);

        this._countLabel = new St.Label({
            style_class: 'nomon-island-editor-count',
            text: `${this._items.length} / ${MAX_PILL_ITEMS}`,
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleBox.add_child(this._countLabel);
        headerRow.add_child(titleBox);

        this._resetBtn = new St.Button({
            style_class: 'nomon-island-editor-reset-btn',
            label: 'Reset',
            accessible_name: 'Reset pill layout to defaults',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._resetBtn, 'clicked', () => {
            this.cancelDrag();
            this._onResetItems?.();
        });
        headerRow.add_child(this._resetBtn);
        this.actor.add_child(headerRow);

        this._hintLabel = new St.Label({
            style_class: 'nomon-island-editor-hint',
            text: 'Drag chips to reorder, or click a chip to move or remove.',
        });
        this._hintLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.actor.add_child(this._hintLabel);

        // Active pill preview strip
        this._stripBox = new St.BoxLayout({
            style_class: 'nomon-island-editor-strip',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._dropIndicator = new St.Widget({
            style_class: 'nomon-island-editor-drop-indicator',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._stripScroll = new St.ScrollView({
            style_class: 'nomon-island-editor-strip-scroll',
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: false,
        });
        this._stripScroll.set_child(this._stripBox);
        this.actor.add_child(this._stripScroll);

        // Accessible click/keyboard reorder bar for the selected chip
        this._reorderBar = new St.BoxLayout({
            style_class: 'nomon-island-editor-reorder-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._moveLeftBtn = new St.Button({
            style_class: 'nomon-island-editor-nudge-btn',
            accessible_name: 'Move selected item left',
            child: new St.Icon({
                style_class: 'nomon-island-editor-nudge-icon',
                icon_name: 'go-previous-symbolic',
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(this._moveLeftBtn, 'clicked', () => {
            this._nudgeSelected(-1);
        });
        this._reorderBar.add_child(this._moveLeftBtn);

        this._selectedLabel = new St.Label({
            style_class: 'nomon-island-editor-selected-label',
            text: '',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._selectedLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._reorderBar.add_child(this._selectedLabel);

        this._moveRightBtn = new St.Button({
            style_class: 'nomon-island-editor-nudge-btn',
            accessible_name: 'Move selected item right',
            child: new St.Icon({
                style_class: 'nomon-island-editor-nudge-icon',
                icon_name: 'go-next-symbolic',
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(this._moveRightBtn, 'clicked', () => {
            this._nudgeSelected(1);
        });
        this._reorderBar.add_child(this._moveRightBtn);

        this._removeSelectedBtn = new St.Button({
            style_class: 'nomon-island-editor-nudge-btn nomon-island-editor-remove-btn',
            accessible_name: 'Remove selected item from compact pill',
            child: new St.Icon({
                style_class: 'nomon-island-editor-nudge-icon',
                icon_name: 'user-trash-symbolic',
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(this._removeSelectedBtn, 'clicked', () => {
            if (!this._selectedId)
                return;
            const res = removePillItem(this._items, this._selectedId);
            if (res.changed)
                this._commitItems(res.items);
        });
        this._reorderBar.add_child(this._removeSelectedBtn);
        this.actor.add_child(this._reorderBar);

        // Available items picker tray
        this._pickerHeading = new St.Label({
            style_class: 'nomon-island-editor-picker-heading',
            text: 'Add to Pill',
        });
        this.actor.add_child(this._pickerHeading);

        this._pickerGrid = new St.BoxLayout({
            style_class: 'nomon-island-editor-picker-grid',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.actor.add_child(this._pickerGrid);
    }

    setItems(rawItems) {
        const sanitized = sanitizePillItems(rawItems);
        const changed = !arePillItemListsEqual(this._items, sanitized);
        this._items = sanitized;
        if (!this._selectedId || !this._items.includes(this._selectedId))
            this._selectedId = this._items[0] ?? null;

        if (!this._isAlive())
            return changed;

        this.cancelDrag();
        this._rebuildContent();
        return changed;
    }

    getItems() {
        return [...this._items];
    }

    _commitItems(nextItems, nextSelectedId = null) {
        if (!this._isAlive())
            return;

        const sanitized = sanitizePillItems(nextItems);
        if (nextSelectedId && sanitized.includes(nextSelectedId))
            this._selectedId = nextSelectedId;
        else if (!this._selectedId || !sanitized.includes(this._selectedId))
            this._selectedId = sanitized[0] ?? null;

        this._items = sanitized;
        this._rebuildContent();
        this._onChangeItems?.([...sanitized]);
    }

    _nudgeSelected(delta) {
        if (!this._selectedId)
            return;
        const idx = this._items.indexOf(this._selectedId);
        if (idx === -1)
            return;
        const res = movePillItem(this._items, idx, idx + delta);
        if (res.changed)
            this._commitItems(res.items, this._selectedId);
    }

    _clearDynamicChildren(container, preserveActor = null) {
        if (isObjectDisposed(container))
            return;

        for (const child of container.get_children()) {
            if (child === preserveActor) {
                container.remove_child(child);
                continue;
            }
            if (isObjectDisposed(child))
                continue;
            try {
                child.destroy();
            } catch {
                // Child already destroyed
            }
        }
    }

    _rebuildContent() {
        if (!this._isAlive())
            return;

        if (this._contentScope) {
            this._contentScope.dispose();
            this._contentScope = null;
        }
        this._contentScope = this._tracker.createScope();
        this._activeChipRecords = [];

        this._hideDropIndicator();
        this._clearDynamicChildren(this._stripBox, this._dropIndicator);
        this._clearDynamicChildren(this._pickerGrid);

        const atMax = this._items.length >= MAX_PILL_ITEMS;
        const atMin = this._items.length <= MIN_PILL_ITEMS;

        this._countLabel.text = `${this._items.length} / ${MAX_PILL_ITEMS}`;
        if (atMax)
            this._countLabel.add_style_class_name('nomon-island-editor-count-full');
        else
            this._countLabel.remove_style_class_name('nomon-island-editor-count-full');

        // Build active pill preview chips
        for (const id of this._items) {
            const def = getPillItemDefinition(id);
            if (!def)
                continue;

            const isSelected = id === this._selectedId;
            const chip = new St.BoxLayout({
                style_class: isSelected
                    ? 'nomon-island-editor-chip nomon-island-editor-chip-selected'
                    : 'nomon-island-editor-chip',
                y_align: Clutter.ActorAlign.CENTER,
                reactive: true,
            });

            const selectBtn = new St.Button({
                style_class: 'nomon-island-editor-chip-main',
                accessible_name: `${def.label}, drag or click to reorder`,
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const selectContent = new St.BoxLayout({
                style_class: 'nomon-island-editor-chip-content',
                y_align: Clutter.ActorAlign.CENTER,
            });
            selectContent.add_child(new St.Icon({
                style_class: 'nomon-island-editor-chip-icon',
                icon_name: def.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const chipLabel = new St.Label({
                style_class: 'nomon-island-editor-chip-label',
                text: def.shortLabel,
                y_align: Clutter.ActorAlign.CENTER,
            });
            chipLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            selectContent.add_child(chipLabel);
            selectBtn.set_child(selectContent);

            this._contentScope.connect(selectBtn, 'clicked', () => {
                this._selectedId = id;
                this._rebuildContent();
            });
            this._contentScope.connect(selectBtn, 'button-press-event', (_actor, event) => {
                return this._beginPointerDrag('active', id, chip, event);
            });
            chip.add_child(selectBtn);

            if (!atMin) {
                const removeBtn = new St.Button({
                    style_class: 'nomon-island-editor-chip-remove',
                    accessible_name: `Remove ${def.label} from compact pill`,
                    child: new St.Icon({
                        style_class: 'nomon-island-editor-chip-remove-icon',
                        icon_name: 'window-close-symbolic',
                    }),
                    reactive: true,
                    can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                this._contentScope.connect(removeBtn, 'clicked', () => {
                    const res = removePillItem(this._items, id);
                    if (res.changed)
                        this._commitItems(res.items);
                });
                chip.add_child(removeBtn);
            }

            this._stripBox.add_child(chip);
            this._activeChipRecords.push({id, actor: chip});
        }

        // Sync accessible reorder bar state
        const selectedIdx = this._items.indexOf(this._selectedId);
        const selectedDef = getPillItemDefinition(this._selectedId);
        const canLeft = selectedIdx > 0;
        const canRight = selectedIdx >= 0 && selectedIdx < this._items.length - 1;
        const canRemove = selectedIdx >= 0 && !atMin;

        this._selectedLabel.text = selectedDef
            ? `${selectedDef.label} (${selectedIdx + 1} of ${this._items.length})`
            : 'Select an item above';
        this._setButtonEnabled(this._moveLeftBtn, canLeft);
        this._setButtonEnabled(this._moveRightBtn, canRight);
        this._setButtonEnabled(this._removeSelectedBtn, canRemove);

        // Build available items picker tray (2-column compact rows)
        const available = getAvailablePillItems(this._items);
        if (available.length === 0) {
            this._pickerHeading.text = 'All modules active in pill';
        } else if (atMax) {
            this._pickerHeading.text = `Pill full (${this._items.length} / ${MAX_PILL_ITEMS}) — remove an item to add more`;
        } else {
            this._pickerHeading.text = 'Add to Pill (click or drag onto strip)';
        }

        for (let i = 0; i < available.length; i += 2) {
            const row = new St.BoxLayout({
                style_class: 'nomon-island-editor-picker-row',
                x_expand: true,
            });

            for (let col = 0; col < 2; col++) {
                const def = available[i + col];
                if (!def) {
                    row.add_child(new St.Widget({x_expand: true}));
                    continue;
                }

                const btn = new St.Button({
                    style_class: atMax
                        ? 'nomon-island-editor-picker-item nomon-island-editor-picker-item-disabled'
                        : 'nomon-island-editor-picker-item',
                    accessible_name: atMax
                        ? `${def.label} unavailable, pill is at maximum capacity`
                        : `Add ${def.label} to compact pill`,
                    reactive: !atMax,
                    can_focus: !atMax,
                    x_expand: true,
                });

                const btnBox = new St.BoxLayout({
                    style_class: 'nomon-island-editor-picker-item-box',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                btnBox.add_child(new St.Icon({
                    style_class: 'nomon-island-editor-picker-icon',
                    icon_name: def.iconName,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                const lbl = new St.Label({
                    style_class: 'nomon-island-editor-picker-label',
                    text: def.label,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                btnBox.add_child(lbl);
                btnBox.add_child(new St.Icon({
                    style_class: 'nomon-island-editor-picker-add-icon',
                    icon_name: 'list-add-symbolic',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                btn.set_child(btnBox);

                if (!atMax) {
                    this._contentScope.connect(btn, 'clicked', () => {
                        const res = addPillItem(this._items, def.id);
                        if (res.changed)
                            this._commitItems(res.items, def.id);
                    });
                    this._contentScope.connect(btn, 'button-press-event', (_actor, event) => {
                        return this._beginPointerDrag('picker', def.id, btn, event);
                    });
                }

                row.add_child(btn);
            }

            this._pickerGrid.add_child(row);
        }
    }

    _setButtonEnabled(btn, enabled) {
        if (isObjectDisposed(btn))
            return;
        btn.reactive = enabled;
        btn.can_focus = enabled;
        if (enabled)
            btn.remove_style_class_name('nomon-island-editor-nudge-disabled');
        else
            btn.add_style_class_name('nomon-island-editor-nudge-disabled');
    }

    _beginPointerDrag(sourceType, itemId, sourceActor, event) {
        if (!this._isAlive() || !event)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_button?.() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        this.cancelDrag();

        const [startX, startY] = event.get_coords();
        this._dragScope = this._tracker.createScope();
        this._dragState = {
            sourceType,
            itemId,
            sourceActor,
            startX,
            startY,
            dragging: false,
            dropSlot: -1,
            dropOutsideStrip: false,
            ghost: null,
        };

        this._dragScope.connect(global.stage, 'captured-event', (_stage, stageEvent) => {
            return this._handleDragStageEvent(stageEvent);
        });
        this._dragScope.addCleanup(() => {
            this._cleanupDragVisuals();
        });

        return Clutter.EVENT_PROPAGATE;
    }

    _startDragVisuals(pointerX, pointerY) {
        const state = this._dragState;
        if (!state || !this._isAlive())
            return;

        state.dragging = true;
        if (!isObjectDisposed(state.sourceActor))
            state.sourceActor.add_style_class_name('nomon-island-editor-chip-dragging');

        const def = getPillItemDefinition(state.itemId);
        if (def && !isObjectDisposed(Main.layoutManager?.uiGroup)) {
            const ghost = new St.BoxLayout({
                style_class: 'nomon-island-editor-drag-ghost',
                reactive: false,
                can_focus: false,
            });
            ghost.add_child(new St.Icon({
                style_class: 'nomon-island-editor-chip-icon',
                icon_name: def.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            ghost.add_child(new St.Label({
                style_class: 'nomon-island-editor-chip-label',
                text: def.shortLabel,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            Main.layoutManager.uiGroup.add_child(ghost);
            state.ghost = ghost;
            this._positionDragGhost(pointerX, pointerY);
        }
    }

    _positionDragGhost(pointerX, pointerY) {
        const ghost = this._dragState?.ghost;
        if (!ghost || isObjectDisposed(ghost))
            return;

        const [, natW] = ghost.get_preferred_width(-1);
        const [, natH] = ghost.get_preferred_height(-1);
        const w = Number.isFinite(natW) && natW > 0 ? natW : 64;
        const h = Number.isFinite(natH) && natH > 0 ? natH : 26;
        ghost.set_position(Math.round(pointerX - w / 2), Math.round(pointerY - h / 2));
    }

    _getStripDropMetrics() {
        if (isObjectDisposed(this._stripScroll))
            return null;

        const [sx, sy] = this._stripScroll.get_transformed_position();
        const [sw, sh] = this._stripScroll.get_transformed_size();
        const slotRects = [];
        for (const rec of this._activeChipRecords) {
            if (isObjectDisposed(rec.actor))
                continue;
            const [cx] = rec.actor.get_transformed_position();
            const [cw] = rec.actor.get_transformed_size();
            slotRects.push({left: cx, width: cw});
        }
        return {stripX: sx, stripY: sy, stripW: sw, stripH: sh, slotRects};
    }

    _showDropIndicatorAt(slotIndex) {
        if (isObjectDisposed(this._stripBox) || isObjectDisposed(this._dropIndicator))
            return;

        const clamped = Math.max(0, Math.min(this._activeChipRecords.length, slotIndex));
        if (this._dropIndicator.get_parent() === this._stripBox)
            this._stripBox.remove_child(this._dropIndicator);

        this._stripBox.insert_child_at_index(this._dropIndicator, clamped);
        this._dropIndicator.visible = true;
    }

    _hideDropIndicator() {
        if (isObjectDisposed(this._dropIndicator))
            return;
        this._dropIndicator.visible = false;
        if (!isObjectDisposed(this._stripBox) && this._dropIndicator.get_parent() === this._stripBox)
            this._stripBox.remove_child(this._dropIndicator);
    }

    _handleDragStageEvent(event) {
        const state = this._dragState;
        if (!state || !this._isAlive())
            return Clutter.EVENT_PROPAGATE;

        const eventType = event.type();

        if (eventType === Clutter.EventType.KEY_PRESS &&
            event.get_key_symbol() === Clutter.KEY_Escape) {
            const wasDragging = state.dragging;
            this.cancelDrag();
            return wasDragging ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }

        if (eventType === Clutter.EventType.MOTION) {
            const [px, py] = event.get_coords();
            if (!state.dragging) {
                const dist = Math.hypot(px - state.startX, py - state.startY);
                if (dist < DRAG_THRESHOLD_PX)
                    return Clutter.EVENT_PROPAGATE;
                this._startDragVisuals(px, py);
            }

            this._positionDragGhost(px, py);

            const metrics = this._getStripDropMetrics();
            if (metrics) {
                const margin = Math.round(STRIP_DROP_VERTICAL_MARGIN_PX * getScaleFactor());
                const inStripBand =
                    py >= metrics.stripY - margin &&
                    py <= metrics.stripY + metrics.stripH + margin;
                if (inStripBand) {
                    const slot = computeDropInsertionIndex(px, metrics.slotRects);
                    state.dropSlot = slot;
                    state.dropOutsideStrip = false;
                    this._showDropIndicatorAt(slot);
                } else {
                    state.dropSlot = -1;
                    state.dropOutsideStrip = py > metrics.stripY + metrics.stripH + margin;
                    this._hideDropIndicator();
                }
            }
            return Clutter.EVENT_STOP;
        }

        if (eventType === Clutter.EventType.BUTTON_RELEASE) {
            const {dragging, sourceType, itemId, dropSlot, dropOutsideStrip} = state;
            this.cancelDrag();

            if (!dragging)
                return Clutter.EVENT_PROPAGATE;

            if (dropSlot >= 0) {
                const res = insertOrMovePillItem(this._items, itemId, dropSlot);
                if (res.changed)
                    this._commitItems(res.items, itemId);
            } else if (sourceType === 'active' && dropOutsideStrip) {
                const res = removePillItem(this._items, itemId);
                if (res.changed)
                    this._commitItems(res.items);
            }
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _cleanupDragVisuals() {
        const state = this._dragState;
        this._dragState = null;

        this._hideDropIndicator();

        if (state?.sourceActor && !isObjectDisposed(state.sourceActor)) {
            try {
                state.sourceActor.remove_style_class_name('nomon-island-editor-chip-dragging');
            } catch {
                // Source actor already destroyed
            }
        }

        if (state?.ghost && !isObjectDisposed(state.ghost)) {
            try {
                state.ghost.destroy();
            } catch {
                // Ghost already destroyed
            }
        }
    }

    cancelDrag() {
        if (this._dragScope) {
            const scope = this._dragScope;
            this._dragScope = null;
            scope.dispose();
        } else {
            this._cleanupDragVisuals();
        }
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        if (this.actor.get_stage?.()) {
            try {
                const [, natHeight] = this.actor.get_preferred_height(forWidth);
                if (Number.isFinite(natHeight) && natHeight > 0)
                    return Math.ceil(natHeight);
            } catch {
                // Fall back to scale-aware estimate below
            }
        }

        return Math.round(EDITOR_FALLBACK_HEIGHT * getScaleFactor());
    }
}
