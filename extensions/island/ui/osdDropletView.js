/**
 * extensions/island/ui/osdDropletView.js
 *
 * Single responsibility: render a slim, liquid-droplet OSD chin seamlessly
 * fused beneath Nomon Island's compact pill for level-bar OSDs (volume,
 * display brightness, keyboard backlight) and concise status-label OSDs
 * (microphone mute, touchpad, airplane mode, keyboard layout, rotation lock).
 *
 * - Draws organic concave liquid fillet shoulders via St.DrawingArea (Cairo).
 * - Animates exclusively with GPU-composited properties (opacity, scale_y,
 *   translation_y, scale_x) — never eases x, y, width, or height.
 * - Reserves zero workspace struts and never intercepts pointer events.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    OSD_DISPLAY_MODES,
    OSD_DROPLET_CLOSED_STATE,
    OSD_DROPLET_OPEN_STATE,
    OSD_DROPLET_PHASES,
    computeDropletGeometry,
    resolveDropletDisplayState,
    resolveDropletShowTransition,
} from '../logic/osdDropletLogic.js';
import {getScaleFactor, isActorAlive} from './viewUtils.js';

const HIDE_DELAY_MS = 1600;
const SHOW_DURATION_MS = 190;
const HIDE_DURATION_MS = 140;
const BAR_DURATION_MS = 90;

export class OsdDropletView {
    constructor(tracker, {getAnchorRect = () => null} = {}) {
        this._tracker = tracker;
        this._getAnchorRect = getAnchorRect;
        this._themeState = {isLight: false, isHighContrast: false};
        this._geometry = null;
        this._displayMode = OSD_DISPLAY_MODES.BAR;
        this._visible = false;
        this._phase = OSD_DROPLET_PHASES.HIDDEN;
        this._animGeneration = 0;
        this._hideTimerId = 0;
        this._destroyed = false;

        this._container = new St.Widget({
            style_class: 'nomon-island-osd-droplet',
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            visible: false,
            opacity: 0,
        });
        this._container.set_pivot_point(0.5, 0.0);

        this._bgCanvas = new St.DrawingArea({
            x_expand: true,
            y_expand: true,
        });
        this._tracker.connect(this._bgCanvas, 'repaint', area => this._drawSurface(area));
        this._container.add_child(this._bgCanvas);

        this._contentBox = new St.BoxLayout({
            style_class: 'nomon-island-osd-droplet-content',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._icon = new St.Icon({
            style_class: 'nomon-island-osd-droplet-icon',
            icon_name: 'audio-volume-medium-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._contentBox.add_child(this._icon);

        this._track = new St.Widget({
            style_class: 'nomon-island-osd-droplet-track',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fill = new St.Widget({
            style_class: 'nomon-island-osd-droplet-fill',
            x_expand: true,
            y_expand: true,
        });
        this._fill.set_pivot_point(0.0, 0.5);
        this._fill.scale_x = 0;
        this._track.add_child(this._fill);
        this._contentBox.add_child(this._track);

        this._pctLabel = new St.Label({
            style_class: 'nomon-island-osd-droplet-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._contentBox.add_child(this._pctLabel);

        this._statusLabel = new St.Label({
            style_class: 'nomon-island-osd-droplet-status',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._contentBox.add_child(this._statusLabel);

        this._container.add_child(this._contentBox);

        Main.layoutManager.addTopChrome(this._container, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        this._tracker.connect(this._container, 'destroy', () => {
            this._destroyed = true;
        });
        this._tracker.addCleanup(() => this.destroy());
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this._container);
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return true;
        }
    }

    _cancelHideTimer() {
        if (this._hideTimerId) {
            this._tracker?.removeSource?.(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _applyGeometry(anchorRect) {
        if (!this._isAlive())
            return false;

        const rect = anchorRect ?? this._getAnchorRect?.() ?? null;
        const sf = getScaleFactor(this._container);
        const geom = computeDropletGeometry({anchorRect: rect, scaleFactor: sf});
        if (!geom)
            return false;

        const sizeChanged = !this._geometry ||
            this._geometry.totalWidth !== geom.totalWidth ||
            this._geometry.height !== geom.height ||
            this._geometry.filletWidth !== geom.filletWidth ||
            this._geometry.fused !== geom.fused;

        this._geometry = geom;
        this._container.set_position(geom.x, geom.y);
        if (sizeChanged) {
            this._container.set_size(geom.totalWidth, geom.height);
            this._bgCanvas?.queue_repaint();
        }
        return true;
    }

    _drawSurface(area) {
        if (!this._isAlive() || !this._geometry)
            return;

        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (w <= 0 || h <= 0) {
            cr.$dispose?.();
            return;
        }

        const {filletWidth: f, fused} = this._geometry;
        const {isLight, isHighContrast} = this._themeState;

        if (isHighContrast && isLight)
            cr.setSourceRGBA(1, 1, 1, 1);
        else if (isHighContrast)
            cr.setSourceRGBA(0, 0, 0, 1);
        else if (isLight)
            cr.setSourceRGBA(246 / 255, 246 / 255, 248 / 255, 0.96);
        else
            cr.setSourceRGBA(10 / 255, 10 / 255, 12 / 255, 1);

        if (fused && f > 0) {
            const r = Math.min(h * 0.48, (w - 2 * f) * 0.25);
            const dropY = Math.min(f * 0.85, h - r);

            cr.moveTo(0, 0);
            cr.lineTo(w, 0);
            cr.curveTo(w - f * 0.65, 0, w - f, f * 0.28, w - f, dropY);
            cr.lineTo(w - f, h - r);
            cr.arc(w - f - r, h - r, r, 0, Math.PI / 2);
            cr.lineTo(f + r, h);
            cr.arc(f + r, h - r, r, Math.PI / 2, Math.PI);
            cr.lineTo(f, dropY);
            cr.curveTo(f, f * 0.28, f * 0.65, 0, 0, 0);
            cr.closePath();
            cr.fill();

            // Subtle hairline along the droplet outline only (not top seam)
            if (isHighContrast) {
                cr.setLineWidth(1.5);
                if (isLight)
                    cr.setSourceRGBA(0, 0, 0, 1);
                else
                    cr.setSourceRGBA(1, 1, 1, 1);
            } else if (isLight) {
                cr.setLineWidth(1);
                cr.setSourceRGBA(0, 0, 0, 0.12);
            } else {
                cr.setLineWidth(1);
                cr.setSourceRGBA(1, 1, 1, 0.06);
            }

            cr.moveTo(w, 0.5);
            cr.curveTo(w - f * 0.65, 0.5, w - f - 0.5, f * 0.28, w - f - 0.5, dropY);
            cr.lineTo(w - f - 0.5, h - r);
            cr.arc(w - f - r, h - r, Math.max(1, r - 0.5), 0, Math.PI / 2);
            cr.lineTo(f + r, h - 0.5);
            cr.arc(f + r, h - r, Math.max(1, r - 0.5), Math.PI / 2, Math.PI);
            cr.lineTo(f + 0.5, dropY);
            cr.curveTo(f + 0.5, f * 0.28, f * 0.65, 0.5, 0, 0.5);
            cr.stroke();
        } else {
            // Standalone mini-pill fallback (e.g. when micro-capsule is narrower than droplet)
            const r = Math.min(h / 2, w / 2);
            cr.arc(w - r, r, r, -Math.PI / 2, Math.PI / 2);
            cr.arc(r, r, r, Math.PI / 2, (3 * Math.PI) / 2);
            cr.closePath();
            cr.fillPreserve();

            if (isHighContrast) {
                cr.setLineWidth(1.5);
                cr.setSourceRGBA(isLight ? 0 : 1, isLight ? 0 : 1, isLight ? 0 : 1, 1);
            } else if (isLight) {
                cr.setLineWidth(1);
                cr.setSourceRGBA(0, 0, 0, 0.12);
            } else {
                cr.setLineWidth(1);
                cr.setSourceRGBA(1, 1, 1, 0.08);
            }
            cr.stroke();
        }

        cr.$dispose?.();
    }

    setThemeState(themeState = {}) {
        if (!this._isAlive())
            return;

        this._themeState = {
            isLight: Boolean(themeState.isLight),
            isHighContrast: Boolean(themeState.isHighContrast),
        };

        if (this._themeState.isLight)
            this._container.add_style_class_name('nomon-island-theme-light');
        else
            this._container.remove_style_class_name('nomon-island-theme-light');

        if (this._themeState.isHighContrast)
            this._container.add_style_class_name('nomon-island-theme-high-contrast');
        else
            this._container.remove_style_class_name('nomon-island-theme-high-contrast');

        this._bgCanvas?.queue_repaint();
    }

    syncAnchor(anchorRect, {hideIfExpanded = false} = {}) {
        if (!this._isAlive())
            return;
        if (hideIfExpanded) {
            this.hide({animate: false});
            return;
        }
        if (this._visible || this._phase === OSD_DROPLET_PHASES.HIDING)
            this._applyGeometry(anchorRect);
    }

    show(payload = {}) {
        if (!this._isAlive())
            return;

        if (!this._applyGeometry(null))
            return;

        const previousPhase = this._phase;
        const wasOnScreen = previousPhase !== OSD_DROPLET_PHASES.HIDDEN;
        const animate = this._animationsEnabled();
        const state = resolveDropletDisplayState(payload, {
            wasVisible: wasOnScreen,
            previousMode: this._displayMode,
            animationsEnabled: animate,
        });
        this._displayMode = state.displayMode;

        if (!isObjectDisposed(this._icon))
            this._icon.icon_name = state.iconName;

        if (state.muted)
            this._container.add_style_class_name('nomon-island-osd-droplet-muted');
        else
            this._container.remove_style_class_name('nomon-island-osd-droplet-muted');

        if (state.showStatus)
            this._container.add_style_class_name('nomon-island-osd-droplet-status-mode');
        else
            this._container.remove_style_class_name('nomon-island-osd-droplet-status-mode');

        if (!isObjectDisposed(this._track))
            this._track.visible = state.showBar;
        if (!isObjectDisposed(this._pctLabel)) {
            this._pctLabel.visible = state.showBar;
            if (state.showBar)
                this._pctLabel.text = state.pctText;
        }
        if (!isObjectDisposed(this._statusLabel)) {
            this._statusLabel.visible = state.showStatus;
            if (state.showStatus)
                this._statusLabel.text = state.statusText;
        }

        if (!isObjectDisposed(this._fill)) {
            this._fill.remove_all_transitions?.();
            if (state.showBar) {
                if (state.animateBar) {
                    this._fill.ease({
                        scale_x: state.targetScaleX,
                        duration: BAR_DURATION_MS,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                } else {
                    this._fill.scale_x = state.targetScaleX;
                }
            }
        }

        const transition = resolveDropletShowTransition({
            phase: previousPhase,
            animationsEnabled: animate,
        });

        this._visible = true;
        this._phase = transition.nextPhase;

        if (transition.cancelTransitions) {
            this._animGeneration += 1;
            this._container.remove_all_transitions?.();
        }

        if (transition.resetToClosedBeforeShow) {
            this._container.opacity = OSD_DROPLET_CLOSED_STATE.opacity;
            this._container.scale_y = OSD_DROPLET_CLOSED_STATE.scaleY;
            this._container.translation_y = OSD_DROPLET_CLOSED_STATE.translationY;
        } else if (transition.snapToOpen) {
            this._container.opacity = OSD_DROPLET_OPEN_STATE.opacity;
            this._container.scale_y = OSD_DROPLET_OPEN_STATE.scaleY;
            this._container.translation_y = OSD_DROPLET_OPEN_STATE.translationY;
        }

        if (transition.invalidateCanvasBeforeShow)
            this._bgCanvas?.queue_repaint();

        if (!this._container.visible)
            this._container.visible = true;

        if (transition.startShowAnimation) {
            const gen = ++this._animGeneration;
            this._container.ease({
                opacity: OSD_DROPLET_OPEN_STATE.opacity,
                scale_y: OSD_DROPLET_OPEN_STATE.scaleY,
                translation_y: OSD_DROPLET_OPEN_STATE.translationY,
                duration: SHOW_DURATION_MS,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._animGeneration === gen && this._isAlive() && this._visible)
                        this._phase = OSD_DROPLET_PHASES.OPEN;
                },
            });
        }

        this._cancelHideTimer();
        this._hideTimerId = this._tracker.timeout(HIDE_DELAY_MS, () => {
            this._hideTimerId = 0;
            this.hide({animate: true});
            return false;
        });
    }

    hide({animate = true} = {}) {
        this._cancelHideTimer();
        if (!this._isAlive() || this._phase === OSD_DROPLET_PHASES.HIDDEN)
            return;
        if (this._phase === OSD_DROPLET_PHASES.HIDING && animate)
            return;

        this._visible = false;
        const gen = ++this._animGeneration;
        this._container.remove_all_transitions?.();

        if (animate && this._animationsEnabled()) {
            this._phase = OSD_DROPLET_PHASES.HIDING;
            this._container.ease({
                opacity: OSD_DROPLET_CLOSED_STATE.opacity,
                scale_y: OSD_DROPLET_CLOSED_STATE.scaleY,
                translation_y: OSD_DROPLET_CLOSED_STATE.translationY,
                duration: HIDE_DURATION_MS,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    if (this._animGeneration === gen && this._isAlive() && !this._visible) {
                        this._phase = OSD_DROPLET_PHASES.HIDDEN;
                        this._container.visible = false;
                        this._container.opacity = OSD_DROPLET_CLOSED_STATE.opacity;
                        this._container.scale_y = OSD_DROPLET_OPEN_STATE.scaleY;
                        this._container.translation_y = OSD_DROPLET_OPEN_STATE.translationY;
                    }
                },
            });
        } else {
            this._phase = OSD_DROPLET_PHASES.HIDDEN;
            this._container.visible = false;
            this._container.opacity = OSD_DROPLET_CLOSED_STATE.opacity;
            this._container.scale_y = OSD_DROPLET_OPEN_STATE.scaleY;
            this._container.translation_y = OSD_DROPLET_OPEN_STATE.translationY;
        }
    }

    destroy() {
        this._cancelHideTimer();
        this._animGeneration += 1;
        this._visible = false;
        this._phase = OSD_DROPLET_PHASES.HIDDEN;
        if (!this._container)
            return;

        const actor = this._container;
        this._container = null;
        this._bgCanvas = null;
        this._contentBox = null;
        this._icon = null;
        this._track = null;
        this._fill = null;
        this._pctLabel = null;
        this._statusLabel = null;
        this._destroyed = true;

        if (!isObjectDisposed(actor)) {
            try {
                actor.remove_all_transitions?.();
                Main.layoutManager?.removeChrome?.(actor);
                actor.destroy();
            } catch {
                // Already destroyed
            }
        }
    }
}
