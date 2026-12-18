/**
 * ui/animator.js
 *
 * Single responsibility: macOS-style silky spring/quintic Clutter animations,
 * staggered content crossfades, tactile press feedback, Overview glide, and
 * fullscreen slide. Respects GNOME's enable-animations (Reduced Motion).
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

export class IslandAnimator {
    constructor(getSpeedMultiplier) {
        this._getSpeedMultiplier = getSpeedMultiplier;
    }

    duration(baseMs) {
        if (!St.Settings.get().enable_animations)
            return 0;

        const multiplier = this._getSpeedMultiplier?.() ?? 1.0;
        return Math.max(40, Math.round(baseMs * multiplier));
    }

    /**
     * Smoothly morphs/repositions the island pill.
     * kind: 'expand' | 'collapse' | 'overview' | 'resize'
     */
    morphPill(pill, geometry, {kind = 'resize', animate = true}) {
        if (!pill || !geometry)
            return;

        if (!animate) {
            pill.set_position(geometry.x, geometry.y);
            pill.set_size(geometry.width, geometry.height);
            return;
        }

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

        pill.ease({
            x: geometry.x,
            y: geometry.y,
            width: geometry.width,
            height: geometry.height,
            duration: this.duration(baseMs),
            mode,
        });
    }

    crossfadeViews(compactActor, expandedActor, expanding, isStillTarget) {
        if (!compactActor || !expandedActor)
            return;

        const durOut = this.duration(110);
        const durIn = this.duration(expanding ? 260 : 210);
        const delayIn = this.duration(expanding ? 60 : 40);

        compactActor.remove_all_transitions();
        expandedActor.remove_all_transitions();

        if (expanding) {
            compactActor.ease({
                opacity: 0,
                scale_x: 0.93,
                scale_y: 0.93,
                duration: durOut,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (isStillTarget() && compactActor)
                        compactActor.visible = false;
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
                    if (isStillTarget() && expandedActor)
                        expandedActor.visible = false;
                },
            });

            compactActor.visible = true;
            compactActor.opacity = 0;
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
        if (!pill)
            return;

        pill.ease({
            scale_x: 0.97,
            scale_y: 0.97,
            duration: this.duration(80),
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => {
                pill?.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: this.duration(180),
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
        if (!pill)
            return;

        const slideOffset = -(pill.height + topMargin + 22);
        const hiddenScale = 0.88;

        pill.ease({
            translation_y: hidden ? slideOffset : 0,
            scale_x: hidden ? hiddenScale : 1.0,
            scale_y: hidden ? hiddenScale : 1.0,
            duration: this.duration(hidden ? 260 : 460),
            mode: hidden
                ? Clutter.AnimationMode.EASE_IN_CUBIC
                : Clutter.AnimationMode.EASE_OUT_BACK,
        });
        pill.ease({
            opacity: hidden ? 0 : 255,
            duration: this.duration(hidden ? 200 : 220),
            mode: hidden
                ? Clutter.AnimationMode.EASE_IN_QUAD
                : Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }
}
