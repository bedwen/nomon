/**
 * extensions/file/ui/radialMenuView.js
 *
 * Pure Cairo + Clutter/St dark-glass radial (pie) file action wheel.
 * - Obsidian surface (`#0a0a0c`), pure white active slice (`#ffffff`),
 *   focus accent (`#78aeed`), crisp 1px hairlines.
 * - Inner dead-zone cancels safely without triggering an action.
 * - Hovering/focusing a category slice reveals an outer sub-arc ring for
 *   one-motion target format selection.
 * - Keyboard accessible (`Escape`, Arrow keys, `Tab`, `Enter`/`Space`).
 * - GPU-only open/close animations (`scale_x`, `scale_y`, `opacity`).
 * - Zero `../services/` imports.
 */

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_COLORS, NOMON_MOTION} from '../lib/shared/designTokens.js';
import {
    OUTER_RING_INNER,
    OUTER_RING_OUTER,
    WHEEL_INNER_DEAD_ZONE,
    WHEEL_RADIUS,
    clampWheelPosition,
    computeSliceAngles,
    computeSubArcAngles,
    getScaledRadialMetrics,
    hitTestRadial,
    normalizeScaleFactor,
    polarToCartesian,
    resolveRadialKeyAction,
} from '../logic/radialGeometry.js';
import {extractFileMetadata} from '../logic/uriParser.js';

const CHROME_OPTIONS = {
    affectsStruts: false,
    trackFullscreen: false,
};

/**
 * Parses a hex (`#rrggbb`) or `rgba(r, g, b, a)` design token into [r, g, b, a] floats.
 *
 * @param {string} colorStr
 * @param {number|null} [alphaOverride=null]
 * @returns {[number, number, number, number]}
 */
function parseTokenRgba(colorStr, alphaOverride = null) {
    if (typeof colorStr !== 'string')
        return [1, 1, 1, alphaOverride ?? 1];

    const trimmed = colorStr.trim();
    if (trimmed.startsWith('#') && trimmed.length === 7) {
        const r = parseInt(trimmed.slice(1, 3), 16) / 255;
        const g = parseInt(trimmed.slice(3, 5), 16) / 255;
        const b = parseInt(trimmed.slice(5, 7), 16) / 255;
        return [r, g, b, alphaOverride ?? 1];
    }

    const match = trimmed.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (match) {
        const r = Number(match[1]) / 255;
        const g = Number(match[2]) / 255;
        const b = Number(match[3]) / 255;
        const a = alphaOverride ?? (match[4] !== undefined ? Number(match[4]) : 1);
        return [r, g, b, a];
    }

    return [1, 1, 1, alphaOverride ?? 1];
}

function setSourceToken(cr, token, alphaOverride = null) {
    const [r, g, b, a] = parseTokenRgba(token, alphaOverride);
    cr.setSourceRGBA(r, g, b, a);
}

/**
 * Traces an annular wedge path (ring slice) on a Cairo context.
 */
function traceArcSlicePath(cr, cx, cy, innerR, outerR, startAngle, endAngle) {
    cr.newPath();
    cr.arc(cx, cy, outerR, startAngle, endAngle);
    cr.arcNegative(cx, cy, innerR, endAngle, startAngle);
    cr.closePath();
}

/**
 * Draws centered text at (x, y) using Cairo toy font API (no Pango layout overhead).
 */
function drawCenteredText(cr, text, x, y, fontSize, bold = false) {
    cr.newPath();
    cr.selectFontFace(
        'sans-serif',
        Cairo.FontSlant.NORMAL,
        bold ? Cairo.FontWeight.BOLD : Cairo.FontWeight.NORMAL
    );
    cr.setFontSize(fontSize);
    const ext = cr.textExtents(text);
    const xBearing = ext.xBearing ?? ext.x_bearing ?? 0;
    const yBearing = ext.yBearing ?? ext.y_bearing ?? 0;
    const tx = x - ext.width / 2 - xBearing;
    const ty = y - ext.height / 2 - yBearing;
    cr.moveTo(tx, ty);
    cr.showText(text);
}

function formatCenterTitle(filePaths) {
    if (!Array.isArray(filePaths) || filePaths.length === 0)
        return 'No files';
    if (filePaths.length === 1) {
        const name = extractFileMetadata(filePaths[0]).basename || '1 file';
        return name.length > 18 ? `${name.slice(0, 15)}…` : name;
    }
    return `${filePaths.length} files`;
}

export class RadialMenuView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(action: object) => void} callbacks.onSelectAction
     * @param {() => void} callbacks.onDismiss
     */
    constructor(tracker, {onSelectAction, onDismiss}) {
        this._tracker = tracker;
        this._onSelectAction = onSelectAction;
        this._onDismiss = onDismiss;

        this._visible = false;
        this._busy = false;
        this._filePaths = [];
        this._slices = [];
        this._sliceAngles = [];
        this._activeSliceIndex = -1;
        this._activeSubSlices = [];
        this._hoveredSubIndex = -1;
        this._keyboardFocus = false;
        this._canvasX = 0;
        this._canvasY = 0;
        this._scaleFactor = this._getScaleFactor();
        this._lastPointerX = null;
        this._lastPointerY = null;
        this._lastWorkArea = null;

        this._buildActors();
        this._tracker.addCleanup(() => this._destroy());
    }

    _getScaleFactor() {
        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            return normalizeScaleFactor(themeContext?.scale_factor ?? 1);
        } catch {
            return 1;
        }
    }

    _applyCanvasScale() {
        if (!this._root || !this._canvas)
            return;
        const {canvasSize} = getScaledRadialMetrics(this._scaleFactor);
        this._root.set_size(canvasSize, canvasSize);
        this._canvas.set_size(canvasSize, canvasSize);
    }

    _onScaleFactorChanged() {
        const nextScale = this._getScaleFactor();
        if (nextScale === this._scaleFactor)
            return;
        this._scaleFactor = nextScale;
        this._applyCanvasScale();
        if (this._visible && this._root && this._lastWorkArea) {
            const metrics = getScaledRadialMetrics(this._scaleFactor);
            const pos = clampWheelPosition(
                this._lastPointerX,
                this._lastPointerY,
                metrics.canvasSize,
                this._lastWorkArea,
                Math.round(12 * metrics.scaleFactor)
            );
            this._canvasX = pos.x;
            this._canvasY = pos.y;
            this._root.set_position(pos.x, pos.y);
            this._updateTooltip();
            this._canvas?.queue_repaint();
        }
    }

    get isVisible() {
        return this._visible;
    }

    get actor() {
        return this._root;
    }

    _buildActors() {
        const {canvasSize: size} = getScaledRadialMetrics(this._scaleFactor);
        this._root = new St.Widget({
            style_class: 'nomon-file-wheel',
            width: size,
            height: size,
            reactive: true,
            can_focus: true,
            track_hover: true,
            visible: false,
            opacity: 0,
        });
        this._root.set_pivot_point(0.5, 0.5);
        this._root.set_scale(0.88, 0.88);

        this._canvas = new St.DrawingArea({
            style_class: 'nomon-file-canvas',
            width: size,
            height: size,
            reactive: false,
        });
        this._root.add_child(this._canvas);

        this._centerPill = new St.BoxLayout({
            style_class: 'nomon-file-center-pill',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
        });

        this._centerTitle = new St.Label({
            style_class: 'nomon-file-center-title',
            text: 'No files',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._centerSubtitle = new St.Label({
            style_class: 'nomon-file-center-subtitle',
            text: 'Esc to close',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._centerPill.add_child(this._centerTitle);
        this._centerPill.add_child(this._centerSubtitle);
        this._centerPill.add_constraint(new Clutter.AlignConstraint({
            source: this._root,
            align_axis: Clutter.AlignAxis.BOTH,
            factor: 0.5,
        }));
        this._root.add_child(this._centerPill);

        this._tooltip = new St.Label({
            style_class: 'nomon-file-tooltip',
            text: '',
            visible: false,
            reactive: false,
        });
        this._root.add_child(this._tooltip);

        this._tracker.connect(this._canvas, 'repaint', area => this._onRepaint(area));
        this._tracker.connect(this._root, 'motion-event', (_actor, event) => this._onMotion(event));
        this._tracker.connect(this._root, 'button-press-event', (_actor, event) => this._onButtonPress(event));
        this._tracker.connect(this._root, 'key-press-event', (_actor, event) => this._onKeyPress(event));

        try {
            const themeContext = St.ThemeContext.get_for_stage(global.stage);
            if (themeContext) {
                this._tracker.connect(themeContext, 'notify::scale-factor', () => {
                    this._onScaleFactorChanged();
                });
            }
        } catch {
            // Headless safety
        }

        Main.layoutManager.addTopChrome(this._root, CHROME_OPTIONS);
    }

    _positionCenterPill() {
        // Centering is handled dynamically by Clutter.AlignConstraint on _centerPill.
    }

    _updateTooltip() {
        let text = '';
        let isWarn = false;

        if (this._activeSliceIndex >= 0 && this._activeSliceIndex < this._slices.length) {
            const slice = this._slices[this._activeSliceIndex];
            if (this._hoveredSubIndex >= 0 && this._hoveredSubIndex < slice.subActions.length) {
                const sub = slice.subActions[this._hoveredSubIndex];
                if (!sub.enabled && sub.missingPackage) {
                    text = `Install ${sub.missingPackage}`;
                    isWarn = true;
                } else {
                    text = `${slice.label} → ${sub.label}`;
                }
            } else if (!slice.enabled && slice.missingPackage) {
                text = `Missing: ${slice.missingPackage}`;
                isWarn = true;
            } else if (slice.subActions.length > 0) {
                text = 'Move outward to choose format';
            } else if (slice.directAction) {
                text = slice.directAction.label;
            }
        }

        if (!text) {
            this._tooltip.hide();
            return;
        }

        this._tooltip.set_text(text);
        if (isWarn)
            this._tooltip.add_style_class_name('nomon-file-tooltip-warn');
        else
            this._tooltip.remove_style_class_name('nomon-file-tooltip-warn');

        const metrics = getScaledRadialMetrics(this._scaleFactor);
        const [, natW] = this._tooltip.get_preferred_width(-1);
        this._tooltip.set_position(
            Math.round((metrics.canvasSize - natW) / 2),
            metrics.canvasSize - Math.round(26 * metrics.scaleFactor)
        );
        this._tooltip.show();
    }

    _updateSubArcForSlice(sliceIndex) {
        if (sliceIndex < 0 || sliceIndex >= this._slices.length) {
            this._activeSubSlices = [];
            this._hoveredSubIndex = -1;
            return;
        }
        const slice = this._slices[sliceIndex];
        const angle = this._sliceAngles[sliceIndex];
        if (!slice.subActions || slice.subActions.length === 0 || !angle) {
            this._activeSubSlices = [];
            this._hoveredSubIndex = -1;
            return;
        }
        this._activeSubSlices = computeSubArcAngles(angle.mid, slice.subActions.length);
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return true;
        }
    }

    /**
     * Opens the radial wheel centered at (pointerX, pointerY), clamped inside
     * the monitor work area.
     */
    open({pointerX, pointerY, workArea, filePaths, slices}) {
        this._filePaths = Array.isArray(filePaths) ? filePaths : [];
        this._slices = Array.isArray(slices) ? slices : [];
        this._sliceAngles = computeSliceAngles(this._slices.length);
        this._activeSliceIndex = -1;
        this._activeSubSlices = [];
        this._hoveredSubIndex = -1;
        this._keyboardFocus = false;
        this._busy = false;

        this._scaleFactor = this._getScaleFactor();
        this._applyCanvasScale();
        const metrics = getScaledRadialMetrics(this._scaleFactor);
        this._lastPointerX = pointerX;
        this._lastPointerY = pointerY;
        this._lastWorkArea = workArea;

        const pos = clampWheelPosition(
            pointerX,
            pointerY,
            metrics.canvasSize,
            workArea,
            Math.round(12 * metrics.scaleFactor)
        );
        this._canvasX = pos.x;
        this._canvasY = pos.y;

        this._centerPill.remove_style_class_name('nomon-file-center-pill-busy');
        this._centerSubtitle.remove_style_class_name('nomon-file-center-status');
        this._centerSubtitle.add_style_class_name('nomon-file-center-subtitle');
        this._centerTitle.set_text(formatCenterTitle(this._filePaths));
        this._centerSubtitle.set_text(
            this._filePaths.length === 0 ? 'Copy a file first' : 'Esc to cancel'
        );

        this._root.set_position(pos.x, pos.y);
        this._positionCenterPill();
        this._tooltip.hide();
        this._canvas.queue_repaint();

        this._visible = true;
        this._root.remove_all_transitions();
        this._root.show();

        if (this._animationsEnabled()) {
            this._root.opacity = 0;
            this._root.set_scale(0.86, 0.86);
            this._root.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: NOMON_MOTION.transitionMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
        } else {
            this._root.opacity = 255;
            this._root.set_scale(1, 1);
        }
    }

    /**
     * Switches the center pill into a busy/status state while a CLI action runs.
     */
    setBusy(busy, statusText = 'Processing…') {
        this._busy = Boolean(busy);
        if (this._busy) {
            this._centerPill.add_style_class_name('nomon-file-center-pill-busy');
            this._centerSubtitle.remove_style_class_name('nomon-file-center-subtitle');
            this._centerSubtitle.add_style_class_name('nomon-file-center-status');
            this._centerSubtitle.set_text(statusText);
        } else {
            this._centerPill.remove_style_class_name('nomon-file-center-pill-busy');
            this._centerSubtitle.remove_style_class_name('nomon-file-center-status');
            this._centerSubtitle.add_style_class_name('nomon-file-center-subtitle');
            this._centerSubtitle.set_text('Esc to cancel');
        }
        this._positionCenterPill();
    }

    /**
     * Highlights a slice programmatically (useful for keyboard navigation and tests).
     */
    setActiveSlice(index, {keyboard = false} = {}) {
        if (index < 0 || index >= this._slices.length)
            return;
        this._activeSliceIndex = index;
        this._hoveredSubIndex = -1;
        this._keyboardFocus = keyboard;
        this._updateSubArcForSlice(index);
        this._updateTooltip();
        this._canvas.queue_repaint();
    }

    close() {
        if (!this._visible)
            return;

        this._visible = false;
        this._busy = false;
        this._tooltip.hide();
        this._root.remove_all_transitions();

        if (this._animationsEnabled()) {
            this._root.ease({
                opacity: 0,
                scale_x: 0.90,
                scale_y: 0.90,
                duration: NOMON_MOTION.microMs,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!this._visible && this._root)
                        this._root.hide();
                },
            });
        } else {
            this._root.opacity = 0;
            this._root.set_scale(1, 1);
            this._root.hide();
        }
    }

    _getPointerOffset(event) {
        const [ex, ey] = event.get_coords();
        const half = getScaledRadialMetrics(this._scaleFactor).canvasSize / 2;
        return {
            dx: ex - (this._canvasX + half),
            dy: ey - (this._canvasY + half),
        };
    }

    _onMotion(event) {
        if (!this._visible || this._busy)
            return Clutter.EVENT_PROPAGATE;

        const {dx, dy} = this._getPointerOffset(event);
        const hit = hitTestRadial(dx, dy, this._sliceAngles, this._activeSubSlices, {
            scaleFactor: this._scaleFactor,
        });

        let changed = false;
        if (hit.zone === 'inner') {
            if (this._activeSliceIndex !== hit.sliceIndex || this._hoveredSubIndex !== -1 || this._keyboardFocus) {
                this._activeSliceIndex = hit.sliceIndex;
                this._hoveredSubIndex = -1;
                this._keyboardFocus = false;
                this._updateSubArcForSlice(hit.sliceIndex);
                changed = true;
            }
        } else if (hit.zone === 'outer') {
            if (this._hoveredSubIndex !== hit.subIndex || this._keyboardFocus) {
                this._hoveredSubIndex = hit.subIndex;
                this._keyboardFocus = false;
                changed = true;
            }
        } else if (hit.zone === 'dead' || hit.zone === 'outside') {
            if (this._hoveredSubIndex !== -1 || (hit.zone === 'dead' && this._activeSliceIndex !== -1)) {
                this._hoveredSubIndex = -1;
                if (hit.zone === 'dead') {
                    this._activeSliceIndex = -1;
                    this._activeSubSlices = [];
                }
                changed = true;
            }
        }

        if (changed) {
            this._updateTooltip();
            this._canvas.queue_repaint();
        }
        return Clutter.EVENT_STOP;
    }

    _activateCurrentSelection() {
        if (this._activeSliceIndex < 0 || this._activeSliceIndex >= this._slices.length)
            return false;

        const slice = this._slices[this._activeSliceIndex];
        if (this._hoveredSubIndex >= 0 && this._hoveredSubIndex < slice.subActions.length) {
            const sub = slice.subActions[this._hoveredSubIndex];
            if (sub.enabled) {
                this._onSelectAction?.(sub);
                return true;
            }
            return false;
        }

        if (slice.directAction && slice.enabled) {
            this._onSelectAction?.(slice.directAction);
            return true;
        }

        // If a category has sub-actions, jump focus to the first enabled sub-action
        if (slice.subActions && slice.subActions.length > 0) {
            const firstEnabled = slice.subActions.findIndex(s => s.enabled);
            if (firstEnabled !== -1) {
                this._updateSubArcForSlice(this._activeSliceIndex);
                this._hoveredSubIndex = firstEnabled;
                this._updateTooltip();
                this._canvas.queue_repaint();
                return true;
            }
        }

        return false;
    }

    _onButtonPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const button = event.get_button();
        if (button === 3) {
            this._onDismiss?.();
            return Clutter.EVENT_STOP;
        }
        if (button !== 1 || this._busy)
            return Clutter.EVENT_STOP;

        const {dx, dy} = this._getPointerOffset(event);
        const hit = hitTestRadial(dx, dy, this._sliceAngles, this._activeSubSlices, {
            scaleFactor: this._scaleFactor,
        });

        if (hit.zone === 'dead' || hit.zone === 'outside') {
            this._onDismiss?.();
            return Clutter.EVENT_STOP;
        }

        if (hit.zone === 'outer') {
            this._hoveredSubIndex = hit.subIndex;
            this._activateCurrentSelection();
            return Clutter.EVENT_STOP;
        }

        if (hit.zone === 'inner') {
            this._activeSliceIndex = hit.sliceIndex;
            this._hoveredSubIndex = -1;
            this._updateSubArcForSlice(hit.sliceIndex);
            this._activateCurrentSelection();
            this._updateTooltip();
            this._canvas.queue_repaint();
        }
        return Clutter.EVENT_STOP;
    }

    _mapKeySymbol(sym) {
        if (sym === Clutter.KEY_Escape)
            return 'escape';
        if (sym === Clutter.KEY_BackSpace)
            return 'backspace';
        if (sym === Clutter.KEY_Left)
            return 'left';
        if (sym === Clutter.KEY_Right)
            return 'right';
        if (sym === Clutter.KEY_Up)
            return 'up';
        if (sym === Clutter.KEY_Down)
            return 'down';
        if (sym === Clutter.KEY_Tab)
            return 'tab';
        if (sym === Clutter.KEY_ISO_Left_Tab)
            return 'shift-tab';
        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space)
            return 'activate';
        return 'other';
    }

    _onKeyPress(event) {
        if (!this._visible)
            return Clutter.EVENT_PROPAGATE;

        const key = this._mapKeySymbol(event.get_key_symbol());
        const action = resolveRadialKeyAction(
            {
                activeSliceIndex: this._activeSliceIndex,
                hoveredSubIndex: this._hoveredSubIndex,
                busy: this._busy,
            },
            key,
            this._slices
        );

        switch (action.type) {
        case 'dismiss':
            this._onDismiss?.();
            return Clutter.EVENT_STOP;
        case 'exit-submenu':
            this._hoveredSubIndex = -1;
            this._keyboardFocus = true;
            this._updateTooltip();
            this._canvas.queue_repaint();
            return Clutter.EVENT_STOP;
        case 'select-slice':
            this.setActiveSlice(action.sliceIndex, {keyboard: true});
            return Clutter.EVENT_STOP;
        case 'select-sub':
            this._hoveredSubIndex = action.subIndex;
            this._keyboardFocus = true;
            this._updateTooltip();
            this._canvas.queue_repaint();
            return Clutter.EVENT_STOP;
        case 'activate':
            this._activateCurrentSelection();
            return Clutter.EVENT_STOP;
        case 'noop':
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const scale = normalizeScaleFactor(this._scaleFactor);
        const cx = w / (2 * scale);
        const cy = h / (2 * scale);

        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);

        cr.save();
        cr.scale(scale, scale);

        // Obsidian wheel base plate (separate sub-paths so no horizontal connector line is drawn)
        cr.newPath();
        cr.arc(cx, cy, WHEEL_RADIUS, 0, Math.PI * 2);
        cr.newSubPath();
        cr.arcNegative(cx, cy, WHEEL_INNER_DEAD_ZONE, Math.PI * 2, 0);
        cr.closePath();
        setSourceToken(cr, NOMON_COLORS.surfaceBase, 0.94);
        cr.fill();
        cr.newPath();
        cr.arc(cx, cy, WHEEL_RADIUS, 0, Math.PI * 2);
        setSourceToken(cr, NOMON_COLORS.borderExpanded, 0.14);
        cr.setLineWidth(1.0);
        cr.stroke();

        // Primary slices
        const gap = 0.02;
        for (let i = 0; i < this._slices.length; i++) {
            const slice = this._slices[i];
            const angle = this._sliceAngles[i];
            if (!angle)
                continue;

            const isActive = i === this._activeSliceIndex && this._hoveredSubIndex === -1;
            const isParent = i === this._activeSliceIndex && this._hoveredSubIndex >= 0;

            traceArcSlicePath(
                cr,
                cx,
                cy,
                WHEEL_INNER_DEAD_ZONE + 4,
                WHEEL_RADIUS - 3,
                angle.start + gap,
                angle.end - gap
            );

            if (isActive && slice.enabled) {
                setSourceToken(cr, NOMON_COLORS.activeBg, 0.98);
                cr.fillPreserve();
                setSourceToken(
                    cr,
                    this._keyboardFocus ? NOMON_COLORS.focusAccent : NOMON_COLORS.borderExpanded,
                    this._keyboardFocus ? 0.95 : 0.25
                );
                cr.setLineWidth(this._keyboardFocus ? 2.0 : 1.0);
                cr.stroke();
            } else if (isParent) {
                setSourceToken(cr, NOMON_COLORS.surfaceControlHover, 0.28);
                cr.fillPreserve();
                setSourceToken(cr, NOMON_COLORS.focusAccent, 0.85);
                cr.setLineWidth(1.2);
                cr.stroke();
            } else {
                setSourceToken(
                    cr,
                    slice.enabled ? NOMON_COLORS.surfaceCard : NOMON_COLORS.surfaceDisabled,
                    slice.enabled ? 0.06 : 0.03
                );
                cr.fillPreserve();
                setSourceToken(cr, NOMON_COLORS.borderCard, 0.09);
                cr.setLineWidth(1.0);
                cr.stroke();
            }

            // Label inside primary slice
            const labelR = (WHEEL_INNER_DEAD_ZONE + WHEEL_RADIUS) / 2 + 4;
            const pt = polarToCartesian(cx, cy, labelR, angle.mid);
            if (isActive && slice.enabled)
                setSourceToken(cr, NOMON_COLORS.inkOnActive, 1.0);
            else if (slice.enabled)
                setSourceToken(cr, NOMON_COLORS.inkPrimary, 0.94);
            else
                setSourceToken(cr, NOMON_COLORS.inkDisabled, 0.36);

            drawCenteredText(cr, slice.label, pt.x, pt.y, 11.5, isActive || isParent);

            // Subtle chevron dot indicator for slices with outer sub-arc formats
            if (slice.subActions && slice.subActions.length > 0) {
                const dotPt = polarToCartesian(cx, cy, WHEEL_RADIUS - 11, angle.mid);
                cr.newPath();
                cr.arc(dotPt.x, dotPt.y, 2.2, 0, Math.PI * 2);
                if (isActive && slice.enabled)
                    setSourceToken(cr, NOMON_COLORS.inkOnActive, 0.72);
                else if (isParent)
                    setSourceToken(cr, NOMON_COLORS.focusAccent, 0.95);
                else if (slice.enabled)
                    setSourceToken(cr, NOMON_COLORS.inkMuted, 0.65);
                else
                    setSourceToken(cr, NOMON_COLORS.inkDisabled, 0.30);
                cr.fill();
            }
        }

        // Outer sub-arc ring for active category
        if (this._activeSliceIndex >= 0 && this._activeSubSlices.length > 0) {
            const parent = this._slices[this._activeSliceIndex];
            for (let j = 0; j < this._activeSubSlices.length; j++) {
                const sub = parent.subActions[j];
                const subAngle = this._activeSubSlices[j];
                if (!sub || !subAngle)
                    continue;

                const isSubActive = j === this._hoveredSubIndex;
                traceArcSlicePath(
                    cr,
                    cx,
                    cy,
                    OUTER_RING_INNER,
                    OUTER_RING_OUTER,
                    subAngle.start,
                    subAngle.end
                );

                if (isSubActive && sub.enabled) {
                    setSourceToken(cr, NOMON_COLORS.activeBg, 0.98);
                    cr.fillPreserve();
                    setSourceToken(cr, NOMON_COLORS.focusAccent, 0.95);
                    cr.setLineWidth(this._keyboardFocus ? 2.0 : 1.2);
                    cr.stroke();
                } else {
                    setSourceToken(cr, NOMON_COLORS.surfaceBase, 0.94);
                    cr.fillPreserve();
                    setSourceToken(
                        cr,
                        sub.enabled ? NOMON_COLORS.borderExpanded : NOMON_COLORS.borderSubtle,
                        sub.enabled ? 0.16 : 0.08
                    );
                    cr.setLineWidth(1.0);
                    cr.stroke();
                }

                const textR = (OUTER_RING_INNER + OUTER_RING_OUTER) / 2;
                const pt = polarToCartesian(cx, cy, textR, subAngle.mid);
                if (isSubActive && sub.enabled)
                    setSourceToken(cr, NOMON_COLORS.inkOnActive, 1.0);
                else if (sub.enabled)
                    setSourceToken(cr, NOMON_COLORS.inkPrimary, 0.94);
                else
                    setSourceToken(cr, NOMON_COLORS.inkDisabled, 0.36);

                drawCenteredText(cr, sub.label, pt.x, pt.y, 10.5, true);
            }
        }

        // Crisp inner dead-zone ring
        cr.newPath();
        cr.arc(cx, cy, WHEEL_INNER_DEAD_ZONE, 0, Math.PI * 2);
        setSourceToken(cr, NOMON_COLORS.borderExpanded, 0.16);
        cr.setLineWidth(1.0);
        cr.stroke();

        cr.restore();
        cr.$dispose();
    }

    _destroy() {
        this._visible = false;
        if (this._root) {
            this._root.remove_all_transitions();
            this._root.set_scale(1, 1);
            try {
                Main.layoutManager.removeChrome(this._root);
            } catch {
                // Already removed
            }
            this._root.destroy();
            this._root = null;
        }
        this._canvas = null;
        this._centerPill = null;
        this._centerTitle = null;
        this._centerSubtitle = null;
        this._tooltip = null;
        this._lastWorkArea = null;
    }
}
