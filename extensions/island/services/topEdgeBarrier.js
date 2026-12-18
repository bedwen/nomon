/**
 * services/topEdgeBarrier.js
 *
 * Single responsibility: detect the pointer pushing against the top-center
 * primary monitor edge using a Meta.Barrier managed by Layout.PressureBarrier
 * (the same mechanism GNOME's own hot corner uses). Unlike actor enter-events,
 * barrier hits are delivered even while a fullscreen client owns pointer focus,
 * with zero polling.
 *
 * Multi-monitor safety:
 * - Always keeps safe horizontal margins from the left/right edges of the
 *   primary monitor so horizontally adjacent monitors and the top-left hot
 *   corner are never obstructed.
 * - Subtracts any horizontal span covered by a monitor positioned directly
 *   above the primary monitor so vertical pointer travel between stacked
 *   monitors is never blocked.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SENSOR_PADDING_X = 90;
const EDGE_MARGIN_X = 64;
const ADJACENT_MONITOR_MARGIN_X = 16;
const MIN_BARRIER_WIDTH = 48;
const PRESSURE_THRESHOLD = 30;
const PRESSURE_TIMEOUT_MS = 1000;

export class TopEdgeBarrier {
    constructor(tracker, {onTrigger}) {
        this._onTrigger = onTrigger;
        this._enabled = false;
        this._compactWidth = 0;

        this._barrier = null;
        this._pressureBarrier = null;
        this._triggerId = 0;
        this._signature = '';

        tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            this._rebuild();
        });

        tracker.addCleanup(() => {
            this._enabled = false;
            this._onTrigger = null;
            this._destroyBarrier();
        });
    }

    setEnabled(enabled) {
        const nextEnabled = Boolean(enabled);
        if (this._enabled === nextEnabled)
            return;

        this._enabled = nextEnabled;
        this._rebuild();
    }

    syncGeometry(compactWidth) {
        if (this._compactWidth === compactWidth)
            return;

        this._compactWidth = compactWidth;
        if (this._enabled)
            this._rebuild();
    }

    _computeBarrierSegment() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || monitor.width <= 0)
            return null;

        const maxSafeWidth = monitor.width - EDGE_MARGIN_X * 2;
        if (maxSafeWidth < MIN_BARRIER_WIDTH)
            return null;

        const desiredWidth = Math.max(this._compactWidth + SENSOR_PADDING_X * 2, MIN_BARRIER_WIDTH);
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

            const blockStart = other.x - ADJACENT_MONITOR_MARGIN_X;
            const blockEnd = other.x + other.width + ADJACENT_MONITOR_MARGIN_X;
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
            if (segWidth < MIN_BARRIER_WIDTH)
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

        return {x1: best.x1, x2: best.x2, y};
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

        const {x1, x2, y} = segment;
        const signature = `${x1}:${x2}:${y}`;
        if (this._barrier && this._pressureBarrier && signature === this._signature)
            return;

        this._destroyBarrier();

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

            this._pressureBarrier = new Layout.PressureBarrier(
                PRESSURE_THRESHOLD,
                PRESSURE_TIMEOUT_MS,
                Shell.ActionMode.NORMAL
            );
            this._triggerId = this._pressureBarrier.connect('trigger', () => {
                this._onTrigger?.();
            });
            this._pressureBarrier.addBarrier(this._barrier);
            this._signature = signature;
        } catch {
            this._destroyBarrier();
        }
    }

    _destroyBarrier() {
        if (this._pressureBarrier) {
            if (this._triggerId) {
                try {
                    this._pressureBarrier.disconnect(this._triggerId);
                } catch {
                    // PressureBarrier already disconnected
                }
                this._triggerId = 0;
            }

            if (this._barrier) {
                try {
                    this._pressureBarrier.removeBarrier(this._barrier);
                } catch {
                    // Barrier already removed
                }
            }

            try {
                this._pressureBarrier.destroy();
            } catch {
                // PressureBarrier already destroyed
            }
            this._pressureBarrier = null;
        }

        if (this._barrier) {
            try {
                this._barrier.destroy();
            } catch {
                // Barrier already released with the display
            }
            this._barrier = null;
        }

        this._signature = '';
    }
}
