/**
 * extensions/file/services/triggerService.js
 *
 * Captures `<Modifier> + Right-Click` on `global.stage` (Wayland/X11 safe),
 * intercepts the matching release event so Mutter does not open a window menu
 * or start a resize, and observes backend DnD lifecycle events for the drop capsule.
 */

import Clutter from 'gi://Clutter';

import {RIGHT_MOUSE_BUTTON, isTriggerButtonPress} from '../logic/triggerPolicy.js';

function getModifierMasks() {
    return {
        superMask: Clutter.ModifierType.SUPER_MASK ?? 0,
        mod4Mask: Clutter.ModifierType.MOD4_MASK ?? 0,
        ctrlMask: Clutter.ModifierType.CONTROL_MASK ?? 0,
        shiftMask: Clutter.ModifierType.SHIFT_MASK ?? 0,
        altMask: Clutter.ModifierType.MOD1_MASK ?? 0,
    };
}

export class TriggerService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {(x: number, y: number) => void} callbacks.onTrigger
     * @param {(x: number, y: number) => void} [callbacks.onDragBegin]
     * @param {(x: number, y: number) => void} [callbacks.onDragMotion]
     * @param {() => void} [callbacks.onDragEnd]
     */
    constructor(tracker, settings, {onTrigger, onDragBegin = null, onDragMotion = null, onDragEnd = null}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onTrigger = onTrigger;
        this._onDragBegin = onDragBegin;
        this._onDragMotion = onDragMotion;
        this._onDragEnd = onDragEnd;
        this._suppressNextRightRelease = false;
        this._modifierMasks = getModifierMasks();
        this._triggerModifier = this._settings.get_string('trigger-modifier');
        this._enableDragDropCapsule = this._settings.get_boolean('enable-drag-drop-capsule');

        this._connectSettings();
        this._connectStageCapture();
        this._connectBackendDnd();
    }

    _connectSettings() {
        this._tracker.connect(this._settings, 'changed::trigger-modifier', () => {
            this._triggerModifier = this._settings.get_string('trigger-modifier');
        });
        this._tracker.connect(this._settings, 'changed::enable-drag-drop-capsule', () => {
            this._enableDragDropCapsule = this._settings.get_boolean('enable-drag-drop-capsule');
        });
    }

    _connectStageCapture() {
        this._tracker.connect(global.stage, 'captured-event', (_stage, event) => {
            const type = event.type();

            if (type === Clutter.EventType.BUTTON_PRESS) {
                const button = event.get_button();
                const state = event.get_state();
                const preset = this._triggerModifier;

                if (isTriggerButtonPress(button, state, preset, this._modifierMasks)) {
                    this._suppressNextRightRelease = true;
                    const [x, y] = event.get_coords();
                    this._tracker.idle(() => {
                        this._onTrigger?.(x, y);
                        return false;
                    });
                    return Clutter.EVENT_STOP;
                }
            } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                if (this._suppressNextRightRelease && event.get_button() === RIGHT_MOUSE_BUTTON) {
                    this._suppressNextRightRelease = false;
                    return Clutter.EVENT_STOP;
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    _connectBackendDnd() {
        const dnd = global.backend?.get_dnd?.();
        if (!dnd)
            return;

        this._tracker.connect(dnd, 'dnd-enter', () => {
            if (!this._enableDragDropCapsule)
                return;
            const [x, y] = global.get_pointer();
            this._onDragBegin?.(x, y);
        });

        this._tracker.connect(dnd, 'dnd-position-change', (_dnd, x, y) => {
            if (!this._enableDragDropCapsule)
                return;
            this._onDragMotion?.(x, y);
        });

        this._tracker.connect(dnd, 'dnd-leave', () => {
            this._onDragEnd?.();
        });
    }
}
