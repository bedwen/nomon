/**
 * extensions/touchpad/logic/actionRegistryLogic.js
 *
 * Pure registry and dispatch helper for Touchpad action handlers.
 * Maps action IDs (and optional prefixes such as 'app:', 'key:', 'cmd:') to
 * domain handlers exposing `{executeContinuous?, executeStep?, executeTile?, getState?, dispose?}`.
 * Zero GI, Shell, or UI imports.
 */

import {formatCustomActionLabel} from './customActionLogic.js';

/**
 * Resolve normalized display metadata for prefixed custom actions
 * (`app:`, `key:`, `cmd:`). Returns null for non-prefixed action IDs.
 *
 * @param {string} actionId
 * @returns {{label: string, shortLabel: string, iconName: string, category: string}|null}
 */
export function resolveActionMetadata(actionId) {
    if (typeof actionId !== 'string' || actionId.length === 0)
        return null;

    if (actionId.startsWith('app:')) {
        const desktopId = actionId.slice(4).trim();
        const baseName = desktopId.replace(/\.desktop$/i, '') || 'App';
        const segments = baseName.split('.');
        const tail = segments[segments.length - 1] || baseName;
        const shortLabel = tail.length > 8 ? tail.slice(0, 8) : tail;
        return {
            label: baseName,
            shortLabel,
            iconName: 'application-x-executable-symbolic',
            category: 'app',
        };
    }

    if (actionId.startsWith('key:')) {
        const {label, shortLabel} = formatCustomActionLabel(actionId);
        return {
            label: label || 'Shortcut',
            shortLabel: shortLabel || 'Key',
            iconName: 'input-keyboard-symbolic',
            category: 'key',
        };
    }

    if (actionId.startsWith('cmd:')) {
        const {label, shortLabel} = formatCustomActionLabel(actionId);
        return {
            label: label || 'Command',
            shortLabel: shortLabel || 'Cmd',
            iconName: 'utilities-terminal-symbolic',
            category: 'cmd',
        };
    }

    return null;
}

/**
 * Clamp a number into [min, max].
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Format a normalized [0..1] level as a whole percentage string.
 *
 * @param {number} level
 * @returns {string}
 */
export function formatPercent(level) {
    return `${Math.round(clamp(level, 0, 1) * 100)}%`;
}

export class ActionRegistry {
    constructor() {
        this._handlersByAction = new Map();
        this._prefixHandlers = [];
        this._registeredHandlers = new Set();
        this._disposed = false;
    }

    /**
     * Register a domain handler for its declared action IDs and optional prefixes.
     *
     * @param {object} handler
     * @param {string[]} [handler.actionIds]
     * @param {string[]} [handler.prefixes]
     */
    register(handler) {
        if (!handler || typeof handler !== 'object')
            return;

        this._registeredHandlers.add(handler);

        if (Array.isArray(handler.actionIds)) {
            for (const actionId of handler.actionIds) {
                if (typeof actionId === 'string' && actionId.length > 0)
                    this._handlersByAction.set(actionId, handler);
            }
        }

        if (Array.isArray(handler.prefixes)) {
            for (const prefix of handler.prefixes) {
                if (typeof prefix === 'string' && prefix.length > 0)
                    this._prefixHandlers.push({prefix, handler});
            }
        }
    }

    /**
     * Resolve the handler responsible for `actionId`.
     *
     * @param {string} actionId
     * @returns {object|null}
     */
    resolve(actionId) {
        if (typeof actionId !== 'string' || actionId.length === 0)
            return null;

        const direct = this._handlersByAction.get(actionId);
        if (direct)
            return direct;

        for (const entry of this._prefixHandlers) {
            if (actionId.startsWith(entry.prefix))
                return entry.handler;
        }

        return null;
    }

    /**
     * Execute a continuous delta action.
     *
     * @param {string} actionId
     * @param {number} delta
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeContinuous(actionId, delta) {
        if (this._disposed || typeof actionId !== 'string' || !Number.isFinite(delta))
            return null;

        const handler = this.resolve(actionId);
        if (!handler || typeof handler.executeContinuous !== 'function')
            return null;

        return handler.executeContinuous(actionId, delta);
    }

    /**
     * Execute a stepped action.
     *
     * @param {string} actionId
     * @param {number} step
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeStep(actionId, step) {
        if (this._disposed || typeof actionId !== 'string' || !Number.isFinite(step) || step === 0)
            return null;

        const handler = this.resolve(actionId);
        if (!handler || typeof handler.executeStep !== 'function')
            return null;

        return handler.executeStep(actionId, step > 0 ? 1 : -1);
    }

    /**
     * Execute a discrete tile action.
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, iconName: string}|null}
     */
    executeTile(actionId) {
        if (this._disposed || typeof actionId !== 'string' || actionId.length === 0 || actionId === 'none')
            return null;

        const handler = this.resolve(actionId);
        if (!handler || typeof handler.executeTile !== 'function')
            return null;

        return handler.executeTile(actionId);
    }

    /**
     * Query live display state for any action ID for HUD readouts.
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, level: number, active: boolean, iconName: string}}
     */
    getActionState(actionId) {
        if (typeof actionId !== 'string' || actionId.length === 0 || actionId === 'none') {
            return {
                label: 'Unassigned',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'action-unavailable-symbolic',
            };
        }

        const handler = this.resolve(actionId);
        if (handler && typeof handler.getState === 'function') {
            const state = handler.getState(actionId);
            if (state)
                return state;
        }

        return {
            label: actionId,
            valueText: '',
            level: 0,
            active: false,
            iconName: 'system-run-symbolic',
        };
    }

    /**
     * Dispose all registered handlers and clear the registry.
     */
    dispose() {
        this._disposed = true;
        for (const handler of this._registeredHandlers) {
            try {
                handler.dispose?.();
            } catch {
                // Best-effort handler cleanup
            }
        }
        this._registeredHandlers.clear();
        this._handlersByAction.clear();
        this._prefixHandlers.length = 0;
    }
}
