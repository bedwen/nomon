/**
 * extensions/file/ui/dropCapsuleView.js
 *
 * Sleek obsidian drag-and-drop capsule displayed near the cursor when a file
 * drag enters the stage. Uses `_delegate` for GNOME Shell DnD compatibility,
 * reserves zero workspace struts, and animates only GPU properties.
 * Zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';

const CHROME_OPTIONS = {
    affectsStruts: false,
    trackFullscreen: false,
};

const OFFSET_X = 28;
const OFFSET_Y = 24;
const REANCHOR_DISTANCE_PX = 160;

export class DropCapsuleView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(source: any, x: number, y: number) => void} callbacks.onDrop
     */
    constructor(tracker, {onDrop}) {
        this._tracker = tracker;
        this._onDrop = onDrop;
        this._visible = false;

        this._actor = new St.BoxLayout({
            style_class: 'nomon-file-drop-capsule',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            visible: false,
            opacity: 0,
        });
        this._actor.set_pivot_point(0.5, 0.5);
        this._actor.set_scale(0.90, 0.90);

        const icon = new St.Icon({
            icon_name: 'document-send-symbolic',
            style_class: 'nomon-file-drop-icon',
        });
        const label = new St.Label({
            text: 'Drop for Nomon File',
            style_class: 'nomon-file-drop-label',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._actor.add_child(icon);
        this._actor.add_child(label);

        this._actor._delegate = {
            handleDragOver: () => {
                this._actor?.add_style_class_name('nomon-file-drop-capsule-hover');
                return DND.DragMotionResult.COPY_DROP;
            },
            acceptDrop: (source, actor, x, y) => {
                this._actor?.remove_style_class_name('nomon-file-drop-capsule-hover');
                this.hide();
                this._onDrop?.(source, x, y, actor);
                return true;
            },
        };

        this._tracker.connect(this._actor, 'leave-event', () => {
            this._actor?.remove_style_class_name('nomon-file-drop-capsule-hover');
            return Clutter.EVENT_PROPAGATE;
        });

        Main.layoutManager.addTopChrome(this._actor, CHROME_OPTIONS);
        this._tracker.addCleanup(() => this._destroy());
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return true;
        }
    }

    _clampToWorkArea(x, y) {
        let monitorIndex = Main.layoutManager.primaryIndex;
        try {
            const rect = new Mtk.Rectangle({
                x: Math.round(x),
                y: Math.round(y),
                width: 1,
                height: 1,
            });
            const found = global.display?.get_monitor_index_for_rect?.(rect);
            if (Number.isInteger(found) && found >= 0)
                monitorIndex = found;
        } catch {
            monitorIndex = Main.layoutManager.primaryIndex;
        }
        const wa = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        const [, natW] = this._actor.get_preferred_width(-1);
        const [, natH] = this._actor.get_preferred_height(-1);

        const px = Math.min(Math.max(x + OFFSET_X, wa.x + 12), wa.x + wa.width - natW - 12);
        const py = Math.min(Math.max(y + OFFSET_Y, wa.y + 12), wa.y + wa.height - natH - 12);
        return [Math.round(px), Math.round(py)];
    }

    showAt(x, y) {
        const [px, py] = this._clampToWorkArea(x, y);
        this._actor.set_position(px, py);

        if (this._visible)
            return;

        this._visible = true;
        this._actor.remove_all_transitions();
        this._actor.show();

        if (this._animationsEnabled()) {
            this._actor.opacity = 0;
            this._actor.set_scale(0.88, 0.88);
            this._actor.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: NOMON_MOTION.stateMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
        } else {
            this._actor.opacity = 255;
            this._actor.set_scale(1, 1);
        }
    }

    moveTo(x, y) {
        if (!this._visible)
            return;

        // Keep the capsule anchored while the pointer approaches it so users
        // can reliably drop dragged files onto the capsule without it fleeing.
        const [ax, ay] = this._actor.get_position();
        const [aw, ah] = this._actor.get_size();
        const cx = ax + aw / 2;
        const cy = ay + ah / 2;
        if (Math.hypot(x - cx, y - cy) < REANCHOR_DISTANCE_PX)
            return;

        const [px, py] = this._clampToWorkArea(x, y);
        this._actor.set_position(px, py);
    }

    hide() {
        if (!this._visible)
            return;

        this._visible = false;
        this._actor.remove_style_class_name('nomon-file-drop-capsule-hover');
        this._actor.remove_all_transitions();

        if (this._animationsEnabled()) {
            this._actor.ease({
                opacity: 0,
                scale_x: 0.90,
                scale_y: 0.90,
                duration: NOMON_MOTION.microMs,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!this._visible && this._actor)
                        this._actor.hide();
                },
            });
        } else {
            this._actor.opacity = 0;
            this._actor.set_scale(1, 1);
            this._actor.hide();
        }
    }

    _destroy() {
        this._visible = false;
        if (this._actor) {
            this._actor._delegate = null;
            this._actor.remove_all_transitions();
            this._actor.set_scale(1, 1);
            try {
                Main.layoutManager.removeChrome(this._actor);
            } catch {
                // Already removed
            }
            this._actor.destroy();
            this._actor = null;
        }
    }
}
