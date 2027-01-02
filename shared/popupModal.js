/**
 * shared/popupModal.js
 *
 * Zero-dependency shared popup/modal lifecycle, monitor work-area positioning,
 * top-chrome management, HiDPI scale observation, and GPU-only open/close
 * transition helpers for GNOME Shell 50/51 extensions.
 *
 * Uses explicit dependency injection for GNOME Shell globals (`Main`,
 * `Clutter`, `Mtk`, `Shell`, `St`, `stage`, `display`, `layoutManager`) so
 * every helper and `PopupModalSession` can be unit-tested directly in headless
 * GJS without requiring a live compositor.
 */

export const POPUP_CHROME_OPTIONS = Object.freeze({
    affectsStruts: false,
    trackFullscreen: false,
});

/**
 * Resolves the monitor object containing stage coordinate `(x, y)` using
 * GNOME Shell 50/51 `Mtk.Rectangle` + `display.get_monitor_index_for_rect`,
 * falling back to monitor geometry bounds and then `layoutManager.primaryMonitor`.
 *
 * @param {number} x
 * @param {number} y
 * @param {object} env
 * @param {object|null|undefined} [env.layoutManager]
 * @param {object|null|undefined} [env.display]
 * @param {object|null|undefined} [env.Mtk]
 * @returns {object|null}
 */
export function getMonitorAtPoint(x, y, {layoutManager = null, display = null, Mtk = null} = {}) {
    if (!layoutManager)
        return null;

    const monitors = Array.isArray(layoutManager.monitors) ? layoutManager.monitors : null;
    let idx = Number.isInteger(layoutManager.primaryIndex) ? layoutManager.primaryIndex : 0;
    let resolved = false;

    try {
        if (Mtk?.Rectangle && Number.isFinite(x) && Number.isFinite(y)) {
            const rect = new Mtk.Rectangle({
                x: Math.round(x),
                y: Math.round(y),
                width: 1,
                height: 1,
            });
            const found = display?.get_monitor_index_for_rect?.(rect);
            if (Number.isInteger(found) && found >= 0) {
                idx = found;
                resolved = true;
            }
        }
    } catch {
        // Fall through to monitor bounds / primaryMonitor fallback
    }

    if (!resolved && monitors && Number.isFinite(x) && Number.isFinite(y)) {
        const hitIdx = monitors.findIndex(monitor =>
            monitor &&
            Number.isFinite(monitor.x) &&
            Number.isFinite(monitor.y) &&
            Number.isFinite(monitor.width) &&
            Number.isFinite(monitor.height) &&
            x >= monitor.x &&
            x < monitor.x + monitor.width &&
            y >= monitor.y &&
            y < monitor.y + monitor.height
        );
        if (hitIdx >= 0)
            idx = hitIdx;
    }

    return monitors?.[idx] ?? layoutManager.primaryMonitor ?? null;
}

/**
 * Resolves the monitor work area containing the stage coordinate `(x, y)`
 * using GNOME Shell 50/51 `Mtk.Rectangle` + `display.get_monitor_index_for_rect`,
 * falling back safely to `layoutManager.primaryIndex`.
 *
 * @param {number} x
 * @param {number} y
 * @param {object} env
 * @param {object} env.layoutManager
 * @param {object|null|undefined} [env.display]
 * @param {object|null|undefined} [env.Mtk]
 * @returns {{x: number, y: number, width: number, height: number}|null}
 */
export function getWorkAreaAtPoint(x, y, {layoutManager, display = null, Mtk = null} = {}) {
    if (!layoutManager || typeof layoutManager.getWorkAreaForMonitor !== 'function')
        return null;

    let idx = layoutManager.primaryIndex;
    try {
        if (Mtk?.Rectangle && Number.isFinite(x) && Number.isFinite(y)) {
            const rect = new Mtk.Rectangle({
                x: Math.round(x),
                y: Math.round(y),
                width: 1,
                height: 1,
            });
            const found = display?.get_monitor_index_for_rect?.(rect);
            if (Number.isInteger(found) && found >= 0)
                idx = found;
        }
    } catch {
        idx = layoutManager.primaryIndex;
    }

    return layoutManager.getWorkAreaForMonitor(idx);
}

/**
 * Resolves the monitor work area containing the current pointer location.
 *
 * @param {object} env
 * @param {() => [number, number]} env.getPointer
 * @param {object} env.layoutManager
 * @param {object|null|undefined} [env.display]
 * @param {object|null|undefined} [env.Mtk]
 * @returns {{x: number, y: number, width: number, height: number}|null}
 */
export function getWorkAreaAtPointer({getPointer, layoutManager, display = null, Mtk = null} = {}) {
    let px = 0;
    let py = 0;
    try {
        const coords = typeof getPointer === 'function' ? getPointer() : null;
        if (Array.isArray(coords) && coords.length >= 2) {
            px = coords[0];
            py = coords[1];
        }
    } catch {
        // Fall back to primary monitor via getWorkAreaAtPoint
    }

    return getWorkAreaAtPoint(px, py, {layoutManager, display, Mtk});
}

/**
 * Clamps a top-left rectangle origin `(x, y)` of size `(width, height)` inside
 * `workArea` with at least `padding` pixels of clearance on every edge.
 * When the rectangle exceeds the padded work area along an axis, it is
 * centered on that axis instead of overflowing asymmetrically.
 *
 * @param {object} params
 * @param {number} params.x
 * @param {number} params.y
 * @param {number} params.width
 * @param {number} params.height
 * @param {{x: number, y: number, width: number, height: number}|null|undefined} params.workArea
 * @param {number} [params.padding=12]
 * @returns {{x: number, y: number}}
 */
export function clampRectToWorkArea({x, y, width, height, workArea, padding = 12} = {}) {
    const safeW = Number.isFinite(width) && width > 0 ? width : 0;
    const safeH = Number.isFinite(height) && height > 0 ? height : 0;
    const safePad = Number.isFinite(padding) && padding >= 0 ? padding : 0;

    const waX = Number.isFinite(workArea?.x) ? workArea.x : 0;
    const waY = Number.isFinite(workArea?.y) ? workArea.y : 0;
    const waW = Number.isFinite(workArea?.width) && workArea.width > 0 ? workArea.width : safeW;
    const waH = Number.isFinite(workArea?.height) && workArea.height > 0 ? workArea.height : safeH;

    const idealX = Number.isFinite(x) ? x : waX + (waW - safeW) / 2;
    const idealY = Number.isFinite(y) ? y : waY + (waH - safeH) / 2;

    const minX = waX + safePad;
    const maxX = waX + waW - safeW - safePad;
    const minY = waY + safePad;
    const maxY = waY + waH - safeH - safePad;

    const clampedX = maxX >= minX
        ? Math.min(Math.max(idealX, minX), maxX)
        : waX + (waW - safeW) / 2;
    const clampedY = maxY >= minY
        ? Math.min(Math.max(idealY, minY), maxY)
        : waY + (waH - safeH) / 2;

    return {
        x: Math.round(clampedX),
        y: Math.round(clampedY),
    };
}

/**
 * Centers a popup of size `(width, height)` on `(pointerX, pointerY)` and
 * clamps it strictly within `workArea` with `padding`.
 *
 * @param {number} pointerX
 * @param {number} pointerY
 * @param {number} width
 * @param {number} height
 * @param {{x: number, y: number, width: number, height: number}|null|undefined} workArea
 * @param {number} [padding=12]
 * @returns {{x: number, y: number, centerX: number, centerY: number}}
 */
export function computePointerCenteredPosition(pointerX, pointerY, width, height, workArea, padding = 12) {
    const safeW = Number.isFinite(width) && width > 0 ? width : 0;
    const safeH = Number.isFinite(height) && height > 0 ? height : 0;
    const halfW = safeW / 2;
    const halfH = safeH / 2;

    const idealX = Number.isFinite(pointerX) ? pointerX - halfW : NaN;
    const idealY = Number.isFinite(pointerY) ? pointerY - halfH : NaN;

    const {x, y} = clampRectToWorkArea({
        x: idealX,
        y: idealY,
        width: safeW,
        height: safeH,
        workArea,
        padding,
    });

    return {
        x,
        y,
        centerX: x + halfW,
        centerY: y + halfH,
    };
}

/**
 * Tests whether stage point `(pointX, pointY)` falls inside `actor`'s
 * transformed bounding box.
 *
 * @param {number} pointX
 * @param {number} pointY
 * @param {object|null|undefined} actor
 * @returns {boolean}
 */
export function isPointInsideActorBounds(pointX, pointY, actor) {
    if (!actor || !Number.isFinite(pointX) || !Number.isFinite(pointY))
        return false;
    if (typeof actor.get_transformed_position !== 'function' ||
        typeof actor.get_transformed_size !== 'function')
        return false;

    const [rx, ry] = actor.get_transformed_position();
    const [rw, rh] = actor.get_transformed_size();
    if (!Number.isFinite(rx) || !Number.isFinite(ry) ||
        !Number.isFinite(rw) || !Number.isFinite(rh))
        return false;

    return pointX >= rx && pointX <= rx + rw && pointY >= ry && pointY <= ry + rh;
}

/**
 * Reads the current display scale factor for `stage`, normalized to a positive
 * finite number (default `1`).
 *
 * @param {object|null|undefined} St
 * @param {object|null|undefined} stage
 * @returns {number}
 */
export function getStageScaleFactor(St, stage) {
    try {
        const themeContext = St?.ThemeContext?.get_for_stage?.(stage);
        const factor = themeContext?.scale_factor ?? 1;
        return Number.isFinite(factor) && factor > 0 ? factor : 1;
    } catch {
        return 1;
    }
}

/**
 * Resolves the effective display scale factor for a target monitor in
 * mixed-DPI and fractional/logical framebuffer setups.
 * - When both `monitor.geometry_scale` and `stageScaleFactor` are valid
 *   positive numbers, caps the result to `Math.min(monitorScale, stageScaleFactor)`.
 * - Falls back to whichever single factor is valid, and finally `1`.
 *
 * @param {object} [params]
 * @param {{geometry_scale?: number}|null|undefined} [params.monitor=null]
 * @param {number|null|undefined} [params.stageScaleFactor=null]
 * @returns {number}
 */
export function resolveMonitorScaleFactor({monitor = null, stageScaleFactor = null} = {}) {
    const monitorScale = monitor?.geometry_scale;
    const hasMonitorScale = Number.isFinite(monitorScale) && monitorScale > 0;
    const hasStageScale = Number.isFinite(stageScaleFactor) && stageScaleFactor > 0;

    if (hasMonitorScale && hasStageScale)
        return Math.min(monitorScale, stageScaleFactor);

    if (hasMonitorScale)
        return monitorScale;

    if (hasStageScale)
        return stageScaleFactor;

    return 1;
}

/**
 * Observes `notify::scale-factor` on `stage`'s `St.ThemeContext` using
 * `tracker` for deterministic disconnect on disposal.
 *
 * @param {import('./lifecycle.js').ResourceTracker} tracker
 * @param {object} options
 * @param {object|null|undefined} options.St
 * @param {object|null|undefined} options.stage
 * @param {() => void} options.onChange
 * @returns {number} Connected signal handler ID, or `0` if unavailable.
 */
export function observeStageScaleFactor(tracker, {St, stage, onChange} = {}) {
    if (!tracker || tracker.disposed || typeof onChange !== 'function')
        return 0;
    try {
        const themeContext = St?.ThemeContext?.get_for_stage?.(stage);
        if (themeContext)
            return tracker.connect(themeContext, 'notify::scale-factor', () => onChange());
    } catch {
        // Headless safety
    }
    return 0;
}

/**
 * Returns whether GNOME Shell UI animations are enabled, defaulting to `true`
 * when `St.Settings` is unavailable.
 *
 * @param {object|null|undefined} St
 * @returns {boolean}
 */
export function areAnimationsEnabled(St) {
    try {
        const settings = St?.Settings?.get?.();
        if (settings && typeof settings.enable_animations === 'boolean')
            return settings.enable_animations;
        return Boolean(settings?.enable_animations ?? true);
    } catch {
        return true;
    }
}

/**
 * Plays a GPU-composited (`opacity`, `scale_x`, `scale_y`) popup open
 * transition, or snaps immediately when animations are disabled.
 *
 * @param {object|null|undefined} actor
 * @param {object} [options]
 * @param {object|null|undefined} [options.St]
 * @param {object|null|undefined} [options.Clutter]
 * @param {number} [options.openScale=0.90]
 * @param {number} [options.duration=180]
 * @param {number|null} [options.mode=null]
 * @param {(() => void)|null} [options.onComplete=null]
 */
export function animatePopupOpen(
    actor,
    {St = null, Clutter = null, openScale = 0.90, duration = 180, mode = null, onComplete = null} = {}
) {
    if (!actor)
        return;

    const wasVisibleWithOpacity = Boolean(actor.visible) &&
        typeof actor.opacity === 'number' &&
        actor.opacity > 0;

    actor.remove_all_transitions?.();
    actor.show?.();

    if (areAnimationsEnabled(St) && typeof actor.ease === 'function') {
        if (!wasVisibleWithOpacity) {
            actor.opacity = 0;
            actor.set_scale?.(openScale, openScale);
        }
        const easeParams = {
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration,
            mode: mode ?? Clutter?.AnimationMode?.EASE_OUT_EXPO,
        };
        if (typeof onComplete === 'function')
            easeParams.onComplete = () => onComplete();
        actor.ease(easeParams);
    } else {
        actor.opacity = 255;
        actor.set_scale?.(1, 1);
        if (typeof onComplete === 'function')
            onComplete();
    }
}

/**
 * Plays a GPU-composited (`opacity`, `scale_x`, `scale_y`) popup close
 * transition and hides `actor` on completion if it is still closed.
 *
 * @param {object|null|undefined} actor
 * @param {object} [options]
 * @param {object|null|undefined} [options.St]
 * @param {object|null|undefined} [options.Clutter]
 * @param {number} [options.closeScale=0.90]
 * @param {number} [options.duration=120]
 * @param {number|null} [options.mode=null]
 * @param {() => boolean} [options.isVisible]
 * @param {(() => void)|null} [options.onComplete=null]
 */
export function animatePopupClose(
    actor,
    {St = null, Clutter = null, closeScale = 0.90, duration = 120, mode = null, isVisible = null, onComplete = null} = {}
) {
    if (!actor)
        return;

    actor.remove_all_transitions?.();

    const finish = () => {
        const stillVisible = typeof isVisible === 'function' ? Boolean(isVisible()) : false;
        if (!stillVisible && actor) {
            actor.hide?.();
            if (typeof onComplete === 'function')
                onComplete();
        }
    };

    if (areAnimationsEnabled(St) && typeof actor.ease === 'function') {
        actor.ease({
            opacity: 0,
            scale_x: closeScale,
            scale_y: closeScale,
            duration,
            mode: mode ?? Clutter?.AnimationMode?.EASE_OUT_QUAD,
            onComplete: finish,
        });
    } else {
        actor.opacity = 0;
        actor.set_scale?.(1, 1);
        finish();
    }
}

/**
 * Registers a popup actor with GNOME Shell's top chrome without reserving
 * workspace struts.
 *
 * @param {object|null|undefined} actor
 * @param {object|null|undefined} layoutManager
 * @param {object} [options=POPUP_CHROME_OPTIONS]
 */
export function mountTopChromeActor(actor, layoutManager, options = POPUP_CHROME_OPTIONS) {
    if (!actor || !layoutManager || typeof layoutManager.addTopChrome !== 'function')
        return;
    layoutManager.addTopChrome(actor, options);
}

/**
 * Stops transitions, resets scale, removes `actor` from GNOME Shell chrome,
 * and destroys it safely.
 *
 * @param {object|null|undefined} actor
 * @param {object|null|undefined} layoutManager
 */
export function destroyTopChromeActor(actor, layoutManager) {
    if (!actor)
        return;

    actor.remove_all_transitions?.();
    actor.set_scale?.(1, 1);
    try {
        layoutManager?.removeChrome?.(actor);
    } catch {
        // Already removed
    }
    actor.destroy?.();
}

/**
 * Manages a GNOME Shell modal grab (`Main.pushModal` / `Main.popModal`),
 * stage `captured-event` outside-click / outside-touch dismissal, optional
 * Escape and focus-loss dismissal, key focus assignment, and deterministic
 * `ResourceTracker` teardown.
 */
export class PopupModalSession {
    /**
     * @param {import('./lifecycle.js').ResourceTracker} tracker
     * @param {object} options
     * @param {() => object} options.getActor Returns the root popup actor.
     * @param {() => object} [options.getFocusActor] Returns the actor to receive key focus (defaults to `getActor`).
     * @param {() => boolean} options.isVisible Returns whether the popup is currently visible.
     * @param {() => void} options.onDismiss Invoked when outside press, Escape, focus loss, or shell transition dismisses the popup.
     * @param {(actor: object, params: object) => object} options.pushModal Wrapper for `Main.pushModal`.
     * @param {(grab: object) => void} options.popModal Wrapper for `Main.popModal`.
     * @param {object} options.stage `global.stage`.
     * @param {object|null} [options.overview=null] `Main.overview` signal emitter.
     * @param {object|null} [options.layoutManager=null] `Main.layoutManager` signal emitter.
     * @param {object} options.Clutter `Clutter` namespace.
     * @param {number} options.actionMode Modal action mode (e.g. `Shell.ActionMode.POPUP`).
     * @param {boolean} [options.dismissOnOutsidePress=true]
     * @param {boolean} [options.dismissOnEscape=false]
     * @param {boolean} [options.dismissOnFocusLoss=false]
     * @param {boolean} [options.dismissOnOverview=true]
     * @param {boolean} [options.dismissOnMonitorsChanged=true]
     */
    constructor(tracker, {
        getActor,
        getFocusActor = null,
        isVisible,
        onDismiss,
        pushModal,
        popModal,
        stage,
        overview = null,
        layoutManager = null,
        Clutter,
        actionMode,
        dismissOnOutsidePress = true,
        dismissOnEscape = false,
        dismissOnFocusLoss = false,
        dismissOnOverview = true,
        dismissOnMonitorsChanged = true,
    }) {
        this._tracker = tracker;
        this._getActor = getActor;
        this._getFocusActor = getFocusActor ?? getActor;
        this._isVisible = isVisible;
        this._onDismiss = onDismiss;
        this._pushModal = pushModal;
        this._popModal = popModal;
        this._stage = stage;
        this._overview = overview;
        this._layoutManager = layoutManager;
        this._Clutter = Clutter;
        this._actionMode = actionMode;
        this._dismissOnOutsidePress = Boolean(dismissOnOutsidePress);
        this._dismissOnEscape = Boolean(dismissOnEscape);
        this._dismissOnFocusLoss = Boolean(dismissOnFocusLoss);
        this._dismissOnOverview = Boolean(dismissOnOverview);
        this._dismissOnMonitorsChanged = Boolean(dismissOnMonitorsChanged);

        this._grab = null;
        this._stageCaptureId = 0;
        this._focusNotifyId = 0;
        this._overviewShowingId = 0;
        this._monitorsChangedId = 0;

        this._tracker.addCleanup(() => this.release());
    }

    get isActive() {
        return Boolean(
            this._grab ||
            this._stageCaptureId ||
            this._focusNotifyId ||
            this._overviewShowingId ||
            this._monitorsChangedId
        );
    }

    acquire() {
        if (this._tracker.disposed)
            return false;

        this.release();

        const actor = this._getActor?.() ?? null;
        if (!actor)
            return false;

        try {
            this._grab = this._pushModal?.(actor, {
                actionMode: this._actionMode,
            }) ?? null;
        } catch {
            this._grab = null;
        }

        if (!this._grab)
            return false;

        if (this._stage && (this._dismissOnOutsidePress || this._dismissOnEscape)) {
            try {
                this._stageCaptureId = this._tracker.connect(
                    this._stage,
                    'captured-event',
                    (_stage, event) => this._onStageCapturedEvent(event)
                );
            } catch {
                this._stageCaptureId = 0;
            }
        }

        const focusTarget = this._getFocusActor?.() ?? actor;
        if (this._stage && focusTarget) {
            try {
                this._stage.set_key_focus?.(focusTarget);
            } catch {
                // Focus optional in headless environments
            }
        }

        if (this._stage && this._dismissOnFocusLoss) {
            try {
                this._focusNotifyId = this._tracker.connect(
                    this._stage,
                    'notify::key-focus',
                    () => this._onStageKeyFocusChanged()
                );
            } catch {
                this._focusNotifyId = 0;
            }
        }

        if (this._overview && this._dismissOnOverview) {
            try {
                this._overviewShowingId = this._tracker.connect(
                    this._overview,
                    'showing',
                    () => this._onExternalTransition()
                );
            } catch {
                this._overviewShowingId = 0;
            }
        }

        if (this._layoutManager && this._dismissOnMonitorsChanged) {
            try {
                this._monitorsChangedId = this._tracker.connect(
                    this._layoutManager,
                    'monitors-changed',
                    () => this._onExternalTransition()
                );
            } catch {
                this._monitorsChangedId = 0;
            }
        }

        return true;
    }

    release() {
        if (this._stageCaptureId) {
            this._tracker.disconnect(this._stage, this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (this._focusNotifyId) {
            this._tracker.disconnect(this._stage, this._focusNotifyId);
            this._focusNotifyId = 0;
        }
        if (this._overviewShowingId) {
            this._tracker.disconnect(this._overview, this._overviewShowingId);
            this._overviewShowingId = 0;
        }
        if (this._monitorsChangedId) {
            this._tracker.disconnect(this._layoutManager, this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }
        if (!this._grab)
            return;

        const grab = this._grab;
        this._grab = null;
        try {
            this._popModal?.(grab);
        } catch {
            // Grab already popped
        }
    }

    _onExternalTransition() {
        if (!this._isVisible?.())
            return;
        this._onDismiss?.();
    }

    _onStageKeyFocusChanged() {
        if (!this._isVisible?.())
            return;
        const actor = this._getActor?.() ?? null;
        if (!actor)
            return;

        let focused = null;
        try {
            focused = this._stage?.get_key_focus?.() ?? null;
        } catch {
            return;
        }

        if (!focused || focused === actor || actor.contains?.(focused))
            return;

        this._onDismiss?.();
    }

    _onStageCapturedEvent(event) {
        const propagate = this._Clutter?.EVENT_PROPAGATE ?? false;
        const stop = this._Clutter?.EVENT_STOP ?? true;

        if (!this._isVisible?.())
            return propagate;

        const type = event?.type?.();
        const eventTypes = this._Clutter?.EventType;

        if (this._dismissOnEscape &&
            eventTypes &&
            type === eventTypes.KEY_PRESS &&
            event.get_key_symbol?.() === this._Clutter?.KEY_Escape) {
            this._onDismiss?.();
            return stop;
        }

        if (this._dismissOnOutsidePress &&
            eventTypes &&
            (type === eventTypes.BUTTON_PRESS || type === eventTypes.TOUCH_BEGIN)) {
            const actor = this._getActor?.() ?? null;
            const coords = event.get_coords?.();
            const ex = Array.isArray(coords) ? coords[0] : NaN;
            const ey = Array.isArray(coords) ? coords[1] : NaN;
            if (!isPointInsideActorBounds(ex, ey, actor)) {
                this._onDismiss?.();
                return stop;
            }
        }

        return propagate;
    }
}
