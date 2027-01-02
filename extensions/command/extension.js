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
import {normalizeExecutionResult} from './logic/providerRegistryLogic.js';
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
        this.initTranslations();
        this._translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };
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
            translator: this._translator,
            onQuery: rawQuery => registry.query(rawQuery, {
                maxResults: this._settings.get_int('max-results'),
            }),
            onExecute: async item => {
                try {
                    if (typeof item.execute === 'function') {
                        const raw = await item.execute();
                        return normalizeExecutionResult(raw, `Failed to run "${item.title}"`);
                    }
                    if (typeof item.copyText === 'string' && item.copyText) {
                        const copied = appWindowService.copyText(item.copyText);
                        return copied
                            ? {ok: true, message: `Copied ${item.copyText} to clipboard`, keepOpen: true}
                            : {ok: false, message: 'Failed to copy text to clipboard', keepOpen: true};
                    }
                    return {ok: false, message: 'No executable action for this item', keepOpen: true};
                } catch (err) {
                    return {
                        ok: false,
                        message: err?.message ? String(err.message) : `Failed to run "${item.title}"`,
                        keepOpen: true,
                    };
                }
            },
            getAppearance: () => ({
                showCategoryHints: this._settings.get_boolean('show-category-hints'),
                compactMode: this._settings.get_boolean('compact-mode'),
            }),
            getActiveCategories: () => registry.getActiveCategories(),
        });
        this._controller = controller;

        for (const key of ['show-category-hints', 'compact-mode']) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._controller?.applyAppearance();
            });
        }

        const providerKeys = [
            'enable-apps',
            'enable-windows',
            'enable-calculator',
            'enable-units',
            'enable-system-actions',
            'synergy-clip-bridge',
            'synergy-shelf-bridge',
            'synergy-focus-bridge',
            'synergy-file-bridge',
        ];
        for (const key of providerKeys) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._controller?.syncActiveCategories();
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
