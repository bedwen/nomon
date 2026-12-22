/**
 * extensions/clip/ui/clipPaletteView.js
 *
 * Obsidian floating clipboard history & pinned snippet palette built with
 * Clutter/St. Zero workspace struts, GPU-only animations (`scale_x`,
 * `scale_y`, `opacity`), plain-text labels (no Pango markup), full keyboard
 * navigation, and zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {resolveEmptyStateMessage} from '../logic/clipStore.js';
import {resolveItemPreviewModel} from '../logic/imagePreview.js';
import {computePaletteRect} from '../logic/paletteGeometry.js';

const CHROME_OPTIONS = {
    affectsStruts: false,
    trackFullscreen: false,
};

const FILTER_TABS = [
    {id: 'all', label: 'All'},
    {id: 'pinned', label: 'Pinned'},
    {id: 'images', label: 'Images'},
    {id: 'links', label: 'Links'},
    {id: 'colors', label: 'Colors'},
];

function safePathToFileUri(imagePath) {
    try {
        return Gio.File.new_for_path(imagePath).get_uri();
    } catch {
        return null;
    }
}

function formatMeta(item) {
    const parts = [];
    if (item.pinned)
        parts.push('Pinned');
    if (item.kind === 'url' && item.host)
        parts.push(item.host);
    else if (item.kind === 'color' && item.colorValue)
        parts.push('Color');
    else if (item.kind === 'image')
        parts.push('PNG');
    else if (item.kind === 'files')
        parts.push(`${item.uris?.length ?? 1} file(s)`);
    else if (item.kind === 'code')
        parts.push('Code');
    else
        parts.push('Text');

    if (item.byteSize > 0 && item.kind !== 'image')
        parts.push(`${item.byteSize} B`);

    return parts.join(' · ');
}

export class ClipPaletteView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(query: string) => void} callbacks.onQueryChanged
     * @param {(tab: string) => void} callbacks.onTabChanged
     * @param {(item: object) => void} callbacks.onSelectItem
     * @param {(item: object) => void} callbacks.onTogglePin
     * @param {(item: object) => void} callbacks.onDeleteItem
     * @param {(item: object) => void} callbacks.onSendToNomonFile
     * @param {(imageFile: string) => (string|null)} [callbacks.resolveImagePath]
     * @param {() => void} callbacks.onToggleIncognito
     * @param {() => void} callbacks.onClearUnpinned
     * @param {() => void} callbacks.onDismiss
     */
    constructor(tracker, callbacks) {
        this._tracker = tracker;
        this._callbacks = callbacks;
        this._rowScope = null;
        this._visible = false;
        this._items = [];
        this._rowActors = [];
        this._selectedIndex = 0;
        this._activeTab = 'all';
        this._autoPaste = false;
        this._lastWorkArea = null;
        this._chipButtons = new Map();

        this._buildActors();
        this._tracker.addCleanup(() => this._destroy());
    }

    get isVisible() {
        return this._visible;
    }

    get actor() {
        return this._root;
    }

    get searchEntry() {
        return this._searchEntry;
    }

    _buildActors() {
        this._root = new St.BoxLayout({
            style_class: 'nomon-clip-palette',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
        });
        this._root.set_pivot_point(0.5, 0.5);
        this._root.set_scale(0.92, 0.92);

        // Header: search entry + incognito toggle + clear unpinned
        const header = new St.BoxLayout({
            style_class: 'nomon-clip-header',
            orientation: Clutter.Orientation.HORIZONTAL,
        });

        this._searchEntry = new St.Entry({
            style_class: 'nomon-clip-search',
            hint_text: 'Search clipboard & snippets…',
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        header.add_child(this._searchEntry);

        this._incognitoBtn = new St.Button({
            style_class: 'nomon-clip-icon-btn',
            accessible_name: 'Toggle incognito mode',
            can_focus: false,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'security-high-symbolic', icon_size: 14}),
        });
        header.add_child(this._incognitoBtn);

        this._clearBtn = new St.Button({
            style_class: 'nomon-clip-icon-btn',
            accessible_name: 'Clear unpinned items',
            can_focus: false,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'user-trash-symbolic', icon_size: 14}),
        });
        header.add_child(this._clearBtn);
        this._root.add_child(header);

        // Incognito warning strip
        this._incognitoBanner = new St.BoxLayout({
            style_class: 'nomon-clip-incognito-banner',
            orientation: Clutter.Orientation.HORIZONTAL,
            visible: false,
        });
        this._incognitoBanner.add_child(new St.Label({
            style_class: 'nomon-clip-incognito-label',
            text: 'Incognito active — new copies are not recorded',
        }));
        this._root.add_child(this._incognitoBanner);

        // Filter chip bar
        const chipsRow = new St.BoxLayout({
            style_class: 'nomon-clip-chips',
            orientation: Clutter.Orientation.HORIZONTAL,
        });
        for (const tab of FILTER_TABS) {
            const btn = new St.Button({
                style_class: 'nomon-clip-chip',
                accessible_name: `Filter by ${tab.label}`,
                label: tab.label,
                can_focus: false,
                reactive: true,
            });
            this._tracker.connect(btn, 'clicked', () => {
                this._selectedIndex = 0;
                this._callbacks.onTabChanged?.(tab.id);
            });
            chipsRow.add_child(btn);
            this._chipButtons.set(tab.id, btn);
        }
        this._root.add_child(chipsRow);

        // Scrollable list container
        this._scrollView = new St.ScrollView({
            style_class: 'nomon-clip-scroll',
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._listBox = new St.BoxLayout({
            style_class: 'nomon-clip-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView.set_child(this._listBox);
        this._root.add_child(this._scrollView);

        // Footer hint bar
        const footer = new St.BoxLayout({
            style_class: 'nomon-clip-footer',
            orientation: Clutter.Orientation.HORIZONTAL,
        });
        this._primaryHint = new St.Label({
            style_class: 'nomon-clip-hint',
            text: 'Enter Copy',
        });
        footer.add_child(this._primaryHint);
        footer.add_child(new St.Label({
            style_class: 'nomon-clip-hint',
            text: 'Ctrl+P Pin',
        }));
        footer.add_child(new St.Label({
            style_class: 'nomon-clip-hint',
            text: 'Ctrl+Del Remove',
        }));
        footer.add_child(new St.Label({
            style_class: 'nomon-clip-hint',
            text: 'Esc Close',
        }));
        this._root.add_child(footer);

        // Wire signals
        this._tracker.connect(this._searchEntry.clutter_text, 'text-changed', () => {
            this._selectedIndex = 0;
            this._callbacks.onQueryChanged?.(this._searchEntry.get_text());
        });
        this._tracker.connect(this._searchEntry.clutter_text, 'key-press-event', (_actor, event) =>
            this._onKeyPress(event));
        this._tracker.connect(this._root, 'key-press-event', (_actor, event) =>
            this._onKeyPress(event));
        this._tracker.connect(this._incognitoBtn, 'clicked', () =>
            this._callbacks.onToggleIncognito?.());
        this._tracker.connect(this._clearBtn, 'clicked', () =>
            this._callbacks.onClearUnpinned?.());

        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            if (themeContext) {
                this._tracker.connect(themeContext, 'notify::scale-factor', () => {
                    this._onScaleFactorChanged();
                });
            }
        } catch {
            // Headless safety
        }

        Main.layoutManager.addTopChrome(this._root, CHROME_OPTIONS);
    }

    _getScaleFactor() {
        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            const factor = themeContext?.scale_factor ?? 1;
            return Number.isFinite(factor) && factor > 0 ? factor : 1;
        } catch {
            return 1;
        }
    }

    _applyLayout(workArea) {
        if (!this._root || !workArea)
            return;
        const rect = computePaletteRect(workArea, {
            scaleFactor: this._getScaleFactor(),
        });
        this._root.set_position(rect.x, rect.y);
        this._root.set_size(rect.width, rect.height);
    }

    _onScaleFactorChanged() {
        if (this._visible && this._lastWorkArea)
            this._applyLayout(this._lastWorkArea);
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return true;
        }
    }

    open(workArea, {incognito = false, autoPaste = false} = {}) {
        this._lastWorkArea = workArea;
        this._selectedIndex = 0;
        this._applyLayout(workArea);
        this._searchEntry.set_text('');
        this.setIncognito(incognito);
        this.setAutoPasteLabel(autoPaste);

        this._visible = true;
        this._root.remove_all_transitions();
        this._root.show();

        if (this._animationsEnabled()) {
            this._root.opacity = 0;
            this._root.set_scale(0.92, 0.92);
            this._root.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: NOMON_MOTION.transitionMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
        } else {
            this._root.opacity = 255;
            this._root.set_scale(1, 1);
        }
    }

    close() {
        if (!this._visible)
            return;

        this._visible = false;
        this._root.remove_all_transitions();

        if (this._animationsEnabled()) {
            this._root.ease({
                opacity: 0,
                scale_x: 0.94,
                scale_y: 0.94,
                duration: NOMON_MOTION.microMs,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!this._visible && this._root)
                        this._root.hide();
                },
            });
        } else {
            this._root.opacity = 0;
            this._root.set_scale(1, 1);
            this._root.hide();
        }
    }

    setIncognito(enabled) {
        const isEnabled = Boolean(enabled);
        if (!this._incognitoBanner || !this._incognitoBtn)
            return;
        this._incognitoBanner.visible = isEnabled;
        this._incognitoBtn.accessible_name = isEnabled
            ? 'Disable incognito mode'
            : 'Enable incognito mode';
        if (isEnabled)
            this._incognitoBtn.add_style_class_name('nomon-clip-icon-btn-active');
        else
            this._incognitoBtn.remove_style_class_name('nomon-clip-icon-btn-active');
    }

    setAutoPasteLabel(autoPaste) {
        this._autoPaste = Boolean(autoPaste);
        this._primaryHint.set_text(this._autoPaste ? 'Enter Paste' : 'Enter Copy');
    }

    setActiveTab(tabId) {
        this._activeTab = tabId;
        for (const [id, btn] of this._chipButtons.entries()) {
            if (id === tabId)
                btn.add_style_class_name('nomon-clip-chip-active');
            else
                btn.remove_style_class_name('nomon-clip-chip-active');
        }
    }

    renderItems(items = [], {query = null, tab = null} = {}) {
        this._rowScope?.dispose();
        this._rowScope = this._tracker.createScope();
        this._listBox.destroy_all_children();
        this._rowActors = [];
        this._items = Array.isArray(items) ? items : [];
        this._selectedIndex = Math.min(this._selectedIndex, Math.max(0, this._items.length - 1));

        if (this._items.length === 0) {
            const activeQuery = query !== null ? query : (this._searchEntry?.get_text?.() ?? '');
            const activeTab = tab !== null ? tab : this._activeTab;
            const empty = new St.BoxLayout({
                style_class: 'nomon-clip-empty',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            empty.add_child(new St.Icon({
                icon_name: 'edit-paste-symbolic',
                style_class: 'nomon-clip-empty-icon',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            empty.add_child(new St.Label({
                style_class: 'nomon-clip-empty-label',
                text: resolveEmptyStateMessage({query: activeQuery, tab: activeTab}),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._listBox.add_child(empty);
            return;
        }

        for (let i = 0; i < this._items.length; i++) {
            const item = this._items[i];
            const row = this._buildItemRow(item, i);
            this._listBox.add_child(row);
            this._rowActors.push(row);
        }

        this._syncSelectionClasses();
    }

    _buildItemRow(item, index) {
        const row = new St.BoxLayout({
            style_class: 'nomon-clip-item',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            track_hover: true,
            x_expand: true,
        });

        // Leading swatch (colors), thumbnail (images), or symbolic icon
        const preview = resolveItemPreviewModel(item, {
            resolveImagePath: this._callbacks.resolveImagePath,
            pathToFileUri: safePathToFileUri,
        });
        if (preview.type === 'color') {
            const swatch = new St.Widget({
                style_class: 'nomon-clip-swatch',
                y_align: Clutter.ActorAlign.CENTER,
                style: `background-color: ${preview.colorValue};`,
            });
            row.add_child(swatch);
        } else if (preview.type === 'image') {
            const thumb = new St.Widget({
                style_class: 'nomon-clip-thumb',
                y_align: Clutter.ActorAlign.CENTER,
                style: preview.style,
            });
            row.add_child(thumb);
        } else {
            row.add_child(new St.Icon({
                icon_name: preview.iconName,
                style_class: 'nomon-clip-item-icon',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        // Plain-text preview (never Pango markup!)
        const textCol = new St.BoxLayout({
            style_class: 'nomon-clip-item-text-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        textCol.add_child(new St.Label({
            style_class: 'nomon-clip-item-preview',
            text: item.preview || item.text || '',
        }));
        textCol.add_child(new St.Label({
            style_class: 'nomon-clip-item-meta',
            text: formatMeta(item),
        }));
        row.add_child(textCol);

        // Row action buttons
        const actions = new St.BoxLayout({
            style_class: 'nomon-clip-row-actions',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const pinBtn = new St.Button({
            style_class: item.pinned
                ? 'nomon-clip-row-btn nomon-clip-row-btn-pinned'
                : 'nomon-clip-row-btn',
            accessible_name: item.pinned ? 'Unpin item' : 'Pin item',
            can_focus: false,
            reactive: true,
            child: new St.Icon({icon_name: 'view-pin-symbolic', icon_size: 14}),
        });
        this._rowScope.connect(pinBtn, 'clicked', () => {
            this._callbacks.onTogglePin?.(item);
        });
        actions.add_child(pinBtn);

        if (item.kind === 'files' || item.kind === 'image') {
            const sendBtn = new St.Button({
                style_class: 'nomon-clip-row-btn',
                accessible_name: 'Open with Nomon File',
                can_focus: false,
                reactive: true,
                child: new St.Icon({icon_name: 'document-save-symbolic', icon_size: 14}),
            });
            this._rowScope.connect(sendBtn, 'clicked', () => {
                this._callbacks.onSendToNomonFile?.(item);
            });
            actions.add_child(sendBtn);
        }

        const delBtn = new St.Button({
            style_class: 'nomon-clip-row-btn nomon-clip-row-btn-delete',
            accessible_name: 'Delete item',
            can_focus: false,
            reactive: true,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
        });
        this._rowScope.connect(delBtn, 'clicked', () => {
            this._callbacks.onDeleteItem?.(item);
        });
        actions.add_child(delBtn);

        row.add_child(actions);

        this._rowScope.connect(row, 'button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            const source = event.get_source?.();
            if (source && (source === actions || actions.contains(source)))
                return Clutter.EVENT_PROPAGATE;
            this._selectedIndex = index;
            this._syncSelectionClasses();
            this._callbacks.onSelectItem?.(item);
            return Clutter.EVENT_STOP;
        });

        return row;
    }

    _scrollSelectedIntoView() {
        const row = this._rowActors[this._selectedIndex];
        const vadj = this._scrollView?.vadjustment;
        if (!row || !vadj)
            return;
        try {
            const box = row.get_allocation_box();
            const top = box.y1;
            const bottom = box.y2;
            const viewTop = vadj.value;
            const viewBottom = viewTop + vadj.page_size;
            if (top < viewTop)
                vadj.value = top;
            else if (bottom > viewBottom)
                vadj.value = Math.max(0, bottom - vadj.page_size);
        } catch {
            // Unallocated actor safety
        }
    }

    _syncSelectionClasses() {
        for (let i = 0; i < this._rowActors.length; i++) {
            const row = this._rowActors[i];
            if (i === this._selectedIndex)
                row.add_style_class_name('nomon-clip-item-selected');
            else
                row.remove_style_class_name('nomon-clip-item-selected');
        }
        this._scrollSelectedIntoView();
    }

    _onKeyPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);

        if (sym === Clutter.KEY_Escape) {
            this._callbacks.onDismiss?.();
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Down && this._items.length > 0) {
            this._selectedIndex = Math.min(this._items.length - 1, this._selectedIndex + 1);
            this._syncSelectionClasses();
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Up && this._items.length > 0) {
            this._selectedIndex = Math.max(0, this._selectedIndex - 1);
            this._syncSelectionClasses();
            return Clutter.EVENT_STOP;
        }

        if ((sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) && this._items.length > 0) {
            const item = this._items[this._selectedIndex];
            if (item)
                this._callbacks.onSelectItem?.(item);
            return Clutter.EVENT_STOP;
        }

        if (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P) && this._items.length > 0) {
            const item = this._items[this._selectedIndex];
            if (item)
                this._callbacks.onTogglePin?.(item);
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Delete && ctrl && this._items.length > 0) {
            const item = this._items[this._selectedIndex];
            if (item)
                this._callbacks.onDeleteItem?.(item);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _destroy() {
        this._visible = false;
        this._rowScope?.dispose();
        this._rowScope = null;
        if (this._root) {
            this._root.remove_all_transitions();
            this._root.set_scale(1, 1);
            try {
                Main.layoutManager.removeChrome(this._root);
            } catch {
                // Already removed
            }
            this._root.destroy();
            this._root = null;
        }
        this._searchEntry = null;
        this._incognitoBtn = null;
        this._clearBtn = null;
        this._incognitoBanner = null;
        this._scrollView = null;
        this._listBox = null;
        this._primaryHint = null;
        this._lastWorkArea = null;
        this._rowActors = [];
        this._chipButtons.clear();
    }
}
