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
const GESTURE_PINCH_IN_THRESHOLD = 0.78;
const GESTURE_PINCH_OUT_THRESHOLD = 1.25;
const GESTURE_SCROLL_AXIS_RESET_MS = 180;
const LAYER2_BROWSE_SCALE_X = 240;
const LAYER2_BROWSE_SCALE_Y = 170;
const TWO_FINGER_CLOSE_SWIPE_Y = 0.08;
const VALID_TWO_FINGER_ACTIONS = new Set(['none', 'media-seek', 'close']);

/**
 * Translates raw touchpad contact frames or relative pointer/scroll events into semantic actions.
 */
export class GestureStateMachine {
    /**
     * @param {object} layout
     * @param {{
     *   sliderSensitivity?: number,
     *   gridTriggerMode?: string,
     *   oneShotOnRelease?: boolean,
     *   autoCloseOnTile?: boolean,
     *   edgeInverts?: {left?: boolean, right?: boolean, top?: boolean, bottom?: boolean},
     *   edgeClickActions?: {left?: string, right?: string, top?: string, bottom?: string},
     *   twoFingerAction?: 'none'|'media-seek'|'close',
     *   layer2SwipeUpAction?: string,
     *   layer2SwipeDownAction?: string,
     *   layer2FourFingerSwipeUpAction?: string,
     *   layer2FourFingerSwipeDownAction?: string,
     *   layer2PinchInAction?: string,
     *   layer2PinchOutAction?: string,
     * }} [options]
     */
    constructor(layout, options = {}) {
        this._layout = layout;
        this._sliderSensitivity = 1.2;
        this._gridTriggerMode = 'click';
        this._oneShotOnRelease = false;
        this._autoCloseOnTile = false;
        this._edgeInverts = {left: false, right: false, top: false, bottom: false};
        this._edgeClickActions = {left: 'none', right: 'none', top: 'none', bottom: 'none'};
        this._twoFingerAction = 'none';
        this._layer2SwipeUpAction = 'media-play-pause';
        this._layer2SwipeDownAction = 'none';
        this._layer2FourFingerSwipeUpAction = 'none';
        this._layer2FourFingerSwipeDownAction = 'none';
        this._layer2PinchInAction = 'none';
        this._layer2PinchOutAction = 'none';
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
        if (typeof options.autoCloseOnTile === 'boolean')
            this._autoCloseOnTile = options.autoCloseOnTile;
        if (options.edgeInverts && typeof options.edgeInverts === 'object') {
            this._edgeInverts = {
                left: Boolean(options.edgeInverts.left),
                right: Boolean(options.edgeInverts.right),
                top: Boolean(options.edgeInverts.top),
                bottom: Boolean(options.edgeInverts.bottom),
            };
        }
        if (options.edgeClickActions && typeof options.edgeClickActions === 'object') {
            this._edgeClickActions = {
                left: typeof options.edgeClickActions.left === 'string' ? options.edgeClickActions.left : 'none',
                right: typeof options.edgeClickActions.right === 'string' ? options.edgeClickActions.right : 'none',
                top: typeof options.edgeClickActions.top === 'string' ? options.edgeClickActions.top : 'none',
                bottom: typeof options.edgeClickActions.bottom === 'string' ? options.edgeClickActions.bottom : 'none',
            };
        }
        if (VALID_TWO_FINGER_ACTIONS.has(options.twoFingerAction))
            this._twoFingerAction = options.twoFingerAction;
        if (typeof options.layer2SwipeUpAction === 'string')
            this._layer2SwipeUpAction = options.layer2SwipeUpAction;
        if (typeof options.layer2SwipeDownAction === 'string')
            this._layer2SwipeDownAction = options.layer2SwipeDownAction;
        if (typeof options.layer2FourFingerSwipeUpAction === 'string')
            this._layer2FourFingerSwipeUpAction = options.layer2FourFingerSwipeUpAction;
        if (typeof options.layer2FourFingerSwipeDownAction === 'string')
            this._layer2FourFingerSwipeDownAction = options.layer2FourFingerSwipeDownAction;
        if (typeof options.layer2PinchInAction === 'string')
            this._layer2PinchInAction = options.layer2PinchInAction;
        if (typeof options.layer2PinchOutAction === 'string')
            this._layer2PinchOutAction = options.layer2PinchOutAction;
    }

    /**
     * Return direction multiplier (+1 or -1) for an edge slider.
     * @param {string|null|undefined} edgeName
     * @returns {1|-1}
     */
    _edgeSign(edgeName) {
        return edgeName && this._edgeInverts?.[edgeName] ? -1 : 1;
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
        this._gestureSwipeFingers = 3;
        this._gesturePinchTriggered = false;
        this._gestureScrollAxis = null;
        this._gestureLastScrollMs = 0;
        this._layer2TileBrowse = false;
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
        this._hadTileActivation = false;
        this._suppressedContact = false;
        this._lastZone = null;
        this._twoFingerActive = false;
        this._twoFingerLatched = false;
        this._twoFingerStartX = 0;
        this._twoFingerStartY = 0;
        this._twoFingerPrevX = 0;
        this._twoFingerPrevY = 0;
        this._twoFingerStartMs = 0;
        this._twoFingerMaxTravel = 0;
    }

    /**
     * Process a physical two-finger gesture in Layer 1 mode.
     * @param {number} x
     * @param {number} y
     * @param {number} timeMs
     * @param {Array<object>} events
     * @returns {boolean} True when the overlay should auto-close immediately.
     */
    _handleTwoFingerFrame(x, y, timeMs, events) {
        if (!this._twoFingerActive) {
            this._twoFingerActive = true;
            this._twoFingerLatched = false;
            this._twoFingerStartX = x;
            this._twoFingerStartY = y;
            this._twoFingerPrevX = x;
            this._twoFingerPrevY = y;
            this._twoFingerStartMs = timeMs;
            this._twoFingerMaxTravel = 0;
            return false;
        }

        const tfDx = x - this._twoFingerPrevX;
        this._twoFingerPrevX = x;
        this._twoFingerPrevY = y;

        const travel = Math.hypot(x - this._twoFingerStartX, y - this._twoFingerStartY);
        if (travel > this._twoFingerMaxTravel)
            this._twoFingerMaxTravel = travel;

        if (this._twoFingerAction === 'media-seek') {
            if (this._twoFingerLatched || Math.abs(x - this._twoFingerStartX) >= EDGE_LATCH_TRAVEL) {
                this._twoFingerLatched = true;
                this._hadInteraction = true;
                this._activeZoneId = 'two-finger';
                this._activeZoneKind = 'two-finger';
                this._activeEdge = null;
                this._activeAction = 'media-seek';
                if (tfDx !== 0) {
                    events.push({
                        type: 'continuous',
                        zoneId: 'two-finger',
                        action: 'media-seek',
                        delta: tfDx * this._sliderSensitivity * 1.5,
                    });
                    events.push({type: 'interaction'});
                }
            }
            return false;
        }

        if (this._twoFingerAction === 'close' && !this._twoFingerLatched &&
            (y - this._twoFingerStartY) >= TWO_FINGER_CLOSE_SWIPE_Y) {
            this._twoFingerLatched = true;
            events.push({type: 'interaction'});
            return true;
        }

        return false;
    }

    /**
     * Try triggering a stationary edge-click shortcut when clicking an edge zone.
     * @param {object} zone
     * @param {Array<object>} events
     * @returns {boolean}
     */
    _tryTriggerEdgeClick(zone, events) {
        if (!zone || zone.kind !== 'edge')
            return false;
        const clickAction = this._edgeClickActions?.[zone.edge] ?? 'none';
        if (!clickAction || clickAction === 'none')
            return false;
        this._clickedDuringContact = true;
        this._hadInteraction = true;
        this._hadTileActivation = true;
        events.push({
            type: 'grid-activate',
            tileIndex: -1,
            edge: zone.edge,
            action: clickAction,
        });
        events.push({type: 'interaction'});
        return true;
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

            if (fingers >= 2) {
                this._handleTwoFingerFrame(x, y, timeMs, events);
                this._prevClicked = clicked;
                return {events, snapshot: this.getSnapshot(), shouldAutoClose: false};
            }

            if (startZone.kind === 'grid') {
                this._hoveredTileIndex = startZone.tileIndex;
                this._hadInteraction = true;
                events.push({type: 'interaction'});
            }

            if (clicked && !prevClicked) {
                if (startZone.kind === 'grid') {
                    this._clickedDuringContact = true;
                    if (startZone.action && startZone.action !== 'none') {
                        this._hadInteraction = true;
                        this._hadTileActivation = true;
                        events.push({
                            type: 'grid-activate',
                            tileIndex: startZone.tileIndex,
                            action: startZone.action,
                        });
                        events.push({type: 'interaction'});
                    }
                } else if (startZone.kind === 'edge') {
                    this._tryTriggerEdgeClick(startZone, events);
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
                    if (this._handleTwoFingerFrame(x, y, timeMs, events)) {
                        this._prevClicked = clicked;
                        return {events, snapshot: this.getSnapshot(), shouldAutoClose: true};
                    }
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
                        this._hadTileActivation = true;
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
                if (!prevClicked && clicked && zone.kind === 'edge')
                    this._tryTriggerEdgeClick(zone, events);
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
                    this._hadTileActivation = true;
                    events.push({
                        type: 'grid-activate',
                        tileIndex: this._startZone.tileIndex,
                        action: this._startZone.action,
                    });
                    events.push({type: 'interaction'});
                }
            }

            const twoFingerTapClose =
                !this._suppressedContact &&
                this._twoFingerAction === 'close' &&
                this._twoFingerActive &&
                !this._twoFingerLatched &&
                (timeMs - this._twoFingerStartMs) >= 0 &&
                (timeMs - this._twoFingerStartMs) <= QUICK_TAP_MAX_MS &&
                this._twoFingerMaxTravel <= QUICK_TAP_MAX_TRAVEL;

            shouldAutoClose =
                (this._oneShotOnRelease && this._hadInteraction) ||
                (this._autoCloseOnTile && this._hadTileActivation) ||
                twoFingerTapClose;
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
                shouldAutoClose = this._oneShotOnRelease || this._autoCloseOnTile;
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
            rawDelta = -safeDy * RELATIVE_SCROLL_SCALE * this._sliderSensitivity * this._edgeSign(targetEdge?.edge);
        } else {
            targetEdge = edges.find(edge => edge.edge === 'bottom') ??
                edges.find(edge => edge.edge === 'top') ??
                null;
            rawDelta = safeDx * RELATIVE_SCROLL_SCALE * this._sliderSensitivity * this._edgeSign(targetEdge?.edge);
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

        if (!this._layer2TileBrowse &&
            Math.abs(safeDx) > Math.abs(safeDy) * 1.15 &&
            Math.abs(safeDx) >= 1.5 &&
            (this._layout?.tiles?.length ?? 0) > 0) {
            this._layer2TileBrowse = true;
            this._gestureMotionAccumY = 0;
        }

        if (this._layer2TileBrowse) {
            if (Math.abs(safeDy) >= 14 && Math.abs(safeDx) <= 2) {
                this._layer2TileBrowse = false;
            } else {
                const gridRect = this._layout?.gridRect;
                const tiles = this._layout?.tiles ?? [];
                const hasGrid = gridRect && gridRect.w > 0 && gridRect.h > 0 && tiles.length > 0;
                const inset = 0.002;
                const minX = hasGrid ? gridRect.x + inset : 0;
                const maxX = hasGrid ? gridRect.x + gridRect.w - inset : 1;
                const minY = hasGrid ? gridRect.y + inset : 0;
                const maxY = hasGrid ? gridRect.y + gridRect.h - inset : 1;
                const nextX = clamp01(this._pointerX + safeDx / LAYER2_BROWSE_SCALE_X);
                const nextY = clamp01(this._pointerY + safeDy / LAYER2_BROWSE_SCALE_Y);
                this._pointerX = Math.max(minX, Math.min(maxX, nextX));
                this._pointerY = Math.max(minY, Math.min(maxY, nextY));
                this._pointerVisible = true;
                let zone = hitTestSurface(this._pointerX, this._pointerY, this._layout, {
                    activeZoneId: this._activeZoneId,
                });
                if (zone.kind !== 'grid' && hasGrid) {
                    let nearest = tiles[0];
                    let bestDist = Infinity;
                    for (const tile of tiles) {
                        const r = tile.rect;
                        if (!r)
                            continue;
                        const cx = r.x + r.w / 2;
                        const cy = r.y + r.h / 2;
                        const dist = Math.hypot(this._pointerX - cx, this._pointerY - cy);
                        if (dist < bestDist) {
                            bestDist = dist;
                            nearest = tile;
                        }
                    }
                    if (nearest) {
                        zone = {
                            kind: 'grid',
                            id: nearest.id,
                            tileIndex: nearest.tileIndex,
                            row: nearest.row,
                            col: nearest.col,
                            action: nearest.action,
                        };
                    }
                }
                this._applyZoneToSnapshot(zone);
                if (zone.kind === 'grid')
                    this._hoveredTileIndex = zone.tileIndex;
                return {events, snapshot: this.getSnapshot()};
            }
        }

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
        const rawDelta = consumedDy * GESTURE_MOTION_SCALE * this._sliderSensitivity * this._edgeSign(targetEdge.edge);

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
            rawDelta = -safeDy * RELATIVE_SCROLL_SCALE * this._sliderSensitivity * this._edgeSign(targetEdge?.edge);
        } else {
            targetEdge = edges.find(edge => edge.edge === 'bottom') ??
                edges.find(edge => edge.edge === 'top') ??
                null;
            rawDelta = safeDx * RELATIVE_SCROLL_SCALE * this._sliderSensitivity * this._edgeSign(targetEdge?.edge);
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
     * Vertical swipe on end dispatches 3- or 4-finger up/down actions.
     * @param {'begin'|'update'|'end'|'cancel'} phase
     * @param {number} fingers
     * @param {number} dx
     * @param {number} dy
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processGestureSwipe(phase, fingers, dx, dy, _timeMs = 0) {
        const events = [];
        this._pointerVisible = false;
        this._hoveredTileIndex = null;

        if (phase === 'begin' || phase === 'cancel') {
            this._gestureSwipeAccumX = 0;
            this._gestureSwipeAccumY = 0;
            this._gestureSwipeTriggered = false;
            this._gestureSwipeFingers = phase === 'begin' && Number.isFinite(fingers) && fingers >= 4 ? 4 : 3;
            return {events, snapshot: this.getSnapshot()};
        }

        if (Number.isFinite(fingers) && fingers > 0)
            this._gestureSwipeFingers = fingers >= 4 ? 4 : 3;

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
                    const signedStep = step * this._edgeSign(topEdge.edge);
                    if (spec.kind === 'stepped') {
                        events.push({
                            type: 'step',
                            zoneId: topEdge.id,
                            edge: topEdge.edge,
                            action: topEdge.action,
                            step: signedStep,
                        });
                        events.push({type: 'interaction'});
                    } else if (spec.kind === 'continuous') {
                        events.push({
                            type: 'continuous',
                            zoneId: topEdge.id,
                            edge: topEdge.edge,
                            action: topEdge.action,
                            delta: signedStep * 0.1,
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
                const fingerCount = this._gestureSwipeFingers >= 4 ? 4 : 3;
                const isSwipeUp = this._gestureSwipeAccumY < 0;
                let swipeAction;
                if (fingerCount >= 4) {
                    swipeAction = isSwipeUp
                        ? this._layer2FourFingerSwipeUpAction
                        : this._layer2FourFingerSwipeDownAction;
                } else {
                    swipeAction = isSwipeUp
                        ? this._layer2SwipeUpAction
                        : this._layer2SwipeDownAction;
                }
                if (swipeAction && swipeAction !== 'none') {
                    events.push({
                        type: 'grid-activate',
                        tileIndex: -1,
                        action: swipeAction,
                    });
                    events.push({type: 'interaction'});
                }
            }
            this._gestureSwipeAccumX = 0;
            this._gestureSwipeAccumY = 0;
            this._gestureSwipeTriggered = false;
            this._gestureSwipeFingers = 3;
        }

        return {events, snapshot: this.getSnapshot()};
    }

    /**
     * Process touchpad pinch events in zero-root Gesture mode.
     * Triggers pinch-in (scale <= 0.78) or pinch-out (scale >= 1.25) at most once per gesture.
     * @param {'begin'|'update'|'end'|'cancel'} phase
     * @param {number} _fingers
     * @param {number} scale
     * @param {number} [_timeMs=0]
     * @returns {{events: Array<object>, snapshot: object}}
     */
    processGesturePinch(phase, _fingers, scale, _timeMs = 0) {
        const events = [];
        this._pointerVisible = false;
        this._hoveredTileIndex = null;

        if (phase === 'begin' || phase === 'end' || phase === 'cancel') {
            this._gesturePinchTriggered = false;
            return {events, snapshot: this.getSnapshot()};
        }

        if (phase === 'update' && !this._gesturePinchTriggered) {
            const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1.0;
            let pinchAction = null;
            if (safeScale <= GESTURE_PINCH_IN_THRESHOLD)
                pinchAction = this._layer2PinchInAction;
            else if (safeScale >= GESTURE_PINCH_OUT_THRESHOLD)
                pinchAction = this._layer2PinchOutAction;

            if (pinchAction !== null) {
                this._gesturePinchTriggered = true;
                if (pinchAction && pinchAction !== 'none') {
                    events.push({
                        type: 'grid-activate',
                        tileIndex: -1,
                        action: pinchAction,
                    });
                    events.push({type: 'interaction'});
                }
            }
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
                shouldAutoClose = this._oneShotOnRelease || this._autoCloseOnTile;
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
        const delta = (edgeZone.axis === 'vertical' ? -dy : dx) *
            this._sliderSensitivity *
            this._edgeSign(edgeZone.edge);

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
