/**
 * extensions/touchpad/logic/hudSyncLogic.js
 *
 * Pure event-driven HUD state synchronization and diff-checked St actor
 * mutation helpers for Nomon Touchpad. Zero GI, Shell, or UI imports.
 */

export const RELATED_ACTION_IDS = Object.freeze({
    'volume': Object.freeze(['volume-mute']),
    'volume-mute': Object.freeze(['volume']),
    'mic-volume': Object.freeze(['mic-mute']),
    'mic-mute': Object.freeze(['mic-volume']),
});

function clamp(value, min, max) {
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Expand a list of triggered action IDs to include unique coupled actions
 * (e.g., `volume` <-> `volume-mute`, `mic-volume` <-> `mic-mute`).
 *
 * @param {Iterable<string>} actionIds
 * @returns {string[]}
 */
export function expandRelatedActionIds(actionIds) {
    const result = [];
    const seen = new Set();
    for (const actionId of actionIds) {
        if (!actionId || seen.has(actionId))
            continue;
        seen.add(actionId);
        result.push(actionId);
        const related = RELATED_ACTION_IDS[actionId];
        if (related) {
            for (const relId of related) {
                if (!seen.has(relId)) {
                    seen.add(relId);
                    result.push(relId);
                }
            }
        }
    }
    return result;
}

/**
 * Build a stable hover-zone key from a gesture snapshot so empty-event motion
 * frames within the same zone do not re-query live action state every frame.
 *
 * @param {object|null|undefined} snapshot
 * @returns {string|null}
 */
export function getSnapshotHoverKey(snapshot) {
    if (!snapshot || !snapshot.activeAction)
        return null;
    if (snapshot.activeZoneKind !== 'grid' && snapshot.activeZoneKind !== 'edge')
        return null;
    const zoneId = snapshot.activeZoneKind === 'grid'
        ? (Number.isInteger(snapshot.hoveredTileIndex) ? snapshot.hoveredTileIndex : snapshot.activeZoneId ?? '')
        : (snapshot.activeEdge ?? snapshot.activeZoneId ?? '');
    return `${snapshot.activeZoneKind}:${zoneId}:${snapshot.activeAction}`;
}

/**
 * Dispatch gesture events to actions and perform event-driven HUD updates.
 *
 * - Skips `getActionState()`, `hud.updateSnapshot()`, and action-state sync
 *   when `showHud` is false.
 * - Never triggers HUD action-state sync on empty-event motion frames.
 * - Queries live hover state only when the hovered zone changes and no action
 *   event fired on the current frame.
 *
 * @param {Array<object>} events
 * @param {object} snapshot
 * @param {object} context
 * @param {boolean} [shouldAutoClose=false]
 */
export function dispatchGestureEvents(events, snapshot, context, shouldAutoClose = false) {
    let feedback = context.getLastFeedback();
    let closedByAction = false;
    let feedbackChanged = false;
    let hadInteraction = false;
    const triggeredActions = [];

    for (const event of events) {
        if (event.type === 'interaction') {
            hadInteraction = true;
            continue;
        }
        if (event.type === 'continuous') {
            hadInteraction = true;
            if (event.action)
                triggeredActions.push(event.action);
            const res = context.actions.executeContinuous(event.action, event.delta);
            if (res) {
                feedback = res;
                feedbackChanged = true;
            }
            continue;
        }
        if (event.type === 'step') {
            hadInteraction = true;
            if (event.action)
                triggeredActions.push(event.action);
            const res = context.actions.executeStep(event.action, event.step);
            if (res) {
                feedback = res;
                feedbackChanged = true;
            }
            continue;
        }
        if (event.type === 'grid-activate') {
            hadInteraction = true;
            if (event.action)
                triggeredActions.push(event.action);
            const res = context.actions.executeTile(event.action);
            if (res) {
                feedback = res;
                feedbackChanged = true;
            }
            if (!context.isModalOpen()) {
                closedByAction = true;
                break;
            }
        }
    }

    if (hadInteraction) {
        context.onTouchInteraction();
        if (!closedByAction)
            context.resetIdleTimer();
    }

    if (feedbackChanged)
        context.forwardFeedbackToIsland(feedback);

    if (closedByAction)
        return;

    if (context.isShowHudEnabled()) {
        const hadActionEvent = triggeredActions.length > 0;
        const hoverKey = getSnapshotHoverKey(snapshot);
        const prevHoverKey = context.getLastHoveredZoneKey();

        if (hoverKey !== prevHoverKey) {
            context.setLastHoveredZoneKey(hoverKey);
            if (!hadActionEvent && hoverKey !== null) {
                const liveState = context.actions.getActionState(snapshot.activeAction);
                if (liveState)
                    feedback = liveState;
            }
        }

        context.setLastFeedback(feedback);
        context.updateHudSnapshot(snapshot, feedback);

        if (hadActionEvent)
            context.syncHudActionStates(triggeredActions);
    } else {
        context.setLastFeedback(feedback);
    }

    if (shouldAutoClose)
        context.closeSession();
}

/**
 * Apply diff-checked fill bar updates to an edge metadata entry.
 *
 * @param {object} meta
 * @param {{level?: number}|null|undefined} state
 */
export function syncEdgeMetaState(meta, state) {
    const fill = meta?.fillActor;
    if (!fill)
        return;

    if (!meta.actionId || meta.actionId === 'none') {
        if (meta.lastVisible !== false) {
            fill.visible = false;
            meta.lastVisible = false;
        }
        return;
    }

    const level = Number.isFinite(state?.level) ? clamp(state.level, 0, 1) : 0;
    const nextVisible = level > 0.001;
    const nextScale = nextVisible ? level : 0;

    if (nextVisible !== meta.lastVisible) {
        fill.visible = nextVisible;
        meta.lastVisible = nextVisible;
    }
    if (nextScale !== meta.lastLevel) {
        if (meta.axis === 'vertical')
            fill.scale_y = nextScale;
        else
            fill.scale_x = nextScale;
        meta.lastLevel = nextScale;
    }
}

/**
 * Apply diff-checked active toggle class, status dot, and icon updates to a
 * center grid tile metadata entry.
 *
 * @param {object} meta
 * @param {{active?: boolean, iconName?: string}|null|undefined} state
 */
export function syncTileMetaState(meta, state) {
    if (!meta?.box)
        return;

    if (!meta.actionId || meta.actionId === 'none') {
        if (meta.lastActive !== false) {
            meta.box.remove_style_class_name('nomon-touchpad-tile-toggled');
            if (meta.statusDot)
                meta.statusDot.visible = false;
            meta.lastActive = false;
        }
        return;
    }

    const isActive = Boolean(state?.active);
    if (isActive !== meta.lastActive) {
        if (isActive)
            meta.box.add_style_class_name('nomon-touchpad-tile-toggled');
        else
            meta.box.remove_style_class_name('nomon-touchpad-tile-toggled');
        if (meta.statusDot)
            meta.statusDot.visible = isActive;
        meta.lastActive = isActive;
    }

    const nextIconName = typeof state?.iconName === 'string' && state.iconName.length > 0
        ? state.iconName
        : null;
    if (meta.iconActor && nextIconName && nextIconName !== meta.lastIconName) {
        meta.iconActor.set_icon_name(nextIconName);
        meta.lastIconName = nextIconName;
    }
}

/**
 * Apply diff-checked finger dot position and visibility updates.
 *
 * @param {object} fingerDot
 * @param {{visible: boolean, x: number|null, y: number|null}} cache
 * @param {{visible: boolean, x: number, y: number}} next
 */
export function syncFingerDotState(fingerDot, cache, next) {
    if (!fingerDot)
        return;

    if (next.visible) {
        if (next.x !== cache.x || next.y !== cache.y) {
            fingerDot.set_translation(next.x, next.y, 0);
            cache.x = next.x;
            cache.y = next.y;
        }
        if (!cache.visible) {
            fingerDot.show();
            cache.visible = true;
        }
    } else if (cache.visible) {
        fingerDot.hide();
        cache.visible = false;
    }
}

/**
 * Apply diff-checked header icon, title, value pill, and level track updates.
 *
 * @param {{headerIcon: object, titleLabel: object, valuePill: object, levelTrack: object|null, levelFill: object|null}} actors
 * @param {{iconName: string, titleText: string, valueText: string, valueVisible: boolean, levelVisible: boolean, levelScale: number}} cache
 * @param {{iconName: string, titleText: string, valueText: string, level: number|null}} next
 */
export function syncHeaderDisplayState(actors, cache, next) {
    if (next.iconName !== cache.iconName) {
        actors.headerIcon.set_icon_name(next.iconName);
        cache.iconName = next.iconName;
    }

    if (next.titleText !== cache.titleText) {
        actors.titleLabel.set_text(next.titleText);
        cache.titleText = next.titleText;
    }

    const hasValue = typeof next.valueText === 'string' && next.valueText.length > 0;
    const normalizedValue = hasValue ? next.valueText : '';
    if (normalizedValue !== cache.valueText) {
        actors.valuePill.set_text(normalizedValue);
        cache.valueText = normalizedValue;
    }
    if (hasValue !== cache.valueVisible) {
        if (hasValue)
            actors.valuePill.show();
        else
            actors.valuePill.hide();
        cache.valueVisible = hasValue;
    }

    if (actors.levelTrack && actors.levelFill) {
        if (Number.isFinite(next.level)) {
            const clampedScale = clamp(next.level, 0.02, 1);
            if (clampedScale !== cache.levelScale) {
                actors.levelFill.scale_x = clampedScale;
                cache.levelScale = clampedScale;
            }
            if (!cache.levelVisible) {
                actors.levelTrack.opacity = 255;
                cache.levelVisible = true;
            }
        } else if (cache.levelVisible) {
            actors.levelTrack.opacity = 0;
            cache.levelVisible = false;
        }
    }
}
