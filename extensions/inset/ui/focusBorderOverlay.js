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
 *   only GPU-composited properties (opacity, translation_x, translation_y,
 *   scale_x, scale_y — never x/y/width/height via .ease()).
 * - Respects St.Settings.get().enable_animations (reduced motion).
 * - Full deterministic cleanup via ResourceTracker.
 */

const Clutter = await import('gi://Clutter').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);

const {isObjectDisposed} = await import('../lib/shared/lifecycle.js')
    .catch(() => import('../../../shared/lifecycle.js'));
const {areAnimationsEnabled} = await import('../lib/shared/popupModal.js')
    .catch(() => import('../../../shared/popupModal.js'));
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    buildFocusBorderStyle,
    normalizeFocusBorderColor,
    resolveFocusBorderCornerRadius,
} from '../logic/focusBorderLogic.js';

const FADE_IN_MS = 90;
const DEFAULT_EASE_OUT_QUAD = 11;
const DEFAULT_EASE_OUT_EXPO = 19;
const FLIP_TRANSITION_NAMES = [
    'translation-x',
    'translation-y',
    'scale-x',
    'scale-y',
];

function removeNamedTransitions(actor, names) {
    if (!actor || isObjectDisposed(actor) || typeof actor.remove_transition !== 'function')
        return;

    for (const name of names) {
        try {
            actor.remove_transition(name);
        } catch {
            // Transition not active or actor destroyed
        }
    }
}

function resetFlipProperties(actor) {
    if (!actor || isObjectDisposed(actor))
        return;

    try {
        actor.translation_x = 0;
        actor.translation_y = 0;
        actor.scale_x = 1.0;
        actor.scale_y = 1.0;
    } catch {
        // Actor already destroyed
    }
}

export class FocusBorderOverlay {
    constructor(tracker, {
        windowGroup = null,
        animationsEnabled = null,
        createActor = null,
    } = {}) {
        this._tracker = tracker;
        this._windowGroupOverride = windowGroup;
        this._animationsEnabledOverride = typeof animationsEnabled === 'function'
            ? animationsEnabled
            : null;
        this._createActorOverride = typeof createActor === 'function'
            ? createActor
            : null;
        this._actor = null;
        this._visible = false;
        this._windowActor = null;
        this._flipGeneration = 0;
        this._lastRect = null;
        this._lastStyleKey = '';
        this._lastTiled = null;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _animationsEnabled() {
        if (this._animationsEnabledOverride)
            return Boolean(this._animationsEnabledOverride());
        return areAnimationsEnabled(St);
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

        this._actor = this._createActorOverride
            ? this._createActorOverride()
            : new St.Widget({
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

        const rawCssBorderWidth = state.cssBorderWidth ?? state.borderWidth;
        const cssBorderWidth = Number.isFinite(rawCssBorderWidth) && rawCssBorderWidth >= 1
            ? Math.round(rawCssBorderWidth)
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
        const dark = state.dark !== false;
        const highContrast = Boolean(state.highContrast);

        if (isTiled !== this._lastTiled) {
            this._lastTiled = isTiled;
            if (isTiled)
                actor.add_style_class_name?.('nomon-inset-focus-border-tiled');
            else
                actor.remove_style_class_name?.('nomon-inset-focus-border-tiled');
        }

        const styleKey = `${cssBorderWidth}:${borderColor}:${cornerRadius}:${dark ? 'd' : 'l'}:${highContrast ? 'hc' : 'std'}`;
        if (styleKey !== this._lastStyleKey) {
            this._lastStyleKey = styleKey;
            actor.set_style(buildFocusBorderStyle({
                borderWidth: cssBorderWidth,
                borderColor,
                cornerRadius,
                dark,
                highContrast,
            }));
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

        const nextWindowActor = state.windowActor ?? null;
        if (nextWindowActor !== this._windowActor) {
            this.clearFlipTransform();
            this._windowActor = nextWindowActor;
        }

        this._stackAboveWindowActor(actor, nextWindowActor);

        if (!this._visible) {
            this._visible = true;
            removeNamedTransitions(actor, ['opacity']);
            actor.visible = true;
            if (this._animationsEnabled() && typeof actor.ease === 'function') {
                actor.opacity = 0;
                actor.ease({
                    opacity: 255,
                    duration: FADE_IN_MS,
                    mode: Clutter?.AnimationMode?.EASE_OUT_QUAD ?? DEFAULT_EASE_OUT_QUAD,
                });
            } else {
                actor.opacity = 255;
            }
        }
    }

    /**
     * Applies a synchronized inverse GPU FLIP transform to the focus border
     * actor so it glides smoothly alongside the focused window actor.
     */
    applyFlipTransform({
        translationX = 0,
        translationY = 0,
        scaleX = 1.0,
        scaleY = 1.0,
        duration = 0,
        mode = null,
    } = {}) {
        if (this._tracker.disposed || !this._visible)
            return false;

        const actor = this._actor;
        if (!actor || isObjectDisposed(actor))
            return false;

        if (
            !Number.isFinite(translationX) ||
            !Number.isFinite(translationY) ||
            !Number.isFinite(scaleX) ||
            !Number.isFinite(scaleY) ||
            !Number.isFinite(duration) ||
            duration <= 0
        ) {
            this.clearFlipTransform();
            return false;
        }

        if (!this._animationsEnabled() || typeof actor.ease !== 'function') {
            this.clearFlipTransform();
            return false;
        }

        const generation = ++this._flipGeneration;
        try {
            removeNamedTransitions(actor, FLIP_TRANSITION_NAMES);
            actor.set_pivot_point?.(0, 0);
            actor.translation_x = translationX;
            actor.translation_y = translationY;
            actor.scale_x = scaleX;
            actor.scale_y = scaleY;

            actor.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                duration,
                mode: mode ?? Clutter?.AnimationMode?.EASE_OUT_EXPO ?? DEFAULT_EASE_OUT_EXPO,
                onStopped: () => {
                    if (this._flipGeneration !== generation)
                        return;
                    resetFlipProperties(actor);
                },
            });
            return true;
        } catch {
            this.clearFlipTransform();
            return false;
        }
    }

    /**
     * Immediately cancels any in-flight GPU FLIP transform on the focus border
     * without disturbing its opacity transition.
     */
    clearFlipTransform() {
        this._flipGeneration += 1;
        const actor = this._actor;
        if (!actor || isObjectDisposed(actor))
            return;

        removeNamedTransitions(actor, FLIP_TRANSITION_NAMES);
        resetFlipProperties(actor);
    }

    hide() {
        this._lastRect = null;
        this._windowActor = null;
        this.clearFlipTransform();
        if (!this._visible)
            return;

        this._visible = false;
        const actor = this._actor;
        if (!actor || isObjectDisposed(actor))
            return;

        removeNamedTransitions(actor, ['opacity']);
        actor.opacity = 0;
        actor.visible = false;
    }

    destroy() {
        this._visible = false;
        this._windowActor = null;
        this._flipGeneration += 1;
        this._lastRect = null;
        this._lastStyleKey = '';
        this._lastTiled = null;
        const actor = this._actor;
        this._actor = null;
        if (!actor || isObjectDisposed(actor))
            return;

        try {
            removeNamedTransitions(actor, ['opacity', ...FLIP_TRANSITION_NAMES]);
            resetFlipProperties(actor);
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
