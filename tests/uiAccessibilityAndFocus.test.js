/**
 * tests/uiAccessibilityAndFocus.test.js
 *
 * Focused unit and contract tests for:
 * - Part A: Manager _focusDetailPane() live widget filtering & priority,
 *   detail scroll reset on UUID change vs. same-UUID refresh preservation,
 *   narrow-view enable switch sync & pending-toggle focus restoration,
 *   and accessible sidebar status symbolic icons + row labels.
 * - Part B: Shared GTK 4 accessibility helpers (shared/gtkA11y.js) with
 *   change-guarded updates, Focus widget roles/labels/states, and Manager
 *   widget accessible labels.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {describe, test, assert, assertEqual, assertDeepEqual} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {
    applyActorA11y,
    formatAccessibleParts,
    resolveAtkRole,
    setActorAccessibleName,
    setActorAccessibleRole,
    setActorCanFocus,
} from '../shared/a11yHelpers.js';
import {
    setAccessibleDescription,
    setAccessibleLabel,
    setAccessibleLabelledBy,
    setAccessiblePressed,
    setAccessibleSelected,
    setButtonAccessibleLabel,
} from '../shared/gtkA11y.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {FOCUS_PHASES, FOCUS_STATUS} from '../shared/focusTimerLogic.js';
import {buildChartDataset} from '../tools/focus/logic/focusChartLogic.js';
import {
    StatsChartWidget,
    formatStatsChartAccessibleLabel,
} from '../tools/focus/ui/statsChartWidget.js';
import {
    TimerRingWidget,
    formatTimerRingAccessibleLabel,
} from '../tools/focus/ui/timerRingWidget.js';
import {PreviewRegistry} from '../tools/manager/logic/previewRegistry.js';
import {NomonManagerWindow} from '../tools/manager/ui/managerWindow.js';
import {PreviewCard} from '../tools/manager/ui/previewCard.js';
import {
    createSidebarRow,
    resolveSidebarStatusIndicator,
    syncStatusDot,
    updateSidebarRow,
} from '../tools/manager/ui/sidebarPane.js';
import {buildManagerCssForTheme} from '../tools/manager/ui/styles.js';
import {buildDependencySection} from '../tools/manager/ui/dependencySection.js';
import {buildControlsSection, syncControlsSection} from '../tools/manager/ui/detailSections.js';

function createMockA11yWidget(extra = {}) {
    const props = new Map();
    const states = new Map();
    const relations = new Map();
    const counts = {property: 0, state: 0, relation: 0, tooltip: 0};
    let tooltip = null;
    const classes = new Set();

    return {
        visible: true,
        sensitive: true,
        label: null,
        iconName: null,
        props,
        states,
        relations,
        counts,
        get tooltip() {
            return tooltip;
        },
        set_tooltip_text(text) {
            tooltip = text;
            counts.tooltip += 1;
        },
        set_label(text) {
            this.label = text;
        },
        get_label() {
            return this.label;
        },
        set_icon_name(name) {
            this.iconName = name;
        },
        get_icon_name() {
            return this.iconName;
        },
        set_child(child) {
            this._child = child;
        },
        get_child() {
            return this._child ?? null;
        },
        update_property(keys, values) {
            counts.property += 1;
            for (let i = 0; i < keys.length; i++)
                props.set(keys[i], values[i]);
        },
        update_state(keys, values) {
            counts.state += 1;
            for (let i = 0; i < keys.length; i++)
                states.set(keys[i], values[i]);
        },
        update_relation(keys, values) {
            counts.relation += 1;
            for (let i = 0; i < keys.length; i++)
                relations.set(keys[i], values[i]);
        },
        add_css_class(cls) {
            classes.add(cls);
        },
        remove_css_class(cls) {
            classes.delete(cls);
        },
        has_css_class(cls) {
            return classes.has(cls);
        },
        ...extra,
    };
}

function createSampleExt(uuid, overrides = {}) {
    const slug = overrides.slug ?? uuid.split('@')[0];
    return {
        uuid,
        slug,
        name: overrides.name ?? `Nomon ${slug}`,
        displayName: overrides.displayName ?? slug.charAt(0).toUpperCase() + slug.slice(1),
        description: overrides.description ?? 'Sample description',
        versionLabel: overrides.versionLabel ?? 'v1',
        inRepo: overrides.inRepo ?? true,
        installedOnDisk: overrides.installedOnDisk ?? true,
        inShell: overrides.inShell ?? true,
        hasUpdate: overrides.hasUpdate ?? false,
        badgeLabel: overrides.badgeLabel ?? null,
        status: {
            key: overrides.statusKey ?? 'enabled',
            label: overrides.statusLabel ?? 'Enabled',
            tone: overrides.tone ?? 'enabled',
            detail: overrides.detail ?? 'Active and running in GNOME Shell.',
            errorText: overrides.errorText ?? '',
            isActive: overrides.isActive ?? true,
            isInstalled: overrides.isInstalled ?? true,
            canToggle: overrides.canToggle ?? true,
            hasError: overrides.hasError ?? false,
        },
    };
}

function createMockManagerDetailEnv() {
    const tracker = new ResourceTracker();
    const win = Object.create(NomonManagerWindow.prototype);
    const root = {visible: true, sensitive: true, get_parent: () => null};
    let focused = null;
    let scrollValue = 0;
    const scrollHistory = [];

    const makeFocusable = (name, overrides = {}) => ({
        _name: name,
        visible: true,
        sensitive: true,
        get_root: () => root,
        get_parent: () => root,
        grab_focus() {
            focused = this;
        },
        ...overrides,
    });

    win._tracker = tracker;
    win._window = {get_focus: () => focused};
    win._callbacks = {};
    win._extensions = [];
    win._selectedUuid = null;
    win._lastDetailScrollUuid = null;
    win._shellConnected = true;
    win._suppressDetailSwitch = false;
    win._pendingToggles = new Set();
    win._pendingToggleTargets = new Map();
    win._pendingToggleFocus = new Map();
    win._extensionBusyActions = new Map();
    win._bulkPackageAction = null;
    win._detailStack = {
        visibleChild: null,
        visible: true,
        sensitive: true,
        get_root: () => root,
        get_parent: () => root,
        set_visible_child_name(name) {
            this.visibleChild = name;
        },
        grab_focus() {
            focused = this;
        },
    };
    win._detailScrolled = {
        vadjustment: {
            lower: 0,
            get_lower: () => 0,
            get_value: () => scrollValue,
            set_value(val) {
                scrollValue = val;
                scrollHistory.push(val);
            },
        },
        get_vadjustment() {
            return this.vadjustment;
        },
    };
    win._emptyDetailPage = {description: ''};
    win._previewCard = {setExtension() {}};
    win._heroName = {set_label() {}, get_label: () => ''};
    win._heroVersionPill = {set_label() {}, get_label: () => ''};
    win._heroStatusPill = {visible: false, set_label() {}, get_label: () => ''};
    win._heroUuid = {set_label() {}, get_label: () => ''};
    win._heroDescription = {set_label() {}, get_label: () => ''};
    win._heroStatusDetail = {visible: false, set_label() {}, get_label: () => ''};
    win._errorBox = {visible: false};
    win._errorBody = {set_label() {}, get_label: () => ''};
    win._enableSwitchRow = {
        active: false,
        sensitive: true,
        subtitle: '',
        get_root: () => null,
        get_parent: () => null,
        grab_focus() {
            focused = this;
        },
    };
    win._prefsRow = {subtitle: '', sensitive: true};
    win._openPrefsBtn = createMockA11yWidget({label: 'Open', sensitive: true});
    win._repoGroup = {visible: true};
    win._installRow = {title: '', subtitle: '', visible: true};
    win._installBtn = createMockA11yWidget(makeFocusable('installBtn', {label: 'Install'}));
    win._heroMorePopover = {visible: false, sensitive: true, get_parent: () => root};
    win._heroMoreBtn = createMockA11yWidget(makeFocusable('heroMoreBtn'));
    win._uninstallRow = {visible: false};
    win._uninstallBtn = createMockA11yWidget({
        label: 'Uninstall',
        visible: true,
        sensitive: true,
        get_root: () => root,
        get_parent: () => win._heroMorePopover,
        grab_focus() {
            focused = this;
        },
    });
    win._detailEnableSwitch = createMockA11yWidget(makeFocusable('detailEnableSwitch', {
        active: false,
        state: false,
        visible: false,
    }));
    win._embeddedSettingsContainer = {
        visible: false,
        get_first_child: () => null,
    };
    win._mountEmbeddedSettingsPage = () => false;
    win._disposeSettingsPage = () => {};
    win._depsGroup = null;
    win._depsRefreshBtn = createMockA11yWidget(makeFocusable('depsRefreshBtn'));
    win._logsRow = makeFocusable('logsRow');
    win._createLoadingChild = loadingLabel => ({type: 'spinner', loadingLabel});

    return {
        win,
        tracker,
        root,
        getFocused: () => focused,
        setFocused: w => {
            focused = w;
        },
        getScrollValue: () => scrollValue,
        setScrollValue: v => {
            scrollValue = v;
        },
        scrollHistory,
    };
}

describe('Shared GTK 4 Accessibility Helpers (shared/gtkA11y.js)', () => {
    test('guards repeated identical label, description, tooltip, relation, and state updates', () => {
        const widget = createMockA11yWidget();
        const labelWidget = createMockA11yWidget();

        assertEqual(setAccessibleLabel(widget, 'Refresh extensions'), true);
        assertEqual(widget.counts.property, 1);
        assertEqual(widget.props.get(Gtk.AccessibleProperty.LABEL), 'Refresh extensions');

        // Repeated identical label must be a no-op
        assertEqual(setAccessibleLabel(widget, 'Refresh extensions'), false);
        assertEqual(widget.counts.property, 1);

        // Changed label updates
        assertEqual(setAccessibleLabel(widget, 'Refresh dependencies'), true);
        assertEqual(widget.counts.property, 2);

        // Description guarded
        assertEqual(setAccessibleDescription(widget, 'Active and running'), true);
        assertEqual(setAccessibleDescription(widget, 'Active and running'), false);
        assertEqual(widget.counts.property, 3);

        // Button tooltip + label guarded
        const btn = createMockA11yWidget();
        assertEqual(setButtonAccessibleLabel(btn, 'Skip phase', 'Skip Phase'), true);
        assertEqual(btn.counts.tooltip, 1);
        assertEqual(btn.counts.property, 1);
        assertEqual(setButtonAccessibleLabel(btn, 'Skip phase', 'Skip Phase'), false);
        assertEqual(btn.counts.tooltip, 1);
        assertEqual(btn.counts.property, 1);

        // Relation LABELLED_BY guarded
        assertEqual(setAccessibleLabelledBy(widget, labelWidget), true);
        assertEqual(widget.counts.relation, 1);
        assertEqual(widget.relations.get(Gtk.AccessibleRelation.LABELLED_BY), labelWidget);
        assertEqual(setAccessibleLabelledBy(widget, labelWidget), false);
        assertEqual(widget.counts.relation, 1);

        // PRESSED and SELECTED states guarded
        assertEqual(setAccessiblePressed(widget, true), true);
        assertEqual(setAccessiblePressed(widget, true), false);
        assertEqual(widget.counts.state, 1);
        assertEqual(widget.states.get(Gtk.AccessibleState.PRESSED), Gtk.AccessibleTristate.TRUE);

        assertEqual(setAccessiblePressed(widget, false), true);
        assertEqual(widget.counts.state, 2);
        assertEqual(widget.states.get(Gtk.AccessibleState.PRESSED), Gtk.AccessibleTristate.FALSE);

        assertEqual(setAccessibleSelected(widget, true), true);
        assertEqual(setAccessibleSelected(widget, true), false);
        assertEqual(widget.counts.state, 3);
        assertEqual(widget.states.get(Gtk.AccessibleState.SELECTED), 1);
    });
});

describe('Part A - Manager Detail Focus, Scroll Reset, Narrow Switch & Accessible Sidebar Status', () => {
    test('_focusDetailPane() ignores off-tree _enableSwitchRow and closed popover buttons, prioritizing live controls', () => {
        const env = createMockManagerDetailEnv();
        const {win, root, getFocused, setFocused} = env;

        // 1. Narrow mode: _detailEnableSwitch is visible -> takes #1 priority
        win._detailEnableSwitch.visible = true;
        win._installBtn.visible = true;
        win._heroMoreBtn.visible = true;
        const target1 = win._focusDetailPane();
        assertEqual(target1, win._detailEnableSwitch);
        assertEqual(getFocused(), win._detailEnableSwitch);

        // 2. Wide mode: _detailEnableSwitch is hidden -> falls to _installBtn
        setFocused(null);
        win._detailEnableSwitch.visible = false;
        const target2 = win._focusDetailPane();
        assertEqual(target2, win._installBtn);
        assertEqual(getFocused(), win._installBtn);

        // 3. Install button hidden/insensitive -> falls to _heroMoreBtn (never off-tree _enableSwitchRow or closed popover buttons)
        setFocused(null);
        win._installBtn.visible = false;
        const target3 = win._focusDetailPane();
        assertEqual(target3, win._heroMoreBtn);
        assertEqual(getFocused(), win._heroMoreBtn);

        // 4. Hero controls unavailable -> falls to first focusable control in embedded settings
        setFocused(null);
        win._heroMoreBtn.sensitive = false;
        const settingsSwitch = {
            _focusable: true,
            visible: true,
            sensitive: true,
            get_root: () => root,
            get_parent: () => win._embeddedSettingsContainer,
            grab_focus() {
                setFocused(this);
            },
        };
        win._embeddedSettingsContainer = {
            visible: true,
            sensitive: true,
            get_parent: () => root,
            get_first_child: () => settingsSwitch,
        };
        const target4 = win._focusDetailPane();
        assertEqual(target4, settingsSwitch);
        assertEqual(getFocused(), settingsSwitch);

        // 5. Embedded settings hidden -> falls to lower section actions (_depsRefreshBtn / _logsRow)
        setFocused(null);
        win._embeddedSettingsContainer.visible = false;
        win._depsGroup = {visible: true};
        const target5 = win._focusDetailPane();
        assertEqual(target5, win._depsRefreshBtn);
        assertEqual(getFocused(), win._depsRefreshBtn);

        // Verify _isLiveFocusable rejects off-tree _enableSwitchRow and closed popover child
        assertEqual(win._isLiveFocusable(win._enableSwitchRow), false);
        assertEqual(win._isLiveFocusable(win._uninstallBtn), false);

        env.tracker.dispose();
    });

    test('_syncSelectedDetail() resets scroll on UUID change and preserves scroll on same-UUID refresh', () => {
        const env = createMockManagerDetailEnv();
        const {win, getScrollValue, setScrollValue, scrollHistory} = env;

        const island = createSampleExt('island@nomon.local', {displayName: 'Island'});
        const file = createSampleExt('file@nomon.local', {displayName: 'File'});
        win._extensions = [island, file];

        // Select Island -> resets scroll to 0
        win._selectedUuid = island.uuid;
        setScrollValue(420);
        win._syncSelectedDetail();
        assertEqual(getScrollValue(), 0);
        assertEqual(scrollHistory.length, 1);

        // User scrolls down inside Island, then background refresh runs for Island -> scroll MUST be preserved
        setScrollValue(315);
        win._syncSelectedDetail();
        assertEqual(getScrollValue(), 315);
        assertEqual(scrollHistory.length, 1);

        // Switch to File -> scroll resets to 0
        win._selectedUuid = file.uuid;
        win._syncSelectedDetail();
        assertEqual(getScrollValue(), 0);
        assertEqual(scrollHistory.length, 2);

        // Background refresh on File -> scroll preserved
        setScrollValue(180);
        win._syncSelectedDetail();
        assertEqual(getScrollValue(), 180);
        assertEqual(scrollHistory.length, 2);

        env.tracker.dispose();
    });

    test('narrow-view _detailEnableSwitch syncs bidirectionally with enabled and pending toggle state', () => {
        const env = createMockManagerDetailEnv();
        const {win} = env;

        const ext = createSampleExt('island@nomon.local', {
            displayName: 'Island',
            isActive: false,
            canToggle: true,
        });
        win._extensions = [ext];
        win._selectedUuid = ext.uuid;
        win._detailEnableSwitch.visible = true;

        win._syncSelectedDetail();
        assertEqual(win._detailEnableSwitch.active, false);
        assertEqual(win._detailEnableSwitch.state, false);
        assertEqual(win._detailEnableSwitch.sensitive, true);
        assertEqual(
            win._detailEnableSwitch.props.get(Gtk.AccessibleProperty.LABEL),
            'Toggle Island'
        );

        // Pending toggle locks sensitivity and reflects optimistic target
        win.setTogglePending(ext.uuid, true, true);
        assertEqual(win._detailEnableSwitch.active, true);
        assertEqual(win._detailEnableSwitch.state, true);
        assertEqual(win._detailEnableSwitch.sensitive, false);

        // Clearing pending toggle restores sensitivity and syncs to model state
        ext.status.isActive = true;
        win.setTogglePending(ext.uuid, false);
        assertEqual(win._detailEnableSwitch.active, true);
        assertEqual(win._detailEnableSwitch.sensitive, true);

        env.tracker.dispose();
    });

    test('resolveSidebarStatusIndicator and syncStatusDot assign distinct symbolic icons and accessible labels', () => {
        const errInd = resolveSidebarStatusIndicator({
            key: 'error',
            label: 'Error',
            tone: 'error',
            detail: 'Module failed to load',
            hasError: true,
        });
        assertEqual(errInd.visible, true);
        assertEqual(errInd.iconName, 'dialog-error-symbolic');
        assertEqual(errInd.toneClass, 'nomon-manager-status-dot-error');

        const warnInd = resolveSidebarStatusIndicator({
            key: 'restart-required',
            label: 'Restart Required',
            tone: 'warning',
            detail: 'Log out and back in.',
            hasError: false,
        });
        assertEqual(warnInd.visible, true);
        assertEqual(warnInd.iconName, 'dialog-warning-symbolic');
        assertEqual(warnInd.toneClass, 'nomon-manager-status-dot-warning');

        const updateExt = createSampleExt('island@nomon.local', {hasUpdate: true});
        const updateInd = resolveSidebarStatusIndicator(updateExt.status, updateExt);
        assertEqual(updateInd.visible, true);
        assertEqual(updateInd.iconName, 'software-update-available-symbolic');
        assertEqual(updateInd.toneClass, 'nomon-manager-status-dot-update');

        const normalExt = createSampleExt('file@nomon.local', {hasUpdate: false});
        const normalInd = resolveSidebarStatusIndicator(normalExt.status, normalExt);
        assertEqual(normalInd.visible, false);

        // Verify syncStatusDot updates icon name, CSS class, tooltip, and accessible label
        const dot = createMockA11yWidget({
            iconName: null,
            set_from_icon_name(name) {
                this.iconName = name;
            },
        });
        syncStatusDot(dot, {
            key: 'error',
            label: 'Error',
            tone: 'error',
            detail: 'Import failure',
            hasError: true,
        });
        assertEqual(dot.visible, true);
        assertEqual(dot.iconName, 'dialog-error-symbolic');
        assertEqual(dot.has_css_class('nomon-manager-status-dot-error'), true);
        assertEqual(
            dot.props.get(Gtk.AccessibleProperty.LABEL),
            'Error — Import failure'
        );

        // Verify styles.js uses color-based symbolic icon rules including update tone
        const css = buildManagerCssForTheme({dark: true, highContrast: true});
        assert(css.includes('.nomon-manager-status-dot-update'), 'styles.js must define update status icon rule');
        assert(css.includes('.nomon-manager-status-dot-error {\n    color:'), 'error status icon must use foreground color');
    });
});

describe('Part B - Focus & Manager Live Accessible Labels and Widget Integration', () => {
    test('formatTimerRingAccessibleLabel and formatStatsChartAccessibleLabel produce concise summaries', () => {
        const runningLabel = formatTimerRingAccessibleLabel({
            phase: FOCUS_PHASES.FOCUS,
            status: FOCUS_STATUS.RUNNING,
            remainingSec: 15 * 60 + 5,
            totalSec: 25 * 60,
            tag: 'Deep Work',
        });
        assertEqual(runningLabel, 'Focus, Running, 15:05 remaining, Deep Work');

        const pausedLabel = formatTimerRingAccessibleLabel({
            phase: FOCUS_PHASES.SHORT_BREAK,
            status: FOCUS_STATUS.PAUSED,
            remainingSec: 120,
            totalSec: 300,
            tag: 'Reading',
        });
        assertEqual(pausedLabel, 'Short Break, Paused, 02:00 remaining, Reading');

        const emptyChartLabel = formatStatsChartAccessibleLabel(buildChartDataset([], 'daily'), 'daily');
        assertEqual(emptyChartLabel, 'Daily focus history chart: no focus sessions recorded');

        const midday = new Date();
        midday.setHours(12, 0, 0, 0);
        const now = midday.getTime();
        const sessions = [
            {phase: FOCUS_PHASES.FOCUS, completed: true, durationSec: 1500, endedAt: now},
            {phase: FOCUS_PHASES.FOCUS, completed: true, durationSec: 2100, endedAt: now - 3600_000},
        ];
        const dailyLabel = formatStatsChartAccessibleLabel(buildChartDataset(sessions, 'daily'), 'daily');
        assert(dailyLabel.startsWith('Daily focus history chart: 1h total across 1 active day'),
            `unexpected daily chart label: ${dailyLabel}`);

        const weeklyLabel = formatStatsChartAccessibleLabel(buildChartDataset(sessions, 'weekly'), 'weekly');
        assert(weeklyLabel.startsWith('Weekly focus history chart: 1h total across 1 active week'),
            `unexpected weekly chart label: ${weeklyLabel}`);
    });

    test('source contracts verify FocusWindow, sidebarPane, detailSections, dependencySection, and PreviewCard use shared gtkA11y helpers', async () => {
        const focusSrc = await readTextFile('tools/focus/ui/focusWindow.js');
        assert(focusSrc.includes("from '../../../shared/gtkA11y.js'"), 'focusWindow.js must import shared/gtkA11y.js');
        assert(focusSrc.includes('setAccessibleLabelledBy(this._tagMenuBtn'), 'focusWindow.js must set LABELLED_BY on _tagMenuBtn');
        assert(focusSrc.includes('setAccessibleLabelledBy(this._volumeScale'), 'focusWindow.js must set LABELLED_BY on _volumeScale');
        assert(focusSrc.includes('setButtonAccessibleLabel(this._stopBtn'), 'focusWindow.js must label _stopBtn');
        assert(focusSrc.includes('setButtonAccessibleLabel(this._skipBtn'), 'focusWindow.js must label _skipBtn');
        assert(focusSrc.includes('setButtonAccessibleLabel(addBtn'), 'focusWindow.js must label addBtn');
        assert(focusSrc.includes('setAccessiblePressed(this._dailyBtn'), 'focusWindow.js must set PRESSED on Daily/Weekly buttons');

        const depSrc = await readTextFile('tools/manager/ui/dependencySection.js');
        assert(depSrc.includes('setButtonAccessibleLabel(\n        refreshBtn'), 'dependencySection.js must label refreshBtn');

        const detailSrc = await readTextFile('tools/manager/ui/detailSections.js');
        assert(detailSrc.includes('setButtonAccessibleLabel(openPrefsBtn'), 'detailSections.js must label openPrefsBtn on build');
        assert(detailSrc.includes('Open Preferences for ${displayName}'), 'detailSections.js must update openPrefsBtn label per extension');

        const previewSrc = await readTextFile('tools/manager/ui/previewCard.js');
        assert(previewSrc.includes("from '../../../shared/gtkA11y.js'"), 'previewCard.js must import shared/gtkA11y.js');
        assert(previewSrc.includes('setAccessibleLabel(this._drawingArea, nextTooltip)'), 'previewCard.js must update _drawingArea accessible label');
    });

    test('real GTK 4 widgets initialize roles and accessible labels without errors when display is available', () => {
        if (!Gtk.init_check() || !Gdk.Display.get_default())
            return;
        Adw.init();

        const tracker = new ResourceTracker();
        try {
            const ring = new TimerRingWidget({dark: true, highContrast: false});
            assertEqual(ring.widget.accessible_role, Gtk.AccessibleRole.STATUS);
            ring.updateState({
                status: FOCUS_STATUS.RUNNING,
                phase: FOCUS_PHASES.FOCUS,
                remainingSec: 600,
                totalSec: 1500,
                tag: 'Coding',
            });

            const chart = new StatsChartWidget({dark: true, highContrast: false});
            assertEqual(chart.widget.accessible_role, Gtk.AccessibleRole.IMG);
            chart.update([{phase: FOCUS_PHASES.FOCUS, completed: true, durationSec: 1500, endedAt: Date.now()}], 'weekly');

            const preview = new PreviewCard(new PreviewRegistry(() => {}), {dark: true, highContrast: false});
            preview.setExtension(createSampleExt('island@nomon.local', {displayName: 'Island'}));
            preview.dispose();

            const ext = createSampleExt('island@nomon.local', {
                displayName: 'Island',
                statusKey: 'error',
                statusLabel: 'Error',
                tone: 'error',
                detail: 'Sample error',
                hasError: true,
            });
            const entry = createSidebarRow(ext, {
                listScope: tracker.createScope(),
                pendingToggles: new Set(),
            });
            assert(entry.statusDot instanceof Gtk.Image, 'sidebar statusDot must be a Gtk.Image symbolic icon');
            assertEqual(entry.statusDot.visible, true);
            updateSidebarRow(entry, createSampleExt('island@nomon.local', {displayName: 'Island', hasUpdate: true}), {
                shellConnected: true,
                pendingToggles: new Set(),
                pendingToggleTargets: new Map(),
                extensionBusyActions: new Map(),
            });
            assertEqual(entry.statusDot.visible, true);

            const deps = buildDependencySection({
                tracker,
                getSelectedExtension: () => ext,
            });
            assert(deps.refreshBtn instanceof Gtk.Button);

            const controls = buildControlsSection({
                tracker,
                getSelectedExtension: () => ext,
                isDetailSwitchSuppressed: () => false,
            });
            syncControlsSection(controls, ext, {
                shellConnected: true,
                busyState: null,
                busyActions: null,
                pendingToggles: new Set(),
                pendingToggleTargets: new Map(),
                setSuppressDetailSwitch: () => {},
                syncButtonState: () => {},
            });
            assert(controls.openPrefsBtn instanceof Gtk.Button);

            // Verify shared gtkA11y relation and state helpers on real GTK 4 widgets without warnings
            const realLabel = new Gtk.Label({label: 'Section heading'});
            const realBtn = new Gtk.Button({label: 'Action'});
            assertEqual(setAccessibleLabelledBy(realBtn, realLabel), true);
            assertEqual(setAccessibleLabelledBy(realBtn, realLabel), false);
            assertEqual(setAccessibleSelected(realBtn, true), true);
            assertEqual(setAccessiblePressed(realBtn, true), true);

            // Verify setAccessibleLabelledBy wraps real Gtk.Widget/Gtk.Accessible in Gtk.AccessibleList
            const relationSpy = createMockA11yWidget();
            assertEqual(setAccessibleLabelledBy(relationSpy, realLabel), true);
            const wrapped = relationSpy.relations.get(Gtk.AccessibleRelation.LABELLED_BY);
            assert(wrapped instanceof Gtk.AccessibleList,
                'LABELLED_BY relation value must be wrapped in Gtk.AccessibleList for real GTK widgets');
            assertEqual(wrapped.get_objects().length, 1);
        } finally {
            tracker.dispose();
        }
    });
});

function createMockShellActor() {
    const counts = {name: 0, role: 0, canFocus: 0};
    let name = null;
    let role = null;
    let canFocus = false;

    return {
        counts,
        get accessible_name() {
            return name;
        },
        set accessible_name(value) {
            name = value;
            counts.name += 1;
        },
        get accessible_role() {
            return role;
        },
        set accessible_role(value) {
            role = value;
            counts.role += 1;
        },
        get can_focus() {
            return canFocus;
        },
        set can_focus(value) {
            canFocus = value;
            counts.canFocus += 1;
        },
    };
}

describe('Shared GNOME Shell Accessibility Helpers (shared/a11yHelpers.js)', () => {
    test('resolveAtkRole and formatAccessibleParts handle direct roles, DI Atk lookup, and whitespace normalization', () => {
        const mockAtk = {
            Role: {
                DIALOG: 14,
                ALERT: 2,
                STATUSBAR: 53,
                LIST_ITEM: 30,
            },
        };

        assertEqual(resolveAtkRole(14), 14);
        assertEqual(resolveAtkRole('DIALOG', mockAtk), 14);
        assertEqual(resolveAtkRole('  ALERT  ', mockAtk), 2);
        assertEqual(resolveAtkRole('UNKNOWN', mockAtk), null);
        assertEqual(resolveAtkRole('DIALOG', null), null);
        assertEqual(resolveAtkRole(null, mockAtk), null);
        assertEqual(resolveAtkRole(undefined, mockAtk), null);

        assertEqual(
            formatAccessibleParts(['  Nomon   File ', null, '', '  photo.png\n', 'Convert: PNG']),
            'Nomon File, photo.png, Convert: PNG'
        );
        assertEqual(formatAccessibleParts(['A', 'B'], ' · '), 'A · B');
        assertEqual(formatAccessibleParts([]), '');
    });

    test('change-guarded actor helpers suppress redundant writes and support dependency injection', () => {
        const actor = createMockShellActor();
        const mockAtk = {
            Role: {
                DIALOG: 14,
                PANEL: 38,
                STATUSBAR: 53,
            },
        };

        // Null/empty guards
        assertEqual(setActorAccessibleName(null, 'Test'), false);
        assertEqual(setActorAccessibleName(actor, ''), false);
        assertEqual(setActorAccessibleName(actor, '   '), false);
        assertEqual(setActorAccessibleRole(null, 'DIALOG', {Atk: mockAtk}), false);
        assertEqual(setActorAccessibleRole(actor, 'MISSING', {Atk: mockAtk}), false);
        assertEqual(setActorCanFocus(null, true), false);
        assertEqual(applyActorA11y(null, {name: 'X', role: 1, canFocus: true}), false);
        assertDeepEqual(actor.counts, {name: 0, role: 0, canFocus: 0});

        // Initial apply writes each property once
        assertEqual(
            applyActorA11y(actor, {role: 'DIALOG', name: '  Nomon  Palette ', canFocus: true}, {Atk: mockAtk}),
            true
        );
        assertEqual(actor.accessible_role, 14);
        assertEqual(actor.accessible_name, 'Nomon Palette');
        assertEqual(actor.can_focus, true);
        assertDeepEqual(actor.counts, {name: 1, role: 1, canFocus: 1});

        // Identical values are completely suppressed by WeakMap cache
        assertEqual(
            applyActorA11y(actor, {role: 14, name: 'Nomon Palette', canFocus: true}, {Atk: mockAtk}),
            false
        );
        assertEqual(setActorAccessibleName(actor, 'Nomon   Palette'), false);
        assertEqual(setActorAccessibleRole(actor, 'DIALOG', {Atk: mockAtk}), false);
        assertEqual(setActorCanFocus(actor, true), false);
        assertDeepEqual(actor.counts, {name: 1, role: 1, canFocus: 1});

        // Changed values update only the modified fields
        assertEqual(setActorAccessibleName(actor, 'Nomon Palette, Search'), true);
        assertEqual(setActorAccessibleRole(actor, 'STATUSBAR', {Atk: mockAtk}), true);
        assertEqual(setActorCanFocus(actor, false), true);
        assertEqual(actor.accessible_name, 'Nomon Palette, Search');
        assertEqual(actor.accessible_role, 53);
        assertEqual(actor.can_focus, false);
        assertDeepEqual(actor.counts, {name: 2, role: 2, canFocus: 2});
    });

    test('shared/a11yHelpers.js is pure ESM with zero GTK 4 or GI imports', async () => {
        const helperSrc = await readTextFile('shared/a11yHelpers.js');
        assert(!helperSrc.includes('gi://Gtk'), 'shared/a11yHelpers.js must not import GTK 4');
        assert(!helperSrc.includes('gi://'), 'shared/a11yHelpers.js must remain free of direct GI imports');
    });
});

describe('Part C - GNOME Shell Overlay Accessibility & Keyboard Focus Parity', () => {
    test('Nomon File radialMenuView and dropCapsuleView define ATK roles, names, and dynamic keyboard slice updates', async () => {
        const [radialSrc, capsuleSrc] = await Promise.all([
            readTextFile('extensions/file/ui/radialMenuView.js'),
            readTextFile('extensions/file/ui/dropCapsuleView.js'),
        ]);

        assert(radialSrc.includes("import Atk from 'gi://Atk';"), 'radialMenuView.js must import Atk');
        assert(radialSrc.includes("from '../lib/shared/a11yHelpers.js'"), 'radialMenuView.js must import shared/a11yHelpers.js');
        assert(radialSrc.includes('Atk.Role.DIALOG'), 'radialMenuView.js must assign DIALOG role to _root');
        assert(radialSrc.includes('_syncAccessibleName()'), 'radialMenuView.js must dynamically sync _root accessible_name');

        // Verify setActiveSlice and _onKeyPress both invoke _syncAccessibleName
        const setActiveMatch = radialSrc.match(/setActiveSlice\([\s\S]*?\n    \}/);
        assert(setActiveMatch && setActiveMatch[0].includes('this._syncAccessibleName()'),
            'radialMenuView.js setActiveSlice must update accessible_name');

        const keyPressMatch = radialSrc.match(/_onKeyPress\(event\)\s*\{[\s\S]*?\n    \}/);
        assert(keyPressMatch !== null, 'radialMenuView.js must define _onKeyPress');
        assert(keyPressMatch[0].includes('this._syncAccessibleName()'),
            'radialMenuView.js _onKeyPress must update accessible_name on submenu navigation');

        // Drop capsule must define ATK role and accessible name
        assert(capsuleSrc.includes("import Atk from 'gi://Atk';"), 'dropCapsuleView.js must import Atk');
        assert(capsuleSrc.includes("from '../lib/shared/a11yHelpers.js'"), 'dropCapsuleView.js must import shared/a11yHelpers.js');
        assert(capsuleSrc.includes('Atk.Role.PANEL'), 'dropCapsuleView.js must assign PANEL role to _actor');
        assert(capsuleSrc.includes("name: 'Drop for Nomon File'"), 'dropCapsuleView.js must assign accessible_name to _actor');
    });

    test('Nomon Clip clipPaletteView defines ATK roles and accessible names for root, searchEntry, listBox, and item rows', async () => {
        const clipSrc = await readTextFile('extensions/clip/ui/clipPaletteView.js');

        assert(clipSrc.includes("import Atk from 'gi://Atk';"), 'clipPaletteView.js must import Atk');
        assert(clipSrc.includes("from '../lib/shared/a11yHelpers.js'"), 'clipPaletteView.js must import shared/a11yHelpers.js');
        assert(clipSrc.includes('applyActorA11y(this._root') && clipSrc.includes('Atk.Role.DIALOG'),
            'clipPaletteView.js must apply DIALOG role and name to _root');
        assert(clipSrc.includes('applyActorA11y(this._searchEntry') && clipSrc.includes('Atk.Role.ENTRY'),
            'clipPaletteView.js must apply ENTRY role and name to _searchEntry');
        assert(clipSrc.includes('applyActorA11y(this._listBox') && clipSrc.includes('Atk.Role.LIST'),
            'clipPaletteView.js must apply LIST role and name to _listBox');
        assert(clipSrc.includes('applyActorA11y(row') && clipSrc.includes('Atk.Role.LIST_ITEM'),
            'clipPaletteView.js must apply LIST_ITEM role and dynamic name to row');
        assert(clipSrc.includes('applyActorA11y(itemMain') && clipSrc.includes('Atk.Role.PUSH_BUTTON'),
            'clipPaletteView.js must apply PUSH_BUTTON role and dynamic name to itemMain');
        assert(clipSrc.includes('setActorAccessibleName(entry.actor, accessibleName)') &&
            clipSrc.includes('setActorAccessibleName(entry.itemMain, accessibleName)'),
            'clipPaletteView.js _updateItemRow must keep row and itemMain accessible names synced');
    });

    test('Nomon Touchpad touchpadHud defines STATUSBAR role and dynamic accessible name on this.actor', async () => {
        const hudSrc = await readTextFile('extensions/touchpad/ui/touchpadHud.js');

        assert(hudSrc.includes("import Atk from 'gi://Atk';"), 'touchpadHud.js must import Atk');
        assert(hudSrc.includes("from '../lib/shared/a11yHelpers.js'"), 'touchpadHud.js must import shared/a11yHelpers.js');
        assert(hudSrc.includes('applyActorA11y(this.actor') && hudSrc.includes('Atk.Role.STATUSBAR'),
            'touchpadHud.js must apply STATUSBAR role and accessible name to this.actor');
        assert(hudSrc.includes('_buildAccessibleName()') && hudSrc.includes('_syncAccessibleName()'),
            'touchpadHud.js must dynamically update accessible_name for title, layer, and context changes');
    });

    test('Nomon Focus focusBreakBannerView assigns ALERT role and makes all three break buttons keyboard-focusable', async () => {
        const bannerSrc = await readTextFile('extensions/focus/ui/focusBreakBannerView.js');

        assert(bannerSrc.includes("import Atk from 'gi://Atk';"), 'focusBreakBannerView.js must import Atk');
        assert(bannerSrc.includes("from '../lib/shared/a11yHelpers.js'"), 'focusBreakBannerView.js must import shared/a11yHelpers.js');
        assert(bannerSrc.includes('applyActorA11y(this._container') && bannerSrc.includes('Atk.Role.ALERT'),
            'focusBreakBannerView.js must apply ALERT role and accessible name to _container');

        const buttonBlocks = [...bannerSrc.matchAll(/new\s+St\.Button\(\{[\s\S]*?\}\)/g)];
        assertEqual(buttonBlocks.length, 3, 'Expected 3 St.Button instances in focusBreakBannerView.js');
        for (const match of buttonBlocks) {
            assert(match[0].includes('can_focus: true'),
                `Break banner button must set can_focus: true:\n${match[0]}`);
            assert(!match[0].includes('can_focus: false'),
                `Break banner button must not set can_focus: false:\n${match[0]}`);
            assert(match[0].includes('accessible_name:'),
                `Break banner button must define accessible_name:\n${match[0]}`);
        }
    });
});
