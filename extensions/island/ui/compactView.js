/**
 * ui/compactView.js
 *
 * Single responsibility: render the compact idle/activity pill contents in the
 * user-configured order: workspace indicator badge, live recording badge, media
 * indicator, clock, unread-notification dot, battery badge, optional system
 * stats group (CPU / RAM / temperature), and quick compact action icons
 * (volume mute, Do Not Disturb, Quick Settings, screenshot).
 *
 * Interactive children inside the pill expose isInteractiveActor() so
 * IslandShell never competes with button clicks while keeping passive items
 * and pill background clicks expanding the island cleanly.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_MEDIA_ACCENT_COLOR,
    buildMediaAccentStyles,
    normalizeHexColor,
    resolveCompactAudioIcon,
} from '../logic/mediaAccentLogic.js';
import {
    MAX_COMPACT_WORKSPACE_DOTS,
    WORKSPACE_INDICATOR_STYLES,
} from '../logic/workspaceLogic.js';
import {
    DEFAULT_PILL_ITEMS,
    arePillItemListsEqual,
    sanitizePillItems,
} from '../logic/pillCustomizationLogic.js';
import {
    WIFI_OFFLINE_ICON,
    resolveWifiStatusIcon,
} from '../logic/wifiLogic.js';
import {CompactLiveActivityView} from './compactLiveActivityView.js';
import {isActorAlive} from './viewUtils.js';
import {WorkspaceIndicatorWidget} from './workspaceIndicatorWidget.js';

const STATS_BASE_EXTRA_WIDTH = 172;
const STATS_TEMPERATURE_EXTRA_WIDTH = 52;
const BATTERY_EXTRA_WIDTH = 58;
const NOTIF_BADGE_EXTRA_WIDTH = 28;
const WORKSPACE_BADGE_EXTRA_WIDTH = 32;
const WORKSPACE_DOTS_BASE_EXTRA_WIDTH = 24;
const WORKSPACE_DOT_STEP_WIDTH = 10;
const QUICK_ICON_EXTRA_WIDTH = 26;
const KEEP_AWAKE_BADGE_EXTRA_WIDTH = 24;
const VOLUME_FEEDBACK_EXTRA_WIDTH = 56;
const VOLUME_FEEDBACK_DURATION_MS = 1200;
const HOT_THRESHOLD_PERCENT = 85;
const HOT_THRESHOLD_CELSIUS = 85;
const MEDIA_AMBIENT_A_OPACITY = 160;
const MEDIA_AMBIENT_B_OPACITY = 100;
const MEDIA_AMBIENT_FADE_IN_MS = 260;
const LEADING_CAPSULE_ITEMS = new Set([
    'workspace',
    'media',
    'volume',
    'dnd',
    'wifi',
    'settings',
    'screenshot',
]);

export class CompactView {
    constructor(tracker, {
        onStopRecording,
        onWorkspaceClick,
        onToggleMute,
        onToggleDnd,
        onWifiClick,
        onOpenQuickSettings,
        onScreenshot,
        onFocusToggle,
        tooltip = null,
        bluetoothIconPath = null,
        bluetoothMutedIconPath = null,
    } = {}) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._btGicon = this._loadFileIcon(bluetoothIconPath);
        this._btMutedGicon = this._loadFileIcon(bluetoothMutedIconPath);
        this._pillItems = [...DEFAULT_PILL_ITEMS];
        this._pillItemSet = new Set(this._pillItems);
        this._statsEnabled = false;
        this._statsExtraWidth = 0;
        this._statsTextSignature = '';
        this._hasUnreadNotifs = false;
        this._batteryPresent = false;
        this._batteryText = '';
        this._batteryIconName = 'battery-good-symbolic';
        this._batteryTextLength = 0;
        this._btConnected = false;
        this._btCount = 0;
        this._keepAwakeActive = false;
        this._clockText = '--:--';
        this._clockTextLength = 0;
        this._mediaHasPlayer = false;
        this._mediaPlaying = false;
        this._mediaTrackText = '';
        this._mediaAmbientRunning = false;
        this._mediaAccentColor = DEFAULT_MEDIA_ACCENT_COLOR;
        this._mediaAccentStyleKey = null;
        this._isDarkTheme = true;
        this._showWorkspaceIndicator = true;
        this._workspaceCount = 0;
        this._volumeAvailable = true;
        this._volumeMuted = false;
        this._dndAvailable = true;
        this._dndEnabled = false;
        this._wifiAvailable = false;
        this._wifiEnabled = false;
        this._wifiConnected = false;
        this._interactiveButtons = [];
        this._itemActors = new Map();
        this._volumeFeedbackTimer = 0;
        this._volumeFeedbackVisible = false;
        this._volumeFeedbackTextLength = 0;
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
            this._cancelVolumeFeedbackTimer();
            this._stopMediaAmbient();
        });
        tracker.addCleanup(() => {
            this._stopMediaAmbient();
        });

        this._liveActivity = new CompactLiveActivityView(tracker, {
            onStopRecording,
            onFocusToggle,
        });
        if (this._liveActivity.focusButton)
            this._interactiveButtons.push(this._liveActivity.focusButton);
        this.actor.add_child(this._liveActivity.actor);
        this._buildInfoGroup(tracker, {
            onWorkspaceClick,
            onToggleMute,
            onToggleDnd,
            onWifiClick,
            onOpenQuickSettings,
            onScreenshot,
        });
        this._applyPillItemOrder();
        this._syncAllItemVisibility();
        this._syncMediaBadgeIcon();
        this._syncBluetoothBadgeIcon();
        this._syncBluetoothBadgeVisibility();
        this._syncMediaAccentStyles();
    }

    _loadFileIcon(path) {
        if (typeof path !== 'string' || path.length === 0)
            return null;
        try {
            return Gio.FileIcon.new(Gio.File.new_for_path(path));
        } catch {
            return null;
        }
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    /**
     * Actor that receives the "tap to expand" gesture.
     */
    get clickActor() {
        return this._infoGroup;
    }

    /**
     * Returns true when `actor` is one of the interactive compact pill buttons
     * (or a descendant of one), so IslandShell lets the button handle its click
     * without expanding the island.
     */
    isInteractiveActor(actor) {
        if (!actor || isObjectDisposed(actor) || !this._isAlive())
            return false;

        for (const btn of this._interactiveButtons) {
            if (isObjectDisposed(btn) || !btn.visible || !btn.reactive)
                continue;
            if (actor === btn || btn.contains(actor))
                return true;
        }
        return false;
    }

    /**
     * Updates the active compact pill items and their display order without
     * destroying reusable child widgets. Returns true when layout changed.
     */
    setPillItems(rawItems) {
        if (!this._isAlive())
            return false;

        const nextItems = sanitizePillItems(rawItems);
        const orderChanged = !arePillItemListsEqual(this._pillItems, nextItems);
        this._pillItems = nextItems;
        this._pillItemSet = new Set(nextItems);

        if (orderChanged)
            this._applyPillItemOrder();

        const visibilityChanged = this._syncAllItemVisibility();
        return orderChanged || visibilityChanged;
    }

    getPillItems() {
        return [...this._pillItems];
    }

    /**
     * Returns true when the leftmost visible element in the compact pill is a
     * rounded capsule/chip (e.g. recording badge, focus badge, workspace
     * indicator, media chip, or quick icon button) so horizontal left padding
     * aligns concentrically with the outer pill radius.
     */
    hasLeadingCapsule() {
        if (!this._isAlive())
            return false;
        if (this._liveActivity?.hasVisibleContent)
            return true;
        for (const id of this._pillItems) {
            const actor = this._itemActors.get(id);
            if (actor && !isObjectDisposed(actor) && actor.visible)
                return LEADING_CAPSULE_ITEMS.has(id);
        }
        return false;
    }

    /**
     * Extra pill width (px) required by the optional system stats group, battery,
     * badges, and quick action icons (used as off-stage fallback before mapping).
     */
    getExtraWidth(scaleFactor = 1) {
        const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
        let workspaceExtra = 0;
        if (this._isWorkspaceVisible()) {
            if (this._workspaceIndicator?.style === WORKSPACE_INDICATOR_STYLES.DOTS) {
                const visibleDots = Math.min(this._workspaceCount, MAX_COMPACT_WORKSPACE_DOTS);
                workspaceExtra = WORKSPACE_DOTS_BASE_EXTRA_WIDTH + visibleDots * WORKSPACE_DOT_STEP_WIDTH;
            } else {
                workspaceExtra = WORKSPACE_BADGE_EXTRA_WIDTH;
            }
        }

        let quickIconsExtra = 0;
        for (const id of ['volume', 'dnd', 'settings', 'screenshot']) {
            if (this._pillItemSet.has(id))
                quickIconsExtra += QUICK_ICON_EXTRA_WIDTH;
        }
        if (this._pillItemSet.has('wifi') && this._wifiAvailable)
            quickIconsExtra += QUICK_ICON_EXTRA_WIDTH;

        const logicalExtra =
            (this._pillItemSet.has('stats') ? this._statsExtraWidth : 0) +
            workspaceExtra +
            (this._pillItemSet.has('battery') && this._batteryPresent ? BATTERY_EXTRA_WIDTH : 0) +
            (this._pillItemSet.has('notifications') && this._hasUnreadNotifs ? NOTIF_BADGE_EXTRA_WIDTH : 0) +
            (this._btConnected && !this._isMediaPillVisible() ? (this._btCount > 1 ? 34 : 24) : 0) +
            (this._keepAwakeActive ? KEEP_AWAKE_BADGE_EXTRA_WIDTH : 0) +
            (this._volumeFeedbackVisible ? VOLUME_FEEDBACK_EXTRA_WIDTH : 0) +
            this._liveActivity.getExtraWidth() +
            quickIconsExtra;
        return Math.round(logicalExtra * safeScale);
    }

    setMediaAccentColor(rawColor) {
        if (!this._isAlive())
            return;
        this._mediaAccentColor = normalizeHexColor(rawColor);
        this._syncMediaAccentStyles();
    }

    setThemeState(themeState) {
        if (!this._isAlive())
            return;
        this._isDarkTheme = themeState?.isLight !== true;
        this._syncMediaAccentStyles();
    }

    _isMediaPillVisible() {
        return Boolean(this._pillItemSet.has('media') && this._mediaHasPlayer);
    }

    _applyBluetoothIcon(iconWidget, muted = this._volumeMuted) {
        if (!iconWidget || isObjectDisposed(iconWidget))
            return;
        const resolved = resolveCompactAudioIcon({bluetoothConnected: true, muted});
        const gicon = resolved.muted ? this._btMutedGicon : this._btGicon;
        if (gicon) {
            iconWidget.icon_name = null;
            iconWidget.gicon = gicon;
        } else {
            iconWidget.gicon = null;
            iconWidget.icon_name = resolved.iconName;
        }
    }

    _syncBluetoothBadgeIcon() {
        this._applyBluetoothIcon(this._btIcon, this._volumeMuted);
    }

    _syncMediaBadgeIcon() {
        if (isObjectDisposed(this._activityIcon))
            return;
        const resolved = resolveCompactAudioIcon({
            bluetoothConnected: this._btConnected,
            muted: this._volumeMuted,
        });
        if (resolved.kind === 'bluetooth') {
            this._applyBluetoothIcon(this._activityIcon, resolved.muted);
        } else {
            this._activityIcon.gicon = null;
            this._activityIcon.icon_name = resolved.iconName;
        }
    }

    _syncBluetoothBadgeVisibility() {
        if (isObjectDisposed(this._btBadge))
            return false;
        const nextVisible = Boolean(this._btConnected && !this._isMediaPillVisible());
        const changed = this._btBadge.visible !== nextVisible;
        this._btBadge.visible = nextVisible;
        if (!isObjectDisposed(this._btCountLabel)) {
            const showCount = nextVisible && this._btCount > 1;
            this._btCountLabel.visible = showCount;
            if (showCount)
                this._btCountLabel.text = String(this._btCount);
        }
        return changed;
    }

    _syncMediaAccentStyles() {
        const paused = Boolean(this._mediaHasPlayer && !this._mediaPlaying);
        const styleKey = `${this._mediaAccentColor}|${this._isDarkTheme ? 1 : 0}|${paused ? 1 : 0}|${this._volumeMuted ? 1 : 0}`;
        if (styleKey === this._mediaAccentStyleKey)
            return;
        this._mediaAccentStyleKey = styleKey;

        const styles = buildMediaAccentStyles(this._mediaAccentColor, {
            dark: this._isDarkTheme,
            paused,
            muted: this._volumeMuted,
        });
        if (!isObjectDisposed(this._mediaAmbientA))
            this._mediaAmbientA.set_style(styles.ambientAStyle);
        if (!isObjectDisposed(this._mediaAmbientB))
            this._mediaAmbientB.set_style(styles.ambientBStyle);
        if (!isObjectDisposed(this._activityDot))
            this._activityDot.set_style(styles.badgeStyle);
        if (!isObjectDisposed(this._activityIcon))
            this._activityIcon.set_style(styles.iconStyle);
        if (!isObjectDisposed(this._btBadge))
            this._btBadge.set_style(styles.btBadgeStyle);
        if (!isObjectDisposed(this._btIcon))
            this._btIcon.set_style(styles.btIconStyle);
    }

    updateFocus(focusState) {
        if (!this._isAlive())
            return false;
        return this._liveActivity.updateFocus(focusState);
    }

    updateActivity(activity) {
        if (!this._isAlive())
            return false;
        return this._liveActivity.updateActivity(activity);
    }

    updateBluetooth({connected = false, count = 0, deviceName = ''} = {}) {
        if (!this._isAlive() || isObjectDisposed(this._btBadge))
            return false;

        const nextConnected = Boolean(connected);
        const nextCount = Number.isInteger(count) && count > 0 ? count : (nextConnected ? 1 : 0);
        const prevCount = this._btCount;

        this._btConnected = nextConnected;
        this._btCount = nextCount;
        this._syncMediaBadgeIcon();
        this._syncBluetoothBadgeIcon();
        const standaloneChanged = this._syncBluetoothBadgeVisibility();

        const label = nextConnected
            ? (nextCount > 1
                ? `${nextCount} Bluetooth devices connected`
                : (deviceName ? `Bluetooth connected: ${deviceName}` : 'Bluetooth connected'))
            : 'Bluetooth disconnected';
        this._btBadge.accessible_name = label;
        if (!isObjectDisposed(this._activityDot))
            this._activityDot.accessible_name = nextConnected ? label : 'Media audio output';

        const countVisibleChanged = !this._isMediaPillVisible() && prevCount !== nextCount;
        return standaloneChanged || countVisibleChanged;
    }

    _buildWorkspaceBadge(tracker, onWorkspaceClick) {
        this._workspaceIndicator = new WorkspaceIndicatorWidget(tracker, {
            style: WORKSPACE_INDICATOR_STYLES.NUMBERS,
            allowNumbers: true,
            minCount: 0,
            dotsBoxClass: 'nomon-island-workspace-dots',
            dotClass: 'nomon-island-workspace-dot',
            activeDotClass: 'nomon-island-workspace-dot-active',
            edgeDotClass: 'nomon-island-workspace-dot-edge',
            labelClass: 'nomon-island-workspace-badge-label',
        });

        this._workspaceBtn = new St.Button({
            style_class: 'nomon-island-workspace-badge',
            accessible_name: 'Workspace 1, toggle Activities Overview',
            child: this._workspaceIndicator.actor,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._workspaceBtn, 'clicked', () => onWorkspaceClick?.());
        this._interactiveButtons.push(this._workspaceBtn);
        return this._workspaceBtn;
    }

    _buildQuickIconButton(tracker, iconName, accessibleName, onClick) {
        const icon = new St.Icon({
            style_class: 'nomon-island-pill-quick-icon',
            icon_name: iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const btn = new St.Button({
            style_class: 'nomon-island-pill-quick-btn',
            accessible_name: accessibleName,
            child: icon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(btn, 'clicked', () => onClick?.());
        this._tooltip?.attach(btn);
        this._interactiveButtons.push(btn);
        return {btn, icon};
    }

    _buildInfoGroup(tracker, {
        onWorkspaceClick,
        onToggleMute,
        onToggleDnd,
        onWifiClick,
        onOpenQuickSettings,
        onScreenshot,
    }) {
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

        // 1. Workspace indicator
        this._itemActors.set('workspace', this._buildWorkspaceBadge(tracker, onWorkspaceClick));

        // 2. Live media indicator (dot + active track title + static ambient tint)
        this._mediaBox = new St.Widget({
            style_class: 'nomon-island-media-compact-shell',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._mediaAmbientA = new St.Widget({
            style_class: 'nomon-island-media-ambient nomon-island-media-ambient-a',
            x_expand: true,
            y_expand: true,
            reactive: false,
            opacity: 0,
            visible: false,
        });
        this._mediaAmbientA.set_pivot_point(0.5, 0.5);
        this._mediaAmbientB = new St.Widget({
            style_class: 'nomon-island-media-ambient nomon-island-media-ambient-b',
            x_expand: true,
            y_expand: true,
            reactive: false,
            opacity: 0,
            visible: false,
        });
        this._mediaAmbientB.set_pivot_point(0.5, 0.5);
        this._mediaBox.add_child(this._mediaAmbientA);
        this._mediaBox.add_child(this._mediaAmbientB);

        const mediaRow = new St.BoxLayout({
            style_class: 'nomon-island-media-compact',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._activityDot = new St.Widget({
            style_class: 'nomon-island-dot',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._activityIcon = new St.Icon({
            style_class: 'nomon-island-dot-icon',
            icon_name: 'audio-volume-high-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this._activityDot.add_child(this._activityIcon);
        mediaRow.add_child(this._activityDot);

        this._trackLabel = new St.Label({
            style_class: 'nomon-island-compact-track',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._trackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        mediaRow.add_child(this._trackLabel);
        this._mediaBox.add_child(mediaRow);
        tracker.connect(this._mediaBox, 'notify::mapped', () => {
            if (!this._isAlive() || isObjectDisposed(this._mediaBox))
                return;
            if (this._mediaBox.mapped) {
                if (this._mediaHasPlayer && this._mediaPlaying && this._pillItemSet.has('media'))
                    this._startMediaAmbient();
            } else {
                this._stopMediaAmbient();
            }
        });
        this._itemActors.set('media', this._mediaBox);

        // 3. Clock
        this._clockLabel = new St.Label({
            style_class: 'nomon-island-clock',
            text: '--:--',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._clockLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._itemActors.set('clock', this._clockLabel);

        // 4. Unread notifications badge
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
        this._itemActors.set('notifications', this._notifBadge);

        // 5. Battery status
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
        this._itemActors.set('battery', this._batteryBox);

        // 6. System stats
        this._buildStatsGroup();
        this._itemActors.set('stats', this._statsGroup);

        // 7. Volume / Mute toggle button
        const volumeQuick = this._buildQuickIconButton(
            tracker,
            'audio-volume-high-symbolic',
            'Toggle mute',
            onToggleMute
        );
        this._volumeBtn = volumeQuick.btn;
        this._volumeIcon = volumeQuick.icon;
        this._itemActors.set('volume', this._volumeBtn);

        // 8. Do Not Disturb toggle button
        const dndQuick = this._buildQuickIconButton(
            tracker,
            'notifications-disabled-symbolic',
            'Toggle Do Not Disturb',
            onToggleDnd
        );
        this._dndBtn = dndQuick.btn;
        this._dndIcon = dndQuick.icon;
        this._itemActors.set('dnd', this._dndBtn);

        // 8b. Wi-Fi status shortcut button (expands Island to Wi-Fi drawer)
        const wifiQuick = this._buildQuickIconButton(
            tracker,
            WIFI_OFFLINE_ICON,
            'Open Wi-Fi controls',
            onWifiClick
        );
        this._wifiBtn = wifiQuick.btn;
        this._wifiIcon = wifiQuick.icon;
        this._itemActors.set('wifi', this._wifiBtn);

        // 9. Quick Settings shortcut button
        const settingsQuick = this._buildQuickIconButton(
            tracker,
            'emblem-system-symbolic',
            'Open Quick Settings',
            onOpenQuickSettings
        );
        this._settingsBtn = settingsQuick.btn;
        this._itemActors.set('settings', this._settingsBtn);

        // 10. Screenshot shortcut button
        const screenshotQuick = this._buildQuickIconButton(
            tracker,
            'camera-photo-symbolic',
            'Take screenshot',
            onScreenshot
        );
        this._screenshotBtn = screenshotQuick.btn;
        this._itemActors.set('screenshot', this._screenshotBtn);

        // Attach all persistent item actors to _infoRow once
        for (const actor of this._itemActors.values())
            this._infoRow.add_child(actor);

        // Dynamic Bluetooth connected indicator (hidden when no device is connected)
        this._btBadge = new St.BoxLayout({
            style_class: 'nomon-island-bt-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._btIcon = new St.Icon({
            style_class: 'nomon-island-bt-icon',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._applyBluetoothIcon(this._btIcon);
        this._btCountLabel = new St.Label({
            style_class: 'nomon-island-bt-count',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._btCountLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._btBadge.add_child(this._btIcon);
        this._btBadge.add_child(this._btCountLabel);
        this._infoRow.add_child(this._btBadge);

        // Dynamic Keep-Awake active indicator (hidden unless Keep-Awake is active)
        this._keepAwakeBadge = new St.BoxLayout({
            style_class: 'nomon-island-keep-awake-badge',
            accessible_name: 'Keep Awake active',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._keepAwakeIcon = new St.Icon({
            style_class: 'nomon-island-keep-awake-icon',
            icon_name: 'view-reveal-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._keepAwakeBadge.add_child(this._keepAwakeIcon);
        this._infoRow.add_child(this._keepAwakeBadge);

        // Transient inline volume-scroll feedback badge (hidden until wheel scroll)
        this._volumeFeedbackBox = new St.BoxLayout({
            style_class: 'nomon-island-volume-feedback',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._volumeFeedbackIcon = new St.Icon({
            style_class: 'nomon-island-volume-feedback-icon',
            icon_name: 'audio-volume-high-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._volumeFeedbackLabel = new St.Label({
            style_class: 'nomon-island-volume-feedback-label',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._volumeFeedbackLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._volumeFeedbackBox.add_child(this._volumeFeedbackIcon);
        this._volumeFeedbackBox.add_child(this._volumeFeedbackLabel);
        this._infoRow.add_child(this._volumeFeedbackBox);

        this._infoGroup.add_child(this._infoRow);
        this.actor.add_child(this._infoGroup);
    }

    _applyPillItemOrder() {
        if (!this._isAlive() || isObjectDisposed(this._infoRow))
            return;

        let index = 0;
        for (const id of this._pillItems) {
            const actor = this._itemActors.get(id);
            if (!actor || isObjectDisposed(actor))
                continue;
            if (actor.get_parent() === this._infoRow)
                this._infoRow.set_child_at_index(actor, index);
            else
                this._infoRow.insert_child_at_index(actor, index);
            index += 1;
        }
    }

    _isWorkspaceVisible() {
        return Boolean(
            this._pillItemSet.has('workspace') &&
            this._showWorkspaceIndicator &&
            this._workspaceCount > 0
        );
    }

    _syncAllItemVisibility() {
        if (!this._isAlive())
            return false;

        let changed = false;
        const setVisible = (actor, nextVisible) => {
            if (!actor || isObjectDisposed(actor))
                return;
            const flag = Boolean(nextVisible);
            if (actor.visible !== flag) {
                actor.visible = flag;
                changed = true;
            }
        };

        setVisible(this._workspaceBtn, this._isWorkspaceVisible());
        setVisible(this._mediaBox, this._isMediaPillVisible());
        setVisible(this._clockLabel, this._pillItemSet.has('clock'));
        setVisible(this._notifBadge, this._pillItemSet.has('notifications') && this._hasUnreadNotifs);
        setVisible(this._batteryBox, this._pillItemSet.has('battery') && this._batteryPresent);
        setVisible(this._statsGroup, this._pillItemSet.has('stats') && this._statsEnabled);
        setVisible(this._volumeBtn, this._pillItemSet.has('volume'));
        setVisible(this._dndBtn, this._pillItemSet.has('dnd') && this._dndAvailable);
        setVisible(this._wifiBtn, this._pillItemSet.has('wifi') && this._wifiAvailable);
        setVisible(this._settingsBtn, this._pillItemSet.has('settings'));
        setVisible(this._screenshotBtn, this._pillItemSet.has('screenshot'));
        if (this._syncBluetoothBadgeVisibility())
            changed = true;
        setVisible(this._keepAwakeBadge, this._keepAwakeActive);

        return changed;
    }

    _syncWorkspaceBadgeStyleClass() {
        if (isObjectDisposed(this._workspaceBtn))
            return;

        if (this._workspaceIndicator?.style === WORKSPACE_INDICATOR_STYLES.DOTS)
            this._workspaceBtn.add_style_class_name('nomon-island-workspace-badge-dots');
        else
            this._workspaceBtn.remove_style_class_name('nomon-island-workspace-badge-dots');
    }

    _syncWorkspaceBadgeVisibility() {
        const nextVisible = this._isWorkspaceVisible();
        const changed = this._workspaceBtn.visible !== nextVisible;
        this._workspaceBtn.visible = nextVisible;
        return changed;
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

        return {box, value, text: '--', hot: false};
    }

    _setStat(chip, text, hot) {
        if (chip.text !== text) {
            chip.text = text;
            chip.value.text = text;
        }
        const nextHot = Boolean(hot);
        if (chip.hot !== nextHot) {
            chip.hot = nextHot;
            if (nextHot)
                chip.value.add_style_class_name('nomon-island-stat-hot');
            else
                chip.value.remove_style_class_name('nomon-island-stat-hot');
        }
    }

    /**
     * Renders the stats group. Returns true when the required pill width changed.
     */
    updateStats({enabled, showTemperature, cpu, memory, temperature}) {
        if (!this._isAlive())
            return false;

        const previousWidth = this._statsExtraWidth;
        const previousSig = this._statsTextSignature;
        const active = Boolean(enabled) && this._pillItemSet.has('stats');

        this._statsEnabled = Boolean(enabled);
        this._statsGroup.visible = active;
        const tempVisible = Boolean(active && showTemperature && temperature !== null);
        this._tempChip.box.visible = tempVisible;

        let cpuText = '';
        let memText = '';
        let tempText = '';
        if (active) {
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

        this._statsExtraWidth = active
            ? STATS_BASE_EXTRA_WIDTH + (tempVisible ? STATS_TEMPERATURE_EXTRA_WIDTH : 0)
            : 0;
        this._statsTextSignature = active
            ? `${cpuText.length}:${memText.length}:${tempVisible ? tempText.length : 0}`
            : '';

        return this._statsExtraWidth !== previousWidth || this._statsTextSignature !== previousSig;
    }

    updateClock({timeText}) {
        if (!this._isAlive())
            return false;

        const nextText = timeText ?? '';
        const prevLength = this._clockTextLength;
        if (this._clockText !== nextText) {
            this._clockText = nextText;
            this._clockLabel.text = nextText;
        }
        this._clockTextLength = nextText.length;
        return this._pillItemSet.has('clock') && prevLength !== this._clockTextLength;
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
        this._batteryBox.visible = nextPresent && this._pillItemSet.has('battery');
        if (nextPresent) {
            if (this._batteryIconName !== iconName) {
                this._batteryIconName = iconName;
                this._batteryIcon.icon_name = iconName;
            }
            if (this._batteryText !== nextText) {
                this._batteryText = nextText;
                this._batteryLabel.text = nextText;
            }
        } else {
            this._batteryText = '';
        }
        return this._pillItemSet.has('battery') && changed;
    }

    updateNotifications({count}) {
        if (!this._isAlive())
            return false;

        this._hasUnreadNotifs = count > 0;
        const nextVisible = this._hasUnreadNotifs && this._pillItemSet.has('notifications');
        const changed = this._notifBadge.visible !== nextVisible;
        this._notifBadge.visible = nextVisible;
        return changed;
    }

    updateVolume({available = true, muted = false, iconName = 'audio-volume-high-symbolic', percentage = 0} = {}) {
        if (!this._isAlive())
            return false;

        const nextAvailable = Boolean(available);
        const prevVisible = this._volumeBtn.visible;
        const prevMuted = this._volumeMuted;
        this._volumeAvailable = nextAvailable;
        this._volumeMuted = Boolean(muted);
        this._volumeBtn.reactive = nextAvailable;
        this._volumeBtn.can_focus = nextAvailable;

        if (!nextAvailable) {
            this._volumeIcon.icon_name = 'audio-volume-muted-symbolic';
            this._volumeBtn.accessible_name = 'Audio output unavailable';
            this._volumeBtn.add_style_class_name('nomon-island-pill-quick-btn-unavailable');
            this._volumeBtn.remove_style_class_name('nomon-island-pill-quick-btn-muted');
        } else {
            this._volumeIcon.icon_name = iconName || 'audio-volume-high-symbolic';
            this._volumeBtn.accessible_name = this._volumeMuted
                ? 'Unmute audio'
                : `Mute audio (${percentage}%)`;
            this._volumeBtn.remove_style_class_name('nomon-island-pill-quick-btn-unavailable');
            if (this._volumeMuted)
                this._volumeBtn.add_style_class_name('nomon-island-pill-quick-btn-muted');
            else
                this._volumeBtn.remove_style_class_name('nomon-island-pill-quick-btn-muted');
        }

        if (prevMuted !== this._volumeMuted) {
            this._syncMediaBadgeIcon();
            this._syncBluetoothBadgeIcon();
            this._syncMediaAccentStyles();
        }

        const nextVisible = this._pillItemSet.has('volume');
        this._volumeBtn.visible = nextVisible;
        return prevVisible !== nextVisible;
    }

    _cancelVolumeFeedbackTimer() {
        if (this._volumeFeedbackTimer) {
            this._tracker?.removeSource?.(this._volumeFeedbackTimer);
            this._volumeFeedbackTimer = 0;
        }
    }

    /**
     * Briefly shows an inline volume percentage indicator inside the compact
     * capsule after scrolling the wheel over the pill, then auto-hides.
     * Returns true when layout width/visibility changed.
     */
    showVolumeFeedback({percentage = 0, muted = false, iconName = null} = {}, {
        onHide = null,
        durationMs = VOLUME_FEEDBACK_DURATION_MS,
    } = {}) {
        if (!this._isAlive() || isObjectDisposed(this._volumeFeedbackBox))
            return false;

        const safePct = Math.max(0, Math.min(100, Math.round(Number(percentage) || 0)));
        const isMuted = Boolean(muted) || safePct <= 0;
        const resolvedIcon = iconName || (isMuted
            ? 'audio-volume-muted-symbolic'
            : 'audio-volume-high-symbolic');
        const nextText = isMuted ? 'Mute' : `${safePct}%`;

        const prevVisible = this._volumeFeedbackVisible;
        const prevLength = this._volumeFeedbackTextLength;

        if (!isObjectDisposed(this._volumeFeedbackIcon))
            this._volumeFeedbackIcon.icon_name = resolvedIcon;
        if (!isObjectDisposed(this._volumeFeedbackLabel))
            this._volumeFeedbackLabel.text = nextText;

        this._volumeFeedbackVisible = true;
        this._volumeFeedbackTextLength = nextText.length;
        this._volumeFeedbackBox.visible = true;

        this._cancelVolumeFeedbackTimer();
        const timeoutMs = Math.max(100, Number(durationMs) || VOLUME_FEEDBACK_DURATION_MS);
        this._volumeFeedbackTimer = this._tracker.timeout(timeoutMs, () => {
            this._volumeFeedbackTimer = 0;
            if (!this._isAlive() || isObjectDisposed(this._volumeFeedbackBox))
                return false;
            this._volumeFeedbackVisible = false;
            this._volumeFeedbackTextLength = 0;
            this._volumeFeedbackBox.visible = false;
            onHide?.();
            return false;
        });

        return !prevVisible || prevLength !== nextText.length;
    }

    updateDnd({available = true, enabled = false} = {}) {
        if (!this._isAlive())
            return false;

        const nextAvailable = Boolean(available);
        const prevVisible = this._dndBtn.visible;
        this._dndAvailable = nextAvailable;
        this._dndEnabled = Boolean(enabled);

        this._dndIcon.icon_name = this._dndEnabled
            ? 'notifications-disabled-symbolic'
            : 'preferences-system-notifications-symbolic';
        this._dndBtn.accessible_name = this._dndEnabled
            ? 'Disable Do Not Disturb'
            : 'Enable Do Not Disturb';
        if (this._dndEnabled)
            this._dndBtn.add_style_class_name('nomon-island-pill-quick-btn-active');
        else
            this._dndBtn.remove_style_class_name('nomon-island-pill-quick-btn-active');

        const nextVisible = nextAvailable && this._pillItemSet.has('dnd');
        this._dndBtn.visible = nextVisible;
        return prevVisible !== nextVisible;
    }

    updateKeepAwake({available = false, enabled = false} = {}) {
        if (!this._isAlive() || isObjectDisposed(this._keepAwakeBadge))
            return false;

        const nextActive = Boolean(available && enabled);
        const changed = this._keepAwakeActive !== nextActive || this._keepAwakeBadge.visible !== nextActive;
        this._keepAwakeActive = nextActive;
        this._keepAwakeBadge.visible = nextActive;
        this._keepAwakeBadge.accessible_name = nextActive ? 'Keep Awake active' : 'Keep Awake inactive';
        return changed;
    }

    updateWifi({
        available = false,
        enabled = false,
        connected = false,
        activeSsid = '',
        strength = 0,
        iconName = null,
    } = {}) {
        if (!this._isAlive() || isObjectDisposed(this._wifiBtn))
            return false;

        const nextAvailable = Boolean(available);
        const nextEnabled = Boolean(nextAvailable && enabled);
        const nextConnected = Boolean(nextEnabled && connected);
        const prevVisible = this._wifiBtn.visible;

        this._wifiAvailable = nextAvailable;
        this._wifiEnabled = nextEnabled;
        this._wifiConnected = nextConnected;

        const resolvedIcon = iconName || resolveWifiStatusIcon({
            available: nextAvailable,
            enabled: nextEnabled,
            connected: nextConnected,
            strength,
        });
        if (!isObjectDisposed(this._wifiIcon))
            this._wifiIcon.icon_name = resolvedIcon;

        let accessibleName = 'Open Wi-Fi controls (off)';
        if (nextEnabled) {
            if (nextConnected && activeSsid)
                accessibleName = `Open Wi-Fi controls (connected to ${activeSsid})`;
            else if (nextConnected)
                accessibleName = 'Open Wi-Fi controls (connected)';
            else
                accessibleName = 'Open Wi-Fi controls (disconnected)';
        }
        this._wifiBtn.accessible_name = accessibleName;
        this._wifiBtn.reactive = nextAvailable;
        this._wifiBtn.can_focus = nextAvailable;

        if (nextConnected)
            this._wifiBtn.add_style_class_name('nomon-island-pill-quick-btn-active');
        else
            this._wifiBtn.remove_style_class_name('nomon-island-pill-quick-btn-active');

        if (!nextEnabled)
            this._wifiBtn.add_style_class_name('nomon-island-pill-quick-btn-muted');
        else
            this._wifiBtn.remove_style_class_name('nomon-island-pill-quick-btn-muted');

        const nextVisible = nextAvailable && this._pillItemSet.has('wifi');
        this._wifiBtn.visible = nextVisible;
        return prevVisible !== nextVisible;
    }

    updateRecording(recState) {
        if (!this._isAlive())
            return false;
        return this._liveActivity.updateRecording(recState);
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

        if (!this._workspaceIndicator.setStyle(style))
            return false;

        this._syncWorkspaceBadgeStyleClass();
        return this._isWorkspaceVisible();
    }

    updateWorkspace({activeIndex, displayIndex, count}) {
        if (!this._isAlive())
            return false;

        const updateResult = this._workspaceIndicator.update({activeIndex, displayIndex, count});
        this._workspaceCount = updateResult.count;
        this._workspaceBtn.accessible_name = updateResult.count > 0
            ? `Workspace ${updateResult.displayIndex} of ${updateResult.count}, toggle Activities Overview`
            : `Workspace ${updateResult.displayIndex}, toggle Activities Overview`;
        this._syncWorkspaceBadgeStyleClass();
        const visibilityChanged = this._syncWorkspaceBadgeVisibility();
        return visibilityChanged || (this._isWorkspaceVisible() && updateResult.changed);
    }

    updateMedia({hasPlayer, playing, title}) {
        if (!this._isAlive())
            return false;

        this._mediaHasPlayer = Boolean(hasPlayer);
        this._mediaPlaying = Boolean(playing);

        const nextBoxVisible = this._mediaHasPlayer && this._pillItemSet.has('media');
        const boxChanged = this._mediaBox.visible !== nextBoxVisible;
        this._mediaBox.visible = nextBoxVisible;

        const dotChanged = this._activityDot.visible !== this._mediaHasPlayer;
        this._activityDot.visible = this._mediaHasPlayer;
        if (this._mediaPlaying)
            this._activityDot.remove_style_class_name('nomon-island-dot-paused');
        else
            this._activityDot.add_style_class_name('nomon-island-dot-paused');
        this._syncMediaBadgeIcon();
        const btStandaloneChanged = this._syncBluetoothBadgeVisibility();
        this._syncMediaAccentStyles();

        const nextTrackVisible = Boolean(this._mediaHasPlayer && this._mediaPlaying);
        const trackVisibleChanged = this._trackLabel.visible !== nextTrackVisible;
        this._trackLabel.visible = nextTrackVisible;

        const nextTitle = title || '';
        const trackTextChanged = this._mediaTrackText !== nextTitle;
        if (trackTextChanged) {
            this._mediaTrackText = nextTitle;
            this._trackLabel.text = nextTitle;
        }

        if (nextBoxVisible && this._mediaPlaying)
            this._startMediaAmbient();
        else
            this._stopMediaAmbient();

        const mediaChanged =
            boxChanged ||
            dotChanged ||
            trackVisibleChanged ||
            (nextTrackVisible && trackTextChanged);
        return this._pillItemSet.has('media') && (mediaChanged || btStandaloneChanged);
    }

    _startMediaAmbient() {
        if (!this._isAlive() || this._mediaAmbientRunning)
            return;
        if (isObjectDisposed(this._mediaBox) || this._mediaBox.mapped === false)
            return;
        if (isObjectDisposed(this._mediaAmbientA) || isObjectDisposed(this._mediaAmbientB))
            return;

        this._mediaAmbientRunning = true;
        this._mediaAmbientA.visible = true;
        this._mediaAmbientB.visible = true;
        this._mediaAmbientA.remove_all_transitions();
        this._mediaAmbientB.remove_all_transitions();

        const animationsEnabled = St.Settings?.get?.()?.enable_animations !== false;
        if (!animationsEnabled) {
            this._mediaAmbientA.opacity = MEDIA_AMBIENT_A_OPACITY;
            this._mediaAmbientB.opacity = MEDIA_AMBIENT_B_OPACITY;
            return;
        }

        // Run a single finite fade-in to static ambient tint layers and stop all
        // transitions on completion so background playback never keeps the GPU awake.
        const fadeIn = (actor, targetOpacity) => {
            if (!this._mediaAmbientRunning || !this._isAlive() || isObjectDisposed(actor))
                return;
            actor.remove_all_transitions();
            actor.opacity = 0;
            actor.ease({
                opacity: targetOpacity,
                duration: MEDIA_AMBIENT_FADE_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!isObjectDisposed(actor))
                        actor.remove_all_transitions();
                },
            });
        };

        fadeIn(this._mediaAmbientA, MEDIA_AMBIENT_A_OPACITY);
        fadeIn(this._mediaAmbientB, MEDIA_AMBIENT_B_OPACITY);
    }

    _stopMediaAmbient() {
        this._mediaAmbientRunning = false;
        for (const layer of [this._mediaAmbientA, this._mediaAmbientB]) {
            if (!layer || isObjectDisposed(layer))
                continue;
            try { layer.remove_all_transitions(); } catch { /* already gone */ }
            layer.opacity = 0;
            layer.visible = false;
        }
    }
}
