/**
 * extensions/file/extension.js
 *
 * Thin composition root for Nomon File.
 * Wires services and UI orchestrator via narrow injected callbacks with
 * strict ResourceTracker teardown in disable().
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';

import {ClipboardService} from './services/clipboardService.js';
import {DbusTriggerService} from './services/dbusTriggerService.js';
import {FileKeybindingService} from './services/fileKeybindingService.js';
import {FileProcessorService} from './services/fileProcessorService.js';
import {ToolDetectorService} from './services/toolDetectorService.js';
import {ToolUpdateNotifierService} from './services/toolUpdateNotifierService.js';
import {TriggerService} from './services/triggerService.js';
import {FileMenuController} from './ui/fileMenuController.js';

export default class NomonFileExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        const toolDetector = new ToolDetectorService(this._tracker);
        const clipboard = new ClipboardService(this._tracker);
        const processor = new FileProcessorService(this._tracker, this._settings, toolDetector);

        // Warm tool cache asynchronously on idle after enable()
        toolDetector.detectAsync().catch(() => {});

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
            }),
            executeAction: async (action, filePaths) => {
                try {
                    const result = await processor.executeAction(action, filePaths);
                    if (result.checksum)
                        clipboard.copyText(result.checksum);
                    Main.notify('Nomon File', result.message);
                } catch (err) {
                    const message = err?.message ?? String(err);
                    Main.notifyError('Nomon File', message);
                }
            },
        });

        this._controller = controller;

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
            onOpenForUris: uris => {
                controller.openFromUris(uris).catch(err => {
                    Main.notifyError('Nomon File', err?.message ?? String(err));
                });
            },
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
