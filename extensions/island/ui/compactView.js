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

const STATS_BASE_EXTRA_WIDTH = 172;
const STATS_TEMPERATURE_EXTRA_WIDTH = 52;
const NOTIF_BADGE_EXTRA_WIDTH = 26;
const WORKSPACE_BADGE_EXTRA_WIDTH = 28;
const HOT_THRESHOLD_PERCENT = 85;
const HOT_THRESHOLD_CELSIUS = 85;

export class CompactView {
    constructor(tracker, {onStopRecording, onWorkspaceClick} = {}) {
        this._statsExtraWidth = 0;
        this._hasUnreadNotifs = false;
        this._showWorkspaceIndicator = false;
        this._workspaceCount = 0;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-compact',
            x_expand: true,
            y_expand: false,
            y_align: Clutter.ActorAlign.START,
        });
        this.actor.set_pivot_point(0.5, 0.5);

        this._buildWorkspaceBadge(tracker, onWorkspaceClick);
        this._buildLiveActivity(tracker, onStopRecording);
        this._buildInfoGroup();
    }

    /**
     * Actor that should receive the "tap to expand" gesture.
     */
    get clickActor() {
        return this._infoGroup;
    }

    /**
     * Extra pill width (px) required by the optional system stats group and badges.
     */
    getExtraWidth(scaleFactor = 1) {
        const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
        const workspaceExtra = this._showWorkspaceIndicator && this._workspaceCount > 0
            ? WORKSPACE_BADGE_EXTRA_WIDTH
            : 0;
        const logicalExtra =
            this._statsExtraWidth +
            workspaceExtra +
            (this._hasUnreadNotifs ? NOTIF_BADGE_EXTRA_WIDTH : 0);
        return Math.round(logicalExtra * safeScale);
    }

    _buildWorkspaceBadge(tracker, onWorkspaceClick) {
        this._workspaceLabel = new St.Label({
            style_class: 'nomon-island-workspace-badge-label',
            text: '1',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._workspaceBtn = new St.Button({
            style_class: 'nomon-island-workspace-badge',
            accessible_name: 'Workspace 1, toggle Activities Overview',
            child: this._workspaceLabel,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._workspaceBtn, 'clicked', () => onWorkspaceClick?.());
        this.actor.add_child(this._workspaceBtn);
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
        this._infoGroup = new St.BoxLayout({
            style_class: 'nomon-island-info',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });

        this._activityDot = new St.Widget({
            style_class: 'nomon-island-dot',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._infoGroup.add_child(this._activityDot);

        this._trackLabel = new St.Label({
            style_class: 'nomon-island-compact-track',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._infoGroup.add_child(this._trackLabel);

        this._infoGroup.add_child(new St.Widget({x_expand: true}));

        this._clockLabel = new St.Label({
            style_class: 'nomon-island-clock',
            text: '--:--',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._infoGroup.add_child(this._clockLabel);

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
        this._infoGroup.add_child(this._notifBadge);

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
        this._batteryBox.add_child(this._batteryIcon);
        this._batteryBox.add_child(this._batteryLabel);
        this._infoGroup.add_child(this._batteryBox);

        this._buildStatsGroup();

        this._infoGroup.add_child(new St.Widget({x_expand: true}));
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
        this._infoGroup.add_child(this._statsGroup);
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
        const previousWidth = this._statsExtraWidth;

        this._statsGroup.visible = Boolean(enabled);
        const tempVisible = Boolean(enabled && showTemperature && temperature !== null);
        this._tempChip.box.visible = tempVisible;

        if (enabled) {
            this._setStat(
                this._cpuChip,
                cpu === null ? '--' : `${Math.round(cpu)}%`,
                cpu !== null && cpu >= HOT_THRESHOLD_PERCENT
            );
            this._setStat(
                this._memChip,
                memory === null ? '--' : `${Math.round(memory)}%`,
                memory !== null && memory >= HOT_THRESHOLD_PERCENT
            );
            if (tempVisible) {
                this._setStat(
                    this._tempChip,
                    `${Math.round(temperature)}°`,
                    temperature >= HOT_THRESHOLD_CELSIUS
                );
            }
        }

        this._statsExtraWidth = enabled
            ? STATS_BASE_EXTRA_WIDTH + (tempVisible ? STATS_TEMPERATURE_EXTRA_WIDTH : 0)
            : 0;

        return this._statsExtraWidth !== previousWidth;
    }

    updateClock({timeText}) {
        this._clockLabel.text = timeText;
    }

    updateBattery({present, percentage, iconName}) {
        this._batteryBox.visible = Boolean(present);
        if (present) {
            this._batteryIcon.icon_name = iconName;
            this._batteryLabel.text = `${percentage}%`;
        }
    }

    updateNotifications({count}) {
        this._hasUnreadNotifs = count > 0;
        this._notifBadge.visible = this._hasUnreadNotifs;
    }

    updateRecording({recording, elapsedText}) {
        this._recBtn.visible = Boolean(recording);
        if (recording)
            this._recLabel.text = elapsedText;
    }

    setWorkspaceIndicatorVisible(visible) {
        this._showWorkspaceIndicator = Boolean(visible);
        return this._syncWorkspaceBadgeVisibility();
    }

    updateWorkspace({displayIndex, count}) {
        const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
        const safeDisplay = Number.isFinite(displayIndex) && displayIndex > 0
            ? Math.trunc(displayIndex)
            : 1;
        this._workspaceCount = safeCount;
        this._workspaceLabel.text = String(safeDisplay);
        this._workspaceBtn.accessible_name = safeCount > 0
            ? `Workspace ${safeDisplay} of ${safeCount}, toggle Activities Overview`
            : `Workspace ${safeDisplay}, toggle Activities Overview`;
        return this._syncWorkspaceBadgeVisibility();
    }

    updateMedia({hasPlayer, playing, title}) {
        this._activityDot.visible = Boolean(hasPlayer);
        if (playing)
            this._activityDot.remove_style_class_name('nomon-island-dot-paused');
        else
            this._activityDot.add_style_class_name('nomon-island-dot-paused');

        this._trackLabel.visible = Boolean(hasPlayer && playing);
        this._trackLabel.text = title || '';
    }
}
