/**
 * tools/focus/ui/statsChartWidget.js
 *
 * Cairo bar chart rendering daily or weekly completed focus minutes
 * aligned with the Nomon Design System obsidian palette.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {NOMON_COLORS} from '../../../shared/designTokens.js';
import {buildChartDataset, formatDurationShort} from '../logic/focusChartLogic.js';

function parseHexRgb(hex) {
    const clean = hex.replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16) / 255,
        parseInt(clean.slice(2, 4), 16) / 255,
        parseInt(clean.slice(4, 6), 16) / 255,
    ];
}

const ACCENT_RGB = parseHexRgb(NOMON_COLORS.focusAccent);

function roundedTopBar(cr, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height);
    cr.newPath();
    cr.moveTo(x, y + height);
    cr.lineTo(x, y + r);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.lineTo(x + width - r, y);
    cr.arc(x + width - r, y + r, r, Math.PI * 1.5, 0);
    cr.lineTo(x + width, y + height);
    cr.closePath();
}

export class StatsChartWidget {
    constructor() {
        this._dataset = buildChartDataset([], 'daily');

        this.widget = new Gtk.DrawingArea({
            content_height: 190,
            hexpand: true,
        });
        this.widget.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
        });
    }

    update(sessions, granularity = 'daily') {
        this._dataset = buildChartDataset(sessions, granularity);
        this.widget.queue_draw();
    }

    _draw(cr, width, height) {
        if (width <= 20 || height <= 20)
            return;

        const padLeft = 42;
        const padRight = 14;
        const padTop = 20;
        const padBottom = 30;
        const plotW = Math.max(10, width - padLeft - padRight);
        const plotH = Math.max(10, height - padTop - padBottom);
        const {bars, maxMinutes, ticks} = this._dataset;

        // Horizontal gridlines and Y-axis ticks
        cr.selectFontFace('Sans', 0, 0);
        cr.setFontSize(10);
        for (const tick of ticks) {
            const ratio = maxMinutes > 0 ? tick / maxMinutes : 0;
            const y = padTop + plotH * (1 - ratio);

            cr.setLineWidth(1);
            cr.setSourceRGBA(1, 1, 1, tick === 0 ? 0.14 : 0.06);
            cr.moveTo(padLeft, Math.round(y) + 0.5);
            cr.lineTo(padLeft + plotW, Math.round(y) + 0.5);
            cr.stroke();

            const tickLabel = `${tick}m`;
            const ext = cr.textExtents(tickLabel);
            cr.setSourceRGBA(0.96, 0.96, 0.97, 0.45);
            cr.moveTo(padLeft - ext.width - 8, y + ext.height / 2);
            cr.showText(tickLabel);
        }

        if (!bars || bars.length === 0)
            return;

        const slotW = plotW / bars.length;
        const barW = Math.max(12, Math.min(44, slotW * 0.54));

        for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const centerX = padLeft + slotW * i + slotW / 2;
            const barX = centerX - barW / 2;
            const ratio = maxMinutes > 0 ? Math.min(1, bar.minutes / maxMinutes) : 0;
            const barH = bar.minutes > 0 ? Math.max(4, Math.round(plotH * ratio)) : 2;
            const barY = padTop + plotH - barH;

            roundedTopBar(cr, barX, barY, barW, barH, 6);
            if (bar.minutes > 0) {
                const isLast = i === bars.length - 1;
                if (isLast)
                    cr.setSourceRGBA(1, 1, 1, 0.96);
                else
                    cr.setSourceRGBA(ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2], 0.80);
            } else {
                cr.setSourceRGBA(1, 1, 1, 0.08);
            }
            cr.fill();

            // Value above non-empty bar
            if (bar.minutes > 0) {
                const valLabel = formatDurationShort(bar.totalSec);
                cr.setFontSize(9.5);
                const valExt = cr.textExtents(valLabel);
                cr.setSourceRGBA(0.96, 0.96, 0.97, 0.72);
                cr.moveTo(centerX - valExt.width / 2 - valExt.x_bearing, Math.max(11, barY - 6));
                cr.showText(valLabel);
            }

            // X-axis label
            cr.setFontSize(10.5);
            const lblExt = cr.textExtents(bar.label);
            cr.setSourceRGBA(0.96, 0.96, 0.97, i === bars.length - 1 ? 0.95 : 0.56);
            cr.moveTo(centerX - lblExt.width / 2 - lblExt.x_bearing, height - 10);
            cr.showText(bar.label);
        }
    }
}
