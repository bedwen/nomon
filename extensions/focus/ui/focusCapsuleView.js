/**
 * extensions/focus/ui/focusCapsuleView.js
 *
 * Floating obsidian Focus Island capsule complying with DESIGN.md.
 * - `companion` mode: sits alongside Nomon Island using GPU-only FLIP transforms.
 * - `integrated` mode: hides completely so Nomon Island renders inline.
 * - `standalone` fallback: centers cleanly below the top panel.
 *
 * Strictly animates only GPU-composited properties: translation_x,
 * translation_y, scale_x, scale_y, and opacity. Never animates x, y, width,
 * or height.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    formatTimeRemaining,
} from '../lib/shared/focusTimerLogic.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {getStageScaleFactor, resolveMonitorScaleFactor} from '../lib/shared/popupModal.js';
import {
    FOCUS_PRESENTATION_MODES,
    computeCapsulePosition,
    computeFlipOffset,
    resolveCapsulePresentation,
    resolveCompanionCapsuleHeight,
} from '../logic/focusGeometryLogic.js';

const FALLBACK_WIDTH = 128;
const FALLBACK_HEIGHT = 32;
const ENTER_SLIDE_PX = 10;

export class FocusCapsuleView {
    constructor(tracker, settings, {
        onToggle,
        onSkip,
        onExtend,
        onOpenApp,
        onToggleSound,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onToggle = onToggle;
        this._onSkip = onSkip;
        this._onExtend = onExtend;
        this._onOpenApp = onOpenApp;
        this._onToggleSound = onToggleSound;
        this._destroyed = false;
        this._visible = false;
        this._transitionSeq = 0;
        this._lastMode = FOCUS_PRESENTATION_MODES.STANDALONE;
        this._lastX = null;
        this._lastY = null;
        this._appliedHeight = -1;
        this._displayMode = this._settings.get_string('display-mode');
        this._topMargin = this._settings.get_int('top-margin');
        this._lastRenderedStatus = null;
        this._lastRenderedPhase = null;
        this._lastRenderedTimeLength = null;
        this._timerState = {
            status: FOCUS_STATUS.IDLE,
            phase: FOCUS_PHASES.FOCUS,
            remainingSec: 25 * 60,
            displayMode: FOCUS_PRESENTATION_MODES.COMPANION,
        };
        this._hostState = {
            islandActive: false,
            anchor: null,
        };
        this._inFullscreen = false;
        this._locked = false;

        this._buildUi();
        this._syncSoundButton();

        Main.layoutManager.addChrome(this._container, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        this._tracker.connect(this._settings, 'changed::display-mode', () => {
            this._displayMode = this._settings.get_string('display-mode');
            this._syncPresentation();
        });
        this._tracker.connect(this._settings, 'changed::top-margin', () => {
            this._topMargin = this._settings.get_int('top-margin');
            this._syncPosition(true);
        });
        this._tracker.connect(this._settings, 'changed::sound-enabled', () => this._syncSoundButton());
        if (Main.layoutManager)
            this._tracker.connect(Main.layoutManager, 'monitors-changed', () => this._syncPosition(true));
        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            if (themeContext)
                this._tracker.connect(themeContext, 'notify::scale-factor', () => this._syncPosition(true));
        } catch {
            // Headless safety
        }

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            if (!isObjectDisposed(this._container)) {
                this._container.remove_all_transitions();
                this._container.translation_x = 0;
                this._container.translation_y = 0;
                this._container.scale_x = 1.0;
                this._container.scale_y = 1.0;
                this._container.opacity = 255;
                try {
                    Main.layoutManager.removeChrome(this._container);
                } catch {
                    // Already removed
                }
                this._container.destroy();
            }
            this._onToggle = null;
            this._onSkip = null;
            this._onExtend = null;
            this._onOpenApp = null;
            this._onToggleSound = null;
        });
    }

    _buildUi() {
        this._container = new St.BoxLayout({
            style_class: 'nomon-focus-capsule',
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            visible: false,
            opacity: 0,
        });
        this._container.set_pivot_point(0.5, 0.5);

        const openContent = new St.BoxLayout({
            style_class: 'nomon-focus-open-content',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._dot = new St.Widget({
            style_class: 'nomon-focus-dot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        openContent.add_child(this._dot);

        this._timeLabel = new St.Label({
            style_class: 'nomon-focus-time',
            text: '25:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._timeLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        openContent.add_child(this._timeLabel);

        this._openBtn = new St.Button({
            style_class: 'nomon-focus-open-btn',
            accessible_name: 'Open Nomon Focus',
            child: openContent,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._openBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onOpenApp?.();
        });
        this._container.add_child(this._openBtn);

        const actionsBox = new St.BoxLayout({
            style_class: 'nomon-focus-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._toggleIcon = new St.Icon({
            style_class: 'nomon-focus-icon',
            icon_name: 'media-playback-pause-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._toggleBtn = new St.Button({
            style_class: 'nomon-focus-icon-btn',
            accessible_name: 'Pause focus timer',
            child: this._toggleIcon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._toggleBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onToggle?.();
        });
        actionsBox.add_child(this._toggleBtn);

        this._extendBtn = new St.Button({
            style_class: 'nomon-focus-extend-btn',
            accessible_name: 'Extend session by 5 minutes',
            label: '+5m',
            reactive: true,
            can_focus: true,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._extendBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onExtend?.(300);
        });
        actionsBox.add_child(this._extendBtn);

        this._skipBtn = new St.Button({
            style_class: 'nomon-focus-icon-btn',
            accessible_name: 'Skip current phase',
            child: new St.Icon({
                style_class: 'nomon-focus-icon',
                icon_name: 'media-skip-forward-symbolic',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._skipBtn, 'clicked', () => {
            if (!this._destroyed)
                this._onSkip?.();
        });
        actionsBox.add_child(this._skipBtn);

        this._soundIcon = new St.Icon({
            style_class: 'nomon-focus-icon',
            icon_name: 'audio-volume-muted-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._soundBtn = new St.Button({
            style_class: 'nomon-focus-icon-btn nomon-focus-icon-btn-muted',
            accessible_name: 'Enable completion sound',
            child: this._soundIcon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._soundBtn, 'clicked', () => {
            if (this._destroyed)
                return;
            if (this._onToggleSound) {
                this._onToggleSound();
            } else {
                const current = Boolean(this._settings?.get_boolean('sound-enabled'));
                this._settings?.set_boolean('sound-enabled', !current);
            }
        });
        actionsBox.add_child(this._soundBtn);

        this._container.add_child(actionsBox);
    }

    _syncSoundButton() {
        if (this._destroyed || isObjectDisposed(this._soundBtn) || isObjectDisposed(this._soundIcon))
            return;

        const enabled = Boolean(this._settings?.get_boolean('sound-enabled'));
        this._soundIcon.icon_name = enabled
            ? 'audio-volume-high-symbolic'
            : 'audio-volume-muted-symbolic';
        this._soundBtn.accessible_name = enabled
            ? 'Mute completion sound'
            : 'Enable completion sound';
        if (enabled)
            this._soundBtn.remove_style_class_name('nomon-focus-icon-btn-muted');
        else
            this._soundBtn.add_style_class_name('nomon-focus-icon-btn-muted');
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

    _measureSize() {
        const scaleFactor = this._getScaleFactor();
        let natWidth = Math.round(FALLBACK_WIDTH * scaleFactor);
        let natHeight = Math.round(FALLBACK_HEIGHT * scaleFactor);
        try {
            const [, mw] = this._container.get_preferred_width(-1);
            const [, mh] = this._container.get_preferred_height(-1);
            if (Number.isFinite(mw) && mw > 0)
                natWidth = Math.ceil(mw);
            if (Number.isFinite(mh) && mh > 0)
                natHeight = Math.ceil(mh);
        } catch {
            // Use fallback size before mapping
        }
        return {width: natWidth, height: natHeight, scaleFactor};
    }

    updateTimerState(timerState) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        this._timerState = {
            ...this._timerState,
            ...timerState,
        };

        const isRunning = this._timerState.status === FOCUS_STATUS.RUNNING;
        const isPaused = this._timerState.status === FOCUS_STATUS.PAUSED;
        const isActive = isRunning || isPaused;
        const isBreak = this._timerState.phase !== FOCUS_PHASES.FOCUS;

        const nextTimeText = formatTimeRemaining(this._timerState.remainingSec);
        if (this._timeLabel.text !== nextTimeText)
            this._timeLabel.text = nextTimeText;

        const statusChanged = this._timerState.status !== this._lastRenderedStatus;
        const phaseChanged = this._timerState.phase !== this._lastRenderedPhase;
        const timeLengthChanged = nextTimeText.length !== this._lastRenderedTimeLength;
        this._lastRenderedTimeLength = nextTimeText.length;

        if (!statusChanged && !phaseChanged) {
            if (timeLengthChanged && this._visible)
                this._syncPosition(true);
            return;
        }

        this._lastRenderedStatus = this._timerState.status;
        this._lastRenderedPhase = this._timerState.phase;

        if (isPaused) {
            this._container.add_style_class_name('nomon-focus-capsule-paused');
            this._dot.add_style_class_name('nomon-focus-dot-paused');
            this._timeLabel.add_style_class_name('nomon-focus-time-paused');
        } else {
            this._container.remove_style_class_name('nomon-focus-capsule-paused');
            this._dot.remove_style_class_name('nomon-focus-dot-paused');
            this._timeLabel.remove_style_class_name('nomon-focus-time-paused');
        }

        if (isBreak)
            this._dot.add_style_class_name('nomon-focus-dot-break');
        else
            this._dot.remove_style_class_name('nomon-focus-dot-break');

        this._toggleIcon.icon_name = isRunning
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._toggleBtn.accessible_name = isRunning
            ? 'Pause focus timer'
            : 'Resume focus timer';

        if (!isObjectDisposed(this._extendBtn))
            this._extendBtn.visible = isActive;

        this._syncPresentation();
    }

    updateHostState(hostState) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        this._hostState = {
            islandActive: Boolean(hostState?.islandActive),
            anchor: hostState?.anchor ?? null,
        };

        this._syncPresentation();
    }

    updateFullscreen(inFullscreen) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        const next = Boolean(inFullscreen);
        if (this._inFullscreen === next)
            return;

        this._inFullscreen = next;
        this._syncPresentation();
    }

    updateLocked(locked) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        const next = Boolean(locked);
        if (this._locked === next)
            return;

        this._locked = next;
        if (next)
            this._hideImmediate();
        else
            this._syncPresentation();
    }

    _hideImmediate() {
        this._transitionSeq += 1;
        this._visible = false;
        if (isObjectDisposed(this._container))
            return;
        this._container.remove_all_transitions();
        this._container.opacity = 0;
        this._container.visible = false;
        this._container.translation_x = 0;
        this._container.translation_y = 0;
        this._container.scale_x = 1.0;
        this._container.scale_y = 1.0;
    }

    _syncPresentation() {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        const displayMode = this._displayMode;
        const {visible, mode} = resolveCapsulePresentation({
            displayMode,
            islandActive: this._hostState.islandActive,
            anchor: this._hostState.anchor,
            timerStatus: this._timerState.status,
            inFullscreen: this._inFullscreen,
            locked: this._locked,
        });

        const modeChanged = mode !== this._lastMode;
        this._lastMode = mode;

        if (visible && !this._visible) {
            this._visible = true;
            this._showAnimated(mode);
        } else if (!visible && this._visible) {
            this._visible = false;
            this._hideAnimated(mode);
        } else if (visible) {
            this._syncPosition(!modeChanged);
        }
    }

    _syncPosition(animateFlip = true) {
        if (this._destroyed || isObjectDisposed(this._container))
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const {width, height, scaleFactor} = this._measureSize();
        const targetHeight = resolveCompanionCapsuleHeight({
            mode: this._lastMode,
            anchor: this._hostState.anchor,
            scaleFactor,
        });
        const desiredActorHeight = targetHeight ?? -1;
        if (this._appliedHeight !== desiredActorHeight) {
            this._appliedHeight = desiredActorHeight;
            try {
                this._container.set_height(desiredActorHeight);
            } catch {
                // Ignore if actor does not support set_height
            }
        }
        const effectiveHeight = targetHeight ?? height;
        const panelHeight = Main.panel?.visible ? Math.round(Main.panel.height || 0) : 0;
        const pos = computeCapsulePosition({
            mode: this._lastMode,
            monitor,
            anchor: this._hostState.anchor,
            capsuleWidth: width,
            capsuleHeight: effectiveHeight,
            topMargin: this._topMargin,
            panelHeight,
            scaleFactor,
        });

        const prevX = this._lastX;
        const prevY = this._lastY;
        if (prevX === pos.x && prevY === pos.y)
            return;

        this._lastX = pos.x;
        this._lastY = pos.y;

        const currentTranslationX = Number.isFinite(this._container.translation_x)
            ? this._container.translation_x
            : 0;
        const currentTranslationY = Number.isFinite(this._container.translation_y)
            ? this._container.translation_y
            : 0;

        this._container.set_position(pos.x, pos.y);

        const clearFlipTransitions = () => {
            if (typeof this._container.remove_transition === 'function') {
                this._container.remove_transition('translation-x');
                this._container.remove_transition('translation-y');
            } else {
                this._container.remove_all_transitions();
            }
        };

        if (
            animateFlip &&
            this._visible &&
            prevX !== null &&
            prevY !== null &&
            this._animationsEnabled()
        ) {
            const flip = computeFlipOffset({
                prevX,
                prevY,
                nextX: pos.x,
                nextY: pos.y,
                currentTranslationX,
                currentTranslationY,
            });
            clearFlipTransitions();

            if (flip.hasDelta) {
                this._container.translation_x = flip.translationX;
                this._container.translation_y = flip.translationY;
                this._container.ease({
                    translation_x: 0,
                    translation_y: 0,
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: NOMON_MOTION.transitionMs,
                    mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                });
            } else {
                this._container.translation_x = 0;
                this._container.translation_y = 0;
            }
        } else {
            clearFlipTransitions();
            this._container.translation_x = 0;
            this._container.translation_y = 0;
        }
    }

    _showAnimated(mode) {
        const seq = ++this._transitionSeq;
        const alreadyVisible = this._container.visible && this._container.opacity > 0;
        this._container.remove_all_transitions();
        this._container.visible = true;
        if (!alreadyVisible) {
            this._lastX = null;
            this._lastY = null;
        }
        this._syncPosition(false);

        if (!this._animationsEnabled()) {
            this._container.opacity = 255;
            this._container.translation_x = 0;
            this._container.translation_y = 0;
            this._container.scale_x = 1.0;
            this._container.scale_y = 1.0;
            return;
        }

        if (!alreadyVisible) {
            const startOffsetX = mode === FOCUS_PRESENTATION_MODES.COMPANION
                ? -Math.round(ENTER_SLIDE_PX * this._getScaleFactor())
                : 0;

            this._container.opacity = 0;
            this._container.translation_x = startOffsetX;
            this._container.translation_y = 0;
            this._container.scale_x = 0.94;
            this._container.scale_y = 0.94;
        }

        this._container.ease({
            opacity: 255,
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: NOMON_MOTION.transitionMs,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                if (
                    seq === this._transitionSeq &&
                    !this._destroyed &&
                    this._visible &&
                    !isObjectDisposed(this._container)
                ) {
                    this._container.opacity = 255;
                    this._container.translation_x = 0;
                    this._container.translation_y = 0;
                    this._container.scale_x = 1.0;
                    this._container.scale_y = 1.0;
                }
            },
        });
    }

    _hideAnimated(mode) {
        const seq = ++this._transitionSeq;
        this._container.remove_all_transitions();

        if (!this._animationsEnabled()) {
            this._container.opacity = 0;
            this._container.visible = false;
            this._container.translation_x = 0;
            this._container.translation_y = 0;
            this._container.scale_x = 1.0;
            this._container.scale_y = 1.0;
            return;
        }

        const endOffsetX = mode === FOCUS_PRESENTATION_MODES.COMPANION
            ? -Math.round(ENTER_SLIDE_PX * this._getScaleFactor())
            : 0;

        this._container.ease({
            opacity: 0,
            translation_x: endOffsetX,
            translation_y: 0,
            scale_x: 0.94,
            scale_y: 0.94,
            duration: NOMON_MOTION.stateMs,
            mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            onComplete: () => {
                if (
                    seq === this._transitionSeq &&
                    !this._destroyed &&
                    !this._visible &&
                    !isObjectDisposed(this._container)
                ) {
                    this._container.opacity = 0;
                    this._container.visible = false;
                    this._container.translation_x = 0;
                    this._container.translation_y = 0;
                    this._container.scale_x = 1.0;
                    this._container.scale_y = 1.0;
                }
            },
        });
    }
}
