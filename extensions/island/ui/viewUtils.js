/**
 * ui/viewUtils.js
 *
 * Single responsibility: shared Clutter/St UI helper primitives for
 * actor disposal checks, HiDPI scale factor lookups, and scale-aware
 * natural height measurement across Nomon Island views.
 */

import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

/**
 * Single-source-of-truth null/disposed/destroyed actor check consistent
 * with isObjectDisposed().
 */
export function isActorAlive(actor) {
    return Boolean(actor) && !isObjectDisposed(actor);
}

/**
 * Safely returns the active display scale factor from the actor's stage
 * theme context (or global.stage), defaulting to 1 when unavailable or
 * disposed.
 */
export function getScaleFactor(actor = null) {
    try {
        const stage = (isActorAlive(actor) && actor.get_stage?.()) || globalThis.global?.stage || null;
        if (!isActorAlive(stage))
            return 1;

        const factor = St.ThemeContext.get_for_stage(stage)?.scale_factor;
        return Number.isFinite(factor) && factor > 0 ? factor : 1;
    } catch {
        return 1;
    }
}

/**
 * Measures an actor's natural height via Clutter's get_preferred_height(forWidth),
 * falling back to a scale-factor-aware pixel estimate (or callback) when the
 * actor is not yet realized/staged.
 *
 * @param {Clutter.Actor|null} actor Target actor to measure.
 * @param {number|((scaleFactor: number) => number)} [fallbackPx=0]
 *   Logical pixel height (multiplied by scale factor) or custom fallback function.
 * @param {object} [options]
 * @param {number} [options.forWidth=-1] Width constraint passed to get_preferred_height.
 * @param {boolean} [options.requireStage=true] Require actor.get_stage() before querying Clutter.
 * @returns {number}
 */
export function measurePreferredHeight(
    actor,
    fallbackPx = 0,
    {forWidth = -1, requireStage = true} = {}
) {
    if (!isActorAlive(actor))
        return 0;

    if (!requireStage || actor.get_stage?.()) {
        try {
            const [, natHeight] = actor.get_preferred_height(forWidth);
            if (Number.isFinite(natHeight) && natHeight > 0)
                return Math.ceil(natHeight);
        } catch {
            // Fall back to scale-aware estimate below
        }
    }

    const scaleFactor = getScaleFactor(actor);
    if (typeof fallbackPx === 'function')
        return fallbackPx(scaleFactor);

    const safeFallback = Number.isFinite(fallbackPx) && fallbackPx > 0 ? fallbackPx : 0;
    return Math.round(safeFallback * scaleFactor);
}
