/**
 * ui/microCapsuleView.js
 *
 * Single responsibility: render the resting Micro-Capsule (mini dot pill)
 * shown when `micro-pill-mode` is enabled and the island is idle.
 *
 * Displays only tiny workspace dots (active dash + subtle inactive dots) and
 * a single subtle status accent dot for screen recording, unread notifications,
 * or active media playback — never text or large icons.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {resolveMicroCapsuleStatus} from '../logic/pillStyleLogic.js';
import {
    MAX_COMPACT_WORKSPACE_DOTS,
    computeCompactDotWindow,
} from '../logic/workspaceLogic.js';
import {isActorAlive} from './viewUtils.js';

const STATUS_STYLE_CLASSES = Object.freeze({
    recording: 'nomon-island-micro-status-recording',
    notification: 'nomon-island-micro-status-notification',
    media: 'nomon-island-micro-status-media',
});

export class MicroCapsuleView {
    constructor(tracker) {
        this._destroyed = false;
        this._workspaceActiveIndex = 0;
        this._workspaceCount = 1;
        this._visibleDotCount = 1;
        this._isRecording = false;
        this._hasUnreadNotifications = false;
        this._mediaPlaying = false;
        this._statusKind = 'none';
        this._dotWidgets = [];

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-micro-capsule',
            accessible_name: 'Nomon Island micro-capsule',
            reactive: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.actor.set_pivot_point(0.5, 0.5);
        tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._dotsBox = new St.BoxLayout({
            style_class: 'nomon-island-micro-dots',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (let i = 0; i < MAX_COMPACT_WORKSPACE_DOTS; i++) {
            const dot = new St.Widget({
                style_class: 'nomon-island-micro-dot',
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            this._dotsBox.add_child(dot);
            this._dotWidgets.push(dot);
        }

        this._statusDot = new St.Widget({
            style_class: 'nomon-island-micro-status-dot',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this.actor.add_child(this._dotsBox);
        this.actor.add_child(this._statusDot);

        this._syncDots();
        this._syncStatusDot();
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    getDotCount() {
        return Math.max(1, this._visibleDotCount);
    }

    hasStatusDot() {
        return this._statusKind !== 'none';
    }

    _syncDots() {
        if (!this._isAlive())
            return false;

        const prevCount = this._visibleDotCount;
        const effectiveCount = Math.max(1, this._workspaceCount);
        const effectiveActive = Math.min(Math.max(0, this._workspaceActiveIndex), effectiveCount - 1);
        const win = computeCompactDotWindow(
            effectiveActive,
            effectiveCount,
            MAX_COMPACT_WORKSPACE_DOTS
        );
        this._visibleDotCount = Math.max(1, win.indices.length);

        for (let i = 0; i < this._dotWidgets.length; i++) {
            const dot = this._dotWidgets[i];
            if (isObjectDisposed(dot))
                continue;

            if (i >= win.indices.length) {
                dot.visible = false;
                dot.remove_style_class_name('nomon-island-micro-dot-active');
                dot.remove_style_class_name('nomon-island-micro-dot-edge');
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
                dot.add_style_class_name('nomon-island-micro-dot-active');
            else
                dot.remove_style_class_name('nomon-island-micro-dot-active');

            if (isEdge)
                dot.add_style_class_name('nomon-island-micro-dot-edge');
            else
                dot.remove_style_class_name('nomon-island-micro-dot-edge');
        }

        return prevCount !== this._visibleDotCount;
    }

    _syncStatusDot() {
        if (!this._isAlive() || isObjectDisposed(this._statusDot))
            return false;

        const nextKind = resolveMicroCapsuleStatus({
            isRecording: this._isRecording,
            hasUnreadNotifications: this._hasUnreadNotifications,
            mediaPlaying: this._mediaPlaying,
        });
        const prevVisible = this._statusKind !== 'none';
        const nextVisible = nextKind !== 'none';
        this._statusKind = nextKind;

        this._statusDot.visible = nextVisible;
        for (const [kind, styleClass] of Object.entries(STATUS_STYLE_CLASSES)) {
            if (kind === nextKind)
                this._statusDot.add_style_class_name(styleClass);
            else
                this._statusDot.remove_style_class_name(styleClass);
        }

        return prevVisible !== nextVisible;
    }

    updateWorkspace({activeIndex, displayIndex, count} = {}) {
        if (!this._isAlive())
            return false;

        const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
        const safeDisplay = Number.isFinite(displayIndex) && displayIndex > 0
            ? Math.trunc(displayIndex)
            : 1;
        const safeActive = Number.isFinite(activeIndex)
            ? Math.max(0, Math.trunc(activeIndex))
            : Math.max(0, safeDisplay - 1);

        this._workspaceCount = safeCount > 0 ? safeCount : 1;
        this._workspaceActiveIndex = safeActive;
        this.actor.accessible_name = safeCount > 0
            ? `Nomon Island micro-capsule, workspace ${safeDisplay} of ${safeCount}`
            : 'Nomon Island micro-capsule';

        return this._syncDots();
    }

    updateNotifications({count} = {}) {
        if (!this._isAlive())
            return false;

        this._hasUnreadNotifications = Number.isFinite(count) && count > 0;
        return this._syncStatusDot();
    }

    updateMedia({hasPlayer, playing} = {}) {
        if (!this._isAlive())
            return false;

        this._mediaPlaying = Boolean(hasPlayer && playing);
        return this._syncStatusDot();
    }

    updateRecording({recording} = {}) {
        if (!this._isAlive())
            return false;

        this._isRecording = Boolean(recording);
        return this._syncStatusDot();
    }
}
