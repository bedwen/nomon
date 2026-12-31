/**
 * extensions/command/extension.js
 *
 * Thin composition root for Nomon Command (`command@nomon.local`).
 * Wires pure `logic/` modules, async `services/`, and modal `ui/` using
 * `ResourceTracker` so `disable()` leaves zero leaked signals, timers,
 * actors, keybindings, or D-Bus proxies/cancellables.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {AppWindowService} from './services/appWindowService.js';
import {CommandDbusService} from './services/commandDbusService.js';
import {CommandKeybindingService} from './services/commandKeybindingService.js';
import {createCommandProviderRegistry} from './services/commandProviderFactory.js';
import {
    CompanionBridgeService,
    normalizeLocalFileUri,
} from './services/companionBridgeService.js';
import {SystemActionsService} from './services/systemActionsService.js';
import {CommandController} from './ui/commandController.js';

export default class NomonCommandExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'command');

        const appWindowService = new AppWindowService(this._tracker);
        const systemActionsService = new SystemActionsService(this._tracker);
        const companions = new CompanionBridgeService(this._tracker, this._settings, {
            extensionManager: Main.extensionManager,
        });

        const registry = createCommandProviderRegistry({
            settings: this._settings,
            appWindowService,
            systemActionsService,
            companions,
            normalizeFileUri: normalizeLocalFileUri,
        });

        const controller = new CommandController(this._tracker, {
            onQuery: rawQuery => registry.query(rawQuery, {
                maxResults: this._settings.get_int('max-results'),
            }),
            onExecute: async item => {
                if (typeof item.execute === 'function')
                    await item.execute();
                else if (typeof item.copyText === 'string' && item.copyText)
                    appWindowService.copyText(item.copyText);
            },
            getAppearance: () => ({
                showCategoryHints: this._settings.get_boolean('show-category-hints'),
                compactMode: this._settings.get_boolean('compact-mode'),
            }),
        });
        this._controller = controller;

        for (const key of ['show-category-hints', 'compact-mode']) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._controller?.applyAppearance();
            });
        }

        new CommandKeybindingService(this._tracker, this._settings, {
            onToggle: () => controller.toggle(),
        });

        new CommandDbusService(this._tracker, {
            onToggle: () => controller.toggle(),
            onOpen: () => controller.open(),
            onClose: () => controller.close(),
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
