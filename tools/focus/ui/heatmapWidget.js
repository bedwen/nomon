/**
 * tools/focus/ui/heatmapWidget.js
 *
 * Native Cairo (Gtk.DrawingArea) obsidian weekly/monthly focus activity heatmap.
 * Uses Gtk.EventControllerMotion + query-tooltip for hover highlights and
 * per-day tooltips showing date, minutes, and session count.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {computeHeatmapGrid} from '../../../shared/focusSessionsLogic.js';
import {formatDurationShort} from '../logic/focusChartLogic.js';
import {getHeatmapPalette} from '../logic/focusThemeLogic.js';

const WEEKDAY_TICKS = Object.freeze([
    {row: 0, label: 'Mon'},
    {row: 2, label: 'Wed'},
    {row: 4, label: 'Fri'},
]);

function roundedRect(cr, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height / 2));
    cr.newPath();
    cr.arc(x + width - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + width - r, y + height - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

export class HeatmapWidget {
    constructor(themeState = null, {tracker = null} = {}) {
        this._tracker = tracker;
        this._palette = getHeatmapPalette(themeState);
        this._grid = computeHeatmapGrid([], {weeks: 12});
        this._hoveredCell = null;
        this._layout = null;

        this.widget = new Gtk.DrawingArea({
            content_height: 156,
            hexpand: true,
            has_tooltip: true,
        });
        this.widget.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ['Focus activity heatmap']
        );

        this.widget.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
        });

        this._motionController = new Gtk.EventControllerMotion();
        const connect = (obj, signal, handler) => {
            if (this._tracker?.connect)
                this._tracker.connect(obj, signal, handler);
            else
                obj.connect(signal, handler);
        };

        connect(this._motionController, 'motion', (_ctrl, x, y) => {
            const hit = this._hitTest(x, y);
            const changed = hit?.dateKey !== this._hoveredCell?.dateKey;
            if (changed) {
                this._hoveredCell = hit;
                this.widget.queue_draw();
            }
        });
        connect(this._motionController, 'leave', () => {
            if (this._hoveredCell) {
                this._hoveredCell = null;
                this.widget.queue_draw();
            }
        });
        this.widget.add_controller(this._motionController);

        connect(this.widget, 'query-tooltip', (_area, x, y, _keyboardMode, tooltip) => {
            const cell = this._hitTest(x, y);
            if (!cell)
                return false;
            tooltip.set_text(this._formatTooltip(cell));
            return true;
        });
    }

    setTheme(themeState) {
        this._palette = getHeatmapPalette(themeState);
        this.widget.queue_draw();
    }

    getGrid() {
        return this._grid;
    }

    update(sessions, {weeks = 12, tagFilter = null, now = new Date()} = {}) {
        this._grid = computeHeatmapGrid(sessions, {weeks, tagFilter, now});
        this._hoveredCell = null;
        this.widget.queue_draw();
        return this._grid;
    }

    _formatTooltip(cell) {
        if (cell.isFuture)
            return `${cell.dateKey} · Upcoming`;
        if (cell.count <= 0 && cell.totalSec <= 0)
            return `${cell.dateKey} · 0m · No sessions`;
        const sessionNoun = cell.count === 1 ? 'session' : 'sessions';
        return `${cell.dateKey} · ${formatDurationShort(cell.totalSec)} (${cell.minutes}m) · ${cell.count} ${sessionNoun}`;
    }

    _computeLayout(width, height) {
        const cols = Math.max(1, this._grid.weeks || 12);
        const rows = 7;
        const padLeft = 32;
        const padRight = 8;
        const padTop = 20;
        const legendHeight = 20;
        const padBottom = 8 + legendHeight;
        const gap = cols <= 6 ? 5 : 4;

        const availW = Math.max(20, width - padLeft - padRight);
        const availH = Math.max(20, height - padTop - padBottom);
        const cellByW = Math.floor((availW - gap * (cols - 1)) / cols);
        const cellByH = Math.floor((availH - gap * (rows - 1)) / rows);
        const cellSize = Math.max(6, Math.min(20, cellByW, cellByH));

        const gridW = cols * cellSize + (cols - 1) * gap;
        const gridH = rows * cellSize + (rows - 1) * gap;
        const startX = padLeft;
        const startY = padTop;

        return {cols, rows, cellSize, gap, startX, startY, gridW, gridH, height};
    }

    _hitTest(x, y) {
        const layout = this._layout;
        if (!layout)
            return null;
        const {cols, rows, cellSize, gap, startX, startY} = layout;
        const step = cellSize + gap;
        const relX = x - startX;
        const relY = y - startY;
        if (relX < 0 || relY < 0)
            return null;

        const colIdx = Math.floor(relX / step);
        const rowIdx = Math.floor(relY / step);
        if (colIdx < 0 || colIdx >= cols || rowIdx < 0 || rowIdx >= rows)
            return null;

        const withinX = relX - colIdx * step;
        const withinY = relY - rowIdx * step;
        if (withinX > cellSize || withinY > cellSize)
            return null;

        return this._grid.columns?.[colIdx]?.[rowIdx] ?? null;
    }

    _draw(cr, width, height) {
        if (width <= 40 || height <= 40)
            return;

        const palette = this._palette;
        const layout = this._computeLayout(width, height);
        this._layout = layout;
        const {cols, rows, cellSize, gap, startX, startY, gridW, gridH} = layout;
        const step = cellSize + gap;
        const radius = Math.max(2, Math.min(4, Math.floor(cellSize * 0.26)));

        cr.selectFontFace('Sans', 0, 0);

        // Month labels across top
        cr.setFontSize(9.5);
        cr.setSourceRGBA(...palette.labelTextRgba);
        for (const item of this._grid.monthLabels || []) {
            const mx = startX + item.weekIndex * step;
            if (mx > width - 20)
                continue;
            cr.moveTo(mx, startY - 6);
            cr.showText(item.label);
        }

        // Weekday labels on left
        cr.setFontSize(9.5);
        cr.setSourceRGBA(...palette.labelTextRgba);
        for (const tick of WEEKDAY_TICKS) {
            const ext = cr.textExtents(tick.label);
            const ty = startY + tick.row * step + cellSize / 2 + ext.height / 2 - 1;
            cr.moveTo(Math.max(0, startX - ext.width - 7), ty);
            cr.showText(tick.label);
        }

        // Activity cells
        const columns = this._grid.columns || [];
        for (let c = 0; c < cols; c++) {
            const col = columns[c];
            if (!col)
                continue;
            for (let r = 0; r < rows; r++) {
                const cell = col[r];
                if (!cell)
                    continue;
                const x = startX + c * step;
                const y = startY + r * step;

                roundedRect(cr, x, y, cellSize, cellSize, radius);
                if (cell.isFuture) {
                    cr.setSourceRGBA(...palette.futureCellRgba);
                    cr.fill();
                    continue;
                }

                const level = Math.max(0, Math.min(4, cell.intensity | 0));
                cr.setSourceRGBA(...palette.levels[level]);
                cr.fillPreserve();

                const isHovered = this._hoveredCell?.dateKey === cell.dateKey;
                if (isHovered) {
                    cr.setLineWidth(1.5);
                    cr.setSourceRGBA(...palette.hoverBorderRgba);
                    cr.stroke();
                } else if (cell.isToday) {
                    cr.setLineWidth(1.2);
                    cr.setSourceRGBA(...palette.todayBorderRgba);
                    cr.stroke();
                } else {
                    cr.setLineWidth(0.75);
                    cr.setSourceRGBA(...palette.cellStrokeRgba);
                    cr.stroke();
                }
            }
        }

        // Compact obsidian intensity legend (Less [0][1][2][3][4] More)
        const swatch = 9;
        const swatchGap = 3;
        const legendY = startY + gridH + 10;
        if (legendY + swatch > height - 2)
            return;

        cr.setFontSize(9);
        const moreExt = cr.textExtents('More');
        const lessExt = cr.textExtents('Less');
        const totalSwatchesW = 5 * swatch + 4 * swatchGap;
        const rightEdge = Math.min(width - 4, startX + gridW);
        const moreX = rightEdge - moreExt.width;
        const swatchesStartX = moreX - 5 - totalSwatchesW;
        const lessX = swatchesStartX - 5 - lessExt.width;

        cr.setSourceRGBA(...palette.labelTextRgba);
        cr.moveTo(lessX, legendY + swatch - 1);
        cr.showText('Less');

        for (let lvl = 0; lvl <= 4; lvl++) {
            const sx = swatchesStartX + lvl * (swatch + swatchGap);
            roundedRect(cr, sx, legendY, swatch, swatch, 2);
            cr.setSourceRGBA(...palette.levels[lvl]);
            cr.fillPreserve();
            cr.setLineWidth(0.6);
            cr.setSourceRGBA(...palette.cellStrokeRgba);
            cr.stroke();
        }

        cr.setSourceRGBA(...palette.labelTextRgba);
        cr.moveTo(moreX, legendY + swatch - 1);
        cr.showText('More');
    }
}
