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

import Atk from 'gi://Atk';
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
import {
    computeCommandRowReconciliationPlan,
    shouldResetCommandScroll,
} from '../logic/commandRowReconciler.js';

const PALETTE_BASE_WIDTH = 620;
const PALETTE_APPROX_HEIGHT = 480;
const PALETTE_EDGE_PADDING = 16;
const PALETTE_MAX_SCROLL_HEIGHT = 410;
const PALETTE_CHROME_RESERVE_HEIGHT = 170;
const PAGE_NAVIGATION_STEP = 5;
const APP_ICON_SIZE = 22;
const APP_ICON_CACHE_LIMIT = 256;

export class CommandPaletteView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(query: string) => void} callbacks.onQueryChanged
     * @param {(item: object) => void} callbacks.onExecuteItem
     * @param {(query: string) => void} [callbacks.onActivate]
     * @param {() => void} callbacks.onDismiss
     */
    constructor(tracker, {onQueryChanged, onExecuteItem, onActivate = null, onDismiss, translator = null}) {
        this._tracker = tracker;
        this._onQueryChanged = onQueryChanged;
        this._onExecuteItem = onExecuteItem;
        this._onActivate = onActivate;
        this._onDismiss = onDismiss;
        this._t = typeof translator === 'function'
            ? translator
            : (typeof translator?.t === 'function' ? translator.t : s => s);

        this._visible = false;
        this._results = [];
        this._selectedIndex = -1;
        this._selectedRowActor = null;
        this._rowActors = [];
        this._rowEntries = new Map();
        this._renderedEntries = [];
        this._appIconCache = new Map();
        this._lastScrollContext = null;
        this._pointerSelectionAllowed = false;
        this._lastPointerCoords = null;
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
            this._clearResults();
            this._appIconCache.clear();
            this._hintChips.clear();
            this._lastPointerCoords = null;
            this._pointerSelectionAllowed = false;
            destroyTopChromeActor(this._root, Main.layoutManager);
            this._root = null;
            this._searchEntry = null;
            this._scrollView = null;
            this._resultsList = null;
            this._hintsRow = null;
            this._prefixPill = null;
            this._emptyBox = null;
            this._statusBar = null;
            this._statusIcon = null;
            this._statusLabel = null;
            this._selectedRowActor = null;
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
            accessible_role: Atk.Role.DIALOG,
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._root.set_pivot_point(0.5, 0.15);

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
            accessible_name: this._t('Command search'),
            accessible_role: Atk.Role.ENTRY,
            hint_text: this._t('Type an app, window, math (2+2), unit (10 km to mi), or action…'),
            can_focus: true,
            x_expand: true,
        });
        this._searchRow.add_child(this._searchEntry);
        this._root.add_child(this._searchRow);

        // Category prefix hint chips
        this._hintsRow = new St.BoxLayout({
            style_class: 'nomon-command-hints-row',
            accessible_name: 'Category filters',
            accessible_role: Atk.Role.TOOL_BAR,
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        for (const hint of CATEGORY_PREFIX_HINTS) {
            const chip = new St.Button({
                style_class: 'nomon-command-hint-chip',
                accessible_name: `Filter by ${hint.label} (${hint.prefix})`,
                accessible_role: Atk.Role.TOGGLE_BUTTON,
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
            accessible_name: 'Command results',
            accessible_role: Atk.Role.LIST,
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            x_expand: true,
        });
        this._tracker.connect(this._resultsList, 'motion-event', (_actor, event) => {
            return this._handlePointerMotion(event);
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
            text: this._t('No matching commands'),
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptySubtitle = new St.Label({
            style_class: 'nomon-command-empty-subtitle',
            text: this._t('Try an app name, math expression, unit conversion, or prefix like w: or s:'),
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
            text: this._t('↑↓ Navigate   ↵ Execute / Copy   Esc Close'),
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

    _armPointerGuard() {
        this._pointerSelectionAllowed = false;
        try {
            const coords = global.get_pointer?.();
            if (Array.isArray(coords) && coords.length >= 2 &&
                Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
                this._lastPointerCoords = {x: coords[0], y: coords[1]};
                return;
            }
        } catch {
            // Headless safety
        }
        this._lastPointerCoords = null;
    }

    _handlePointerMotion(event) {
        const coords = event?.get_coords?.();
        if (!Array.isArray(coords) || coords.length < 2)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = coords;
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return Clutter.EVENT_PROPAGATE;
        if (!this._lastPointerCoords ||
            Math.abs(x - this._lastPointerCoords.x) >= 1 ||
            Math.abs(y - this._lastPointerCoords.y) >= 1) {
            this._lastPointerCoords = {x, y};
            this._pointerSelectionAllowed = true;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _handleKeyPress(event) {
        const symbol = event?.get_key_symbol?.();
        const state = event?.get_state?.() ?? 0;
        const ctrlPressed = Boolean(state & (Clutter.ModifierType?.CONTROL_MASK ?? 0));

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
        if (symbol === Clutter.KEY_Page_Up) {
            this.moveSelectionByPage(-PAGE_NAVIGATION_STEP);
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Page_Down) {
            this.moveSelectionByPage(PAGE_NAVIGATION_STEP);
            return Clutter.EVENT_STOP;
        }
        if (ctrlPressed && symbol === Clutter.KEY_Home) {
            if (this._results.length > 0)
                this.setSelectedIndex(0, {fromKeyboard: true});
            return Clutter.EVENT_STOP;
        }
        if (ctrlPressed && symbol === Clutter.KEY_End) {
            if (this._results.length > 0)
                this.setSelectedIndex(this._results.length - 1, {fromKeyboard: true});
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (typeof this._onActivate === 'function') {
                this._onActivate(this._searchEntry?.get_text?.() ?? '');
            } else {
                const selected = this.getSelectedItem();
                if (selected)
                    this._onExecuteItem?.(selected);
            }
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
            const isActive = cat === category;
            if (isActive) {
                chip.add_style_class_name('nomon-command-hint-chip-active');
                try {
                    chip.add_accessible_state(Atk.StateType.SELECTED);
                } catch {
                    // Headless safety
                }
            } else {
                chip.remove_style_class_name('nomon-command-hint-chip-active');
                try {
                    chip.remove_accessible_state(Atk.StateType.SELECTED);
                } catch {
                    // Headless safety
                }
            }
        }
    }

    _destroyRowEntry(id) {
        const entry = this._rowEntries.get(id);
        if (!entry)
            return;
        this._rowEntries.delete(id);
        if (this._selectedRowActor === entry.actor)
            this._selectedRowActor = null;
        try {
            entry.scope?.dispose();
        } catch {
            // Already disposed
        }
        try {
            entry.actor?.destroy?.();
        } catch {
            // Already destroyed
        }
    }

    _clearResults() {
        for (const id of Array.from(this._rowEntries.keys()))
            this._destroyRowEntry(id);
        this._rowEntries.clear();
        this._renderedEntries = [];
        this._rowActors = [];
        this._results = [];
        this._selectedIndex = -1;
        this._selectedRowActor = null;
        this._lastScrollContext = null;
        this._resetScrollPosition();
        if (this._emptyBox)
            this._emptyBox.visible = false;
        if (this._scrollView)
            this._scrollView.visible = false;
    }

    _resetScrollPosition() {
        const vadj = this._scrollView?.vadjustment;
        if (!vadj)
            return;
        try {
            vadj.value = 0;
        } catch {
            // Headless safety
        }
    }

    _resolveAppGIcon(item) {
        if (!item?.app)
            return null;

        const appId = typeof item.appId === 'string' && item.appId
            ? item.appId
            : (typeof item.app.get_id === 'function' ? item.app.get_id() : null);

        if (appId && this._appIconCache.has(appId))
            return this._appIconCache.get(appId);

        let gicon = null;
        try {
            if (typeof item.app.get_icon === 'function')
                gicon = item.app.get_icon();
            if (!gicon && typeof item.app.get_app_info === 'function')
                gicon = item.app.get_app_info()?.get_icon?.() ?? null;
        } catch {
            gicon = null;
        }

        if (appId) {
            if (this._appIconCache.size >= APP_ICON_CACHE_LIMIT)
                this._appIconCache.clear();
            this._appIconCache.set(appId, gicon ?? null);
        }

        return gicon ?? null;
    }

    _resolveIconSpec(item) {
        const appId = typeof item.appId === 'string' && item.appId
            ? item.appId
            : (typeof item.app?.get_id === 'function' ? item.app.get_id() : '');
        const gicon = this._resolveAppGIcon(item);

        if (gicon)
            return {kind: 'gicon', iconKey: `gicon:${appId || item.id}`, gicon};

        if (item.app && typeof item.app.create_icon_texture === 'function')
            return {kind: 'texture', iconKey: `tex:${appId || item.id}`, app: item.app};

        const iconName = item.iconName || 'system-run-symbolic';
        return {kind: 'name', iconKey: `name:${iconName}`, iconName};
    }

    _createIconDescriptor(item, spec = null) {
        const resolved = spec ?? this._resolveIconSpec(item);

        if (resolved.kind === 'gicon') {
            return {
                iconKey: resolved.iconKey,
                actor: new St.Icon({
                    style_class: 'nomon-command-row-icon',
                    gicon: resolved.gicon,
                    icon_size: APP_ICON_SIZE,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
            };
        }

        if (resolved.kind === 'texture') {
            try {
                const texture = resolved.app.create_icon_texture(APP_ICON_SIZE);
                if (texture) {
                    return {
                        iconKey: resolved.iconKey,
                        actor: texture,
                    };
                }
            } catch {
                // Fall back to symbolic icon
            }
        }

        const iconName = item.iconName || 'system-run-symbolic';
        return {
            iconKey: `name:${iconName}`,
            actor: new St.Icon({
                style_class: 'nomon-command-row-icon',
                icon_name: iconName,
                icon_size: APP_ICON_SIZE,
                y_align: Clutter.ActorAlign.CENTER,
            }),
        };
    }

    _formatRowAccessibleName(item) {
        const badgeText = item.badge || getCategoryLabel(item.category);
        const accessibleParts = [item.title];
        if (item.subtitle)
            accessibleParts.push(item.subtitle);
        accessibleParts.push(badgeText);
        return accessibleParts.join(', ');
    }

    setResults(results = [], {query = '', parsed = null, activeCategories = null} = {}) {
        if (!this._resultsList)
            return;

        this._armPointerGuard();

        const nextContext = {
            query: typeof query === 'string' ? query : '',
            category: parsed?.category ?? null,
        };
        const resetScroll = shouldResetCommandScroll(this._lastScrollContext, nextContext);

        this._results = Array.isArray(results) ? results : [];

        if (this._results.length === 0) {
            this._clearResults();
            this._lastScrollContext = nextContext;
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

        const plan = computeCommandRowReconciliationPlan(this._renderedEntries, this._results);
        for (const removedId of plan.removedIds)
            this._destroyRowEntry(removedId);

        const nextRenderedEntries = [];
        const nextRowActors = [];

        for (const op of plan.operations) {
            let entry;
            if (op.action === 'create') {
                entry = this._createResultRow(op.item, op.index, op.signature);
                this._rowEntries.set(op.id, entry);
                this._resultsList.insert_child_at_index(entry.actor, op.index);
            } else {
                entry = this._rowEntries.get(op.id);
                entry.item = op.item;
                entry.index = op.index;
                entry.signature = op.signature;
                if (op.changed)
                    this._updateResultRow(entry, op.item);
                if (op.moved)
                    this._resultsList.set_child_at_index(entry.actor, op.index);
            }

            nextRenderedEntries.push(entry);
            nextRowActors.push(entry.actor);
        }

        this._renderedEntries = nextRenderedEntries;
        this._rowActors = nextRowActors;
        this._lastScrollContext = nextContext;

        if (resetScroll)
            this._resetScrollPosition();

        this.setSelectedIndex(0);
    }

    _createResultRow(item, index, signature = '') {
        const badgeText = item.badge || getCategoryLabel(item.category);
        const accessibleParts = [item.title];
        if (item.subtitle)
            accessibleParts.push(item.subtitle);
        accessibleParts.push(badgeText);

        const rowScope = this._tracker.createScope();
        const row = new St.Button({
            style_class: 'nomon-command-row',
            accessible_name: accessibleParts.join(', '),
            accessible_role: Atk.Role.LIST_ITEM,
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

        const {actor: iconActor, iconKey} = this._createIconDescriptor(item);
        content.add_child(iconActor);

        const textBox = new St.BoxLayout({
            style_class: 'nomon-command-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleLabel = new St.Label({
            style_class: 'nomon-command-row-title',
            text: item.title || '',
            x_align: Clutter.ActorAlign.START,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(titleLabel);

        const subLabel = new St.Label({
            style_class: 'nomon-command-row-subtitle',
            text: item.subtitle || '',
            visible: Boolean(item.subtitle),
            x_align: Clutter.ActorAlign.START,
        });
        subLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textBox.add_child(subLabel);
        content.add_child(textBox);

        const badgeLabel = new St.Label({
            style_class: 'nomon-command-row-badge',
            text: badgeText,
            y_align: Clutter.ActorAlign.CENTER,
        });
        content.add_child(badgeLabel);

        row.set_child(content);

        const entry = {
            id: item.id,
            item,
            index,
            signature,
            scope: rowScope,
            actor: row,
            content,
            iconActor,
            iconKey,
            titleLabel,
            subLabel,
            badgeLabel,
        };

        rowScope.connect(row, 'enter-event', (_actor, event) => {
            if (!this._pointerSelectionAllowed) {
                const coords = event?.get_coords?.();
                if (!Array.isArray(coords) || coords.length < 2 || !this._lastPointerCoords ||
                    (Math.abs(coords[0] - this._lastPointerCoords.x) < 1 &&
                     Math.abs(coords[1] - this._lastPointerCoords.y) < 1))
                    return Clutter.EVENT_PROPAGATE;
                this._lastPointerCoords = {x: coords[0], y: coords[1]};
                this._pointerSelectionAllowed = true;
            }
            this.setSelectedIndex(entry.index, {fromPointer: true});
            return Clutter.EVENT_PROPAGATE;
        });
        rowScope.connect(row, 'clicked', () => {
            this.setSelectedIndex(entry.index, {fromPointer: true});
            this._onExecuteItem?.(entry.item);
        });

        return entry;
    }

    _updateResultRow(entry, item) {
        if (!entry || !item)
            return;

        const badgeText = item.badge || getCategoryLabel(item.category);
        entry.titleLabel.set_text(item.title || '');
        entry.subLabel.set_text(item.subtitle || '');
        entry.subLabel.visible = Boolean(item.subtitle);
        entry.badgeLabel.set_text(badgeText);
        entry.actor.accessible_name = this._formatRowAccessibleName(item);

        const nextSpec = this._resolveIconSpec(item);
        if (nextSpec.iconKey !== entry.iconKey) {
            const {actor: nextIconActor, iconKey: nextIconKey} = this._createIconDescriptor(item, nextSpec);
            const oldIcon = entry.iconActor;
            entry.content.remove_child(oldIcon);
            entry.content.insert_child_at_index(nextIconActor, 0);
            try {
                oldIcon?.destroy?.();
            } catch {
                // Already destroyed
            }
            entry.iconActor = nextIconActor;
            entry.iconKey = nextIconKey;
        }
    }

    moveSelection(delta) {
        if (this._results.length === 0)
            return;
        const count = this._results.length;
        const next = this._selectedIndex < 0
            ? 0
            : (this._selectedIndex + delta + count) % count;
        this.setSelectedIndex(next, {fromKeyboard: true});
    }

    moveSelectionByPage(step) {
        if (this._results.length === 0)
            return;
        const current = this._selectedIndex < 0 ? 0 : this._selectedIndex;
        const next = Math.min(Math.max(current + step, 0), this._results.length - 1);
        this.setSelectedIndex(next, {fromKeyboard: true});
    }

    setSelectedIndex(index, {fromKeyboard = false, fromPointer = false} = {}) {
        if (fromKeyboard)
            this._armPointerGuard();

        if (this._selectedRowActor) {
            try {
                this._selectedRowActor.remove_style_class_name('nomon-command-row-selected');
                this._selectedRowActor.remove_accessible_state(Atk.StateType.SELECTED);
            } catch {
                // Row may have been destroyed
            }
            this._selectedRowActor = null;
        }

        if (index < 0 || index >= this._rowActors.length) {
            this._selectedIndex = -1;
            return;
        }

        this._selectedIndex = index;
        const activeRow = this._rowActors[index];
        this._selectedRowActor = activeRow;
        activeRow.add_style_class_name('nomon-command-row-selected');
        try {
            activeRow.add_accessible_state(Atk.StateType.SELECTED);
        } catch {
            // Headless safety
        }
        if (!fromPointer)
            this._ensureRowVisible(activeRow);
    }

    _ensureRowVisible(row) {
        const vadj = this._scrollView?.vadjustment;
        if (!vadj || !row)
            return;
        try {
            const box = row.get_allocation_box();
            const top = box.y1;
            const bottom = box.y2;
            const current = vadj.value;
            const page = vadj.page_size;
            if (page <= 0)
                return;
            if (top < current)
                vadj.value = Math.max(0, top);
            else if (bottom > current + page)
                vadj.value = Math.max(0, bottom - page);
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
        const maxWidth = Math.max(280, workArea.width - PALETTE_EDGE_PADDING * 2);
        const width = Math.min(Math.round(PALETTE_BASE_WIDTH * scale), maxWidth);
        const maxHeight = Math.max(220, workArea.height - PALETTE_EDGE_PADDING * 2);
        const height = Math.min(Math.round(PALETTE_APPROX_HEIGHT * scale), maxHeight);

        this._root.set_width(width);

        if (this._scrollView) {
            const chromeReserve = Math.round(PALETTE_CHROME_RESERVE_HEIGHT * scale);
            const maxScrollHeight = Math.max(
                120,
                Math.min(Math.round(PALETTE_MAX_SCROLL_HEIGHT * scale), maxHeight - chromeReserve)
            );
            this._scrollView.set_style(`max-height: ${maxScrollHeight}px;`);
        }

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
        this._armPointerGuard();
        this._positionInWorkArea(workArea);
        animatePopupOpen(this._root, {
            St,
            Clutter,
            openScale: 0.96,
            duration: NOMON_MOTION.transitionMs,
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
            onComplete: () => {
                if (!this._visible)
                    this._clearResults();
            },
        });
    }
}
