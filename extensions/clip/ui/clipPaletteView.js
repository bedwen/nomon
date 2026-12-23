/**
 * extensions/clip/ui/clipPaletteView.js
 *
 * Obsidian floating clipboard history & pinned snippet palette built with
 * Clutter/St. Zero workspace struts, GPU-only animations (`scale_x`,
 * `scale_y`, `opacity`), plain-text labels (no Pango markup), full keyboard
 * navigation, and zero `../services/` imports.
 */

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {parseColorLiteral} from '../logic/clipClassifier.js';
import {
    resolveEmptyStateDetails,
    resolveEmptyStateMessage,
    resolveNextTabIndex,
} from '../logic/clipStore.js';
import {KIND_ICONS, resolveItemPreviewModel} from '../logic/imagePreview.js';
import {computePaletteRect} from '../logic/paletteGeometry.js';

const CHROME_OPTIONS = {
    affectsStruts: false,
    trackFullscreen: false,
};

const CLEAR_CONFIRM_TIMEOUT_MS = 4000;
const SEARCH_DEBOUNCE_MS = 50;
const INITIAL_RENDER_BATCH = 20;
const RENDER_CHUNK_SIZE = 20;
const THUMBNAIL_BATCH_SIZE = 4;
const URI_CACHE_MAX_SIZE = 256;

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
        this._incognito = false;
        this._autoPaste = false;
        this._clearArmed = false;
        this._clearArmTimerId = 0;
        this._searchDebounceId = 0;
        this._suppressSearchSignal = false;
        this._renderGen = 0;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._uriCache = new Map();
        this._lastWorkArea = null;
        this._chipButtons = new Map();
        this._tabButtons = [];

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

        this._clearIcon = new St.Icon({icon_name: 'user-trash-symbolic', icon_size: 14});
        this._clearConfirmLabel = new St.Label({
            style_class: 'nomon-clip-clear-confirm-label',
            text: 'Clear?',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const clearContent = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        clearContent.add_child(this._clearIcon);
        clearContent.add_child(this._clearConfirmLabel);

        this._clearBtn = new St.Button({
            style_class: 'nomon-clip-icon-btn',
            accessible_name: 'Clear unpinned items',
            can_focus: true,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: clearContent,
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
            accessible_role: Atk.Role.PAGE_TAB_LIST,
        });
        for (let tabIdx = 0; tabIdx < FILTER_TABS.length; tabIdx++) {
            const tab = FILTER_TABS[tabIdx];
            const btn = new St.Button({
                style_class: 'nomon-clip-chip',
                accessible_name: `Filter by ${tab.label}`,
                accessible_role: Atk.Role.PAGE_TAB,
                label: tab.label,
                can_focus: true,
                track_hover: true,
                toggle_mode: true,
                reactive: true,
            });
            this._tracker.connect(btn, 'clicked', () => {
                this._activateTab(tab.id);
            });
            this._tracker.connect(btn, 'key-press-event', (_actor, event) =>
                this._onTabKeyPress(tabIdx, event));
            chipsRow.add_child(btn);
            this._chipButtons.set(tab.id, btn);
            this._tabButtons.push(btn);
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
            if (this._suppressSearchSignal)
                return;
            this._setClearArmed(false);
            this._selectedIndex = 0;
            this._scheduleQueryChanged(this._searchEntry.get_text());
        });
        this._tracker.connect(this._searchEntry.clutter_text, 'key-press-event', (_actor, event) =>
            this._onSearchKeyPress(event));
        this._tracker.connect(this._root, 'key-press-event', (_actor, event) =>
            this._onKeyPress(event));
        this._tracker.connect(this._incognitoBtn, 'clicked', () => {
            this._setClearArmed(false);
            this._callbacks.onToggleIncognito?.();
        });
        this._tracker.connect(this._clearBtn, 'clicked', () =>
            this._onClearClicked());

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

    _cancelSearchDebounce() {
        if (this._searchDebounceId) {
            this._tracker.removeSource(this._searchDebounceId);
            this._searchDebounceId = 0;
        }
    }

    _scheduleQueryChanged(query) {
        this._cancelSearchDebounce();
        if (!query) {
            this._callbacks.onQueryChanged?.('');
            return;
        }
        this._searchDebounceId = this._tracker.timeout(SEARCH_DEBOUNCE_MS, () => {
            this._searchDebounceId = 0;
            if (!this._tracker.disposed && this._visible)
                this._callbacks.onQueryChanged?.(this._searchEntry?.get_text?.() ?? '');
            return false;
        });
    }

    _setClearArmed(armed) {
        if (this._clearArmTimerId) {
            this._tracker.removeSource(this._clearArmTimerId);
            this._clearArmTimerId = 0;
        }
        const nextArmed = Boolean(armed);
        this._clearArmed = nextArmed;
        if (!this._clearBtn)
            return;

        if (nextArmed) {
            this._clearBtn.add_style_class_name('nomon-clip-clear-confirm');
            this._clearBtn.accessible_name = 'Confirm clear unpinned items';
            if (this._clearIcon)
                this._clearIcon.visible = false;
            if (this._clearConfirmLabel)
                this._clearConfirmLabel.visible = true;
            this._clearArmTimerId = this._tracker.timeout(CLEAR_CONFIRM_TIMEOUT_MS, () => {
                this._clearArmTimerId = 0;
                this._setClearArmed(false);
                return false;
            });
        } else {
            this._clearBtn.remove_style_class_name('nomon-clip-clear-confirm');
            this._clearBtn.accessible_name = 'Clear unpinned items';
            if (this._clearIcon)
                this._clearIcon.visible = true;
            if (this._clearConfirmLabel)
                this._clearConfirmLabel.visible = false;
        }
    }

    _onClearClicked() {
        if (!this._clearArmed) {
            this._setClearArmed(true);
            return;
        }
        this._setClearArmed(false);
        this._callbacks.onClearUnpinned?.();
    }

    _activateTab(tabId) {
        this._setClearArmed(false);
        this._selectedIndex = 0;
        this._callbacks.onTabChanged?.(tabId);
    }

    _focusSearchEntry() {
        try {
            this._searchEntry?.grab_key_focus();
        } catch {
            // Headless safety
        }
    }

    _focusActiveTab() {
        const activeBtn = this._chipButtons.get(this._activeTab) ?? this._tabButtons[0];
        try {
            activeBtn?.grab_key_focus();
        } catch {
            // Headless safety
        }
    }

    _cachedPathToFileUri(imagePath) {
        if (this._uriCache.has(imagePath))
            return this._uriCache.get(imagePath);
        const uri = safePathToFileUri(imagePath);
        if (uri) {
            if (this._uriCache.size >= URI_CACHE_MAX_SIZE) {
                const oldestKey = this._uriCache.keys().next().value;
                if (oldestKey !== undefined)
                    this._uriCache.delete(oldestKey);
            }
            this._uriCache.set(imagePath, uri);
        }
        return uri;
    }

    open(workArea, {incognito = false, autoPaste = false} = {}) {
        this._lastWorkArea = workArea;
        this._selectedIndex = 0;
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        this._applyLayout(workArea);
        this._suppressSearchSignal = true;
        try {
            this._searchEntry.set_text('');
        } finally {
            this._suppressSearchSignal = false;
        }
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
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        if (!this._visible)
            return;

        this._visible = false;
        this._renderGen++;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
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
        this._incognito = isEnabled;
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
            const isActive = id === tabId;
            btn.checked = isActive;
            if (isActive) {
                btn.add_style_class_name('nomon-clip-chip-active');
                try {
                    btn.add_accessible_state(Atk.StateType.SELECTED);
                } catch {
                    // Headless safety
                }
            } else {
                btn.remove_style_class_name('nomon-clip-chip-active');
                try {
                    btn.remove_accessible_state(Atk.StateType.SELECTED);
                } catch {
                    // Headless safety
                }
            }
        }
    }

    renderItems(items = [], {query = null, tab = null} = {}) {
        const gen = ++this._renderGen;
        this._rowScope?.dispose();
        this._rowScope = this._tracker.createScope();
        this._listBox.destroy_all_children();
        this._rowActors = [];
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._items = Array.isArray(items) ? items : [];
        this._selectedIndex = Math.min(this._selectedIndex, Math.max(0, this._items.length - 1));

        if (this._items.length === 0) {
            const activeQuery = query !== null ? query : (this._searchEntry?.get_text?.() ?? '');
            const activeTab = tab !== null ? tab : this._activeTab;
            const emptyState = resolveEmptyStateDetails({
                query: activeQuery,
                tab: activeTab,
                incognito: this._incognito,
            });
            const empty = new St.BoxLayout({
                style_class: 'nomon-clip-empty',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            empty.add_child(new St.Icon({
                icon_name: emptyState.iconName,
                style_class: 'nomon-clip-empty-icon',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            empty.add_child(new St.Label({
                style_class: 'nomon-clip-empty-label',
                text: resolveEmptyStateMessage({query: activeQuery, tab: activeTab}),
                x_align: Clutter.ActorAlign.CENTER,
            }));
            empty.add_child(new St.Label({
                style_class: 'nomon-clip-empty-subtitle',
                text: emptyState.subtitle,
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._listBox.add_child(empty);
            return;
        }

        const initialCount = Math.min(this._items.length, INITIAL_RENDER_BATCH);
        this._appendRowRange(0, initialCount);
        this._syncSelectionClasses();
        this._scheduleThumbnailHydration(gen);

        if (initialCount < this._items.length)
            this._scheduleRemainingRows(gen);
    }

    _appendRowRange(startIndex, endIndex) {
        const clampedEnd = Math.min(endIndex, this._items.length);
        for (let i = startIndex; i < clampedEnd; i++) {
            const row = this._buildItemRow(this._items[i], i);
            this._listBox.add_child(row);
            this._rowActors.push(row);
        }
    }

    _ensureRowRendered(targetIndex) {
        if (targetIndex < this._rowActors.length || targetIndex >= this._items.length)
            return;
        this._appendRowRange(this._rowActors.length, targetIndex + 1);
        this._scheduleThumbnailHydration(this._renderGen);
    }

    _scheduleRemainingRows(gen) {
        if (!this._rowScope || this._rowScope.disposed)
            return;
        this._rowScope.idle(() => {
            if (gen !== this._renderGen || !this._visible || !this._rowScope || this._rowScope.disposed)
                return false;
            const start = this._rowActors.length;
            if (start >= this._items.length)
                return false;
            const end = Math.min(start + RENDER_CHUNK_SIZE, this._items.length);
            this._appendRowRange(start, end);
            this._scheduleThumbnailHydration(gen);
            return this._rowActors.length < this._items.length;
        });
    }

    _scheduleThumbnailHydration(gen) {
        if (this._thumbHydrationScheduled || this._pendingThumbs.length === 0)
            return;
        if (!this._rowScope || this._rowScope.disposed)
            return;

        this._thumbHydrationScheduled = true;
        this._rowScope.idle(() => {
            if (gen !== this._renderGen || !this._visible || !this._rowScope || this._rowScope.disposed) {
                this._thumbHydrationScheduled = false;
                return false;
            }

            const count = Math.min(THUMBNAIL_BATCH_SIZE, this._pendingThumbs.length);
            for (let i = 0; i < count; i++) {
                const entry = this._pendingThumbs.shift();
                if (!entry?.thumb || !entry.style)
                    continue;
                try {
                    entry.thumb.set_style(entry.style);
                } catch {
                    // Actor disposed between frames
                }
            }

            if (this._pendingThumbs.length === 0) {
                this._thumbHydrationScheduled = false;
                return false;
            }
            return true;
        });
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
            pathToFileUri: imagePath => this._cachedPathToFileUri(imagePath),
        });
        if (preview.type === 'color') {
            const safeColor = parseColorLiteral(preview.colorValue);
            if (safeColor) {
                const swatch = new St.Widget({
                    style_class: 'nomon-clip-swatch',
                    y_align: Clutter.ActorAlign.CENTER,
                    style: `background-color: ${safeColor};`,
                });
                row.add_child(swatch);
            } else {
                row.add_child(new St.Icon({
                    icon_name: KIND_ICONS.color,
                    style_class: 'nomon-clip-item-icon',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
        } else if (preview.type === 'image') {
            const thumb = new St.Widget({
                style_class: 'nomon-clip-thumb',
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._pendingThumbs.push({thumb, style: preview.style});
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
        this._ensureRowRendered(this._selectedIndex);
        for (let i = 0; i < this._rowActors.length; i++) {
            const row = this._rowActors[i];
            if (i === this._selectedIndex)
                row.add_style_class_name('nomon-clip-item-selected');
            else
                row.remove_style_class_name('nomon-clip-item-selected');
        }
        this._scrollSelectedIntoView();
    }

    _onSearchKeyPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            this._focusActiveTab();
            return Clutter.EVENT_STOP;
        }

        return this._onKeyPress(event);
    }

    _onTabKeyPress(tabIndex, event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Right || sym === Clutter.KEY_Left ||
            sym === Clutter.KEY_Home || sym === Clutter.KEY_End) {
            const dir = sym === Clutter.KEY_Right
                ? 'next'
                : sym === Clutter.KEY_Left
                    ? 'prev'
                    : sym === Clutter.KEY_Home
                        ? 'first'
                        : 'last';
            const nextIdx = resolveNextTabIndex(tabIndex, FILTER_TABS.length, dir);
            const targetTab = FILTER_TABS[nextIdx];
            const targetBtn = this._tabButtons[nextIdx];
            if (targetTab && targetBtn) {
                try {
                    targetBtn.grab_key_focus();
                } catch {
                    // Headless safety
                }
                this._activateTab(targetTab.id);
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            this._focusSearchEntry();
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
            const targetTab = FILTER_TABS[tabIndex];
            if (targetTab)
                this._activateTab(targetTab.id);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onKeyPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);

        if (sym === Clutter.KEY_Escape) {
            if (this._clearArmed) {
                this._setClearArmed(false);
                return Clutter.EVENT_STOP;
            }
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
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        this._renderGen++;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._uriCache.clear();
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
        this._clearIcon = null;
        this._clearConfirmLabel = null;
        this._incognitoBanner = null;
        this._scrollView = null;
        this._listBox = null;
        this._primaryHint = null;
        this._lastWorkArea = null;
        this._rowActors = [];
        this._tabButtons = [];
        this._chipButtons.clear();
    }
}
