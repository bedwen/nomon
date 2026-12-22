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

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

import {
    ActorGenerationMap,
    GenerationGuard,
    MAX_SCALE,
    MIN_DIMENSION,
    MIN_SCALE,
    clamp,
    computeCrossfadeIncomingState,
    computeMorphTiming,
    computeShrinkCompositorTransform,
    finiteOr,
    sanitizeGeometry,
} from '../logic/motionMath.js';
import {DEFAULT_COMPACT_HEIGHT} from '../logic/pillStyleLogic.js';

const FALLBACK_PILL_HEIGHT = DEFAULT_COMPACT_HEIGHT;
const GEOMETRY_TRANSITION_PROPS = ['x', 'y', 'width', 'height'];

export class IslandAnimator {
    constructor(getSpeedMultiplier) {
        this._getSpeedMultiplier = getSpeedMultiplier;
        this._disposed = false;
        this._trackedActors = new Set();
        this._morphGuard = new GenerationGuard();
        this._crossfadeGuards = new ActorGenerationMap();
        this._pillScaleGuard = new GenerationGuard();
        this._fullscreenGuard = new GenerationGuard();
    }

    _animationsEnabled() {
        return Boolean(St.Settings?.get?.()?.enable_animations);
    }

    _isActorAlive(actor) {
        return Boolean(actor) && !isObjectDisposed(actor);
    }

    duration(baseMs) {
        if (!this._animationsEnabled())
            return 0;

        const multiplier = Math.max(0, finiteOr(this._getSpeedMultiplier?.(), 1.0));
        if (multiplier === 0)
            return 0;

        return Math.max(40, Math.round(baseMs * multiplier));
    }

    _trackActor(actor) {
        if (actor)
            this._trackedActors.add(actor);
    }

    _resetSurfaceTransform(surface, {resetOpacity = false} = {}) {
        surface.translation_x = 0;
        surface.translation_y = 0;
        surface.scale_x = 1.0;
        surface.scale_y = 1.0;
        if (typeof surface.has_clip === 'function' && surface.has_clip())
            surface.remove_clip();
        if (resetOpacity)
            surface.opacity = 255;
    }

    _cancelGeometryTransitions(pill) {
        if (typeof pill.remove_transition === 'function') {
            for (const prop of GEOMETRY_TRANSITION_PROPS)
                pill.remove_transition(prop);
        }
    }

    /**
     * Smoothly morphs/repositions the island pill using compositor-friendly
     * transforms (translation + scale) so layout/size is updated at most once
     * per transition instead of every frame.
     *
     * kind: 'expand' | 'collapse' | 'overview' | 'resize'
     */
    morphPill(pill, geometry, {
        kind = 'resize',
        animate = true,
        surface = null,
        onShrinkingChanged = null,
    } = {}) {
        if (this._disposed || !this._isActorAlive(pill))
            return;

        if (surface && !this._isActorAlive(surface))
            return;

        const target = sanitizeGeometry(geometry);
        if (!target)
            return;

        const morphActor = surface ?? pill;
        const hasSeparateSurface = Boolean(surface && surface !== pill);
        this._trackActor(pill);
        this._trackActor(morphActor);

        const token = this._morphGuard.next();

        // Read current layout and visual bounds before cancelling transitions
        const curX = finiteOr(pill.x, target.x);
        const curY = finiteOr(pill.y, target.y);
        const curW = finiteOr(pill.width, 0);
        const curH = finiteOr(pill.height, 0);

        const curTx = finiteOr(morphActor.translation_x, 0);
        const curTy = finiteOr(morphActor.translation_y, 0);
        const curSx = clamp(finiteOr(morphActor.scale_x, 1.0), MIN_SCALE, MAX_SCALE);
        const curSy = clamp(finiteOr(morphActor.scale_y, 1.0), MIN_SCALE, MAX_SCALE);

        // Cancel any in-flight geometry transitions on pill and transform
        // transitions on surface so an interrupted morph cannot clobber the
        // new target geometry.
        this._cancelGeometryTransitions(pill);
        morphActor.remove_all_transitions();

        const animationsEnabled = this._animationsEnabled();

        // Immediate snap when animations are disabled or actor has no valid prior size
        if (!animate || !animationsEnabled || curW < MIN_DIMENSION || curH < MIN_DIMENSION) {
            this._resetSurfaceTransform(morphActor, {resetOpacity: hasSeparateSurface});
            pill.set_position(target.x, target.y);
            pill.set_size(target.width, target.height);
            onShrinkingChanged?.(false);
            return;
        }

        // Visual bounds using top-center pivot (0.5, 0.0)
        const visW = Math.max(MIN_DIMENSION, curW * curSx);
        const visH = Math.max(MIN_DIMENSION, curH * curSy);
        const visCenterX = curX + curW / 2 + curTx;
        const visTopY = curY + curTy;
        const targetCenterX = target.x + target.width / 2;

        const distance = Math.max(
            Math.abs(targetCenterX - visCenterX),
            Math.abs(target.y - visTopY),
            Math.abs(target.width - visW),
            Math.abs(target.height - visH)
        );

        const {duration: dur, mode} = computeMorphTiming({
            kind,
            distance,
            speedMultiplier: this._getSpeedMultiplier?.(),
            animationsEnabled,
            modes: Clutter.AnimationMode,
        });

        if (dur === 0) {
            this._resetSurfaceTransform(morphActor, {resetOpacity: hasSeparateSurface});
            pill.set_position(target.x, target.y);
            pill.set_size(target.width, target.height);
            onShrinkingChanged?.(false);
            return;
        }

        // Pure translation when size is unchanged (e.g. Overview glide)
        if (target.width === Math.round(curW) && target.height === Math.round(curH) &&
            Math.abs(curSx - 1.0) < 0.001 && Math.abs(curSy - 1.0) < 0.001) {
            pill.set_position(target.x, target.y);
            onShrinkingChanged?.(false);
            morphActor.translation_x = visCenterX - targetCenterX;
            morphActor.translation_y = visTopY - target.y;
            morphActor.scale_x = 1.0;
            morphActor.scale_y = 1.0;
            if (hasSeparateSurface)
                morphActor.opacity = 255;

            morphActor.ease({
                translation_x: 0,
                translation_y: 0,
                duration: dur,
                mode,
            });
            return;
        }

        // Shrinking: commit target compact geometry once (0 per-frame Clutter
        // relayouts) and animate only GPU-composited properties on the surface
        // with clamped, uniform-biased scale so rounded corners stay smooth.
        const isShrinking =
            target.width <= curW &&
            target.height <= curH &&
            target.width <= visW + 0.5 &&
            target.height <= visH + 0.5 &&
            (target.width < curW || target.height < curH);

        if (isShrinking) {
            const shrink = computeShrinkCompositorTransform({
                curX,
                curY,
                curW,
                curH,
                curTx,
                curTy,
                curSx,
                curSy,
                targetX: target.x,
                targetY: target.y,
                targetW: target.width,
                targetH: target.height,
            });

            pill.set_position(target.x, target.y);
            pill.set_size(target.width, target.height);
            onShrinkingChanged?.(true);

            morphActor.set_pivot_point?.(0.5, 0.0);
            morphActor.translation_x = shrink.translationX;
            morphActor.translation_y = shrink.translationY;
            morphActor.scale_x = shrink.scaleX;
            morphActor.scale_y = shrink.scaleY;
            if (hasSeparateSurface)
                morphActor.opacity = shrink.opacity;

            morphActor.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                ...(hasSeparateSurface ? {opacity: 255} : {}),
                duration: dur,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                onComplete: () => {
                    if (this._disposed || !this._morphGuard.isCurrent(token) ||
                        !this._isActorAlive(pill) || !this._isActorAlive(morphActor))
                        return;
                    this._resetSurfaceTransform(morphActor, {resetOpacity: hasSeparateSurface});
                    onShrinkingChanged?.(false);
                },
            });
            return;
        }

        // Growing or mixed resize: commit target layout bounds once, invert
        // visual delta onto the compositor surface, and ease smoothly to 1:1.
        pill.set_position(target.x, target.y);
        pill.set_size(target.width, target.height);
        onShrinkingChanged?.(false);

        const initTx = visCenterX - targetCenterX;
        const initTy = visTopY - target.y;
        const initSx = clamp(visW / target.width, MIN_SCALE, MAX_SCALE);
        const initSy = clamp(visH / target.height, MIN_SCALE, MAX_SCALE);

        morphActor.translation_x = initTx;
        morphActor.translation_y = initTy;
        morphActor.scale_x = initSx;
        morphActor.scale_y = initSy;
        if (hasSeparateSurface)
            morphActor.opacity = 255;

        morphActor.ease({
            translation_x: 0,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: dur,
            mode,
        });
    }

    crossfadeViews(compactActor, expandedActor, expanding, isStillTarget, {
        onOutgoingComplete = null,
    } = {}) {
        if (this._disposed || !this._isActorAlive(compactActor) ||
            !this._isActorAlive(expandedActor) || compactActor === expandedActor)
            return;

        this._trackActor(compactActor);
        this._trackActor(expandedActor);

        const outgoing = expanding ? compactActor : expandedActor;
        const incoming = expanding ? expandedActor : compactActor;

        // Advance per-actor generation tokens for both actors so an interrupted
        // outgoing actor's fade-out callback can never hide it after it becomes
        // incoming again.
        const outgoingToken = this._crossfadeGuards.nextFor(outgoing);
        this._crossfadeGuards.nextFor(incoming);

        compactActor.remove_all_transitions();
        expandedActor.remove_all_transitions();

        const durOutBase = this.duration(110);
        const durInBase = this.duration(expanding ? 260 : 210);
        const delayInBase = this.duration(expanding ? 60 : 40);

        if (durOutBase === 0 && durInBase === 0) {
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
            onOutgoingComplete?.();
            return;
        }

        const outOpacity = clamp(finiteOr(outgoing.opacity, 0), 0, 255);
        if (!outgoing.visible || outOpacity <= 0) {
            outgoing.visible = false;
            outgoing.opacity = 0;
            outgoing.translation_y = 0;
            outgoing.scale_x = 1.0;
            outgoing.scale_y = 1.0;
            onOutgoingComplete?.();
        } else {
            const outFraction = clamp(outOpacity / 255, 0.25, 1.0);
            const durOut = Math.max(40, Math.round(durOutBase * outFraction));
            const outParams = expanding
                ? {opacity: 0, scale_x: 0.93, scale_y: 0.93}
                : {opacity: 0, translation_y: -5, scale_x: 0.97, scale_y: 0.97};

            outgoing.ease({
                ...outParams,
                duration: durOut,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._disposed || !this._crossfadeGuards.isCurrent(outgoing, outgoingToken) ||
                        !this._isActorAlive(outgoing))
                        return;
                    if (isStillTarget?.() && outgoing) {
                        outgoing.visible = false;
                        outgoing.translation_y = 0;
                        outgoing.scale_x = 1.0;
                        outgoing.scale_y = 1.0;
                        onOutgoingComplete?.();
                    }
                },
            });
        }

        // Preserve current visual opacity/scale/translation when interrupting an
        // in-flight fade-out instead of snapping to opacity 0 for a frame.
        const incomingStart = computeCrossfadeIncomingState(incoming, {
            defaultOffsetY: expanding ? -6 : 0,
            defaultScale: expanding ? 0.97 : 0.95,
        });

        incoming.visible = true;
        incoming.opacity = incomingStart.opacity;
        incoming.translation_y = incomingStart.translationY;
        incoming.scale_x = incomingStart.scaleX;
        incoming.scale_y = incomingStart.scaleY;

        const durIn = Math.max(40, Math.round(durInBase * incomingStart.remainingFraction));
        const delayIn = incomingStart.interrupted ? 0 : delayInBase;

        incoming.ease({
            opacity: 255,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            delay: delayIn,
            duration: durIn,
            mode: Clutter.AnimationMode.EASE_OUT_QUINT,
        });
    }

    /**
     * Smoothly reveals or hides the push notification banner positioned below
     * the compact pill header while keeping the compact header visible.
     */
    animateBannerVisibility(bannerActor, visible, isStillTarget, {immediate = false, onComplete = null} = {}) {
        if (this._disposed || !this._isActorAlive(bannerActor)) {
            if (!visible)
                onComplete?.();
            return;
        }

        this._trackActor(bannerActor);
        const token = this._crossfadeGuards.nextFor(bannerActor);
        bannerActor.remove_all_transitions();

        const durInBase = immediate ? 0 : this.duration(240);
        const durOutBase = immediate ? 0 : this.duration(110);

        if (visible) {
            if (durInBase === 0) {
                bannerActor.visible = true;
                bannerActor.opacity = 255;
                bannerActor.translation_y = 0;
                bannerActor.scale_x = 1.0;
                bannerActor.scale_y = 1.0;
                onComplete?.();
                return;
            }

            const incomingStart = computeCrossfadeIncomingState(bannerActor, {
                defaultOffsetY: -6,
                defaultScale: 0.97,
            });
            bannerActor.visible = true;
            bannerActor.opacity = incomingStart.opacity;
            bannerActor.translation_y = incomingStart.translationY;
            bannerActor.scale_x = incomingStart.scaleX;
            bannerActor.scale_y = incomingStart.scaleY;

            const durIn = Math.max(40, Math.round(durInBase * incomingStart.remainingFraction));
            const delayIn = incomingStart.interrupted ? 0 : this.duration(40);
            bannerActor.ease({
                opacity: 255,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                delay: delayIn,
                duration: durIn,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                onComplete: onComplete
                    ? () => {
                        if (this._disposed || !this._crossfadeGuards.isCurrent(bannerActor, token) ||
                            !this._isActorAlive(bannerActor))
                            return;
                        if (!isStillTarget || isStillTarget())
                            onComplete();
                    }
                    : undefined,
            });
            return;
        }

        const outOpacity = clamp(finiteOr(bannerActor.opacity, 0), 0, 255);
        if (durOutBase === 0 || !bannerActor.visible || outOpacity <= 0) {
            bannerActor.visible = false;
            bannerActor.opacity = 0;
            bannerActor.translation_y = 0;
            bannerActor.scale_x = 1.0;
            bannerActor.scale_y = 1.0;
            onComplete?.();
            return;
        }

        const outFraction = clamp(outOpacity / 255, 0.25, 1.0);
        const durOut = Math.max(40, Math.round(durOutBase * outFraction));
        bannerActor.ease({
            opacity: 0,
            translation_y: -4,
            scale_x: 0.97,
            scale_y: 0.97,
            duration: durOut,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                if (this._disposed || !this._crossfadeGuards.isCurrent(bannerActor, token) ||
                    !this._isActorAlive(bannerActor))
                    return;
                if (!isStillTarget || isStillTarget()) {
                    bannerActor.visible = false;
                    bannerActor.translation_y = 0;
                    bannerActor.scale_x = 1.0;
                    bannerActor.scale_y = 1.0;
                    onComplete?.();
                }
            },
        });
    }

    pressFeedback(pill) {
        if (this._disposed || !this._isActorAlive(pill))
            return;

        this._trackActor(pill);
        const token = this._pillScaleGuard.next();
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
                if (this._disposed || !this._pillScaleGuard.isCurrent(token) || !this._isActorAlive(pill))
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
    slideFullscreen(pill, hidden, topMargin, {
        targetHeight = null,
        surface = null,
        onHideComplete = null,
    } = {}) {
        if (this._disposed || !this._isActorAlive(pill)) {
            if (hidden)
                onHideComplete?.();
            return;
        }

        this._trackActor(pill);
        // Cancel any pending pressFeedback release callback so it cannot
        // overwrite slideFullscreen's hidden scale (0.88), and advance the
        // fullscreen guard so an interrupted hide cannot unmap a reveal.
        this._pillScaleGuard.invalidate();
        const token = this._fullscreenGuard.next();

        if (hidden) {
            this._morphGuard.invalidate();
            this._cancelGeometryTransitions(pill);
            if (surface && surface !== pill && this._isActorAlive(surface)) {
                this._trackActor(surface);
                surface.remove_all_transitions();
                this._resetSurfaceTransform(surface, {resetOpacity: true});
            }
        }

        const preferredHeight = finiteOr(targetHeight, 0) > 0
            ? targetHeight
            : (finiteOr(pill.height, 0) > 0 ? pill.height : FALLBACK_PILL_HEIGHT);
        const currentHeight = finiteOr(pill.height, 0);
        const safeHeight = Math.max(MIN_DIMENSION, preferredHeight, currentHeight);
        const safeMargin = Math.max(0, finiteOr(topMargin, 0));
        const slideOffset = -Math.round(safeHeight + safeMargin + 22);
        const hiddenScale = 0.88;

        const durSlide = this.duration(hidden ? 260 : 460);
        const durOpacity = this.duration(hidden ? 200 : 220);
        const wasVisible = Boolean(pill.visible);

        pill.remove_all_transitions();

        if (!hidden && !wasVisible && (durSlide > 0 || durOpacity > 0)) {
            pill.translation_y = slideOffset;
            pill.scale_x = hiddenScale;
            pill.scale_y = hiddenScale;
            pill.opacity = 0;
        }

        if (!hidden)
            pill.visible = true;

        if ((durSlide === 0 && durOpacity === 0) || (hidden && !pill.visible)) {
            pill.translation_y = hidden ? slideOffset : 0;
            pill.scale_x = hidden ? hiddenScale : 1.0;
            pill.scale_y = hidden ? hiddenScale : 1.0;
            pill.opacity = hidden ? 0 : 255;
            pill.visible = !hidden;
            if (hidden)
                onHideComplete?.();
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
            onComplete: hidden
                ? () => {
                    if (this._disposed || !this._fullscreenGuard.isCurrent(token) || !this._isActorAlive(pill))
                        return;
                    pill.visible = false;
                    onHideComplete?.();
                }
                : undefined,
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
        this._morphGuard.dispose();
        this._crossfadeGuards.dispose();
        this._pillScaleGuard.dispose();
        this._fullscreenGuard.dispose();

        for (const actor of this._trackedActors) {
            if (!this._isActorAlive(actor))
                continue;
            try {
                actor.remove_all_transitions();
            } catch {
                // Actor already destroyed
            }
        }
        this._trackedActors.clear();
    }
}
