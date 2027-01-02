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

import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    applyActorA11y,
    formatAccessibleParts,
    setActorAccessibleName,
} from '../lib/shared/a11yHelpers.js';
import {NOMON_MOTION, getNomonColors} from '../lib/shared/designTokens.js';
import {
    POPUP_CHROME_OPTIONS,
    animatePopupClose,
    animatePopupOpen,
    destroyTopChromeActor,
    getMonitorAtPoint,
    getStageScaleFactor,
    mountTopChromeActor,
    observeStageScaleFactor,
    resolveMonitorScaleFactor,
} from '../lib/shared/popupModal.js';
import {
    OUTER_RING_INNER,
    OUTER_RING_OUTER,
    PRIMARY_SLICE_LABEL_OFFSET,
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
    resolveRadialTooltip,
} from '../logic/radialGeometry.js';
import {extractFileMetadata} from '../logic/uriParser.js';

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
        return name.length > 64 ? `${name.slice(0, 61)}…` : name;
    }
    return `${filePaths.length} files`;
}

export class RadialMenuView {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} callbacks
     * @param {(action: object) => void} callbacks.onSelectAction
     * @param {() => void} callbacks.onDismiss
     * @param {(info: {label: string, sliceLabel: string, missingPackage: string|null}) => void} [callbacks.onMissingTool]
     */
    constructor(tracker, {onSelectAction, onDismiss, onMissingTool = null}) {
        this._tracker = tracker;
        this._onSelectAction = onSelectAction;
        this._onDismiss = onDismiss;
        this._onMissingTool = onMissingTool;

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
        this._themeState = null;

        this._buildActors();
        this._tracker.addCleanup(() => this._destroy());
    }

    setThemeState(themeState) {
        this._themeState = themeState ?? null;
        if (this._visible)
            this._canvas?.queue_repaint?.();
    }

    _getScaleFactor(x = this._lastPointerX, y = this._lastPointerY) {
        try {
            const stageScaleFactor = getStageScaleFactor(St, globalThis.global?.stage ?? null);
            const display = globalThis.global?.display ?? null;
            let px = x;
            let py = y;
            if (!Number.isFinite(px) || !Number.isFinite(py)) {
                const coords = globalThis.global?.get_pointer?.();
                if (Array.isArray(coords) && coords.length >= 2) {
                    px = coords[0];
                    py = coords[1];
                }
            }

            let idx = Main.layoutManager?.primaryIndex ?? 0;
            if (Mtk?.Rectangle && Number.isFinite(px) && Number.isFinite(py)) {
                const rect = new Mtk.Rectangle({
                    x: Math.round(px),
                    y: Math.round(py),
                    width: 1,
                    height: 1,
                });
                const found = display?.get_monitor_index_for_rect?.(rect);
                if (Number.isInteger(found) && found >= 0)
                    idx = found;
            }

            const displayScale = display?.get_monitor_scale?.(idx);
            const monitor = Number.isFinite(displayScale) && displayScale > 0
                ? {geometry_scale: displayScale}
                : getMonitorAtPoint(px, py, {
                    layoutManager: Main.layoutManager,
                    display,
                    Mtk,
                });

            return normalizeScaleFactor(resolveMonitorScaleFactor({monitor, stageScaleFactor}));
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
        const nextScale = this._getScaleFactor(this._lastPointerX, this._lastPointerY);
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
        applyActorA11y(this._root, {
            role: Atk.Role.DIALOG,
            name: 'Nomon File Actions',
            canFocus: true,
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
        this._centerTitle.clutter_text.line_wrap = false;
        this._centerTitle.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;

        this._centerSubtitle = new St.Label({
            style_class: 'nomon-file-center-subtitle',
            text: 'Esc to close',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._centerSubtitle.clutter_text.line_wrap = false;
        this._centerSubtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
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

        observeStageScaleFactor(this._tracker, {
            St,
            stage: global.stage,
            onChange: () => this._onScaleFactorChanged(),
        });

        mountTopChromeActor(this._root, Main.layoutManager, POPUP_CHROME_OPTIONS);
    }

    _positionCenterPill() {
        // Centering is handled dynamically by Clutter.AlignConstraint on _centerPill.
    }

    _syncAccessibleName() {
        if (!this._root)
            return;

        const parts = ['Nomon File Actions'];
        if (this._filePaths.length > 0)
            parts.push(formatCenterTitle(this._filePaths));

        if (this._busy) {
            parts.push(this._centerSubtitle?.text || 'Processing…');
        } else if (this._activeSliceIndex >= 0 && this._activeSliceIndex < this._slices.length) {
            const slice = this._slices[this._activeSliceIndex];
            if (this._hoveredSubIndex >= 0 &&
                Array.isArray(slice.subActions) &&
                this._hoveredSubIndex < slice.subActions.length) {
                const sub = slice.subActions[this._hoveredSubIndex];
                const subText = sub.enabled ? sub.label : `${sub.label} (Unavailable)`;
                parts.push(`${slice.label}: ${subText}`);
            } else if (slice.label) {
                const hasSubActions = Array.isArray(slice.subActions) && slice.subActions.length > 0;
                const sliceText = slice.enabled || hasSubActions
                    ? slice.label
                    : `${slice.label} (Unavailable)`;
                parts.push(sliceText);
            }
        }

        setActorAccessibleName(this._root, formatAccessibleParts(parts));
    }

    _updateTooltip() {
        const slice = this._activeSliceIndex >= 0 && this._activeSliceIndex < this._slices.length
            ? this._slices[this._activeSliceIndex]
            : null;
        const {text, isWarn} = resolveRadialTooltip(slice, {
            hoveredSubIndex: this._hoveredSubIndex,
            keyboardFocus: this._keyboardFocus,
        });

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

        this._scaleFactor = this._getScaleFactor(pointerX, pointerY);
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
        this._syncAccessibleName();
        this._canvas.queue_repaint();

        this._visible = true;
        animatePopupOpen(this._root, {
            St,
            Clutter,
            openScale: 0.86,
            duration: NOMON_MOTION.transitionMs,
        });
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
        this._syncAccessibleName();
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
        this._syncAccessibleName();
        this._canvas.queue_repaint();
    }

    close() {
        if (!this._visible)
            return;

        this._visible = false;
        this._busy = false;
        this._tooltip.hide();
        animatePopupClose(this._root, {
            St,
            Clutter,
            closeScale: 0.90,
            duration: NOMON_MOTION.microMs,
            isVisible: () => this._visible,
        });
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
            this._syncAccessibleName();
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
            if (sub.missingPackage) {
                this._onMissingTool?.({
                    label: sub.label,
                    sliceLabel: slice.label,
                    missingPackage: sub.missingPackage,
                });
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
                this._syncAccessibleName();
                this._canvas.queue_repaint();
                return true;
            }
        }

        if (!slice.enabled && slice.missingPackage) {
            this._onMissingTool?.({
                label: slice.label,
                sliceLabel: slice.label,
                missingPackage: slice.missingPackage,
            });
            return true;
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
            if (this._visible) {
                this._updateTooltip();
                this._syncAccessibleName();
                this._canvas.queue_repaint();
            }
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
        case 'enter-submenu':
            this._activeSliceIndex = action.sliceIndex;
            this._updateSubArcForSlice(action.sliceIndex);
            this._hoveredSubIndex = action.subIndex;
            this._keyboardFocus = true;
            this._updateTooltip();
            this._syncAccessibleName();
            this._canvas.queue_repaint();
            return Clutter.EVENT_STOP;
        case 'exit-submenu':
            this._hoveredSubIndex = -1;
            this._keyboardFocus = true;
            this._updateTooltip();
            this._syncAccessibleName();
            this._canvas.queue_repaint();
            return Clutter.EVENT_STOP;
        case 'select-slice':
            this.setActiveSlice(action.sliceIndex, {keyboard: true});
            return Clutter.EVENT_STOP;
        case 'select-sub':
            this._hoveredSubIndex = action.subIndex;
            this._keyboardFocus = true;
            this._updateTooltip();
            this._syncAccessibleName();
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

        const colors = getNomonColors(this._themeState);
        const isLight = this._themeState?.dark === false;
        const isHighContrast = this._themeState?.highContrast === true;
        const disabledTextAlpha = isHighContrast ? 0.72 : (isLight ? 0.62 : 0.60);
        const disabledDotAlpha = isHighContrast ? 0.62 : (isLight ? 0.52 : 0.50);
        const inactiveBorderAlpha = isLight ? 0.16 : 0.09;

        // Obsidian wheel base plate (separate sub-paths so no horizontal connector line is drawn)
        cr.newPath();
        cr.arc(cx, cy, WHEEL_RADIUS, 0, Math.PI * 2);
        cr.newSubPath();
        cr.arcNegative(cx, cy, WHEEL_INNER_DEAD_ZONE, Math.PI * 2, 0);
        cr.closePath();
        setSourceToken(cr, colors.surfaceBase, 0.94);
        cr.fill();
        cr.newPath();
        cr.arc(cx, cy, WHEEL_RADIUS, 0, Math.PI * 2);
        setSourceToken(cr, colors.borderExpanded, 0.14);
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
                setSourceToken(cr, colors.activeBg, 0.98);
                cr.fillPreserve();
                setSourceToken(
                    cr,
                    this._keyboardFocus ? colors.focusAccent : colors.borderExpanded,
                    this._keyboardFocus ? 0.95 : 0.25
                );
                cr.setLineWidth(this._keyboardFocus ? 2.0 : 1.0);
                cr.stroke();
            } else if (isParent) {
                setSourceToken(cr, colors.surfaceControlHover, 0.28);
                cr.fillPreserve();
                setSourceToken(cr, colors.focusAccent, 0.85);
                cr.setLineWidth(1.2);
                cr.stroke();
            } else {
                setSourceToken(
                    cr,
                    slice.enabled ? colors.surfaceCard : colors.surfaceDisabled,
                    slice.enabled ? 0.06 : 0.03
                );
                cr.fillPreserve();
                setSourceToken(cr, colors.borderCard, inactiveBorderAlpha);
                cr.setLineWidth(1.0);
                cr.stroke();
            }

            // Label inside primary slice
            const labelR = (WHEEL_INNER_DEAD_ZONE + WHEEL_RADIUS) / 2 + PRIMARY_SLICE_LABEL_OFFSET;
            const pt = polarToCartesian(cx, cy, labelR, angle.mid);
            if (isActive && slice.enabled)
                setSourceToken(cr, colors.inkOnActive, 1.0);
            else if (slice.enabled)
                setSourceToken(cr, colors.inkPrimary, 0.94);
            else
                setSourceToken(cr, colors.inkDisabled, disabledTextAlpha);

            drawCenteredText(cr, slice.label, pt.x, pt.y, 11.5, isActive || isParent);

            // Subtle chevron dot indicator for slices with outer sub-arc formats
            if (slice.subActions && slice.subActions.length > 0) {
                const dotPt = polarToCartesian(cx, cy, WHEEL_RADIUS - 9, angle.mid);
                cr.newPath();
                cr.arc(dotPt.x, dotPt.y, 2.2, 0, Math.PI * 2);
                if (isActive && slice.enabled)
                    setSourceToken(cr, colors.inkOnActive, 0.72);
                else if (isParent)
                    setSourceToken(cr, colors.focusAccent, 0.95);
                else if (slice.enabled)
                    setSourceToken(cr, colors.inkMuted, 0.65);
                else
                    setSourceToken(cr, colors.inkDisabled, disabledDotAlpha);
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
                    setSourceToken(cr, colors.activeBg, 0.98);
                    cr.fillPreserve();
                    setSourceToken(cr, colors.focusAccent, 0.95);
                    cr.setLineWidth(this._keyboardFocus ? 2.0 : 1.2);
                    cr.stroke();
                } else {
                    setSourceToken(cr, colors.surfaceBase, 0.94);
                    cr.fillPreserve();
                    setSourceToken(
                        cr,
                        sub.enabled ? colors.borderExpanded : colors.borderSubtle,
                        sub.enabled ? 0.16 : 0.08
                    );
                    cr.setLineWidth(1.0);
                    cr.stroke();
                }

                const textR = (OUTER_RING_INNER + OUTER_RING_OUTER) / 2;
                const pt = polarToCartesian(cx, cy, textR, subAngle.mid);
                if (isSubActive && sub.enabled)
                    setSourceToken(cr, colors.inkOnActive, 1.0);
                else if (sub.enabled)
                    setSourceToken(cr, colors.inkPrimary, 0.94);
                else
                    setSourceToken(cr, colors.inkDisabled, disabledTextAlpha);

                drawCenteredText(cr, sub.label, pt.x, pt.y, 10.5, true);
            }
        }

        // Crisp inner dead-zone ring
        cr.newPath();
        cr.arc(cx, cy, WHEEL_INNER_DEAD_ZONE, 0, Math.PI * 2);
        setSourceToken(cr, colors.borderExpanded, 0.16);
        cr.setLineWidth(1.0);
        cr.stroke();

        cr.restore();
        cr.$dispose();
    }

    _destroy() {
        this._visible = false;
        if (this._root) {
            destroyTopChromeActor(this._root, Main.layoutManager);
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
