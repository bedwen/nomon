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

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_PILL_ITEMS,
    MAX_PILL_ITEMS,
    MIN_PILL_ITEMS,
    addPillItem,
    arePillItemListsEqual,
    getAvailablePillItems,
    getPillItemDefinition,
    insertOrMovePillItem,
    movePillItem,
    removePillItem,
    sanitizePillItems,
} from '../logic/pillCustomizationLogic.js';
import {PillDragController} from './pillDragController.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const EDITOR_FALLBACK_HEIGHT = 276;

export class PillEditorView {
    constructor(tracker, {onChangeItems, onResetItems, tooltip = null} = {}) {
        this._tracker = tracker;
        this._onChangeItems = onChangeItems;
        this._onResetItems = onResetItems;
        this._tooltip = tooltip;
        this._items = [...DEFAULT_PILL_ITEMS];
        this._selectedId = this._items[0] ?? null;
        this._contentScope = null;
        this._activeChipRecords = [];
        this._pickerButtonRecords = [];
        this._dropIndicatorSlot = -1;
        this._destroyed = false;

        this._dragController = new PillDragController(this._tracker, {
            isHostAlive: () => this._isAlive(),
            getStripMetrics: () => this._getStripDropMetrics(),
            onShowDropIndicator: slot => this._showDropIndicatorAt(slot),
            onHideDropIndicator: () => this._hideDropIndicator(),
            onDropInStrip: (itemId, dropSlot) => {
                const res = insertOrMovePillItem(this._items, itemId, dropSlot);
                if (res.changed)
                    this._commitItems(res.items, itemId);
            },
            onDropOutsideStrip: itemId => {
                const res = removePillItem(this._items, itemId);
                if (res.changed)
                    this._commitItems(res.items);
            },
        });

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
        return !this._destroyed && isActorAlive(this.actor);
    }

    _handleDestroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._tooltip?.hide();
        this._dragController?.destroy();
        if (this._contentScope) {
            this._contentScope.dispose();
            this._contentScope = null;
        }
        if (this._dropIndicator) {
            const indicator = this._dropIndicator;
            this._dropIndicator = null;
            this._dropIndicatorSlot = -1;
            if (!isObjectDisposed(indicator)) {
                try {
                    indicator.destroy();
                } catch {
                    // Drop indicator already destroyed
                }
            }
        }
        this._activeChipRecords = [];
        this._pickerButtonRecords = [];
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

        // Active pill preview strip (centered inside ScrollView; ScrollView acts as narrow-width fallback)
        this._stripTrack = new St.BoxLayout({
            style_class: 'nomon-island-editor-strip-track',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._stripBox = new St.BoxLayout({
            style_class: 'nomon-island-editor-strip',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._stripTrack.add_child(this._stripBox);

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
        this._stripScroll.set_child(this._stripTrack);
        this._tracker.connect(this._stripScroll, 'notify::allocation', () => {
            this._dragController?.invalidateStripMetrics?.();
        });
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
        this._tooltip?.attach(this._moveLeftBtn);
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
        this._tooltip?.attach(this._moveRightBtn);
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
        this._tooltip?.attach(this._removeSelectedBtn);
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
        if (!changed && this._activeChipRecords.length === this._items.length) {
            this._syncSelectionState();
            return false;
        }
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

    _captureLogicalFocus() {
        const stage = globalThis.global?.stage ?? null;
        if (!stage || isObjectDisposed(stage) || typeof stage.get_key_focus !== 'function')
            return null;

        const focused = stage.get_key_focus();
        if (!isActorAlive(focused))
            return null;

        if (focused === this._resetBtn)
            return {kind: 'reset'};
        if (focused === this._moveLeftBtn)
            return {kind: 'move-left'};
        if (focused === this._moveRightBtn)
            return {kind: 'move-right'};
        if (focused === this._removeSelectedBtn)
            return {kind: 'remove-selected'};

        for (let i = 0; i < this._activeChipRecords.length; i++) {
            const rec = this._activeChipRecords[i];
            if (focused === rec.selectBtn)
                return {kind: 'chip-select', id: rec.id, index: i};
            if (rec.removeBtn && focused === rec.removeBtn)
                return {kind: 'chip-remove', id: rec.id, index: i};
        }

        for (let i = 0; i < this._pickerButtonRecords.length; i++) {
            const rec = this._pickerButtonRecords[i];
            if (focused === rec.actor)
                return {kind: 'picker-item', id: rec.id, index: i};
        }

        return null;
    }

    _restoreLogicalFocus(focusState) {
        if (!focusState || !this._isAlive() || !this.actor.visible)
            return;

        const tryFocus = actor => {
            if (!isActorAlive(actor) || !actor.visible || !actor.can_focus)
                return false;
            try {
                actor.grab_key_focus();
                return true;
            } catch {
                return false;
            }
        };

        const findChip = id => this._activeChipRecords.find(r => r.id === id) ?? null;
        const fallbackSelectedChip = () =>
            findChip(this._selectedId)?.selectBtn ??
            this._activeChipRecords[0]?.selectBtn ??
            this._resetBtn;

        if (focusState.kind === 'reset') {
            tryFocus(this._resetBtn);
            return;
        }
        if (focusState.kind === 'move-left') {
            if (!tryFocus(this._moveLeftBtn) && !tryFocus(this._moveRightBtn))
                tryFocus(fallbackSelectedChip());
            return;
        }
        if (focusState.kind === 'move-right') {
            if (!tryFocus(this._moveRightBtn) && !tryFocus(this._moveLeftBtn))
                tryFocus(fallbackSelectedChip());
            return;
        }
        if (focusState.kind === 'remove-selected') {
            if (!tryFocus(this._removeSelectedBtn))
                tryFocus(fallbackSelectedChip());
            return;
        }
        if (focusState.kind === 'chip-select') {
            const rec = findChip(focusState.id) ??
                this._activeChipRecords[Math.min(focusState.index, this._activeChipRecords.length - 1)];
            if (!tryFocus(rec?.selectBtn))
                tryFocus(fallbackSelectedChip());
            return;
        }
        if (focusState.kind === 'chip-remove') {
            const rec = findChip(focusState.id) ??
                this._activeChipRecords[Math.min(focusState.index, this._activeChipRecords.length - 1)];
            if (!tryFocus(rec?.removeBtn) && !tryFocus(rec?.selectBtn))
                tryFocus(fallbackSelectedChip());
            return;
        }
        if (focusState.kind === 'picker-item') {
            const samePicker = this._pickerButtonRecords.find(r => r.id === focusState.id);
            if (tryFocus(samePicker?.actor))
                return;
            const nextPicker = this._pickerButtonRecords[
                Math.min(focusState.index, this._pickerButtonRecords.length - 1)
            ];
            if (tryFocus(nextPicker?.actor))
                return;
            const addedChip = findChip(focusState.id);
            if (!tryFocus(addedChip?.selectBtn))
                tryFocus(fallbackSelectedChip());
        }
    }

    _rebuildContent() {
        if (!this._isAlive())
            return;

        const savedFocus = this._captureLogicalFocus();

        if (this._contentScope) {
            this._contentScope.dispose();
            this._contentScope = null;
        }
        this._contentScope = this._tracker.createScope();
        this._activeChipRecords = [];
        this._pickerButtonRecords = [];
        this._dragController?.invalidateStripMetrics?.();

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
                child: new St.Icon({
                    style_class: 'nomon-island-editor-chip-icon',
                    icon_name: def.iconName,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            this._contentScope.connect(selectBtn, 'clicked', () => {
                this._selectItem(id);
            });
            this._contentScope.connect(selectBtn, 'button-press-event', (_actor, event) => {
                return this._dragController.beginDrag('active', id, chip, event);
            });
            this._tooltip?.attach(selectBtn, {scope: this._contentScope});
            chip.add_child(selectBtn);

            let removeBtn = null;
            if (!atMin) {
                removeBtn = new St.Button({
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
                this._tooltip?.attach(removeBtn, {scope: this._contentScope});
                chip.add_child(removeBtn);
            }

            this._stripBox.add_child(chip);
            this._activeChipRecords.push({id, actor: chip, selectBtn, removeBtn});
        }

        // Sync accessible reorder bar state
        this._syncSelectionState();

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
                        return this._dragController.beginDrag('picker', def.id, btn, event);
                    });
                }

                row.add_child(btn);
                this._pickerButtonRecords.push({id: def.id, actor: btn});
            }

            this._pickerGrid.add_child(row);
        }

        this._restoreLogicalFocus(savedFocus);
    }

    _selectItem(id) {
        if (!this._isAlive() || this._selectedId === id)
            return;

        this._selectedId = id;
        this._syncSelectionState();
    }

    _syncSelectionState() {
        if (!this._isAlive())
            return;

        const atMin = this._items.length <= MIN_PILL_ITEMS;
        for (const rec of this._activeChipRecords) {
            if (isObjectDisposed(rec.actor))
                continue;
            if (rec.id === this._selectedId)
                rec.actor.add_style_class_name('nomon-island-editor-chip-selected');
            else
                rec.actor.remove_style_class_name('nomon-island-editor-chip-selected');
        }

        const selectedIdx = this._items.indexOf(this._selectedId);
        const selectedDef = getPillItemDefinition(this._selectedId);
        const canLeft = selectedIdx > 0;
        const canRight = selectedIdx >= 0 && selectedIdx < this._items.length - 1;
        const canRemove = selectedIdx >= 0 && !atMin;

        if (!isObjectDisposed(this._selectedLabel)) {
            const nextText = selectedDef
                ? `${selectedDef.label} (${selectedIdx + 1} of ${this._items.length})`
                : 'Select an item above';
            if (this._selectedLabel.text !== nextText)
                this._selectedLabel.text = nextText;
        }
        this._setButtonEnabled(this._moveLeftBtn, canLeft);
        this._setButtonEnabled(this._moveRightBtn, canRight);
        this._setButtonEnabled(this._removeSelectedBtn, canRemove);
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
        if (this._dropIndicatorSlot === clamped &&
            this._dropIndicator.visible &&
            this._dropIndicator.get_parent() === this._stripBox)
            return;

        this._dropIndicatorSlot = clamped;
        if (this._dropIndicator.get_parent() === this._stripBox)
            this._stripBox.remove_child(this._dropIndicator);

        this._stripBox.insert_child_at_index(this._dropIndicator, clamped);
        this._dropIndicator.visible = true;
    }

    _hideDropIndicator() {
        this._dropIndicatorSlot = -1;
        if (isObjectDisposed(this._dropIndicator))
            return;
        this._dropIndicator.visible = false;
        if (!isObjectDisposed(this._stripBox) && this._dropIndicator.get_parent() === this._stripBox)
            this._stripBox.remove_child(this._dropIndicator);
    }

    cancelDrag() {
        this._tooltip?.hide();
        this._dragController?.cancel();
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, EDITOR_FALLBACK_HEIGHT, {forWidth});
    }
}
