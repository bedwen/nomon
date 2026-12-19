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

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {computeFlipTransform} from '../logic/insetGeometry.js';

export const WINDOW_TRANSITION_DURATION_MS = NOMON_MOTION.transitionMs;

function resetActorTransform(actor) {
    if (isObjectDisposed(actor))
        return;

    try {
        actor.remove_all_transitions();
        actor.translation_x = 0;
        actor.translation_y = 0;
        actor.scale_x = 1.0;
        actor.scale_y = 1.0;
    } catch {
        // Actor already destroyed
    }
}

export class WindowMotionService {
    constructor(tracker) {
        this._tracker = tracker;
        this._activeActors = new Set();

        this._tracker.addCleanup(() => {
            for (const actor of this._activeActors)
                resetActorTransform(actor);
            this._activeActors.clear();
        });
    }

    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get().enable_animations);
        } catch {
            return true;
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

        const transform = computeFlipTransform(fromRect, toRect);
        if (!transform)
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

        try {
            actor.remove_all_transitions();
            actor.set_pivot_point(0, 0);
            actor.translation_x = transform.translationX;
            actor.translation_y = transform.translationY;
            actor.scale_x = transform.scaleX;
            actor.scale_y = transform.scaleY;

            this._activeActors.add(actor);

            actor.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: WINDOW_TRANSITION_DURATION_MS,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onStopped: () => {
                    this._activeActors.delete(actor);
                    if (!isObjectDisposed(actor)) {
                        actor.translation_x = 0;
                        actor.translation_y = 0;
                        actor.scale_x = 1.0;
                        actor.scale_y = 1.0;
                    }
                },
            });

            return true;
        } catch {
            this._activeActors.delete(actor);
            resetActorTransform(actor);
            return false;
        }
    }
}
