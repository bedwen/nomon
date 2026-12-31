/**
 * ui/viewUtils.js
 *
 * Single responsibility: shared Clutter/St UI helper primitives for
 * actor disposal checks, HiDPI scale factor lookups, and scale-aware
 * natural height measurement across Nomon Island views.
 */

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {resolveMonitorScaleFactor} from '../logic/pillStyleLogic.js';

/**
 * Single-source-of-truth null/disposed/destroyed actor check consistent
 * with isObjectDisposed().
 */
export function isActorAlive(actor) {
    return Boolean(actor) && !isObjectDisposed(actor);
}

/**
 * Safely returns the active display scale factor for the target monitor
 * (preferring an explicit monitor, the actor's current monitor when staged,
 * or Main.layoutManager.primaryMonitor's geometry_scale) and falling back to
 * St.ThemeContext.get_for_stage(stage)?.scale_factor ?? 1 when unavailable.
 */
export function getScaleFactor(actor = null, {monitor = null} = {}) {
    try {
        let targetMonitor = monitor;
        if (!targetMonitor && isActorAlive(actor) && actor.get_stage?.()) {
            try {
                targetMonitor = Main.layoutManager?.findMonitorForActor?.(actor) ?? null;
            } catch {
                targetMonitor = null;
            }
        }
        if (!targetMonitor)
            targetMonitor = Main.layoutManager?.primaryMonitor ?? null;

        let stageScaleFactor = null;
        const stage = (isActorAlive(actor) && actor.get_stage?.()) || globalThis.global?.stage || null;
        if (isActorAlive(stage))
            stageScaleFactor = St.ThemeContext.get_for_stage(stage)?.scale_factor ?? null;

        return resolveMonitorScaleFactor({
            monitor: targetMonitor,
            stageScaleFactor,
        });
    } catch {
        return 1;
    }
}

/**
 * Safely returns an St.Widget's horizontal chrome (horizontal padding plus
 * left and right border widths) from its theme node, returning 0 when the
 * actor or its theme node is unavailable.
 */
export function getHorizontalChrome(actor) {
    if (!isActorAlive(actor) || !actor.get_stage?.())
        return 0;
    try {
        const themeNode = actor.get_theme_node?.();
        if (!themeNode)
            return 0;
        const chrome =
            themeNode.get_horizontal_padding() +
            themeNode.get_border_width(St.Side.LEFT) +
            themeNode.get_border_width(St.Side.RIGHT);
        return Number.isFinite(chrome) && chrome > 0 ? chrome : 0;
    } catch {
        return 0;
    }
}

/**
 * Safely returns an St.Widget's vertical chrome (vertical padding plus
 * top and bottom border widths) from its theme node, returning 0 when the
 * actor or its theme node is unavailable.
 */
export function getVerticalChrome(actor) {
    if (!isActorAlive(actor) || !actor.get_stage?.())
        return 0;
    try {
        const themeNode = actor.get_theme_node?.();
        if (!themeNode)
            return 0;
        const chrome =
            themeNode.get_vertical_padding() +
            themeNode.get_border_width(St.Side.TOP) +
            themeNode.get_border_width(St.Side.BOTTOM);
        return Number.isFinite(chrome) && chrome > 0 ? chrome : 0;
    } catch {
        return 0;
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
            const [minHeight, natHeight] = actor.get_preferred_height(forWidth);
            const measured = Math.max(
                Number.isFinite(minHeight) ? minHeight : 0,
                Number.isFinite(natHeight) ? natHeight : 0
            );
            if (measured > 0)
                return Math.ceil(measured);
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
