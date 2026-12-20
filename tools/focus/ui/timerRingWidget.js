/**
 * tools/focus/ui/timerRingWidget.js
 *
 * Crisp Cairo circular progress ring widget rendering remaining time,
 * current phase label, and active session tag.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {NOMON_COLORS} from '../../../shared/designTokens.js';
import {
    FOCUS_PHASES,
    FOCUS_STATUS,
    formatTimeRemaining,
    getPhaseLabel,
} from '../../../shared/focusTimerLogic.js';

function parseHexRgb(hex) {
    const clean = hex.replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16) / 255,
        parseInt(clean.slice(2, 4), 16) / 255,
        parseInt(clean.slice(4, 6), 16) / 255,
    ];
}

const WHITE_RGB = parseHexRgb(NOMON_COLORS.inkHighlight);
const ACCENT_RGB = parseHexRgb(NOMON_COLORS.focusAccent);
const PRIMARY_RGB = parseHexRgb(NOMON_COLORS.inkPrimary);

export class TimerRingWidget {
    constructor() {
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

    updateState(state) {
        if (!state)
            return;
        this._state = {...this._state, ...state};
        this.widget.queue_draw();
    }

    _draw(cr, width, height) {
        const cx = width / 2;
        const cy = height / 2;
        const radius = Math.max(40, Math.min(width, height) / 2 - 14);
        const lineWidth = 8;

        const total = Math.max(1, this._state.totalSec || 1);
        const remaining = Math.max(0, Math.min(total, this._state.remainingSec ?? 0));
        const progress = 1 - remaining / total;
        const isBreak = this._state.phase !== FOCUS_PHASES.FOCUS;
        const isPaused = this._state.status === FOCUS_STATUS.PAUSED;
        const isRunning = this._state.status === FOCUS_STATUS.RUNNING;

        // Track ring
        cr.setLineWidth(lineWidth);
        cr.setSourceRGBA(1, 1, 1, 0.08);
        cr.arc(cx, cy, radius, 0, Math.PI * 2);
        cr.stroke();

        // Progress arc
        const startAngle = -Math.PI / 2;
        const displayProgress = this._state.status === FOCUS_STATUS.IDLE ? 1 : Math.max(0.005, 1 - progress);
        const endAngle = startAngle + Math.PI * 2 * displayProgress;
        const [r, g, b] = isBreak ? ACCENT_RGB : WHITE_RGB;
        const alpha = isPaused ? 0.45 : (isRunning ? 0.96 : 0.30);

        cr.setLineCap(1); // Cairo.LineCap.ROUND
        cr.setSourceRGBA(r, g, b, alpha);
        cr.arc(cx, cy, radius, startAngle, endAngle);
        cr.stroke();

        // Phase label
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(12);
        const phaseText = getPhaseLabel(this._state.phase).toUpperCase();
        const phaseExt = cr.textExtents(phaseText);
        cr.setSourceRGBA(PRIMARY_RGB[0], PRIMARY_RGB[1], PRIMARY_RGB[2], isBreak ? 0.90 : 0.56);
        cr.moveTo(cx - phaseExt.width / 2 - phaseExt.x_bearing, cy - 34);
        cr.showText(phaseText);

        // Countdown time
        cr.selectFontFace('Sans', 0, 1);
        cr.setFontSize(46);
        const timeText = formatTimeRemaining(remaining);
        const timeExt = cr.textExtents(timeText);
        cr.setSourceRGBA(1, 1, 1, isPaused ? 0.65 : 1.0);
        cr.moveTo(cx - timeExt.width / 2 - timeExt.x_bearing, cy + timeExt.height / 2);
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
        cr.setSourceRGBA(PRIMARY_RGB[0], PRIMARY_RGB[1], PRIMARY_RGB[2], 0.56);
        cr.moveTo(cx - subExt.width / 2 - subExt.x_bearing, cy + 44);
        cr.showText(subText);
    }
}
