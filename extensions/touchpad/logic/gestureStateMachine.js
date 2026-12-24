/**
 * Pure gesture state machine for Layer 1 absolute contact frames and Layer 2 relative fallback.
 * No platform or UI imports allowed.
 */

import {getEdgeActionSpec} from './activationLogic.js';
import {clamp01, hitTestSurface} from './zoneModel.js';

export const PALM_MAJOR_THRESHOLD = 0.35;
export const EDGE_LATCH_TRAVEL = 0.022;
export const STEP_THRESHOLD = 0.18;
export const QUICK_TAP_MAX_MS = 200;
export const QUICK_TAP_MAX_TRAVEL = 0.03;

const RELATIVE_SCROLL_SCALE = 0.05;
const GESTURE_MOTION_SCALE = 1 / 280;
const GESTURE_MOTION_DEADZONE = 8;
const GESTURE_SWIPE_STEP_PX = 42;
const GESTURE_SWIPE_VERTICAL_PX = 55;
const GESTURE_SCROLL_AXIS_RESET_MS = 180;

/**
 * Translates raw touchpad contact frames or relative pointer/scroll events into semantic actions.
 */
export class GestureStateMachine {
    /**
     * @param {object} layout
     * @param {{sliderSensitivity?: number, gridTriggerMode?: string, oneShotOnRelease?: boolean}} [options]
     */
    constructor(layout, options = {}) {
        this._layout = layout;
        this._sliderSensitivity = 1.2;
        this._gridTriggerMode = 'click';
        this._oneShotOnRelease = false;
        this._applyOptions(options);
        this.reset();
    }

    /**
     * Apply option values with safe defaults.
     * @param {object} [options]
     */
    _applyOptions(options = {}) {
        if (Number.isFinite(options.sliderSensitivity) && options.sliderSensitivity > 0)
            this._sliderSensitivity = options.sliderSensitivity;
        if (options.gridTriggerMode === 'click' || options.gridTriggerMode === 'tap-or-click')
            this._gridTriggerMode = options.gridTriggerMode;
        if (typeof options.oneShotOnRelease === 'boolean')
            this._oneShotOnRelease = options.oneShotOnRelease;
    }

    /**
     * Update layout geometry and behavior options without breaking lifecycle invariants.
     * @param {object} layout
     * @param {object} [options]
     */
    updateConfig(layout, options = {}) {
        this._layout = layout;
        this._applyOptions(options);
    }

    /**
     * Return an immutable snapshot of the current visual and interaction state.
     * @returns {object}
     */
    getSnapshot() {
        return {
            activeZoneId: this._activeZoneId,
            activeZoneKind: this._activeZoneKind,
            activeEdge: this._activeEdge,
            activeAction: this._activeAction,
            hoveredTileIndex: this._hoveredTileIndex,
            pointerX: this._pointerX,
            pointerY: this._pointerY,
            pointerVisible: this._pointerVisible,
            touching: this._touching,
            latched: this._latched,
        };
    }

    /**
     * Clear all contact state, edge latches, accumulators, hover state, and virtual pointer.
     */
    reset() {
        this._activeZoneId = null;
        this._activeZoneKind = null;
        this._activeEdge = null;
        this._activeAction = null;
        this._hoveredTileIndex = null;
        this._pointerX = 0.5;
        this._pointerY = 0.5;
        this._pointerVisible = false;
        this._touching = false;
        this._latched = false;

        this._resetContactState();
        this._prevClicked = false;
        this._prevRelClicked = false;
        this._gestureMotionAccumY = 0;
        this._gestureSwipeAccumX = 0;
        this._gestureSwipeAccumY = 0;
        this._gestureSwipeTriggered = false;
        this._gestureScrollAxis = null;
        this._gestureLastScrollMs = 0;
    }

    /**
     * Clear per-contact tracking fields while preserving optional pointer visibility.
     */
    _resetContactState() {
        this._latched = false;
        this._latchedEdgeZone = null;
        this._startZone = null;
        this._startX = 0;
        this._startY = 0;
        this._startTimeMs = 0;
        this._prevX = 0;
        this._prevY = 0;
        this._maxTravel = 0;
        this._stepAccum = 0;
        this._scrollStepAccum = 0;
        this._clickedDuringContact = false;
        this._hadInteraction = false;
        this._suppressedContact = false;
        this._lastZone = null;
    }

    /**
     * Process a single absolute touchpad contact frame (Layer 1).
     * @param {{touching?: boolean, fingers?: number, clicked?: boolean, palm?: boolean, x?: number, y?: number, major?: number, timeMs?: number}} frame
     * @returns {{events: Array<object>, snapshot: object, shouldAutoClose: boolean}}
     */
    processFrame(frame) {
        const events = [];
        const touching = Boolean(frame?.touching);
        const fingers = Number.isFinite(frame?.fingers) ? Math.max(0, Math.floor(frame.fingers)) : 0;
        const clicked = Boolean(frame?.clicked);
        const palm = Boolean(frame?.palm);
        const x = clamp01(frame?.x);
        const y = clamp01(frame?.y);
        const major = typeof frame?.major === 'number' && Number.isFinite(frame.major) ? frame.major : 0;
        const timeMs = Number.isFinite(frame?.timeMs) ? frame.timeMs : 0;

        const isPalm = palm || major > PALM_MAJOR_THRESHOLD;
        const prevTouching = this._touching;
        const prevClicked = this._prevClicked;
        let shouldAutoClose = false;

        if (!prevTouching && touching) {
            this._touching = true;
            this._resetContactState();

            if (isPalm) {
                this._suppressedContact = true;
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            this._pointerX = x;
            this._pointerY = y;
            this._pointerVisible = true;
            this._startX = x;
            this._startY = y;
            this._startTimeMs = timeMs;
            this._prevX = x;
            this._prevY = y;

            const startZone = hitTestSurface(x, y, this._layout, {activeZoneId: null});
            this._startZone = fingers >= 2 && startZone.kind === 'edge' ? null : startZone;
            this._lastZone = startZone;
            this._applyZoneToSnapshot(startZone);

            if (startZone.kind === 'grid' && fingers < 2) {
                this._hoveredTileIndex = startZone.tileIndex;
                this._hadInteraction = true;
                events.push({type: 'interaction'});
            }

            if (clicked && !prevClicked && startZone.kind === 'grid' && fingers < 2) {
                this._clickedDuringContact = true;
                if (startZone.action && startZone.action !== 'none') {
                    this._hadInteraction = true;
                    events.push({
                        type: 'grid-activate',
                        tileIndex: startZone.tileIndex,
                        action: startZone.action,
                    });
                    events.push({type: 'interaction'});
                }
            }

            this._prevClicked = clicked;
            return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
        }

        if (prevTouching && touching) {
            if (this._suppressedContact) {
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            if (!this._latched && isPalm) {
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            const dx = x - this._prevX;
            const dy = y - this._prevY;
            this._prevX = x;
            this._prevY = y;
            this._pointerX = x;
            this._pointerY = y;
            this._pointerVisible = true;

            const travel = Math.hypot(x - this._startX, y - this._startY);
            if (travel > this._maxTravel)
                this._maxTravel = travel;

            if (fingers >= 2) {
                if (!this._latched) {
                    this._startZone = null;
                    this._hoveredTileIndex = null;
                }
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            if (!this._latched && this._startZone?.kind === 'edge') {
                const primaryTravel = this._startZone.axis === 'vertical'
                    ? Math.abs(y - this._startY)
                    : Math.abs(x - this._startX);
                if (primaryTravel >= EDGE_LATCH_TRAVEL) {
                    this._latched = true;
                    this._latchedEdgeZone = this._startZone;
                    this._hoveredTileIndex = null;
                    this._stepAccum = 0;
                    this._hadInteraction = true;
                    this._applyZoneToSnapshot(this._latchedEdgeZone);
                    events.push({type: 'interaction'});
                }
            }

            if (this._latched && this._latchedEdgeZone) {
                this._applyZoneToSnapshot(this._latchedEdgeZone);
                this._hoveredTileIndex = null;
                this._emitEdgeDelta(this._latchedEdgeZone, dx, dy, events);
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            const zone = hitTestSurface(x, y, this._layout, {activeZoneId: this._activeZoneId});
            this._lastZone = zone;
            this._applyZoneToSnapshot(zone);

            if (zone.kind === 'grid') {
                this._hoveredTileIndex = zone.tileIndex;
                if (!prevClicked && clicked) {
                    this._clickedDuringContact = true;
                    if (zone.action && zone.action !== 'none') {
                        this._hadInteraction = true;
                        events.push({
                            type: 'grid-activate',
                            tileIndex: zone.tileIndex,
                            action: zone.action,
                        });
                        events.push({type: 'interaction'});
                    }
                }
            } else {
                this._hoveredTileIndex = null;
            }

            this._prevClicked = clicked;
            return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
        }

        if (prevTouching && !touching) {
            this._touching = false;

            if (!this._suppressedContact &&
                this._gridTriggerMode === 'tap-or-click' &&
                !this._latched &&
                !this._clickedDuringContact &&
                this._startZone?.kind === 'grid' &&
                this._lastZone?.kind === 'grid' &&
                this._lastZone.tileIndex === this._startZone.tileIndex) {
                const durationMs = timeMs - this._startTimeMs;
                if (durationMs >= 0 &&
                    durationMs <= QUICK_TAP_MAX_MS &&
                    this._maxTravel <= QUICK_TAP_MAX_TRAVEL &&
                    this._startZone.action &&
                    this._startZone.action !== 'none') {
                    this._hadInteraction = true;
                    events.push({
                        type: 'grid-activate',
                        tileIndex: this._startZone.tileIndex,
                        action: this._startZone.action,
                    });
                    events.push({type: 'interaction'});
                }
            }

            shouldAutoClose = this._oneShotOnRelease && this._hadInteraction;
            this._resetContactState();
            this._activeZoneId = null;
            this._activeZoneKind = null;
            this._activeEdge = null;
            this._activeAction = null;
            this._hoveredTileIndex = null;
            this._pointerVisible = false;
            this._prevClicked = false;
            return {events, snapshot: this.getSnapshot(), shouldAutoClose};
        }

        this._prevClicked = clicked;
        return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
    }

    /**
     * Process relative pointer motion in Layer 2 fallback mode.
     * @param {number} dx
     * @param {number} dy
     * @param {number} [refWidth=340]
     * @param {number} [refHeight=220]
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processRelativeMotion(dx, dy, refWidth = 340, refHeight = 220, _timeMs = 0) {
        const safeW = Number.isFinite(refWidth) && refWidth > 0 ? refWidth : 340;
        const safeH = Number.isFinite(refHeight) && refHeight > 0 ? refHeight : 220;
        const stepX = Number.isFinite(dx) ? dx / safeW : 0;
        const stepY = Number.isFinite(dy) ? dy / safeH : 0;

        this._pointerX = clamp01(this._pointerX + stepX);
        this._pointerY = clamp01(this._pointerY + stepY);
        this._pointerVisible = true;

        const zone = hitTestSurface(this._pointerX, this._pointerY, this._layout, {
            activeZoneId: this._activeZoneId,
        });
        this._applyZoneToSnapshot(zone);
        this._hoveredTileIndex = zone.kind === 'grid' ? zone.tileIndex : null;

        return {events: [], snapshot: this.getSnapshot()};
    }

    /**
     * Process relative button press/release in Layer 2 fallback mode.
     * @param {boolean} pressed
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object, shouldAutoClose: boolean}}
     */
    processRelativeClick(pressed, _timeMs = 0) {
        const events = [];
        const isPressed = Boolean(pressed);
        const wasPressed = this._prevRelClicked;
        this._prevRelClicked = isPressed;
        let shouldAutoClose = false;

        if (!wasPressed && isPressed && this._hoveredTileIndex !== null) {
            const tile = (this._layout?.tiles ?? []).find(item => item.tileIndex === this._hoveredTileIndex);
            if (tile && tile.action && tile.action !== 'none') {
                this._hadInteraction = true;
                events.push({
                    type: 'grid-activate',
                    tileIndex: tile.tileIndex,
                    action: tile.action,
                });
                events.push({type: 'interaction'});
                shouldAutoClose = this._oneShotOnRelease;
            }
        }

        return {events, snapshot: this.getSnapshot(), shouldAutoClose};
    }

    /**
     * Process relative scroll events in Layer 2 fallback mode.
     * Vertical scroll maps to the active right (preferred) or left edge.
     * Horizontal scroll maps to the active bottom (preferred) or top edge.
     * @param {number} dx
     * @param {number} dy
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processRelativeScroll(dx, dy, _timeMs = 0) {
        const events = [];
        const safeDx = Number.isFinite(dx) ? dx : 0;
        const safeDy = Number.isFinite(dy) ? dy : 0;
        if (safeDx === 0 && safeDy === 0)
            return {events, snapshot: this.getSnapshot()};

        const edges = this._layout?.edges ?? [];
        let targetEdge = null;
        let rawDelta = 0;

        if (Math.abs(safeDy) >= Math.abs(safeDx)) {
            targetEdge = edges.find(edge => edge.edge === 'right') ??
                edges.find(edge => edge.edge === 'left') ??
                null;
            rawDelta = -safeDy * RELATIVE_SCROLL_SCALE * this._sliderSensitivity;
        } else {
            targetEdge = edges.find(edge => edge.edge === 'bottom') ??
                edges.find(edge => edge.edge === 'top') ??
                null;
            rawDelta = safeDx * RELATIVE_SCROLL_SCALE * this._sliderSensitivity;
        }

        if (!targetEdge)
            return {events, snapshot: this.getSnapshot()};

        this._applyZoneToSnapshot({
            kind: 'edge',
            id: targetEdge.id,
            edge: targetEdge.edge,
            axis: targetEdge.axis,
            action: targetEdge.action,
        });

        const spec = getEdgeActionSpec(targetEdge.action);
        if (spec.kind === 'continuous' && rawDelta !== 0) {
            events.push({
                type: 'continuous',
                zoneId: targetEdge.id,
                edge: targetEdge.edge,
                action: targetEdge.action,
                delta: rawDelta,
            });
            events.push({type: 'interaction'});
        } else if (spec.kind === 'stepped' && rawDelta !== 0) {
            this._scrollStepAccum += rawDelta;
            while (Math.abs(this._scrollStepAccum) >= STEP_THRESHOLD) {
                const step = this._scrollStepAccum > 0 ? 1 : -1;
                this._scrollStepAccum -= step * STEP_THRESHOLD;
                events.push({
                    type: 'step',
                    zoneId: targetEdge.id,
                    edge: targetEdge.edge,
                    action: targetEdge.action,
                    step,
                });
                events.push({type: 'interaction'});
            }
        }

        return {events, snapshot: this.getSnapshot()};
    }

    /**
     * Process unclamped 1-finger relative motion in zero-root Gesture mode.
     * Vertical motion maps to the right edge action (fallback: left edge).
     * Physical UP (dy < 0) produces a positive delta.
     * @param {number} dx
     * @param {number} dy
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processGestureMotion(dx, dy, _timeMs = 0) {
        const events = [];
        const safeDx = Number.isFinite(dx) ? dx : 0;
        const safeDy = Number.isFinite(dy) ? dy : 0;
        if (Math.abs(safeDy) < 0.1 || Math.abs(safeDy) < Math.abs(safeDx) * 0.5)
            return {events, snapshot: this.getSnapshot()};

        this._pointerVisible = false;
        this._hoveredTileIndex = null;

        const edges = this._layout?.edges ?? [];
        const targetEdge = edges.find(edge => edge.edge === 'right') ??
            edges.find(edge => edge.edge === 'left') ??
            null;
        if (!targetEdge)
            return {events, snapshot: this.getSnapshot()};

        this._gestureMotionAccumY += -safeDy;
        if (Math.abs(this._gestureMotionAccumY) < GESTURE_MOTION_DEADZONE && this._activeEdge !== targetEdge.edge)
            return {events, snapshot: this.getSnapshot()};

        const consumedDy = this._activeEdge === targetEdge.edge ? -safeDy : this._gestureMotionAccumY;
        this._gestureMotionAccumY = 0;
        const rawDelta = consumedDy * GESTURE_MOTION_SCALE * this._sliderSensitivity;

        this._applyZoneToSnapshot({
            kind: 'edge',
            id: targetEdge.id,
            edge: targetEdge.edge,
            axis: targetEdge.axis,
            action: targetEdge.action,
        });

        this._emitMappedEdgeAction(targetEdge, rawDelta, events);
        return {events, snapshot: this.getSnapshot()};
    }

    /**
     * Process 2-finger smooth scroll in zero-root Gesture mode (already normalized
     * so physical UP yields dy < 0 and physical RIGHT yields dx > 0).
     * Vertical maps to left edge action (default brightness); horizontal maps to
     * bottom edge action (default workspace).
     * @param {number} dx
     * @param {number} dy
     * @param {number} [timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processGestureScroll(dx, dy, timeMs = 0) {
        const events = [];
        const safeDx = Number.isFinite(dx) ? dx : 0;
        const safeDy = Number.isFinite(dy) ? dy : 0;
        if (safeDx === 0 && safeDy === 0)
            return {events, snapshot: this.getSnapshot()};

        this._pointerVisible = false;
        this._hoveredTileIndex = null;

        if (timeMs === 0 || (this._gestureLastScrollMs > 0 && timeMs - this._gestureLastScrollMs > GESTURE_SCROLL_AXIS_RESET_MS))
            this._gestureScrollAxis = null;
        this._gestureLastScrollMs = timeMs;

        if (!this._gestureScrollAxis)
            this._gestureScrollAxis = Math.abs(safeDy) >= Math.abs(safeDx) ? 'vertical' : 'horizontal';

        const edges = this._layout?.edges ?? [];
        let targetEdge = null;
        let rawDelta = 0;
        if (this._gestureScrollAxis === 'vertical') {
            targetEdge = edges.find(edge => edge.edge === 'left') ??
                edges.find(edge => edge.edge === 'right') ??
                null;
            rawDelta = -safeDy * RELATIVE_SCROLL_SCALE * this._sliderSensitivity;
        } else {
            targetEdge = edges.find(edge => edge.edge === 'bottom') ??
                edges.find(edge => edge.edge === 'top') ??
                null;
            rawDelta = safeDx * RELATIVE_SCROLL_SCALE * this._sliderSensitivity;
        }

        if (!targetEdge)
            return {events, snapshot: this.getSnapshot()};

        this._applyZoneToSnapshot({
            kind: 'edge',
            id: targetEdge.id,
            edge: targetEdge.edge,
            axis: targetEdge.axis,
            action: targetEdge.action,
        });

        this._emitMappedEdgeAction(targetEdge, rawDelta, events);
        return {events, snapshot: this.getSnapshot()};
    }

    /**
     * Process 3/4-finger touchpad swipe events in zero-root Gesture mode.
     * Horizontal swipe triggers top-edge stepped action (default media-track).
     * Vertical swipe on end triggers media play/pause.
     * @param {'begin'|'update'|'end'|'cancel'} phase
     * @param {number} _fingers
     * @param {number} dx
     * @param {number} dy
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processGestureSwipe(phase, _fingers, dx, dy, _timeMs = 0) {
        const events = [];
        this._pointerVisible = false;
        this._hoveredTileIndex = null;

        if (phase === 'begin' || phase === 'cancel') {
            this._gestureSwipeAccumX = 0;
            this._gestureSwipeAccumY = 0;
            this._gestureSwipeTriggered = false;
            return {events, snapshot: this.getSnapshot()};
        }

        const safeDx = Number.isFinite(dx) ? dx : 0;
        const safeDy = Number.isFinite(dy) ? dy : 0;
        this._gestureSwipeAccumX += safeDx;
        this._gestureSwipeAccumY += safeDy;

        const edges = this._layout?.edges ?? [];
        const topEdge = edges.find(edge => edge.edge === 'top') ??
            edges.find(edge => edge.edge === 'bottom') ??
            null;

        if (phase === 'update') {
            if (Math.abs(this._gestureSwipeAccumX) >= GESTURE_SWIPE_STEP_PX &&
                Math.abs(this._gestureSwipeAccumX) > Math.abs(this._gestureSwipeAccumY)) {
                const step = this._gestureSwipeAccumX > 0 ? 1 : -1;
                this._gestureSwipeAccumX -= step * GESTURE_SWIPE_STEP_PX;
                this._gestureSwipeTriggered = true;

                if (topEdge) {
                    this._applyZoneToSnapshot({
                        kind: 'edge',
                        id: topEdge.id,
                        edge: topEdge.edge,
                        axis: topEdge.axis,
                        action: topEdge.action,
                    });
                    const spec = getEdgeActionSpec(topEdge.action);
                    if (spec.kind === 'stepped') {
                        events.push({
                            type: 'step',
                            zoneId: topEdge.id,
                            edge: topEdge.edge,
                            action: topEdge.action,
                            step,
                        });
                        events.push({type: 'interaction'});
                    } else if (spec.kind === 'continuous') {
                        events.push({
                            type: 'continuous',
                            zoneId: topEdge.id,
                            edge: topEdge.edge,
                            action: topEdge.action,
                            delta: step * 0.1,
                        });
                        events.push({type: 'interaction'});
                    }
                }
            }
            return {events, snapshot: this.getSnapshot()};
        }

        if (phase === 'end') {
            if (!this._gestureSwipeTriggered &&
                Math.abs(this._gestureSwipeAccumY) >= GESTURE_SWIPE_VERTICAL_PX &&
                Math.abs(this._gestureSwipeAccumY) > Math.abs(this._gestureSwipeAccumX)) {
                events.push({
                    type: 'grid-activate',
                    tileIndex: 3,
                    action: 'media-play-pause',
                });
                events.push({type: 'interaction'});
            }
            this._gestureSwipeAccumX = 0;
            this._gestureSwipeAccumY = 0;
            this._gestureSwipeTriggered = false;
        }

        return {events, snapshot: this.getSnapshot()};
    }

    /**
     * Process primary click in zero-root Gesture mode.
     * Activates the currently hovered tile if any, otherwise tile 0 (default mic-mute).
     * @param {boolean} pressed
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object, shouldAutoClose: boolean}}
     */
    processGestureClick(pressed, _timeMs = 0) {
        const events = [];
        const isPressed = Boolean(pressed);
        const wasPressed = this._prevRelClicked;
        this._prevRelClicked = isPressed;
        let shouldAutoClose = false;

        if (!wasPressed && isPressed) {
            const tiles = this._layout?.tiles ?? [];
            const tile = (this._hoveredTileIndex !== null
                ? tiles.find(item => item.tileIndex === this._hoveredTileIndex)
                : null) ?? tiles[0] ?? null;
            if (tile && tile.action && tile.action !== 'none') {
                this._hadInteraction = true;
                events.push({
                    type: 'grid-activate',
                    tileIndex: tile.tileIndex,
                    action: tile.action,
                });
                events.push({type: 'interaction'});
                shouldAutoClose = this._oneShotOnRelease;
            }
        }

        return {events, snapshot: this.getSnapshot(), shouldAutoClose};
    }

    /**
     * Emit continuous or stepped event for a mapped edge action in Gesture mode.
     * @param {object} targetEdge
     * @param {number} rawDelta
     * @param {Array<object>} events
     */
    _emitMappedEdgeAction(targetEdge, rawDelta, events) {
        const spec = getEdgeActionSpec(targetEdge.action);
        if (spec.kind === 'continuous' && rawDelta !== 0) {
            events.push({
                type: 'continuous',
                zoneId: targetEdge.id,
                edge: targetEdge.edge,
                action: targetEdge.action,
                delta: rawDelta,
            });
            events.push({type: 'interaction'});
        } else if (spec.kind === 'stepped' && rawDelta !== 0) {
            this._scrollStepAccum += rawDelta;
            while (Math.abs(this._scrollStepAccum) >= STEP_THRESHOLD) {
                const step = this._scrollStepAccum > 0 ? 1 : -1;
                this._scrollStepAccum -= step * STEP_THRESHOLD;
                events.push({
                    type: 'step',
                    zoneId: targetEdge.id,
                    edge: targetEdge.edge,
                    action: targetEdge.action,
                    step,
                });
                events.push({type: 'interaction'});
            }
        }
    }

    /**
     * Copy hit-test zone identity into snapshot fields.
     * @param {object} zone
     */
    _applyZoneToSnapshot(zone) {
        if (!zone || zone.kind === 'deadzone') {
            this._activeZoneId = 'deadzone';
            this._activeZoneKind = 'deadzone';
            this._activeEdge = null;
            this._activeAction = null;
            return;
        }

        this._activeZoneId = zone.id;
        this._activeZoneKind = zone.kind;
        this._activeEdge = zone.kind === 'edge' ? zone.edge : null;
        this._activeAction = zone.action ?? null;
    }

    /**
     * Emit continuous or stepped events for a latched edge slider.
     * @param {object} edgeZone
     * @param {number} dx
     * @param {number} dy
     * @param {Array<object>} events
     */
    _emitEdgeDelta(edgeZone, dx, dy, events) {
        const delta = edgeZone.axis === 'vertical'
            ? -dy * this._sliderSensitivity
            : dx * this._sliderSensitivity;

        if (delta === 0)
            return;

        const spec = getEdgeActionSpec(edgeZone.action);
        if (spec.kind === 'continuous') {
            this._hadInteraction = true;
            events.push({
                type: 'continuous',
                zoneId: edgeZone.id,
                edge: edgeZone.edge,
                action: edgeZone.action,
                delta,
            });
            return;
        }

        if (spec.kind === 'stepped') {
            this._stepAccum += delta;
            while (Math.abs(this._stepAccum) >= STEP_THRESHOLD) {
                const step = this._stepAccum > 0 ? 1 : -1;
                this._stepAccum -= step * STEP_THRESHOLD;
                this._hadInteraction = true;
                events.push({
                    type: 'step',
                    zoneId: edgeZone.id,
                    edge: edgeZone.edge,
                    action: edgeZone.action,
                    step,
                });
            }
        }
    }
}
