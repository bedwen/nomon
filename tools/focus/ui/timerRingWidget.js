/**
 * tools/focus/ui/timerRingWidget.js
 *
 * Crisp Cairo circular progress ring widget rendering remaining time,
 * current phase label, and active session tag.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    formatTimeRemaining,
    getPhaseLabel,
} from '../../../shared/focusTimerLogic.js';
import {getTimerRingPalette} from '../logic/focusThemeLogic.js';

export class TimerRingWidget {
    constructor(themeState = null) {
        this._palette = getTimerRingPalette(themeState);
        this._state = {
            status: FOCUS_STATUS.IDLE,
            phase: FOCUS_PHASES.FOCUS,
            remainingSec: 25 * 60,
            totalSec: 25 * 60,
            tag: 'Deep Work',
        };

        this.widget = new Gtk.DrawingArea({
            content_width: 240,
            content_height: 240,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
        });

        this.widget.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
        });
    }

    setTheme(themeState) {
        this._palette = getTimerRingPalette(themeState);
        this.widget.queue_draw();
    }

    updateState(state) {
        if (!state)
            return;
        this._state = {...this._state, ...state};
        this.widget.queue_draw();
    }

    _draw(cr, width, height) {
        const palette = this._palette;
        const cx = width / 2;
        const cy = height / 2;
        const radius = Math.max(40, Math.min(width, height) / 2 - 14);
        const lineWidth = palette.lineWidth;

        const total = Math.max(1, this._state.totalSec || 1);
        const remaining = Math.max(0, Math.min(total, this._state.remainingSec ?? 0));
        const progress = 1 - remaining / total;
        const isBreak = this._state.phase !== FOCUS_PHASES.FOCUS;
        const isPaused = this._state.status === FOCUS_STATUS.PAUSED;
        const isRunning = this._state.status === FOCUS_STATUS.RUNNING;

        // Track ring
        cr.setLineWidth(lineWidth);
        cr.setSourceRGBA(...palette.trackRgba);
        cr.arc(cx, cy, radius, 0, Math.PI * 2);
        cr.stroke();

        // Progress arc
        const startAngle = -Math.PI / 2;
        const displayProgress = this._state.status === FOCUS_STATUS.IDLE ? 1 : Math.max(0.005, 1 - progress);
        const endAngle = startAngle + Math.PI * 2 * displayProgress;
        const [r, g, b] = isBreak ? palette.breakArcRgb : palette.focusArcRgb;
        const alpha = isPaused
            ? palette.pausedAlpha
            : (isRunning ? palette.runningAlpha : palette.idleAlpha);

        cr.setLineCap(1); // Cairo.LineCap.ROUND
        cr.setSourceRGBA(r, g, b, alpha);
        cr.arc(cx, cy, radius, startAngle, endAngle);
        cr.stroke();

        // Phase label
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(12);
        const phaseText = getPhaseLabel(this._state.phase).toUpperCase();
        const phaseExt = cr.textExtents(phaseText);
        cr.setSourceRGBA(...(isBreak ? palette.phaseBreakRgba : palette.phaseFocusRgba));
        cr.moveTo(cx - phaseExt.width / 2 - (phaseExt.xBearing ?? phaseExt.x_bearing ?? 0), cy - 34);
        cr.showText(phaseText);

        // Countdown time
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(46);
        const timeText = formatTimeRemaining(remaining);
        const timeExt = cr.textExtents(timeText);
        cr.setSourceRGBA(
            palette.timeRgba[0],
            palette.timeRgba[1],
            palette.timeRgba[2],
            isPaused ? palette.timePausedAlpha : palette.timeRgba[3]
        );
        cr.moveTo(cx - timeExt.width / 2 - (timeExt.xBearing ?? timeExt.x_bearing ?? 0), cy + timeExt.height / 2);
        cr.showText(timeText);

        // Status / tag caption (ellipsized to stay inside the ring)
        cr.selectFontFace('Sans', 0, 0);
        cr.setFontSize(12);
        const rawSubText = isPaused ? 'Paused' : (this._state.tag || 'Deep Work');
        const maxSubWidth = radius * 1.45;
        let subText = rawSubText;
        let subExt = cr.textExtents(subText);
        if (subExt.width > maxSubWidth && subText.length > 4) {
            while (subText.length > 4 && cr.textExtents(`${subText}…`).width > maxSubWidth)
                subText = subText.slice(0, -1);
            subText = `${subText.trimEnd()}…`;
            subExt = cr.textExtents(subText);
        }
        cr.setSourceRGBA(...palette.subTextRgba);
        cr.moveTo(cx - subExt.width / 2 - (subExt.xBearing ?? subExt.x_bearing ?? 0), cy + 44);
        cr.showText(subText);
    }
}
