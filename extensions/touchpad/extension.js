/**
 * extensions/touchpad/extension.js
 *
 * Thin composition root for Nomon Touchpad (touchpad@nomon.local).
 * Wires pure logic (ActivationController, computeSurfaceLayout, GestureStateMachine),
 * services (EvdevBridgeService, ActionExecutorService, ModalSessionService,
 * TouchpadKeybindingService), and the Obsidian TouchpadHud view with strict
 * ResourceTracker lifecycle cleanup.
 */

import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSettings} from './lib/shared/settings.js';
import {ActivationController} from './logic/activationLogic.js';
import {GestureStateMachine} from './logic/gestureStateMachine.js';
import {computeSurfaceLayout} from './logic/zoneModel.js';
import {ActionExecutorService} from './services/actionExecutorService.js';
import {EvdevBridgeService} from './services/evdevBridgeService.js';
import {ModalSessionService} from './services/modalSessionService.js';
import {TouchpadKeybindingService} from './services/touchpadKeybindingService.js';
import {TouchpadHud} from './ui/touchpadHud.js';

const LAYOUT_SETTINGS_KEYS = [
    'input-mode',
    'activation-mode',
    'one-shot-on-release',
    'edge-width-percent',
    'deadzone-percent',
    'slider-sensitivity',
    'left-edge-action',
    'right-edge-action',
    'top-edge-action',
    'bottom-edge-action',
    'grid-layout',
    'grid-trigger-mode',
    'grid-actions',
];

function nowMs() {
    return Math.floor(GLib.get_monotonic_time() / 1000);
}

export default class NomonTouchpadExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        this._layer = 2;
        this._lastFeedback = null;

        const helperPath = GLib.build_filenamev([this.path, 'helpers', 'evdev_helper.py']);

        const readLayoutConfig = () => ({
            edgeWidthPercent: this._settings.get_int('edge-width-percent'),
            deadzonePercent: this._settings.get_int('deadzone-percent'),
            leftEdgeAction: this._settings.get_string('left-edge-action'),
            rightEdgeAction: this._settings.get_string('right-edge-action'),
            topEdgeAction: this._settings.get_string('top-edge-action'),
            bottomEdgeAction: this._settings.get_string('bottom-edge-action'),
            gridLayout: this._settings.get_string('grid-layout'),
            gridActions: this._settings.get_strv('grid-actions'),
        });

        const readGestureOptions = () => ({
            sliderSensitivity: this._settings.get_double('slider-sensitivity'),
            gridTriggerMode: this._settings.get_string('grid-trigger-mode'),
            oneShotOnRelease: this._settings.get_boolean('one-shot-on-release'),
        });

        let layout = computeSurfaceLayout(readLayoutConfig());
        this._activation = new ActivationController({
            mode: this._settings.get_string('activation-mode'),
        });
        this._gesture = new GestureStateMachine(layout, readGestureOptions());
        this._hud = new TouchpadHud(this._tracker);
        this._hud.rebuildLayout(layout);

        const closeSession = () => {
            this._activation?.forceClose();
            this._evdev?.stopCapture();
            this._modal?.close();
            this._hud?.hide();
            this._gesture?.reset();
            this._lastFeedback = null;
        };

        this._actions = new ActionExecutorService(this._tracker, this._settings, {
            onRequestCloseModal: () => closeSession(),
        });

        const dispatchEvents = (events, snapshot, shouldAutoClose = false) => {
            let feedback = this._lastFeedback;
            let closedByAction = false;

            for (const event of events) {
                if (event.type === 'interaction') {
                    this._activation.onTouchInteraction();
                    this._modal.resetIdleTimer();
                    continue;
                }
                if (event.type === 'continuous') {
                    this._activation.onTouchInteraction();
                    this._modal.resetIdleTimer();
                    const res = this._actions.executeContinuous(event.action, event.delta);
                    if (res)
                        feedback = res;
                    continue;
                }
                if (event.type === 'step') {
                    this._activation.onTouchInteraction();
                    this._modal.resetIdleTimer();
                    const res = this._actions.executeStep(event.action, event.step);
                    if (res)
                        feedback = res;
                    continue;
                }
                if (event.type === 'grid-activate') {
                    this._activation.onTouchInteraction();
                    this._modal.resetIdleTimer();
                    const res = this._actions.executeTile(event.action);
                    if (res)
                        feedback = res;
                    if (!this._modal.isOpen) {
                        closedByAction = true;
                        break;
                    }
                }
            }

            if (closedByAction)
                return;

            if (snapshot.activeZoneKind === 'grid' && snapshot.activeAction && !events.some(e => e.type === 'continuous' || e.type === 'step' || e.type === 'grid-activate')) {
                const liveState = this._actions.getActionState(snapshot.activeAction);
                if (liveState)
                    feedback = liveState;
            } else if (snapshot.activeZoneKind === 'edge' && snapshot.activeAction && !events.some(e => e.type === 'continuous' || e.type === 'step')) {
                const liveState = this._actions.getActionState(snapshot.activeAction);
                if (liveState)
                    feedback = liveState;
            }

            this._lastFeedback = feedback;
            this._hud.updateSnapshot(snapshot, feedback);

            if (shouldAutoClose)
                closeSession();
        };

        this._evdev = new EvdevBridgeService(this._tracker, {
            helperPath,
            onFrame: frame => {
                if (!this._modal.isOpen || this._layer !== 1)
                    return;
                const result = this._gesture.processFrame(frame);
                dispatchEvents(result.events, result.snapshot, result.shouldAutoClose);
            },
            onReset: () => {
                this._gesture.reset();
                this._hud.updateSnapshot(this._gesture.getSnapshot(), null);
            },
            onStatus: status => {
                const nextLayer = status?.layer === 1 ? 1 : 2;
                this._layer = nextLayer;
                if (this._modal.isOpen)
                    this._hud.show(this._layer, {visualVisible: this._settings.get_boolean('show-hud')});
            },
            onError: () => {
                this._layer = 2;
                if (this._modal.isOpen)
                    this._hud.show(2, {visualVisible: this._settings.get_boolean('show-hud')});
            },
        });

        this._modal = new ModalSessionService(this._tracker, this._settings, {
            onTriggerRelease: () => {
                const decision = this._activation.onTriggerRelease(nowMs());
                if (decision.shouldClose)
                    closeSession();
            },
            onEscape: () => closeSession(),
            onIdleTimeout: () => closeSession(),
            onDigitShortcut: index => {
                const tile = layout.tiles.find(t => t.tileIndex === index);
                if (!tile || !tile.action || tile.action === 'none')
                    return;
                this._activation.onTouchInteraction();
                this._modal.resetIdleTimer();
                const res = this._actions.executeTile(tile.action);
                if (res && this._modal.isOpen) {
                    this._lastFeedback = res;
                    this._hud.updateSnapshot(this._gesture.getSnapshot(), res);
                }
            },
            onLayer2Motion: (dx, dy, timeMs) => {
                if (this._layer === 1)
                    return;
                const result = this._gesture.processGestureMotion(dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
            onLayer2Click: (pressed, timeMs) => {
                if (this._layer === 1)
                    return;
                const result = this._gesture.processGestureClick(pressed, timeMs);
                dispatchEvents(result.events, result.snapshot, result.shouldAutoClose);
            },
            onLayer2Scroll: (dx, dy, timeMs) => {
                if (this._layer === 1)
                    return;
                const result = this._gesture.processGestureScroll(dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
            onLayer2Swipe: (phase, fingers, dx, dy, timeMs) => {
                if (this._layer === 1)
                    return;
                const result = this._gesture.processGestureSwipe(phase, fingers, dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
        });

        const openSession = triggerInfo => {
            this._gesture.reset();
            this._lastFeedback = null;
            this._layer = 2;

            this._hud.show(this._layer, {visualVisible: this._settings.get_boolean('show-hud')});
            this._hud.updateSnapshot(this._gesture.getSnapshot(), null);

            const opened = this._modal.open(this._hud.actor, {
                triggerKeyCode: triggerInfo?.keyCode ?? 0,
                triggerKeyval: triggerInfo?.keyval ?? 0,
                bindingMask: triggerInfo?.mask ?? 0,
            });
            if (!opened) {
                this._hud.hide();
                this._activation.forceClose();
                return;
            }

            const inputMode = this._settings.get_string('input-mode');
            if (inputMode !== 'gesture')
                this._evdev.startCapture();
        };

        this._keybinding = new TouchpadKeybindingService(this._tracker, this._settings, {
            onTrigger: info => {
                const decision = this._activation.onTriggerPress(nowMs());
                if (decision.shouldOpen)
                    openSession(info);
                else if (decision.shouldClose)
                    closeSession();
            },
        });

        watchSettings(this._tracker, this._settings, LAYOUT_SETTINGS_KEYS, key => {
            layout = computeSurfaceLayout(readLayoutConfig());
            this._activation.setMode(this._settings.get_string('activation-mode'));
            this._gesture.updateConfig(layout, readGestureOptions());
            this._hud.rebuildLayout(layout);
            if (key === 'input-mode' && this._settings.get_string('input-mode') === 'gesture') {
                this._layer = 2;
                this._evdev.terminateHelper();
            }
        });

        this._tracker.addCleanup(() => {
            this._activation?.forceClose();
            this._activation = null;
            this._gesture = null;
            this._actions = null;
            this._keybinding = null;
            this._modal = null;
            this._evdev = null;
            this._hud = null;
            this._lastFeedback = null;
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
