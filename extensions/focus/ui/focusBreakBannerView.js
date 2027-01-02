/**
 * extensions/focus/ui/focusBreakBannerView.js
 *
 * Non-focus-stealing persistent compact break banner positioned cleanly below
 * the top bar (`affectsStruts: false`). Never acquires a modal grab or steals
 * keyboard focus from active windows.
 *
 * Strictly animates GPU-composited properties only (`opacity`, `translation_y`,
 * `scale_x`, `scale_y`) and guarantees full cleanup via `ResourceTracker`.
 */

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    applyActorA11y,
    formatAccessibleParts,
    setActorAccessibleName,
} from '../lib/shared/a11yHelpers.js';
import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {getStageScaleFactor, resolveMonitorScaleFactor} from '../lib/shared/popupModal.js';
import {formatBreakPrompt} from '../logic/focusBreakAlertLogic.js';

const FALLBACK_BANNER_WIDTH = 420;
const FALLBACK_BANNER_HEIGHT = 44;
const BANNER_TOP_OFFSET_PX = 48;
const ENTER_SLIDE_Y_PX = -10;
const EDGE_MARGIN_PX = 12;

export class FocusBreakBannerView {
    constructor(tracker, settings, {
        onStartBreak = null,
        onSnooze = null,
        onDismiss = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onStartBreak = onStartBreak;
        this._onSnooze = onSnooze;
        this._onDismiss = onDismiss;

        this._destroyed = false;
        this._visible = false;
        this._transitionSeq = 0;
        this._lastBreakPhase = 'short_break';
        this._lastTimerState = null;
        this._topMargin = this._readTopMargin();
        this._renderedTitle = null;
        this._renderedCountdownText = null;
        this._renderedStartLabel = null;
        this._renderedStartAccessibleName = null;

        this._buildUi();

        Main.layoutManager.addChrome(this._container, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        this._tracker.connect(this._settings, 'changed::top-margin', () => {
            this._topMargin = this._readTopMargin();
            if (this._visible)
                this._syncPosition();
        });
        if (Main.layoutManager) {
            this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
                if (this._visible)
                    this._syncPosition();
            });
        }
        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            if (themeContext) {
                this._tracker.connect(themeContext, 'notify::scale-factor', () => {
                    if (this._visible)
                        this._syncPosition();
                });
            }
        } catch {
            // Headless safety
        }

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            this._visible = false;
            this._transitionSeq += 1;
            if (!isObjectDisposed(this._container)) {
                this._container.remove_all_transitions();
                this._container.opacity = 0;
                this._container.translation_y = 0;
                this._container.scale_x = 1.0;
                this._container.scale_y = 1.0;
                try {
                    Main.layoutManager.removeChrome(this._container);
                } catch {
                    // Already removed
                }
                this._container.destroy();
            }
            this._onStartBreak = null;
            this._onSnooze = null;
            this._onDismiss = null;
        });
    }

    _buildUi() {
        this._container = new St.BoxLayout({
            style_class: 'nomon-focus-break-banner',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            can_focus: false,
            visible: false,
            opacity: 0,
        });
        applyActorA11y(this._container, {
            role: Atk.Role.ALERT,
            name: 'Nomon Focus Break Banner',
        });
        this._container.set_pivot_point(0.5, 0.0);

        const infoBox = new St.BoxLayout({
            style_class: 'nomon-focus-break-banner-info',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const dot = new St.Widget({
            style_class: 'nomon-focus-dot nomon-focus-dot-break',
            y_align: Clutter.ActorAlign.CENTER,
        });
        infoBox.add_child(dot);

        this._titleLabel = new St.Label({
            style_class: 'nomon-focus-break-banner-title',
            text: 'Short Break',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        infoBox.add_child(this._titleLabel);

        this._timeLabel = new St.Label({
            style_class: 'nomon-focus-break-banner-time',
            text: '05:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._timeLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        infoBox.add_child(this._timeLabel);

        this._container.add_child(infoBox);

        const actionsBox = new St.BoxLayout({
            style_class: 'nomon-focus-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._startBtn = new St.Button({
            style_class: 'nomon-focus-break-banner-primary-btn',
            label: 'Start Break',
            accessible_name: 'Start Break',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        applyActorA11y(this._startBtn, {
            role: Atk.Role.PUSH_BUTTON,
            name: 'Start Break',
            canFocus: true,
        });
        this._tracker.connect(this._startBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onStartBreak?.();
        });
        actionsBox.add_child(this._startBtn);

        const snoozeBtn = new St.Button({
            style_class: 'nomon-focus-break-banner-btn',
            label: 'Snooze 5 min',
            accessible_name: 'Snooze break for 5 minutes',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        applyActorA11y(snoozeBtn, {
            role: Atk.Role.PUSH_BUTTON,
            name: 'Snooze break for 5 minutes',
            canFocus: true,
        });
        this._tracker.connect(snoozeBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onSnooze?.();
        });
        actionsBox.add_child(snoozeBtn);

        const dismissBtn = new St.Button({
            style_class: 'nomon-focus-break-banner-btn',
            label: 'Dismiss',
            accessible_name: 'Dismiss break banner',
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        applyActorA11y(dismissBtn, {
            role: Atk.Role.PUSH_BUTTON,
            name: 'Dismiss break banner',
            canFocus: true,
        });
        this._tracker.connect(dismissBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onDismiss?.();
        });
        actionsBox.add_child(dismissBtn);

        this._container.add_child(actionsBox);
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return false;
        }
    }

    _getScaleFactor() {
        try {
            return resolveMonitorScaleFactor({
                monitor: Main.layoutManager?.primaryMonitor ?? null,
                stageScaleFactor: getStageScaleFactor(St, globalThis.global?.stage ?? null),
            });
        } catch {
            return 1;
        }
    }

    _readTopMargin() {
        try {
            return Math.max(0, this._settings?.get_int('top-margin') ?? 6);
        } catch {
            return 6;
        }
    }

    _syncContent() {
        if (this._destroyed || isObjectDisposed(this._container))
            return false;

        const prompt = formatBreakPrompt({
            breakPhase: this._lastBreakPhase,
            remainingSec: this._lastTimerState?.remainingSec ?? 300,
            timerStatus: this._lastTimerState?.status ?? 'idle',
        });

        let layoutChanged = false;

        if (prompt.title !== this._renderedTitle) {
            this._titleLabel.text = prompt.title;
            this._renderedTitle = prompt.title;
            setActorAccessibleName(
                this._container,
                formatAccessibleParts(['Nomon Focus Break Banner', prompt.title])
            );
            layoutChanged = true;
        }

        if (prompt.countdownText !== this._renderedCountdownText) {
            const prevLen = this._renderedCountdownText?.length ?? 0;
            this._timeLabel.text = prompt.countdownText;
            this._renderedCountdownText = prompt.countdownText;
            if (prompt.countdownText.length !== prevLen)
                layoutChanged = true;
        }

        if (prompt.startLabel !== this._renderedStartLabel) {
            this._startBtn.label = prompt.startLabel;
            this._renderedStartLabel = prompt.startLabel;
            layoutChanged = true;
        }

        if (prompt.startLabel !== this._renderedStartAccessibleName) {
            setActorAccessibleName(this._startBtn, prompt.startLabel);
            this._renderedStartAccessibleName = prompt.startLabel;
        }

        return layoutChanged;
    }

    _syncPosition() {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        const monitor = Main.layoutManager?.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = this._getScaleFactor();
        let width = Math.round(FALLBACK_BANNER_WIDTH * scaleFactor);
        let height = Math.round(FALLBACK_BANNER_HEIGHT * scaleFactor);
        try {
            const [, mw] = this._container.get_preferred_width(-1);
            const [, mh] = this._container.get_preferred_height(-1);
            if (Number.isFinite(mw) && mw > 0)
                width = Math.ceil(mw);
            if (Number.isFinite(mh) && mh > 0)
                height = Math.ceil(mh);
        } catch {
            // Fallback dimensions before mapping
        }

        const edgeMargin = Math.round(EDGE_MARGIN_PX * scaleFactor);
        const panelHeight = Main.panel?.visible ? Math.round(Main.panel.height || 0) : 0;
        const offsetY = Math.round((this._topMargin + BANNER_TOP_OFFSET_PX) * scaleFactor);

        const minX = monitor.x + edgeMargin;
        const maxX = Math.max(minX, monitor.x + monitor.width - width - edgeMargin);
        const x = Math.min(maxX, Math.max(minX, monitor.x + Math.round((monitor.width - width) / 2)));

        const minY = monitor.y + panelHeight + edgeMargin;
        const maxY = Math.max(minY, monitor.y + monitor.height - height - edgeMargin);
        const y = Math.min(maxY, Math.max(minY, monitor.y + panelHeight + offsetY));

        this._container.set_position(x, y);
    }

    show({breakPhase = 'short_break', timerState = null} = {}) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        this._lastBreakPhase = breakPhase;
        this._lastTimerState = timerState;
        const layoutChanged = this._syncContent();

        if (this._visible) {
            if (layoutChanged)
                this._syncPosition();
            return;
        }

        this._visible = true;
        const seq = ++this._transitionSeq;
        this._container.remove_all_transitions();
        this._container.visible = true;
        this._syncPosition();

        if (!this._animationsEnabled()) {
            this._container.opacity = 255;
            this._container.translation_y = 0;
            this._container.scale_x = 1.0;
            this._container.scale_y = 1.0;
            return;
        }

        this._container.opacity = 0;
        this._container.translation_y = Math.round(ENTER_SLIDE_Y_PX * this._getScaleFactor());
        this._container.scale_x = 0.96;
        this._container.scale_y = 0.96;

        this._container.ease({
            opacity: 255,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: NOMON_MOTION.transitionMs,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                if (seq === this._transitionSeq && !this._destroyed && this._visible && !isObjectDisposed(this._container)) {
                    this._container.opacity = 255;
                    this._container.translation_y = 0;
                    this._container.scale_x = 1.0;
                    this._container.scale_y = 1.0;
                }
            },
        });
    }

    update({breakPhase, timerState} = {}) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;
        if (breakPhase)
            this._lastBreakPhase = breakPhase;
        if (timerState)
            this._lastTimerState = timerState;
        if (this._visible) {
            if (this._syncContent())
                this._syncPosition();
        }
    }

    hide({immediate = false} = {}) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;
        if (!this._visible && !this._container.visible)
            return;

        const wasVisible = this._visible || this._container.visible;
        this._visible = false;
        const seq = ++this._transitionSeq;
        this._container.remove_all_transitions();

        if (!wasVisible || immediate || !this._animationsEnabled()) {
            this._container.opacity = 0;
            this._container.visible = false;
            this._container.translation_y = 0;
            this._container.scale_x = 1.0;
            this._container.scale_y = 1.0;
            return;
        }

        this._container.ease({
            opacity: 0,
            translation_y: Math.round(ENTER_SLIDE_Y_PX * this._getScaleFactor()),
            scale_x: 0.96,
            scale_y: 0.96,
            duration: NOMON_MOTION.stateMs,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                if (seq === this._transitionSeq && !this._destroyed && !this._visible && !isObjectDisposed(this._container)) {
                    this._container.opacity = 0;
                    this._container.visible = false;
                    this._container.translation_y = 0;
                    this._container.scale_x = 1.0;
                    this._container.scale_y = 1.0;
                }
            },
        });
    }
}
