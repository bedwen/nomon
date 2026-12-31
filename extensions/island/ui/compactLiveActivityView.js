/**
 * ui/compactLiveActivityView.js
 *
 * Single responsibility: render and update the live activity pills (active
 * screen recording badge and optional integrated Focus countdown pill) inside
 * CompactView, keeping CompactView focused on reorderable info/quick modules.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {formatTimeRemaining} from '../lib/shared/focusTimerLogic.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    formatActivityProgressPercent,
    isActivityIndeterminate,
} from '../logic/liveActivityLogic.js';
import {isActorAlive} from './viewUtils.js';

const FOCUS_INTEGRATED_EXTRA_WIDTH = 66;
const ACTIVITY_BASE_EXTRA_WIDTH = 122;
const ACTIVITY_DONE_PULSE_MS = 220;

export class CompactLiveActivityView {
    constructor(tracker, {onStopRecording, onFocusToggle} = {}) {
        this._recVisible = false;
        this._recTextLength = 0;
        this._focusVisible = false;
        this._focusTextLength = 0;
        this._activityVisible = false;
        this._activityId = null;
        this._activityStatus = null;
        this._activityTextLength = 0;
        this._activityPctLength = 0;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-live-activity',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._stopActivityTransitions();
        });
        tracker.addCleanup(() => {
            this._stopActivityTransitions();
        });

        // Live screen recording pill (always kept accessible outside clickActor)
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

        // Optional integrated Focus countdown pill (shown only in integrated mode when active)
        const focusBox = new St.BoxLayout({
            style_class: 'nomon-island-focus-pill-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusDot = new St.Widget({
            style_class: 'nomon-island-focus-pill-dot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusLabel = new St.Label({
            style_class: 'nomon-island-focus-pill-label',
            text: '25:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        focusBox.add_child(this._focusDot);
        focusBox.add_child(this._focusLabel);
        this._focusBtn = new St.Button({
            style_class: 'nomon-island-focus-pill-btn',
            accessible_name: 'Toggle focus timer',
            child: focusBox,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._focusBtn, 'clicked', () => onFocusToggle?.());
        this.actor.add_child(this._focusBtn);

        // Local Live Activity progress capsule (e.g. file conversions, compression, archiving)
        this._activityBox = new St.BoxLayout({
            style_class: 'nomon-island-activity-pill',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._activityBox.set_pivot_point(0.5, 0.5);

        this._activityIcon = new St.Icon({
            style_class: 'nomon-island-activity-icon',
            icon_name: 'system-run-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._activityLabel = new St.Label({
            style_class: 'nomon-island-activity-label',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._activityLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._activityTrack = new St.Widget({
            style_class: 'nomon-island-activity-track',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._activityFill = new St.Widget({
            style_class: 'nomon-island-activity-fill',
            x_expand: true,
            y_expand: true,
            scale_x: 0,
        });
        this._activityFill.set_pivot_point(0, 0.5);
        this._activityTrack.add_child(this._activityFill);

        this._activityPctLabel = new St.Label({
            style_class: 'nomon-island-activity-pct',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._activityPctLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        this._activityBox.add_child(this._activityIcon);
        this._activityBox.add_child(this._activityLabel);
        this._activityBox.add_child(this._activityTrack);
        this._activityBox.add_child(this._activityPctLabel);
        this.actor.add_child(this._activityBox);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _stopActivityTransitions() {
        for (const actor of [this._activityBox, this._activityFill]) {
            if (!actor || isObjectDisposed(actor))
                continue;
            try {
                actor.remove_all_transitions?.();
            } catch {
                // Actor already disposed
            }
        }
    }

    _triggerDonePulse() {
        if (!this._isAlive() || isObjectDisposed(this._activityBox))
            return;
        const animationsEnabled = St.Settings?.get?.()?.enable_animations !== false;
        this._activityBox.remove_all_transitions?.();
        this._activityBox.set_scale?.(1, 1);
        this._activityBox.opacity = 255;
        if (!animationsEnabled)
            return;

        // Subtle GPU-composited scale/opacity pulse (never eases x/y/width/height).
        this._activityBox.ease?.({
            scale_x: 1.06,
            scale_y: 1.06,
            opacity: 235,
            duration: Math.round(ACTIVITY_DONE_PULSE_MS / 2),
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isAlive() || isObjectDisposed(this._activityBox))
                    return;
                this._activityBox.ease?.({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    opacity: 255,
                    duration: ACTIVITY_DONE_PULSE_MS,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                });
            },
        });
    }

    get focusButton() {
        return this._focusBtn;
    }

    get recButton() {
        return this._recBtn;
    }

    getExtraWidth() {
        return (
            (this._focusVisible ? FOCUS_INTEGRATED_EXTRA_WIDTH : 0) +
            (this._activityVisible ? ACTIVITY_BASE_EXTRA_WIDTH : 0)
        );
    }

    get hasVisibleContent() {
        return this._recVisible || this._focusVisible || this._activityVisible;
    }

    _syncContainerVisibility() {
        if (!this._isAlive())
            return;
        this.actor.visible = this.hasVisibleContent;
    }

    updateActivity(activity) {
        if (!this._isAlive() || isObjectDisposed(this._activityBox))
            return false;

        const nextVisible = Boolean(activity && typeof activity === 'object' && activity.label);
        const visChanged = this._activityVisible !== nextVisible;
        this._activityVisible = nextVisible;
        this._activityBox.visible = nextVisible;
        this._syncContainerVisibility();

        if (!nextVisible) {
            this._activityId = null;
            this._activityStatus = null;
            this._activityTextLength = 0;
            this._activityPctLength = 0;
            this._stopActivityTransitions();
            if (!isObjectDisposed(this._activityBox)) {
                this._activityBox.set_scale?.(1, 1);
                this._activityBox.opacity = 255;
            }
            return visChanged;
        }

        const label = String(activity.label || '');
        const pctText = formatActivityProgressPercent(activity.progress);
        const indeterminate = isActivityIndeterminate(activity);
        const status = activity.status || 'active';
        const justCompleted = status === 'done' &&
            (this._activityId !== activity.id || this._activityStatus !== 'done');

        const lenChanged =
            label.length !== this._activityTextLength ||
            pctText.length !== this._activityPctLength;

        this._activityId = activity.id ?? null;
        this._activityStatus = status;
        this._activityTextLength = label.length;
        this._activityPctLength = pctText.length;

        this._activityIcon.icon_name = activity.iconName || 'system-run-symbolic';
        this._activityLabel.text = label;
        this._activityBox.accessible_name = pctText ? `${label} ${pctText}` : label;

        if (status === 'done')
            this._activityBox.add_style_class_name('nomon-island-activity-pill-done');
        else
            this._activityBox.remove_style_class_name('nomon-island-activity-pill-done');

        if (status === 'error')
            this._activityBox.add_style_class_name('nomon-island-activity-pill-error');
        else
            this._activityBox.remove_style_class_name('nomon-island-activity-pill-error');

        if (indeterminate) {
            this._activityTrack.add_style_class_name('nomon-island-activity-indeterminate');
            this._activityPctLabel.visible = false;
            this._activityFill.remove_all_transitions?.();
            this._activityFill.scale_x = 0.45;
            this._activityFill.opacity = 215;
        } else {
            this._activityTrack.remove_style_class_name('nomon-island-activity-indeterminate');
            this._activityPctLabel.text = pctText;
            this._activityPctLabel.visible = pctText.length > 0;
            const targetScale = Math.max(0, Math.min(1, Number(activity.progress) || 0));
            const animationsEnabled = St.Settings?.get?.()?.enable_animations !== false;
            this._activityFill.remove_all_transitions?.();
            this._activityFill.opacity = 255;
            if (animationsEnabled && !visChanged) {
                this._activityFill.ease?.({
                    scale_x: targetScale,
                    duration: 140,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                this._activityFill.scale_x = targetScale;
            }
        }

        if (justCompleted)
            this._triggerDonePulse();

        return visChanged || lenChanged;
    }

    updateFocus({
        available = false,
        displayMode = 'companion',
        status = 'idle',
        phase = 'focus',
        remainingSec = 0,
    } = {}) {
        if (!this._isAlive() || isObjectDisposed(this._focusBtn))
            return false;

        const nextVisible = Boolean(
            available &&
            displayMode === 'integrated' &&
            (status === 'running' || status === 'paused')
        );
        const visChanged = this._focusVisible !== nextVisible;
        this._focusVisible = nextVisible;
        this._focusBtn.visible = nextVisible;
        this._syncContainerVisibility();

        if (!nextVisible)
            return visChanged;

        const text = formatTimeRemaining(remainingSec);
        const lenChanged = text.length !== this._focusTextLength;
        this._focusTextLength = text.length;
        this._focusLabel.text = text;

        if (status === 'paused')
            this._focusBtn.add_style_class_name('nomon-island-focus-pill-paused');
        else
            this._focusBtn.remove_style_class_name('nomon-island-focus-pill-paused');

        if (phase !== 'focus')
            this._focusDot.add_style_class_name('nomon-island-focus-pill-dot-break');
        else
            this._focusDot.remove_style_class_name('nomon-island-focus-pill-dot-break');

        return visChanged || lenChanged;
    }

    updateRecording({recording, elapsedText}) {
        if (!this._isAlive() || isObjectDisposed(this._recBtn))
            return false;

        const nextVisible = Boolean(recording);
        const nextText = nextVisible ? (elapsedText ?? '') : '';
        const changed =
            this._recVisible !== nextVisible ||
            this._recTextLength !== nextText.length;

        this._recVisible = nextVisible;
        this._recTextLength = nextText.length;
        this._recBtn.visible = nextVisible;
        this._syncContainerVisibility();
        if (nextVisible)
            this._recLabel.text = nextText;
        return changed;
    }
}
