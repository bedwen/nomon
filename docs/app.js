/**
 * docs/app.js
 *
 * Thin native ES module entrypoint composing the interactive Nomon showcase
 * controllers: Island/stage preview, File radial wheel, Clip palette, Focus
 * timer & standalone app, Manager split-view, install selector, and changelog.
 */

import {createClipPaletteController} from './js/clipPalette.js';
import {queryStageElements} from './js/domElements.js';
import {createFocusRestorer, createToastController, initCopyButtons} from './js/domHelpers.js';
import {createFocusController} from './js/focusPreview.js';
import {initInstallSelector as setupInstallSelector} from './js/installSelector.js';
import {createManagerController} from './js/managerPreview.js';
import {INITIAL_CLIP_ENTRIES, MANAGER_EXTS, createInitialState} from './js/presets.js';
import {createRadialWheelController} from './js/radialWheel.js';
import {createStageController} from './js/stagePreview.js';
import {loadUpdates} from './js/updatesPanel.js';

const state = createInitialState();
const elements = queryStageElements();
const showToast = createToastController(elements.stageToast);
const restoreFocusSafely = createFocusRestorer(() => state.expanded);

let tickTimer = 0;
const controllers = {};

const stageController = createStageController({
    state,
    elements,
    controllers,
    showToast,
    restoreFocusSafely,
    ensureTicker,
});

controllers.radial = createRadialWheelController({
    state,
    radialSvg: elements.radialSvg,
    radialHubSub: elements.radialHubSub,
    showToast,
});

controllers.clip = createClipPaletteController({
    state,
    initialEntries: INITIAL_CLIP_ENTRIES,
    elements,
    showToast,
    render: () => stageController.render(),
});

controllers.manager = createManagerController({
    state,
    extensions: MANAGER_EXTS,
    elements,
    showToast,
    applyScene: (id, options) => stageController.applyScene(id, options),
    restoreFocusSafely,
    getActiveSceneTab: () => stageController.getActiveSceneTab(),
    islandCompactBtn: elements.islandCompactBtn,
});

controllers.focus = createFocusController({
    state,
    elements,
    showToast,
    render: () => stageController.render(),
    ensureTicker,
    restoreFocusSafely,
    getActiveSceneTab: () => stageController.getActiveSceneTab(),
});

function renderFocusTick() {
    controllers.focus.renderFocusTick();
}

function ensureTicker() {
    if (state.focusStatus === 'running' && !tickTimer) {
        tickTimer = window.setInterval(() => {
            if (state.focusStatus !== 'running')
                return;
            state.focusRemaining -= 1;
            if (state.focusRemaining <= 0) {
                controllers.focus.skipPhase();
                return;
            }
            renderFocusTick();
        }, 1000);
    } else if (state.focusStatus !== 'running' && tickTimer) {
        window.clearInterval(tickTimer);
        tickTimer = 0;
    }
}

function initInstallSelector() {
    setupInstallSelector();
}

stageController.bindEvents();
controllers.manager.bindEvents();
controllers.focus.bindEvents();
controllers.clip.bindEvents();

stageController.updateClock();
window.setInterval(() => stageController.updateClock(), 30_000);
stageController.render();
initInstallSelector();
initCopyButtons();
loadUpdates();
