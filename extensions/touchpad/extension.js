/**
 * extensions/touchpad/extension.js
 *
 * Thin composition root for Nomon Touchpad (touchpad@nomon.local).
 * Wires pure logic (ActivationController, computeSurfaceLayout, GestureStateMachine,
 * touchpadProfileLogic), services (EvdevBridgeService, ActionExecutorService,
 * ModalSessionService, TouchpadKeybindingService), and the Obsidian TouchpadHud
 * view with strict ResourceTracker lifecycle cleanup.
 */

import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSettings} from './lib/shared/settings.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {ActivationController} from './logic/activationLogic.js';
import {GestureStateMachine} from './logic/gestureStateMachine.js';
import {
    dispatchGestureEvents,
    expandRelatedActionIds,
} from './logic/hudSyncLogic.js';
import {resolvePhysicalFallbackFeedback} from './logic/modeFeedbackLogic.js';
import {
    isBrowserWmClass,
    parseAppProfiles,
    resolveEffectiveProfile,
    resolveStartupHudLayer,
    shouldDeferLayer2Input,
} from './logic/touchpadProfileLogic.js';
import {computeSurfaceLayout} from './logic/zoneModel.js';
import {ActionExecutorService} from './services/actionExecutorService.js';
import {EvdevBridgeService} from './services/evdevBridgeService.js';
import {AutoModeProbeCache} from './services/evdevSubprocessClient.js';
import {ModalSessionService} from './services/modalSessionService.js';
import {TouchpadKeybindingService} from './services/touchpadKeybindingService.js';
import {TouchpadHud} from './ui/touchpadHud.js';

const LAYOUT_SETTINGS_KEYS = [
    'input-mode',
    'show-hud',
    'activation-mode',
    'one-shot-on-release',
    'auto-close-on-tile',
    'edge-width-percent',
    'deadzone-percent',
    'slider-sensitivity',
    'left-edge-action',
    'right-edge-action',
    'top-edge-action',
    'bottom-edge-action',
    'invert-left-edge',
    'invert-right-edge',
    'invert-top-edge',
    'invert-bottom-edge',
    'left-edge-click-action',
    'right-edge-click-action',
    'top-edge-click-action',
    'bottom-edge-click-action',
    'grid-layout',
    'grid-trigger-mode',
    'grid-actions',
    'secondary-grid-actions',
    'two-finger-action',
    'context-browser-top-edge',
    'app-profiles',
    'island-feedback',
    'layer2-swipe-up-action',
    'layer2-swipe-down-action',
    'layer2-four-finger-swipe-up-action',
    'layer2-four-finger-swipe-down-action',
    'layer2-pinch-in-action',
    'layer2-pinch-out-action',
];

const PHYSICAL_HANDSHAKE_TIMEOUT_MS = 200;
const ISLAND_UUID = 'island@nomon.local';

function nowMs() {
    return Math.floor(GLib.get_monotonic_time() / 1000);
}

function getFocusedWindowWmClass() {
    try {
        const win = global.display?.focus_window ?? null;
        return win?.get_wm_class?.() ?? '';
    } catch {
        return '';
    }
}

export default class NomonTouchpadExtension extends Extension {
    enable() {
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'touchpad');
        this._layer = 2;
        this._lastResolvedLayer = null;
        this._awaitingPhysicalStatus = false;
        this._handshakeTimerId = 0;
        this._shiftActive = false;
        this._browserContextActive = false;
        this._activeProfileId = null;
        this._lastFeedback = null;
        this._lastHoveredZoneKey = null;
        this._physicalFallbackNotified = false;
        this._autoProbeCache = new AutoModeProbeCache();
        this._cachedSettings = {
            inputMode: this._settings.get_string('input-mode'),
            showHud: this._settings.get_boolean('show-hud'),
            islandFeedback: this._settings.get_boolean('island-feedback'),
            autoCloseOnTile: this._settings.get_boolean('auto-close-on-tile'),
            contextBrowserTopEdge: this._settings.get_boolean('context-browser-top-edge'),
            appProfiles: parseAppProfiles(this._settings.get_string('app-profiles')),
        };

        const syncCachedSetting = key => {
            switch (key) {
            case 'input-mode':
                this._cachedSettings.inputMode = this._settings.get_string('input-mode');
                break;
            case 'show-hud':
                this._cachedSettings.showHud = this._settings.get_boolean('show-hud');
                break;
            case 'island-feedback':
                this._cachedSettings.islandFeedback = this._settings.get_boolean('island-feedback');
                break;
            case 'auto-close-on-tile':
                this._cachedSettings.autoCloseOnTile = this._settings.get_boolean('auto-close-on-tile');
                break;
            case 'context-browser-top-edge':
                this._cachedSettings.contextBrowserTopEdge = this._settings.get_boolean('context-browser-top-edge');
                break;
            case 'app-profiles':
                this._cachedSettings.appProfiles = parseAppProfiles(this._settings.get_string('app-profiles'));
                break;
            default:
                break;
            }
        };

        const helperPath = GLib.build_filenamev([this.path, 'helpers', 'evdev_helper.py']);

        const readBaseLayoutConfig = () => ({
            edgeWidthPercent: this._settings.get_int('edge-width-percent'),
            deadzonePercent: this._settings.get_int('deadzone-percent'),
            leftEdgeAction: this._settings.get_string('left-edge-action'),
            rightEdgeAction: this._settings.get_string('right-edge-action'),
            topEdgeAction: this._settings.get_string('top-edge-action'),
            bottomEdgeAction: this._settings.get_string('bottom-edge-action'),
            gridLayout: this._settings.get_string('grid-layout'),
            gridActions: this._settings.get_strv('grid-actions'),
            secondaryGridActions: this._settings.get_strv('secondary-grid-actions'),
        });

        const readGestureOptions = () => ({
            sliderSensitivity: this._settings.get_double('slider-sensitivity'),
            gridTriggerMode: this._settings.get_string('grid-trigger-mode'),
            oneShotOnRelease: this._settings.get_boolean('one-shot-on-release'),
            autoCloseOnTile: this._settings.get_boolean('auto-close-on-tile'),
            edgeInverts: {
                left: this._settings.get_boolean('invert-left-edge'),
                right: this._settings.get_boolean('invert-right-edge'),
                top: this._settings.get_boolean('invert-top-edge'),
                bottom: this._settings.get_boolean('invert-bottom-edge'),
            },
            edgeClickActions: {
                left: this._settings.get_string('left-edge-click-action'),
                right: this._settings.get_string('right-edge-click-action'),
                top: this._settings.get_string('top-edge-click-action'),
                bottom: this._settings.get_string('bottom-edge-click-action'),
            },
            twoFingerAction: this._settings.get_string('two-finger-action'),
            layer2SwipeUpAction: this._settings.get_string('layer2-swipe-up-action'),
            layer2SwipeDownAction: this._settings.get_string('layer2-swipe-down-action'),
            layer2FourFingerSwipeUpAction: this._settings.get_string('layer2-four-finger-swipe-up-action'),
            layer2FourFingerSwipeDownAction: this._settings.get_string('layer2-four-finger-swipe-down-action'),
            layer2PinchInAction: this._settings.get_string('layer2-pinch-in-action'),
            layer2PinchOutAction: this._settings.get_string('layer2-pinch-out-action'),
        });

        const clearHandshakeTimer = () => {
            if (this._handshakeTimerId) {
                this._tracker?.removeSource?.(this._handshakeTimerId);
                this._handshakeTimerId = 0;
            }
        };

        const resolveLayout = () => {
            const resolved = resolveEffectiveProfile(readBaseLayoutConfig(), {
                shiftActive: this._shiftActive,
                focusedWmClass: getFocusedWindowWmClass(),
                contextBrowserTopEdge: this._cachedSettings.contextBrowserTopEdge,
                appProfiles: this._cachedSettings.appProfiles,
            });
            this._browserContextActive = resolved.browserContextActive;
            this._activeProfileId = resolved.activeProfile?.id ?? null;
            return {
                layout: computeSurfaceLayout(resolved.config),
                contextTag: resolved.contextTag,
            };
        };

        let {layout, contextTag} = resolveLayout();
        this._activation = new ActivationController({
            mode: this._settings.get_string('activation-mode'),
        });
        this._gesture = new GestureStateMachine(layout, readGestureOptions());
        this._hud = new TouchpadHud(this._tracker);
        this._hud.setContextTag(contextTag);
        this._hud.rebuildLayout(layout);

        const syncHudStates = () => {
            if (!this._hud || !this._actions || !this._cachedSettings?.showHud)
                return;
            this._hud.syncActionStates(actionId => this._actions.getActionState(actionId));
        };

        const syncHudActionStates = actionIds => {
            if (!this._hud || !this._actions || !this._cachedSettings?.showHud)
                return;
            const expanded = expandRelatedActionIds(actionIds);
            for (const actionId of expanded)
                this._hud.syncActionState(actionId, id => this._actions.getActionState(id));
        };

        const applyActiveLayout = ({syncStates = true} = {}) => {
            const next = resolveLayout();
            layout = next.layout;
            this._lastHoveredZoneKey = null;
            this._gesture?.updateConfig(layout, readGestureOptions());
            this._hud?.setContextTag(next.contextTag);
            this._hud?.rebuildLayout(layout);
            if (syncStates)
                syncHudStates();
        };

        const closeSession = () => {
            clearHandshakeTimer();
            this._awaitingPhysicalStatus = false;
            this._shiftActive = false;
            this._activation?.forceClose();
            this._evdev?.stopCapture();
            this._modal?.close();
            this._hud?.setFallbackNotice?.(null);
            this._hud?.hide();
            this._gesture?.reset();
            this._lastFeedback = null;
            this._lastHoveredZoneKey = null;
        };

        const forwardFeedbackToIsland = feedback => {
            if (!feedback || this._cachedSettings.showHud || !this._cachedSettings.islandFeedback)
                return;
            try {
                const islandExt = Main.extensionManager?.lookup?.(ISLAND_UUID);
                islandExt?.stateObj?.showTouchpadFeedback?.(feedback);
            } catch {
                // Island companion unavailable
            }
        };

        const handlePhysicalFallback = reason => {
            clearHandshakeTimer();
            this._awaitingPhysicalStatus = false;
            this._layer = 2;
            this._lastResolvedLayer = 2;

            const isExplicitPhysical = this._cachedSettings?.inputMode === 'physical';
            const decision = resolvePhysicalFallbackFeedback({
                inputMode: this._cachedSettings?.inputMode ?? 'auto',
                reason,
                showHud: Boolean(this._cachedSettings?.showHud),
            });
            const fallbackFeedback = isExplicitPhysical ? decision.hudFeedback : null;

            if (this._modal?.isOpen) {
                this._hud.setFallbackNotice?.(decision.shouldShowBanner ? decision.bannerText : null);
                this._hud.show(2, {visualVisible: this._cachedSettings.showHud});
                if (fallbackFeedback) {
                    this._lastFeedback = fallbackFeedback;
                    if (this._cachedSettings.showHud)
                        this._hud.updateSnapshot(this._gesture.getSnapshot(), fallbackFeedback);
                    else
                        forwardFeedbackToIsland(fallbackFeedback);
                }
            }

            if (isExplicitPhysical && decision.shouldNotify && !this._physicalFallbackNotified) {
                this._physicalFallbackNotified = true;
                try {
                    Main.notify?.(
                        decision.notificationTitle || this._translator.t('Nomon Touchpad — Gesture Mode Fallback'),
                        decision.notificationBody ||
                            this._translator.t('Physical surface capture is unavailable; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to review udev access.')
                    );
                } catch {
                    // Notification service unavailable
                }
            }
        };

        this._actions = new ActionExecutorService(this._tracker, this._settings, {
            onRequestCloseModal: () => closeSession(),
            onDispatchKeyChord: sequence => this._modal?.dispatchKeyChord?.(sequence),
        });

        const dispatchContext = {
            actions: this._actions,
            getLastFeedback: () => this._lastFeedback,
            setLastFeedback: value => {
                this._lastFeedback = value;
            },
            getLastHoveredZoneKey: () => this._lastHoveredZoneKey,
            setLastHoveredZoneKey: value => {
                this._lastHoveredZoneKey = value;
            },
            isModalOpen: () => Boolean(this._modal?.isOpen),
            isShowHudEnabled: () => Boolean(this._cachedSettings?.showHud),
            onTouchInteraction: () => this._activation.onTouchInteraction(),
            resetIdleTimer: () => this._modal.resetIdleTimer(),
            forwardFeedbackToIsland: feedback => forwardFeedbackToIsland(feedback),
            updateHudSnapshot: (snapshot, feedback) => this._hud.updateSnapshot(snapshot, feedback),
            syncHudActionStates: actionIds => syncHudActionStates(actionIds),
            closeSession: () => closeSession(),
        };

        const dispatchEvents = (events, snapshot, shouldAutoClose = false) => {
            dispatchGestureEvents(events, snapshot, dispatchContext, shouldAutoClose);
        };

        const canProcessLayer2 = () => {
            if (this._layer === 1)
                return false;
            return !shouldDeferLayer2Input({
                inputMode: this._cachedSettings.inputMode,
                awaitingPhysicalStatus: this._awaitingPhysicalStatus,
            });
        };

        this._evdev = new EvdevBridgeService(this._tracker, {
            helperPath,
            onFrame: frame => {
                if (!this._modal.isOpen || this._layer !== 1)
                    return;
                const timedFrame = Number.isFinite(frame?.timeMs) ? frame : {...frame, timeMs: nowMs()};
                const result = this._gesture.processFrame(timedFrame);
                dispatchEvents(result.events, result.snapshot, result.shouldAutoClose);
            },
            onReset: () => {
                this._gesture.reset();
                this._lastHoveredZoneKey = null;
                if (this._cachedSettings.showHud) {
                    this._hud.updateSnapshot(this._gesture.getSnapshot(), null);
                    syncHudStates();
                }
            },
            onStatus: status => {
                clearHandshakeTimer();
                this._awaitingPhysicalStatus = false;
                const nextLayer = status?.layer === 1 ? 1 : 2;
                const probeDecision = this._autoProbeCache.recordStatus(this._cachedSettings.inputMode, status);
                if (probeDecision.shouldTerminateHelper)
                    this._evdev?.terminateHelper();
                if (Number.isFinite(status?.aspectRatio))
                    this._hud.setSurfaceAspectRatio(status.aspectRatio);
                if (nextLayer === 2 && this._cachedSettings?.inputMode !== 'gesture') {
                    handlePhysicalFallback(status?.reason || 'error');
                    if (this._modal.isOpen)
                        syncHudStates();
                    return;
                }
                this._layer = nextLayer;
                this._lastResolvedLayer = nextLayer;
                this._hud?.setFallbackNotice?.(null);
                if (this._modal.isOpen) {
                    this._hud.show(this._layer, {visualVisible: this._cachedSettings.showHud});
                    syncHudStates();
                }
            },
            onError: reason => {
                if (typeof reason === 'string' && reason.trim())
                    handlePhysicalFallback(reason);
                else
                    handlePhysicalFallback('error');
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
            onShiftChanged: held => {
                if (this._shiftActive === held || !this._modal.isOpen)
                    return;
                this._shiftActive = held;
                applyActiveLayout();
            },
            onDigitShortcut: index => {
                const tile = layout.tiles.find(t => t.tileIndex === index);
                if (!tile || !tile.action || tile.action === 'none')
                    return;
                this._activation.onTouchInteraction();
                this._modal.resetIdleTimer();
                const res = this._actions.executeTile(tile.action);
                if (res) {
                    forwardFeedbackToIsland(res);
                    if (this._modal.isOpen) {
                        this._lastFeedback = res;
                        if (this._cachedSettings.showHud) {
                            this._hud.updateSnapshot(this._gesture.getSnapshot(), res);
                            syncHudActionStates([tile.action]);
                        }
                        if (this._cachedSettings.autoCloseOnTile)
                            closeSession();
                    }
                }
            },
            onLayer2Motion: (dx, dy, timeMs) => {
                if (!canProcessLayer2())
                    return;
                const result = this._gesture.processGestureMotion(dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
            onLayer2Click: (pressed, timeMs) => {
                if (!canProcessLayer2())
                    return;
                const result = this._gesture.processGestureClick(pressed, timeMs);
                dispatchEvents(result.events, result.snapshot, result.shouldAutoClose);
            },
            onLayer2Scroll: (dx, dy, timeMs) => {
                if (!canProcessLayer2())
                    return;
                const result = this._gesture.processGestureScroll(dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
            onLayer2Swipe: (phase, fingers, dx, dy, timeMs) => {
                if (!canProcessLayer2())
                    return;
                const result = this._gesture.processGestureSwipe(phase, fingers, dx, dy, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
            onLayer2Pinch: (phase, fingers, scale, timeMs) => {
                if (!canProcessLayer2())
                    return;
                const result = this._gesture.processGesturePinch(phase, fingers, scale, timeMs);
                dispatchEvents(result.events, result.snapshot, false);
            },
        });

        const openSession = triggerInfo => {
            clearHandshakeTimer();
            this._shiftActive = false;
            this._gesture.reset();
            this._lastFeedback = null;

            const inputMode = this._cachedSettings.inputMode;
            const skipAutoHelper = this._autoProbeCache.shouldSkipHelper(inputMode);
            const shouldUseEvdev = inputMode !== 'gesture' && !skipAutoHelper;
            const startupLayer = skipAutoHelper
                ? 2
                : resolveStartupHudLayer({
                    inputMode,
                    lastResolvedLayer: this._lastResolvedLayer,
                });
            this._layer = startupLayer;
            this._awaitingPhysicalStatus = shouldUseEvdev;

            this._hud.setFallbackNotice?.(null);
            this._hud.setLayer(this._layer);
            applyActiveLayout({syncStates: false});
            this._hud.show(this._layer, {visualVisible: this._cachedSettings.showHud});
            if (this._cachedSettings.showHud) {
                this._hud.updateSnapshot(this._gesture.getSnapshot(), null);
                syncHudStates();
            }

            const opened = this._modal.open(this._hud.actor, {
                triggerKeyCode: triggerInfo?.keyCode ?? 0,
                triggerKeyval: triggerInfo?.keyval ?? 0,
                bindingMask: triggerInfo?.mask ?? 0,
            });
            if (!opened) {
                this._awaitingPhysicalStatus = false;
                this._hud.hide();
                this._activation.forceClose();
                return;
            }

            this._actions.refreshAsyncStates(() => {
                if (this._modal?.isOpen)
                    syncHudStates();
            });

            if (shouldUseEvdev) {
                const started = this._evdev.startCapture();
                if (!started) {
                    handlePhysicalFallback('capture-failed');
                    return;
                }
                this._handshakeTimerId = this._tracker.timeout(PHYSICAL_HANDSHAKE_TIMEOUT_MS, () => {
                    this._handshakeTimerId = 0;
                    if (this._awaitingPhysicalStatus && this._modal?.isOpen)
                        handlePhysicalFallback('timeout');
                    return false;
                });
            }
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

        if (global.display && typeof global.display.connect === 'function') {
            this._tracker.connect(global.display, 'notify::focus-window', () => {
                if (!this._modal?.isOpen)
                    return;
                if (this._cachedSettings.appProfiles.length > 0) {
                    const preview = resolveEffectiveProfile({}, {
                        focusedWmClass: getFocusedWindowWmClass(),
                        contextBrowserTopEdge: this._cachedSettings.contextBrowserTopEdge,
                        appProfiles: this._cachedSettings.appProfiles,
                    });
                    const nextProfileId = preview.activeProfile?.id ?? null;
                    if (nextProfileId !== this._activeProfileId ||
                        preview.browserContextActive !== this._browserContextActive)
                        applyActiveLayout();
                    return;
                }
                if (!this._cachedSettings.contextBrowserTopEdge)
                    return;
                const nextBrowserActive = isBrowserWmClass(getFocusedWindowWmClass());
                if (nextBrowserActive !== this._browserContextActive)
                    applyActiveLayout();
            });
        }

        watchSettings(this._tracker, this._settings, LAYOUT_SETTINGS_KEYS, key => {
            syncCachedSetting(key);
            this._autoProbeCache?.reset();
            this._activation.setMode(this._settings.get_string('activation-mode'));
            if (key !== 'show-hud')
                applyActiveLayout();
            if (key === 'input-mode') {
                this._physicalFallbackNotified = false;
                this._hud?.setFallbackNotice?.(null);
                if (this._cachedSettings.inputMode === 'gesture') {
                    clearHandshakeTimer();
                    this._awaitingPhysicalStatus = false;
                    this._layer = 2;
                    this._evdev.terminateHelper();
                }
            }
        });

        this._tracker.addCleanup(() => {
            clearHandshakeTimer();
            this._activation?.forceClose();
            this._activation = null;
            this._gesture = null;
            this._actions = null;
            this._keybinding = null;
            this._modal = null;
            this._evdev = null;
            this._hud = null;
            this._autoProbeCache = null;
            this._cachedSettings = null;
            this._lastFeedback = null;
            this._lastHoveredZoneKey = null;
            this._physicalFallbackNotified = false;
            this._awaitingPhysicalStatus = false;
            this._shiftActive = false;
            this._browserContextActive = false;
            this._activeProfileId = null;
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
