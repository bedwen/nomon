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
import {WORKSPACE_INDICATOR_STYLES} from '../logic/workspaceLogic.js';
import {isActorAlive} from './viewUtils.js';
import {WorkspaceIndicatorWidget} from './workspaceIndicatorWidget.js';

const STATUS_STYLE_CLASSES = Object.freeze({
    recording: 'nomon-island-micro-status-recording',
    notification: 'nomon-island-micro-status-notification',
    media: 'nomon-island-micro-status-media',
});

export class MicroCapsuleView {
    constructor(tracker) {
        this._destroyed = false;
        this._isRecording = false;
        this._hasUnreadNotifications = false;
        this._mediaPlaying = false;
        this._statusKind = 'none';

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

        this._workspaceIndicator = new WorkspaceIndicatorWidget(tracker, {
            style: WORKSPACE_INDICATOR_STYLES.DOTS,
            allowNumbers: false,
            minCount: 1,
            dotsBoxClass: 'nomon-island-micro-dots',
            dotClass: 'nomon-island-micro-dot',
            activeDotClass: 'nomon-island-micro-dot-active',
            edgeDotClass: 'nomon-island-micro-dot-edge',
        });

        this._statusDot = new St.Widget({
            style_class: 'nomon-island-micro-status-dot',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this.actor.add_child(this._workspaceIndicator.actor);
        this.actor.add_child(this._statusDot);

        this._syncStatusDot();
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    getDotCount() {
        return Math.max(1, this._workspaceIndicator?.visibleDotCount ?? 1);
    }

    hasStatusDot() {
        return this._statusKind !== 'none';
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

        const updateResult = this._workspaceIndicator.update({activeIndex, displayIndex, count});
        this.actor.accessible_name = updateResult.count > 0
            ? `Nomon Island micro-capsule, workspace ${updateResult.displayIndex} of ${updateResult.count}`
            : 'Nomon Island micro-capsule';

        return updateResult.dotCountChanged;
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
