/**
 * ui/compactView.js
 *
 * Single responsibility: render the compact idle/activity pill contents:
 * workspace indicator badge, live recording badge, media indicator, clock,
 * unread-notification dot, battery badge, and an optional system stats group
 * (CPU / RAM / temperature).
 *
 * Only the central info group is the click target for expanding the island, so
 * interactive children (the workspace badge and recording stop button) never
 * compete with it.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    MAX_COMPACT_WORKSPACE_DOTS,
    WORKSPACE_INDICATOR_STYLES,
    computeCompactDotWindow,
    normalizeWorkspaceIndicatorStyle,
} from '../services/workspaceService.js';

const STATS_BASE_EXTRA_WIDTH = 172;
const STATS_TEMPERATURE_EXTRA_WIDTH = 52;
const BATTERY_EXTRA_WIDTH = 58;
const NOTIF_BADGE_EXTRA_WIDTH = 28;
const WORKSPACE_BADGE_EXTRA_WIDTH = 32;
const WORKSPACE_DOTS_BASE_EXTRA_WIDTH = 24;
const WORKSPACE_DOT_STEP_WIDTH = 10;
const HOT_THRESHOLD_PERCENT = 85;
const HOT_THRESHOLD_CELSIUS = 85;

export class CompactView {
    constructor(tracker, {onStopRecording, onWorkspaceClick} = {}) {
        this._statsExtraWidth = 0;
        this._statsTextSignature = '';
        this._hasUnreadNotifs = false;
        this._batteryPresent = false;
        this._batteryTextLength = 0;
        this._clockTextLength = 0;
        this._recVisible = false;
        this._recTextLength = 0;
        this._showWorkspaceIndicator = false;
        this._workspaceStyle = WORKSPACE_INDICATOR_STYLES.NUMBERS;
        this._workspaceActiveIndex = 0;
        this._workspaceCount = 0;
        this._workspaceLabelLength = 1;
        this._visibleDotCount = 0;
        this._workspaceDotWidgets = [];
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-compact',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_expand: false,
            y_align: Clutter.ActorAlign.START,
        });
        this.actor.set_pivot_point(0.5, 0.5);
        tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._buildWorkspaceBadge(tracker, onWorkspaceClick);
        this._buildLiveActivity(tracker, onStopRecording);
        this._buildInfoGroup();
    }

    _isAlive() {
        return !this._destroyed && !isObjectDisposed(this.actor);
    }

    /**
     * Actor that should receive the "tap to expand" gesture.
     */
    get clickActor() {
        return this._infoGroup;
    }

    /**
     * Extra pill width (px) required by the optional system stats group, battery, and badges.
     */
    getExtraWidth(scaleFactor = 1) {
        const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
        let workspaceExtra = 0;
        if (this._showWorkspaceIndicator && this._workspaceCount > 0) {
            if (this._workspaceStyle === WORKSPACE_INDICATOR_STYLES.DOTS) {
                const visibleDots = Math.min(this._workspaceCount, MAX_COMPACT_WORKSPACE_DOTS);
                workspaceExtra = WORKSPACE_DOTS_BASE_EXTRA_WIDTH + visibleDots * WORKSPACE_DOT_STEP_WIDTH;
            } else {
                workspaceExtra = WORKSPACE_BADGE_EXTRA_WIDTH;
            }
        }

        const logicalExtra =
            this._statsExtraWidth +
            workspaceExtra +
            (this._batteryPresent ? BATTERY_EXTRA_WIDTH : 0) +
            (this._hasUnreadNotifs ? NOTIF_BADGE_EXTRA_WIDTH : 0);
        return Math.round(logicalExtra * safeScale);
    }

    _buildWorkspaceBadge(tracker, onWorkspaceClick) {
        this._workspaceLabel = new St.Label({
            style_class: 'nomon-island-workspace-badge-label',
            text: '1',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._workspaceLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        this._workspaceDotsBox = new St.BoxLayout({
            style_class: 'nomon-island-workspace-dots',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        for (let i = 0; i < MAX_COMPACT_WORKSPACE_DOTS; i++) {
            const dot = new St.Widget({
                style_class: 'nomon-island-workspace-dot',
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            this._workspaceDotsBox.add_child(dot);
            this._workspaceDotWidgets.push(dot);
        }

        const badgeContent = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        badgeContent.add_child(this._workspaceLabel);
        badgeContent.add_child(this._workspaceDotsBox);

        this._workspaceBtn = new St.Button({
            style_class: 'nomon-island-workspace-badge',
            accessible_name: 'Workspace 1, toggle Activities Overview',
            child: badgeContent,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._workspaceBtn, 'clicked', () => onWorkspaceClick?.());
        this.actor.add_child(this._workspaceBtn);
    }

    _syncWorkspaceBadgeContent() {
        const useDots = this._workspaceStyle === WORKSPACE_INDICATOR_STYLES.DOTS;
        this._workspaceLabel.visible = !useDots;
        this._workspaceDotsBox.visible = useDots;

        if (useDots) {
            this._workspaceBtn.add_style_class_name('nomon-island-workspace-badge-dots');
            const win = computeCompactDotWindow(
                this._workspaceActiveIndex,
                this._workspaceCount,
                MAX_COMPACT_WORKSPACE_DOTS
            );
            this._visibleDotCount = win.indices.length;

            for (let i = 0; i < this._workspaceDotWidgets.length; i++) {
                const dot = this._workspaceDotWidgets[i];
                if (i >= win.indices.length) {
                    dot.visible = false;
                    dot.remove_style_class_name('nomon-island-workspace-dot-active');
                    dot.remove_style_class_name('nomon-island-workspace-dot-edge');
                    continue;
                }

                const wsIndex = win.indices[i];
                const isActive = wsIndex === win.activeIndex;
                const isEdge = !isActive && (
                    (i === 0 && win.hasMoreLeft) ||
                    (i === win.indices.length - 1 && win.hasMoreRight)
                );

                dot.visible = true;
                if (isActive)
                    dot.add_style_class_name('nomon-island-workspace-dot-active');
                else
                    dot.remove_style_class_name('nomon-island-workspace-dot-active');

                if (isEdge)
                    dot.add_style_class_name('nomon-island-workspace-dot-edge');
                else
                    dot.remove_style_class_name('nomon-island-workspace-dot-edge');
            }
        } else {
            this._workspaceBtn.remove_style_class_name('nomon-island-workspace-badge-dots');
            this._visibleDotCount = 0;
        }
    }

    _syncWorkspaceBadgeVisibility() {
        const nextVisible = Boolean(this._showWorkspaceIndicator && this._workspaceCount > 0);
        const changed = this._workspaceBtn.visible !== nextVisible;
        this._workspaceBtn.visible = nextVisible;
        return changed;
    }

    _buildLiveActivity(tracker, onStopRecording) {
        // Live screen recording pill (1-click stop)
        const recBox = new St.BoxLayout({
            style_class: 'nomon-island-rec-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._recLabel = new St.Label({
            style_class: 'nomon-island-rec-label',
            text: '0:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._recLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        recBox.add_child(this._recLabel);
        recBox.add_child(new St.Icon({
            style_class: 'nomon-island-rec-icon',
            icon_name: 'screencast-stop-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._recBtn = new St.Button({
            style_class: 'nomon-island-rec-btn',
            accessible_name: 'Stop screen recording',
            child: recBox,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._recBtn, 'clicked', () => onStopRecording?.());
        this.actor.add_child(this._recBtn);
    }

    _buildInfoGroup() {
        this._infoGroup = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: false,
            y_expand: true,
            reactive: true,
        });

        this._infoRow = new St.BoxLayout({
            style_class: 'nomon-island-info',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._activityDot = new St.Widget({
            style_class: 'nomon-island-dot',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._infoRow.add_child(this._activityDot);

        this._trackLabel = new St.Label({
            style_class: 'nomon-island-compact-track',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._infoRow.add_child(this._trackLabel);

        this._clockLabel = new St.Label({
            style_class: 'nomon-island-clock',
            text: '--:--',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._clockLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._infoRow.add_child(this._clockLabel);

        // Unread notifications: a plain white bell with a single white dot
        this._notifBadge = new St.Widget({
            style_class: 'nomon-island-notif-badge',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._notifBadge.add_child(new St.Icon({
            style_class: 'nomon-island-notif-badge-icon',
            icon_name: 'preferences-system-notifications-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        }));
        this._notifBadge.add_child(new St.Widget({
            style_class: 'nomon-island-notif-badge-dot',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_expand: true,
        }));
        this._infoRow.add_child(this._notifBadge);

        this._batteryBox = new St.BoxLayout({
            style_class: 'nomon-island-battery-box',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._batteryIcon = new St.Icon({
            style_class: 'nomon-island-battery-icon',
            icon_name: 'battery-good-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._batteryLabel = new St.Label({
            style_class: 'nomon-island-battery-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._batteryLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._batteryBox.add_child(this._batteryIcon);
        this._batteryBox.add_child(this._batteryLabel);
        this._infoRow.add_child(this._batteryBox);

        this._buildStatsGroup();

        this._infoGroup.add_child(this._infoRow);
        this.actor.add_child(this._infoGroup);
    }

    _buildStatsGroup() {
        this._statsGroup = new St.BoxLayout({
            style_class: 'nomon-island-stats',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._statsGroup.add_child(new St.Widget({
            style_class: 'nomon-island-stats-separator',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._cpuChip = this._createStatChip('CPU');
        this._memChip = this._createStatChip('RAM');
        this._tempChip = this._createStatChip(null);

        this._statsGroup.add_child(this._cpuChip.box);
        this._statsGroup.add_child(this._memChip.box);
        this._statsGroup.add_child(this._tempChip.box);
        this._infoRow.add_child(this._statsGroup);
    }

    _createStatChip(caption) {
        const box = new St.BoxLayout({
            style_class: 'nomon-island-stat-chip',
            y_align: Clutter.ActorAlign.CENTER,
        });

        if (caption) {
            const captionLabel = new St.Label({
                style_class: 'nomon-island-stat-caption',
                text: caption,
                y_align: Clutter.ActorAlign.CENTER,
            });
            captionLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            box.add_child(captionLabel);
        }

        const value = new St.Label({
            style_class: 'nomon-island-stat-value',
            text: '--',
            y_align: Clutter.ActorAlign.CENTER,
        });
        value.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        box.add_child(value);

        return {box, value};
    }

    _setStat(chip, text, hot) {
        chip.value.text = text;
        if (hot)
            chip.value.add_style_class_name('nomon-island-stat-hot');
        else
            chip.value.remove_style_class_name('nomon-island-stat-hot');
    }

    /**
     * Renders the stats group. Returns true when the required pill width changed.
     */
    updateStats({enabled, showTemperature, cpu, memory, temperature}) {
        if (!this._isAlive())
            return false;

        const previousWidth = this._statsExtraWidth;
        const previousSig = this._statsTextSignature;

        this._statsGroup.visible = Boolean(enabled);
        const tempVisible = Boolean(enabled && showTemperature && temperature !== null);
        this._tempChip.box.visible = tempVisible;

        let cpuText = '';
        let memText = '';
        let tempText = '';
        if (enabled) {
            cpuText = cpu === null ? '--' : `${Math.round(cpu)}%`;
            memText = memory === null ? '--' : `${Math.round(memory)}%`;
            this._setStat(
                this._cpuChip,
                cpuText,
                cpu !== null && cpu >= HOT_THRESHOLD_PERCENT
            );
            this._setStat(
                this._memChip,
                memText,
                memory !== null && memory >= HOT_THRESHOLD_PERCENT
            );
            if (tempVisible) {
                tempText = `${Math.round(temperature)}°`;
                this._setStat(
                    this._tempChip,
                    tempText,
                    temperature >= HOT_THRESHOLD_CELSIUS
                );
            }
        }

        this._statsExtraWidth = enabled
            ? STATS_BASE_EXTRA_WIDTH + (tempVisible ? STATS_TEMPERATURE_EXTRA_WIDTH : 0)
            : 0;
        this._statsTextSignature = enabled
            ? `${cpuText.length}:${memText.length}:${tempVisible ? tempText.length : 0}`
            : '';

        return this._statsExtraWidth !== previousWidth || this._statsTextSignature !== previousSig;
    }

    updateClock({timeText}) {
        if (!this._isAlive())
            return false;

        const nextText = timeText ?? '';
        const prevLength = this._clockTextLength;
        this._clockLabel.text = nextText;
        this._clockTextLength = nextText.length;
        return prevLength !== this._clockTextLength;
    }

    updateBattery({present, percentage, iconName}) {
        if (!this._isAlive())
            return false;

        const nextPresent = Boolean(present);
        const nextText = nextPresent ? `${percentage}%` : '';
        const changed =
            this._batteryPresent !== nextPresent ||
            this._batteryTextLength !== nextText.length;

        this._batteryPresent = nextPresent;
        this._batteryTextLength = nextText.length;
        this._batteryBox.visible = nextPresent;
        if (nextPresent) {
            this._batteryIcon.icon_name = iconName;
            this._batteryLabel.text = nextText;
        }
        return changed;
    }

    updateNotifications({count}) {
        if (!this._isAlive())
            return;

        this._hasUnreadNotifs = count > 0;
        this._notifBadge.visible = this._hasUnreadNotifs;
    }

    updateRecording({recording, elapsedText}) {
        if (!this._isAlive())
            return false;

        const nextVisible = Boolean(recording);
        const nextText = nextVisible ? (elapsedText ?? '') : '';
        const changed =
            this._recVisible !== nextVisible ||
            this._recTextLength !== nextText.length;

        this._recVisible = nextVisible;
        this._recTextLength = nextText.length;
        this._recBtn.visible = nextVisible;
        if (nextVisible)
            this._recLabel.text = nextText;
        return changed;
    }

    setWorkspaceIndicatorVisible(visible) {
        if (!this._isAlive())
            return false;

        this._showWorkspaceIndicator = Boolean(visible);
        return this._syncWorkspaceBadgeVisibility();
    }

    setWorkspaceIndicatorStyle(style) {
        if (!this._isAlive())
            return false;

        const nextStyle = normalizeWorkspaceIndicatorStyle(style);
        if (this._workspaceStyle === nextStyle)
            return false;

        this._workspaceStyle = nextStyle;
        this._syncWorkspaceBadgeContent();
        return Boolean(this._showWorkspaceIndicator && this._workspaceCount > 0);
    }

    updateWorkspace({activeIndex, displayIndex, count}) {
        if (!this._isAlive())
            return false;

        const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
        const safeDisplay = Number.isFinite(displayIndex) && displayIndex > 0
            ? Math.trunc(displayIndex)
            : 1;
        const safeActive = Number.isFinite(activeIndex)
            ? Math.max(0, Math.trunc(activeIndex))
            : Math.max(0, safeDisplay - 1);
        const prevDotCount = this._visibleDotCount;
        const prevLabelLength = this._workspaceLabelLength;
        const nextLabelText = String(safeDisplay);

        this._workspaceCount = safeCount;
        this._workspaceActiveIndex = safeActive;
        this._workspaceLabelLength = nextLabelText.length;
        this._workspaceLabel.text = nextLabelText;
        this._workspaceBtn.accessible_name = safeCount > 0
            ? `Workspace ${safeDisplay} of ${safeCount}, toggle Activities Overview`
            : `Workspace ${safeDisplay}, toggle Activities Overview`;
        this._syncWorkspaceBadgeContent();
        const visibilityChanged = this._syncWorkspaceBadgeVisibility();
        return visibilityChanged || (
            this._workspaceStyle === WORKSPACE_INDICATOR_STYLES.DOTS
                ? prevDotCount !== this._visibleDotCount
                : prevLabelLength !== this._workspaceLabelLength
        );
    }

    updateMedia({hasPlayer, playing, title}) {
        if (!this._isAlive())
            return;

        this._activityDot.visible = Boolean(hasPlayer);
        if (playing)
            this._activityDot.remove_style_class_name('nomon-island-dot-paused');
        else
            this._activityDot.add_style_class_name('nomon-island-dot-paused');

        this._trackLabel.visible = Boolean(hasPlayer && playing);
        this._trackLabel.text = title || '';
    }
}
