/**
 * extension.js
 *
 * Thin composition root for Nomon Island.
 * Wires isolated services, views, animator, edge trigger, and shell container
 * via dependency injection and guarantees deterministic teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {watchSetting, watchSettings} from './lib/shared/settings.js';

import {ArtLoader} from './services/artLoader.js';
import {BatteryService} from './services/batteryService.js';
import {ClockService} from './services/clockService.js';
import {DndService} from './services/dndService.js';
import {FocusExtensionService} from './services/focusExtensionService.js';
import {FullscreenService} from './services/fullscreenService.js';
import {InsetExtensionService} from './services/insetExtensionService.js';
import {KeybindingService} from './services/keybindingService.js';
import {MprisService} from './services/mprisService.js';
import {NightLightService} from './services/nightLightService.js';
import {NotificationService} from './services/notificationService.js';
import {PanelController} from './services/panelController.js';
import {PillSettingsCoordinator} from './services/pillSettingsCoordinator.js';
import {SalahExtensionService} from './services/salahExtensionService.js';
import {ScreenRecordingService} from './services/screenRecordingService.js';
import {ShellMenuService} from './services/shellMenuService.js';
import {SystemStatsService} from './services/systemStatsService.js';
import {TopEdgeBarrier} from './services/topEdgeBarrier.js';
import {UnredirectInhibitor} from './services/unredirectInhibitor.js';
import {VolumeService} from './services/volumeService.js';
import {WorkspaceService} from './services/workspaceService.js';

import {IslandAnimator} from './ui/animator.js';
import {CompactView} from './ui/compactView.js';
import {ExpandedSplitRow, ExpandedView} from './ui/expandedView.js';
import {FocusControlsView} from './ui/focusControlsView.js';
import {InsetControlsView} from './ui/insetControlsView.js';
import {IslandShell} from './ui/islandShell.js';
import {MediaCardView} from './ui/mediaCardView.js';
import {MicroCapsuleView} from './ui/microCapsuleView.js';
import {MiniQuickActionsView} from './ui/miniQuickActionsView.js';
import {NotificationBannerView} from './ui/notificationBannerView.js';
import {NotificationsSectionView} from './ui/notificationsSectionView.js';
import {arePillItemListsEqual} from './logic/pillCustomizationLogic.js';
import {PillEditorView} from './ui/pillEditorView.js';
import {SalahCardView} from './ui/salahCardView.js';
import {QuickControlsSectionView} from './ui/quickControlsSectionView.js';
import {WorkspaceSectionView} from './ui/workspaceSectionView.js';

export default class DynamicIslandExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        const panelController = new PanelController(this._tracker, this._settings);
        let shell = null;
        const shellMenus = new ShellMenuService(this._tracker, this._settings, {
            isPanelHidden: () => panelController.isHidden(),
            onMenuOpenChanged: open => shell?.setMenuOpen(open),
        });

        let mprisService = null;
        let notificationService = null;
        let recordingService = null;
        let volumeService = null;
        let dndService = null;
        let nightLightService = null;
        let insetService = null;
        let focusService = null;
        let salahService = null;
        let statsService = null;
        let workspaceService = null;

        const openCalendarTray = () => {
            shell?.setExpanded(false);
            shellMenus.toggleCalendar(shell?.anchorActor);
        };
        const openQuickSettings = () => {
            shell?.setExpanded(false);
            shellMenus.toggleQuickSettings(shell?.anchorActor);
        };
        const toggleOverview = () => {
            shell?.setExpanded(false);
            shellMenus.toggleOverview();
        };
        const openScreenshot = () => {
            shell?.setExpanded(false);
            shellMenus.openScreenshot();
        };
        const lockScreen = () => {
            shell?.setExpanded(false);
            shellMenus.lockScreen();
        };

        const compactView = new CompactView(this._tracker, {
            onStopRecording: () => {
                shell?.cancelHoverTimers();
                recordingService?.stop();
            },
            onWorkspaceClick: () => {
                shell?.cancelHoverTimers();
                toggleOverview();
            },
            onToggleMute: () => {
                shell?.cancelHoverTimers();
                volumeService?.toggleMute();
            },
            onToggleDnd: () => {
                shell?.cancelHoverTimers();
                dndService?.toggle();
            },
            onOpenQuickSettings: () => {
                shell?.cancelHoverTimers();
                openQuickSettings();
            },
            onScreenshot: () => {
                shell?.cancelHoverTimers();
                openScreenshot();
            },
            onFocusToggle: () => {
                shell?.cancelHoverTimers();
                focusService?.toggle();
            },
        });

        let pillEditorView = null;
        const pillSettings = new PillSettingsCoordinator(this._tracker, this._settings, {
            onChange: ({items, showWorkspaceIndicator}) => {
                compactView.setPillItems(items);
                compactView.setWorkspaceIndicatorVisible(showWorkspaceIndicator);
                if (pillEditorView && !arePillItemListsEqual(pillEditorView.getItems(), items))
                    pillEditorView.setItems(items);
                shell?.relayout(true, 'resize');
            },
        });

        const initialPillItems = pillSettings.getItems();
        const initialWorkspaceStyle = this._settings.get_string('workspace-indicator-style');
        compactView.setPillItems(initialPillItems);
        compactView.setWorkspaceIndicatorVisible(
            pillSettings.isWorkspaceIndicatorVisible(initialPillItems)
        );
        compactView.setWorkspaceIndicatorStyle(initialWorkspaceStyle);

        const workspaceSection = new WorkspaceSectionView(this._tracker, {
            onSelectWorkspace: index => workspaceService?.activateWorkspace(index),
        });

        const miniQuickActionsView = new MiniQuickActionsView(this._tracker, {
            onToggleDnd: () => dndService?.toggle(),
            onToggleNightLight: () => nightLightService?.toggle(),
            onScreenshot: openScreenshot,
            onLockScreen: lockScreen,
        });

        const topActionsRow = new ExpandedSplitRow(
            this._tracker,
            workspaceSection,
            miniQuickActionsView
        );

        const insetControlsView = new InsetControlsView(this._tracker, {
            onToggleInset: () => insetService?.toggle(),
            onToggleAutoTile: () => insetService?.toggleAutoTile(),
        });

        const focusControlsView = new FocusControlsView(this._tracker, {
            onToggleFocus: () => focusService?.toggle(),
            onSkipFocus: () => focusService?.skip(),
            onOpenFocusApp: () => {
                shell?.setExpanded(false);
                focusService?.openApp();
            },
        });

        const salahCardView = new SalahCardView(this._tracker, {
            onOpenPreferences: () => {
                shell?.setExpanded(false);
                salahService?.openPreferences();
            },
        });

        const quickControlsSection = new QuickControlsSectionView(this._tracker, {
            onVolumeChange: level => volumeService?.setLevel(level),
            onToggleMute: () => volumeService?.toggleMute(),
        });
        const artLoader = new ArtLoader(this._tracker);
        const mediaCardView = new MediaCardView(this._tracker, {
            onPlayPause: () => mprisService?.playPause(),
            onNext: () => mprisService?.next(),
            onPrevious: () => mprisService?.previous(),
            onSelectPlayer: busName => mprisService?.selectPlayer(busName),
            onCyclePlayer: () => mprisService?.cyclePlayer(),
            onRaisePlayer: () => {
                shell?.setExpanded(false);
                mprisService?.raisePlayer();
            },
            artLoader,
        });
        const activateNotification = item => {
            shell?.setExpanded(false);
            if (!notificationService?.activate(item))
                openCalendarTray();
        };

        const notificationsSection = new NotificationsSectionView(this._tracker, {
            onClearAll: () => notificationService?.clearAll(),
            onOpenNotifications: openCalendarTray,
            onActivateNotification: activateNotification,
            onDismissNotification: item => notificationService?.dismiss(item),
        });
        const pushBannerView = new NotificationBannerView(this._tracker, {
            onClick: item => activateNotification(item),
            onDismiss: () => shell?.dismissPushNotification?.(),
        });

        pillEditorView = new PillEditorView(this._tracker, {
            onChangeItems: nextItems => {
                pillSettings.setItems(nextItems);
            },
            onResetItems: () => {
                pillSettings.resetItems();
            },
        });
        pillEditorView.setItems(initialPillItems);

        const expandedView = new ExpandedView(this._tracker, {
            sections: [topActionsRow, insetControlsView, focusControlsView, salahCardView, quickControlsSection, mediaCardView, notificationsSection],
            editorSection: pillEditorView,
            onToggleOverview: toggleOverview,
            onOpenCalendar: openCalendarTray,
            onToggleEditMode: () => shell?.toggleEditMode(),
            onOpenQuickSettings: openQuickSettings,
        });

        const edgeBarrier = new TopEdgeBarrier(this._tracker, {
            onTrigger: () => shell?.revealFromEdgeHover(),
        });
        const unredirectInhibitor = new UnredirectInhibitor(this._tracker, {
            getCompositor: () => global.compositor,
            isDisposed: isObjectDisposed,
        });

        const microCapsuleView = new MicroCapsuleView(this._tracker);

        const animator = new IslandAnimator(() => this._settings.get_double('animation-speed'));
        shell = new IslandShell(this._tracker, this._settings, {
            animator,
            compactView,
            microCapsuleView,
            expandedView,
            pushBannerView,
            edgeBarrier,
            unredirectInhibitor,
            onVolumeStep: delta => volumeService?.step(delta),
            onWorkspaceStep: delta => workspaceService?.switchRelative(delta),
            onVisibilityChanged: visible => statsService?.setSuspended(!visible),
            onCompactStatsVisibilityChanged: visible => statsService?.setVisible?.(visible),
            onGeometryChanged: rect => focusService?.reportHostAnchor(rect),
        });

        workspaceService = new WorkspaceService(this._tracker, workspaceState => {
            const compactChanged = compactView.updateWorkspace(workspaceState);
            const microChanged = microCapsuleView.updateWorkspace(workspaceState);
            const expandedChanged = workspaceSection.updateWorkspace(workspaceState);
            if (compactChanged || microChanged || expandedChanged)
                shell.relayout(true, 'resize');
        });

        statsService = new SystemStatsService(this._tracker, this._settings, statsState => {
            if (compactView.updateStats(statsState))
                shell.relayout(true, 'resize');
        });

        volumeService = new VolumeService(this._tracker, volumeState => {
            quickControlsSection.updateVolume(volumeState);
            if (compactView.updateVolume(volumeState))
                shell.relayout(true, 'resize');
        });

        dndService = new DndService(this._tracker, dndState => {
            miniQuickActionsView.updateDnd(dndState);
            if (compactView.updateDnd(dndState))
                shell.relayout(true, 'resize');
        });

        nightLightService = new NightLightService(this._tracker, nightLightState => {
            miniQuickActionsView.updateNightLight(nightLightState);
        });

        insetService = new InsetExtensionService(this._tracker, insetState => {
            const visibilityChanged = insetControlsView.updateState(insetState);
            shell.setInsetActive(Boolean(insetState.installed && insetState.enabled));
            if (visibilityChanged)
                shell.relayout(true, 'resize');
        });

        focusService = new FocusExtensionService(this._tracker, focusState => {
            const cardChanged = focusControlsView.updateState(focusState);
            const pillChanged = compactView.updateFocus(focusState);
            if (focusState.available)
                focusService.reportHostAnchor(shell.getHostAnchor());
            if (cardChanged || pillChanged)
                shell.relayout(true, 'resize');
        });

        salahService = new SalahExtensionService(this._tracker, salahState => {
            if (salahCardView.updateState(salahState))
                shell.relayout(true, 'resize');
        });

        mprisService = new MprisService(this._tracker, mediaState => {
            compactView.updateMedia(mediaState);
            microCapsuleView.updateMedia(mediaState);
            mediaCardView.updateMedia(mediaState);
            const relaidOut = shell.setActivityActive(Boolean(mediaState.hasPlayer && mediaState.playing));
            if (!relaidOut)
                shell.relayout(true, 'resize');
        });

        recordingService = new ScreenRecordingService(this._tracker, recState => {
            const recChanged = compactView.updateRecording(recState);
            const microChanged = microCapsuleView.updateRecording(recState);
            const relaidOut = shell.setRecordingActive(recState.recording);
            if ((recChanged || microChanged) && !relaidOut)
                shell.relayout(true, 'resize');
        });

        notificationService = new NotificationService(this._tracker, this._settings, {
            onListChanged: notifState => {
                compactView.updateNotifications(notifState);
                microCapsuleView.updateNotifications(notifState);
                notificationsSection.updateNotifications(notifState);
                shell.relayout(true, 'resize');
            },
            onPush: item => {
                shell.showPushNotification(item);
            },
        });

        new BatteryService(this._tracker, batteryState => {
            if (compactView.updateBattery(batteryState))
                shell.relayout(true, 'resize');
        });

        new ClockService(this._tracker, clockState => {
            const compactChanged = compactView.updateClock(clockState);
            expandedView.updateClock(clockState);
            if (compactChanged)
                shell.relayout(true, 'resize');
        });

        const fullscreenService = new FullscreenService(this._tracker, this._settings, state => {
            shell.setFullscreenState(state);
        });

        new KeybindingService(this._tracker, this._settings, {
            onToggle: () => shell.toggleFromShortcut(),
        });

        this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            shell.relayout(false);
        });
        this._tracker.connect(Main.overview, 'showing', () => {
            shell.setOverviewActive(true);
        });
        this._tracker.connect(Main.overview, 'hiding', () => {
            shell.setOverviewActive(false);
        });

        watchSettings(
            this._tracker,
            this._settings,
            ['hide-top-panel', 'show-panel-in-overview'],
            () => panelController.sync(),
            {immediate: true}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['hide-in-fullscreen', 'fullscreen-hover-reveal'],
            changedKey => {
                if (changedKey === 'fullscreen-hover-reveal')
                    shell.syncFullscreenHoverReveal();
                else
                    fullscreenService.sync();
            },
            {immediate: true}
        );

        watchSetting(
            this._tracker,
            this._settings,
            'theme-shell-menus',
            () => shellMenus.syncMenuTheme(),
            {immediate: true}
        );

        watchSettings(
            this._tracker,
            this._settings,
            ['show-system-stats', 'stats-show-temperature', 'stats-update-interval'],
            changedKey => {
                if (changedKey === 'show-system-stats') {
                    // SystemStatsService owns changed::show-system-stats -> sync() directly,
                    // and PillSettingsCoordinator owns show-system-stats <-> pill-items sync.
                    return;
                }
                statsService.sync();
            },
            {immediate: true}
        );

        watchSettings(
            this._tracker,
            this._settings,
            [
                'top-hugging-mode',
                'micro-pill-mode',
                'top-margin',
                'compact-width',
                'compact-height',
                'expanded-width',
                'workspace-indicator-style',
            ],
            changedKey => {
                const workspaceStyle = this._settings.get_string('workspace-indicator-style');
                compactView.setWorkspaceIndicatorStyle(workspaceStyle);
                if (changedKey === 'micro-pill-mode')
                    shell.syncMicroPillMode();
                else
                    shell.relayout(true, 'resize');
            },
            {immediate: false}
        );
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
