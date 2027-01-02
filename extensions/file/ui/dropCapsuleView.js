/**
 * extensions/file/ui/dropCapsuleView.js
 *
 * Sleek obsidian drag-and-drop capsule displayed near the cursor when a file
 * drag enters the stage. Uses `_delegate` for GNOME Shell DnD compatibility,
 * reserves zero workspace struts, and animates only GPU properties.
 * Zero `../services/` imports.
 */

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {applyActorA11y} from '../lib/shared/a11yHelpers.js';
import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {
    POPUP_CHROME_OPTIONS,
    animatePopupClose,
    animatePopupOpen,
    clampRectToWorkArea,
    destroyTopChromeActor,
    getStageScaleFactor,
    getWorkAreaAtPoint,
    mountTopChromeActor,
    observeStageScaleFactor,
} from '../lib/shared/popupModal.js';
import {
    DROP_CAPSULE_HIT_MARGIN,
    getScaledDropCapsuleMetrics,
    normalizeScaleFactor,
    resolveDropStageCoords,
} from '../logic/radialGeometry.js';

export class DropCapsuleView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(source: any, x: number, y: number, actor?: any) => void} callbacks.onDrop
     */
    constructor(tracker, {onDrop}) {
        this._tracker = tracker;
        this._onDrop = onDrop;
        this._visible = false;
        this._scaleFactor = normalizeScaleFactor(getStageScaleFactor(St, global.stage));

        this._actor = new St.BoxLayout({
            style_class: 'nomon-file-drop-capsule',
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: true,
            visible: false,
            opacity: 0,
        });
        applyActorA11y(this._actor, {
            role: Atk.Role.PANEL,
            name: 'Drop for Nomon File',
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
                const actorPosition = typeof this._actor?.get_transformed_position === 'function'
                    ? this._actor.get_transformed_position()
                    : null;
                const pointerPosition = typeof global.get_pointer === 'function'
                    ? global.get_pointer()
                    : null;
                const [stageX, stageY] = resolveDropStageCoords(x, y, {
                    actorPosition,
                    pointerPosition,
                });
                this.setHovered(false);
                this.hide();
                this._onDrop?.(source, stageX, stageY, actor);
                return true;
            },
        };

        this._tracker.connect(this._actor, 'leave-event', () => {
            this.setHovered(false);
            return Clutter.EVENT_PROPAGATE;
        });

        observeStageScaleFactor(this._tracker, {
            St,
            stage: global.stage,
            onChange: () => {
                this._scaleFactor = normalizeScaleFactor(getStageScaleFactor(St, global.stage));
            },
        });

        mountTopChromeActor(this._actor, Main.layoutManager, POPUP_CHROME_OPTIONS);
        this._tracker.addCleanup(() => this._destroy());
    }

    _getScaleFactorAt(x, y) {
        try {
            let idx = Main.layoutManager?.primaryIndex ?? 0;
            if (Mtk?.Rectangle && Number.isFinite(x) && Number.isFinite(y)) {
                const rect = new Mtk.Rectangle({
                    x: Math.round(x),
                    y: Math.round(y),
                    width: 1,
                    height: 1,
                });
                const found = global.display?.get_monitor_index_for_rect?.(rect);
                if (Number.isInteger(found) && found >= 0)
                    idx = found;
            }
            const rawStageScale = getStageScaleFactor(St, global.stage);
            const hasStageScale = Number.isFinite(rawStageScale) && rawStageScale > 0;
            const capToStage = rawScale => (hasStageScale ? Math.min(rawScale, rawStageScale) : rawScale);
            const displayScale = global.display?.get_monitor_scale?.(idx);
            if (Number.isFinite(displayScale) && displayScale > 0)
                return normalizeScaleFactor(capToStage(displayScale));
            const monitorScale = Main.layoutManager?.monitors?.[idx]?.geometry_scale;
            if (Number.isFinite(monitorScale) && monitorScale > 0)
                return normalizeScaleFactor(capToStage(monitorScale));
        } catch {
            // Fall back to stage scale factor
        }
        return normalizeScaleFactor(getStageScaleFactor(St, global.stage) || this._scaleFactor);
    }

    _clampToWorkArea(x, y) {
        const wa = getWorkAreaAtPoint(x, y, {
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });
        const scale = this._getScaleFactorAt(x, y);
        this._scaleFactor = scale;
        const metrics = getScaledDropCapsuleMetrics(scale);
        const [, natW] = this._actor.get_preferred_width(-1);
        const [, natH] = this._actor.get_preferred_height(-1);

        const pos = clampRectToWorkArea({
            x: x + metrics.offsetX,
            y: y + metrics.offsetY,
            width: natW,
            height: natH,
            workArea: wa,
            padding: metrics.padding,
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
        const metrics = getScaledDropCapsuleMetrics(this._getScaleFactorAt(x, y));
        if (Math.hypot(x - cx, y - cy) < metrics.reanchorDistance)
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

    containsPoint(x, y, margin = DROP_CAPSULE_HIT_MARGIN) {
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
        const scale = this._getScaleFactorAt(x, y);
        const scaledMargin = Math.round(margin * scale);
        return (
            x >= ax - scaledMargin &&
            x <= ax + aw + scaledMargin &&
            y >= ay - scaledMargin &&
            y <= ay + ah + scaledMargin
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
