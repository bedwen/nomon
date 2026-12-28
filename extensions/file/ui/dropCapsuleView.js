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
import {
    POPUP_CHROME_OPTIONS,
    animatePopupClose,
    animatePopupOpen,
    clampRectToWorkArea,
    destroyTopChromeActor,
    getWorkAreaAtPoint,
    mountTopChromeActor,
} from '../lib/shared/popupModal.js';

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
                this.setHovered(true);
                return DND.DragMotionResult.COPY_DROP;
            },
            acceptDrop: (source, actor, x, y) => {
                this.setHovered(false);
                this.hide();
                this._onDrop?.(source, x, y, actor);
                return true;
            },
        };

        this._tracker.connect(this._actor, 'leave-event', () => {
            this.setHovered(false);
            return Clutter.EVENT_PROPAGATE;
        });

        mountTopChromeActor(this._actor, Main.layoutManager, POPUP_CHROME_OPTIONS);
        this._tracker.addCleanup(() => this._destroy());
    }

    _clampToWorkArea(x, y) {
        const wa = getWorkAreaAtPoint(x, y, {
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });
        const [, natW] = this._actor.get_preferred_width(-1);
        const [, natH] = this._actor.get_preferred_height(-1);

        const pos = clampRectToWorkArea({
            x: x + OFFSET_X,
            y: y + OFFSET_Y,
            width: natW,
            height: natH,
            workArea: wa,
            padding: 12,
        });
        return [pos.x, pos.y];
    }

    showAt(x, y) {
        const [px, py] = this._clampToWorkArea(x, y);
        this._actor.set_position(px, py);

        if (this._visible)
            return;

        this._visible = true;
        animatePopupOpen(this._actor, {
            St,
            Clutter,
            openScale: 0.88,
            duration: NOMON_MOTION.stateMs,
        });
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

    setHovered(hovered) {
        if (!this._actor)
            return;
        if (hovered)
            this._actor.add_style_class_name('nomon-file-drop-capsule-hover');
        else
            this._actor.remove_style_class_name('nomon-file-drop-capsule-hover');
    }

    containsPoint(x, y, margin = 12) {
        if (!this._visible || !this._actor)
            return false;
        const [ax, ay] = this._actor.get_position();
        let [aw, ah] = this._actor.get_size();
        if (aw <= 0 || ah <= 0) {
            [, aw] = this._actor.get_preferred_width(-1);
            [, ah] = this._actor.get_preferred_height(-1);
        }
        if (aw <= 0 || ah <= 0)
            return false;
        return (
            x >= ax - margin &&
            x <= ax + aw + margin &&
            y >= ay - margin &&
            y <= ay + ah + margin
        );
    }

    hide() {
        if (!this._visible)
            return;

        this._visible = false;
        this._actor.remove_style_class_name('nomon-file-drop-capsule-hover');
        animatePopupClose(this._actor, {
            St,
            Clutter,
            closeScale: 0.90,
            duration: NOMON_MOTION.microMs,
            isVisible: () => this._visible,
        });
    }

    _destroy() {
        this._visible = false;
        if (this._actor) {
            this._actor._delegate = null;
            destroyTopChromeActor(this._actor, Main.layoutManager);
            this._actor = null;
        }
    }
}
