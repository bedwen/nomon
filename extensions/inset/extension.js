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
import {ShellThemeService} from './lib/shared/shellThemeService.js';

import {AutoTileService} from './services/autoTileService.js';
import {DockAutoHideService} from './services/dockAutoHideService.js';
import {EnvironmentSyncService} from './services/environmentSyncService.js';
import {FocusBorderService} from './services/focusBorderService.js';
import {InsetDbusService} from './services/insetDbusService.js';
import {InsetKeybindingService} from './services/insetKeybindingService.js';
import {WindowInsetService} from './services/windowInsetService.js';
import {WindowMotionService} from './services/windowMotionService.js';
import {FocusBorderOverlay} from './ui/focusBorderOverlay.js';
import {SnapPreviewOverlay} from './ui/snapPreviewOverlay.js';
import {SnapZoneOverlay} from './ui/snapZoneOverlay.js';

const FOCUS_BORDER_SETTING_KEYS = [
    'focus-border-enabled',
    'focus-border-auto-tile-only',
    'focus-border-width',
    'focus-border-color',
];

const GAP_SETTING_KEYS = [
    'top-gap',
    'bottom-gap',
    'side-gap',
    'inner-gap',
    'smart-gaps',
    'respect-island-top-gap',
    'island-top-clearance',
    'respect-dock-gap',
    'dock-clearance',
];

export default class NomonInsetExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'inset');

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

        const snapPreviewOverlay = new SnapPreviewOverlay(this._tracker);
        const snapZoneOverlay = new SnapZoneOverlay(this._tracker);
        const focusBorderOverlay = new FocusBorderOverlay(this._tracker);

        const onFocusBorderChange = state => {
            if (state)
                focusBorderOverlay.show(state);
            else
                focusBorderOverlay.hide();
        };

        const focusBorderService = new FocusBorderService(this._tracker, this._settings, {
            onFocusBorderChange,
        });

        const onSnapPreviewChange = (rect, opts) => {
            if (rect)
                snapPreviewOverlay.show(rect, opts);
            else
                snapPreviewOverlay.hide();
        };
        const onZoneOverlayChange = (zones, activeZoneId) => {
            if (Array.isArray(zones) && zones.length > 0)
                snapZoneOverlay.show(zones, activeZoneId);
            else
                snapZoneOverlay.hide();
        };

        windowInsetService = new WindowInsetService(this._tracker, this._settings, {
            getEnvironmentClearances,
            animateWindow,
            onManualTile: metaWindow => autoTileService?.markWindowFloating(metaWindow),
            onSnapPreviewChange,
            onZoneOverlayChange,
        });
        this._windowInsetService = windowInsetService;

        autoTileService = new AutoTileService(this._tracker, this._settings, {
            getEnvironmentClearances,
            animateWindow,
            onUnfloatWindow: metaWindow => windowInsetService?.clearManagedWindow(metaWindow),
            onBspDropPreviewChange: onSnapPreviewChange,
        });

        new InsetKeybindingService(this._tracker, this._settings, {
            onTileAction: slot => windowInsetService.applySlotToFocusedWindow(slot),
            onAutoTileAction: action => autoTileService.handleAction(action),
        });

        let savedProfileSnapshot = null;
        let activeProfileId = null;

        const applySnapshot = snapshot => {
            if (!this._settings || !snapshot)
                return;
            if (typeof snapshot.insetEnabled === 'boolean' &&
                this._settings.get_boolean('inset-enabled') !== snapshot.insetEnabled) {
                this._settings.set_boolean('inset-enabled', snapshot.insetEnabled);
            }
            if (typeof snapshot.autoTile === 'boolean' &&
                this._settings.get_boolean('auto-tile') !== snapshot.autoTile) {
                this._settings.set_boolean('auto-tile', snapshot.autoTile);
            }
            if (typeof snapshot.smartGaps === 'boolean' &&
                this._settings.get_boolean('smart-gaps') !== snapshot.smartGaps) {
                this._settings.set_boolean('smart-gaps', snapshot.smartGaps);
            }
        };

        const insetDbus = new InsetDbusService(this._tracker, {
            getState: () => ({
                activeProfile: activeProfileId,
                previousProfileActive: Boolean(savedProfileSnapshot),
                insetEnabled: Boolean(this._settings?.get_boolean('inset-enabled')),
                autoTile: Boolean(this._settings?.get_boolean('auto-tile')),
                smartGaps: Boolean(this._settings?.get_boolean('smart-gaps')),
            }),
            onApplyProfile: (profileId, profile) => {
                if (!this._settings || !profile)
                    return false;
                if (!savedProfileSnapshot) {
                    savedProfileSnapshot = {
                        insetEnabled: this._settings.get_boolean('inset-enabled'),
                        autoTile: this._settings.get_boolean('auto-tile'),
                        smartGaps: this._settings.get_boolean('smart-gaps'),
                    };
                }
                activeProfileId = profileId;
                applySnapshot(profile);
                return true;
            },
            onRestorePreviousProfile: () => {
                if (!savedProfileSnapshot)
                    return false;
                const snapshot = savedProfileSnapshot;
                savedProfileSnapshot = null;
                activeProfileId = null;
                applySnapshot(snapshot);
                return true;
            },
        });
        this._insetDbus = insetDbus;

        this._tracker.addCleanup(() => {
            if (savedProfileSnapshot && this._settings) {
                const snapshot = savedProfileSnapshot;
                savedProfileSnapshot = null;
                activeProfileId = null;
                try {
                    applySnapshot(snapshot);
                } catch {
                    // Best-effort restore during disable
                }
            }
            this._insetDbus = null;
        });

        watchSettings(
            this._tracker,
            this._settings,
            ['inset-enabled', 'auto-tile', 'smart-gaps'],
            () => insetDbus.emitStateChanged(),
            {immediate: false}
        );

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
                snapPreviewOverlay.hide();
                snapZoneOverlay.hide();
                windowInsetService?.syncTrackingState();
                autoTileService?.syncEnabledState();
                focusBorderService.sync();
            },
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            FOCUS_BORDER_SETTING_KEYS,
            () => {
                focusBorderService.sync();
            },
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['drag-snap-enabled'],
            () => {
                if (!this._settings?.get_boolean('drag-snap-enabled')) {
                    snapPreviewOverlay.hide();
                    snapZoneOverlay.hide();
                }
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
