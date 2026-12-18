/**
 * extension.js
 *
 * Thin composition root for Nomon Island.
 * Wires isolated services, views, animator, edge trigger, and shell container
 * via dependency injection and guarantees deterministic teardown in disable().
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSetting, watchSettings} from './lib/shared/settings.js';

import {BatteryService} from './services/batteryService.js';
import {ClockService} from './services/clockService.js';
import {FullscreenService} from './services/fullscreenService.js';
import {KeybindingService} from './services/keybindingService.js';
import {MprisService} from './services/mprisService.js';
import {NotificationService} from './services/notificationService.js';
import {PanelController} from './services/panelController.js';
import {ScreenRecordingService} from './services/screenRecordingService.js';
import {ShellMenuService} from './services/shellMenuService.js';
import {SystemStatsService} from './services/systemStatsService.js';
import {TopEdgeBarrier} from './services/topEdgeBarrier.js';
import {VolumeService} from './services/volumeService.js';
import {WorkspaceService} from './services/workspaceService.js';

import {IslandAnimator} from './ui/animator.js';
import {CompactView} from './ui/compactView.js';
import {ExpandedView} from './ui/expandedView.js';
import {IslandShell} from './ui/islandShell.js';
import {MediaCardView} from './ui/mediaCardView.js';
import {NotificationBannerView} from './ui/notificationBannerView.js';
import {NotificationsSectionView} from './ui/notificationsSectionView.js';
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

        const compactView = new CompactView(this._tracker, {
            onStopRecording: () => {
                shell?.cancelHoverTimers();
                recordingService?.stop();
            },
            onWorkspaceClick: () => {
                shell?.cancelHoverTimers();
                toggleOverview();
            },
        });
        const initialWorkspaceStyle = this._settings.get_string('workspace-indicator-style');
        compactView.setWorkspaceIndicatorVisible(this._settings.get_boolean('show-workspace-indicator'));
        compactView.setWorkspaceIndicatorStyle(initialWorkspaceStyle);

        const workspaceSection = new WorkspaceSectionView(this._tracker, {
            onSelectWorkspace: index => workspaceService?.activateWorkspace(index),
        });
        workspaceSection.setIndicatorStyle(initialWorkspaceStyle);

        const quickControlsSection = new QuickControlsSectionView(this._tracker, {
            onVolumeChange: level => volumeService?.setLevel(level),
            onToggleMute: () => volumeService?.toggleMute(),
            onScreenshot: openScreenshot,
        });
        const mediaCardView = new MediaCardView(this._tracker, {
            onPlayPause: () => mprisService?.playPause(),
            onNext: () => mprisService?.next(),
            onPrevious: () => mprisService?.previous(),
            onSelectPlayer: busName => mprisService?.selectPlayer(busName),
            onCyclePlayer: () => mprisService?.cyclePlayer(),
            onRaisePlayer: () => mprisService?.raisePlayer(),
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
        });

        const expandedView = new ExpandedView(this._tracker, {
            sections: [workspaceSection, quickControlsSection, mediaCardView, notificationsSection],
            onToggleOverview: toggleOverview,
            onOpenCalendar: openCalendarTray,
            onOpenQuickSettings: openQuickSettings,
        });

        const edgeBarrier = new TopEdgeBarrier(this._tracker, {
            onTrigger: () => shell?.revealFromEdgeHover(),
        });

        const animator = new IslandAnimator(() => this._settings.get_double('animation-speed'));
        shell = new IslandShell(this._tracker, this._settings, {
            animator,
            compactView,
            expandedView,
            pushBannerView,
            edgeBarrier,
            onVolumeStep: delta => volumeService?.step(delta),
            onWorkspaceStep: delta => workspaceService?.switchRelative(delta),
            onVisibilityChanged: visible => statsService?.setSuspended(!visible),
        });

        workspaceService = new WorkspaceService(this._tracker, workspaceState => {
            const compactChanged = compactView.updateWorkspace(workspaceState);
            const expandedChanged = workspaceSection.updateWorkspace(workspaceState);
            if (compactChanged || expandedChanged)
                shell.relayout(true, 'resize');
        });

        statsService = new SystemStatsService(this._tracker, this._settings, statsState => {
            if (compactView.updateStats(statsState))
                shell.relayout(true, 'resize');
        });

        volumeService = new VolumeService(this._tracker, volumeState => {
            quickControlsSection.updateVolume(volumeState);
        });

        mprisService = new MprisService(this._tracker, mediaState => {
            compactView.updateMedia(mediaState);
            mediaCardView.updateMedia(mediaState);
            const relaidOut = shell.setActivityActive(Boolean(mediaState.hasPlayer && mediaState.playing));
            if (!relaidOut)
                shell.relayout(true, 'resize');
        });

        recordingService = new ScreenRecordingService(this._tracker, recState => {
            const recChanged = compactView.updateRecording(recState);
            const relaidOut = shell.setRecordingActive(recState.recording);
            if (recChanged && !relaidOut)
                shell.relayout(true, 'resize');
        });

        notificationService = new NotificationService(this._tracker, this._settings, {
            onListChanged: notifState => {
                compactView.updateNotifications(notifState);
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

        const fullscreenService = new FullscreenService(this._tracker, this._settings, hidden => {
            shell.setFullscreenHidden(hidden);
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
            () => fullscreenService.sync(),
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
            () => statsService.sync(),
            {immediate: true}
        );

        watchSettings(
            this._tracker,
            this._settings,
            [
                'top-margin',
                'compact-width',
                'compact-height',
                'expanded-width',
                'show-workspace-indicator',
                'workspace-indicator-style',
            ],
            () => {
                const workspaceStyle = this._settings.get_string('workspace-indicator-style');
                compactView.setWorkspaceIndicatorVisible(
                    this._settings.get_boolean('show-workspace-indicator')
                );
                compactView.setWorkspaceIndicatorStyle(workspaceStyle);
                workspaceSection.setIndicatorStyle(workspaceStyle);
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
