/**
 * tools/focus/ui/focusWindow.js
 *
 * Main Libadwaita window for the standalone Nomon Focus application.
 * Two views managed via Adw.ViewStack:
 * - Timer: live countdown ring, phase selector, controls, tag dropdown, ambient sound.
 * - Statistics: KPI cards, daily/weekly Cairo chart, tag breakdown, recent sessions.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {resolveThemeState} from '../../../shared/designTokens.js';
import {
    setAccessibleLabel,
    setAccessibleLabelledBy,
    setAccessiblePressed,
    setAccessibleSelected,
    setButtonAccessibleLabel,
} from '../../../shared/gtkA11y.js';
import {
    DEFAULT_THEME_CONFIG,
    getThemeFingerprint,
    resolveEffectiveTheme,
} from '../../../shared/themeLogic.js';
import {resolveExportFormat} from '../../../shared/focusExportLogic.js';
import {computeFocusStats} from '../../../shared/focusSessionsLogic.js';
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    getPhaseLabel,
} from '../../../shared/focusTimerLogic.js';
import {normalizeTranslator} from '../../../shared/gtkGettext.js';
import {
    DAILY_GOAL_MAX,
    DAILY_GOAL_MIN,
    DEFAULT_DAILY_GOAL_SESSIONS,
    clampDailyGoalSessions,
    computeDailyGoalProgress,
    formatDailyGoalCount,
} from '../../../extensions/focus/logic/dailyGoalLogic.js';
import {AMBIENT_PRESETS} from '../logic/ambientPresetsLogic.js';
import {formatDurationShort} from '../logic/focusChartLogic.js';
import {
    CUSTOM_DURATION_PRESET_ID,
    DEFAULT_DURATION_PRESET_VALUES,
    DURATION_PRESET_BOUNDS,
    DURATION_PRESETS,
    matchDurationPreset,
    normalizeDurationPresetValues,
} from '../logic/focusDurationPresetLogic.js';
import {
    DEFAULT_FOCUS_TAGS,
    isDefaultFocusTag,
    mergeSessionTags,
    normalizeCustomTags,
    normalizeHiddenTags,
    normalizeTagStoreState,
} from '../logic/focusTagLogic.js';
import {FocusSetupDialog} from './focusSetupDialog.js';
import {HeatmapWidget} from './heatmapWidget.js';
import {StatsChartWidget} from './statsChartWidget.js';
import {buildFocusAppCss, installFocusAppStyles} from './styles.js';
import {TimerRingWidget} from './timerRingWidget.js';

const QUICK_TAGS = [...DEFAULT_FOCUS_TAGS];
const ALL_TAGS_LABEL = 'All Tags';
const DEFAULT_APP_ICON_NAME = 'local.nomon.Focus';
const FALLBACK_APP_ICON_NAME = 'preferences-system-time-symbolic';

function createHistoryExportFilters() {
    if (typeof Gtk.FileFilter !== 'function' || typeof Gio.ListStore !== 'function')
        return {filters: null, defaultFilter: null};

    const csvFilter = new Gtk.FileFilter();
    csvFilter.set_name('CSV Files (*.csv)');
    csvFilter.add_pattern('*.csv');
    if (typeof csvFilter.add_mime_type === 'function')
        csvFilter.add_mime_type('text/csv');

    const jsonFilter = new Gtk.FileFilter();
    jsonFilter.set_name('JSON Files (*.json)');
    jsonFilter.add_pattern('*.json');
    if (typeof jsonFilter.add_mime_type === 'function')
        jsonFilter.add_mime_type('application/json');

    const filters = Gio.ListStore.new(Gtk.FileFilter.$gtype);
    filters.append(csvFilter);
    filters.append(jsonFilter);
    return {filters, defaultFilter: csvFilter};
}

function isFileDialogCancelled(err) {
    if (!err)
        return false;
    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.CANCELLED))
        return true;
    return false;
}

export class NomonFocusWindow {
    constructor({application, tracker, iconSearchPath = null, callbacks = {}, translator = null}) {
        this._tracker = tracker;
        this._callbacks = callbacks;
        this._translator = normalizeTranslator(translator);
        const t = this._translator.t;
        this._iconSearchPath = iconSearchPath;
        this._iconName = application?.application_id || DEFAULT_APP_ICON_NAME;
        this._sessions = [];
        this._chartGranularity = 'daily';
        this._phaseButtons = new Map();
        this._tags = [...QUICK_TAGS];
        this._hiddenTags = [];
        this._selectedTag = QUICK_TAGS[0];
        this._presetButtons = new Map();
        this._presetSelectionSeq = 0;
        this._durationPresetButtons = new Map();
        this._durationConfig = {...DEFAULT_DURATION_PRESET_VALUES};
        this._customDurationBtn = null;
        this._customDurationPopover = null;
        this._customFocusSpin = null;
        this._customShortBreakSpin = null;
        this._customLongBreakSpin = null;
        this._lastState = null;
        this._tagMenuScope = null;
        this._quickTagFlowBox = null;
        this._statsTagFilter = null;
        this._statsTagFilterDropDown = null;
        this._statsTagFilterModel = null;
        this._statsTagFilterItems = [ALL_TAGS_LABEL];
        this._syncingTagFilter = false;
        this._heatmapWeeks = 12;
        this._heatmapWidget = null;
        this._heatmapSummaryLabel = null;
        this._heatmap4wBtn = null;
        this._heatmap12wBtn = null;
        this._soundEnabled = false;
        this._setupDialog = null;
        this._closeConfirmDialog = null;
        this._mainMenuBtn = null;
        this._dailyGoalSessions = DEFAULT_DAILY_GOAL_SESSIONS;
        this._todaySessions = 0;
        this._syncingDailyGoalSpin = false;
        this._timerGoalBox = null;
        this._timerGoalCountLabel = null;
        this._timerGoalBar = null;
        this._statsGoalSpin = null;
        this._statsGoalBar = null;
        this._statsGoalCountLabel = null;
        this._statsGoalStatusLabel = null;
        this._prayerSuggestion = null;
        this._prayerBannerBox = null;
        this._prayerBannerLabel = null;
        this._prayerAcceptBtn = null;
        this._syncIndicatorBox = null;
        this._syncIndicatorLabel = null;
        this._handoffBannerRow = null;
        this._handoffBanner = null;
        this._firstRunBannerRow = null;
        this._firstRunBanner = null;

        this._styleManager = Adw.StyleManager.get_default();
        this._themeConfig = DEFAULT_THEME_CONFIG;
        this._gnomeTheme = null;
        this._applyingColorScheme = false;
        this._themeState = resolveThemeState(this._styleManager);
        this._lastThemeFingerprint = getThemeFingerprint(this._themeState);
        this._registerAppIcon();
        const initialCss = buildFocusAppCss(this._themeState);
        this._cssProvider = installFocusAppStyles(this._themeState, this._tracker, initialCss);
        this._lastAppliedCss = this._cssProvider ? initialCss : null;
        this._tracker?.addCleanup(() => {
            this._cssProvider = null;
            this._lastAppliedCss = null;
            this._lastThemeFingerprint = null;
        });

        this._window = new Adw.ApplicationWindow({
            application,
            title: t('Nomon Focus'),
            default_width: 520,
            default_height: 700,
            width_request: 420,
            height_request: 540,
            css_classes: ['nomon-focus-window'],
        });

        this._toastOverlay = new Adw.ToastOverlay();
        this._window.set_content(this._toastOverlay);

        const toolbarView = new Adw.ToolbarView();
        this._toastOverlay.set_child(toolbarView);

        this._stack = new Adw.ViewStack();
        const headerBar = new Adw.HeaderBar();

        // Sync status indicator (Shell D-Bus connection state)
        this._syncIndicatorBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-sync-indicator', 'nomon-focus-sync-local'],
        });
        const syncDot = new Gtk.Box({
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-sync-dot'],
        });
        this._syncIndicatorLabel = new Gtk.Label({
            label: 'Local',
            css_classes: ['nomon-focus-sync-label'],
        });
        this._syncIndicatorBox.append(syncDot);
        this._syncIndicatorBox.append(this._syncIndicatorLabel);
        this.setSyncStatus('local');
        headerBar.pack_start(this._syncIndicatorBox);

        if (Adw.ViewSwitcher) {
            this._viewSwitcher = new Adw.ViewSwitcher({
                stack: this._stack,
                policy: Adw.ViewSwitcherPolicy?.WIDE ?? 1,
            });
            setAccessibleLabel(this._viewSwitcher, 'Focus views');
            headerBar.set_title_widget(this._viewSwitcher);
        }

        const appMenu = new Gio.Menu();
        appMenu.append(t('Run Setup Wizard'), 'app.open-setup');
        appMenu.append(t('Open Full Settings in Manager'), 'app.open-manager-settings');
        const menuBtn = new Gtk.MenuButton({
            icon_name: 'open-menu-symbolic',
            tooltip_text: t('Main Menu'),
            primary: true,
            menu_model: appMenu,
        });
        menuBtn.update_property([Gtk.AccessibleProperty.LABEL], [t('Main menu')]);
        this._mainMenuBtn = menuBtn;
        headerBar.pack_end(menuBtn);

        toolbarView.add_top_bar(headerBar);

        // Safe D-Bus handoff banner (shown when Shell connects while a local timer is active)
        this._handoffBannerRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            visible: false,
            css_classes: ['nomon-focus-banner-row'],
        });
        this._handoffBanner = new Adw.Banner({
            title: t('Shell timer is ready'),
            button_label: t('Switch to Shell'),
            revealed: false,
            use_markup: false,
            hexpand: true,
            css_classes: ['nomon-focus-inline-banner'],
        });
        this._tracker.connect(this._handoffBanner, 'button-clicked', () => {
            this._callbacks.onSwitchToShellTimer?.();
        });
        const keepLocalBtn = new Gtk.Button({
            label: t('Keep Local'),
            valign: Gtk.Align.CENTER,
            tooltip_text: t('Keep local timer running without switching to Shell'),
            css_classes: ['flat', 'nomon-focus-banner-secondary-btn'],
        });
        keepLocalBtn.update_property([Gtk.AccessibleProperty.LABEL], [t('Keep local timer running')]);
        this._tracker.connect(keepLocalBtn, 'clicked', () => {
            this._callbacks.onKeepLocalTimer?.();
        });
        this._handoffBannerRow.append(this._handoffBanner);
        this._handoffBannerRow.append(keepLocalBtn);
        toolbarView.add_top_bar(this._handoffBannerRow);

        const timerPage = this._buildTimerPage();
        const statsPage = this._buildStatsPage();

        if (typeof this._stack.add_titled_with_icon === 'function') {
            this._stack.add_titled_with_icon(timerPage, 'timer', t('Timer'), 'alarm-symbolic');
            this._stack.add_titled_with_icon(
                statsPage,
                'stats',
                t('Statistics'),
                'view-grid-symbolic'
            );
        } else {
            this._stack.add_titled(timerPage, 'timer', t('Timer'));
            this._stack.add_titled(statsPage, 'stats', t('Statistics'));
        }

        this._tracker.connect(this._stack, 'notify::visible-child-name', () => {
            if (this.getActiveTab() !== 'timer') {
                this._tagPopover?.popdown();
                this._customDurationPopover?.popdown();
            }
        });

        toolbarView.set_content(this._stack);

        this._bindStyleManager();
    }

    _registerAppIcon() {
        try {
            const display = Gdk.Display.get_default();
            if (!display || !Gtk.IconTheme?.get_for_display)
                return;
            const theme = Gtk.IconTheme.get_for_display(display);
            if (this._iconSearchPath)
                theme.add_search_path(this._iconSearchPath);
            const resolvedIconName = theme.has_icon?.(this._iconName)
                ? this._iconName
                : FALLBACK_APP_ICON_NAME;
            Gtk.Window.set_default_icon_name(resolvedIconName);
        } catch {
            // Optional icon path unavailable in headless environments
        }
    }

    setSyncStatus(mode = 'local') {
        if (!this._syncIndicatorBox || !this._syncIndicatorLabel)
            return;

        const t = this._translator.t;
        this._syncIndicatorBox.remove_css_class('nomon-focus-sync-synced');
        this._syncIndicatorBox.remove_css_class('nomon-focus-sync-local');
        this._syncIndicatorBox.remove_css_class('nomon-focus-sync-pending');

        if (mode === 'synced') {
            this._syncIndicatorBox.add_css_class('nomon-focus-sync-synced');
            this._syncIndicatorLabel.set_label(t('Synced'));
            this._syncIndicatorBox.set_tooltip_text(t('Synced with GNOME Shell Focus extension'));
            this._syncIndicatorBox.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [t('Timer synced with GNOME Shell extension')]
            );
        } else if (mode === 'pending') {
            this._syncIndicatorBox.add_css_class('nomon-focus-sync-pending');
            this._syncIndicatorLabel.set_label(t('Local'));
            this._syncIndicatorBox.set_tooltip_text(
                t('Running local timer while GNOME Shell extension is available')
            );
            this._syncIndicatorBox.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [t('Running local timer while GNOME Shell extension is available')]
            );
        } else {
            this._syncIndicatorBox.add_css_class('nomon-focus-sync-local');
            this._syncIndicatorLabel.set_label(t('Local'));
            this._syncIndicatorBox.set_tooltip_text(t('Running locally (Shell extension not connected)'));
            this._syncIndicatorBox.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [t('Running local timer without Shell extension')]
            );
        }
    }

    setHandoffBannerVisible(visible) {
        const show = Boolean(visible);
        if (this._handoffBanner)
            this._handoffBanner.revealed = show;
        this._handoffBannerRow?.set_visible(show);
    }

    setFirstRunBannerVisible(visible) {
        const show = Boolean(visible);
        if (this._firstRunBanner)
            this._firstRunBanner.revealed = show;
        this._firstRunBannerRow?.set_visible(show);
    }

    _bindStyleManager() {
        this._applyThemeClasses(this._themeState);
        if (!this._styleManager || !this._tracker)
            return;

        const onStyleChanged = () => {
            if (this._applyingColorScheme)
                return;
            this._syncTheme();
        };
        this._tracker.connect(this._styleManager, 'notify::dark', onStyleChanged);
        this._tracker.connect(this._styleManager, 'notify::high-contrast', onStyleChanged);
        if (this._styleManager.accent_color !== undefined)
            this._tracker.connect(this._styleManager, 'notify::accent-color', onStyleChanged);
    }

    setThemeConfig(themeConfig, gnomeTheme = null) {
        this._themeConfig = themeConfig ?? DEFAULT_THEME_CONFIG;
        if (gnomeTheme)
            this._gnomeTheme = gnomeTheme;
        this._applyingColorScheme = true;
        try {
            this._applyColorSchemeForConfig(this._themeConfig);
        } finally {
            this._applyingColorScheme = false;
        }
        this._syncTheme();
    }

    _applyColorSchemeForConfig(themeConfig) {
        if (!this._styleManager || typeof this._styleManager.set_color_scheme !== 'function')
            return;
        if (!Adw.ColorScheme)
            return;

        if (themeConfig?.syncGnomeTheme || !themeConfig?.mode || themeConfig.mode === 'system')
            this._styleManager.set_color_scheme(Adw.ColorScheme.DEFAULT);
        else if (themeConfig.mode === 'dark')
            this._styleManager.set_color_scheme(Adw.ColorScheme.FORCE_DARK);
        else if (themeConfig.mode === 'light')
            this._styleManager.set_color_scheme(Adw.ColorScheme.FORCE_LIGHT);
    }

    _applyThemeClasses(themeState) {
        if (!this._window)
            return;

        if (themeState.dark) {
            this._window.add_css_class('nomon-theme-dark');
            this._window.remove_css_class('nomon-theme-light');
        } else {
            this._window.add_css_class('nomon-theme-light');
            this._window.remove_css_class('nomon-theme-dark');
        }

        if (themeState.highContrast)
            this._window.add_css_class('nomon-high-contrast');
        else
            this._window.remove_css_class('nomon-high-contrast');
    }

    _syncTheme() {
        const nextTheme = resolveEffectiveTheme({
            systemTheme: this._styleManager,
            themeConfig: this._themeConfig,
            gnomeTheme: this._gnomeTheme,
        });
        this._themeState = nextTheme;
        this._applyThemeClasses(nextTheme);
        if (this._cssProvider) {
            const nextCss = buildFocusAppCss(nextTheme);
            if (nextCss !== this._lastAppliedCss) {
                this._cssProvider.load_from_string(nextCss);
                this._lastAppliedCss = nextCss;
            }
        }
        const nextFingerprint = getThemeFingerprint(nextTheme);
        if (nextFingerprint !== this._lastThemeFingerprint) {
            this._lastThemeFingerprint = nextFingerprint;
            this._ring?.setTheme(nextTheme);
            this._chart?.setTheme(nextTheme);
            this._heatmapWidget?.setTheme(nextTheme);
        }
    }

    present() {
        this._window.present();
    }

    close() {
        this._window?.close();
    }

    get gtkWindow() {
        return this._window;
    }

    get selectedTag() {
        return this._selectedTag;
    }

    get statsTagFilter() {
        return this._statsTagFilter;
    }

    getHeatmapGrid() {
        return this._heatmapWidget?.getGrid?.() ?? null;
    }

    setStatsTagFilter(tag) {
        const clean = typeof tag === 'string' && tag.trim() ? tag.trim() : null;
        this._statsTagFilter = clean;
        this._refreshHeatmapAndChart();
        this._callbacks.onTagFilterChanged?.(this._statsTagFilter);
    }

    isTagPopoverOpen() {
        return Boolean(this._tagPopover?.get_visible());
    }

    dismissTagPopover() {
        this._tagPopover?.popdown();
    }

    isDurationPopoverOpen() {
        return Boolean(this._customDurationPopover?.get_visible());
    }

    dismissDurationPopover() {
        this._customDurationPopover?.popdown();
    }

    isMainMenuOpen() {
        return Boolean(
            this._mainMenuBtn?.get_popover?.()?.get_visible?.() ||
            this._mainMenuBtn?.get_active?.()
        );
    }

    dismissMainMenu() {
        this._mainMenuBtn?.popdown?.();
    }

    _findOpenPopover(widget) {
        if (!widget)
            return null;
        let child = widget.get_first_child?.();
        while (child) {
            if (child instanceof Gtk.Popover && child.get_visible?.())
                return child;
            const nested = this._findOpenPopover(child);
            if (nested)
                return nested;
            child = child.get_next_sibling?.();
        }
        return null;
    }

    isDropdownOpen() {
        return Boolean(this._findOpenPopover(this._statsTagFilterDropDown));
    }

    dismissDropdown() {
        this._findOpenPopover(this._statsTagFilterDropDown)?.popdown?.();
    }

    isPrayerSuggestionVisible() {
        return Boolean(this._prayerBannerBox?.get_visible?.());
    }

    isSetupDialogOpen() {
        return Boolean(this._setupDialog?.isOpen);
    }

    isCloseConfirmOpen() {
        return Boolean(this._closeConfirmDialog);
    }

    presentCloseConfirmDialog({onConfirm = null, onCancel = null} = {}) {
        if (this._closeConfirmDialog || this._tracker?.disposed)
            return;

        if (typeof Adw.AlertDialog !== 'function') {
            onConfirm?.();
            return;
        }

        const t = this._translator.t;
        const dialog = new Adw.AlertDialog({
            heading: t('Active Timer Running'),
            body: t('Closing Nomon Focus will stop your local timer session. Close anyway?'),
            default_response: 'cancel',
            close_response: 'cancel',
        });
        dialog.add_response('cancel', t('Keep Running'));
        dialog.add_response('close', t('Close Window'));
        if (Adw.ResponseAppearance?.DESTRUCTIVE !== undefined)
            dialog.set_response_appearance('close', Adw.ResponseAppearance.DESTRUCTIVE);

        this._closeConfirmDialog = dialog;
        let responseId = 0;
        let closedId = 0;
        let resolved = false;
        const finish = confirmed => {
            if (resolved)
                return;
            resolved = true;
            if (this._closeConfirmDialog === dialog)
                this._closeConfirmDialog = null;
            if (responseId) {
                this._tracker?.disconnect?.(dialog, responseId);
                responseId = 0;
            }
            if (closedId) {
                this._tracker?.disconnect?.(dialog, closedId);
                closedId = 0;
            }
            if (confirmed)
                onConfirm?.();
            else
                onCancel?.();
        };

        responseId = this._tracker.connect(dialog, 'response', (_dlg, response) => {
            finish(response === 'close');
        });
        closedId = this._tracker.connect(dialog, 'closed', () => {
            finish(false);
        });

        dialog.present(this._window);
    }

    presentSetupDialog({
        initialValues = {},
        shellConnected = false,
        hasSettings = true,
        onComplete = null,
        onSkip = null,
    } = {}) {
        if (this._setupDialog?.isOpen)
            return;

        this._tagPopover?.popdown();
        this._customDurationPopover?.popdown();
        this._setupDialog = new FocusSetupDialog({
            tracker: this._tracker,
            initialValues,
            shellConnected,
            hasSettings,
            translator: this._translator,
            onComplete,
            onSkip,
            onClosed: () => {
                this._setupDialog = null;
            },
        });
        this._setupDialog.present(this._window);
    }

    isTextInputFocused() {
        const focus = this._window?.get_focus?.();
        if (!focus)
            return false;
        return focus instanceof Gtk.Entry ||
            focus instanceof Gtk.Text ||
            focus instanceof Gtk.SpinButton ||
            typeof focus.get_editable === 'function';
    }

    isInteractiveControlFocused() {
        if (this.isTextInputFocused())
            return true;
        let widget = this._window?.get_focus?.();
        while (widget) {
            if (
                widget instanceof Gtk.Button ||
                widget instanceof Gtk.MenuButton ||
                widget instanceof Gtk.DropDown ||
                widget instanceof Gtk.ToggleButton ||
                widget instanceof Gtk.Switch ||
                widget instanceof Gtk.CheckButton
            ) {
                return true;
            }
            widget = widget.get_parent?.();
        }
        return false;
    }

    showToast(message) {
        if (!message)
            return;
        this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout: 3, use_markup: false}));
    }

    _buildTimerPage() {
        const t = this._translator.t;
        const pageBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            vexpand: true,
        });

        // Inline dismissible first-run setup banner (hidden by default)
        this._firstRunBannerRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            visible: false,
            css_classes: ['nomon-focus-banner-row'],
        });
        this._firstRunBanner = new Adw.Banner({
            title: t('Set up focus durations and alerts'),
            button_label: t('Customize'),
            revealed: false,
            use_markup: false,
            hexpand: true,
            css_classes: ['nomon-focus-inline-banner'],
        });
        this._tracker.connect(this._firstRunBanner, 'button-clicked', () => {
            this._callbacks.onOpenSetup?.();
        });
        const dismissSetupBtn = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Dismiss setup banner',
            css_classes: ['flat', 'nomon-focus-banner-secondary-btn'],
        });
        dismissSetupBtn.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Dismiss first-run setup banner']
        );
        this._tracker.connect(dismissSetupBtn, 'clicked', () => {
            this.setFirstRunBannerVisible(false);
            this._callbacks.onDismissFirstRunSetup?.();
        });
        this._firstRunBannerRow.append(this._firstRunBanner);
        this._firstRunBannerRow.append(dismissSetupBtn);
        pageBox.append(this._firstRunBannerRow);

        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
        });
        const clamp = new Adw.Clamp({maximum_size: 460});
        const root = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 14,
            margin_top: 16,
            margin_bottom: 20,
            margin_start: 16,
            margin_end: 16,
        });

        // Phase switcher bar
        const phaseBar = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            halign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-phase-bar'],
        });
        for (const phase of [FOCUS_PHASES.FOCUS, FOCUS_PHASES.SHORT_BREAK, FOCUS_PHASES.LONG_BREAK]) {
            const phaseLabel = getPhaseLabel(phase, this._translator);
            const btn = new Gtk.Button({
                label: phaseLabel,
                css_classes: ['nomon-focus-chip'],
            });
            setAccessibleLabel(btn, `${phaseLabel} phase`);
            setAccessiblePressed(btn, phase === FOCUS_PHASES.FOCUS);
            this._tracker.connect(btn, 'clicked', () => this._callbacks.onSetPhase?.(phase));
            this._phaseButtons.set(phase, btn);
            phaseBar.append(btn);
        }
        root.append(phaseBar);

        // Progress ring
        this._ring = new TimerRingWidget(this._themeState);
        root.append(this._ring.widget);

        // Primary controls row
        const controlsRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            halign: Gtk.Align.CENTER,
        });

        this._stopBtn = new Gtk.Button({
            icon_name: 'media-playback-stop-symbolic',
            tooltip_text: t('Reset Timer'),
            css_classes: ['nomon-focus-secondary-btn'],
        });
        setButtonAccessibleLabel(this._stopBtn, t('Reset timer'), t('Reset Timer'));
        this._tracker.connect(this._stopBtn, 'clicked', () => this._callbacks.onStop?.());
        controlsRow.append(this._stopBtn);

        this._toggleBtn = new Gtk.Button({
            label: t('Start Focus'),
            css_classes: ['nomon-focus-primary-btn'],
        });
        this._tracker.connect(this._toggleBtn, 'clicked', () => {
            this._callbacks.onToggle?.(this._selectedTag);
        });
        controlsRow.append(this._toggleBtn);

        this._extendBtn = new Gtk.Button({
            label: '+5m',
            tooltip_text: t('Extend Session by 5 Minutes'),
            css_classes: ['nomon-focus-secondary-btn', 'nomon-focus-extend-btn'],
            visible: false,
            sensitive: false,
        });
        this._extendBtn.update_property(
            [Gtk.AccessibleProperty.LABEL],
            [t('Extend active session by 5 minutes')]
        );
        this._tracker.connect(this._extendBtn, 'clicked', () => {
            this._callbacks.onExtend?.(300);
        });
        controlsRow.append(this._extendBtn);

        this._skipBtn = new Gtk.Button({
            icon_name: 'media-skip-forward-symbolic',
            tooltip_text: t('Skip Phase'),
            css_classes: ['nomon-focus-secondary-btn'],
        });
        setButtonAccessibleLabel(this._skipBtn, t('Skip phase'), t('Skip Phase'));
        this._tracker.connect(this._skipBtn, 'clicked', () => this._callbacks.onSkip?.());
        controlsRow.append(this._skipBtn);

        this._soundBtn = new Gtk.Button({
            icon_name: 'audio-volume-muted-symbolic',
            tooltip_text: t('Enable Completion Sound'),
            css_classes: ['nomon-focus-secondary-btn', 'nomon-focus-sound-muted'],
        });
        this._soundBtn.update_property([Gtk.AccessibleProperty.LABEL], [t('Enable completion sound')]);
        this._tracker.connect(this._soundBtn, 'clicked', () => {
            this._callbacks.onToggleSound?.(!this._soundEnabled);
        });
        controlsRow.append(this._soundBtn);

        root.append(controlsRow);

        // Non-intrusive Prayer-Aware Pomodoro suggestion chip (hidden by default)
        this._prayerBannerBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-prayer-chip'],
            visible: false,
        });
        this._prayerBannerLabel = new Gtk.Label({
            label: '',
            xalign: 0,
            hexpand: true,
            wrap: true,
            css_classes: ['nomon-focus-kpi-label'],
        });
        this._prayerBannerBox.append(this._prayerBannerLabel);

        this._prayerAcceptBtn = new Gtk.Button({
            label: 'Run',
            css_classes: ['nomon-focus-tag-chip', 'nomon-focus-tag-chip-active'],
        });
        this._tracker.connect(this._prayerAcceptBtn, 'clicked', () => {
            const suggestion = this._prayerSuggestion;
            this.hidePrayerSuggestion();
            if (suggestion?.suggestedMinutes)
                this._callbacks.onAcceptPrayerSuggestion?.(suggestion.suggestedMinutes, this._selectedTag);
        });
        this._prayerBannerBox.append(this._prayerAcceptBtn);

        const dismissPrayerBtn = new Gtk.Button({
            icon_name: 'window-close-symbolic',
            tooltip_text: 'Dismiss suggestion',
            css_classes: ['nomon-focus-secondary-btn'],
        });
        setButtonAccessibleLabel(dismissPrayerBtn, 'Dismiss prayer suggestion', 'Dismiss suggestion');
        this._tracker.connect(dismissPrayerBtn, 'clicked', () => {
            this.hidePrayerSuggestion();
        });
        this._prayerBannerBox.append(dismissPrayerBtn);
        root.append(this._prayerBannerBox);

        // Compact Daily Goal indicator (shown only when daily-goal-sessions > 0)
        this._timerGoalBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            css_classes: ['nomon-focus-goal-compact'],
            visible: false,
        });
        const timerGoalHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        timerGoalHeader.append(new Gtk.Label({
            label: 'Daily Goal',
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-kpi-label'],
        }));
        this._timerGoalCountLabel = new Gtk.Label({
            label: '0 / 4 sessions',
            xalign: 1,
            css_classes: ['nomon-focus-goal-count'],
        });
        timerGoalHeader.append(this._timerGoalCountLabel);
        this._timerGoalBox.append(timerGoalHeader);

        this._timerGoalBar = new Gtk.ProgressBar({
            hexpand: true,
            fraction: 0,
            css_classes: ['nomon-focus-goal-progress', 'nomon-focus-goal-progress-compact'],
        });
        this._timerGoalBar.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Daily focus goal progress']
        );
        this._timerGoalBox.append(this._timerGoalBar);
        root.append(this._timerGoalBox);

        // Duration Preset section (quick chips + inline Custom popover)
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const durationCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
        });
        durationCard.append(new Gtk.Label({
            label: 'Duration Preset',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));

        const durationRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            halign: Gtk.Align.START,
        });

        for (const preset of DURATION_PRESETS) {
            const btn = new Gtk.Button({
                label: preset.label,
                tooltip_text: `${preset.focusDurationMin}m focus, ${preset.shortBreakMin}m short break, ${preset.longBreakMin}m long break`,
                css_classes: ['nomon-focus-tag-chip'],
            });
            btn.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [
                    `${preset.focusDurationMin} minute focus, ${preset.shortBreakMin} minute short break, ${preset.longBreakMin} minute long break preset`,
                ]
            );
            this._tracker.connect(btn, 'clicked', () => {
                this._customDurationPopover?.popdown();
                this._callbacks.onApplyDurations?.({
                    focusDurationMin: preset.focusDurationMin,
                    shortBreakMin: preset.shortBreakMin,
                    longBreakMin: preset.longBreakMin,
                });
            });
            this._durationPresetButtons.set(preset.id, btn);
            durationRow.append(btn);
        }

        this._customDurationPopover = new Gtk.Popover({
            has_arrow: false,
            position: Gtk.PositionType.BOTTOM,
            css_classes: ['nomon-focus-popover'],
        });
        const customBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
            width_request: 250,
        });
        customBox.append(new Gtk.Label({
            label: 'Custom Durations',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));

        const buildSpinRow = (labelText, accessibleLabel, lower, upper, initialValue) => {
            const row = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 10,
            });
            row.append(new Gtk.Label({
                label: labelText,
                xalign: 0,
                hexpand: true,
                css_classes: ['nomon-focus-duration-field-label'],
            }));
            const spin = new Gtk.SpinButton({
                numeric: true,
                snap_to_ticks: true,
                adjustment: new Gtk.Adjustment({
                    lower,
                    upper,
                    step_increment: 1,
                    page_increment: 5,
                    value: initialValue,
                }),
            });
            spin.update_property([Gtk.AccessibleProperty.LABEL], [accessibleLabel]);
            row.append(spin);
            customBox.append(row);
            return spin;
        };

        this._customFocusSpin = buildSpinRow(
            'Focus (min)',
            'Focus duration in minutes',
            DURATION_PRESET_BOUNDS.focusMin,
            DURATION_PRESET_BOUNDS.focusMax,
            this._durationConfig.focusDurationMin
        );
        this._customShortBreakSpin = buildSpinRow(
            'Short Break (min)',
            'Short break duration in minutes',
            DURATION_PRESET_BOUNDS.shortBreakMin,
            DURATION_PRESET_BOUNDS.shortBreakMax,
            this._durationConfig.shortBreakMin
        );
        this._customLongBreakSpin = buildSpinRow(
            'Long Break (min)',
            'Long break duration in minutes',
            DURATION_PRESET_BOUNDS.longBreakMin,
            DURATION_PRESET_BOUNDS.longBreakMax,
            this._durationConfig.longBreakMin
        );

        const applyDurationBtn = new Gtk.Button({
            label: 'Apply',
            halign: Gtk.Align.END,
            css_classes: ['nomon-focus-primary-btn', 'nomon-focus-duration-apply-btn'],
        });
        applyDurationBtn.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Apply custom timer durations']
        );
        this._tracker.connect(applyDurationBtn, 'clicked', () => this._applyCustomDurations());
        customBox.append(applyDurationBtn);

        this._customDurationPopover.set_child(customBox);
        this._tracker.connect(this._customDurationPopover, 'notify::visible', () => {
            if (this._customDurationPopover?.get_visible())
                this._syncCustomDurationSpins();
        });

        this._customDurationBtn = new Gtk.MenuButton({
            label: 'Custom…',
            popover: this._customDurationPopover,
            tooltip_text: 'Set custom focus and break durations',
            css_classes: ['nomon-focus-duration-custom-btn'],
        });
        this._customDurationBtn.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Custom timer durations']
        );
        durationRow.append(this._customDurationBtn);

        durationCard.append(durationRow);
        this.setDurationConfig(this._durationConfig);
        root.append(durationCard);

        // Session Tag section (dropdown showing only the selected tag, with optional custom tag add)
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const tagCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
        });
        const tagSectionLabel = new Gtk.Label({
            label: 'Session Tag',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        });
        tagCard.append(tagSectionLabel);

        const triggerBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });
        this._tagMenuLabel = new Gtk.Label({
            label: this._selectedTag,
            xalign: 0,
            hexpand: true,
        });
        triggerBox.append(this._tagMenuLabel);
        triggerBox.append(new Gtk.Image({
            icon_name: 'pan-down-symbolic',
            css_classes: ['nomon-focus-dropdown-chevron'],
        }));

        this._tagPopover = new Gtk.Popover({
            has_arrow: false,
            position: Gtk.PositionType.BOTTOM,
            css_classes: ['nomon-focus-popover'],
        });
        const popoverBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            margin_top: 8,
            margin_bottom: 8,
            margin_start: 8,
            margin_end: 8,
            width_request: 260,
        });
        this._tagListBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
        });
        popoverBox.append(this._tagListBox);
        popoverBox.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));

        const addRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
        });
        this._newTagEntry = new Gtk.Entry({
            placeholder_text: 'New tag…',
            hexpand: true,
            max_length: 32,
            css_classes: ['nomon-focus-dropdown-entry'],
        });
        this._tracker.connect(this._newTagEntry, 'activate', () => this._addCustomTag());
        const addBtn = new Gtk.Button({
            icon_name: 'list-add-symbolic',
            tooltip_text: 'Add tag',
            css_classes: ['nomon-focus-dropdown-add-btn'],
        });
        setButtonAccessibleLabel(addBtn, 'Add custom tag', 'Add tag');
        this._tracker.connect(addBtn, 'clicked', () => this._addCustomTag());
        addRow.append(this._newTagEntry);
        addRow.append(addBtn);
        popoverBox.append(addRow);

        this._tagPopover.set_child(popoverBox);

        this._tagMenuBtn = new Gtk.MenuButton({
            popover: this._tagPopover,
            child: triggerBox,
            hexpand: true,
            halign: Gtk.Align.FILL,
            css_classes: ['nomon-focus-dropdown-btn'],
        });
        setAccessibleLabelledBy(this._tagMenuBtn, tagSectionLabel);
        setAccessibleLabel(this._tagMenuBtn, `Session tag: ${this._selectedTag}`);
        tagCard.append(this._tagMenuBtn);

        this._quickTagFlowBox = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            column_spacing: 6,
            row_spacing: 6,
            max_children_per_line: 6,
            homogeneous: false,
        });
        this._quickTagFlowBox.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Quick session tags']
        );
        tagCard.append(this._quickTagFlowBox);

        this._rebuildTagMenu();
        root.append(tagCard);

        // Ambient Sound section (native GStreamer, open hairline layout)
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const audioCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
        });
        const audioSectionLabel = new Gtk.Label({
            label: 'Ambient Sound',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        });
        audioCard.append(audioSectionLabel);

        const presetRow = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            column_spacing: 6,
            row_spacing: 6,
            max_children_per_line: 5,
            homogeneous: false,
        });
        for (const preset of AMBIENT_PRESETS) {
            const btn = new Gtk.Button({
                label: preset.label,
                css_classes: ['nomon-focus-tag-chip'],
            });
            setAccessibleLabel(btn, `Ambient sound: ${preset.label}`);
            this._tracker.connect(btn, 'clicked', () => {
                const seq = ++this._presetSelectionSeq;
                Promise.resolve(this._callbacks.onSelectPreset?.(preset.id))
                    .then(ok => {
                        if (seq !== this._presetSelectionSeq || this._tracker?.disposed)
                            return;
                        if (ok !== false)
                            this._setActivePresetButton(preset.id);
                        else
                            this._setActivePresetButton('off');
                    })
                    .catch(() => {
                        if (seq === this._presetSelectionSeq && !this._tracker?.disposed)
                            this._setActivePresetButton('off');
                    });
            });
            this._presetButtons.set(preset.id, btn);
            presetRow.append(btn);
        }
        this._setActivePresetButton('off');
        audioCard.append(presetRow);

        const volumeBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
        });
        volumeBox.append(new Gtk.Image({icon_name: 'audio-volume-low-symbolic'}));
        this._volumeScale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            hexpand: true,
            adjustment: new Gtk.Adjustment({
                lower: 0,
                upper: 1,
                step_increment: 0.05,
                page_increment: 0.1,
                value: 0.55,
            }),
            draw_value: false,
        });
        setAccessibleLabel(this._volumeScale, 'Ambient sound volume');
        setAccessibleLabelledBy(this._volumeScale, audioSectionLabel);
        this._tracker.connect(this._volumeScale, 'value-changed', () => {
            this._callbacks.onVolumeChanged?.(this._volumeScale.get_value());
        });
        volumeBox.append(this._volumeScale);
        volumeBox.append(new Gtk.Image({icon_name: 'audio-volume-high-symbolic'}));
        audioCard.append(volumeBox);

        root.append(audioCard);

        clamp.set_child(root);
        scroller.set_child(clamp);
        pageBox.append(scroller);
        return pageBox;
    }

    _buildStatsPage() {
        const t = this._translator.t;
        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        const clamp = new Adw.Clamp({maximum_size: 480});
        const root = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 14,
            margin_top: 16,
            margin_bottom: 20,
            margin_start: 16,
            margin_end: 16,
        });

        // Statistics view header
        const statsHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        statsHeader.append(new Gtk.Label({
            label: t('Overview'),
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-section-title'],
        }));
        if (typeof Gtk.StringList === 'function' && typeof Gtk.DropDown === 'function') {
            this._statsTagFilterModel = new Gtk.StringList({strings: [ALL_TAGS_LABEL]});
            this._statsTagFilterDropDown = new Gtk.DropDown({
                model: this._statsTagFilterModel,
                selected: 0,
                tooltip_text: 'Filter chart and heatmap by tag',
                css_classes: ['nomon-focus-filter-dropdown'],
            });
            this._statsTagFilterDropDown.update_property(
                [Gtk.AccessibleProperty.LABEL],
                ['Filter statistics by tag']
            );
            this._tracker.connect(this._statsTagFilterDropDown, 'notify::selected', () => {
                if (this._syncingTagFilter)
                    return;
                const idx = this._statsTagFilterDropDown.get_selected();
                const label = this._statsTagFilterItems[idx] ?? ALL_TAGS_LABEL;
                this._statsTagFilter = idx === 0 || label === ALL_TAGS_LABEL ? null : label;
                this._refreshHeatmapAndChart();
                this._callbacks.onTagFilterChanged?.(this._statsTagFilter);
            });
            statsHeader.append(this._statsTagFilterDropDown);
        }
        this._exportBtn = new Gtk.Button({
            label: 'Export History…',
            tooltip_text: 'Export session history to a local file',
            css_classes: ['nomon-focus-export-btn'],
        });
        this._exportBtn.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Export session history']
        );
        this._tracker.connect(this._exportBtn, 'clicked', () => {
            this._openExportDialog();
        });
        statsHeader.append(this._exportBtn);
        root.append(statsHeader);

        // 2x2 KPI grid
        const kpiGrid = new Gtk.Grid({
            column_spacing: 10,
            row_spacing: 10,
            column_homogeneous: true,
        });
        this._kpiToday = this._createKpiCard(t('Today'));
        this._kpiTotal = this._createKpiCard(t('Sessions'));
        this._kpiStreak = this._createKpiCard(t('Current Streak'));
        this._kpiBest = this._createKpiCard(t('Best Streak'));

        kpiGrid.attach(this._kpiToday.box, 0, 0, 1, 1);
        kpiGrid.attach(this._kpiTotal.box, 1, 0, 1, 1);
        kpiGrid.attach(this._kpiStreak.box, 0, 1, 1, 1);
        kpiGrid.attach(this._kpiBest.box, 1, 1, 1, 1);
        root.append(kpiGrid);

        // Daily Goal progress card with inline target adjuster
        const goalCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['nomon-focus-card'],
        });
        const goalHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        goalHeader.append(new Gtk.Label({
            label: 'Daily Goal',
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-section-title'],
        }));
        const goalTargetBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });
        goalTargetBox.append(new Gtk.Label({
            label: 'Target',
            css_classes: ['nomon-focus-muted'],
        }));
        this._statsGoalSpin = new Gtk.SpinButton({
            numeric: true,
            snap_to_ticks: true,
            tooltip_text: 'Daily focus session goal (0 to disable)',
            adjustment: new Gtk.Adjustment({
                lower: DAILY_GOAL_MIN,
                upper: DAILY_GOAL_MAX,
                step_increment: 1,
                page_increment: 2,
                value: this._dailyGoalSessions,
            }),
        });
        this._statsGoalSpin.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Daily focus session goal target']
        );
        this._tracker.connect(this._statsGoalSpin, 'value-changed', () => {
            if (this._syncingDailyGoalSpin)
                return;
            const next = clampDailyGoalSessions(this._statsGoalSpin.get_value_as_int());
            this._dailyGoalSessions = next;
            this._syncDailyGoalUi();
            this._callbacks.onSetDailyGoal?.(next);
        });
        goalTargetBox.append(this._statsGoalSpin);
        goalHeader.append(goalTargetBox);
        goalCard.append(goalHeader);

        this._statsGoalBar = new Gtk.ProgressBar({
            hexpand: true,
            fraction: 0,
            css_classes: ['nomon-focus-goal-progress'],
        });
        this._statsGoalBar.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Daily focus goal progress']
        );
        goalCard.append(this._statsGoalBar);

        const goalFooter = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        this._statsGoalCountLabel = new Gtk.Label({
            label: '0 / 4 sessions',
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-goal-count'],
        });
        this._statsGoalStatusLabel = new Gtk.Label({
            label: '',
            xalign: 1,
            css_classes: ['nomon-focus-muted'],
        });
        goalFooter.append(this._statsGoalCountLabel);
        goalFooter.append(this._statsGoalStatusLabel);
        goalCard.append(goalFooter);
        root.append(goalCard);

        this._syncDailyGoalUi();

        // Chart section
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const chartCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
        });
        const chartHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });
        chartHeader.append(new Gtk.Label({
            label: 'Focus History',
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-section-title'],
        }));

        const toggleBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            css_classes: ['nomon-focus-phase-bar'],
        });
        this._dailyBtn = new Gtk.Button({
            label: 'Daily',
            css_classes: ['nomon-focus-chip', 'nomon-focus-chip-active'],
        });
        setAccessibleLabel(this._dailyBtn, 'Daily focus chart');
        setAccessiblePressed(this._dailyBtn, true);
        this._weeklyBtn = new Gtk.Button({
            label: 'Weekly',
            css_classes: ['nomon-focus-chip'],
        });
        setAccessibleLabel(this._weeklyBtn, 'Weekly focus chart');
        setAccessiblePressed(this._weeklyBtn, false);
        this._tracker.connect(this._dailyBtn, 'clicked', () => this._setChartGranularity('daily'));
        this._tracker.connect(this._weeklyBtn, 'clicked', () => this._setChartGranularity('weekly'));
        toggleBox.append(this._dailyBtn);
        toggleBox.append(this._weeklyBtn);
        chartHeader.append(toggleBox);
        chartCard.append(chartHeader);

        this._chart = new StatsChartWidget(this._themeState);
        chartCard.append(this._chart.widget);
        root.append(chartCard);

        // Obsidian weekly/monthly Cairo activity heatmap
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const heatmapCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
        });
        const heatmapHeader = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        heatmapHeader.append(new Gtk.Label({
            label: 'Activity Heatmap',
            xalign: 0,
            hexpand: true,
            css_classes: ['nomon-focus-section-title'],
        }));
        const spanToggleBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            css_classes: ['nomon-focus-phase-bar'],
        });
        this._heatmap4wBtn = new Gtk.Button({
            label: '4W',
            tooltip_text: 'Show last 4 weeks',
            css_classes: ['nomon-focus-chip'],
        });
        setButtonAccessibleLabel(this._heatmap4wBtn, 'Show last 4 weeks', 'Show last 4 weeks');
        setAccessiblePressed(this._heatmap4wBtn, false);
        this._heatmap12wBtn = new Gtk.Button({
            label: '12W',
            tooltip_text: 'Show last 12 weeks',
            css_classes: ['nomon-focus-chip', 'nomon-focus-chip-active'],
        });
        setButtonAccessibleLabel(this._heatmap12wBtn, 'Show last 12 weeks', 'Show last 12 weeks');
        setAccessiblePressed(this._heatmap12wBtn, true);
        this._tracker.connect(this._heatmap4wBtn, 'clicked', () => this._setHeatmapWeeks(4));
        this._tracker.connect(this._heatmap12wBtn, 'clicked', () => this._setHeatmapWeeks(12));
        spanToggleBox.append(this._heatmap4wBtn);
        spanToggleBox.append(this._heatmap12wBtn);
        heatmapHeader.append(spanToggleBox);
        heatmapCard.append(heatmapHeader);

        this._heatmapSummaryLabel = new Gtk.Label({
            label: '0m · 0 sessions · 0 active days',
            xalign: 0,
            css_classes: ['nomon-focus-heatmap-summary'],
        });
        heatmapCard.append(this._heatmapSummaryLabel);

        this._heatmapWidget = new HeatmapWidget(this._themeState, {tracker: this._tracker});
        heatmapCard.append(this._heatmapWidget.widget);
        root.append(heatmapCard);

        // Tag breakdown section
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const tagsCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
        });
        tagsCard.append(new Gtk.Label({
            label: 'By Tag',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));
        this._tagsListBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
        });
        tagsCard.append(this._tagsListBox);
        root.append(tagsCard);

        // Recent sessions section
        root.append(new Gtk.Separator({css_classes: ['nomon-focus-divider']}));
        const recentCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
        });
        recentCard.append(new Gtk.Label({
            label: 'Recent Sessions',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));
        this._recentListBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
        });
        recentCard.append(this._recentListBox);
        root.append(recentCard);

        clamp.set_child(root);
        scroller.set_child(clamp);
        return scroller;
    }

    _createKpiCard(title) {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            css_classes: ['nomon-focus-card'],
        });
        const value = new Gtk.Label({
            label: '0',
            xalign: 0,
            css_classes: ['nomon-focus-kpi-value'],
        });
        const label = new Gtk.Label({
            label: title,
            xalign: 0,
            css_classes: ['nomon-focus-kpi-label'],
        });
        box.append(value);
        box.append(label);
        return {box, value};
    }

    getActiveTab() {
        return this._stack?.get_visible_child_name?.() || 'timer';
    }

    setActiveTab(tab) {
        const target = tab === 'stats' ? 'stats' : 'timer';
        this._stack?.set_visible_child_name(target);
        if (target !== 'timer') {
            this._tagPopover?.popdown();
            this._customDurationPopover?.popdown();
        }
    }

    _setActiveTab(tab) {
        this.setActiveTab(tab);
    }

    _syncCustomDurationSpins() {
        const cfg = this._durationConfig;
        if (this._customFocusSpin && this._customFocusSpin.get_value_as_int() !== cfg.focusDurationMin)
            this._customFocusSpin.set_value(cfg.focusDurationMin);
        if (this._customShortBreakSpin && this._customShortBreakSpin.get_value_as_int() !== cfg.shortBreakMin)
            this._customShortBreakSpin.set_value(cfg.shortBreakMin);
        if (this._customLongBreakSpin && this._customLongBreakSpin.get_value_as_int() !== cfg.longBreakMin)
            this._customLongBreakSpin.set_value(cfg.longBreakMin);
    }

    _applyCustomDurations() {
        this._customFocusSpin?.update?.();
        this._customShortBreakSpin?.update?.();
        this._customLongBreakSpin?.update?.();
        const next = normalizeDurationPresetValues({
            focusDurationMin: this._customFocusSpin?.get_value_as_int(),
            shortBreakMin: this._customShortBreakSpin?.get_value_as_int(),
            longBreakMin: this._customLongBreakSpin?.get_value_as_int(),
        });
        this._customDurationPopover?.popdown();
        this._callbacks.onApplyDurations?.(next);
    }

    setDurationConfig(config = {}) {
        const normalized = normalizeDurationPresetValues(config);
        this._durationConfig = normalized;
        const activeId = matchDurationPreset(normalized);

        for (const [id, btn] of this._durationPresetButtons.entries()) {
            const isActive = id === activeId;
            if (isActive)
                btn.add_css_class('nomon-focus-tag-chip-active');
            else
                btn.remove_css_class('nomon-focus-tag-chip-active');
            setAccessiblePressed(btn, isActive);
        }

        if (this._customDurationBtn) {
            const isCustom = activeId === CUSTOM_DURATION_PRESET_ID;
            if (isCustom) {
                this._customDurationBtn.add_css_class('nomon-focus-tag-chip-active');
                this._customDurationBtn.set_tooltip_text(
                    `Custom durations (${normalized.focusDurationMin}m / ${normalized.shortBreakMin}m / ${normalized.longBreakMin}m)`
                );
                this._customDurationBtn.update_property(
                    [Gtk.AccessibleProperty.LABEL],
                    [
                        `Custom timer durations active: ${normalized.focusDurationMin} minute focus, ${normalized.shortBreakMin} minute short break, ${normalized.longBreakMin} minute long break`,
                    ]
                );
            } else {
                this._customDurationBtn.remove_css_class('nomon-focus-tag-chip-active');
                this._customDurationBtn.set_tooltip_text('Set custom focus and break durations');
                this._customDurationBtn.update_property(
                    [Gtk.AccessibleProperty.LABEL],
                    ['Custom timer durations']
                );
            }
        }

        this._syncCustomDurationSpins();
    }

    _findExistingTag(tag) {
        const needle = tag.toLowerCase();
        return this._tags.find(item => item.toLowerCase() === needle) || null;
    }

    _selectTag(tag, emit = false) {
        const clean = (tag || '').trim();
        if (!clean)
            return;
        const existing = this._findExistingTag(clean);
        const resolved = existing || clean;
        if (!existing)
            this._tags.push(resolved);
        if (emit && !this._isDefaultTag(resolved)) {
            const needle = resolved.toLowerCase();
            this._hiddenTags = this._hiddenTags.filter(item => item.toLowerCase() !== needle);
        }
        this._selectedTag = resolved;
        if (this._tagMenuLabel)
            this._tagMenuLabel.set_label(resolved);
        setAccessibleLabel(this._tagMenuBtn, `Session tag: ${resolved}`);
        this._rebuildTagMenu();
        if (emit)
            this._callbacks.onSetTag?.(resolved);
    }

    getCustomTags() {
        return normalizeCustomTags(this._tags);
    }

    getHiddenTags() {
        return normalizeHiddenTags(this._hiddenTags);
    }

    getTagStoreState() {
        return normalizeTagStoreState({
            tags: this.getCustomTags(),
            hiddenTags: this.getHiddenTags(),
        });
    }

    setCustomTags(tags) {
        this.setTagState({tags, hiddenTags: this._hiddenTags});
    }

    setTagState({tags = [], hiddenTags = []} = {}) {
        const normalized = normalizeTagStoreState({tags, hiddenTags});
        this._hiddenTags = normalized.hiddenTags;
        const hiddenKeys = new Set(this._hiddenTags.map(tag => tag.toLowerCase()));

        let changed = false;
        const filtered = this._tags.filter(tag => {
            if (this._isDefaultTag(tag))
                return true;
            if (hiddenKeys.has(tag.toLowerCase())) {
                changed = true;
                return false;
            }
            return true;
        });
        if (changed)
            this._tags = filtered;

        for (const tag of normalized.tags) {
            if (!this._findExistingTag(tag)) {
                this._tags.push(tag);
                changed = true;
            }
        }

        if (hiddenKeys.has(this._selectedTag.toLowerCase()) && !this._isDefaultTag(this._selectedTag)) {
            this._selectedTag = QUICK_TAGS[0];
            if (this._tagMenuLabel)
                this._tagMenuLabel.set_label(this._selectedTag);
            setAccessibleLabel(this._tagMenuBtn, `Session tag: ${this._selectedTag}`);
            changed = true;
        }

        if (changed) {
            this._rebuildTagMenu();
            this._syncTagFilterDropdown();
        }
    }

    _addCustomTag() {
        const raw = this._newTagEntry?.get_text().trim() || '';
        if (!raw)
            return;
        const hadTag = Boolean(this._findExistingTag(raw));
        const needle = raw.toLowerCase();
        const wasHidden = this._hiddenTags.some(item => item.toLowerCase() === needle);
        if (wasHidden)
            this._hiddenTags = this._hiddenTags.filter(item => item.toLowerCase() !== needle);
        this._newTagEntry.set_text('');
        this._selectTag(raw, true);
        if (!hadTag || wasHidden) {
            this._syncTagFilterDropdown();
            this._callbacks.onTagsChanged?.(this.getCustomTags(), this.getHiddenTags());
        }
        this._tagPopover?.popdown();
    }

    _isDefaultTag(tag) {
        return isDefaultFocusTag(tag);
    }

    _removeCustomTag(tag) {
        if (!tag || this._isDefaultTag(tag))
            return;
        const needle = tag.toLowerCase();
        this._tags = this._tags.filter(item => item.toLowerCase() !== needle);
        if (!this._hiddenTags.some(item => item.toLowerCase() === needle))
            this._hiddenTags.push(tag);
        if (this._selectedTag.toLowerCase() === needle) {
            this._selectedTag = QUICK_TAGS[0];
            if (this._tagMenuLabel)
                this._tagMenuLabel.set_label(this._selectedTag);
            setAccessibleLabel(this._tagMenuBtn, `Session tag: ${this._selectedTag}`);
            this._callbacks.onSetTag?.(this._selectedTag);
        }
        this._rebuildTagMenu();
        this._syncTagFilterDropdown();
        this._callbacks.onTagRemoved?.(tag);
        this._callbacks.onTagsChanged?.(this.getCustomTags(), this.getHiddenTags());
    }

    _rebuildQuickTagPills() {
        if (!this._quickTagFlowBox)
            return;
        if (!this._tagMenuScope)
            this._tagMenuScope = this._tracker.createScope();
        this._clearFlowBox(this._quickTagFlowBox);
        for (const tag of this._tags) {
            const isActive = tag === this._selectedTag;
            const pill = new Gtk.Button({
                label: tag,
                css_classes: isActive
                    ? ['nomon-focus-tag-pill', 'nomon-focus-tag-pill-active']
                    : ['nomon-focus-tag-pill'],
            });
            setAccessibleLabel(pill, `Select tag ${tag}`);
            setAccessiblePressed(pill, isActive);
            this._tagMenuScope.connect(pill, 'clicked', () => {
                this._selectTag(tag, true);
            });
            this._quickTagFlowBox.append(pill);
        }
    }

    _clearFlowBox(flowBox) {
        if (!flowBox)
            return;
        if (typeof flowBox.remove_all === 'function') {
            flowBox.remove_all();
            return;
        }
        let child = flowBox.get_first_child?.();
        while (child) {
            const next = child.get_next_sibling?.();
            flowBox.remove?.(child);
            child = next;
        }
    }

    _rebuildTagMenu() {
        if (!this._tagListBox)
            return;
        this._tagMenuScope?.dispose();
        this._tagMenuScope = this._tracker.createScope();
        this._clearBox(this._tagListBox);
        for (const tag of this._tags) {
            const isActive = tag === this._selectedTag;
            const row = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 6,
            });
            const selectRow = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 8,
                hexpand: true,
            });
            selectRow.append(new Gtk.Label({
                label: tag,
                xalign: 0,
                hexpand: true,
            }));
            if (isActive) {
                selectRow.append(new Gtk.Image({
                    icon_name: 'object-select-symbolic',
                    css_classes: ['nomon-focus-dropdown-check'],
                }));
            }
            const btn = new Gtk.Button({
                child: selectRow,
                hexpand: true,
                css_classes: isActive
                    ? ['nomon-focus-dropdown-item', 'nomon-focus-dropdown-item-active']
                    : ['nomon-focus-dropdown-item'],
            });
            setAccessibleSelected(btn, isActive);
            this._tagMenuScope.connect(btn, 'clicked', () => {
                this._tagPopover?.popdown();
                this._selectTag(tag, true);
            });
            row.append(btn);

            if (!this._isDefaultTag(tag)) {
                const removeBtn = new Gtk.Button({
                    icon_name: 'window-close-symbolic',
                    tooltip_text: `Remove tag ${tag}`,
                    valign: Gtk.Align.CENTER,
                    css_classes: ['nomon-focus-tag-remove-btn'],
                });
                removeBtn.update_property(
                    [Gtk.AccessibleProperty.LABEL],
                    [`Remove tag ${tag}`]
                );
                this._tagMenuScope.connect(removeBtn, 'clicked', () => {
                    this._removeCustomTag(tag);
                });
                row.append(removeBtn);
            }

            this._tagListBox.append(row);
        }
        this._rebuildQuickTagPills();
    }

    _setHeatmapWeeks(weeks) {
        const next = weeks === 4 ? 4 : 12;
        this._heatmapWeeks = next;
        if (next === 4) {
            this._heatmap4wBtn?.add_css_class('nomon-focus-chip-active');
            this._heatmap12wBtn?.remove_css_class('nomon-focus-chip-active');
        } else {
            this._heatmap12wBtn?.add_css_class('nomon-focus-chip-active');
            this._heatmap4wBtn?.remove_css_class('nomon-focus-chip-active');
        }
        setAccessiblePressed(this._heatmap4wBtn, next === 4);
        setAccessiblePressed(this._heatmap12wBtn, next !== 4);
        this._refreshHeatmapAndChart();
    }

    _getFilteredSessionsForStats() {
        const filter = this._statsTagFilter;
        if (!filter)
            return this._sessions;
        const needle = filter.toLowerCase();
        return this._sessions.filter(
            item => String(item?.tag || '').trim().toLowerCase() === needle
        );
    }

    _syncTagFilterDropdown(availableTags = []) {
        if (!this._statsTagFilterModel || !this._statsTagFilterDropDown)
            return;

        const seen = new Set();
        const items = [ALL_TAGS_LABEL];
        const addUnique = raw => {
            const clean = typeof raw === 'string' ? raw.trim() : '';
            if (!clean)
                return;
            const key = clean.toLowerCase();
            if (seen.has(key) || key === ALL_TAGS_LABEL.toLowerCase())
                return;
            seen.add(key);
            items.push(clean);
        };
        for (const tag of availableTags)
            addUnique(tag);
        for (const tag of this._tags)
            addUnique(tag);

        const unchanged = items.length === this._statsTagFilterItems.length &&
            items.every((val, idx) => val === this._statsTagFilterItems[idx]);

        this._syncingTagFilter = true;
        try {
            if (!unchanged) {
                const count = this._statsTagFilterModel.get_n_items?.() ?? 0;
                if (typeof this._statsTagFilterModel.splice === 'function')
                    this._statsTagFilterModel.splice(0, count, items);
                this._statsTagFilterItems = items;
            }
            let targetIdx = 0;
            if (this._statsTagFilter) {
                const needle = this._statsTagFilter.toLowerCase();
                const found = items.findIndex((val, idx) => idx > 0 && val.toLowerCase() === needle);
                if (found > 0)
                    targetIdx = found;
                else
                    this._statsTagFilter = null;
            }
            if (this._statsTagFilterDropDown.get_selected?.() !== targetIdx)
                this._statsTagFilterDropDown.set_selected?.(targetIdx);
        } finally {
            this._syncingTagFilter = false;
        }
    }

    _refreshHeatmapAndChart() {
        const filteredSessions = this._getFilteredSessionsForStats();
        this._chart?.update(filteredSessions, this._chartGranularity);

        if (!this._heatmapWidget)
            return;
        const grid = this._heatmapWidget.update(this._sessions, {
            weeks: this._heatmapWeeks,
            tagFilter: this._statsTagFilter,
        });
        if (this._heatmapSummaryLabel) {
            const sessionNoun = grid.totalSessions === 1 ? 'session' : 'sessions';
            const dayNoun = grid.activeDays === 1 ? 'day' : 'days';
            const scope = grid.tagFilter ? ` · ${grid.tagFilter}` : '';
            this._heatmapSummaryLabel.set_label(
                `${formatDurationShort(grid.totalFocusSec)} · ${grid.totalSessions} ${sessionNoun} · ${grid.activeDays} active ${dayNoun}${scope}`
            );
        }
    }

    _setChartGranularity(granularity) {
        this._chartGranularity = granularity;
        const isDaily = granularity === 'daily';
        if (isDaily) {
            this._dailyBtn.add_css_class('nomon-focus-chip-active');
            this._weeklyBtn.remove_css_class('nomon-focus-chip-active');
        } else {
            this._weeklyBtn.add_css_class('nomon-focus-chip-active');
            this._dailyBtn.remove_css_class('nomon-focus-chip-active');
        }
        setAccessiblePressed(this._dailyBtn, isDaily);
        setAccessiblePressed(this._weeklyBtn, !isDaily);
        this._chart.update(this._getFilteredSessionsForStats(), this._chartGranularity);
    }

    _setActivePresetButton(presetId) {
        for (const [id, btn] of this._presetButtons.entries()) {
            const isActive = id === presetId;
            if (isActive)
                btn.add_css_class('nomon-focus-tag-chip-active');
            else
                btn.remove_css_class('nomon-focus-tag-chip-active');
            setAccessiblePressed(btn, isActive);
        }
    }

    showPrayerSuggestion(suggestion) {
        if (!this._prayerBannerBox || !suggestion?.shouldSuggest)
            return;
        this._prayerSuggestion = suggestion;
        const name = suggestion.prayerName || 'Next prayer';
        this._prayerBannerLabel?.set_label(
            `${name} in ${suggestion.minutesRemaining} min — run ${suggestion.suggestedMinutes} min session instead?`
        );
        this._prayerAcceptBtn?.set_label(`Run ${suggestion.suggestedMinutes}m`);
        this._prayerBannerBox.set_visible(true);
    }

    hidePrayerSuggestion() {
        this._prayerSuggestion = null;
        this._prayerBannerBox?.set_visible(false);
    }

    updateTimerState(state) {
        if (!state)
            return;
        this._lastState = state;
        this._ring.updateState(state);

        const t = this._translator.t;
        const isRunning = state.status === FOCUS_STATUS.RUNNING;
        const isPaused = state.status === FOCUS_STATUS.PAUSED;
        const isActive = isRunning || isPaused;
        if (isRunning)
            this._toggleBtn.set_label(t('Pause'));
        else if (isPaused)
            this._toggleBtn.set_label(t('Resume'));
        else
            this._toggleBtn.set_label(t('Start %s').replace('%s', getPhaseLabel(state.phase, this._translator)));

        this._stopBtn.set_sensitive(isActive);
        this._extendBtn.set_visible(isActive);
        this._extendBtn.set_sensitive(isActive);

        for (const [phase, btn] of this._phaseButtons.entries()) {
            const isActive = phase === state.phase;
            if (isActive)
                btn.add_css_class('nomon-focus-chip-active');
            else
                btn.remove_css_class('nomon-focus-chip-active');
            setAccessiblePressed(btn, isActive);
        }

        const activeTag = (state.tag || 'Deep Work').trim() || 'Deep Work';
        if (activeTag !== this._selectedTag || !this._findExistingTag(activeTag))
            this._selectTag(activeTag, false);

        if (typeof state.soundEnabled === 'boolean')
            this.setSoundEnabled(state.soundEnabled);
    }

    setSoundEnabled(enabled) {
        const next = Boolean(enabled);
        this._soundEnabled = next;
        if (!this._soundBtn)
            return;

        const t = this._translator.t;
        this._soundBtn.set_icon_name(
            next ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic'
        );
        const label = next ? t('Mute completion sound') : t('Enable completion sound');
        setButtonAccessibleLabel(
            this._soundBtn,
            label,
            next ? t('Mute Completion Sound') : t('Enable Completion Sound')
        );
        if (next)
            this._soundBtn.remove_css_class('nomon-focus-sound-muted');
        else
            this._soundBtn.add_css_class('nomon-focus-sound-muted');
    }

    _openExportDialog() {
        if (this._tracker?.disposed)
            return;

        if (typeof Gtk.FileDialog !== 'function') {
            this.showToast('File export dialog is unavailable in this GTK version');
            return;
        }

        const {filters, defaultFilter} = createHistoryExportFilters();
        const fileDialog = new Gtk.FileDialog({
            title: 'Export Focus History',
            initial_name: 'nomon-focus-history.csv',
            modal: true,
        });
        if (filters)
            fileDialog.set_filters(filters);
        if (defaultFilter)
            fileDialog.set_default_filter(defaultFilter);

        const cancellable = this._tracker.createCancellable();
        fileDialog.save(this._window, cancellable, (dlg, res) => {
            let filePath = null;
            try {
                const file = dlg.save_finish(res);
                filePath = file?.get_path?.() ?? null;
            } catch (err) {
                this._tracker.releaseCancellable(cancellable);
                if (!isFileDialogCancelled(err) && !this._tracker?.disposed)
                    this.showToast('Failed to open export file dialog');
                return;
            }

            if (!filePath || this._tracker?.disposed) {
                this._tracker.releaseCancellable(cancellable);
                return;
            }

            const format = resolveExportFormat(filePath);
            Promise.resolve(
                this._callbacks.onExportHistory?.(filePath, format, this._sessions, cancellable)
            ).then(result => {
                if (this._tracker?.disposed || cancellable.is_cancelled())
                    return;
                const exportedFormat = String(result?.format || format).toUpperCase();
                const count = Number.isFinite(result?.count) ? result.count : this._sessions.length;
                const noun = count === 1 ? 'session' : 'sessions';
                this.showToast(`Exported ${count} ${noun} as ${exportedFormat}`);
            }).catch(err => {
                if (!isFileDialogCancelled(err) && !this._tracker?.disposed)
                    this.showToast('Failed to export session history');
            }).finally(() => {
                this._tracker.releaseCancellable(cancellable);
            });
        });
    }

    _clearBox(box) {
        let child = box.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            box.remove(child);
            child = next;
        }
    }

    setDailyGoalSessions(goalSessions) {
        const next = clampDailyGoalSessions(goalSessions);
        this._dailyGoalSessions = next;
        if (this._statsGoalSpin && this._statsGoalSpin.get_value_as_int() !== next) {
            this._syncingDailyGoalSpin = true;
            try {
                this._statsGoalSpin.set_value(next);
            } finally {
                this._syncingDailyGoalSpin = false;
            }
        }
        this._syncDailyGoalUi();
    }

    _syncDailyGoalUi() {
        const progress = computeDailyGoalProgress(this._todaySessions, this._dailyGoalSessions);
        const countText = formatDailyGoalCount(progress);

        if (this._timerGoalBox)
            this._timerGoalBox.set_visible(progress.enabled);

        if (this._timerGoalCountLabel) {
            this._timerGoalCountLabel.set_label(
                progress.reached ? `${countText} · Reached` : countText
            );
        }

        if (this._timerGoalBar) {
            this._timerGoalBar.set_fraction(progress.ratio);
            if (progress.reached)
                this._timerGoalBar.add_css_class('nomon-focus-goal-reached');
            else
                this._timerGoalBar.remove_css_class('nomon-focus-goal-reached');
        }

        if (this._statsGoalBar) {
            this._statsGoalBar.set_visible(progress.enabled);
            this._statsGoalBar.set_fraction(progress.ratio);
            if (progress.reached)
                this._statsGoalBar.add_css_class('nomon-focus-goal-reached');
            else
                this._statsGoalBar.remove_css_class('nomon-focus-goal-reached');
        }

        if (this._statsGoalCountLabel) {
            this._statsGoalCountLabel.set_label(
                progress.enabled ? countText : 'Daily goal disabled'
            );
        }

        if (this._statsGoalStatusLabel) {
            if (!progress.enabled) {
                this._statsGoalStatusLabel.set_label('Set target above 0 to track');
                this._statsGoalStatusLabel.remove_css_class('nomon-focus-goal-status-reached');
                this._statsGoalStatusLabel.add_css_class('nomon-focus-muted');
            } else if (progress.reached) {
                this._statsGoalStatusLabel.set_label('Goal reached');
                this._statsGoalStatusLabel.remove_css_class('nomon-focus-muted');
                this._statsGoalStatusLabel.add_css_class('nomon-focus-goal-status-reached');
            } else {
                const remNoun = progress.remaining === 1 ? 'session' : 'sessions';
                this._statsGoalStatusLabel.set_label(`${progress.remaining} ${remNoun} left`);
                this._statsGoalStatusLabel.remove_css_class('nomon-focus-goal-status-reached');
                this._statsGoalStatusLabel.add_css_class('nomon-focus-muted');
            }
        }
    }

    updateSessions(sessions) {
        this._sessions = Array.isArray(sessions) ? sessions : [];
        const stats = computeFocusStats(this._sessions);
        this._todaySessions = stats.todaySessions;

        this._kpiToday.value.set_label(formatDurationShort(stats.todayFocusSec));
        this._kpiTotal.value.set_label(String(stats.totalSessions));
        this._kpiStreak.value.set_label(`${stats.currentStreakDays}d`);
        this._kpiBest.value.set_label(`${stats.bestStreakDays}d`);

        this._syncDailyGoalUi();

        const merged = mergeSessionTags(
            this._tags,
            stats.tagBreakdown.map(entry => entry?.tag),
            this._hiddenTags
        );
        if (merged.changed) {
            this._tags = merged.tags;
            this._rebuildTagMenu();
        }

        this._syncTagFilterDropdown(stats.tagBreakdown.map(entry => entry.tag));
        this._refreshHeatmapAndChart();

        // Tag breakdown
        this._clearBox(this._tagsListBox);
        if (stats.tagBreakdown.length === 0) {
            this._tagsListBox.append(new Gtk.Label({
                label: 'Complete a focus session to see tag totals.',
                xalign: 0,
                css_classes: ['nomon-focus-muted'],
            }));
        } else {
            for (const entry of stats.tagBreakdown.slice(0, 6)) {
                const row = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8});
                row.append(new Gtk.Label({
                    label: entry.tag,
                    xalign: 0,
                    hexpand: true,
                }));
                row.append(new Gtk.Label({
                    label: `${formatDurationShort(entry.totalSec)} · ${entry.count}`,
                    css_classes: ['nomon-focus-muted'],
                }));
                this._tagsListBox.append(row);
            }
        }

        // Recent sessions
        this._clearBox(this._recentListBox);
        const recent = [];
        for (let i = this._sessions.length - 1; i >= 0 && recent.length < 6; i--) {
            const s = this._sessions[i];
            if (s && s.completed && s.phase === FOCUS_PHASES.FOCUS)
                recent.push(s);
        }
        if (recent.length === 0) {
            this._recentListBox.append(new Gtk.Label({
                label: 'No sessions recorded yet.',
                xalign: 0,
                css_classes: ['nomon-focus-muted'],
            }));
        } else {
            for (const item of recent) {
                const dateLabel = new Date(item.endedAt).toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                });
                const row = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8});
                row.append(new Gtk.Label({
                    label: item.tag,
                    xalign: 0,
                    hexpand: true,
                }));
                row.append(new Gtk.Label({
                    label: `${formatDurationShort(item.durationSec)} · ${dateLabel}`,
                    css_classes: ['nomon-focus-muted'],
                }));
                this._recentListBox.append(row);
            }
        }
    }
}
