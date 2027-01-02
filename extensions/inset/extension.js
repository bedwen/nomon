/**
 * extension.js
 *
 * Thin composition root for Nomon Inset.
 * Wires WindowInsetService, InsetKeybindingService, and GSettings observers
 * with deterministic teardown in disable().
 */

import Gio from 'gi://Gio';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSettings} from './lib/shared/settings.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {dispatchOsdFeedback} from './logic/insetGeometry.js';
import {
    findProfileById,
    getAllWorkspaceProfiles,
    getNextCycleProfile,
    parseWorkspaceProfileBindings,
    resolveProfileForWorkspace,
} from './logic/workspaceProfileLogic.js';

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
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        let focusBorderService = null;
        const shellThemeService = new ShellThemeService(this._tracker, 'inset', {
            onThemeChanged: resolvedTheme => {
                focusBorderService?.setThemeState(resolvedTheme);
            },
        });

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
        const snapPreviewOverlay = new SnapPreviewOverlay(this._tracker);
        const snapZoneOverlay = new SnapZoneOverlay(this._tracker);
        const focusBorderOverlay = new FocusBorderOverlay(this._tracker);

        let activeFocusWindowActor = null;

        const onFocusBorderChange = state => {
            if (state) {
                activeFocusWindowActor = state.windowActor ?? null;
                focusBorderOverlay.show(state);
            } else {
                activeFocusWindowActor = null;
                focusBorderOverlay.hide();
            }
        };

        focusBorderService = new FocusBorderService(this._tracker, this._settings, {
            onFocusBorderChange,
            themeState: shellThemeService.currentTheme,
            isWindowTiled: metaWindow => Boolean(
                autoTileService?.isWindowTiled?.(metaWindow) ||
                windowInsetService?.isWindowManaged?.(metaWindow)
            ),
        });

        const motionService = new WindowMotionService(this._tracker, {
            onFlipStart: event => {
                if (!event?.windowActor || event.windowActor !== activeFocusWindowActor)
                    return;
                // Synchronize overlay target geometry immediately before applying
                // the inverse FLIP transform so there is never a 1-frame jump.
                focusBorderService?.sync();
                if (event.windowActor === activeFocusWindowActor)
                    focusBorderOverlay.applyFlipTransform(event);
            },
            onFlipStop: event => {
                if (!event?.windowActor || event.windowActor !== activeFocusWindowActor)
                    return;
                focusBorderOverlay.clearFlipTransform();
            },
        });
        const animateWindow = (metaWindow, fromRect, toRect) =>
            motionService.animateWindow(metaWindow, fromRect, toRect);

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

        const readProfiles = () => {
            try {
                if (!this._settings?.settings_schema || this._settings.settings_schema.has_key('workspace-profiles-json'))
                    return getAllWorkspaceProfiles(this._settings.get_string('workspace-profiles-json'));
            } catch {
                // Fall back to built-ins
            }
            return getAllWorkspaceProfiles('[]');
        };

        const readBindings = () => {
            try {
                if (!this._settings?.settings_schema || this._settings.settings_schema.has_key('workspace-profile-bindings'))
                    return parseWorkspaceProfileBindings(this._settings.get_string('workspace-profile-bindings'));
            } catch {
                // Fall back to empty bindings
            }
            return {};
        };

        let savedProfileSnapshot = null;
        let activeProfileId = null;
        let syncingActiveProfileKey = false;
        let insetDbus = null;

        const writeActiveProfileKey = id => {
            if (!this._settings)
                return;
            if (this._settings.settings_schema && !this._settings.settings_schema.has_key('active-workspace-profile'))
                return;
            const nextVal = typeof id === 'string' ? id : '';
            if (this._settings.get_string('active-workspace-profile') === nextVal)
                return;
            syncingActiveProfileKey = true;
            try {
                this._settings.set_string('active-workspace-profile', nextVal);
            } finally {
                syncingActiveProfileKey = false;
            }
        };

        const showProfileOsd = label => {
            try {
                const osdManager = Main.osdWindowManager;
                if (!osdManager)
                    return;
                dispatchOsdFeedback(osdManager, {
                    monitorIndex: Main.layoutManager?.primaryIndex ?? -1,
                    icon: new Gio.ThemedIcon({name: 'view-grid-symbolic'}),
                    label,
                });
            } catch {
                // OSD unavailable
            }
        };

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

        const applyWorkspaceProfile = (profile, {saveSnapshot = false, notifyOsd = false} = {}) => {
            if (!this._settings || !profile)
                return false;
            if (saveSnapshot && !savedProfileSnapshot) {
                savedProfileSnapshot = {
                    activeProfileId,
                    insetEnabled: this._settings.get_boolean('inset-enabled'),
                    autoTile: this._settings.get_boolean('auto-tile'),
                    smartGaps: this._settings.get_boolean('smart-gaps'),
                };
            }
            activeProfileId = profile.id;
            applySnapshot(profile);
            autoTileService?.applyProfileLayout(profile);
            windowInsetService?.setProfileGapsOverride(profile.gapsOverride ?? null);
            writeActiveProfileKey(profile.id);
            insetDbus?.emitStateChanged();
            if (notifyOsd)
                showProfileOsd(`Profile: ${profile.name || profile.id}`);
            return true;
        };

        const applyProfileForCurrentWorkspace = () => {
            if (savedProfileSnapshot)
                return;
            const wsManager = global.workspace_manager;
            const ws = wsManager?.get_active_workspace?.() ?? null;
            if (!ws)
                return;
            const wsIndex = ws.index?.() ?? -1;
            const profile = resolveProfileForWorkspace(wsIndex, {
                profiles: readProfiles(),
                bindings: readBindings(),
            });
            if (profile && profile.id !== activeProfileId)
                applyWorkspaceProfile(profile);
        };

        new InsetKeybindingService(this._tracker, this._settings, {
            onTileAction: slot => windowInsetService.applySlotToFocusedWindow(slot),
            onAutoTileAction: action => autoTileService.handleAction(action),
            onProfileAction: action => {
                const profiles = readProfiles();
                if (profiles.length === 0)
                    return;
                if (action === 'cycle-profile') {
                    const next = getNextCycleProfile(profiles, activeProfileId);
                    if (next)
                        applyWorkspaceProfile(next, {notifyOsd: true});
                    return;
                }
                const slotMatch = /^apply-profile-(\d+)$/.exec(action);
                if (slotMatch) {
                    const idx = Number(slotMatch[1]) - 1;
                    const target = profiles[idx];
                    if (target)
                        applyWorkspaceProfile(target, {notifyOsd: true});
                }
            },
        });

        insetDbus = new InsetDbusService(this._tracker, {
            getState: () => ({
                activeProfile: activeProfileId,
                previousProfileActive: Boolean(savedProfileSnapshot),
                insetEnabled: Boolean(this._settings?.get_boolean('inset-enabled')),
                autoTile: Boolean(this._settings?.get_boolean('auto-tile')),
                smartGaps: Boolean(this._settings?.get_boolean('smart-gaps')),
            }),
            getProfiles: readProfiles,
            getBindings: readBindings,
            onApplyProfile: (profileId, profile) => {
                const resolved = findProfileById(profileId, readProfiles()) ?? profile;
                return applyWorkspaceProfile(
                    {...resolved, id: profileId},
                    {saveSnapshot: true}
                );
            },
            onRestorePreviousProfile: () => {
                if (!savedProfileSnapshot)
                    return false;
                const snapshot = savedProfileSnapshot;
                savedProfileSnapshot = null;
                activeProfileId = snapshot.activeProfileId ?? null;
                applySnapshot(snapshot);
                const restoredProfile = activeProfileId
                    ? findProfileById(activeProfileId, readProfiles())
                    : null;
                autoTileService?.applyProfileLayout(restoredProfile);
                windowInsetService?.setProfileGapsOverride(restoredProfile?.gapsOverride ?? null);
                writeActiveProfileKey(activeProfileId);
                return true;
            },
        });
        this._insetDbus = insetDbus;

        if (global.workspace_manager && typeof global.workspace_manager.connect === 'function') {
            this._tracker.connect(
                global.workspace_manager,
                'active-workspace-changed',
                () => applyProfileForCurrentWorkspace()
            );
        }

        watchSettings(
            this._tracker,
            this._settings,
            ['workspace-profiles-json', 'workspace-profile-bindings'],
            () => insetDbus.emitStateChanged(),
            {immediate: false}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['active-workspace-profile'],
            () => {
                if (syncingActiveProfileKey)
                    return;
                const requestedId = this._settings?.get_string('active-workspace-profile') ?? '';
                if (!requestedId) {
                    activeProfileId = null;
                    autoTileService?.applyProfileLayout(null);
                    windowInsetService?.setProfileGapsOverride(null);
                    insetDbus.emitStateChanged();
                    return;
                }
                const target = findProfileById(requestedId, readProfiles());
                if (target)
                    applyWorkspaceProfile(target);
            },
            {immediate: false}
        );

        applyProfileForCurrentWorkspace();

        this._tracker.addCleanup(() => {
            if (savedProfileSnapshot && this._settings) {
                const snapshot = savedProfileSnapshot;
                savedProfileSnapshot = null;
                activeProfileId = null;
                try {
                    applySnapshot(snapshot);
                    autoTileService?.applyProfileLayout(null);
                    windowInsetService?.setProfileGapsOverride(null);
                    writeActiveProfileKey('');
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
