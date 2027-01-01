/**
 * extensions/command/ui/commandPaletteView.js
 *
 * Keyboard-driven modal command palette view built on `St`, `Clutter`, and
 * `shared/popupModal.js` (`POPUP_CHROME_OPTIONS` with `affectsStruts: false`,
 * active monitor work-area clamping, HiDPI scale tracking, and GPU-only
 * `opacity` + `scale_x`/`scale_y` transitions).
 *
 * Pure UI layer: zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {
    POPUP_CHROME_OPTIONS,
    animatePopupClose,
    animatePopupOpen,
    clampRectToWorkArea,
    destroyTopChromeActor,
    getStageScaleFactor,
    mountTopChromeActor,
    observeStageScaleFactor,
} from '../lib/shared/popupModal.js';
import {
    CATEGORY_PREFIX_HINTS,
    getCategoryLabel,
    resolveCommandEmptyState,
} from '../logic/commandQueryLogic.js';

const PALETTE_BASE_WIDTH = 620;
const PALETTE_APPROX_HEIGHT = 480;
const PALETTE_EDGE_PADDING = 16;

export class CommandPaletteView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(query: string) => void} callbacks.onQueryChanged
     * @param {(item: object) => void} callbacks.onExecuteItem
     * @param {() => void} callbacks.onDismiss
     */
    constructor(tracker, {onQueryChanged, onExecuteItem, onDismiss}) {
        this._tracker = tracker;
        this._onQueryChanged = onQueryChanged;
        this._onExecuteItem = onExecuteItem;
        this._onDismiss = onDismiss;

        this._visible = false;
        this._results = [];
        this._selectedIndex = -1;
        this._rowActors = [];
        this._hintChips = new Map();
        this._availableCategories = null;
        this._showHints = true;
        this._compactMode = false;
        this._suppressQuerySignal = false;

        this._buildActorTree();

        observeStageScaleFactor(this._tracker, {
            St,
            stage: global.stage,
            onChange: () => {
                if (this._visible && this._lastWorkArea)
                    this._positionInWorkArea(this._lastWorkArea);
            },
        });

        this._tracker.addCleanup(() => {
            this._visible = false;
            this._results = [];
            this._rowActors = [];
            this._hintChips.clear();
            destroyTopChromeActor(this._root, Main.layoutManager);
            this._root = null;
            this._searchEntry = null;
            this._resultsList = null;
            this._hintsRow = null;
            this._prefixPill = null;
            this._emptyBox = null;
            this._statusBar = null;
            this._statusIcon = null;
            this._statusLabel = null;
        });
    }

    get actor() {
        return this._root;
    }

    get searchEntry() {
        return this._searchEntry;
    }

    get isVisible() {
        return this._visible;
    }

    _buildActorTree() {
        this._root = new St.BoxLayout({
            style_class: 'nomon-command-palette',
            accessible_name: 'Nomon Command Palette',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            visible: false,
            pivot_point: new Clutter.Point({x: 0.5, y: 0.15}),
        });

        // Search input row
        this._searchRow = new St.BoxLayout({
            style_class: 'nomon-command-search-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const searchIcon = new St.Icon({
            style_class: 'nomon-command-search-icon',
            icon_name: 'system-search-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._searchRow.add_child(searchIcon);

        this._prefixPill = new St.Label({
            style_class: 'nomon-command-prefix-pill',
            text: '',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._searchRow.add_child(this._prefixPill);

        this._searchEntry = new St.Entry({
            style_class: 'nomon-command-search',
            accessible_name: 'Command search',
            hint_text: 'Type an app, window, math (2+2), unit (10 km to mi), or action…',
            can_focus: true,
            x_expand: true,
        });
        this._searchRow.add_child(this._searchEntry);
        this._root.add_child(this._searchRow);

        // Category prefix hint chips
        this._hintsRow = new St.BoxLayout({
            style_class: 'nomon-command-hints-row',
            accessible_name: 'Category filters',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        for (const hint of CATEGORY_PREFIX_HINTS) {
            const chip = new St.Button({
                style_class: 'nomon-command-hint-chip',
                accessible_name: `Filter by ${hint.label} (${hint.prefix})`,
                label: `${hint.prefix} ${hint.label}`,
                can_focus: false,
                reactive: true,
            });
            this._tracker.connect(chip, 'clicked', () => {
                this._applyCategoryPrefix(hint.prefix);
            });
            this._hintChips.set(hint.category, chip);
            this._hintsRow.add_child(chip);
        }
        this._root.add_child(this._hintsRow);

        // Scrollable results container
        this._scrollView = new St.ScrollView({
            style_class: 'nomon-command-results-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._resultsList = new St.BoxLayout({
            style_class: 'nomon-command-results-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._resultsList);
        this._root.add_child(this._scrollView);

        // Empty state box
        this._emptyBox = new St.BoxLayout({
            style_class: 'nomon-command-empty',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._emptyTitle = new St.Label({
            style_class: 'nomon-command-empty-title',
            text: 'No matching commands',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptySubtitle = new St.Label({
            style_class: 'nomon-command-empty-subtitle',
            text: 'Try an app name, math expression, unit conversion, or prefix like w: or s:',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyBox.add_child(this._emptyTitle);
        this._emptyBox.add_child(this._emptySubtitle);
        this._root.add_child(this._emptyBox);

        // Inline action status feedback bar (success / error)
        this._statusBar = new St.BoxLayout({
            style_class: 'nomon-command-status-bar',
            accessible_name: 'Action status',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._statusIcon = new St.Icon({
            style_class: 'nomon-command-status-icon',
            icon_name: 'emblem-ok-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusLabel = new St.Label({
            style_class: 'nomon-command-status-label',
            text: '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._statusBar.add_child(this._statusIcon);
        this._statusBar.add_child(this._statusLabel);
        this._root.add_child(this._statusBar);

        // Footer keyboard legend
        const footer = new St.BoxLayout({
            style_class: 'nomon-command-footer',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        footer.add_child(new St.Label({
            style_class: 'nomon-command-footer-hint',
            text: '↑↓ Navigate   ↵ Execute / Copy   Esc Close',
            x_expand: true,
        }));
        this._root.add_child(footer);

        // Wire search entry signals
        const clutterText = this._searchEntry.get_clutter_text();
        this._tracker.connect(clutterText, 'text-changed', () => {
            if (this._suppressQuerySignal)
                return;
            this._onQueryChanged?.(this._searchEntry.get_text() ?? '');
        });

        this._tracker.connect(clutterText, 'key-press-event', (_actor, event) => {
            return this._handleKeyPress(event);
        });

        this._tracker.connect(this._searchEntry, 'key-focus-in', () => {
            this._searchRow?.add_style_class_name('nomon-command-search-row-focused');
        });
        this._tracker.connect(this._searchEntry, 'key-focus-out', () => {
            this._searchRow?.remove_style_class_name('nomon-command-search-row-focused');
        });

        mountTopChromeActor(this._root, Main.layoutManager, POPUP_CHROME_OPTIONS);
    }

    _applyCategoryPrefix(prefix) {
        if (!this._searchEntry)
            return;
        const nextText = prefix === '=' ? '= ' : `${prefix} `;
        this._searchEntry.set_text(nextText);
        const clutterText = this._searchEntry.get_clutter_text();
        clutterText?.set_cursor_position?.(nextText.length);
        clutterText?.set_selection?.(nextText.length, nextText.length);
        global.stage?.set_key_focus?.(this._searchEntry);
    }

    _handleKeyPress(event) {
        const symbol = event?.get_key_symbol?.();
        if (symbol === Clutter.KEY_Escape) {
            this._onDismiss?.();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Tab) {
            this.moveSelection(1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Up || symbol === Clutter.KEY_ISO_Left_Tab) {
            this.moveSelection(-1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Home) {
            if (this._results.length > 0)
                this.setSelectedIndex(0);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_End) {
            if (this._results.length > 0)
                this.setSelectedIndex(this._results.length - 1);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            const selected = this.getSelectedItem();
            if (selected)
                this._onExecuteItem?.(selected);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    setAppearance({showCategoryHints = true, compactMode = false} = {}) {
        this._showHints = Boolean(showCategoryHints);
        this._compactMode = Boolean(compactMode);

        this._syncHintsRowVisibility();

        if (this._root) {
            if (this._compactMode)
                this._root.add_style_class_name('nomon-command-palette-compact');
            else
                this._root.remove_style_class_name('nomon-command-palette-compact');
        }
    }

    setAvailableCategories(categories) {
        this._availableCategories = Array.isArray(categories)
            ? new Set(categories)
            : (categories instanceof Set ? new Set(categories) : null);

        for (const [cat, chip] of this._hintChips.entries())
            chip.visible = this._availableCategories === null || this._availableCategories.has(cat);

        this._syncHintsRowVisibility();
    }

    _syncHintsRowVisibility() {
        if (!this._hintsRow)
            return;
        let hasVisibleChip = false;
        for (const chip of this._hintChips.values()) {
            if (chip.visible) {
                hasVisibleChip = true;
                break;
            }
        }
        this._hintsRow.visible = this._showHints && hasVisibleChip;
    }

    showStatus({ok = true, message = ''} = {}) {
        if (!this._statusBar || !this._statusLabel || !this._statusIcon)
            return;

        const text = typeof message === 'string' && message.trim()
            ? message.trim()
            : (ok ? 'Done' : 'Action failed');

        this._statusBar.remove_style_class_name('nomon-command-status-bar-success');
        this._statusBar.remove_style_class_name('nomon-command-status-bar-error');
        this._statusBar.add_style_class_name(ok
            ? 'nomon-command-status-bar-success'
            : 'nomon-command-status-bar-error');

        this._statusIcon.icon_name = ok ? 'emblem-ok-symbolic' : 'dialog-error-symbolic';
        this._statusLabel.set_text(text);
        this._statusBar.accessible_name = ok ? `Success: ${text}` : `Error: ${text}`;
        this._statusBar.visible = true;
    }

    clearStatus() {
        if (!this._statusBar)
            return;
        this._statusBar.visible = false;
        this._statusBar.remove_style_class_name('nomon-command-status-bar-success');
        this._statusBar.remove_style_class_name('nomon-command-status-bar-error');
        this._statusLabel?.set_text('');
    }

    setActiveCategory(category) {
        if (this._prefixPill) {
            if (category) {
                this._prefixPill.set_text(getCategoryLabel(category));
                this._prefixPill.visible = true;
            } else {
                this._prefixPill.set_text('');
                this._prefixPill.visible = false;
            }
        }

        for (const [cat, chip] of this._hintChips.entries()) {
            if (cat === category)
                chip.add_style_class_name('nomon-command-hint-chip-active');
            else
                chip.remove_style_class_name('nomon-command-hint-chip-active');
        }
    }

    setResults(results = [], {query = '', parsed = null, activeCategories = null} = {}) {
        if (!this._resultsList)
            return;

        this._results = Array.isArray(results) ? results : [];
        this._rowActors = [];
        this._resultsList.destroy_all_children();

        if (this._results.length === 0) {
            this._selectedIndex = -1;
            this._scrollView.visible = false;
            this._emptyBox.visible = true;
            const emptyState = resolveCommandEmptyState(parsed ?? query, {
                activeCategories: activeCategories ?? this._availableCategories,
            });
            this._emptyTitle.set_text(emptyState.title);
            this._emptySubtitle.set_text(emptyState.subtitle);
            return;
        }

        this._emptyBox.visible = false;
        this._scrollView.visible = true;

        for (let i = 0; i < this._results.length; i++) {
            const item = this._results[i];
            const row = this._createResultRow(item, i);
            this._rowActors.push(row);
            this._resultsList.add_child(row);
        }

        this.setSelectedIndex(0);
    }

    _createResultRow(item, index) {
        const badgeText = item.badge || getCategoryLabel(item.category);
        const accessibleParts = [item.title];
        if (item.subtitle)
            accessibleParts.push(item.subtitle);
        accessibleParts.push(badgeText);

        const row = new St.Button({
            style_class: 'nomon-command-row',
            accessible_name: accessibleParts.join(', '),
            reactive: true,
            can_focus: false,
            x_expand: true,
        });

        const content = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 10px;',
        });

        let iconActor = null;
        if (item.app && typeof item.app.create_icon_texture === 'function') {
            try {
                iconActor = item.app.create_icon_texture(22);
            } catch {
                iconActor = null;
            }
        }
        if (!iconActor) {
            iconActor = new St.Icon({
                style_class: 'nomon-command-row-icon',
                icon_name: item.iconName || 'system-run-symbolic',
                y_align: Clutter.ActorAlign.CENTER,
            });
        }
        content.add_child(iconActor);

        const textBox = new St.BoxLayout({
            style_class: 'nomon-command-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleLabel = new St.Label({
            style_class: 'nomon-command-row-title',
            text: item.title,
            x_align: Clutter.ActorAlign.START,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(titleLabel);

        if (item.subtitle) {
            const subLabel = new St.Label({
                style_class: 'nomon-command-row-subtitle',
                text: item.subtitle,
                x_align: Clutter.ActorAlign.START,
            });
            subLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textBox.add_child(subLabel);
        }
        content.add_child(textBox);

        const badgeLabel = new St.Label({
            style_class: 'nomon-command-row-badge',
            text: item.badge || getCategoryLabel(item.category),
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(badgeLabel);

        row.set_child(content);

        row.connect('enter-event', () => {
            this.setSelectedIndex(index);
            return Clutter.EVENT_PROPAGATE;
        });
        row.connect('clicked', () => {
            this.setSelectedIndex(index);
            this._onExecuteItem?.(item);
        });

        return row;
    }

    moveSelection(delta) {
        if (this._results.length === 0)
            return;
        const count = this._results.length;
        const next = this._selectedIndex < 0
            ? 0
            : (this._selectedIndex + delta + count) % count;
        this.setSelectedIndex(next);
    }

    setSelectedIndex(index) {
        if (index < 0 || index >= this._rowActors.length) {
            this._selectedIndex = -1;
            return;
        }
        if (this._selectedIndex >= 0 && this._selectedIndex < this._rowActors.length)
            this._rowActors[this._selectedIndex].remove_style_class_name('nomon-command-row-selected');

        this._selectedIndex = index;
        const activeRow = this._rowActors[index];
        activeRow.add_style_class_name('nomon-command-row-selected');
        this._ensureRowVisible(activeRow);
    }

    _ensureRowVisible(row) {
        try {
            const vscroll = this._scrollView?.get_vscroll_bar?.();
            const adjustment = vscroll?.get_adjustment?.();
            if (!adjustment || !row)
                return;
            const box = row.get_allocation_box();
            const current = adjustment.get_value();
            const page = adjustment.get_page_size();
            if (box.y1 < current)
                adjustment.set_value(box.y1);
            else if (box.y2 > current + page)
                adjustment.set_value(box.y2 - page);
        } catch {
            // Optional scroll adjustment
        }
    }

    getSelectedItem() {
        if (this._selectedIndex < 0 || this._selectedIndex >= this._results.length)
            return null;
        return this._results[this._selectedIndex];
    }

    clearQuery() {
        if (!this._searchEntry)
            return;
        this._suppressQuerySignal = true;
        try {
            this._searchEntry.set_text('');
        } finally {
            this._suppressQuerySignal = false;
        }
    }

    _positionInWorkArea(workArea) {
        if (!this._root || !workArea)
            return;
        const scale = getStageScaleFactor(St, global.stage);
        const width = Math.min(Math.round(PALETTE_BASE_WIDTH * scale), Math.max(320, workArea.width - PALETTE_EDGE_PADDING * 2));
        const height = Math.min(Math.round(PALETTE_APPROX_HEIGHT * scale), Math.max(240, workArea.height - PALETTE_EDGE_PADDING * 2));
        const idealX = workArea.x + (workArea.width - width) / 2;
        const idealY = workArea.y + Math.round(workArea.height * 0.16);
        const {x, y} = clampRectToWorkArea({
            x: idealX,
            y: idealY,
            width,
            height,
            workArea,
            padding: PALETTE_EDGE_PADDING,
        });
        this._root.set_position(x, y);
    }

    open(workArea) {
        if (!this._root)
            return;
        this._lastWorkArea = workArea;
        this._visible = true;
        this._positionInWorkArea(workArea);
        animatePopupOpen(this._root, {
            St,
            Clutter,
            openScale: 0.96,
            duration: NOMON_MOTION.fastMs ?? 160,
        });
    }

    close() {
        if (!this._root || !this._visible)
            return;
        this._visible = false;
        animatePopupClose(this._root, {
            St,
            Clutter,
            closeScale: 0.96,
            duration: NOMON_MOTION.microMs ?? 120,
            isVisible: () => this._visible,
        });
    }
}
