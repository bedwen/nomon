/**
 * extensions/island/ui/focusControlsView.js
 *
 * Single responsibility: sleek companion Focus control bar inside ExpandedView.
 * Hidden completely (0px height) when focus@nomon.local / org.nomon.Focus is
 * unavailable, mirroring InsetControlsView.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {formatTimeRemaining, getPhaseLabel} from '../lib/shared/focusTimerLogic.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {shouldShowFocusCard} from '../logic/expandedSectionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_BAR_HEIGHT = 36;

export class FocusControlsView {
    constructor(tracker, {
        onToggleFocus,
        onSkipFocus,
        onExtendFocus,
        onOpenFocusApp,
    } = {}) {
        this._tracker = tracker;
        this._destroyed = false;
        this._available = false;
        this._status = 'idle';
        this._sectionEnabled = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-focus-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._toggleContent = new St.BoxLayout({
            style_class: 'nomon-island-focus-btn-content',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._toggleIcon = new St.Icon({
            style_class: 'nomon-island-focus-icon',
            icon_name: 'media-playback-start-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._toggleLabel = new St.Label({
            style_class: 'nomon-island-focus-label',
            text: 'Focus 25:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._toggleContent.add_child(this._toggleIcon);
        this._toggleContent.add_child(this._toggleLabel);

        this._toggleBtn = new St.Button({
            style_class: 'nomon-island-chip nomon-island-focus-btn',
            accessible_name: 'Start or pause focus timer',
            child: this._toggleContent,
            x_expand: true,
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(this._toggleBtn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(this._toggleBtn))
                return;
            onToggleFocus?.();
        });
        this.actor.add_child(this._toggleBtn);

        this._extendBtn = new St.Button({
            style_class: 'nomon-island-focus-extend-btn',
            accessible_name: 'Extend focus session by 5 minutes',
            label: '+5m',
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._tracker.connect(this._extendBtn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(this._extendBtn))
                return;
            onExtendFocus?.(300);
        });
        this.actor.add_child(this._extendBtn);

        this._skipBtn = new St.Button({
            style_class: 'nomon-island-focus-icon-btn',
            accessible_name: 'Skip focus phase',
            child: new St.Icon({
                style_class: 'nomon-island-focus-icon',
                icon_name: 'media-skip-forward-symbolic',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._tracker.connect(this._skipBtn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(this._skipBtn))
                return;
            onSkipFocus?.();
        });
        this.actor.add_child(this._skipBtn);

        this._openAppBtn = new St.Button({
            style_class: 'nomon-island-focus-icon-btn',
            accessible_name: 'Open Nomon Focus app',
            child: new St.Icon({
                style_class: 'nomon-island-focus-icon',
                icon_name: 'preferences-system-time-symbolic',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(this._openAppBtn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(this._openAppBtn))
                return;
            onOpenFocusApp?.();
        });
        this.actor.add_child(this._openAppBtn);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _syncVisibility() {
        const nextVisible = shouldShowFocusCard({
            available: this._available,
            status: this._status,
            pinned: this._sectionEnabled,
        });
        const changed = this.actor.visible !== nextVisible;
        this.actor.visible = nextVisible;
        return changed;
    }

    setSectionEnabled(enabled) {
        if (!this._isAlive())
            return false;

        this._sectionEnabled = Boolean(enabled);
        return this._syncVisibility();
    }

    updateState({
        available = false,
        status = 'idle',
        phase = 'focus',
        remainingSec = 0,
    } = {}) {
        if (!this._isAlive())
            return false;

        const isAvailable = Boolean(available);
        this._available = isAvailable;
        this._status = status;
        const visibilityChanged = this._syncVisibility();

        if (!isAvailable)
            return visibilityChanged;

        const isRunning = status === 'running';
        const isActive = status === 'running' || status === 'paused';

        if (!isObjectDisposed(this._toggleIcon)) {
            this._toggleIcon.icon_name = isRunning
                ? 'media-playback-pause-symbolic'
                : 'media-playback-start-symbolic';
        }
        if (!isObjectDisposed(this._toggleLabel)) {
            const label = getPhaseLabel(phase);
            this._toggleLabel.text = `${label} · ${formatTimeRemaining(remainingSec)}`;
        }
        if (!isObjectDisposed(this._toggleBtn)) {
            this._toggleBtn.accessible_name = isRunning
                ? 'Pause focus timer'
                : 'Start focus timer';
            if (isRunning)
                this._toggleBtn.add_style_class_name('nomon-island-focus-btn-active');
            else
                this._toggleBtn.remove_style_class_name('nomon-island-focus-btn-active');
        }
        if (!isObjectDisposed(this._extendBtn))
            this._extendBtn.visible = isActive;
        if (!isObjectDisposed(this._skipBtn))
            this._skipBtn.visible = isActive;

        return visibilityChanged;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, FALLBACK_BAR_HEIGHT, {forWidth});
    }
}
