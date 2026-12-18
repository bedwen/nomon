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

const SENSOR_PADDING_X = 90;
const EDGE_MARGIN_X = 64;
const ADJACENT_MONITOR_MARGIN_X = 16;
const MIN_BARRIER_WIDTH = 48;
const HOVER_STRIP_HEIGHT = 2;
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
        this._signature = '';

        tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            this._rebuild();
        });

        tracker.addCleanup(() => this.destroy());
    }

    destroy() {
        this._enabled = false;
        this._onTrigger = null;
        this._destroyBarrier();
    }

    setEnabled(enabled) {
        const nextEnabled = Boolean(enabled);
        if (this._enabled === nextEnabled)
            return;

        this._enabled = nextEnabled;
        this._rebuild();
    }

    syncGeometry(compactWidth, scaleFactor = this._scaleFactor) {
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

    _cancelHoverDwell() {
        if (this._hoverDwellTimer) {
            this._tracker?.removeSource(this._hoverDwellTimer);
            this._hoverDwellTimer = 0;
        }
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

        const scale = this._scaleFactor;
        const sensorPaddingX = Math.round(SENSOR_PADDING_X * scale);
        const edgeMarginX = Math.round(EDGE_MARGIN_X * scale);
        const adjacentMarginX = Math.round(ADJACENT_MONITOR_MARGIN_X * scale);
        const minBarrierWidth = Math.round(MIN_BARRIER_WIDTH * scale);
        const stripHeight = Math.max(2, Math.round(HOVER_STRIP_HEIGHT * scale));

        const maxSafeWidth = monitor.width - edgeMarginX * 2;
        if (maxSafeWidth < minBarrierWidth)
            return null;

        const desiredWidth = Math.max(this._compactWidth + sensorPaddingX * 2, minBarrierWidth);
        const width = Math.min(desiredWidth, maxSafeWidth);
        const initialX1 = monitor.x + Math.round((monitor.width - width) / 2);
        const initialX2 = initialX1 + width;
        const y = monitor.y;

        let segments = [{x1: initialX1, x2: initialX2}];
        const monitors = Main.layoutManager.monitors ?? [monitor];

        for (const other of monitors) {
            if (!other || other === monitor)
                continue;

            // Only monitors extending above the primary monitor's top edge can be blocked
            if (other.y >= y || other.y + other.height < y)
                continue;

            const blockStart = other.x - adjacentMarginX;
            const blockEnd = other.x + other.width + adjacentMarginX;
            const nextSegments = [];

            for (const seg of segments) {
                if (blockEnd <= seg.x1 || blockStart >= seg.x2) {
                    nextSegments.push(seg);
                } else {
                    if (blockStart > seg.x1)
                        nextSegments.push({x1: seg.x1, x2: blockStart});
                    if (blockEnd < seg.x2)
                        nextSegments.push({x1: blockEnd, x2: seg.x2});
                }
            }

            segments = nextSegments;
            if (segments.length === 0)
                return null;
        }

        const monitorCenterX = monitor.x + monitor.width / 2;
        let best = null;
        for (const seg of segments) {
            const segWidth = seg.x2 - seg.x1;
            if (segWidth < minBarrierWidth)
                continue;

            if (!best) {
                best = seg;
                continue;
            }

            const bestWidth = best.x2 - best.x1;
            if (segWidth > bestWidth) {
                best = seg;
            } else if (segWidth === bestWidth) {
                const segDist = Math.abs((seg.x1 + seg.x2) / 2 - monitorCenterX);
                const bestDist = Math.abs((best.x1 + best.x2) / 2 - monitorCenterX);
                if (segDist < bestDist)
                    best = seg;
            }
        }

        if (!best)
            return null;

        return {x1: best.x1, x2: best.x2, y, height: stripHeight};
    }

    _rebuild() {
        if (!this._enabled) {
            this._destroyBarrier();
            return;
        }

        const segment = this._computeBarrierSegment();
        if (!segment) {
            this._destroyBarrier();
            return;
        }

        const {x1, x2, y, height} = segment;
        const signature = `${x1}:${x2}:${y}:${height}`;
        if ((this._hoverStrip || this._barrier) && signature === this._signature)
            return;

        this._destroyBarrier();
        this._barrierScope = this._tracker.createScope();

        // 1. Primary Hover Hotzone (transparent reactive strip at y = monitor.y)
        try {
            this._hoverStrip = new St.Widget({
                reactive: true,
                opacity: 0,
                x: x1,
                y,
                width: Math.max(1, x2 - x1),
                height,
                visible: true,
            });
            Main.layoutManager.addChrome(this._hoverStrip, {
                affectsStruts: false,
                trackFullscreen: false,
            });

            this._barrierScope.connect(this._hoverStrip, 'enter-event', (_actor, event) => {
                if (!this._enabled || !this._isNormalActionMode() || this._isMouseButtonHeld(event))
                    return Clutter.EVENT_PROPAGATE;

                this._cancelHoverDwell();
                this._hoverDwellTimer = this._tracker.timeout(HOVER_DWELL_MS, () => {
                    this._hoverDwellTimer = 0;
                    if (!this._enabled || !this._isNormalActionMode() || this._isMouseButtonHeld())
                        return false;
                    this._trigger();
                    return false;
                });
                return Clutter.EVENT_PROPAGATE;
            });

            this._barrierScope.connect(this._hoverStrip, 'leave-event', () => {
                this._cancelHoverDwell();
                return Clutter.EVENT_PROPAGATE;
            });
        } catch {
            this._destroyHoverStrip();
        }

        // 2. Co-Primary Instant Push Trigger (Meta.Barrier::hit with 0ms dwell)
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
        try {
            strip.visible = false;
            strip.reactive = false;
        } catch {
            // Strip already destroyed
        }
        try {
            Main.layoutManager.removeChrome(strip);
        } catch {
            // Chrome already removed
        }
        try {
            strip.destroy();
        } catch {
            // Strip already destroyed
        }
    }

    _destroyMetaBarrier() {
        if (!this._barrier)
            return;

        const barrier = this._barrier;
        this._barrier = null;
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
        this._signature = '';
    }
}
