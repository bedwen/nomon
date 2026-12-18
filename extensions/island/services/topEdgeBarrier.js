/**
 * services/topEdgeBarrier.js
 *
 * Single responsibility: detect the pointer pushing against the top-center
 * screen edge using a Meta.Barrier (the same mechanism GNOME's own hot corner
 * uses). Unlike actor enter-events, barrier hits are delivered even while a
 * fullscreen client owns pointer focus, with zero polling.
 */

import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SENSOR_PADDING_X = 90;

export class TopEdgeBarrier {
    constructor(tracker, {onTrigger}) {
        this._onTrigger = onTrigger;
        this._enabled = false;
        this._compactWidth = 0;
        this._triggered = false;

        this._barrier = null;
        this._hitId = 0;
        this._leftId = 0;
        this._signature = '';

        tracker.addCleanup(() => this._destroyBarrier());
    }

    setEnabled(enabled) {
        if (this._enabled === enabled)
            return;

        this._enabled = enabled;
        this._rebuild();
    }

    syncGeometry(compactWidth) {
        if (this._compactWidth === compactWidth)
            return;

        this._compactWidth = compactWidth;
        if (this._enabled)
            this._rebuild();
    }

    _rebuild() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this._enabled || !monitor) {
            this._destroyBarrier();
            return;
        }

        const width = Math.min(this._compactWidth + SENSOR_PADDING_X * 2, monitor.width);
        const x1 = monitor.x + Math.round((monitor.width - width) / 2);
        const x2 = x1 + width;
        const y = monitor.y;

        const signature = `${x1}:${x2}:${y}`;
        if (this._barrier && signature === this._signature)
            return;

        this._destroyBarrier();

        this._barrier = new Meta.Barrier({
            backend: global.backend,
            x1,
            x2,
            y1: y,
            y2: y,
            // POSITIVE_Y allows downward motion and triggers 'hit' on upward (-Y) push into y=0
            directions: Meta.BarrierDirection.POSITIVE_Y,
        });
        this._signature = signature;
        this._triggered = false;

        this._hitId = this._barrier.connect('hit', () => {
            if (this._triggered)
                return;
            this._triggered = true;
            this._onTrigger?.();
        });
        this._leftId = this._barrier.connect('left', () => {
            this._triggered = false;
        });
    }

    _destroyBarrier() {
        if (!this._barrier)
            return;

        try {
            this._barrier.disconnect(this._hitId);
            this._barrier.disconnect(this._leftId);
            this._barrier.destroy();
        } catch {
            // Barrier already released with the display
        }

        this._barrier = null;
        this._hitId = 0;
        this._leftId = 0;
        this._signature = '';
        this._triggered = false;
    }
}
