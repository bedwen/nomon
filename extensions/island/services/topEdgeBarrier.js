/**
 * services/topEdgeBarrier.js
 *
 * Single responsibility: detect pointer arrival at the top-center primary
 * monitor edge during fullscreen using a dual-trigger architecture:
 * 1. Primary Hover Hotzone: a transparent reactive St.Widget strip at y = monitor.y
 *    with a brief dwell timer (handles gentle approaches, diagonal motion, and
 *    absolute pointing devices such as VMs/tablets).
 * 2. Co-Primary Instant Push Trigger: a Meta.Barrier connected directly to its
 *    'hit' signal (fires immediately on upward push with 0ms dwell and cancels
 *    any pending hover dwell timer so both paths never double-fire).
 *
 * Multi-monitor & HiDPI safety:
 * - Scales all horizontal margins, padding, minimum widths, and strip height
 *   by the active display scale factor.
 * - Keeps safe horizontal margins from left/right primary monitor edges so
 *   horizontally adjacent monitors and the top-left hot corner are untouched.
 * - Subtracts any horizontal span covered by a monitor positioned directly
 *   above the primary monitor so vertical pointer travel between stacked
 *   monitors is never blocked.
 */

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {resolveMonitorScaleFactor} from '../logic/pillStyleLogic.js';
import {
    computeTopEdgeSegment,
    isPointerInTopEdgeSegment,
} from '../logic/topEdgeGeometry.js';

const SENSOR_PADDING_X = 24;
const EDGE_MARGIN_X = 64;
const ADJACENT_MONITOR_MARGIN_X = 16;
const MIN_BARRIER_WIDTH = 48;
const HOVER_STRIP_HEIGHT = 6;
const HOVER_DWELL_MS = 80;
const MOUSE_BUTTON_MASK =
    Clutter.ModifierType.BUTTON1_MASK |
    Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

export class TopEdgeBarrier {
    constructor(tracker, {onTrigger}) {
        this._tracker = tracker;
        this._onTrigger = onTrigger;
        this._enabled = false;
        this._compactWidth = 0;
        this._scaleFactor = 1;

        this._barrier = null;
        this._hoverStrip = null;
        this._barrierScope = null;
        this._hoverDwellTimer = 0;
        this._activeSegment = null;
        this._signature = '';
        this._destroyed = false;

        tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            if (!this._destroyed)
                this._rebuild();
        });

        tracker.addCleanup(() => this.destroy());
    }

    _canUseChrome() {
        return Boolean(
            !this._destroyed &&
            !this._tracker?.disposed &&
            Main.layoutManager &&
            !isObjectDisposed(Main.layoutManager.uiGroup) &&
            !isObjectDisposed(global.stage)
        );
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._enabled = false;
        this._onTrigger = null;
        this._destroyBarrier();
    }

    setEnabled(enabled) {
        if (this._destroyed)
            return;

        const nextEnabled = Boolean(enabled);
        if (this._enabled === nextEnabled)
            return;

        this._enabled = nextEnabled;
        this._rebuild();
    }

    syncGeometry(compactWidth, scaleFactor = this._scaleFactor) {
        if (this._destroyed)
            return;

        const nextWidth = Number.isFinite(compactWidth) && compactWidth > 0
            ? Math.round(compactWidth)
            : 0;
        const nextScale = Number.isFinite(scaleFactor) && scaleFactor > 0
            ? scaleFactor
            : 1;

        if (this._compactWidth === nextWidth && this._scaleFactor === nextScale)
            return;

        this._compactWidth = nextWidth;
        this._scaleFactor = nextScale;
        if (this._enabled)
            this._rebuild();
    }

    getSegment() {
        if (this._destroyed)
            return null;
        return this._activeSegment ?? this._computeBarrierSegment();
    }

    _isNormalActionMode() {
        return (Main.actionMode & Shell.ActionMode.NORMAL) !== 0;
    }

    _isMouseButtonHeld(event = null) {
        let state = 0;
        if (typeof event?.get_state === 'function') {
            state = event.get_state();
        } else if (typeof global.get_pointer === 'function') {
            const [, , mods] = global.get_pointer();
            state = mods ?? 0;
        }
        return (state & MOUSE_BUTTON_MASK) !== 0;
    }

    _isPointerStillInSegment() {
        if (!this._activeSegment)
            return false;
        if (typeof global.get_pointer !== 'function')
            return true;

        const [px, py] = global.get_pointer();
        return isPointerInTopEdgeSegment(px, py, this._activeSegment);
    }

    _cancelHoverDwell() {
        if (this._hoverDwellTimer) {
            this._tracker?.removeSource(this._hoverDwellTimer);
            this._hoverDwellTimer = 0;
        }
    }

    _armHoverDwell(event = null) {
        if (!this._enabled || !this._isNormalActionMode() || this._isMouseButtonHeld(event)) {
            this._cancelHoverDwell();
            return;
        }

        // Keep an already-running dwell timer alive while the pointer drifts
        // gently along the top edge so small horizontal motion never resets it.
        if (this._hoverDwellTimer)
            return;

        this._hoverDwellTimer = this._tracker.timeout(HOVER_DWELL_MS, () => {
            this._hoverDwellTimer = 0;
            if (!this._enabled ||
                !this._isNormalActionMode() ||
                this._isMouseButtonHeld() ||
                !this._isPointerStillInSegment())
                return false;
            this._trigger();
            return false;
        });
    }

    _trigger() {
        this._cancelHoverDwell();
        if (!this._enabled)
            return;
        this._onTrigger?.();
    }

    _computeBarrierSegment() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || monitor.width <= 0)
            return null;

        const scale = resolveMonitorScaleFactor({
            monitor,
            stageScaleFactor: this._scaleFactor,
        });
        const sensorPaddingX = Math.round(SENSOR_PADDING_X * scale);
        const edgeMarginX = Math.round(EDGE_MARGIN_X * scale);
        const adjacentMarginX = Math.round(ADJACENT_MONITOR_MARGIN_X * scale);
        const minBarrierWidth = Math.round(MIN_BARRIER_WIDTH * scale);
        const stripHeight = Math.max(2, Math.round(HOVER_STRIP_HEIGHT * scale));

        return computeTopEdgeSegment({
            primaryMonitor: monitor,
            monitors: Main.layoutManager.monitors ?? [monitor],
            compactWidth: this._compactWidth,
            scaleFactor: 1,
            sensorPaddingX,
            edgeMarginX,
            adjacentMarginX,
            minBarrierWidth,
            hoverStripHeight: stripHeight,
        });
    }

    _rebuild() {
        if (!this._enabled || !this._canUseChrome()) {
            this._destroyBarrier();
            return;
        }

        if (this._hoverStrip && isObjectDisposed(this._hoverStrip)) {
            this._hoverStrip = null;
            this._signature = '';
        }

        const segment = this._computeBarrierSegment();
        if (!segment) {
            this._destroyBarrier();
            return;
        }

        const {x1, x2, y, height} = segment;
        const stripWidth = Math.max(1, Math.round(x2 - x1));
        const stripHeight = Math.max(2, Math.round(height));
        const signature = `${x1}:${x2}:${y}:${stripHeight}`;
        if ((this._hoverStrip || this._barrier) && signature === this._signature)
            return;

        this._destroyBarrier();
        this._activeSegment = segment;
        this._barrierScope = this._tracker.createScope();

        // 1. Primary Hover Hotzone (fully pickable transparent reactive strip
        //    at y = monitor.y; avoids opacity: 0 which Clutter/Wayland can skip
        //    during hit-testing).
        try {
            const strip = new St.Widget({
                reactive: true,
                opacity: 255,
                style: 'background-color: transparent;',
                x: x1,
                y,
                width: stripWidth,
                height: stripHeight,
                visible: true,
            });
            this._hoverStrip = strip;
            const chromeOptions = {
                affectsStruts: false,
                trackFullscreen: false,
            };
            if (typeof Main.layoutManager.addTopChrome === 'function') {
                Main.layoutManager.addTopChrome(this._hoverStrip, chromeOptions);
            } else {
                Main.layoutManager.addChrome(this._hoverStrip, chromeOptions);
                const stripParent = this._hoverStrip.get_parent?.();
                if (typeof stripParent?.set_child_above_sibling === 'function')
                    stripParent.set_child_above_sibling(this._hoverStrip, null);
            }

            this._barrierScope.connect(strip, 'destroy', () => {
                if (this._hoverStrip === strip)
                    this._hoverStrip = null;
                this._cancelHoverDwell();
                const scope = this._barrierScope;
                this._barrierScope = null;
                scope?.dispose();
                this._destroyMetaBarrier();
                this._activeSegment = null;
                this._signature = '';
            });

            this._barrierScope.connect(strip, 'enter-event', (_actor, event) => {
                this._armHoverDwell(event);
                return Clutter.EVENT_PROPAGATE;
            });

            this._barrierScope.connect(strip, 'motion-event', (_actor, event) => {
                this._armHoverDwell(event);
                return Clutter.EVENT_PROPAGATE;
            });

            this._barrierScope.connect(strip, 'leave-event', () => {
                this._cancelHoverDwell();
                return Clutter.EVENT_PROPAGATE;
            });
        } catch {
            this._destroyHoverStrip();
        }

        // 2. Fullscreen-only Wayland motion fallback on global.stage:
        //    Ensures gentle pointer arrival at y = monitor.y..monitor.y+height
        //    is detected even if a fullscreen Wayland surface prevents
        //    enter-event delivery on the chrome strip. Scoped strictly to
        //    _barrierScope so it is completely disconnected outside fullscreen.
        if (global.stage) {
            this._barrierScope.connect(global.stage, 'captured-event', (_actor, event) => {
                if (!this._enabled || event.type() !== Clutter.EventType.MOTION)
                    return Clutter.EVENT_PROPAGATE;

                const [px, py] = event.get_coords();
                if (isPointerInTopEdgeSegment(px, py, this._activeSegment))
                    this._armHoverDwell(event);
                else if (this._hoverDwellTimer)
                    this._cancelHoverDwell();

                return Clutter.EVENT_PROPAGATE;
            });
        }

        // 3. Co-Primary Instant Push Trigger (Meta.Barrier::hit with 0ms dwell)
        try {
            this._barrier = new Meta.Barrier({
                backend: global.backend,
                x1,
                x2,
                y1: y,
                y2: y,
                // POSITIVE_Y allows downward motion and triggers on upward (-Y) push into y
                directions: Meta.BarrierDirection.POSITIVE_Y,
            });
            this._barrierScope.connect(this._barrier, 'hit', () => {
                if (!this._enabled || !this._isNormalActionMode() || this._isMouseButtonHeld())
                    return;
                this._trigger();
            });
        } catch {
            this._destroyMetaBarrier();
        }

        if (!this._hoverStrip && !this._barrier) {
            this._destroyBarrier();
            return;
        }

        this._signature = signature;
    }

    _destroyHoverStrip() {
        if (!this._hoverStrip)
            return;

        const strip = this._hoverStrip;
        this._hoverStrip = null;
        if (isObjectDisposed(strip))
            return;

        try {
            strip.visible = false;
            strip.reactive = false;
        } catch {
            // Strip already destroyed
        }
        if (!isObjectDisposed(Main.layoutManager?.uiGroup) && strip.get_parent?.()) {
            try {
                Main.layoutManager.removeChrome(strip);
            } catch {
                // Chrome already removed
            }
        }
        if (!isObjectDisposed(strip)) {
            try {
                strip.destroy();
            } catch {
                // Strip already destroyed
            }
        }
    }

    _destroyMetaBarrier() {
        if (!this._barrier)
            return;

        const barrier = this._barrier;
        this._barrier = null;
        if (isObjectDisposed(barrier))
            return;

        try {
            barrier.destroy();
        } catch {
            // Barrier already released with the display
        }
    }

    _destroyBarrier() {
        this._cancelHoverDwell();
        this._barrierScope?.dispose();
        this._barrierScope = null;
        this._destroyHoverStrip();
        this._destroyMetaBarrier();
        this._activeSegment = null;
        this._signature = '';
    }
}
