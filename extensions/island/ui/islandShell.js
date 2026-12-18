/**
 * ui/islandShell.js
 *
 * Single responsibility: manage the floating Nomon Island container,
 * state machine ('compact' | 'push' | 'expanded'), layout geometry,
 * fullscreen top-edge reveal, and pointer/scroll interactions. Delegates all
 * motion to IslandAnimator, rendering to injected views, and edge sensing to an
 * injected barrier (DIP / OCP).
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const COMPACT_HEIGHT = 36;
const ACTIVITY_EXTRA_WIDTH = 96;
const RECORDING_EXTRA_WIDTH = 64;
const PUSH_BANNER_WIDTH = 360;
const HOVER_OPEN_DELAY_MS = 160;
const HOVER_CLOSE_DELAY_MS = 320;
const FULLSCREEN_PEEK_GRACE_MS = 1800;
const FULLSCREEN_REHIDE_DELAY_MS = 500;
const PUSH_AUTO_DISMISS_MS = 4500;

export class IslandShell {
    constructor(tracker, settings, {
        animator,
        compactView,
        expandedView,
        pushBannerView,
        edgeBarrier,
        onVolumeStep,
        onVisibilityChanged,
    }) {
        this._tracker = tracker;
        this._settings = settings;
        this._animator = animator;
        this._compactView = compactView;
        this._expandedView = expandedView;
        this._pushBannerView = pushBannerView;
        this._edgeBarrier = edgeBarrier;
        this._onVolumeStep = onVolumeStep;
        this._onVisibilityChanged = onVisibilityChanged;

        this._mode = 'compact';
        this._hasActiveActivity = false;
        this._isRecording = false;
        this._inOverview = false;
        this._inFullscreen = false;
        this._fullscreenPeek = false;
        this._fullscreenPeekViaHover = false;
        this._hiddenForFullscreen = false;
        this._hoverOpenTimer = 0;
        this._hoverCloseTimer = 0;
        this._fullscreenHideTimer = 0;
        this._pushDismissTimer = 0;

        // Outer pill renders rounded corners with NO rectangular clip_to_allocation
        this._pill = new St.Widget({
            style_class: 'nomon-island-pill',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
        });
        this._pill.set_pivot_point(0.5, 0.0);

        // Inner content container clips transitioning child views cleanly
        this._contentBox = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
            clip_to_allocation: true,
        });
        this._contentBox.add_child(this._compactView.actor);
        this._contentBox.add_child(this._expandedView.actor);
        if (this._pushBannerView)
            this._contentBox.add_child(this._pushBannerView.actor);

        this._pill.add_child(this._contentBox);

        Main.layoutManager.addChrome(this._pill, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        this._tracker.addCleanup(() => {
            if (this._pill) {
                Main.layoutManager.removeChrome(this._pill);
                this._pill.destroy();
                this._pill = null;
            }
        });

        this._bindInteractions();
        this.relayout(false);
    }

    get anchorActor() {
        return this._pill;
    }

    _bindInteractions() {
        this._tracker.connect(this._pill, 'enter-event', () => {
            this._cancelHoverTimers();
            this._cancelFullscreenHideTimer();

            if (this._mode === 'push') {
                this._cancelPushTimer();
                return Clutter.EVENT_PROPAGATE;
            }

            if (!this._settings.get_boolean('expand-on-hover') || this._mode === 'expanded')
                return Clutter.EVENT_PROPAGATE;

            this._hoverOpenTimer = this._tracker.timeout(HOVER_OPEN_DELAY_MS, () => {
                this._hoverOpenTimer = 0;
                this.setMode('expanded');
                return false;
            });
            return Clutter.EVENT_PROPAGATE;
        });

        this._tracker.connect(this._pill, 'leave-event', () => {
            this._cancelHoverTimers();

            if (this._mode === 'push') {
                this._schedulePushDismiss(1800);
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._mode === 'expanded') {
                this._hoverCloseTimer = this._tracker.timeout(HOVER_CLOSE_DELAY_MS, () => {
                    this._hoverCloseTimer = 0;
                    if (!this._pill?.hover) {
                        this.setMode('compact');
                        if (this._inFullscreen && this._fullscreenPeekViaHover)
                            this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);
                    }
                    return false;
                });
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._inFullscreen && this._fullscreenPeekViaHover)
                this._scheduleFullscreenRehide(FULLSCREEN_REHIDE_DELAY_MS);

            return Clutter.EVENT_PROPAGATE;
        });

        // Only the central info group handles "tap to expand"; interactive children
        // (e.g. the recording stop button) therefore never compete with it.
        const compactClick = new Clutter.ClickGesture();
        this._tracker.connect(compactClick, 'recognize', () => {
            if (this._mode !== 'compact')
                return;
            this._animator.pressFeedback(this._pill);
            this._cancelHoverTimers();
            this.setMode('expanded');
        });
        this._compactView.clickActor.add_action(compactClick);

        // Mouse wheel over the island adjusts system volume directly
        this._tracker.connect(this._pill, 'scroll-event', (_actor, event) => {
            const dir = event.get_scroll_direction();
            if (dir === Clutter.ScrollDirection.UP) {
                this._onVolumeStep?.(0.05);
                return Clutter.EVENT_STOP;
            }
            if (dir === Clutter.ScrollDirection.DOWN) {
                this._onVolumeStep?.(-0.05);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _cancelHoverTimers() {
        if (this._hoverOpenTimer) {
            this._tracker.removeSource(this._hoverOpenTimer);
            this._hoverOpenTimer = 0;
        }
        if (this._hoverCloseTimer) {
            this._tracker.removeSource(this._hoverCloseTimer);
            this._hoverCloseTimer = 0;
        }
    }

    _cancelFullscreenHideTimer() {
        if (this._fullscreenHideTimer) {
            this._tracker.removeSource(this._fullscreenHideTimer);
            this._fullscreenHideTimer = 0;
        }
    }

    _scheduleFullscreenRehide(delayMs) {
        this._cancelFullscreenHideTimer();
        this._fullscreenHideTimer = this._tracker.timeout(delayMs, () => {
            this._fullscreenHideTimer = 0;
            if (this._inFullscreen && this._fullscreenPeekViaHover &&
                !this._pill?.hover && this._mode === 'compact') {
                this._fullscreenPeek = false;
                this._fullscreenPeekViaHover = false;
                this._applyVisibility();
            }
            return false;
        });
    }

    _cancelPushTimer() {
        if (this._pushDismissTimer) {
            this._tracker.removeSource(this._pushDismissTimer);
            this._pushDismissTimer = 0;
        }
    }

    _schedulePushDismiss(delayMs = PUSH_AUTO_DISMISS_MS) {
        this._cancelPushTimer();
        this._pushDismissTimer = this._tracker.timeout(delayMs, () => {
            this._pushDismissTimer = 0;
            if (this._mode === 'push' && !this._pill?.hover)
                this.setMode('compact');
            return false;
        });
    }

    setActivityActive(active) {
        if (this._hasActiveActivity === active)
            return;
        this._hasActiveActivity = active;
        if (this._mode === 'compact')
            this.relayout(true, 'resize');
    }

    setRecordingActive(recording) {
        if (this._isRecording === recording)
            return;
        this._isRecording = recording;
        if (this._mode === 'compact')
            this.relayout(true, 'resize');
    }

    setOverviewActive(inOverview) {
        if (this._inOverview === inOverview)
            return;
        this._inOverview = inOverview;
        this.relayout(true, 'overview');
    }

    setFullscreenHidden(hidden) {
        this._inFullscreen = hidden;
        if (!hidden) {
            this._fullscreenPeek = false;
            this._fullscreenPeekViaHover = false;
            this._cancelFullscreenHideTimer();
        }
        this._applyVisibility();
    }

    /**
     * Called when the pointer pushes against the top-center screen edge while
     * the island is tucked away in fullscreen: drops the island in right away.
     */
    revealFromEdgeHover() {
        if (!this._inFullscreen || !this._settings.get_boolean('fullscreen-hover-reveal'))
            return;

        this._fullscreenPeek = true;
        this._fullscreenPeekViaHover = true;
        this.setMode('compact');
        this._applyVisibility();

        // If the pointer never reaches the island, tuck it away again after a short grace.
        this._scheduleFullscreenRehide(FULLSCREEN_PEEK_GRACE_MS);
    }

    toggleFromShortcut() {
        if (!this._pill)
            return;

        if (this._inFullscreen) {
            this._cancelFullscreenHideTimer();
            this._fullscreenPeek = !this._fullscreenPeek;
            this._fullscreenPeekViaHover = false;
            if (this._fullscreenPeek)
                this.setMode('compact');
            this._applyVisibility();
            return;
        }

        this.setMode(this._mode === 'expanded' ? 'compact' : 'expanded');
    }

    _syncEdgeSensor() {
        if (!this._edgeBarrier)
            return;

        const hoverEnabled = this._settings.get_boolean('fullscreen-hover-reveal');
        const shouldSense = this._inFullscreen && this._hiddenForFullscreen && hoverEnabled;
        this._edgeBarrier.syncGeometry(this._settings.get_int('compact-width'));
        this._edgeBarrier.setEnabled(shouldSense);
    }

    _applyVisibility() {
        if (!this._pill)
            return;

        const shouldHide = this._inFullscreen && !this._fullscreenPeek;
        if (this._hiddenForFullscreen !== shouldHide) {
            this._hiddenForFullscreen = shouldHide;
            if (shouldHide && this._mode !== 'compact')
                this.setMode('compact');

            const topMargin = this._settings.get_int('top-margin');
            this._animator.slideFullscreen(this._pill, shouldHide, topMargin);
            this._pill.reactive = !shouldHide;
            this._onVisibilityChanged?.(!shouldHide);
        }

        this._syncEdgeSensor();
    }

    setExpanded(expanded) {
        this.setMode(expanded ? 'expanded' : 'compact');
    }

    showPushNotification(item) {
        if (!this._pushBannerView || !this._pill)
            return;
        if (this._hiddenForFullscreen || !this._settings.get_boolean('show-notification-banners'))
            return;

        this._pushBannerView.setNotification(item);

        if (this._mode === 'expanded')
            return;

        this.setMode('push');
        this._schedulePushDismiss(PUSH_AUTO_DISMISS_MS);
    }

    _actorForMode(mode) {
        if (mode === 'expanded')
            return this._expandedView.actor;
        if (mode === 'push' && this._pushBannerView)
            return this._pushBannerView.actor;
        return this._compactView.actor;
    }

    setMode(nextMode) {
        if (this._mode === nextMode || !this._pill)
            return;

        const prevMode = this._mode;
        this._mode = nextMode;

        if (nextMode !== 'push')
            this._cancelPushTimer();

        if (nextMode === 'expanded')
            this._pill.add_style_class_name('nomon-island-pill-expanded');
        else
            this._pill.remove_style_class_name('nomon-island-pill-expanded');

        const outgoing = this._actorForMode(prevMode);
        const incoming = this._actorForMode(nextMode);
        const expanding = nextMode !== 'compact';

        for (const m of ['compact', 'push', 'expanded']) {
            if (m !== prevMode && m !== nextMode) {
                const actor = this._actorForMode(m);
                if (actor) {
                    actor.remove_all_transitions();
                    actor.visible = false;
                    actor.opacity = 0;
                }
            }
        }

        this._animator.crossfadeViews(
            expanding ? outgoing : incoming,
            expanding ? incoming : outgoing,
            expanding,
            () => this._mode === nextMode
        );
        this.relayout(true, expanding ? 'expand' : 'collapse');
    }

    _computeTargetGeometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return null;

        const topMargin = this._settings.get_int('top-margin');
        const compactBase = this._settings.get_int('compact-width');
        const expandedBase = this._settings.get_int('expanded-width');

        let width;
        let height;

        if (this._mode === 'expanded') {
            width = expandedBase;
            height = this._expandedView.getPreferredHeight();
        } else if (this._mode === 'push' && this._pushBannerView) {
            width = Math.max(PUSH_BANNER_WIDTH, compactBase);
            height = this._pushBannerView.getPreferredHeight();
        } else {
            width =
                compactBase +
                this._compactView.getExtraWidth() +
                (this._hasActiveActivity ? ACTIVITY_EXTRA_WIDTH : 0) +
                (this._isRecording ? RECORDING_EXTRA_WIDTH : 0);
            height = COMPACT_HEIGHT;
        }

        width = Math.min(width, monitor.width - 32);
        const x = this._inOverview
            ? monitor.x + monitor.width - width - 16
            : monitor.x + Math.round((monitor.width - width) / 2);
        const y = monitor.y + topMargin;

        return {x, y, width, height};
    }

    relayout(animate = true, kind = 'resize') {
        if (!this._pill)
            return;

        const geometry = this._computeTargetGeometry();
        this._animator.morphPill(this._pill, geometry, {kind, animate});
        this._syncEdgeSensor();
    }
}
