/**
 * ui/tooltipController.js
 *
 * Single responsibility: lightweight, leak-free hover tooltips for Nomon
 * Island icon-only buttons. Uses ResourceTracker for deterministic cleanup,
 * notify::hover with a ~350ms delay, dynamic accessible_name text lookup,
 * non-focusable positioning on Main.layoutManager.uiGroup, and immediate
 * dismissal on click, pointer leave, visibility loss, collapse, or disposal.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {ISLAND_THEME_CLASSES} from '../logic/themeLogic.js';
import {
    TOOLTIP_DELAY_MS,
    TOOLTIP_EDGE_MARGIN_PX,
    TOOLTIP_GAP_PX,
    computeTooltipPosition,
} from '../logic/tooltipLogic.js';
import {getScaleFactor, isActorAlive} from './viewUtils.js';

const TOOLTIP_FADE_MS = 110;

export class HoverTooltipController {
    constructor(tracker, {delayMs = TOOLTIP_DELAY_MS, getDuration = null} = {}) {
        this._scope = tracker.createScope();
        this._delayMs = delayMs;
        this._getDuration = typeof getDuration === 'function' ? getDuration : null;
        this._showTimer = 0;
        this._pendingActor = null;
        this._activeActor = null;
        this._label = null;
        this._themeState = {isLight: false, isHighContrast: false};
        this._destroyed = false;

        this._scope.addCleanup(() => {
            this.destroy();
        });
    }

    /**
     * Attaches hover and keyboard-focus tooltip behavior to an interactive
     * St.Widget/St.Button, reading text dynamically from `actor.accessible_name`
     * (or `getText`). When `scope` is provided, listeners are bound to that
     * child ResourceTracker scope so dynamic widgets do not leak signal entries.
     */
    attach(actor, {getText = null, scope = null} = {}) {
        if (this._destroyed || !isActorAlive(actor))
            return;

        const targetScope = scope ?? this._scope;
        const resolveText = typeof getText === 'function'
            ? getText
            : () => (isActorAlive(actor) ? actor.accessible_name : '');

        targetScope.connect(actor, 'notify::hover', () => {
            if (this._destroyed || !isActorAlive(actor))
                return;
            if (actor.hover && actor.visible && actor.mapped && actor.reactive) {
                this._scheduleShow(actor, resolveText);
            } else if (!actor.has_key_focus?.() &&
                (this._pendingActor === actor || this._activeActor === actor)) {
                this.hide();
            }
        });

        targetScope.connect(actor, 'key-focus-in', () => {
            if (this._destroyed || !isActorAlive(actor))
                return;
            if (actor.visible && actor.mapped && actor.reactive)
                this._scheduleShow(actor, resolveText);
        });

        targetScope.connect(actor, 'key-focus-out', () => {
            if (this._destroyed || !isActorAlive(actor))
                return;
            if (!actor.hover && (this._pendingActor === actor || this._activeActor === actor))
                this.hide();
        });

        targetScope.connect(actor, 'clicked', () => {
            this.hide();
        });

        targetScope.connect(actor, 'button-press-event', () => {
            this.hide();
            return Clutter.EVENT_PROPAGATE;
        });

        targetScope.connect(actor, 'notify::visible', () => {
            if (!isActorAlive(actor) || !actor.visible) {
                if (this._pendingActor === actor || this._activeActor === actor)
                    this.hide();
            }
        });

        targetScope.connect(actor, 'destroy', () => {
            if (this._pendingActor === actor || this._activeActor === actor)
                this.hide();
        });
    }

    _cancelTimer() {
        if (this._showTimer) {
            this._scope.removeSource(this._showTimer);
            this._showTimer = 0;
        }
    }

    _scheduleShow(actor, resolveText) {
        this._cancelTimer();
        this._pendingActor = actor;

        this._showTimer = this._scope.timeout(this._delayMs, () => {
            this._showTimer = 0;
            if (this._destroyed || this._pendingActor !== actor)
                return false;
            this._showForActor(actor, resolveText);
            return false;
        });
    }

    _ensureLabel() {
        if (isActorAlive(this._label))
            return this._label;

        const uiGroup = Main.layoutManager?.uiGroup;
        if (!isActorAlive(uiGroup))
            return null;

        this._label = new St.Label({
            style_class: 'nomon-island-tooltip',
            text: '',
            reactive: false,
            can_focus: false,
            visible: false,
            opacity: 0,
        });
        this._scope.connect(this._label, 'destroy', () => {
            this._label = null;
        });
        uiGroup.add_child(this._label);
        this._applyThemeToLabel();
        return this._label;
    }

    setThemeState({isLight = false, isHighContrast = false} = {}) {
        this._themeState = {
            isLight: Boolean(isLight),
            isHighContrast: Boolean(isHighContrast),
        };
        this._applyThemeToLabel();
    }

    _applyThemeToLabel() {
        if (!isActorAlive(this._label))
            return;

        if (this._themeState.isLight)
            this._label.add_style_class_name(ISLAND_THEME_CLASSES.LIGHT);
        else
            this._label.remove_style_class_name(ISLAND_THEME_CLASSES.LIGHT);

        if (this._themeState.isHighContrast)
            this._label.add_style_class_name(ISLAND_THEME_CLASSES.HIGH_CONTRAST);
        else
            this._label.remove_style_class_name(ISLAND_THEME_CLASSES.HIGH_CONTRAST);
    }

    _findMonitorForPoint(x, y) {
        const monitors = Main.layoutManager?.monitors;
        if (Array.isArray(monitors)) {
            for (const m of monitors) {
                if (m && x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height)
                    return m;
            }
        }
        return Main.layoutManager?.primaryMonitor ?? null;
    }

    _resolveDuration(baseMs) {
        if (typeof this._getDuration === 'function')
            return Math.max(0, Math.round(Number(this._getDuration(baseMs)) || 0));
        try {
            const settings = St.Settings?.get?.();
            if (settings && typeof settings.enable_animations === 'boolean' && !settings.enable_animations)
                return 0;
        } catch {
            // Default to animations enabled when St.Settings is unavailable
        }
        return baseMs;
    }

    _showForActor(actor, resolveText) {
        if (this._destroyed || !isActorAlive(actor))
            return;
        if (!(actor.hover || actor.has_key_focus?.()) || !actor.visible || !actor.mapped || !actor.reactive)
            return;

        const text = String(resolveText?.() ?? '').trim();
        if (!text)
            return;

        const label = this._ensureLabel();
        if (!isActorAlive(label))
            return;

        const uiGroup = Main.layoutManager?.uiGroup;
        if (isActorAlive(uiGroup) && typeof uiGroup.set_child_above_sibling === 'function')
            uiGroup.set_child_above_sibling(label, null);

        label.remove_all_transitions();
        label.text = text;

        const [anchorX, anchorY] = actor.get_transformed_position();
        const [anchorWidth, anchorHeight] = actor.get_transformed_size();
        const [, natW] = label.get_preferred_width(-1);
        const [, natH] = label.get_preferred_height(-1);
        const scale = getScaleFactor(actor);
        const monitor = this._findMonitorForPoint(
            anchorX + anchorWidth / 2,
            anchorY + anchorHeight / 2
        );

        const {x, y} = computeTooltipPosition({
            anchorX,
            anchorY,
            anchorWidth,
            anchorHeight,
            tooltipWidth: natW,
            tooltipHeight: natH,
            monitor,
            gap: Math.round(TOOLTIP_GAP_PX * scale),
            margin: Math.round(TOOLTIP_EDGE_MARGIN_PX * scale),
        });

        label.set_position(x, y);
        this._activeActor = actor;

        const duration = this._resolveDuration(TOOLTIP_FADE_MS);
        if (duration <= 0) {
            label.opacity = 255;
            label.visible = true;
            return;
        }

        label.opacity = 0;
        label.visible = true;
        label.ease({
            opacity: 255,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    hide() {
        this._cancelTimer();
        this._pendingActor = null;
        this._activeActor = null;

        if (isActorAlive(this._label)) {
            this._label.remove_all_transitions();
            this._label.visible = false;
            this._label.opacity = 0;
        }
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._cancelTimer();
        this._pendingActor = null;
        this._activeActor = null;

        const label = this._label;
        this._label = null;
        if (label && !isObjectDisposed(label)) {
            try {
                label.remove_all_transitions();
                label.destroy();
            } catch {
                // Label already destroyed
            }
        }

        this._scope.dispose();
    }
}
