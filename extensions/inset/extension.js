/**
 * extension.js
 *
 * Thin composition root for Nomon Inset.
 * Wires WindowInsetService, InsetKeybindingService, and GSettings observers
 * with deterministic teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSettings} from './lib/shared/settings.js';

import {AutoTileService} from './services/autoTileService.js';
import {DockAutoHideService} from './services/dockAutoHideService.js';
import {EnvironmentSyncService} from './services/environmentSyncService.js';
import {InsetKeybindingService} from './services/insetKeybindingService.js';
import {WindowInsetService} from './services/windowInsetService.js';
import {WindowMotionService} from './services/windowMotionService.js';

const GAP_SETTING_KEYS = [
    'top-gap',
    'bottom-gap',
    'side-gap',
    'inner-gap',
    'respect-island-top-gap',
    'island-top-clearance',
    'respect-dock-gap',
    'dock-clearance',
];

export default class NomonInsetExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        let windowInsetService = null;
        let autoTileService = null;

        const onLayoutChanged = () => {
            if (autoTileService?.isEnabled())
                autoTileService.scheduleRelayout();
            else
                windowInsetService?.reapplyManagedWindows();
        };

        const environmentSync = new EnvironmentSyncService(this._tracker, this._settings, {
            onEnvironmentChanged: onLayoutChanged,
        });

        new DockAutoHideService(this._tracker, this._settings, {
            getSessionMode: () => ({
                sessionMode: Main.sessionMode?.currentMode ?? 'user',
                isLocked: Boolean(Main.sessionMode?.isLocked),
            }),
        });

        const getEnvironmentClearances = () => environmentSync.getDetectedClearances();
        const motionService = new WindowMotionService(this._tracker);
        const animateWindow = (metaWindow, fromRect, toRect) =>
            motionService.animateWindow(metaWindow, fromRect, toRect);

        windowInsetService = new WindowInsetService(this._tracker, this._settings, {
            getEnvironmentClearances,
            animateWindow,
            onManualTile: metaWindow => autoTileService?.markWindowFloating(metaWindow),
        });
        this._windowInsetService = windowInsetService;

        autoTileService = new AutoTileService(this._tracker, this._settings, {
            getEnvironmentClearances,
            animateWindow,
            onUnfloatWindow: metaWindow => windowInsetService?.clearManagedWindow(metaWindow),
        });

        new InsetKeybindingService(this._tracker, this._settings, {
            onTileAction: slot => windowInsetService.applySlotToFocusedWindow(slot),
            onAutoTileAction: action => autoTileService.handleAction(action),
        });

        watchSettings(
            this._tracker,
            this._settings,
            GAP_SETTING_KEYS,
            onLayoutChanged,
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['auto-tile'],
            () => {
                windowInsetService?.syncTrackingState();
                autoTileService?.syncEnabledState();
            },
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['inset-enabled'],
            () => {
                windowInsetService?.syncTrackingState();
                onLayoutChanged();
            },
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['auto-pad-maximize'],
            () => {
                windowInsetService?.syncTrackingState();
            },
            {immediate: false}
        );
    }

    applyTileSlot(slot) {
        return Boolean(this._windowInsetService?.applySlotToFocusedWindow?.(slot));
    }

    disable() {
        this._windowInsetService = null;
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
