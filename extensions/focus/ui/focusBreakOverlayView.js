/**
 * extensions/focus/ui/focusBreakOverlayView.js
 *
 * Full-screen break overlay across all monitors using pure Clutter/St actors:
 * - Primary monitor: soft dimmed backdrop with centered interactive break card
 *   (countdown, Start Break, Snooze 5 min, Skip Break, Escape to dismiss).
 * - Secondary monitors: subtle dimmed backdrop.
 *
 * Strictly uses `affectsStruts: false`, GPU-composited animations only
 * (`opacity`, `scale_x`, `scale_y`), and full `ResourceTracker` cleanup.
 */

import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {formatBreakPrompt} from '../logic/focusBreakAlertLogic.js';

export class FocusBreakOverlayView {
    constructor(tracker, {
        onStartBreak = null,
        onSnooze = null,
        onSkipBreak = null,
        onDismiss = null,
    } = {}) {
        this._tracker = tracker;
        this._onStartBreak = onStartBreak;
        this._onSnooze = onSnooze;
        this._onSkipBreak = onSkipBreak;
        this._onDismiss = onDismiss;

        this._destroyed = false;
        this._visible = false;
        this._activeScope = null;
        this._monitorActors = [];
        this._modalGrab = null;
        this._previousKeyFocus = null;
        this._lastBreakPhase = 'short_break';
        this._lastTimerState = null;

        this._titleLabel = null;
        this._subtitleLabel = null;
        this._countdownLabel = null;
        this._startBtn = null;
        this._card = null;
        this._renderedTitle = null;
        this._renderedSubtitle = null;
        this._renderedCountdownText = null;
        this._renderedStartLabel = null;
        this._renderedStartAccessibleName = null;

        if (Main.layoutManager) {
            this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
                if (this._visible && !this._destroyed)
                    this._rebuildActors();
            });
        }

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            this.hide();
            this._onStartBreak = null;
            this._onSnooze = null;
            this._onSkipBreak = null;
            this._onDismiss = null;
        });
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return false;
        }
    }

    show({breakPhase = 'short_break', timerState = null} = {}) {
        if (this._destroyed)
            return;

        this._lastBreakPhase = breakPhase;
        this._lastTimerState = timerState;

        if (this._visible) {
            this._syncContent();
            return;
        }

        this._visible = true;
        this._rebuildActors();
    }

    update({breakPhase, timerState} = {}) {
        if (this._destroyed)
            return;
        if (breakPhase)
            this._lastBreakPhase = breakPhase;
        if (timerState)
            this._lastTimerState = timerState;
        if (this._visible)
            this._syncContent();
    }

    hide() {
        if (
            !this._visible &&
            !this._modalGrab &&
            !this._previousKeyFocus &&
            this._monitorActors.length === 0 &&
            !this._activeScope
        ) {
            return;
        }

        this._visible = false;
        this._releaseModalAndFocus();
        this._destroyActors();
    }

    _rebuildActors() {
        this._releaseModalAndFocus();
        this._destroyActors();

        if (this._destroyed || !this._visible || !Main.layoutManager)
            return;

        const monitors = Main.layoutManager.monitors ?? [];
        if (monitors.length === 0)
            return;

        const primaryIndex = Main.layoutManager.primaryIndex ?? 0;
        this._activeScope = this._tracker.createScope();

        let primaryBackdrop = null;

        for (let i = 0; i < monitors.length; i++) {
            const monitor = monitors[i];
            const isPrimary = i === primaryIndex;

            if (isPrimary) {
                const backdrop = new St.Bin({
                    style_class: 'nomon-focus-break-backdrop',
                    x: monitor.x,
                    y: monitor.y,
                    width: monitor.width,
                    height: monitor.height,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: true,
                    can_focus: true,
                    opacity: 0,
                });

                this._card = this._buildCard();
                backdrop.set_child(this._card);

                Main.layoutManager.addChrome(backdrop, {
                    affectsStruts: false,
                    trackFullscreen: false,
                });
                this._monitorActors.push(backdrop);
                primaryBackdrop = backdrop;
            } else {
                const dimmer = new St.Widget({
                    style_class: 'nomon-focus-break-backdrop-secondary',
                    x: monitor.x,
                    y: monitor.y,
                    width: monitor.width,
                    height: monitor.height,
                    reactive: false,
                    opacity: 0,
                });
                Main.layoutManager.addChrome(dimmer, {
                    affectsStruts: false,
                    trackFullscreen: false,
                });
                this._monitorActors.push(dimmer);
            }
        }

        this._syncContent();
        this._attachModalAndKeys(primaryBackdrop);
        this._animateIn();
    }

    _buildCard() {
        const card = new St.BoxLayout({
            style_class: 'nomon-focus-break-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        card.set_pivot_point(0.5, 0.5);

        this._titleLabel = new St.Label({
            style_class: 'nomon-focus-break-title',
            text: 'Short Break',
            x_align: Clutter.ActorAlign.CENTER,
        });
        card.add_child(this._titleLabel);

        this._subtitleLabel = new St.Label({
            style_class: 'nomon-focus-break-subtitle',
            text: 'Focus session complete. Step away and rest your eyes.',
            x_align: Clutter.ActorAlign.CENTER,
        });
        card.add_child(this._subtitleLabel);

        this._countdownLabel = new St.Label({
            style_class: 'nomon-focus-break-countdown',
            text: '05:00',
            x_align: Clutter.ActorAlign.CENTER,
        });
        card.add_child(this._countdownLabel);

        const actions = new St.BoxLayout({
            style_class: 'nomon-focus-break-actions',
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._startBtn = new St.Button({
            style_class: 'nomon-focus-break-primary-btn',
            label: 'Start Break',
            accessible_name: 'Start Break',
            reactive: true,
            can_focus: true,
        });
        this._activeScope.connect(this._startBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onStartBreak?.();
        });
        actions.add_child(this._startBtn);

        const snoozeBtn = new St.Button({
            style_class: 'nomon-focus-break-secondary-btn',
            label: 'Snooze 5 min',
            accessible_name: 'Snooze break for 5 minutes',
            reactive: true,
            can_focus: true,
        });
        this._activeScope.connect(snoozeBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onSnooze?.();
        });
        actions.add_child(snoozeBtn);

        const skipBtn = new St.Button({
            style_class: 'nomon-focus-break-secondary-btn',
            label: 'Skip Break',
            accessible_name: 'Skip Break',
            reactive: true,
            can_focus: true,
        });
        this._activeScope.connect(skipBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onSkipBreak?.();
        });
        actions.add_child(skipBtn);

        card.add_child(actions);

        const hintLabel = new St.Label({
            style_class: 'nomon-focus-break-hint',
            text: 'Press Escape to dismiss',
            x_align: Clutter.ActorAlign.CENTER,
        });
        card.add_child(hintLabel);

        return card;
    }

    _syncContent() {
        if (this._destroyed || isObjectDisposed(this._card))
            return;

        const prompt = formatBreakPrompt({
            breakPhase: this._lastBreakPhase,
            remainingSec: this._lastTimerState?.remainingSec ?? 300,
            timerStatus: this._lastTimerState?.status ?? 'idle',
        });

        if (!isObjectDisposed(this._titleLabel) && prompt.title !== this._renderedTitle) {
            this._titleLabel.text = prompt.title;
            this._renderedTitle = prompt.title;
        }
        if (!isObjectDisposed(this._subtitleLabel) && prompt.subtitle !== this._renderedSubtitle) {
            this._subtitleLabel.text = prompt.subtitle;
            this._renderedSubtitle = prompt.subtitle;
        }
        if (!isObjectDisposed(this._countdownLabel) && prompt.countdownText !== this._renderedCountdownText) {
            this._countdownLabel.text = prompt.countdownText;
            this._renderedCountdownText = prompt.countdownText;
        }
        if (!isObjectDisposed(this._startBtn)) {
            if (prompt.startLabel !== this._renderedStartLabel) {
                this._startBtn.label = prompt.startLabel;
                this._renderedStartLabel = prompt.startLabel;
            }
            if (prompt.startLabel !== this._renderedStartAccessibleName) {
                this._startBtn.accessible_name = prompt.startLabel;
                this._renderedStartAccessibleName = prompt.startLabel;
            }
        }
    }

    _attachModalAndKeys(primaryBackdrop) {
        if (!primaryBackdrop || isObjectDisposed(primaryBackdrop) || !this._activeScope)
            return;

        try {
            if (!isObjectDisposed(global.stage))
                this._previousKeyFocus = global.stage.get_key_focus?.() ?? null;
        } catch {
            this._previousKeyFocus = null;
        }

        let captureTarget = global.stage;
        if (typeof Main.pushModal === 'function') {
            try {
                this._modalGrab = Main.pushModal(primaryBackdrop, {
                    actionMode: Shell.ActionMode.POPUP,
                });
                captureTarget = primaryBackdrop;
            } catch {
                this._modalGrab = null;
                captureTarget = global.stage;
            }
        }

        if (captureTarget && !isObjectDisposed(captureTarget)) {
            this._activeScope.connect(captureTarget, 'captured-event', (_actor, event) => {
                if (this._destroyed || !this._visible)
                    return Clutter.EVENT_PROPAGATE;
                if (
                    event.type() === Clutter.EventType.KEY_PRESS &&
                    event.get_key_symbol() === Clutter.KEY_Escape
                ) {
                    this._onDismiss?.();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }

        try {
            if (!isObjectDisposed(this._startBtn))
                this._startBtn.grab_key_focus();
        } catch {
            // Focus grab unavailable
        }
    }

    _animateIn() {
        const animate = this._animationsEnabled();
        for (const actor of this._monitorActors) {
            if (isObjectDisposed(actor))
                continue;
            actor.remove_all_transitions();
            if (!animate) {
                actor.opacity = 255;
            } else {
                actor.opacity = 0;
                actor.ease({
                    opacity: 255,
                    duration: NOMON_MOTION.transitionMs,
                    mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                });
            }
        }

        if (!isObjectDisposed(this._card)) {
            this._card.remove_all_transitions();
            if (!animate) {
                this._card.scale_x = 1.0;
                this._card.scale_y = 1.0;
            } else {
                this._card.scale_x = 0.96;
                this._card.scale_y = 0.96;
                this._card.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: NOMON_MOTION.transitionMs,
                    mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                });
            }
        }
    }

    _releaseModalAndFocus() {
        if (this._modalGrab) {
            const grab = this._modalGrab;
            this._modalGrab = null;
            try {
                Main.popModal(grab);
            } catch {
                // Already popped
            }
        }

        if (this._previousKeyFocus) {
            const prev = this._previousKeyFocus;
            this._previousKeyFocus = null;
            try {
                if (!isObjectDisposed(prev) && typeof prev.grab_key_focus === 'function')
                    prev.grab_key_focus();
            } catch {
                // Previous actor no longer focusable
            }
        }
    }

    _destroyActors() {
        this._activeScope?.dispose();
        this._activeScope = null;

        for (const actor of this._monitorActors) {
            if (!isObjectDisposed(actor)) {
                actor.remove_all_transitions();
                try {
                    Main.layoutManager.removeChrome(actor);
                } catch {
                    // Already removed
                }
                actor.destroy();
            }
        }
        this._monitorActors.length = 0;
        this._titleLabel = null;
        this._subtitleLabel = null;
        this._countdownLabel = null;
        this._startBtn = null;
        this._card = null;
        this._renderedTitle = null;
        this._renderedSubtitle = null;
        this._renderedCountdownText = null;
        this._renderedStartLabel = null;
        this._renderedStartAccessibleName = null;
    }
}
