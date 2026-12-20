/**
 * tools/focus/ui/focusWindow.js
 *
 * Main Libadwaita window for the standalone Nomon Focus application.
 * Two views managed via Adw.ViewStack:
 * - Timer: live countdown ring, phase selector, controls, tag chips, ambient sound.
 * - Statistics: KPI cards, daily/weekly Cairo chart, tag breakdown, recent sessions.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {computeFocusStats} from '../../../shared/focusSessionsLogic.js';
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    getPhaseLabel,
} from '../../../shared/focusTimerLogic.js';
import {AMBIENT_PRESETS} from '../logic/ambientPresetsLogic.js';
import {formatDurationShort} from '../logic/focusChartLogic.js';
import {StatsChartWidget} from './statsChartWidget.js';
import {installFocusAppStyles} from './styles.js';
import {TimerRingWidget} from './timerRingWidget.js';

const QUICK_TAGS = ['Deep Work', 'Coding', 'Reading', 'Design', 'Planning'];

export class NomonFocusWindow {
    constructor({application, tracker, callbacks = {}}) {
        this._tracker = tracker;
        this._callbacks = callbacks;
        this._sessions = [];
        this._chartGranularity = 'daily';
        this._phaseButtons = new Map();
        this._tagButtons = new Map();
        this._presetButtons = new Map();
        this._lastState = null;

        installFocusAppStyles();

        this._window = new Adw.ApplicationWindow({
            application,
            title: 'Nomon Focus',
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
        const viewSwitcher = new Adw.ViewSwitcherTitle({
            stack: this._stack,
            title: 'Nomon Focus',
        });
        headerBar.set_title_widget(viewSwitcher);
        toolbarView.add_top_bar(headerBar);

        const timerPage = this._buildTimerPage();
        const statsPage = this._buildStatsPage();

        const p1 = this._stack.add_titled(timerPage, 'timer', 'Timer');
        p1.set_icon_name('preferences-system-time-symbolic');
        const p2 = this._stack.add_titled(statsPage, 'stats', 'Statistics');
        p2.set_icon_name('utilities-system-monitor-symbolic');

        toolbarView.set_content(this._stack);

        const switcherBar = new Adw.ViewSwitcherBar({stack: this._stack});
        viewSwitcher.connect('notify::title-visible', () => {
            switcherBar.set_reveal(viewSwitcher.get_title_visible());
        });
        toolbarView.add_bottom_bar(switcherBar);

        this.setSyncedMode(false);
    }

    present() {
        this._window.present();
    }

    showToast(message) {
        if (!message)
            return;
        this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout: 3}));
    }

    _buildTimerPage() {
        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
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

        // Sync badge
        this._syncLabel = new Gtk.Label({
            label: 'Standalone Mode',
            halign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-sync-badge'],
        });
        root.append(this._syncLabel);

        // Phase switcher bar
        const phaseBar = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 4,
            halign: Gtk.Align.CENTER,
            css_classes: ['nomon-focus-phase-bar'],
        });
        for (const phase of [FOCUS_PHASES.FOCUS, FOCUS_PHASES.SHORT_BREAK, FOCUS_PHASES.LONG_BREAK]) {
            const btn = new Gtk.Button({
                label: getPhaseLabel(phase),
                css_classes: ['nomon-focus-chip'],
            });
            btn.connect('clicked', () => this._callbacks.onSetPhase?.(phase));
            this._phaseButtons.set(phase, btn);
            phaseBar.append(btn);
        }
        root.append(phaseBar);

        // Progress ring
        this._ring = new TimerRingWidget();
        root.append(this._ring.widget);

        // Primary controls row
        const controlsRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            halign: Gtk.Align.CENTER,
        });

        this._stopBtn = new Gtk.Button({
            icon_name: 'media-playback-stop-symbolic',
            tooltip_text: 'Reset Timer',
            css_classes: ['nomon-focus-secondary-btn'],
        });
        this._stopBtn.connect('clicked', () => this._callbacks.onStop?.());
        controlsRow.append(this._stopBtn);

        this._toggleBtn = new Gtk.Button({
            label: 'Start Focus',
            css_classes: ['nomon-focus-primary-btn'],
        });
        this._toggleBtn.connect('clicked', () => {
            const tag = this._tagEntry.get_text().trim();
            this._callbacks.onToggle?.(tag);
        });
        controlsRow.append(this._toggleBtn);

        this._skipBtn = new Gtk.Button({
            icon_name: 'media-skip-forward-symbolic',
            tooltip_text: 'Skip Phase',
            css_classes: ['nomon-focus-secondary-btn'],
        });
        this._skipBtn.connect('clicked', () => this._callbacks.onSkip?.());
        controlsRow.append(this._skipBtn);

        root.append(controlsRow);

        // Session Tag card
        const tagCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['nomon-focus-card'],
        });
        tagCard.append(new Gtk.Label({
            label: 'Session Tag',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));
        this._tagEntry = new Gtk.Entry({
            text: 'Deep Work',
            placeholder_text: 'What are you focusing on?',
        });
        this._tagEntry.connect('activate', () => {
            this._callbacks.onSetTag?.(this._tagEntry.get_text().trim());
        });
        tagCard.append(this._tagEntry);

        const tagRow = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE,
            column_spacing: 6,
            row_spacing: 6,
            max_children_per_line: 6,
            homogeneous: false,
        });
        for (const tag of QUICK_TAGS) {
            const btn = new Gtk.Button({
                label: tag,
                css_classes: ['nomon-focus-tag-chip'],
            });
            btn.connect('clicked', () => {
                this._tagEntry.set_text(tag);
                this._callbacks.onSetTag?.(tag);
            });
            this._tagButtons.set(tag, btn);
            tagRow.append(btn);
        }
        tagCard.append(tagRow);
        root.append(tagCard);

        // Ambient Sound card (native GStreamer)
        const audioCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['nomon-focus-card'],
        });
        audioCard.append(new Gtk.Label({
            label: 'Ambient Sound',
            xalign: 0,
            css_classes: ['nomon-focus-section-title'],
        }));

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
            btn.connect('clicked', () => {
                this._setActivePresetButton(preset.id);
                this._callbacks.onSelectPreset?.(preset.id);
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
        this._volumeScale.connect('value-changed', () => {
            this._callbacks.onVolumeChanged?.(this._volumeScale.get_value());
        });
        volumeBox.append(this._volumeScale);
        volumeBox.append(new Gtk.Image({icon_name: 'audio-volume-high-symbolic'}));
        audioCard.append(volumeBox);

        root.append(audioCard);

        clamp.set_child(root);
        scroller.set_child(clamp);
        return scroller;
    }

    _buildStatsPage() {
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

        // 2x2 KPI grid
        const kpiGrid = new Gtk.Grid({
            column_spacing: 10,
            row_spacing: 10,
            column_homogeneous: true,
        });
        this._kpiToday = this._createKpiCard('Today');
        this._kpiTotal = this._createKpiCard('Sessions');
        this._kpiStreak = this._createKpiCard('Current Streak');
        this._kpiBest = this._createKpiCard('Best Streak');

        kpiGrid.attach(this._kpiToday.box, 0, 0, 1, 1);
        kpiGrid.attach(this._kpiTotal.box, 1, 0, 1, 1);
        kpiGrid.attach(this._kpiStreak.box, 0, 1, 1, 1);
        kpiGrid.attach(this._kpiBest.box, 1, 1, 1, 1);
        root.append(kpiGrid);

        // Chart card
        const chartCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 10,
            css_classes: ['nomon-focus-card'],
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
        this._weeklyBtn = new Gtk.Button({
            label: 'Weekly',
            css_classes: ['nomon-focus-chip'],
        });
        this._dailyBtn.connect('clicked', () => this._setChartGranularity('daily'));
        this._weeklyBtn.connect('clicked', () => this._setChartGranularity('weekly'));
        toggleBox.append(this._dailyBtn);
        toggleBox.append(this._weeklyBtn);
        chartHeader.append(toggleBox);
        chartCard.append(chartHeader);

        this._chart = new StatsChartWidget();
        chartCard.append(this._chart.widget);
        root.append(chartCard);

        // Tag breakdown card
        const tagsCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['nomon-focus-card'],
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

        // Recent sessions card
        const recentCard = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['nomon-focus-card'],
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

    _setChartGranularity(granularity) {
        this._chartGranularity = granularity;
        if (granularity === 'daily') {
            this._dailyBtn.add_css_class('nomon-focus-chip-active');
            this._weeklyBtn.remove_css_class('nomon-focus-chip-active');
        } else {
            this._weeklyBtn.add_css_class('nomon-focus-chip-active');
            this._dailyBtn.remove_css_class('nomon-focus-chip-active');
        }
        this._chart.update(this._sessions, this._chartGranularity);
    }

    _setActivePresetButton(presetId) {
        for (const [id, btn] of this._presetButtons.entries()) {
            if (id === presetId)
                btn.add_css_class('nomon-focus-tag-chip-active');
            else
                btn.remove_css_class('nomon-focus-tag-chip-active');
        }
    }

    setSyncedMode(connected) {
        if (connected) {
            this._syncLabel.set_label('Synced with GNOME Shell');
            this._syncLabel.add_css_class('nomon-focus-sync-badge-active');
        } else {
            this._syncLabel.set_label('Standalone Mode');
            this._syncLabel.remove_css_class('nomon-focus-sync-badge-active');
        }
    }

    updateTimerState(state) {
        if (!state)
            return;
        this._lastState = state;
        this._ring.updateState(state);

        const isRunning = state.status === FOCUS_STATUS.RUNNING;
        const isPaused = state.status === FOCUS_STATUS.PAUSED;
        if (isRunning)
            this._toggleBtn.set_label('Pause');
        else if (isPaused)
            this._toggleBtn.set_label('Resume');
        else
            this._toggleBtn.set_label(`Start ${getPhaseLabel(state.phase)}`);

        this._stopBtn.set_sensitive(state.status !== FOCUS_STATUS.IDLE);

        for (const [phase, btn] of this._phaseButtons.entries()) {
            if (phase === state.phase)
                btn.add_css_class('nomon-focus-chip-active');
            else
                btn.remove_css_class('nomon-focus-chip-active');
        }

        const activeTag = state.tag || 'Deep Work';
        if (!this._tagEntry.has_focus && this._tagEntry.get_text() !== activeTag)
            this._tagEntry.set_text(activeTag);

        for (const [tag, btn] of this._tagButtons.entries()) {
            if (tag === activeTag)
                btn.add_css_class('nomon-focus-tag-chip-active');
            else
                btn.remove_css_class('nomon-focus-tag-chip-active');
        }
    }

    _clearBox(box) {
        let child = box.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            box.remove(child);
            child = next;
        }
    }

    updateSessions(sessions) {
        this._sessions = Array.isArray(sessions) ? sessions : [];
        const stats = computeFocusStats(this._sessions);

        this._kpiToday.value.set_label(formatDurationShort(stats.todayFocusSec));
        this._kpiTotal.value.set_label(String(stats.totalSessions));
        this._kpiStreak.value.set_label(`${stats.currentStreakDays}d`);
        this._kpiBest.value.set_label(`${stats.bestStreakDays}d`);

        this._chart.update(this._sessions, this._chartGranularity);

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
        const recent = this._sessions
            .filter(s => s && s.completed && s.phase === FOCUS_PHASES.FOCUS)
            .slice(-6)
            .reverse();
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
