/**
 * extensions/touchpad/services/actionExecutorService.js
 *
 * Composes focused domain action handlers into a Map-backed ActionRegistry
 * to execute continuous sliders, stepped controls, system toggles, window
 * actions, MPRIS2 media commands, and application launches for Nomon Touchpad.
 */

import {ActionRegistry} from '../logic/actionRegistryLogic.js';
import {createAudioActions} from './actions/audioActions.js';
import {createBrightnessActions} from './actions/brightnessActions.js';
import {createCustomActions} from './actions/customActions.js';
import {createDesktopToggleActions} from './actions/desktopToggleActions.js';
import {createMprisActions} from './actions/mprisActions.js';
import {createNomonEcosystemActions} from './actions/nomonEcosystemActions.js';
import {createWindowShellActions} from './actions/windowShellActions.js';

export class ActionExecutorService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings|null} settings
     * @param {object} [options]
     * @param {(() => void)|null} [options.onRequestCloseModal=null]
     * @param {((sequence: Array<{timeUs: number, keycode: number, pressed: boolean}>) => void)|null} [options.onDispatchKeyChord=null]
     */
    constructor(tracker, settings, {onRequestCloseModal = null, onDispatchKeyChord = null} = {}) {
        this._tracker = tracker;
        this._registry = new ActionRegistry();
        this._ecosystemHandler = createNomonEcosystemActions({
            tracker,
            onRequestCloseModal,
        });

        const handlers = [
            createAudioActions(),
            createBrightnessActions({tracker, settings}),
            createDesktopToggleActions(),
            createWindowShellActions({onRequestCloseModal, onDispatchKeyChord}),
            createCustomActions({onDispatchKeyChord}),
            createMprisActions({tracker}),
            this._ecosystemHandler,
        ];

        for (const handler of handlers)
            this._registry.register(handler);

        this._tracker.addCleanup(() => {
            this._registry.dispose();
            this._ecosystemHandler = null;
        });
    }

    /**
     * Trigger async state refreshes for D-Bus companion actions (e.g. Focus).
     * @param {(() => void)|null} [onUpdated=null]
     */
    refreshAsyncStates(onUpdated = null) {
        this._ecosystemHandler?.refreshAsyncStates?.(onUpdated);
    }

    /**
     * Execute a continuous delta action ('volume', 'mic-volume', 'brightness').
     *
     * @param {string} actionId
     * @param {number} delta Signed normalized delta (e.g. -0.05..0.05)
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeContinuous(actionId, delta) {
        return this._registry.executeContinuous(actionId, delta);
    }

    /**
     * Execute a stepped action ('workspace', 'media-track').
     *
     * @param {string} actionId
     * @param {number} step -1 or 1
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeStep(actionId, step) {
        return this._registry.executeStep(actionId, step);
    }

    /**
     * Execute a discrete tile action (toggles, media, modal-yielding Shell
     * actions, window actions, or 'app:<desktop-id>' launches).
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, iconName: string}|null}
     */
    executeTile(actionId) {
        return this._registry.executeTile(actionId);
    }

    /**
     * Query live display state for any supported action ID for HUD readouts.
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, level: number, active: boolean, iconName: string}}
     */
    getActionState(actionId) {
        return this._registry.getActionState(actionId);
    }
}
