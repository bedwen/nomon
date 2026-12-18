/**
 * ui/animator.js
 *
 * Single responsibility: macOS-style silky spring/quintic Clutter animations,
 * staggered content crossfades, tactile press feedback, Overview glide, and
 * fullscreen slide. Respects GNOME's enable-animations (Reduced Motion),
 * avoids per-frame Clutter relayout thrashing via compositor transforms,
 * guards against invalid/zero-size rectangles, and cancels cleanly on disposal.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

const MIN_DIMENSION = 1;
const MIN_SCALE = 0.05;
const MAX_SCALE = 10.0;
const FALLBACK_PILL_HEIGHT = 36;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function finiteOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
}

export class IslandAnimator {
    constructor(getSpeedMultiplier) {
        this._getSpeedMultiplier = getSpeedMultiplier;
        this._disposed = false;
        this._trackedActors = new Set();
        this._morphGeneration = 0;
        this._crossfadeGeneration = 0;
        this._pressGeneration = 0;
    }

    duration(baseMs) {
        if (!St.Settings.get().enable_animations)
            return 0;

        const multiplier = finiteOr(this._getSpeedMultiplier?.(), 1.0);
        return Math.max(40, Math.round(baseMs * multiplier));
    }

    _trackActor(actor) {
        if (actor)
            this._trackedActors.add(actor);
    }

    _sanitizeGeometry(geometry) {
        if (!geometry)
            return null;

        const {x, y, width, height} = geometry;
        if (!Number.isFinite(x) || !Number.isFinite(y) ||
            !Number.isFinite(width) || !Number.isFinite(height))
            return null;

        return {
            x: Math.round(x),
            y: Math.round(y),
            width: Math.max(MIN_DIMENSION, Math.round(width)),
            height: Math.max(MIN_DIMENSION, Math.round(height)),
        };
    }

    _resetSurfaceTransform(surface) {
        surface.translation_x = 0;
        surface.translation_y = 0;
        surface.scale_x = 1.0;
        surface.scale_y = 1.0;
    }

    /**
     * Smoothly morphs/repositions the island pill using compositor-friendly
     * transforms (translation + scale) so layout/size is updated at most once
     * per transition instead of every frame.
     *
     * kind: 'expand' | 'collapse' | 'overview' | 'resize'
     */
    morphPill(pill, geometry, {kind = 'resize', animate = true, surface = null} = {}) {
        if (this._disposed || !pill)
            return;

        const target = this._sanitizeGeometry(geometry);
        if (!target)
            return;

        const morphActor = surface ?? pill;
        this._trackActor(pill);
        this._trackActor(morphActor);

        const generation = ++this._morphGeneration;

        let baseMs = 280;
        let mode = Clutter.AnimationMode.EASE_OUT_QUINT;

        if (kind === 'expand') {
            baseMs = 380;
            mode = Clutter.AnimationMode.EASE_OUT_BACK;
        } else if (kind === 'overview') {
            baseMs = 400;
            mode = Clutter.AnimationMode.EASE_OUT_QUINT;
        } else if (kind === 'collapse') {
            baseMs = 280;
            mode = Clutter.AnimationMode.EASE_OUT_QUINT;
        }

        const dur = animate ? this.duration(baseMs) : 0;

        // Read current layout and visual bounds before cancelling transitions
        const curX = finiteOr(pill.x, target.x);
        const curY = finiteOr(pill.y, target.y);
        const curW = finiteOr(pill.width, 0);
        const curH = finiteOr(pill.height, 0);

        const curTx = finiteOr(morphActor.translation_x, 0);
        const curTy = finiteOr(morphActor.translation_y, 0);
        const curSx = clamp(finiteOr(morphActor.scale_x, 1.0), MIN_SCALE, MAX_SCALE);
        const curSy = clamp(finiteOr(morphActor.scale_y, 1.0), MIN_SCALE, MAX_SCALE);

        morphActor.remove_all_transitions();

        // Immediate snap when animations are disabled or actor has no valid prior size
        if (dur === 0 || curW < MIN_DIMENSION || curH < MIN_DIMENSION) {
            this._resetSurfaceTransform(morphActor);
            pill.set_position(target.x, target.y);
            pill.set_size(target.width, target.height);
            return;
        }

        // Visual bounds using top-center pivot (0.5, 0.0)
        const visW = Math.max(MIN_DIMENSION, curW * curSx);
        const visH = Math.max(MIN_DIMENSION, curH * curSy);
        const visCenterX = curX + curW / 2 + curTx;
        const visTopY = curY + curTy;
        const targetCenterX = target.x + target.width / 2;

        // Pure translation when size is unchanged (e.g. Overview glide)
        if (target.width === Math.round(curW) && target.height === Math.round(curH) &&
            Math.abs(curSx - 1.0) < 0.001 && Math.abs(curSy - 1.0) < 0.001) {
            pill.set_position(target.x, target.y);
            morphActor.translation_x = visCenterX - targetCenterX;
            morphActor.translation_y = visTopY - target.y;
            morphActor.scale_x = 1.0;
            morphActor.scale_y = 1.0;

            morphActor.ease({
                translation_x: 0,
                translation_y: 0,
                duration: dur,
                mode,
            });
            return;
        }

        // Shrinking: keep the larger layout bounds during the transition so
        // outgoing content is not clipped or upscaled, then commit target size
        // once on completion.
        const isShrinking =
            target.width <= curW &&
            target.height <= curH &&
            target.width <= visW + 0.5 &&
            target.height <= visH + 0.5 &&
            (target.width < curW || target.height < curH);

        if (isShrinking) {
            const curCenterX = curX + curW / 2;
            const endTx = targetCenterX - curCenterX;
            const endTy = target.y - curY;
            const endSx = clamp(target.width / curW, MIN_SCALE, 1.0);
            const endSy = clamp(target.height / curH, MIN_SCALE, 1.0);

            morphActor.translation_x = curTx;
            morphActor.translation_y = curTy;
            morphActor.scale_x = curSx;
            morphActor.scale_y = curSy;

            morphActor.ease({
                translation_x: endTx,
                translation_y: endTy,
                scale_x: endSx,
                scale_y: endSy,
                duration: dur,
                mode,
                onComplete: () => {
                    if (this._disposed || generation !== this._morphGeneration)
                        return;
                    this._resetSurfaceTransform(morphActor);
                    pill.set_position(target.x, target.y);
                    pill.set_size(target.width, target.height);
                },
            });
            return;
        }

        // Growing or mixed resize: commit target layout bounds once, invert
        // visual delta onto the compositor surface, and ease smoothly to 1:1.
        pill.set_position(target.x, target.y);
        pill.set_size(target.width, target.height);

        const initTx = visCenterX - targetCenterX;
        const initTy = visTopY - target.y;
        const initSx = clamp(visW / target.width, MIN_SCALE, MAX_SCALE);
        const initSy = clamp(visH / target.height, MIN_SCALE, MAX_SCALE);

        morphActor.translation_x = initTx;
        morphActor.translation_y = initTy;
        morphActor.scale_x = initSx;
        morphActor.scale_y = initSy;

        morphActor.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: dur,
            mode,
        });
    }

    crossfadeViews(compactActor, expandedActor, expanding, isStillTarget) {
        if (this._disposed || !compactActor || !expandedActor || compactActor === expandedActor)
            return;

        this._trackActor(compactActor);
        this._trackActor(expandedActor);

        const generation = ++this._crossfadeGeneration;
        const durOut = this.duration(110);
        const durIn = this.duration(expanding ? 260 : 210);
        const delayIn = this.duration(expanding ? 60 : 40);

        compactActor.remove_all_transitions();
        expandedActor.remove_all_transitions();

        const outgoing = expanding ? compactActor : expandedActor;
        const incoming = expanding ? expandedActor : compactActor;

        if (durOut === 0 && durIn === 0) {
            outgoing.visible = false;
            outgoing.opacity = 0;
            outgoing.translation_y = 0;
            outgoing.scale_x = 1.0;
            outgoing.scale_y = 1.0;

            incoming.visible = true;
            incoming.opacity = 255;
            incoming.translation_y = 0;
            incoming.scale_x = 1.0;
            incoming.scale_y = 1.0;
            return;
        }

        if (expanding) {
            compactActor.ease({
                opacity: 0,
                scale_x: 0.93,
                scale_y: 0.93,
                duration: durOut,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._disposed || generation !== this._crossfadeGeneration)
                        return;
                    if (isStillTarget?.() && compactActor) {
                        compactActor.visible = false;
                        compactActor.scale_x = 1.0;
                        compactActor.scale_y = 1.0;
                    }
                },
            });

            expandedActor.visible = true;
            expandedActor.opacity = 0;
            expandedActor.translation_y = -6;
            expandedActor.scale_x = 0.97;
            expandedActor.scale_y = 0.97;
            expandedActor.ease({
                opacity: 255,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                delay: delayIn,
                duration: durIn,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
            });
        } else {
            expandedActor.ease({
                opacity: 0,
                translation_y: -5,
                scale_x: 0.97,
                scale_y: 0.97,
                duration: durOut,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._disposed || generation !== this._crossfadeGeneration)
                        return;
                    if (isStillTarget?.() && expandedActor) {
                        expandedActor.visible = false;
                        expandedActor.translation_y = 0;
                        expandedActor.scale_x = 1.0;
                        expandedActor.scale_y = 1.0;
                    }
                },
            });

            compactActor.visible = true;
            compactActor.opacity = 0;
            compactActor.translation_y = 0;
            compactActor.scale_x = 0.95;
            compactActor.scale_y = 0.95;
            compactActor.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                delay: delayIn,
                duration: durIn,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
            });
        }
    }

    pressFeedback(pill) {
        if (this._disposed || !pill)
            return;

        this._trackActor(pill);
        const generation = ++this._pressGeneration;
        const durDown = this.duration(80);
        const durUp = this.duration(180);

        if (durDown === 0)
            return;

        pill.ease({
            scale_x: 0.97,
            scale_y: 0.97,
            duration: durDown,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._disposed || generation !== this._pressGeneration)
                    return;
                pill.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: durUp,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            },
        });
    }

    /**
     * Drops the island in from the top edge with a springy overshoot (reveal),
     * or tucks it away smoothly (hide). Opacity uses its own non-overshooting
     * curve because opacity must stay within 0..255.
     */
    slideFullscreen(pill, hidden, topMargin) {
        if (this._disposed || !pill)
            return;

        this._trackActor(pill);
        // Cancel any pending pressFeedback release callback so it cannot fight
        // with fullscreen scale transitions.
        this._pressGeneration += 1;

        const safeHeight = Math.max(
            MIN_DIMENSION,
            finiteOr(pill.height, 0) > 0 ? pill.height : FALLBACK_PILL_HEIGHT
        );
        const safeMargin = Math.max(0, finiteOr(topMargin, 0));
        const slideOffset = -Math.round(safeHeight + safeMargin + 22);
        const hiddenScale = 0.88;

        const durSlide = this.duration(hidden ? 260 : 460);
        const durOpacity = this.duration(hidden ? 200 : 220);

        pill.remove_all_transitions();

        if (durSlide === 0 && durOpacity === 0) {
            pill.translation_y = hidden ? slideOffset : 0;
            pill.scale_x = hidden ? hiddenScale : 1.0;
            pill.scale_y = hidden ? hiddenScale : 1.0;
            pill.opacity = hidden ? 0 : 255;
            return;
        }

        pill.ease({
            translation_y: hidden ? slideOffset : 0,
            scale_x: hidden ? hiddenScale : 1.0,
            scale_y: hidden ? hiddenScale : 1.0,
            duration: durSlide,
            mode: hidden
                ? Clutter.AnimationMode.EASE_IN_CUBIC
                : Clutter.AnimationMode.EASE_OUT_BACK,
        });
        pill.ease({
            opacity: hidden ? 0 : 255,
            duration: durOpacity,
            mode: hidden
                ? Clutter.AnimationMode.EASE_IN_QUAD
                : Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    /**
     * Cancels all tracked Clutter transitions and invalidates any in-flight
     * completion callbacks. Safe to call multiple times.
     */
    destroy() {
        if (this._disposed)
            return;

        this._disposed = true;
        this._morphGeneration += 1;
        this._crossfadeGeneration += 1;
        this._pressGeneration += 1;

        for (const actor of this._trackedActors) {
            try {
                actor.remove_all_transitions();
            } catch {
                // Actor already destroyed
            }
        }
        this._trackedActors.clear();
    }
}
