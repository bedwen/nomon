/**
 * ui/focusBorderOverlay.js
 *
 * Lightweight non-interactive St.Widget focus border overlay for the active
 * focused window in Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from ../services/.
 * - Never reserves workspace struts (affectsStruts: false; attached directly to
 *   global.window_group with reactive: false, can_focus: false) and stacked
 *   immediately above the focused window's MetaWindowActor so it stays strictly
 *   below all shell chrome (Main.layoutManager.uiGroup).
 * - Updates geometry immediately via set_position() / set_size() and animates
 *   GPU-composited opacity only (never x/y/width/height via .ease()).
 * - Full deterministic cleanup via ResourceTracker.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    buildFocusBorderStyle,
    normalizeFocusBorderColor,
    resolveFocusBorderCornerRadius,
} from '../logic/focusBorderLogic.js';

const FADE_IN_MS = 90;

export class FocusBorderOverlay {
    constructor(tracker, {windowGroup = null} = {}) {
        this._tracker = tracker;
        this._windowGroupOverride = windowGroup;
        this._actor = null;
        this._visible = false;
        this._lastRect = null;
        this._lastStyleKey = '';
        this._lastTiled = null;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _getWindowGroup() {
        if (this._windowGroupOverride)
            return this._windowGroupOverride;
        return globalThis.global?.window_group ?? null;
    }

    _ensureActor() {
        const windowGroup = this._getWindowGroup();
        if (!windowGroup || isObjectDisposed(windowGroup))
            return null;

        if (this._actor && !isObjectDisposed(this._actor)) {
            const parent = this._actor.get_parent?.() ?? null;
            if (parent !== windowGroup) {
                try {
                    if (parent && !isObjectDisposed(parent))
                        parent.remove_child(this._actor);
                    windowGroup.add_child(this._actor);
                } catch {
                    return null;
                }
            }
            return this._actor;
        }

        this._actor = new St.Widget({
            style_class: 'nomon-inset-focus-border',
            reactive: false,
            can_focus: false,
            track_hover: false,
            visible: false,
            opacity: 0,
        });

        // Attach to window_group so the border always renders strictly below
        // shell chrome in Main.layoutManager.uiGroup and never reserves struts.
        this._lastRect = null;
        this._lastStyleKey = '';
        this._lastTiled = false;
        windowGroup.add_child(this._actor);
        return this._actor;
    }

    _stackAboveWindowActor(actor, windowActor) {
        const windowGroup = this._getWindowGroup();
        if (!windowGroup || isObjectDisposed(windowGroup))
            return;
        if (!actor || isObjectDisposed(actor))
            return;

        try {
            if (actor.get_parent?.() !== windowGroup) {
                const parent = actor.get_parent?.() ?? null;
                if (parent && !isObjectDisposed(parent))
                    parent.remove_child(actor);
                windowGroup.add_child(actor);
            }

            if (
                windowActor &&
                !isObjectDisposed(windowActor) &&
                windowActor.get_parent?.() === windowGroup
            ) {
                if (
                    typeof actor.get_previous_sibling !== 'function' ||
                    actor.get_previous_sibling() !== windowActor
                )
                    windowGroup.set_child_above_sibling(actor, windowActor);
            }
        } catch {
            // Actor or window_group disposed during shell transition
        }
    }

    show(state) {
        if (this._tracker.disposed)
            return;

        const rect = state?.rect ?? null;
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            this.hide();
            return;
        }

        const actor = this._ensureActor();
        if (!actor || isObjectDisposed(actor))
            return;

        const borderWidth = Number.isFinite(state.borderWidth) && state.borderWidth >= 1
            ? Math.round(state.borderWidth)
            : DEFAULT_FOCUS_BORDER_WIDTH;
        const borderColor = normalizeFocusBorderColor(
            state.borderColor ?? DEFAULT_FOCUS_BORDER_COLOR
        );
        const isTiled = Boolean(state.isTiled);
        const cornerRadius = Number.isFinite(state.cornerRadius) && state.cornerRadius >= 0
            ? Math.round(state.cornerRadius)
            : resolveFocusBorderCornerRadius({
                isTiled,
                isMaximized: Boolean(state.isMaximized),
            });

        if (isTiled !== this._lastTiled) {
            this._lastTiled = isTiled;
            if (isTiled)
                actor.add_style_class_name?.('nomon-inset-focus-border-tiled');
            else
                actor.remove_style_class_name?.('nomon-inset-focus-border-tiled');
        }

        const styleKey = `${borderWidth}:${borderColor}:${cornerRadius}`;
        if (styleKey !== this._lastStyleKey) {
            this._lastStyleKey = styleKey;
            actor.set_style(buildFocusBorderStyle({borderWidth, borderColor, cornerRadius}));
        }

        const nextRect = {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
        };

        if (
            !this._lastRect ||
            this._lastRect.x !== nextRect.x ||
            this._lastRect.y !== nextRect.y ||
            this._lastRect.width !== nextRect.width ||
            this._lastRect.height !== nextRect.height
        ) {
            actor.set_position(nextRect.x, nextRect.y);
            actor.set_size(nextRect.width, nextRect.height);
            this._lastRect = nextRect;
        }

        this._stackAboveWindowActor(actor, state.windowActor ?? null);

        if (!this._visible) {
            this._visible = true;
            actor.remove_all_transitions?.();
            actor.opacity = 0;
            actor.visible = true;
            actor.ease({
                opacity: 255,
                duration: FADE_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    hide() {
        this._lastRect = null;
        if (!this._visible)
            return;

        this._visible = false;
        const actor = this._actor;
        if (!actor || isObjectDisposed(actor))
            return;

        actor.remove_all_transitions?.();
        actor.opacity = 0;
        actor.visible = false;
    }

    destroy() {
        this._visible = false;
        this._lastRect = null;
        this._lastStyleKey = '';
        this._lastTiled = null;
        const actor = this._actor;
        this._actor = null;
        if (!actor || isObjectDisposed(actor))
            return;

        try {
            actor.remove_all_transitions?.();
            const parent = actor.get_parent?.();
            if (parent && !isObjectDisposed(parent))
                parent.remove_child(actor);
            actor.destroy();
        } catch {
            // Actor already destroyed during shell teardown
        }
    }
}
