/**
 * ui/focusBorderOverlay.js
 *
 * Lightweight non-interactive St.Widget focus border overlay for the active
 * focused window in Nomon Inset.
 *
 * Architectural contract:
 * - Zero imports from ../services/.
 * - Never reserves workspace struts (affectsStruts: false; attached directly to
 *   Main.layoutManager.uiGroup with reactive: false, can_focus: false).
 * - Updates geometry immediately via set_position() / set_size() and animates
 *   GPU-composited opacity only (never x/y/width/height via .ease()).
 * - Full deterministic cleanup via ResourceTracker.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    normalizeFocusBorderColor,
} from '../logic/focusBorderLogic.js';

const FADE_IN_MS = 90;

export class FocusBorderOverlay {
    constructor(tracker, {uiGroup = null} = {}) {
        this._tracker = tracker;
        this._uiGroupOverride = uiGroup;
        this._actor = null;
        this._visible = false;
        this._lastRect = null;
        this._lastStyleKey = '';

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _getUiGroup() {
        if (this._uiGroupOverride)
            return this._uiGroupOverride;
        return Main.layoutManager?.uiGroup ?? null;
    }

    _ensureActor() {
        if (this._actor && !isObjectDisposed(this._actor))
            return this._actor;

        const uiGroup = this._getUiGroup();
        if (!uiGroup || isObjectDisposed(uiGroup))
            return null;

        this._actor = new St.Widget({
            style_class: 'nomon-inset-focus-border',
            reactive: false,
            can_focus: false,
            track_hover: false,
            visible: false,
            opacity: 0,
        });

        // Attach to uiGroup without reserving struts (affectsStruts: false).
        this._lastRect = null;
        this._lastStyleKey = '';
        uiGroup.add_child(this._actor);
        return this._actor;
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
        const styleKey = `${borderWidth}:${borderColor}`;
        if (styleKey !== this._lastStyleKey) {
            this._lastStyleKey = styleKey;
            actor.set_style(`border-width: ${borderWidth}px; border-color: ${borderColor};`);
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
