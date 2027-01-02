/**
 * extensions/file/extension.js
 *
 * Thin composition root for Nomon File.
 * Wires services and UI orchestrator via narrow injected callbacks with
 * strict ResourceTracker teardown in disable().
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {createDbusProxy, dbusCall} from './lib/shared/async.js';
import {DbusCompanionBridge} from './lib/shared/dbusCompanionBridge.js';
import {ResourceTracker, isObjectDisposed} from './lib/shared/lifecycle.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {isCancellationError, sanitizeUserErrorMessage} from './logic/errorSanitizer.js';

import {ClipboardService} from './services/clipboardService.js';
import {DbusTriggerService} from './services/dbusTriggerService.js';
import {FileKeybindingService} from './services/fileKeybindingService.js';
import {FileProcessorService} from './services/fileProcessorService.js';
import {FileRevealService} from './services/fileRevealService.js';
import {ToolDetectorService} from './services/toolDetectorService.js';
import {ToolUpdateNotifierService} from './services/toolUpdateNotifierService.js';
import {TriggerService} from './services/triggerService.js';
import {FileMenuController} from './ui/fileMenuController.js';

export default class NomonFileExtension extends Extension {
    _ensureNotificationSource() {
        if (this._notificationSource && !isObjectDisposed(this._notificationSource))
            return this._notificationSource;

        const source = new MessageTray.Source({
            title: 'Nomon File',
            iconName: 'system-file-manager-symbolic',
        });
        this._notificationSource = source;
        this._tracker.connect(source, 'destroy', () => {
            if (this._notificationSource === source)
                this._notificationSource = null;
        });
        Main.messageTray.add(source);
        return source;
    }

    _notifyActionResult(result, {clipboard, fileReveal}) {
        const outputPaths = Array.isArray(result?.outputPaths)
            ? result.outputPaths.filter(p => typeof p === 'string' && p.length > 0)
            : [];

        if (outputPaths.length === 0) {
            if (result?.checksum)
                clipboard.copyText(result.checksum);
            Main.notify('Nomon File', result?.message ?? 'Done');
            return;
        }

        const tracker = this._tracker;
        if (!tracker || tracker.disposed)
            return;

        try {
            const source = this._ensureNotificationSource();
            const notification = new MessageTray.Notification({
                source,
                title: 'Nomon File',
                body: result.message,
            });

            notification.addAction('Show in Files', () => {
                if (!tracker || tracker.disposed)
                    return;
                fileReveal.revealFiles(outputPaths).then(res => {
                    if (tracker.disposed)
                        return;
                    if (!res.ok && res.reason !== 'disposed' && res.reason !== 'cancelled')
                        Main.notifyError('Nomon File', res.message ?? 'Could not open file manager.');
                }).catch(err => {
                    if (!tracker.disposed)
                        Main.notifyError('Nomon File', err?.message ?? String(err));
                });
            });

            const copyLabel = outputPaths.length > 1 ? 'Copy Files' : 'Copy File';
            notification.addAction(copyLabel, () => {
                if (!tracker || tracker.disposed)
                    return;
                const cancellable = tracker.createCancellable();
                fileReveal.filterExistingPaths(outputPaths, cancellable).then(existing => {
                    if (tracker.disposed || cancellable.is_cancelled())
                        return;
                    if (existing.length === 0) {
                        Main.notifyError(
                            'Nomon File',
                            outputPaths.length > 1
                                ? 'The output files no longer exist.'
                                : 'The output file no longer exists.'
                        );
                        return;
                    }
                    if (!clipboard.copyFilePaths(existing))
                        Main.notifyError('Nomon File', 'Could not copy output file paths to clipboard.');
                }).catch(err => {
                    if (!tracker.disposed)
                        Main.notifyError('Nomon File', err?.message ?? String(err));
                }).finally(() => {
                    tracker.releaseCancellable?.(cancellable);
                });
            });

            source.addNotification(notification);
        } catch {
            Main.notify('Nomon File', result.message);
        }
    }

    enable() {
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        this._notificationSource = null;
        this._tracker.addCleanup(() => {
            const source = this._notificationSource;
            this._notificationSource = null;
            if (source && !isObjectDisposed(source)) {
                try {
                    source.destroy();
                } catch {
                    // Already destroyed
                }
            }
        });

        const shelfBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: 'shelf@nomon.local',
            dbusName: 'org.nomon.Shelf',
            dbusPath: '/org/nomon/Shelf',
            dbusInterface: 'org.nomon.Shelf',
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
        });

        const islandBridge = new DbusCompanionBridge(this._tracker, {
            extensionUuid: 'island@nomon.local',
            dbusName: 'org.nomon.Island',
            dbusPath: '/org/nomon/Island',
            dbusInterface: 'org.nomon.Island',
            createDbusProxy,
            dbusCall,
            extensionManager: Main.extensionManager,
        });

        const toolDetector = new ToolDetectorService(this._tracker);
        const clipboard = new ClipboardService(this._tracker);
        const fileReveal = new FileRevealService(this._tracker);
        const processor = new FileProcessorService(this._tracker, this._settings, toolDetector, {
            onStageToShelf: async (outputUri, cancellable = null) => {
                if (!shelfBridge.available || typeof outputUri !== 'string' || !outputUri)
                    return false;
                try {
                    const reply = await shelfBridge.call('AddFileUri', {
                        parameters: new GLib.Variant('(si)', [outputUri, -1]),
                        replyType: '(s)',
                        timeoutMs: 3000,
                        cancellable,
                    });
                    const [raw] = reply?.deepUnpack?.() ?? ['{}'];
                    return Boolean(JSON.parse(raw || '{}')?.ok);
                } catch {
                    return false;
                }
            },
            onCopyOutputPaths: paths => {
                if (Array.isArray(paths) && paths.length > 0)
                    return clipboard.copyFilePaths(paths);
                return false;
            },
            onActivityProgress: payload => {
                if (!islandBridge.available)
                    return;
                islandBridge.invoke('SetActivity', {
                    parameters: new GLib.Variant('(s)', [JSON.stringify(payload)]),
                    replyType: '(b)',
                    timeoutMs: 1500,
                });
            },
            onActivityClear: activityId => {
                if (!islandBridge.available || !activityId)
                    return;
                islandBridge.invoke('ClearActivity', {
                    parameters: new GLib.Variant('(s)', [String(activityId)]),
                    replyType: '(b)',
                    timeoutMs: 1500,
                });
            },
        });

        // Warm tool cache asynchronously on idle after enable()
        toolDetector.detectAsync().catch(() => {});

        let fileThemeController = null;
        const fileThemeService = new ShellThemeService(this._tracker, 'file', {
            onThemeChanged: resolvedTheme => {
                fileThemeController?.setThemeState?.(resolvedTheme);
            },
        });

        const controller = new FileMenuController(this._tracker, {
            readClipboardFiles: () => {
                const cancellable = this._tracker.createCancellable();
                return clipboard.readFilePaths(cancellable);
            },
            readDndFiles: () => {
                const cancellable = this._tracker.createCancellable();
                return clipboard.readDndFilePaths(cancellable);
            },
            resolveUris: uris => {
                const cancellable = this._tracker.createCancellable();
                return clipboard.resolveUris(uris, cancellable);
            },
            detectTools: () => toolDetector.detectAsync(),
            getPresets: () => ({
                imageResizePreset: this._settings.get_string('image-resize-preset'),
                pdfCompressPreset: this._settings.get_string('pdf-compress-preset'),
                videoCompressPreset: this._settings.get_string('video-compress-preset'),
                customWorkflowsJson: this._settings.settings_schema?.has_key?.('custom-workflows-json')
                    ? this._settings.get_string('custom-workflows-json')
                    : '[]',
            }),
            executeAction: async (action, filePaths, options = {}) => {
                try {
                    const result = await processor.executeAction(action, filePaths, options);
                    this._notifyActionResult(result, {clipboard, fileReveal});
                } catch (err) {
                    const cancelled = Boolean(
                        options?.cancellable?.is_cancelled?.() ||
                        err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) ||
                        isCancellationError(err)
                    );
                    if (cancelled || this._tracker?.disposed)
                        return;
                    Main.notifyError('Nomon File', sanitizeUserErrorMessage(err));
                }
            },
            cancelAction: () => processor.cancelActive(),
            onNotify: message => {
                if (!this._tracker?.disposed && message)
                    Main.notify('Nomon File', message);
            },
        });

        this._controller = controller;
        fileThemeController = controller;
        if (fileThemeService.currentTheme)
            controller.setThemeState(fileThemeService.currentTheme);

        const toggleMenuAt = (x, y) => {
            if (controller.isOpen) {
                controller.close();
                return;
            }
            controller.openFromClipboard(x, y).catch(err => {
                Main.notifyError('Nomon File', err?.message ?? String(err));
            });
        };

        new FileKeybindingService(this._tracker, this._settings, {
            onToggle: toggleMenuAt,
        });

        new TriggerService(this._tracker, this._settings, {
            onTrigger: toggleMenuAt,
            onDragBegin: (x, y) => controller.onDragBegin(x, y),
            onDragMotion: (x, y) => controller.onDragMotion(x, y),
            onDragEnd: () => controller.onDragEnd(),
        });

        new DbusTriggerService(this._tracker, {
            onOpenForUris: (uris, options) => controller.openFromUris(uris, null, null, options).catch(err => {
                Main.notifyError('Nomon File', err?.message ?? String(err));
                return {ok: false, reason: 'error'};
            }),
            onClose: () => controller.close(),
        });

        new ToolUpdateNotifierService(this._tracker, this._settings, {
            onUpdatesFound: summary => {
                Main.notify(summary.title, summary.body);
            },
        });
    }

    disable() {
        this._controller?.close();
        this._controller = null;
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
