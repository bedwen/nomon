/**
 * services/windowMotionService.js
 *
 * Single responsibility: animate window frame transitions using GPU-composited
 * Clutter FLIP transforms (`translation_x`, `translation_y`, `scale_x`,
 * `scale_y`) without triggering per-frame Clutter relayouts.
 *
 * Guarantees crisp, snappy motion (180ms EASE_OUT_EXPO), respects GNOME's
 * global `enable-animations` setting, and resets all transforms cleanly on
 * completion or disable().
 */

const Clutter = await import('gi://Clutter').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);

const {NOMON_MOTION} = await import('../lib/shared/designTokens.js')
    .catch(() => import('../../../shared/designTokens.js'));
const {isObjectDisposed} = await import('../lib/shared/lifecycle.js')
    .catch(() => import('../../../shared/lifecycle.js'));
import {
    DEFAULT_RECT_TOLERANCE_PX,
    computeFlipTransform,
    computeVisualRect,
    rebaseFlipFromRect,
    rectsMatch,
} from '../logic/insetGeometry.js';

export const WINDOW_TRANSITION_DURATION_MS = NOMON_MOTION.transitionMs;
const WAYLAND_SYNC_TIMEOUT_MS = 60;
const FLIP_TRANSITION_NAMES = [
    'translation-x',
    'translation-y',
    'scale-x',
    'scale-y',
];

function removeFlipTransitions(actor) {
    if (isObjectDisposed(actor) || typeof actor.remove_transition !== 'function')
        return;

    for (const name of FLIP_TRANSITION_NAMES) {
        try {
            actor.remove_transition(name);
        } catch {
            // Transition not active or actor destroyed
        }
    }
}

function resetActorTransform(actor) {
    if (isObjectDisposed(actor))
        return;

    try {
        removeFlipTransitions(actor);
        actor.translation_x = 0;
        actor.translation_y = 0;
        actor.scale_x = 1.0;
        actor.scale_y = 1.0;
    } catch {
        // Actor already destroyed
    }
}

function readWindowFrameRect(metaWindow) {
    try {
        const frame = metaWindow.get_frame_rect();
        if (!frame)
            return null;
        return {
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
        };
    } catch {
        return null;
    }
}

export class WindowMotionService {
    constructor(tracker, {
        animationsEnabled = null,
        animationMode = null,
        onFlipStart = null,
        onFlipStop = null,
    } = {}) {
        this._tracker = tracker;
        this._animationsEnabledOverride = typeof animationsEnabled === 'function'
            ? animationsEnabled
            : null;
        this._animationMode = animationMode ?? Clutter?.AnimationMode?.EASE_OUT_EXPO ?? 19;
        this._onFlipStart = typeof onFlipStart === 'function' ? onFlipStart : null;
        this._onFlipStop = typeof onFlipStop === 'function' ? onFlipStop : null;
        this._activeActors = new Set();
        this._actorBaseRects = new Map();
        this._actorGenerations = new Map();
        this._pendingSyncScopes = new Map();
        this._actorDestroyIds = new Map();

        this._tracker.addCleanup(() => {
            for (const scope of this._pendingSyncScopes.values())
                scope.dispose();
            this._pendingSyncScopes.clear();

            for (const [actor, signalId] of this._actorDestroyIds)
                this._tracker.disconnect(actor, signalId);
            this._actorDestroyIds.clear();

            for (const actor of this._activeActors) {
                resetActorTransform(actor);
                this._notifyFlipStop(actor);
            }
            this._activeActors.clear();
            this._actorBaseRects.clear();
            this._actorGenerations.clear();
        });
    }

    _notifyFlipStart(actor, transform) {
        if (!this._onFlipStart)
            return;
        try {
            this._onFlipStart({
                windowActor: actor,
                translationX: transform.translationX,
                translationY: transform.translationY,
                scaleX: transform.scaleX,
                scaleY: transform.scaleY,
                duration: WINDOW_TRANSITION_DURATION_MS,
                mode: this._animationMode,
            });
        } catch {
            // Callback errors must not disrupt window motion transitions
        }
    }

    _notifyFlipStop(actor) {
        if (!this._onFlipStop)
            return;
        try {
            this._onFlipStop({windowActor: actor});
        } catch {
            // Callback errors must not disrupt window motion transitions
        }
    }

    _animationsEnabled() {
        if (this._animationsEnabledOverride)
            return Boolean(this._animationsEnabledOverride());
        try {
            return Boolean(St?.Settings?.get?.().enable_animations ?? true);
        } catch {
            return true;
        }
    }

    _cancelPendingSync(actor) {
        const scope = this._pendingSyncScopes.get(actor);
        if (scope) {
            this._pendingSyncScopes.delete(actor);
            scope.dispose();
        }
    }

    _ensureActorDestroyListener(actor) {
        if (this._actorDestroyIds.has(actor) || this._tracker.disposed || isObjectDisposed(actor))
            return;
        if (typeof actor.connect !== 'function')
            return;

        const signalId = this._tracker.connect(actor, 'destroy', () => {
            this._cleanupActor(actor, {resetTransform: false});
        });
        if (signalId)
            this._actorDestroyIds.set(actor, signalId);
    }

    _disconnectActorDestroyListener(actor) {
        const signalId = this._actorDestroyIds.get(actor);
        if (!signalId)
            return;
        this._actorDestroyIds.delete(actor);
        this._tracker.disconnect(actor, signalId);
    }

    _cleanupActor(actor, {resetTransform = false, forceReset = false} = {}) {
        this._cancelPendingSync(actor);
        const wasActive = this._activeActors.delete(actor);
        this._actorBaseRects.delete(actor);
        this._actorGenerations.delete(actor);
        this._disconnectActorDestroyListener(actor);

        if (forceReset || (resetTransform && wasActive))
            resetActorTransform(actor);

        if (wasActive || forceReset)
            this._notifyFlipStop(actor);
    }

    _readCurrentVisualRect(actor, fromRect) {
        const isAnimating = this._activeActors.has(actor);
        const baseRect = this._actorBaseRects.get(actor) ?? null;

        let transform = null;
        if (isAnimating) {
            try {
                transform = {
                    translationX: actor.translation_x,
                    translationY: actor.translation_y,
                    scaleX: actor.scale_x,
                    scaleY: actor.scale_y,
                };
            } catch {
                transform = null;
            }
        }

        return rebaseFlipFromRect({
            isAnimating,
            baseRect,
            fallbackFromRect: fromRect,
            transform,
        }) ?? fromRect;
    }

    _playFlip(actor, fromRect, toRect, generation) {
        if (this._tracker.disposed || isObjectDisposed(actor)) {
            this._cleanupActor(actor, {resetTransform: false});
            return false;
        }

        if (this._actorGenerations.get(actor) !== generation)
            return false;

        const transform = computeFlipTransform(fromRect, toRect);
        if (!transform) {
            this._cleanupActor(actor, {resetTransform: true});
            return false;
        }

        try {
            this._ensureActorDestroyListener(actor);
            removeFlipTransitions(actor);
            actor.set_pivot_point(0, 0);
            actor.translation_x = transform.translationX;
            actor.translation_y = transform.translationY;
            actor.scale_x = transform.scaleX;
            actor.scale_y = transform.scaleY;

            this._activeActors.add(actor);
            this._actorBaseRects.set(actor, toRect);

            actor.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: WINDOW_TRANSITION_DURATION_MS,
                mode: this._animationMode,
                onStopped: () => {
                    if (this._actorGenerations.get(actor) !== generation)
                        return;

                    this._cleanupActor(actor, {resetTransform: false});
                    if (!isObjectDisposed(actor)) {
                        actor.translation_x = 0;
                        actor.translation_y = 0;
                        actor.scale_x = 1.0;
                        actor.scale_y = 1.0;
                    }
                },
            });

            this._notifyFlipStart(actor, transform);
            return true;
        } catch {
            this._cleanupActor(actor, {forceReset: true});
            return false;
        }
    }

    /**
     * Smoothly transitions `metaWindow`'s compositor actor from `fromRect`
     * into `toRect` using GPU-composited FLIP transforms.
     */
    animateWindow(metaWindow, fromRect, toRect) {
        if (this._tracker.disposed || isObjectDisposed(metaWindow))
            return false;

        if (!this._animationsEnabled())
            return false;

        let actor = null;
        try {
            actor = typeof metaWindow.get_compositor_private === 'function'
                ? metaWindow.get_compositor_private()
                : null;
        } catch {
            actor = null;
        }

        if (!actor || isObjectDisposed(actor))
            return false;

        this._cancelPendingSync(actor);

        const effectiveFromRect = this._readCurrentVisualRect(actor, fromRect);
        const initialTransform = computeFlipTransform(effectiveFromRect, toRect);
        if (!initialTransform) {
            this._cleanupActor(actor, {resetTransform: true});
            return false;
        }

        const generation = (this._actorGenerations.get(actor) ?? 0) + 1;
        this._actorGenerations.set(actor, generation);

        // If the compositor frame has already updated synchronously, play FLIP immediately.
        const currentFrame = readWindowFrameRect(metaWindow);
        if (!currentFrame || rectsMatch(currentFrame, toRect, DEFAULT_RECT_TOLERANCE_PX))
            return this._playFlip(actor, effectiveFromRect, currentFrame ?? toRect, generation);

        // On Wayland, move_resize_frame() configures the client asynchronously.
        // Wait briefly for size-changed/position-changed so the inverse FLIP
        // transform aligns with the committed target frame without a 1-frame jump.
        // Rebase from the actor's live visual transform at flush time rather than
        // stale pre-move geometry captured before the async configure settled.
        this._ensureActorDestroyListener(actor);
        const scope = this._tracker.createScope();
        this._pendingSyncScopes.set(actor, scope);

        const flush = useCurrentFrame => {
            this._cancelPendingSync(actor);
            if (this._tracker.disposed || isObjectDisposed(actor) || isObjectDisposed(metaWindow)) {
                if (this._actorGenerations.get(actor) === generation)
                    this._cleanupActor(actor, {resetTransform: !isObjectDisposed(actor)});
                return;
            }
            const liveFromRect = this._readCurrentVisualRect(actor, fromRect);
            const target = useCurrentFrame
                ? (readWindowFrameRect(metaWindow) ?? toRect)
                : toRect;
            this._playFlip(actor, liveFromRect, target, generation);
        };

        const onGeometryChanged = () => {
            if (isObjectDisposed(metaWindow) || isObjectDisposed(actor)) {
                if (this._actorGenerations.get(actor) === generation)
                    this._cleanupActor(actor, {resetTransform: !isObjectDisposed(actor)});
                else
                    this._cancelPendingSync(actor);
                return;
            }
            const frame = readWindowFrameRect(metaWindow);
            if (frame && rectsMatch(frame, toRect, DEFAULT_RECT_TOLERANCE_PX))
                flush(true);
        };

        scope.connect(metaWindow, 'size-changed', onGeometryChanged);
        scope.connect(metaWindow, 'position-changed', onGeometryChanged);
        scope.timeout(WAYLAND_SYNC_TIMEOUT_MS, () => {
            flush(true);
            return false;
        });

        return true;
    }
}
