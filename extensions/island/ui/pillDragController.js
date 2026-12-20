/**
 * ui/pillDragController.js
 *
 * Single responsibility: manage pointer drag-and-drop sessions for the compact
 * pill editor — pointer threshold detection, floating ghost actor creation and
 * positioning, stage captured-event tracking, drop-target slot evaluation, and
 * deterministic ResourceTracker / isObjectDisposed() cleanup.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    evaluateStripDropTarget,
    getPillItemDefinition,
} from '../logic/pillCustomizationLogic.js';
import {getScaleFactor, isActorAlive} from './viewUtils.js';

const DRAG_THRESHOLD_PX = 6;
const STRIP_DROP_VERTICAL_MARGIN_PX = 28;
const DRAGGING_SOURCE_OPACITY = 96;

export class PillDragController {
    constructor(tracker, {
        isHostAlive = () => true,
        getStripMetrics,
        onShowDropIndicator,
        onHideDropIndicator,
        onDropInStrip,
        onDropOutsideStrip,
    } = {}) {
        this._tracker = tracker;
        this._isHostAlive = isHostAlive;
        this._getStripMetrics = getStripMetrics ?? null;
        this._onShowDropIndicator = onShowDropIndicator ?? null;
        this._onHideDropIndicator = onHideDropIndicator ?? null;
        this._onDropInStrip = onDropInStrip ?? null;
        this._onDropOutsideStrip = onDropOutsideStrip ?? null;
        this._dragScope = null;
        this._dragState = null;
        this._destroyed = false;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _isAlive() {
        return !this._destroyed && Boolean(this._isHostAlive());
    }

    /**
     * Initiates a candidate pointer drag session from either an active strip
     * chip ('active') or the available items picker ('picker').
     */
    beginDrag(sourceType, itemId, sourceActor, event) {
        if (!this._isAlive() || !event)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_button?.() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        this.cancel();

        const [startX, startY] = event.get_coords();
        this._dragScope = this._tracker.createScope();
        this._dragState = {
            sourceType,
            itemId,
            sourceActor,
            startX,
            startY,
            dragging: false,
            dropSlot: -1,
            dropOutsideStrip: false,
            ghost: null,
            ghostWidth: 64,
            ghostHeight: 26,
            stripMetrics: null,
            verticalMargin: STRIP_DROP_VERTICAL_MARGIN_PX,
        };

        this._dragScope.connect(global.stage, 'captured-event', (_stage, stageEvent) => {
            return this._handleStageEvent(stageEvent);
        });
        this._dragScope.addCleanup(() => {
            this._cleanupDragVisuals();
        });

        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * Cancels any active drag session, disconnects stage listeners, and
     * destroys the floating ghost actor safely.
     */
    cancel() {
        if (this._dragScope) {
            const scope = this._dragScope;
            this._dragScope = null;
            scope.dispose();
        } else {
            this._cleanupDragVisuals();
        }
    }

    /**
     * Invalidates cached strip chip metrics when the strip layout changes
     * during an active drag session.
     */
    invalidateStripMetrics() {
        if (this._dragState)
            this._dragState.stripMetrics = null;
    }

    /**
     * Permanently tears down the controller and any active drag session.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this.cancel();
    }

    _startDragVisuals(pointerX, pointerY) {
        const state = this._dragState;
        if (!state || !this._isAlive())
            return;

        state.dragging = true;
        if (isActorAlive(state.sourceActor)) {
            state.sourceActor.add_style_class_name('nomon-island-editor-chip-dragging');
            state.sourceActor.opacity = DRAGGING_SOURCE_OPACITY;
        }

        state.verticalMargin = Math.round(
            STRIP_DROP_VERTICAL_MARGIN_PX * getScaleFactor(state.sourceActor)
        );
        state.stripMetrics = this._getStripMetrics?.() ?? null;

        const def = getPillItemDefinition(state.itemId);
        if (def && isActorAlive(Main.layoutManager?.uiGroup)) {
            const ghost = new St.BoxLayout({
                style_class: 'nomon-island-editor-drag-ghost',
                reactive: false,
                can_focus: false,
            });
            ghost.add_child(new St.Icon({
                style_class: 'nomon-island-editor-chip-icon',
                icon_name: def.iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            ghost.add_child(new St.Label({
                style_class: 'nomon-island-editor-chip-label',
                text: def.shortLabel,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            ghost.set_position(0, 0);
            Main.layoutManager.uiGroup.add_child(ghost);

            const [, natW] = ghost.get_preferred_width(-1);
            const [, natH] = ghost.get_preferred_height(-1);
            state.ghostWidth = Number.isFinite(natW) && natW > 0 ? natW : 64;
            state.ghostHeight = Number.isFinite(natH) && natH > 0 ? natH : 26;
            state.ghost = ghost;
            this._positionGhost(pointerX, pointerY);
        }
    }

    _positionGhost(pointerX, pointerY) {
        const state = this._dragState;
        const ghost = state?.ghost;
        if (!isActorAlive(ghost))
            return;

        ghost.translation_x = Math.round(pointerX - state.ghostWidth / 2);
        ghost.translation_y = Math.round(pointerY - state.ghostHeight / 2);
    }

    _handleStageEvent(event) {
        const state = this._dragState;
        if (!state || !this._isAlive())
            return Clutter.EVENT_PROPAGATE;

        const eventType = event.type();

        if (eventType === Clutter.EventType.KEY_PRESS &&
            event.get_key_symbol() === Clutter.KEY_Escape) {
            const wasDragging = state.dragging;
            this.cancel();
            return wasDragging ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }

        if (eventType === Clutter.EventType.MOTION) {
            const [px, py] = event.get_coords();
            if (!state.dragging) {
                const dist = Math.hypot(px - state.startX, py - state.startY);
                if (dist < DRAG_THRESHOLD_PX)
                    return Clutter.EVENT_PROPAGATE;
                this._startDragVisuals(px, py);
            }

            this._positionGhost(px, py);

            let metrics = state.stripMetrics;
            if (!metrics) {
                metrics = this._getStripMetrics?.() ?? null;
                state.stripMetrics = metrics;
            }
            if (metrics) {
                const target = evaluateStripDropTarget({
                    pointerX: px,
                    pointerY: py,
                    stripY: metrics.stripY,
                    stripH: metrics.stripH,
                    slotRects: metrics.slotRects,
                    verticalMargin: state.verticalMargin,
                });
                state.dropSlot = target.dropSlot;
                state.dropOutsideStrip = target.dropOutsideStrip;
                if (target.inStripBand)
                    this._onShowDropIndicator?.(target.dropSlot);
                else
                    this._onHideDropIndicator?.();
            }
            return Clutter.EVENT_STOP;
        }

        if (eventType === Clutter.EventType.BUTTON_RELEASE) {
            const {dragging, sourceType, itemId, dropSlot, dropOutsideStrip} = state;
            this.cancel();

            if (!dragging)
                return Clutter.EVENT_PROPAGATE;

            if (dropSlot >= 0)
                this._onDropInStrip?.(itemId, dropSlot);
            else if (sourceType === 'active' && dropOutsideStrip)
                this._onDropOutsideStrip?.(itemId);

            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _cleanupDragVisuals() {
        const state = this._dragState;
        this._dragState = null;

        this._onHideDropIndicator?.();

        if (state?.sourceActor && !isObjectDisposed(state.sourceActor)) {
            try {
                state.sourceActor.remove_style_class_name('nomon-island-editor-chip-dragging');
                if (state.dragging)
                    state.sourceActor.opacity = 255;
            } catch {
                // Source actor already destroyed
            }
        }

        if (state?.ghost && !isObjectDisposed(state.ghost)) {
            try {
                state.ghost.destroy();
            } catch {
                // Ghost already destroyed
            }
        }
    }
}
