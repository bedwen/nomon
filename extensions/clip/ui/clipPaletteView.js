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
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    applyActorA11y,
    formatAccessibleParts,
    setActorAccessibleName,
} from '../lib/shared/a11yHelpers.js';
import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {
    POPUP_CHROME_OPTIONS,
    animatePopupClose,
    animatePopupOpen,
    destroyTopChromeActor,
    getMonitorAtPoint,
    getStageScaleFactor,
    mountTopChromeActor,
    observeStageScaleFactor,
    resolveMonitorScaleFactor,
} from '../lib/shared/popupModal.js';
import {formatFullPreviewText, parseColorLiteral} from '../logic/clipClassifier.js';
import {
    convertCssColor,
    getContextualColorCopyActions,
} from '../logic/colorFormatLogic.js';
import {
    isEditableClipKind,
    resolveEmptyStateDetails,
    resolveEmptyStateMessage,
    resolveNextTabIndex,
    resolveQuickSelectIndex,
} from '../logic/clipStore.js';
import {
    KIND_ICONS,
    buildImageThumbnailStyle,
    isValidLocalImagePath,
    resolveItemPreviewModel,
} from '../logic/imagePreview.js';
import {
    DEFAULT_PALETTE_HEIGHT,
    computeDetailPanelBudget,
    computeHorizontalOverflow,
    computePaletteRect,
} from '../logic/paletteGeometry.js';
import {
    flushPendingSearchQuery,
    resolveNextPaletteFocusTarget,
    resolveRowActionFocusStep,
} from '../logic/paletteFocusLogic.js';
import {
    computeRowReconciliationPlan,
    computeRowSignature,
    shouldResetScrollPosition,
} from '../logic/rowReconciler.js';
import {
    QUICK_TEXT_TRANSFORMS,
    applyTextTransform,
    formatContextualFooterHint,
    getContextualTransforms,
    isTransformableClipKind,
} from '../logic/textTransformLogic.js';

const CLEAR_CONFIRM_TIMEOUT_MS = 4000;
const SEARCH_DEBOUNCE_MS = 50;
const INITIAL_RENDER_BATCH = 20;
const RENDER_CHUNK_SIZE = 20;
const THUMBNAIL_BATCH_SIZE = 4;
const URI_CACHE_MAX_SIZE = 256;

const QUICK_SELECT_KEY_DIGITS = new Map([
    [Clutter.KEY_1, 1],
    [Clutter.KEY_2, 2],
    [Clutter.KEY_3, 3],
    [Clutter.KEY_4, 4],
    [Clutter.KEY_5, 5],
    [Clutter.KEY_6, 6],
    [Clutter.KEY_7, 7],
    [Clutter.KEY_8, 8],
    [Clutter.KEY_9, 9],
    [Clutter.KEY_KP_1, 1],
    [Clutter.KEY_KP_2, 2],
    [Clutter.KEY_KP_3, 3],
    [Clutter.KEY_KP_4, 4],
    [Clutter.KEY_KP_5, 5],
    [Clutter.KEY_KP_6, 6],
    [Clutter.KEY_KP_7, 7],
    [Clutter.KEY_KP_8, 8],
    [Clutter.KEY_KP_9, 9],
]);

const FILTER_TABS = [
    {id: 'all', label: 'All'},
    {id: 'pinned', label: 'Pinned'},
    {id: 'images', label: 'Images'},
    {id: 'links', label: 'Links'},
    {id: 'colors', label: 'Colors'},
    {id: 'files', label: 'Files'},
    {id: 'code', label: 'Code'},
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

function formatImageDimensionsMeta(item) {
    const parts = [];
    if (Number.isFinite(item?.imageWidth) && item.imageWidth > 0 &&
        Number.isFinite(item?.imageHeight) && item.imageHeight > 0) {
        parts.push(`${item.imageWidth} × ${item.imageHeight} px`);
    } else {
        parts.push('PNG image');
    }
    if (Number.isFinite(item?.byteSize) && item.byteSize > 0) {
        parts.push(item.byteSize >= 1024
            ? `${Math.max(1, Math.round(item.byteSize / 1024))} KB`
            : `${item.byteSize} B`);
    }
    return parts.join(' · ');
}

function formatDetailKindLabel(kind) {
    if (kind === 'url')
        return 'Link';
    if (kind === 'color')
        return 'Color';
    if (kind === 'code')
        return 'Code';
    if (kind === 'files')
        return 'Files';
    if (kind === 'image')
        return 'Image';
    return 'Text';
}

function formatClipItemAccessibleName(item) {
    const rawPreview = typeof item?.preview === 'string' && item.preview.trim()
        ? item.preview
        : (typeof item?.text === 'string' ? item.text : '');
    const normalized = rawPreview.replace(/\s+/g, ' ').trim();
    const summary = normalized.length > 120
        ? `${normalized.slice(0, 117)}…`
        : (normalized || formatDetailKindLabel(item?.kind));
    return formatAccessibleParts([summary, formatMeta(item)]);
}

export class ClipPaletteView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(query: string) => void} callbacks.onQueryChanged
     * @param {(tab: string) => void} callbacks.onTabChanged
     * @param {(item: object, options?: {invertAutoPaste?: boolean}) => void} callbacks.onSelectItem
     * @param {(text: string) => (boolean|Promise<boolean>)} [callbacks.onCopyText]
     * @param {() => number} [callbacks.getMaxTextBytes]
     * @param {(item: object) => void} callbacks.onTogglePin
     * @param {(item: object, nextText: string) => object} [callbacks.onUpdateItemText]
     * @param {(item: object) => void} callbacks.onDeleteItem
     * @param {(item: object) => void} callbacks.onSendToNomonFile
     * @param {(item: object) => void} [callbacks.onSendToShelf]
     * @param {(imageFile: string) => (string|null)} [callbacks.resolveImagePath]
     * @param {(imageFile: string) => (string|null)} [callbacks.resolveThumbPath]
     * @param {(imageFile: string, cancellable?: Gio.Cancellable|null) => Promise<string|null>} [callbacks.ensureThumbnail]
     * @param {() => void} callbacks.onToggleIncognito
     * @param {() => void} callbacks.onClearUnpinned
     * @param {() => void} callbacks.onDismiss
     */
    constructor(tracker, callbacks) {
        this._tracker = tracker;
        this._callbacks = callbacks;
        const translator = callbacks?.translator ?? null;
        this._t = typeof translator === 'function'
            ? translator
            : (typeof translator?.t === 'function' ? translator.t : s => s);
        this._rowScope = null;
        this._visible = false;
        this._items = [];
        this._rowActors = [];
        this._rowEntries = new Map();
        this._renderedEntries = [];
        this._emptyStateActor = null;
        this._lastRenderContext = null;
        this._selectedIndex = 0;
        this._activeTab = 'all';
        this._incognito = false;
        this._autoPaste = false;
        this._autoPasteAvailable = true;
        this._clearArmed = false;
        this._clearArmTimerId = 0;
        this._searchDebounceId = 0;
        this._suppressSearchSignal = false;
        this._panelMode = null; // null | 'preview' | 'edit'
        this._panelItemId = null;
        this._renderGen = 0;
        this._openGen = 0;
        this._openTransitionActive = false;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._uriCache = new Map();
        this._previewCache = new WeakMap();
        this._lastWorkArea = null;
        this._logicalPaletteHeight = DEFAULT_PALETTE_HEIGHT;
        this._detailImageBaseStyle = null;
        this._chipsLeftBtn = null;
        this._chipsRightBtn = null;
        this._footerHint = null;
        this._shelfButtons = [];
        this._shelfBridgeAvailable = false;
        this._chipButtons = new Map();
        this._tabButtons = [];
        this._transformButtons = [];
        this._transformScope = null;
        this._colorActionButtons = [];
        this._colorActionScope = null;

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
        applyActorA11y(this._root, {
            role: Atk.Role.DIALOG,
            name: this._t('Nomon Clipboard Palette'),
            canFocus: true,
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
            hint_text: this._t('Search clipboard & snippets…'),
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        applyActorA11y(this._searchEntry, {
            role: Atk.Role.ENTRY,
            name: this._t('Clipboard search'),
            canFocus: true,
        });
        header.add_child(this._searchEntry);

        this._incognitoBtn = new St.Button({
            style_class: 'nomon-clip-icon-btn',
            accessible_name: this._t('Toggle incognito mode'),
            can_focus: true,
            reactive: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'security-high-symbolic', icon_size: 14}),
        });
        header.add_child(this._incognitoBtn);

        this._clearIcon = new St.Icon({icon_name: 'user-trash-symbolic', icon_size: 14});
        this._clearConfirmLabel = new St.Label({
            style_class: 'nomon-clip-clear-confirm-label',
            text: this._t('Clear?'),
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
            accessible_name: this._t('Clear unpinned items'),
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
            text: this._t('Incognito active — new copies are not recorded'),
        }));
        this._root.add_child(this._incognitoBanner);

        // Filter chip bar with horizontal overflow indicators on narrow screens
        const chipsContainer = new St.BoxLayout({
            style_class: 'nomon-clip-chips-container',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._chipsLeftBtn = new St.Button({
            style_class: 'nomon-clip-chips-nav-btn',
            accessible_name: 'Scroll filter tabs left',
            can_focus: true,
            track_hover: true,
            reactive: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'go-previous-symbolic', icon_size: 12}),
        });
        this._tracker.connect(this._chipsLeftBtn, 'clicked', () => {
            this._scrollChipsBy(-1);
        });
        chipsContainer.add_child(this._chipsLeftBtn);

        this._chipsScroll = new St.ScrollView({
            style_class: 'nomon-clip-chips-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: false,
        });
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
                label: this._t(tab.label),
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
        this._chipsScroll.set_child(chipsRow);
        chipsContainer.add_child(this._chipsScroll);

        this._chipsRightBtn = new St.Button({
            style_class: 'nomon-clip-chips-nav-btn',
            accessible_name: 'Scroll filter tabs right',
            can_focus: true,
            track_hover: true,
            reactive: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'go-next-symbolic', icon_size: 12}),
        });
        this._tracker.connect(this._chipsRightBtn, 'clicked', () => {
            this._scrollChipsBy(1);
        });
        chipsContainer.add_child(this._chipsRightBtn);

        const chipsHadj = this._chipsScroll.hadjustment;
        if (chipsHadj) {
            this._tracker.connect(chipsHadj, 'notify::value', () => this._syncChipScrollIndicators());
            this._tracker.connect(chipsHadj, 'notify::upper', () => this._syncChipScrollIndicators());
            this._tracker.connect(chipsHadj, 'notify::page-size', () => this._syncChipScrollIndicators());
        }

        this._root.add_child(chipsContainer);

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
        applyActorA11y(this._listBox, {
            role: Atk.Role.LIST,
            name: 'Clipboard history',
        });
        this._scrollView.set_child(this._listBox);
        this._root.add_child(this._scrollView);

        // Expandable inline preview & edit panel
        this._detailPanel = new St.BoxLayout({
            style_class: 'nomon-clip-detail',
            orientation: Clutter.Orientation.VERTICAL,
            visible: false,
            x_expand: true,
        });

        const detailHeader = new St.BoxLayout({
            style_class: 'nomon-clip-detail-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._detailTitle = new St.Label({
            style_class: 'nomon-clip-detail-title',
            text: '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        detailHeader.add_child(this._detailTitle);

        const detailActions = new St.BoxLayout({
            style_class: 'nomon-clip-detail-actions',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._detailEditBtn = new St.Button({
            style_class: 'nomon-clip-detail-btn',
            accessible_name: 'Edit clipboard entry',
            label: 'Edit',
            can_focus: true,
            reactive: true,
            visible: false,
        });
        this._tracker.connect(this._detailEditBtn, 'clicked', () => {
            const item = this._getPanelItem();
            if (item && isEditableClipKind(item.kind))
                this._openEditPanel(item);
        });
        detailActions.add_child(this._detailEditBtn);

        this._detailCancelBtn = new St.Button({
            style_class: 'nomon-clip-detail-btn',
            accessible_name: 'Cancel editing',
            label: 'Cancel',
            can_focus: true,
            reactive: true,
            visible: false,
        });
        this._tracker.connect(this._detailCancelBtn, 'clicked', () => {
            this._closeDetailPanel(true);
        });
        detailActions.add_child(this._detailCancelBtn);

        this._detailSaveBtn = new St.Button({
            style_class: 'nomon-clip-detail-btn nomon-clip-detail-btn-primary',
            accessible_name: 'Save edited entry',
            label: 'Save',
            can_focus: true,
            reactive: true,
            visible: false,
        });
        this._tracker.connect(this._detailSaveBtn, 'clicked', () => {
            this._saveInlineEdit();
        });
        detailActions.add_child(this._detailSaveBtn);

        this._detailCloseBtn = new St.Button({
            style_class: 'nomon-clip-row-btn',
            accessible_name: 'Close preview panel',
            can_focus: true,
            reactive: true,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
        });
        this._tracker.connect(this._detailCloseBtn, 'clicked', () => {
            this._closeDetailPanel(true);
        });
        detailActions.add_child(this._detailCloseBtn);

        detailHeader.add_child(detailActions);
        this._detailPanel.add_child(detailHeader);

        this._detailFeedback = new St.Label({
            style_class: 'nomon-clip-detail-feedback',
            text: '',
            visible: false,
            x_expand: true,
        });
        this._detailFeedback.clutter_text.line_wrap = true;
        this._detailFeedback.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._detailPanel.add_child(this._detailFeedback);

        // Contextual text transform bar (rebuilt dynamically for selected item)
        this._detailTransformScroll = new St.ScrollView({
            style_class: 'nomon-clip-transform-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            visible: false,
            x_expand: true,
        });
        this._detailTransformBar = new St.BoxLayout({
            style_class: 'nomon-clip-transform-bar',
            orientation: Clutter.Orientation.HORIZONTAL,
            visible: false,
        });
        this._detailTransformScroll.set_child(this._detailTransformBar);
        this._detailPanel.add_child(this._detailTransformScroll);

        // Quick color format copy bar (contextual opaque RGB/HSL vs translucent RGBA/HSLA)
        this._detailColorActionBar = new St.BoxLayout({
            style_class: 'nomon-clip-color-action-bar',
            orientation: Clutter.Orientation.HORIZONTAL,
            visible: false,
            x_expand: true,
        });
        this._detailPanel.add_child(this._detailColorActionBar);

        // Preview body: scrollable plain-text label (never Pango markup)
        this._detailPreviewScroll = new St.ScrollView({
            style_class: 'nomon-clip-detail-scroll',
            overlay_scrollbars: true,
            x_expand: true,
            visible: false,
        });
        const previewTextContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._detailPreviewText = new St.Label({
            style_class: 'nomon-clip-detail-text',
            text: '',
            x_expand: true,
        });
        this._detailPreviewText.clutter_text.line_wrap = true;
        this._detailPreviewText.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._detailPreviewText.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        previewTextContainer.add_child(this._detailPreviewText);
        this._detailPreviewScroll.set_child(previewTextContainer);
        this._detailPanel.add_child(this._detailPreviewScroll);

        // Preview body: scaled image preview with pixel dimensions
        this._detailImageBox = new St.BoxLayout({
            style_class: 'nomon-clip-detail-image-box',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            visible: false,
        });
        this._detailImage = new St.Widget({
            style_class: 'nomon-clip-detail-image',
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._detailImageFallback = new St.Icon({
            icon_name: KIND_ICONS.image,
            style_class: 'nomon-clip-detail-image-fallback',
            x_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._detailImageMeta = new St.Label({
            style_class: 'nomon-clip-detail-image-meta',
            text: '',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._detailImageBox.add_child(this._detailImage);
        this._detailImageBox.add_child(this._detailImageFallback);
        this._detailImageBox.add_child(this._detailImageMeta);
        this._detailPanel.add_child(this._detailImageBox);

        // Edit body: scrollable multi-line text editor
        this._detailEditScroll = new St.ScrollView({
            style_class: 'nomon-clip-detail-edit-scroll',
            overlay_scrollbars: true,
            x_expand: true,
            visible: false,
        });
        const editContainer = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._editEntry = new St.Entry({
            style_class: 'nomon-clip-detail-editor',
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        this._editEntry.clutter_text.single_line_mode = false;
        this._editEntry.clutter_text.activatable = false;
        this._editEntry.clutter_text.line_wrap = true;
        this._editEntry.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        editContainer.add_child(this._editEntry);
        this._detailEditScroll.set_child(editContainer);
        this._detailPanel.add_child(this._detailEditScroll);

        this._tracker.connect(this._editEntry.clutter_text, 'text-changed', () => {
            this._setDetailFeedback('');
        });
        this._tracker.connect(this._editEntry.clutter_text, 'key-press-event', (_actor, event) =>
            this._onEditKeyPress(event));

        this._root.add_child(this._detailPanel);

        // Contextual single-line footer hint bar
        const footer = new St.BoxLayout({
            style_class: 'nomon-clip-footer',
            orientation: Clutter.Orientation.VERTICAL,
        });
        const footerRow = new St.BoxLayout({
            style_class: 'nomon-clip-footer-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._footerHint = new St.Label({
            style_class: 'nomon-clip-hint',
            text: formatContextualFooterHint({mode: 'list', autoPaste: false}),
            x_expand: true,
        });
        this._footerHint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        footerRow.add_child(this._footerHint);
        footer.add_child(footerRow);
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
        this._tracker.connect(this._incognitoBtn, 'clicked', () =>
            this._onIncognitoClicked());
        this._tracker.connect(this._incognitoBtn, 'key-press-event', (_actor, event) =>
            this._onHeaderButtonKeyPress('incognito', event));
        this._tracker.connect(this._clearBtn, 'clicked', () =>
            this._onClearClicked());
        this._tracker.connect(this._clearBtn, 'key-press-event', (_actor, event) =>
            this._onHeaderButtonKeyPress('clear', event));

        observeStageScaleFactor(this._tracker, {
            St,
            stage: global.stage,
            onChange: () => this._onScaleFactorChanged(),
        });

        mountTopChromeActor(this._root, Main.layoutManager, POPUP_CHROME_OPTIONS);
    }

    _getScaleFactor(workArea = this._lastWorkArea) {
        try {
            const stageScaleFactor = getStageScaleFactor(St, globalThis.global?.stage ?? null);
            let px = NaN;
            let py = NaN;
            if (workArea &&
                Number.isFinite(workArea.x) &&
                Number.isFinite(workArea.y) &&
                Number.isFinite(workArea.width) &&
                Number.isFinite(workArea.height)) {
                px = workArea.x + workArea.width / 2;
                py = workArea.y + workArea.height / 2;
            } else {
                const coords = globalThis.global?.get_pointer?.();
                if (Array.isArray(coords) && coords.length >= 2) {
                    px = coords[0];
                    py = coords[1];
                }
            }
            const monitor = getMonitorAtPoint(px, py, {
                layoutManager: Main.layoutManager,
                display: globalThis.global?.display ?? null,
                Mtk,
            });
            return resolveMonitorScaleFactor({monitor, stageScaleFactor});
        } catch {
            return 1;
        }
    }

    _applyLayout(workArea) {
        if (!this._root || !workArea)
            return;
        const scaleFactor = this._getScaleFactor(workArea);
        const rect = computePaletteRect(workArea, {
            scaleFactor,
        });
        const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
        this._logicalPaletteHeight = Math.round(rect.height / safeScale);
        this._root.set_position(rect.x, rect.y);
        this._root.set_size(rect.width, rect.height);
        this._syncDetailPanelBudget();
        this._syncChipScrollIndicators();
    }

    _syncDetailPanelBudget() {
        const hasActionBar = Boolean(
            this._detailTransformScroll?.visible || this._detailColorActionBar?.visible
        );
        const mode = this._panelMode === 'edit' ? 'edit' : 'preview';
        const budget = computeDetailPanelBudget({
            paletteHeight: this._logicalPaletteHeight,
            incognito: this._incognito,
            hasActionBar,
            mode,
        });
        try {
            if (this._detailPreviewScroll)
                this._detailPreviewScroll.set_style(`max-height: ${budget.detailScrollMaxHeight}px;`);
            if (this._detailEditScroll)
                this._detailEditScroll.set_style(`max-height: ${budget.detailScrollMaxHeight}px;`);
            if (this._detailImage && this._detailImageBaseStyle) {
                this._detailImage.set_style(
                    `${this._detailImageBaseStyle} height: ${budget.detailImageMaxHeight}px; min-height: ${budget.detailImageMaxHeight}px;`
                );
            }
            if (this._scrollView) {
                this._scrollView.set_style(
                    this._panelMode !== null ? `min-height: ${budget.listMinHeight}px;` : null
                );
            }
        } catch {
            // Headless safety
        }
    }

    _syncFooterHint() {
        if (!this._footerHint)
            return;
        const panelItem = this._panelMode !== null ? this._getPanelItem() : null;
        const editable = panelItem ? isEditableClipKind(panelItem.kind) : true;
        const mode = this._panelMode === 'edit'
            ? 'edit'
            : this._panelMode === 'preview'
                ? 'preview'
                : 'list';
        this._footerHint.set_text(formatContextualFooterHint({
            mode,
            autoPaste: this._autoPaste,
            autoPasteAvailable: this._autoPasteAvailable,
            editable,
        }));
    }

    _syncChipScrollIndicators() {
        if (!this._chipsScroll || !this._chipsLeftBtn || !this._chipsRightBtn)
            return;
        try {
            const adj = this._chipsScroll.hadjustment;
            if (!adj) {
                this._chipsLeftBtn.visible = false;
                this._chipsRightBtn.visible = false;
                return;
            }
            const overflow = computeHorizontalOverflow({
                value: adj.value,
                upper: adj.upper,
                pageSize: adj.page_size,
                lower: adj.lower,
            });
            this._chipsLeftBtn.visible = overflow.canScrollLeft;
            this._chipsRightBtn.visible = overflow.canScrollRight;
        } catch {
            // Headless safety
        }
    }

    _scrollChipsBy(direction) {
        if (!this._chipsScroll)
            return;
        try {
            const adj = this._chipsScroll.hadjustment;
            if (!adj || adj.page_size <= 0)
                return;
            const step = Math.max(80, Math.round(adj.page_size * 0.6));
            const maxVal = Math.max(adj.lower, adj.upper - adj.page_size);
            const nextVal = Math.max(adj.lower, Math.min(maxVal, adj.value + direction * step));
            adj.set_value(nextVal);
            this._syncChipScrollIndicators();
        } catch {
            // Headless safety
        }
    }

    _onScaleFactorChanged() {
        if (this._visible && this._lastWorkArea)
            this._applyLayout(this._lastWorkArea);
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

    _flushPendingSearch() {
        return flushPendingSearchQuery({
            isPending: Boolean(this._searchDebounceId),
            cancel: () => this._cancelSearchDebounce(),
            isActive: () => !this._tracker.disposed && this._visible,
            getQuery: () => this._searchEntry?.get_text?.() ?? '',
            onQueryChanged: query => this._callbacks.onQueryChanged?.(query),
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

    _onIncognitoClicked() {
        this._setClearArmed(false);
        this._callbacks.onToggleIncognito?.();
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

    _focusActor(actor, fallback = null) {
        if (!actor) {
            fallback?.();
            return false;
        }
        try {
            actor.grab_key_focus();
            return true;
        } catch {
            fallback?.();
            return false;
        }
    }

    _focusSearchEntry() {
        this._focusActor(this._searchEntry);
    }

    _focusActiveTab() {
        const activeBtn = this._chipButtons.get(this._activeTab) ?? this._tabButtons[0];
        this._focusActor(activeBtn, () => this._focusSearchEntry());
    }

    _focusPaletteTarget(target, {fromDirection = 'forward'} = {}) {
        if (target === 'incognito') {
            this._focusActor(this._incognitoBtn, () => this._focusSearchEntry());
            return;
        }
        if (target === 'clear') {
            this._focusActor(this._clearBtn, () => this._focusSearchEntry());
            return;
        }
        if (target === 'tab') {
            this._focusActiveTab();
            return;
        }
        if (target === 'rowActions') {
            this._focusSelectedRowActions({last: fromDirection === 'backward'});
            return;
        }
        this._focusSearchEntry();
    }

    _advanceFocus(currentTarget, direction = 'forward') {
        const hasRowActions = this._getSelectedRowFocusableActions().length > 0;
        const nextTarget = resolveNextPaletteFocusTarget(currentTarget, direction, {hasRowActions});
        this._focusPaletteTarget(nextTarget, {fromDirection: direction});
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

    _getPanelItem() {
        if (!this._panelItemId)
            return null;
        return this._items.find(entry => entry && entry.id === this._panelItemId) ?? null;
    }

    _setDetailFeedback(message, {tone = 'error'} = {}) {
        if (!this._detailFeedback)
            return;
        const text = typeof message === 'string' ? message.trim() : '';
        this._detailFeedback.set_text(text);
        if (tone === 'success')
            this._detailFeedback.add_style_class_name('nomon-clip-detail-feedback-success');
        else
            this._detailFeedback.remove_style_class_name('nomon-clip-detail-feedback-success');
        this._detailFeedback.visible = text.length > 0;
    }

    _openPreviewPanel(item) {
        if (!item || !this._detailPanel)
            return;

        this._setClearArmed(false);
        this._panelMode = 'preview';
        this._panelItemId = item.id;
        this._setDetailFeedback('');

        this._detailTitle.set_text(`Preview · ${formatDetailKindLabel(item.kind)}`);
        this._detailEditBtn.visible = isEditableClipKind(item.kind);
        this._detailCancelBtn.visible = false;
        this._detailSaveBtn.visible = false;
        this._detailEditScroll.visible = false;
        this._rebuildTransformChips(item);
        this._rebuildColorActionChips(item);

        if (item.kind === 'image') {
            this._detailPreviewScroll.visible = false;
            this._detailImageBox.visible = true;
            const preview = resolveItemPreviewModel(item, {
                resolveImagePath: this._callbacks.resolveImagePath,
                pathToFileUri: imagePath => this._cachedPathToFileUri(imagePath),
            });
            if (preview.type === 'image') {
                this._detailImageBaseStyle = preview.style;
                this._detailImage.set_style(preview.style);
                this._detailImage.visible = true;
                this._detailImageFallback.visible = false;
            } else {
                this._detailImageBaseStyle = null;
                this._detailImage.set_style(null);
                this._detailImage.visible = false;
                this._detailImageFallback.visible = true;
            }
            this._detailImageMeta.set_text(formatImageDimensionsMeta(item));
        } else {
            this._detailImageBaseStyle = null;
            this._detailImageBox.visible = false;
            this._detailImage.set_style(null);
            this._detailPreviewScroll.visible = true;
            const rawContent = item.kind === 'files'
                ? ((Array.isArray(item.uris) && item.uris.length > 0)
                    ? item.uris.join('\n')
                    : (item.preview || item.text || ''))
                : (item.text || item.preview || '');
            const cached = this._previewCache.get(item);
            let previewText;
            if (cached && cached.rawContent === rawContent) {
                previewText = cached.text;
            } else {
                const formatted = formatFullPreviewText(rawContent);
                previewText = formatted.text;
                this._previewCache.set(item, {rawContent, text: previewText});
            }
            this._detailPreviewText.set_text(previewText);
        }

        this._detailPanel.visible = true;
        this._syncDetailPanelBudget();
        this._syncFooterHint();
    }

    _togglePreviewPanel(item) {
        if (!item)
            return;
        if (this._panelMode === 'preview' && this._panelItemId === item.id) {
            this._closeDetailPanel(true);
            return;
        }
        this._openPreviewPanel(item);
    }

    _rebuildTransformChips(item) {
        this._transformScope?.dispose();
        this._transformScope = null;
        this._transformButtons = [];
        if (!this._detailTransformBar)
            return;
        this._detailTransformBar.destroy_all_children?.();

        if (!item || !isTransformableClipKind(item.kind)) {
            this._detailTransformBar.visible = false;
            if (this._detailTransformScroll)
                this._detailTransformScroll.visible = false;
            return;
        }

        const maxBytes = this._callbacks.getMaxTextBytes?.();
        const transforms = getContextualTransforms(item, {maxBytes});
        const list = transforms.length > 0 ? transforms : QUICK_TEXT_TRANSFORMS;
        this._transformScope = this._tracker.createScope();
        for (const transform of list) {
            const btn = new St.Button({
                style_class: 'nomon-clip-transform-btn',
                accessible_name: transform.accessibleName,
                label: transform.label,
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            this._transformScope.connect(btn, 'clicked', () => {
                this._applyQuickTransform(transform.id);
            });
            this._detailTransformBar.add_child(btn);
            this._transformButtons.push(btn);
        }
        this._detailTransformBar.visible = true;
        if (this._detailTransformScroll)
            this._detailTransformScroll.visible = true;
    }

    _rebuildColorActionChips(item) {
        this._colorActionScope?.dispose();
        this._colorActionScope = null;
        this._colorActionButtons = [];
        if (!this._detailColorActionBar)
            return;
        this._detailColorActionBar.destroy_all_children?.();

        if (!item || item.kind !== 'color') {
            this._detailColorActionBar.visible = false;
            return;
        }

        const source = item.colorValue || item.text || '';
        const actions = getContextualColorCopyActions(source);
        if (actions.length === 0) {
            this._detailColorActionBar.visible = false;
            return;
        }

        this._colorActionScope = this._tracker.createScope();
        for (const action of actions) {
            const btn = new St.Button({
                style_class: 'nomon-clip-color-action-btn',
                accessible_name: action.accessibleName,
                label: action.label,
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            this._colorActionScope.connect(btn, 'clicked', () => {
                this._copyColorFormat(action.id);
            });
            this._detailColorActionBar.add_child(btn);
            this._colorActionButtons.push(btn);
        }
        this._detailColorActionBar.visible = true;
    }

    _openEditPanel(item) {
        if (!item || !isEditableClipKind(item.kind) || !this._detailPanel)
            return;

        this._setClearArmed(false);
        this._panelMode = 'edit';
        this._panelItemId = item.id;
        this._setDetailFeedback('');

        this._detailTitle.set_text(`Edit · ${formatDetailKindLabel(item.kind)} (Ctrl+Enter Save)`);
        this._detailEditBtn.visible = false;
        this._detailCancelBtn.visible = true;
        this._detailSaveBtn.visible = true;
        if (this._detailTransformScroll)
            this._detailTransformScroll.visible = false;
        if (this._detailTransformBar)
            this._detailTransformBar.visible = false;
        if (this._detailColorActionBar)
            this._detailColorActionBar.visible = false;
        this._detailPreviewScroll.visible = false;
        this._detailImageBox.visible = false;
        this._detailImageBaseStyle = null;
        this._detailImage.set_style(null);
        this._detailEditScroll.visible = true;
        this._editEntry.set_text(item.text || '');
        this._detailPanel.visible = true;
        this._syncDetailPanelBudget();
        this._syncFooterHint();

        try {
            this._editEntry.grab_key_focus();
        } catch {
            // Headless safety
        }
    }

    _closeDetailPanel(refocusSearch = false) {
        this._panelMode = null;
        this._panelItemId = null;
        this._setDetailFeedback('');
        if (this._detailPanel)
            this._detailPanel.visible = false;
        if (this._detailPreviewScroll)
            this._detailPreviewScroll.visible = false;
        if (this._detailImageBox)
            this._detailImageBox.visible = false;
        if (this._detailImage) {
            this._detailImageBaseStyle = null;
            this._detailImage.set_style(null);
            this._detailImage.visible = false;
        }
        if (this._detailEditScroll)
            this._detailEditScroll.visible = false;
        if (this._detailTransformScroll)
            this._detailTransformScroll.visible = false;
        if (this._detailTransformBar)
            this._detailTransformBar.visible = false;
        if (this._detailColorActionBar)
            this._detailColorActionBar.visible = false;
        this._transformScope?.dispose();
        this._transformScope = null;
        this._colorActionScope?.dispose();
        this._colorActionScope = null;
        this._syncDetailPanelBudget();
        this._syncFooterHint();
        if (refocusSearch)
            this._focusSearchEntry();
    }

    _applyQuickTransform(transformId) {
        if (this._panelMode !== 'preview')
            return;
        const item = this._getPanelItem();
        if (!item || !isTransformableClipKind(item.kind))
            return;

        this._setClearArmed(false);
        const maxBytes = this._callbacks.getMaxTextBytes?.();
        const result = applyTextTransform(item.text ?? '', transformId, {maxBytes});
        if (!result.ok) {
            if (result.reason === 'too-large')
                this._setDetailFeedback('Entry exceeds the maximum text size limit for quick transform.');
            else if (result.reason === 'empty')
                this._setDetailFeedback('Transformed text is empty.');
            else if (result.reason === 'invalid-input')
                this._setDetailFeedback('Entry does not match the selected transform format.');
            else
                this._setDetailFeedback('Could not transform this clipboard entry.');
            return;
        }

        this._setDetailFeedback('');
        const transformedItem = {
            ...item,
            text: result.text,
            byteSize: result.byteSize,
        };
        this._callbacks.onSelectItem?.(transformedItem, {invertAutoPaste: false});
    }

    _copyColorFormat(formatId) {
        if (this._panelMode !== 'preview')
            return;
        const item = this._getPanelItem();
        if (!item || item.kind !== 'color')
            return;

        this._setClearArmed(false);
        const source = item.colorValue || item.text || '';
        const result = convertCssColor(source, formatId);
        if (!result.ok) {
            this._setDetailFeedback('Could not convert this color value.');
            return;
        }

        const formatLabel = result.format.toUpperCase();
        const itemId = item.id;
        const onCopyResult = copied => {
            if (this._tracker.disposed || !this._visible ||
                this._panelMode !== 'preview' || this._panelItemId !== itemId)
                return;
            if (copied)
                this._setDetailFeedback(`Copied ${formatLabel}: ${result.value}`, {tone: 'success'});
            else
                this._setDetailFeedback('Failed to copy color to clipboard.');
        };

        if (typeof this._callbacks.onCopyText === 'function') {
            Promise.resolve()
                .then(() => this._callbacks.onCopyText(result.value))
                .then(copied => onCopyResult(copied !== false))
                .catch(() => onCopyResult(false));
            return;
        }

        try {
            const clipboard = St.Clipboard.get_default();
            if (clipboard && typeof clipboard.set_text === 'function') {
                clipboard.set_text(St.ClipboardType.CLIPBOARD, result.value);
                onCopyResult(true);
                return;
            }
        } catch {
            // Fall through to error feedback
        }
        onCopyResult(false);
    }

    _saveInlineEdit() {
        if (this._panelMode !== 'edit')
            return;
        const item = this._getPanelItem();
        if (!item) {
            this._closeDetailPanel(true);
            return;
        }

        const nextText = this._editEntry?.get_text?.() ?? '';
        const result = this._callbacks.onUpdateItemText?.(item, nextText);
        if (!result?.updated) {
            if (result?.reason === 'empty')
                this._setDetailFeedback('Cannot save empty or whitespace-only text. Enter text or press Esc to cancel.');
            else
                this._setDetailFeedback('Could not update this clipboard entry.');
            try {
                this._editEntry?.grab_key_focus();
            } catch {
                // Headless safety
            }
            return;
        }

        const updatedId = result.item?.id ?? item.id;
        this._closeDetailPanel(true);
        const nextIdx = this._items.findIndex(entry => entry && entry.id === updatedId);
        if (nextIdx !== -1) {
            this._selectedIndex = nextIdx;
            this._syncSelectionClasses();
        }
    }

    open(workArea, {
        incognito = false,
        autoPaste = false,
        autoPasteAvailable = true,
        shelfBridgeAvailable = false,
    } = {}) {
        this._lastWorkArea = workArea;
        this._selectedIndex = 0;
        this._lastRenderContext = null;
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        this._closeDetailPanel(false);
        this._applyLayout(workArea);
        this._suppressSearchSignal = true;
        try {
            this._searchEntry.set_text('');
        } finally {
            this._suppressSearchSignal = false;
        }
        this.setIncognito(incognito);
        this.setAutoPasteLabel(autoPaste, autoPasteAvailable);
        this.setShelfBridgeAvailable(shelfBridgeAvailable);

        this._visible = true;
        const openGen = ++this._openGen;
        this._openTransitionActive = true;
        animatePopupOpen(this._root, {
            St,
            Clutter,
            openScale: 0.92,
            duration: NOMON_MOTION.transitionMs,
            onComplete: () => {
                if (openGen !== this._openGen || !this._visible || this._tracker.disposed)
                    return;
                this._openTransitionActive = false;
                this._scheduleThumbnailHydration(this._renderGen);
            },
        });
    }

    close() {
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        this._closeDetailPanel(false);
        this._openGen++;
        this._openTransitionActive = false;
        this._lastRenderContext = null;
        if (!this._visible)
            return;

        this._visible = false;
        this._renderGen++;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        animatePopupClose(this._root, {
            St,
            Clutter,
            closeScale: 0.94,
            duration: NOMON_MOTION.microMs,
            isVisible: () => this._visible,
        });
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
        this._syncDetailPanelBudget();
    }

    setAutoPasteLabel(autoPaste, autoPasteAvailable = true) {
        this._autoPaste = Boolean(autoPaste);
        this._autoPasteAvailable = Boolean(autoPasteAvailable);
        this._syncFooterHint();
    }

    setShelfBridgeAvailable(available) {
        const next = Boolean(available);
        this._shelfBridgeAvailable = next;
        for (const btn of this._shelfButtons) {
            if (btn)
                btn.visible = next;
        }
    }

    _scrollTabIntoView(btn) {
        if (!btn || !this._chipsScroll)
            return;
        try {
            const adj = this._chipsScroll.hadjustment;
            if (!adj)
                return;
            const box = btn.get_allocation_box();
            const cur = adj.value;
            const page = adj.page_size;
            if (page <= 0)
                return;
            if (box.x1 < cur)
                adj.set_value(Math.max(0, box.x1));
            else if (box.x2 > cur + page)
                adj.set_value(Math.max(0, box.x2 - page));
            this._syncChipScrollIndicators();
        } catch {
            // Headless safety
        }
    }

    setActiveTab(tabId) {
        this._activeTab = tabId;
        let activeBtn = null;
        for (const [id, btn] of this._chipButtons.entries()) {
            const isActive = id === tabId;
            btn.checked = isActive;
            if (isActive) {
                activeBtn = btn;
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
        if (activeBtn)
            this._scrollTabIntoView(activeBtn);
    }

    _ensureRowScope() {
        if (!this._rowScope || this._rowScope.disposed)
            this._rowScope = this._tracker.createScope();
        return this._rowScope;
    }

    _clearEmptyState() {
        if (!this._emptyStateActor)
            return;
        const actor = this._emptyStateActor;
        this._emptyStateActor = null;
        try {
            actor.destroy?.();
        } catch {
            // Already destroyed
        }
    }

    _destroyRowEntry(id) {
        const entry = this._rowEntries.get(id);
        if (!entry)
            return;
        this._rowEntries.delete(id);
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

    _clearAllRows() {
        for (const id of Array.from(this._rowEntries.keys()))
            this._destroyRowEntry(id);
        this._rowEntries.clear();
        this._renderedEntries = [];
        this._rowActors = [];
        this._shelfButtons = [];
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._rowScope?.dispose();
        this._rowScope = null;
    }

    renderItems(items = [], {query = null, tab = null} = {}) {
        const gen = ++this._renderGen;
        this._pendingThumbs = [];
        this._thumbHydrationScheduled = false;
        this._items = Array.isArray(items) ? items : [];
        this._selectedIndex = Math.min(this._selectedIndex, Math.max(0, this._items.length - 1));

        const activeQuery = query !== null ? query : (this._searchEntry?.get_text?.() ?? '');
        const activeTab = tab !== null ? tab : this._activeTab;
        const nextContext = {query: activeQuery, tab: activeTab};
        const resetScroll = shouldResetScrollPosition(this._lastRenderContext, nextContext);
        this._lastRenderContext = nextContext;

        if (this._items.length === 0) {
            this._clearAllRows();
            this._clearEmptyState();
            if (this._panelMode !== null)
                this._closeDetailPanel(false);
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
            this._emptyStateActor = empty;
            this._listBox.add_child(empty);
            const vadj = this._scrollView?.vadjustment;
            if (vadj) {
                try {
                    vadj.value = 0;
                } catch {
                    // Headless safety
                }
            }
            return;
        }

        this._clearEmptyState();
        this._ensureRowScope();

        const vadj = this._scrollView?.vadjustment ?? null;
        const prevScrollValue = (!resetScroll && vadj && Number.isFinite(vadj.value))
            ? vadj.value
            : 0;

        const targetSyncCount = resetScroll
            ? Math.min(this._items.length, INITIAL_RENDER_BATCH)
            : Math.min(this._items.length, Math.max(INITIAL_RENDER_BATCH, this._renderedEntries.length));
        const visibleItems = this._items.slice(0, targetSyncCount);

        const plan = computeRowReconciliationPlan(this._renderedEntries, visibleItems);
        for (const removedId of plan.removedIds)
            this._destroyRowEntry(removedId);

        const nextRenderedEntries = [];
        const nextRowActors = [];
        const nextShelfButtons = [];

        for (const op of plan.operations) {
            if (op.kindChanged)
                this._destroyRowEntry(op.id);

            let entry;
            if (op.action === 'create') {
                entry = this._buildItemRow(op.item, op.index, op.signature);
                this._rowEntries.set(op.id, entry);
                this._listBox.insert_child_at_index(entry.actor, op.index);
            } else {
                entry = this._rowEntries.get(op.id);
                entry.item = op.item;
                entry.index = op.index;
                entry.signature = op.signature;
                if (op.changed)
                    this._updateItemRow(entry, op.item, op.index);
                if (op.moved)
                    this._listBox.set_child_at_index(entry.actor, op.index);
                if (entry.thumbWidget && !entry.thumbLoadedUri && !entry.thumbLoading)
                    this._pendingThumbs.push(entry);
            }

            nextRenderedEntries.push(entry);
            nextRowActors.push(entry.actor);
            if (entry.shelfBtn)
                nextShelfButtons.push(entry.shelfBtn);
        }

        this._renderedEntries = nextRenderedEntries;
        this._rowActors = nextRowActors;
        this._shelfButtons = nextShelfButtons;

        if (vadj) {
            try {
                vadj.value = resetScroll ? 0 : prevScrollValue;
            } catch {
                // Headless safety
            }
        }

        this._syncSelectionClasses({scrollIntoView: resetScroll});
        this._scheduleThumbnailHydration(gen);

        if (targetSyncCount < this._items.length)
            this._scheduleRemainingRows(gen);

        if (this._panelMode !== null) {
            const panelItem = this._getPanelItem();
            if (!panelItem)
                this._closeDetailPanel(false);
            else if (this._panelMode === 'preview')
                this._openPreviewPanel(panelItem);
        }
    }

    _appendRowRange(startIndex, endIndex) {
        this._ensureRowScope();
        const clampedEnd = Math.min(endIndex, this._items.length);
        for (let i = startIndex; i < clampedEnd; i++) {
            const item = this._items[i];
            if (!item || typeof item.id !== 'string' || this._rowEntries.has(item.id))
                continue;
            const entry = this._buildItemRow(item, i, computeRowSignature(item, i));
            this._rowEntries.set(item.id, entry);
            this._listBox.add_child(entry.actor);
            this._renderedEntries.push(entry);
            this._rowActors.push(entry.actor);
            if (entry.shelfBtn)
                this._shelfButtons.push(entry.shelfBtn);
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

    _hydrateRowThumbnail(entry) {
        if (!entry || !entry.thumbWidget || entry.scope.disposed ||
            entry.thumbLoadedUri || entry.thumbLoading) {
            return;
        }

        const imageFile = entry.thumbImageFile;
        if (imageFile && typeof this._callbacks.ensureThumbnail === 'function') {
            entry.thumbLoading = true;
            Promise.resolve()
                .then(() => this._callbacks.ensureThumbnail(imageFile, entry.cancellable))
                .then(thumbPath => {
                    entry.thumbLoading = false;
                    if (entry.scope.disposed || !this._visible || this._tracker.disposed ||
                        entry.thumbImageFile !== imageFile || !isValidLocalImagePath(thumbPath)) {
                        return;
                    }
                    const uri = this._cachedPathToFileUri(thumbPath);
                    const style = buildImageThumbnailStyle(uri);
                    if (!style)
                        return;
                    try {
                        entry.thumbWidget.set_style(style);
                        entry.thumbLoadedUri = uri;
                    } catch {
                        // Actor disposed between frames
                    }
                })
                .catch(() => {
                    entry.thumbLoading = false;
                });
            return;
        }

        if (!entry.previewStyle)
            return;
        try {
            entry.thumbWidget.set_style(entry.previewStyle);
            entry.thumbLoadedUri = entry.previewUri ?? entry.previewStyle;
        } catch {
            // Actor disposed between frames
        }
    }

    _scheduleThumbnailHydration(gen) {
        if (this._openTransitionActive || this._thumbHydrationScheduled || this._pendingThumbs.length === 0)
            return;
        if (!this._rowScope || this._rowScope.disposed)
            return;

        this._thumbHydrationScheduled = true;
        this._rowScope.idle(() => {
            if (this._openTransitionActive || gen !== this._renderGen || !this._visible ||
                !this._rowScope || this._rowScope.disposed) {
                this._thumbHydrationScheduled = false;
                return false;
            }

            const count = Math.min(THUMBNAIL_BATCH_SIZE, this._pendingThumbs.length);
            for (let i = 0; i < count; i++) {
                const entry = this._pendingThumbs.shift();
                this._hydrateRowThumbnail(entry);
            }

            if (this._pendingThumbs.length === 0) {
                this._thumbHydrationScheduled = false;
                return false;
            }
            return true;
        });
    }

    _updateItemRow(entry, item, index) {
        if (!entry || entry.scope.disposed)
            return;

        // Update quick-select index badge (1-9)
        if (index < 9) {
            if (entry.indexLabel) {
                entry.indexLabel.set_text(String(index + 1));
                entry.indexLabel.visible = true;
            } else {
                const indexLabel = new St.Label({
                    style_class: 'nomon-clip-item-index',
                    text: String(index + 1),
                    y_align: Clutter.ActorAlign.CENTER,
                });
                entry.itemMain.insert_child_at_index(indexLabel, 0);
                entry.indexLabel = indexLabel;
            }
        } else if (entry.indexLabel) {
            entry.indexLabel.visible = false;
        }

        // Update text and metadata labels
        entry.previewLabel.set_text(item.preview || item.text || '');
        entry.metaLabel.set_text(formatMeta(item));
        const accessibleName = formatClipItemAccessibleName(item);
        setActorAccessibleName(entry.actor, accessibleName);
        setActorAccessibleName(entry.itemMain, accessibleName);

        // Update pin button state and resting pin indicator
        if (item.pinned)
            entry.pinBtn.add_style_class_name('nomon-clip-row-btn-pinned');
        else
            entry.pinBtn.remove_style_class_name('nomon-clip-row-btn-pinned');
        entry.pinBtn.accessible_name = item.pinned ? 'Unpin item' : 'Pin item';
        this._syncRowActionVisibility(entry);

        // Update shelf bridge visibility
        if (entry.shelfBtn)
            entry.shelfBtn.visible = this._shelfBridgeAvailable;

        // Update thumbnail only when the backing image reference changed
        if (entry.thumbWidget) {
            const nextImageFile = typeof item.imageFile === 'string' && item.imageFile.trim()
                ? item.imageFile.trim()
                : null;
            if (nextImageFile !== entry.thumbImageFile) {
                const preview = resolveItemPreviewModel(item, {
                    resolveThumbPath: this._callbacks.resolveThumbPath,
                    resolveImagePath: this._callbacks.resolveImagePath,
                    pathToFileUri: imagePath => this._cachedPathToFileUri(imagePath),
                });
                entry.thumbImageFile = nextImageFile;
                entry.thumbLoadedUri = null;
                entry.thumbLoading = false;
                entry.previewStyle = preview.type === 'image' ? preview.style : null;
                entry.previewUri = preview.type === 'image' ? preview.uri : null;
                try {
                    entry.thumbWidget.set_style(null);
                } catch {
                    // Actor disposed
                }
            }
        }
    }

    _buildItemRow(item, index, signature = computeRowSignature(item, index)) {
        const rowScope = this._ensureRowScope().createScope();
        const cancellable = rowScope.createCancellable();

        const accessibleName = formatClipItemAccessibleName(item);
        const row = new St.BoxLayout({
            style_class: 'nomon-clip-item',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            track_hover: true,
            x_expand: true,
        });
        applyActorA11y(row, {
            role: Atk.Role.LIST_ITEM,
            name: accessibleName,
        });

        // Clickable item main area (sibling of action buttons so pin/delete/send
        // clicks can never trigger item selection or close the palette).
        const itemMain = new St.BoxLayout({
            style_class: 'nomon-clip-item-main',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        applyActorA11y(itemMain, {
            role: Atk.Role.PUSH_BUTTON,
            name: accessibleName,
        });

        // Compact quick-select index badge (1-9) for the first nine rows
        let indexLabel = null;
        if (index < 9) {
            indexLabel = new St.Label({
                style_class: 'nomon-clip-item-index',
                text: String(index + 1),
                y_align: Clutter.ActorAlign.CENTER,
            });
            itemMain.add_child(indexLabel);
        }

        // Leading swatch (colors), thumbnail (images), or symbolic icon
        const preview = resolveItemPreviewModel(item, {
            resolveThumbPath: this._callbacks.resolveThumbPath,
            resolveImagePath: this._callbacks.resolveImagePath,
            pathToFileUri: imagePath => this._cachedPathToFileUri(imagePath),
        });
        let thumbWidget = null;
        let previewStyle = null;
        let previewUri = null;
        const thumbImageFile = item.kind === 'image' && typeof item.imageFile === 'string' && item.imageFile.trim()
            ? item.imageFile.trim()
            : null;
        if (preview.type === 'color') {
            const safeColor = parseColorLiteral(preview.colorValue);
            if (safeColor) {
                const swatch = new St.Widget({
                    style_class: 'nomon-clip-swatch',
                    y_align: Clutter.ActorAlign.CENTER,
                    style: `background-color: ${safeColor};`,
                });
                itemMain.add_child(swatch);
            } else {
                itemMain.add_child(new St.Icon({
                    icon_name: KIND_ICONS.color,
                    style_class: 'nomon-clip-item-icon',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }
        } else if (preview.type === 'image') {
            thumbWidget = new St.Widget({
                style_class: 'nomon-clip-thumb',
                y_align: Clutter.ActorAlign.CENTER,
            });
            previewStyle = preview.style;
            previewUri = preview.uri;
            itemMain.add_child(thumbWidget);
        } else {
            itemMain.add_child(new St.Icon({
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
        const previewLabel = new St.Label({
            style_class: 'nomon-clip-item-preview',
            text: item.preview || item.text || '',
        });
        const metaLabel = new St.Label({
            style_class: 'nomon-clip-item-meta',
            text: formatMeta(item),
        });
        textCol.add_child(previewLabel);
        textCol.add_child(metaLabel);
        itemMain.add_child(textCol);

        const entry = {
            id: item.id,
            kind: typeof item.kind === 'string' ? item.kind : 'text',
            item,
            index,
            signature,
            scope: rowScope,
            cancellable,
            actor: row,
            itemMain,
            indexLabel,
            thumbWidget,
            thumbImageFile,
            thumbLoadedUri: null,
            thumbLoading: false,
            previewStyle,
            previewUri,
            previewLabel,
            metaLabel,
            pinIndicator: null,
            actionsBox: null,
            actionButtons: [],
            hovered: false,
            focusWithin: false,
            pinBtn: null,
            shelfBtn: null,
        };

        if (thumbWidget)
            this._pendingThumbs.push(entry);

        rowScope.connect(itemMain, 'button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;
            this._selectedIndex = entry.index;
            this._syncSelectionClasses();
            this._callbacks.onSelectItem?.(entry.item);
            return Clutter.EVENT_STOP;
        });
        row.add_child(itemMain);

        // Compact resting pinned indicator (shown only when pinned and row actions are hidden)
        const pinIndicator = new St.Icon({
            icon_name: 'view-pin-symbolic',
            style_class: 'nomon-clip-row-pin-indicator',
            y_align: Clutter.ActorAlign.CENTER,
            visible: Boolean(item.pinned),
        });
        row.add_child(pinIndicator);
        entry.pinIndicator = pinIndicator;

        // Row action buttons (revealed on selected, hovered, or focused row; keyboard-focusable)
        const actions = new St.BoxLayout({
            style_class: 'nomon-clip-row-actions',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        const actionButtons = [];

        const previewBtn = new St.Button({
            style_class: 'nomon-clip-row-btn',
            accessible_name: 'Toggle full preview',
            can_focus: true,
            track_hover: true,
            reactive: true,
            child: new St.Icon({icon_name: 'view-reveal-symbolic', icon_size: 14}),
        });
        rowScope.connect(previewBtn, 'clicked', () => {
            this._selectedIndex = entry.index;
            this._syncSelectionClasses();
            this._togglePreviewPanel(entry.item);
        });
        actions.add_child(previewBtn);
        actionButtons.push(previewBtn);

        if (isEditableClipKind(item.kind)) {
            const editBtn = new St.Button({
                style_class: 'nomon-clip-row-btn',
                accessible_name: 'Edit item',
                can_focus: true,
                track_hover: true,
                reactive: true,
                child: new St.Icon({icon_name: 'document-edit-symbolic', icon_size: 14}),
            });
            rowScope.connect(editBtn, 'clicked', () => {
                this._selectedIndex = entry.index;
                this._syncSelectionClasses();
                this._openEditPanel(entry.item);
            });
            actions.add_child(editBtn);
            actionButtons.push(editBtn);
        }

        const pinBtn = new St.Button({
            style_class: item.pinned
                ? 'nomon-clip-row-btn nomon-clip-row-btn-pinned'
                : 'nomon-clip-row-btn',
            accessible_name: item.pinned ? 'Unpin item' : 'Pin item',
            can_focus: true,
            track_hover: true,
            reactive: true,
            child: new St.Icon({icon_name: 'view-pin-symbolic', icon_size: 14}),
        });
        rowScope.connect(pinBtn, 'clicked', () => {
            this._callbacks.onTogglePin?.(entry.item);
        });
        actions.add_child(pinBtn);
        actionButtons.push(pinBtn);
        entry.pinBtn = pinBtn;

        const shelfBtn = new St.Button({
            style_class: 'nomon-clip-row-btn nomon-clip-shelf-btn',
            accessible_name: 'Send to Shelf',
            can_focus: true,
            track_hover: true,
            reactive: true,
            visible: this._shelfBridgeAvailable,
            child: new St.Icon({icon_name: 'document-send-symbolic', icon_size: 14}),
        });
        rowScope.connect(shelfBtn, 'clicked', () => {
            if (!this._shelfBridgeAvailable)
                return;
            this._callbacks.onSendToShelf?.(entry.item);
        });
        actions.add_child(shelfBtn);
        actionButtons.push(shelfBtn);
        entry.shelfBtn = shelfBtn;

        if (item.kind === 'files' || item.kind === 'image') {
            const sendBtn = new St.Button({
                style_class: 'nomon-clip-row-btn',
                accessible_name: 'Open with Nomon File',
                can_focus: true,
                track_hover: true,
                reactive: true,
                child: new St.Icon({icon_name: 'document-save-symbolic', icon_size: 14}),
            });
            rowScope.connect(sendBtn, 'clicked', () => {
                this._callbacks.onSendToNomonFile?.(entry.item);
            });
            actions.add_child(sendBtn);
            actionButtons.push(sendBtn);
        }

        const delBtn = new St.Button({
            style_class: 'nomon-clip-row-btn nomon-clip-row-btn-delete',
            accessible_name: 'Delete item',
            can_focus: true,
            track_hover: true,
            reactive: true,
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
        });
        rowScope.connect(delBtn, 'clicked', () => {
            this._callbacks.onDeleteItem?.(entry.item);
        });
        actions.add_child(delBtn);
        actionButtons.push(delBtn);

        entry.actionsBox = actions;
        entry.actionButtons = actionButtons;

        rowScope.connect(row, 'notify::hover', () => {
            entry.hovered = Boolean(row.hover);
            this._syncRowActionVisibility(entry);
        });
        for (const btn of actionButtons) {
            rowScope.connect(btn, 'key-focus-in', () => {
                entry.focusWithin = true;
                this._syncRowActionVisibility(entry);
            });
            rowScope.connect(btn, 'key-focus-out', () => {
                entry.focusWithin = entry.actionButtons.some(
                    actionBtn => Boolean(actionBtn.has_key_focus?.())
                );
                this._syncRowActionVisibility(entry);
            });
            rowScope.connect(btn, 'key-press-event', (_actor, event) =>
                this._onRowActionKeyPress(entry, btn, event));
        }

        row.add_child(actions);

        return entry;
    }

    _syncRowActionVisibility(entry) {
        if (!entry || entry.scope.disposed)
            return;
        const isSelected = entry.index === this._selectedIndex;
        const isActive = isSelected || entry.hovered || entry.focusWithin;
        if (entry.actionsBox)
            entry.actionsBox.visible = isActive;
        if (entry.pinIndicator)
            entry.pinIndicator.visible = Boolean(entry.item?.pinned) && !isActive;
    }

    _getSelectedRowFocusableActions() {
        if (this._items.length === 0)
            return [];
        this._ensureRowRendered(this._selectedIndex);
        const entry = this._renderedEntries[this._selectedIndex];
        if (!entry || entry.scope.disposed)
            return [];
        this._syncRowActionVisibility(entry);
        return entry.actionButtons.filter(btn => btn && btn.visible && btn.can_focus);
    }

    _focusSelectedRowActions({last = false} = {}) {
        const focusable = this._getSelectedRowFocusableActions();
        if (focusable.length === 0) {
            this._focusSearchEntry();
            return;
        }
        const targetBtn = last ? focusable[focusable.length - 1] : focusable[0];
        this._focusActor(targetBtn, () => this._focusSearchEntry());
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

    _syncSelectionClasses({scrollIntoView = true} = {}) {
        this._ensureRowRendered(this._selectedIndex);
        for (let i = 0; i < this._rowActors.length; i++) {
            const row = this._rowActors[i];
            if (i === this._selectedIndex)
                row.add_style_class_name('nomon-clip-item-selected');
            else
                row.remove_style_class_name('nomon-clip-item-selected');
        }
        for (const entry of this._renderedEntries)
            this._syncRowActionVisibility(entry);
        if (scrollIntoView)
            this._scrollSelectedIntoView();
    }

    _onSearchKeyPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            if (this._panelMode === 'edit')
                return Clutter.EVENT_PROPAGATE;
            const direction = (sym === Clutter.KEY_ISO_Left_Tab || shift) ? 'backward' : 'forward';
            this._advanceFocus('search', direction);
            return Clutter.EVENT_STOP;
        }

        return this._onKeyPress(event);
    }

    _onHeaderButtonKeyPress(targetId, event) {
        if (!this._visible || this._panelMode === 'edit')
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
        const alt = Boolean(state & Clutter.ModifierType.MOD1_MASK);
        const superMod = Boolean(state & Clutter.ModifierType.SUPER_MASK);

        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            const direction = (sym === Clutter.KEY_ISO_Left_Tab || shift) ? 'backward' : 'forward';
            this._advanceFocus(targetId, direction);
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Escape) {
            if (this._clearArmed) {
                this._setClearArmed(false);
                return Clutter.EVENT_STOP;
            }
            if (this._panelMode !== null) {
                this._closeDetailPanel(true);
                return Clutter.EVENT_STOP;
            }
            this._callbacks.onDismiss?.();
            return Clutter.EVENT_STOP;
        }

        if (!ctrl && !alt && !superMod &&
            (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space)) {
            if (targetId === 'incognito')
                this._onIncognitoClicked();
            else if (targetId === 'clear')
                this._onClearClicked();
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onTabKeyPress(tabIndex, event) {
        if (!this._visible || this._panelMode === 'edit')
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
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
                this._focusActor(targetBtn);
                this._activateTab(targetTab.id);
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            const direction = (sym === Clutter.KEY_ISO_Left_Tab || shift) ? 'backward' : 'forward';
            this._advanceFocus('tab', direction);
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

    _onRowActionKeyPress(entry, btn, event) {
        if (!this._visible || this._panelMode === 'edit')
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            const direction = (sym === Clutter.KEY_ISO_Left_Tab || shift) ? 'backward' : 'forward';
            const focusable = entry && !entry.scope.disposed
                ? entry.actionButtons.filter(actionBtn => actionBtn && actionBtn.visible && actionBtn.can_focus)
                : [];
            const currentIdx = focusable.indexOf(btn);
            const step = resolveRowActionFocusStep(currentIdx, focusable.length, direction);
            if (step.target === 'rowAction' && focusable[step.index])
                this._focusActor(focusable[step.index], () => this._focusSearchEntry());
            else
                this._focusPaletteTarget(step.target, {fromDirection: direction});
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onEditKeyPress(event) {
        if (!this._visible || this._panelMode !== 'edit')
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);

        if (sym === Clutter.KEY_Escape) {
            this._closeDetailPanel(true);
            return Clutter.EVENT_STOP;
        }

        if (ctrl && (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter)) {
            this._saveInlineEdit();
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
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
        const alt = Boolean(state & Clutter.ModifierType.MOD1_MASK);
        const superMod = Boolean(state & Clutter.ModifierType.SUPER_MASK);

        if (sym === Clutter.KEY_Escape) {
            if (this._panelMode !== null) {
                this._closeDetailPanel(true);
                return Clutter.EVENT_STOP;
            }
            if (this._clearArmed) {
                this._setClearArmed(false);
                return Clutter.EVENT_STOP;
            }
            this._callbacks.onDismiss?.();
            return Clutter.EVENT_STOP;
        }

        // While editing inline, prevent palette navigation and quick-select
        // shortcuts from hijacking text input.
        if (this._panelMode === 'edit') {
            if (ctrl && (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter)) {
                this._saveInlineEdit();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }

        // Numeric quick-select: Ctrl+1..9 (top row and numpad)
        if (ctrl && !alt && !superMod) {
            const quickDigit = QUICK_SELECT_KEY_DIGITS.get(sym);
            if (quickDigit !== undefined) {
                this._flushPendingSearch();
                const targetIndex = resolveQuickSelectIndex(quickDigit, this._items.length);
                if (targetIndex !== -1) {
                    this._setClearArmed(false);
                    this._selectedIndex = targetIndex;
                    this._syncSelectionClasses();
                    const targetItem = this._items[targetIndex];
                    if (targetItem)
                        this._callbacks.onSelectItem?.(targetItem);
                }
                return Clutter.EVENT_STOP;
            }

            if (sym === Clutter.KEY_space) {
                this._flushPendingSearch();
                if (this._items.length > 0) {
                    const item = this._items[this._selectedIndex];
                    if (item)
                        this._togglePreviewPanel(item);
                }
                return Clutter.EVENT_STOP;
            }
        }

        if (sym === Clutter.KEY_F2) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const item = this._items[this._selectedIndex];
                if (item && isEditableClipKind(item.kind))
                    this._openEditPanel(item);
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Down) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const nextIndex = Math.min(this._items.length - 1, this._selectedIndex + 1);
                if (nextIndex !== this._selectedIndex) {
                    this._selectedIndex = nextIndex;
                    this._syncSelectionClasses();
                    if (this._panelMode === 'preview')
                        this._openPreviewPanel(this._items[this._selectedIndex]);
                }
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Up) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const nextIndex = Math.max(0, this._selectedIndex - 1);
                if (nextIndex !== this._selectedIndex) {
                    this._selectedIndex = nextIndex;
                    this._syncSelectionClasses();
                    if (this._panelMode === 'preview')
                        this._openPreviewPanel(this._items[this._selectedIndex]);
                }
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const item = this._items[this._selectedIndex];
                if (item)
                    this._callbacks.onSelectItem?.(item, {invertAutoPaste: shift});
            }
            return Clutter.EVENT_STOP;
        }

        if (ctrl && !alt && !superMod && (sym === Clutter.KEY_s || sym === Clutter.KEY_S) &&
            this._shelfBridgeAvailable) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const item = this._items[this._selectedIndex];
                if (item)
                    this._callbacks.onSendToShelf?.(item);
            }
            return Clutter.EVENT_STOP;
        }

        if (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P)) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const item = this._items[this._selectedIndex];
                if (item)
                    this._callbacks.onTogglePin?.(item);
            }
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Delete && ctrl) {
            this._flushPendingSearch();
            if (this._items.length > 0) {
                const item = this._items[this._selectedIndex];
                if (item)
                    this._callbacks.onDeleteItem?.(item);
            }
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _destroy() {
        this._visible = false;
        this._cancelSearchDebounce();
        this._setClearArmed(false);
        this._closeDetailPanel(false);
        this._renderGen++;
        this._openGen++;
        this._openTransitionActive = false;
        this._lastRenderContext = null;
        this._clearEmptyState();
        this._clearAllRows();
        this._uriCache.clear();
        this._previewCache = new WeakMap();
        if (this._root) {
            destroyTopChromeActor(this._root, Main.layoutManager);
            this._root = null;
        }
        this._searchEntry = null;
        this._incognitoBtn = null;
        this._clearBtn = null;
        this._clearIcon = null;
        this._clearConfirmLabel = null;
        this._incognitoBanner = null;
        this._chipsLeftBtn = null;
        this._chipsRightBtn = null;
        this._chipsScroll = null;
        this._scrollView = null;
        this._listBox = null;
        this._detailPanel = null;
        this._detailTitle = null;
        this._detailEditBtn = null;
        this._detailCancelBtn = null;
        this._detailSaveBtn = null;
        this._detailCloseBtn = null;
        this._detailFeedback = null;
        this._detailTransformScroll = null;
        this._detailTransformBar = null;
        this._detailColorActionBar = null;
        this._detailPreviewScroll = null;
        this._detailPreviewText = null;
        this._detailImageBox = null;
        this._detailImage = null;
        this._detailImageBaseStyle = null;
        this._detailImageFallback = null;
        this._detailImageMeta = null;
        this._detailEditScroll = null;
        this._editEntry = null;
        this._footerHint = null;
        this._lastWorkArea = null;
        this._rowActors = [];
        this._shelfButtons = [];
        this._tabButtons = [];
        this._transformScope?.dispose();
        this._transformScope = null;
        this._transformButtons = [];
        this._colorActionScope?.dispose();
        this._colorActionScope = null;
        this._colorActionButtons = [];
        this._chipButtons.clear();
    }
}
