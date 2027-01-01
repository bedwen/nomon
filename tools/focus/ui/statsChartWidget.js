/**
 * tools/focus/ui/statsChartWidget.js
 *
 * Cairo bar chart rendering daily or weekly completed focus minutes
 * aligned with the Nomon Design System obsidian palette.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {setAccessibleLabel} from '../../../shared/gtkA11y.js';
import {buildChartDataset, formatDurationShort} from '../logic/focusChartLogic.js';
import {getStatsChartPalette} from '../logic/focusThemeLogic.js';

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

/**
 * Formats a concise accessible summary of the daily or weekly focus chart dataset.
 *
 * @param {object|null|undefined} dataset
 * @param {'daily'|'weekly'} [granularity='daily']
 * @returns {string}
 */
export function formatStatsChartAccessibleLabel(dataset, granularity = 'daily') {
    const period = granularity === 'weekly' ? 'Weekly' : 'Daily';
    const bars = Array.isArray(dataset?.bars) ? dataset.bars : [];
    const totalSec = bars.reduce((sum, bar) => sum + (bar?.totalSec || 0), 0);
    const activeCount = bars.filter(bar => (bar?.totalSec || 0) > 0).length;
    const unit = granularity === 'weekly'
        ? (activeCount === 1 ? 'week' : 'weeks')
        : (activeCount === 1 ? 'day' : 'days');
    if (totalSec <= 0)
        return `${period} focus history chart: no focus sessions recorded`;
    return `${period} focus history chart: ${formatDurationShort(totalSec)} total across ${activeCount} active ${unit}`;
}

export class StatsChartWidget {
    constructor(themeState = null) {
        this._palette = getStatsChartPalette(themeState);
        this._dataset = buildChartDataset([], 'daily');

        this.widget = new Gtk.DrawingArea({
            content_height: 190,
            hexpand: true,
            accessible_role: Gtk.AccessibleRole.IMG,
        });
        setAccessibleLabel(this.widget, formatStatsChartAccessibleLabel(this._dataset, 'daily'));
        this.widget.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
        });
    }

    setTheme(themeState) {
        this._palette = getStatsChartPalette(themeState);
        this.widget.queue_draw();
    }

    update(sessions, granularity = 'daily') {
        this._dataset = buildChartDataset(sessions, granularity);
        setAccessibleLabel(this.widget, formatStatsChartAccessibleLabel(this._dataset, granularity));
        this.widget.queue_draw();
    }

    _draw(cr, width, height) {
        if (width <= 20 || height <= 20)
            return;

        const palette = this._palette;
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

            cr.setLineWidth(palette.gridLineWidth);
            cr.setSourceRGBA(...(tick === 0 ? palette.gridZeroRgba : palette.gridRgba));
            cr.moveTo(padLeft, Math.round(y) + 0.5);
            cr.lineTo(padLeft + plotW, Math.round(y) + 0.5);
            cr.stroke();

            const tickLabel = `${tick}m`;
            const ext = cr.textExtents(tickLabel);
            cr.setSourceRGBA(...palette.tickTextRgba);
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
                cr.setSourceRGBA(...(isLast ? palette.barCurrentRgba : palette.barPastRgba));
                if (palette.barStrokeRgba) {
                    cr.fillPreserve();
                    cr.setLineWidth(1.2);
                    cr.setSourceRGBA(...palette.barStrokeRgba);
                    cr.stroke();
                } else {
                    cr.fill();
                }
            } else {
                cr.setSourceRGBA(...palette.barEmptyRgba);
                cr.fill();
            }

            // Value above non-empty bar
            if (bar.minutes > 0) {
                const valLabel = formatDurationShort(bar.totalSec);
                cr.setFontSize(9.5);
                const valExt = cr.textExtents(valLabel);
                cr.setSourceRGBA(...palette.valueTextRgba);
                cr.moveTo(centerX - valExt.width / 2 - (valExt.xBearing ?? valExt.x_bearing ?? 0), Math.max(11, barY - 6));
                cr.showText(valLabel);
            }

            // X-axis label
            cr.setFontSize(10.5);
            const lblExt = cr.textExtents(bar.label);
            cr.setSourceRGBA(...(i === bars.length - 1 ? palette.xLabelCurrentRgba : palette.xLabelRgba));
            cr.moveTo(centerX - lblExt.width / 2 - (lblExt.xBearing ?? lblExt.x_bearing ?? 0), height - 10);
            cr.showText(bar.label);
        }
    }
}
