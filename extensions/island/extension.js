/**
 * extension.js
 *
 * Thin composition root for Nomon Island.
 * Wires isolated services, views, companion registry, animator, edge trigger,
 * and shell container via dependency injection and guarantees deterministic
 * teardown in disable().
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {watchSetting, watchSettings} from './lib/shared/settings.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';

import {sanitizeExpandedSections} from './logic/expandedSectionsLogic.js';
import {arePillItemListsEqual} from './logic/pillCustomizationLogic.js';
import {formatShelfActionStatus} from './logic/shelfDropLogic.js';

import {ArtLoader} from './services/artLoader.js';
import {BatteryService} from './services/batteryService.js';
import {BluetoothService} from './services/bluetoothService.js';
import {BrightnessService} from './services/brightnessService.js';
import {ClockService} from './services/clockService.js';
import {CompanionRegistry, createCompanionDescriptors} from './services/companionRegistry.js';
import {DndService} from './services/dndService.js';
import {DndTransferService} from './services/dndTransferService.js';
import {FocusExtensionService} from './services/focusExtensionService.js';
import {FullscreenService} from './services/fullscreenService.js';
import {InhibitService} from './services/inhibitService.js';
import {InsetExtensionService} from './services/insetExtensionService.js';
import {IslandDbusService} from './services/islandDbusService.js';
import {KeybindingService} from './services/keybindingService.js';
import {MprisService} from './services/mprisService.js';
import {NightLightService} from './services/nightLightService.js';
import {NotificationService} from './services/notificationService.js';
import {OsdInterceptorService} from './services/osdInterceptorService.js';
import {PanelController} from './services/panelController.js';
import {PillSettingsCoordinator} from './services/pillSettingsCoordinator.js';
import {PowerProfileService} from './services/powerProfileService.js';
import {SalahExtensionService} from './services/salahExtensionService.js';
import {ScreenRecordingService} from './services/screenRecordingService.js';
import {ShelfExtensionService} from './services/shelfExtensionService.js';
import {ShelfThumbnailService} from './services/shelfThumbnailService.js';
import {ShellMenuService} from './services/shellMenuService.js';
import {SystemStatsService} from './services/systemStatsService.js';
import {ThemeService} from './services/themeService.js';
import {TopEdgeBarrier} from './services/topEdgeBarrier.js';
import {UnredirectInhibitor} from './services/unredirectInhibitor.js';
import {VolumeService} from './services/volumeService.js';
import {WifiService} from './services/wifiService.js';
import {WorkspaceService} from './services/workspaceService.js';

import {IslandAnimator} from './ui/animator.js';
import {CompactView} from './ui/compactView.js';
import {ExpandedUnifiedBar, ExpandedView} from './ui/expandedView.js';
import {FocusControlsView} from './ui/focusControlsView.js';
import {InsetControlsView} from './ui/insetControlsView.js';
import {IslandShell} from './ui/islandShell.js';
import {MediaCardView} from './ui/mediaCardView.js';
import {MicroCapsuleView} from './ui/microCapsuleView.js';
import {MiniQuickActionsView} from './ui/miniQuickActionsView.js';
import {NotificationBannerView} from './ui/notificationBannerView.js';
import {NotificationsSectionView} from './ui/notificationsSectionView.js';
import {OsdDropletView} from './ui/osdDropletView.js';
import {PillEditorView} from './ui/pillEditorView.js';
import {QuickControlsSectionView} from './ui/quickControlsSectionView.js';
import {SalahCardView} from './ui/salahCardView.js';
import {ShelfDropOverlay} from './ui/shelfDropOverlay.js';
import {ShelfSectionView} from './ui/shelfSectionView.js';
import {HoverTooltipController} from './ui/tooltipController.js';
import {WorkspaceSectionView} from './ui/workspaceSectionView.js';

export default class DynamicIslandExtension extends Extension {
    enable() {
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        const panelController = new PanelController(this._tracker, this._settings);
        let shell = null;
        const shellMenus = new ShellMenuService(this._tracker, this._settings, {
            onMenuOpenChanged: open => shell?.setMenuOpen(open),
            getAnchorActor: () => shell?.anchorActor ?? null,
        });

        let mprisService = null;
        let notificationService = null;
        let recordingService = null;
        let volumeService = null;
        let bluetoothService = null;
        let wifiService = null;
        let powerProfileService = null;
        let brightnessService = null;
        let dndService = null;
        let nightLightService = null;
        let inhibitService = null;
        let statsService = null;
        let workspaceService = null;
        let companions = null;
        let shelfDropOverlay = null;
        let osdDropletView = null;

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

        const animator = new IslandAnimator(() => this._settings.get_double('animation-speed'));
        const tooltip = new HoverTooltipController(this._tracker, {
            getDuration: baseMs => animator.duration(baseMs),
        });

        let quickControlsSection = null;
        const compactView = new CompactView(this._tracker, {
            tooltip,
            bluetoothIconPath: GLib.build_filenamev([
                this.path,
                'icons',
                'nomon-bluetooth-symbolic.svg',
            ]),
            bluetoothMutedIconPath: GLib.build_filenamev([
                this.path,
                'icons',
                'nomon-bluetooth-muted-symbolic.svg',
            ]),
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
            onWifiClick: () => {
                shell?.cancelHoverTimers();
                shell?.setExpanded(true);
                quickControlsSection?.openWifiDrawer({notify: true});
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
                companions?.getService('focus')?.toggle();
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
        compactView.setMediaAccentColor(this._settings.get_string('media-ambient-color'));

        const workspaceSection = new WorkspaceSectionView(this._tracker, {
            onSelectWorkspace: index => workspaceService?.activateWorkspace(index),
        });

        const miniQuickActionsView = new MiniQuickActionsView(this._tracker, {
            tooltip,
            onToggleDnd: () => dndService?.toggle(),
            onToggleNightLight: () => nightLightService?.toggle(),
            onToggleKeepAwake: () => inhibitService?.toggle(),
            onScreenshot: openScreenshot,
            onLockScreen: lockScreen,
        });

        const shelfThumbnailService = new ShelfThumbnailService(this._tracker);

        let topActionsRow = null;
        companions = new CompanionRegistry(this._tracker, createCompanionDescriptors({
            InsetServiceClass: InsetExtensionService,
            FocusServiceClass: FocusExtensionService,
            SalahServiceClass: SalahExtensionService,
            ShelfServiceClass: ShelfExtensionService,
            createInsetView: (scope, {getService}) => new InsetControlsView(scope, {
                tooltip,
                onToggleInset: () => getService()?.toggle(),
                onToggleAutoTile: () => getService()?.toggleAutoTile(),
            }),
            createFocusView: (scope, {getService}) => new FocusControlsView(scope, {
                onToggleFocus: () => getService()?.toggle(),
                onSkipFocus: () => getService()?.skip(),
                onExtendFocus: deltaSec => getService()?.extend(deltaSec),
                onOpenFocusApp: () => {
                    shell?.setExpanded(false);
                    getService()?.openApp();
                },
            }),
            createSalahView: (scope, {getService}) => new SalahCardView(scope, {
                onOpenPreferences: () => {
                    shell?.setExpanded(false);
                    getService()?.openPreferences();
                },
            }),
            createShelfView: (scope, {getService}) => new ShelfSectionView(scope, {
                tooltip,
                thumbnailService: shelfThumbnailService,
                getDuration: baseMs => animator.duration(baseMs),
                onActivateItem: (id, item) => {
                    const itemKind = item?.kind ?? item?.type;
                    const isFile = itemKind === 'file';
                    if (isFile && !item.missing)
                        shell?.setExpanded(false);
                    const svc = getService();
                    if (!svc?.activateItem)
                        return;
                    Promise.resolve(svc.activateItem(id)).then(ok => {
                        if (ok && !isFile && !item?.missing)
                            companions?.getView('shelf')?.showCopiedFeedback?.(id);
                    }).catch(() => {});
                },
                onRemoveItem: id => getService()?.removeItem(id),
                onTogglePin: id => getService()?.togglePin(id),
                onMoveItem: (id, slotIndex) => getService()?.moveItem(id, slotIndex),
                onClear: () => getService()?.clear(),
                onSendToFile: () => {
                    const svc = getService();
                    if (!svc?.sendAllToFile)
                        return;
                    svc.sendAllToFile().then(result => {
                        const status = formatShelfActionStatus('sendToFile', result);
                        if (result?.ok) {
                            if (result.skippedCount > 0 && status)
                                companions?.getView('shelf')?.showStatus?.(status);
                            else
                                shell?.setExpanded(false);
                        } else if (status) {
                            companions?.getView('shelf')?.showStatus?.(status);
                        }
                    }).catch(() => {
                        const status = formatShelfActionStatus('sendToFile', {ok: false, reason: 'error'});
                        if (status)
                            companions?.getView('shelf')?.showStatus?.(status);
                    });
                },
                onCopyAll: () => {
                    const svc = getService();
                    if (!svc?.copyAll)
                        return;
                    svc.copyAll().then(result => {
                        const status = formatShelfActionStatus('copyAll', result);
                        if (status)
                            companions?.getView('shelf')?.showStatus?.(status);
                    }).catch(() => {
                        const status = formatShelfActionStatus('copyAll', {ok: false, reason: 'error'});
                        if (status)
                            companions?.getView('shelf')?.showStatus?.(status);
                    });
                },
                onAddFromClipboard: (slotIndex = -1) => {
                    const svc = getService();
                    if (!svc?.addFromClipboard)
                        return;
                    svc.addFromClipboard(slotIndex).then(result => {
                        const status = formatShelfActionStatus('addFromClipboard', result);
                        if (status)
                            companions?.getView('shelf')?.showStatus?.(status);
                    }).catch(() => {
                        const status = formatShelfActionStatus('addFromClipboard', {ok: false, reason: 'error'});
                        if (status)
                            companions?.getView('shelf')?.showStatus?.(status);
                    });
                },
                onStatusVisibilityChanged: () => shell?.relayout(true, 'resize'),
                onRefreshStatus: () => getService()?.refreshFileStatus(),
                onDropFileUri: (uri, slotIndex) => getService()?.addFileUri(uri, slotIndex),
                onDropText: (text, slotIndex) => getService()?.addText(text, slotIndex),
                onDropImageBase64: (mimeType, base64, label, slotIndex) =>
                    getService()?.addImageBase64(mimeType, base64, label, slotIndex),
            }),
            onInsetState: insetState => {
                shell?.setInsetActive(Boolean(insetState.installed && insetState.enabled));
                return topActionsRow?.syncVisibility?.() ?? false;
            },
            onFocusState: (focusState, {service}) => {
                const pillChanged = compactView.updateFocus(focusState);
                if (focusState.available)
                    service?.reportHostAnchor(shell?.getHostAnchor());
                return pillChanged;
            },
            onShelfState: shelfState => {
                if (shelfState?.available)
                    shelfThumbnailService.syncItems(shelfState.items);
                else
                    shelfThumbnailService.clear();
                shelfDropOverlay?.updateShelfState(shelfState);
                return false;
            },
        }));
        companions.initViews();
        const insetView = companions.getView('inset');
        const shelfView = companions.getView('shelf');
        const upperCompanionViews = companions.getViews().filter(v => v !== shelfView && v !== insetView);
        topActionsRow = insetView
            ? new ExpandedUnifiedBar(this._tracker, workspaceSection, insetView)
            : workspaceSection;

        quickControlsSection = new QuickControlsSectionView(this._tracker, {
            onVolumeChange: level => volumeService?.setLevel(level),
            onToggleMute: () => volumeService?.toggleMute(),
            onToggleMicMute: () => volumeService?.toggleMicMute(),
            onBrightnessChange: level => brightnessService?.setLevel(level),
            onToggleNightLight: () => nightLightService?.toggle(),
            onSelectOutput: deviceId => volumeService?.setOutputDevice(deviceId),
            onOutputDrawerChanged: () => shell?.relayout(true, 'resize'),
            onSelectInput: deviceId => volumeService?.setInputDevice(deviceId),
            onInputDrawerChanged: () => shell?.relayout(true, 'resize'),
            onSetAppVolume: (streamId, level) => volumeService?.setAppStreamLevel(streamId, level),
            onToggleAppMute: streamId => volumeService?.toggleAppStreamMute(streamId),
            onAppMixerDrawerChanged: () => shell?.relayout(true, 'resize'),
            showAppVolumeMixer: this._settings.get_boolean('show-app-volume-mixer'),
            onToggleBluetoothPower: powered => bluetoothService?.setPowered(powered),
            onToggleBluetoothDevice: (path, connect) => (
                connect
                    ? bluetoothService?.connectDevice(path)
                    : bluetoothService?.disconnectDevice(path)
            ),
            onBluetoothDrawerChanged: () => shell?.relayout(true, 'resize'),
            onToggleWifiPower: enabled => wifiService?.setEnabled(enabled),
            onRefreshWifi: () => wifiService?.requestScan(),
            onSelectWifiNetwork: (connectionPath, apPath) =>
                wifiService?.activateSavedConnection(connectionPath, apPath),
            onDisconnectWifi: () => wifiService?.disconnectActive(),
            onOpenWifiSettings: () => {
                shell?.setExpanded(false);
                wifiService?.openWifiSettings();
            },
            onWifiDrawerChanged: () => shell?.relayout(true, 'resize'),
            onSelectPowerProfile: profile => powerProfileService?.setProfile(profile),
            onPowerProfileDrawerChanged: () => shell?.relayout(true, 'resize'),
        });
        const initialFetchRemoteArt = this._settings.get_boolean('fetch-remote-art');
        const artLoader = new ArtLoader(this._tracker, {
            allowRemote: initialFetchRemoteArt,
        });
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
            onSeek: positionUs => mprisService?.seekTo(positionUs),
            artLoader,
            allowRemoteArt: initialFetchRemoteArt,
        });
        const activateNotification = item => {
            shell?.setExpanded(false);
            if (!notificationService?.activate(item))
                openCalendarTray();
        };

        const notificationsSection = new NotificationsSectionView(this._tracker, {
            tooltip,
            translator: this._translator,
            onClearAll: () => {
                shell?.clearPushQueue?.();
                notificationService?.clearAll();
            },
            onOpenNotifications: openCalendarTray,
            onActivateNotification: activateNotification,
            onDismissNotification: item => {
                notificationService?.dismiss(item);
            },
            onDismissGroup: groupItems => {
                notificationService?.dismissGroup(groupItems);
            },
            onActionNotification: (item, action) => {
                if (item && action)
                    notificationService?.invokeAction(item, action);
            },
            onLayoutChanged: () => shell?.relayout(true, 'resize'),
        });
        const pushBannerView = new NotificationBannerView(this._tracker, {
            onClick: item => activateNotification(item),
            onDismiss: item => {
                if (item)
                    notificationService?.dismiss(item);
                shell?.dismissPushNotification?.();
            },
            onAction: (item, action) => {
                if (item && action)
                    notificationService?.invokeAction(item, action);
                shell?.dismissPushNotification?.();
            },
        });

        pillEditorView = new PillEditorView(this._tracker, {
            tooltip,
            onChangeItems: nextItems => {
                pillSettings.setItems(nextItems);
            },
            onResetItems: () => {
                pillSettings.resetItems();
            },
        });
        pillEditorView.setItems(initialPillItems);

        const applyExpandedSections = () => {
            const enabledSet = new Set(
                sanitizeExpandedSections(this._settings.get_strv('expanded-sections'))
            );
            const wsChanged = workspaceSection.setSectionEnabled(enabledSet.has('workspaces'));
            const quickChanged = miniQuickActionsView.setSectionEnabled(enabledSet.has('quick-actions'));
            const volChanged = quickControlsSection.setControlsEnabled({
                volume: enabledSet.has('volume'),
                brightness: enabledSet.has('brightness'),
            });
            const compChanged = companions.applyExpandedSections(enabledSet);
            const rowChanged = topActionsRow.syncVisibility?.() ?? false;
            return wsChanged || quickChanged || rowChanged || volChanged || compChanged;
        };
        applyExpandedSections();

        const expandedView = new ExpandedView(this._tracker, {
            sections: [
                topActionsRow,
                miniQuickActionsView,
                ...upperCompanionViews,
                quickControlsSection,
                mediaCardView,
                notificationsSection,
                ...(shelfView ? [shelfView] : []),
            ],
            headerExtraButtons: quickControlsSection.getHeaderActionButtons(),
            editorSection: pillEditorView,
            tooltip,
            animator,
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

        shell = new IslandShell(this._tracker, this._settings, {
            animator,
            compactView,
            microCapsuleView,
            expandedView,
            pushBannerView,
            edgeBarrier,
            unredirectInhibitor,
            tooltip,
            onVolumeStep: delta => {
                const state = volumeService?.step(delta);
                if (state && compactView.showVolumeFeedback(state, {
                    onHide: () => shell?.relayout(true, 'resize'),
                }))
                    shell?.relayout(true, 'resize');
            },
            onWorkspaceStep: delta => workspaceService?.switchRelative(delta),
            onVisibilityChanged: visible => {
                if (!visible)
                    statsService?.setSuspended(true);
                else
                    statsService?.setVisible?.(shell?.isCompactStatsVisible?.() ?? true);
            },
            onExpandedVisibilityChanged: visible => {
                mprisService?.setExpanded?.(visible);
                if (!visible) {
                    quickControlsSection.collapseOutputDrawer({notify: false});
                    quickControlsSection.collapseInputDrawer({notify: false});
                    quickControlsSection.collapseAppMixerDrawer({notify: false});
                    quickControlsSection.collapseBluetoothDrawer({notify: false});
                    quickControlsSection.collapseWifiDrawer({notify: false});
                    quickControlsSection.collapsePowerProfileDrawer({notify: false});
                }
            },
            isInteractionActive: () => mediaCardView.isSeeking(),
            onCompactStatsVisibilityChanged: visible => statsService?.setVisible?.(visible),
            onGeometryChanged: rect => {
                companions?.getService('focus')?.reportHostAnchor(rect);
                shelfDropOverlay?.syncAnchor();
                osdDropletView?.syncAnchor(rect, {
                    hideIfExpanded: shell?.mode === 'expanded' || Boolean(shell?.hiddenForFullscreen),
                });
            },
        });

        const dndTransferService = new DndTransferService(this._tracker, {
            selectionType: Meta.SelectionType?.SELECTION_DND,
        });

        shelfDropOverlay = new ShelfDropOverlay(this._tracker, {
            getAnchorRect: () => shell?.getHostAnchor(),
            getMonitorRect: () => Main.layoutManager?.primaryMonitor ?? null,
            getRestingState: () => ({
                isMicroCapsule: Boolean(shell?.isMicroCapsule),
                isExpanded: shell?.mode === 'expanded',
                editMode: Boolean(shell?.editMode),
                hiddenForFullscreen: Boolean(shell?.hiddenForFullscreen),
                inOverview: Boolean(Main.overview?.visible),
            }),
            onDragActiveChanged: (active, result) => shell?.setShelfDragActive(active, {
                restoreMicroCapsule: Boolean(result?.restoreMicroCapsule),
            }),
            onActivateItem: (id, item) => {
                if (item && (item.kind === 'file' || item.type === 'file') && !item.missing)
                    shell?.setExpanded(false);
                companions?.getService('shelf')?.activateItem(id);
            },
            expandedTarget: shelfView ? {
                getDropRect: () => shelfView.getDropRect?.() ?? null,
                resolveSlotAtX: x => shelfView.resolveSlotAtX?.(x) ?? -1,
                setHoveredSlot: idx => shelfView.setHoveredDropSlot?.(idx),
            } : null,
            thumbnailService: shelfThumbnailService,
            onMoveItem: (id, slotIndex) => companions?.getService('shelf')?.moveItem(id, slotIndex),
            onDropFileUri: (uri, slotIndex) => companions?.getService('shelf')?.addFileUri(uri, slotIndex),
            onDropText: (text, slotIndex) => companions?.getService('shelf')?.addText(text, slotIndex),
            onDropImageBase64: (mimeType, base64, label, slotIndex) =>
                companions?.getService('shelf')?.addImageBase64(mimeType, base64, label, slotIndex),
            readSelectionDndPayload: (slotIndex, callbacks) =>
                dndTransferService.readSelectionDndPayload(slotIndex, callbacks),
            prefetchSelectionDndPayload: callbacks =>
                dndTransferService.prefetchSelectionDndPayload(callbacks),
            cancelActiveTransfer: () => dndTransferService.cancelActiveTransfer(),
            getDuration: baseMs => animator.duration(baseMs),
        });

        osdDropletView = new OsdDropletView(this._tracker, {
            getAnchorRect: () => shell?.getHostAnchor(),
        });

        new OsdInterceptorService(this._tracker, {
            getIslandState: () => ({
                visible: Boolean(shell?.anchorActor?.visible),
                mode: shell?.mode ?? 'compact',
                hiddenForFullscreen: Boolean(shell?.hiddenForFullscreen),
            }),
            onOsd: payload => osdDropletView?.show(payload),
        });

        const applyIslandTheme = themeState => {
            shell.setThemeState(themeState);
            compactView.setThemeState(themeState);
            tooltip.setThemeState(themeState);
            shelfView?.setThemeState?.(themeState);
            shelfDropOverlay.setThemeState(themeState);
            osdDropletView.setThemeState(themeState);
        };

        let activeShellTheme = null;
        new ThemeService(this._tracker, themeState => {
            if (activeShellTheme) {
                applyIslandTheme({
                    isLight: !activeShellTheme.dark,
                    isHighContrast: Boolean(activeShellTheme.highContrast),
                });
                return;
            }
            applyIslandTheme(themeState);
        }, {
            stSettings: St.Settings?.get?.() ?? null,
            preferLightEnum: St.SystemColorScheme?.PREFER_LIGHT ?? null,
        });

        new ShellThemeService(this._tracker, 'island', {
            stSettings: St.Settings?.get?.() ?? null,
            preferLightEnum: St.SystemColorScheme?.PREFER_LIGHT ?? null,
            onThemeChanged: resolvedTheme => {
                activeShellTheme = resolvedTheme;
                applyIslandTheme({
                    isLight: !resolvedTheme.dark,
                    isHighContrast: Boolean(resolvedTheme.highContrast),
                });
                shellMenus?.setThemeState?.(resolvedTheme);
            },
        });

        workspaceService = new WorkspaceService(this._tracker, workspaceState => {
            const compactChanged = compactView.updateWorkspace(workspaceState);
            const microChanged = microCapsuleView.updateWorkspace(workspaceState);
            const expandedChanged = workspaceSection.updateWorkspace(workspaceState);
            const rowChanged = topActionsRow.syncVisibility();
            if (compactChanged || microChanged || expandedChanged || rowChanged)
                shell.relayout(true, 'resize');
        });

        statsService = new SystemStatsService(this._tracker, this._settings, statsState => {
            if (compactView.updateStats(statsState))
                shell.relayout(true, 'resize');
        });
        statsService.setVisible(shell.isCompactStatsVisible());

        volumeService = new VolumeService(this._tracker, volumeState => {
            const quickChanged = quickControlsSection.updateVolume(volumeState);
            const compactChanged = compactView.updateVolume(volumeState);
            if (quickChanged || compactChanged)
                shell.relayout(true, 'resize');
        });

        brightnessService = new BrightnessService(this._tracker, brightnessState => {
            if (quickControlsSection.updateBrightness(brightnessState))
                shell.relayout(true, 'resize');
        });

        dndService = new DndService(this._tracker, dndState => {
            miniQuickActionsView.updateDnd(dndState);
            if (compactView.updateDnd(dndState))
                shell.relayout(true, 'resize');
        });

        nightLightService = new NightLightService(this._tracker, nightLightState => {
            miniQuickActionsView.updateNightLight(nightLightState);
            if (quickControlsSection.updateNightLight(nightLightState))
                shell.relayout(true, 'resize');
        });

        inhibitService = new InhibitService(this._tracker, keepAwakeState => {
            miniQuickActionsView.updateKeepAwake(keepAwakeState);
            if (compactView.updateKeepAwake(keepAwakeState))
                shell.relayout(true, 'resize');
        }, {
            screenShield: Main.screenShield ?? null,
        });

        companions.startServices({
            onRelayout: () => shell.relayout(true, 'resize'),
        });

        mprisService = new MprisService(this._tracker, mediaState => {
            const compactChanged = compactView.updateMedia(mediaState);
            const microChanged = microCapsuleView.updateMedia(mediaState);
            const cardChanged = mediaCardView.updateMedia(mediaState);
            const relaidOut = shell.setActivityActive(Boolean(mediaState.hasPlayer && mediaState.playing));
            const needsRelayout = shell.mode === 'expanded'
                ? cardChanged
                : (compactChanged || microChanged);
            if (needsRelayout && !relaidOut)
                shell.relayout(true, 'resize');
        });

        recordingService = new ScreenRecordingService(this._tracker, recState => {
            const recChanged = compactView.updateRecording(recState);
            const microChanged = microCapsuleView.updateRecording(recState);
            const relaidOut = shell.setRecordingActive(recState.recording);
            if ((recChanged || microChanged) && !relaidOut)
                shell.relayout(true, 'resize');
        });

        new IslandDbusService(this._tracker, {
            onActivityChanged: active => {
                if (compactView.updateActivity(active))
                    shell.relayout(true, 'resize');
            },
        });

        notificationService = new NotificationService(this._tracker, this._settings, {
            onListChanged: notifState => {
                if (notifState.count === 0)
                    shell?.clearPushQueue?.();
                const compactChanged = compactView.updateNotifications(notifState);
                const microChanged = microCapsuleView.updateNotifications(notifState);
                const sectionChanged = notificationsSection.updateNotifications(notifState);
                const needsRelayout = shell.mode === 'expanded'
                    ? sectionChanged
                    : (compactChanged || microChanged);
                if (needsRelayout)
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

        bluetoothService = new BluetoothService(this._tracker, btState => {
            if (compactView.updateBluetooth(btState))
                shell.relayout(true, 'resize');
        }, {
            onControlChange: controlState => {
                if (quickControlsSection.updateBluetooth(controlState))
                    shell.relayout(true, 'resize');
            },
        });

        wifiService = new WifiService(this._tracker, wifiState => {
            if (compactView.updateWifi(wifiState))
                shell.relayout(true, 'resize');
        }, {
            onControlChange: controlState => {
                if (quickControlsSection.updateWifi(controlState))
                    shell.relayout(true, 'resize');
            },
        });

        powerProfileService = new PowerProfileService(this._tracker, profileState => {
            if (quickControlsSection.updatePowerProfile(profileState))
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
        }, {
            isPanelHidden: () => panelController.isHidden(),
        });

        new KeybindingService(this._tracker, this._settings, {
            onToggle: () => shell.toggleFromShortcut(),
            onToggleShelf: () => shelfDropOverlay?.toggle(),
        });

        this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            shell.relayout(false);
        });
        this._tracker.connect(Main.overview, 'showing', () => {
            shell.setOverviewActive(true);
            fullscreenService.sync();
        });
        this._tracker.connect(Main.overview, 'hiding', () => {
            shell.setOverviewActive(false);
            fullscreenService.sync();
        });
        this._tracker.connect(Main.overview, 'hidden', () => {
            panelController.sync(false);
            shell.setOverviewActive(false);
            fullscreenService.sync();
        });

        watchSettings(
            this._tracker,
            this._settings,
            ['hide-top-panel', 'show-panel-in-overview'],
            () => {
                panelController.sync();
                fullscreenService.sync();
            },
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
                'expanded-sections',
                'show-app-volume-mixer',
                'fetch-remote-art',
                'media-ambient-color',
            ],
            changedKey => {
                if (changedKey === 'media-ambient-color') {
                    compactView.setMediaAccentColor(this._settings.get_string('media-ambient-color'));
                    return;
                }
                if (changedKey === 'show-app-volume-mixer') {
                    if (quickControlsSection.setAppVolumeMixerEnabled(this._settings.get_boolean('show-app-volume-mixer')))
                        shell.relayout(true, 'resize');
                    return;
                }
                if (changedKey === 'fetch-remote-art') {
                    const allowRemoteArt = this._settings.get_boolean('fetch-remote-art');
                    artLoader.setAllowRemote(allowRemoteArt);
                    mediaCardView.setAllowRemoteArt(allowRemoteArt);
                    return;
                }
                if (changedKey === 'expanded-sections') {
                    if (applyExpandedSections())
                        shell.relayout(true, 'resize');
                    return;
                }
                const workspaceStyle = this._settings.get_string('workspace-indicator-style');
                compactView.setWorkspaceIndicatorStyle(workspaceStyle);
                if (changedKey === 'micro-pill-mode')
                    shell.syncMicroPillMode();
                else
                    shell.relayout(true, 'resize');
            },
            {immediate: false}
        );

        this._shell = shell;
    }

    toggleFromShortcut() {
        this._shell?.toggleFromShortcut?.();
    }

    showTouchpadFeedback(feedback) {
        if (!feedback || typeof feedback !== 'object')
            return;
        this._shell?.showPushNotification?.(
            {
                id: 'nomon-touchpad-feedback',
                source: 'Nomon Touchpad',
                title: String(feedback.label || 'Touchpad'),
                body: String(feedback.valueText || ''),
                iconName: String(feedback.iconName || 'input-touchpad-symbolic'),
            },
            {replace: true, durationMs: 1600}
        );
    }

    disable() {
        this._shell = null;
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
