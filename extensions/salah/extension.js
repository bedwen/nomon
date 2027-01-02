/**
 * extensions/salah/extension.js
 *
 * Thin composition root for Nomon Salah (Experimental).
 * Computes prayer times and Hijri calendar entirely offline via the Jean
 * Meeus astronomical ephemeris, dispatches configurable pre-prayer reminders,
 * and publishes state over Session D-Bus (`org.nomon.Salah`) for Nomon Island.
 */

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';

import {SalahDbusService} from './services/salahDbusService.js';
import {SalahNotificationService} from './services/salahNotificationService.js';
import {SalahSilentModeService} from './services/salahSilentModeService.js';
import {SalahStateService} from './services/salahStateService.js';

export default class NomonSalahExtension extends Extension {
    enable() {
        this.initTranslations();
        const translator = {
            t: s => this.gettext(s),
            tn: (s, p, n) => this.ngettext(s, p, n),
            tp: (ctx, s) => this.pgettext(ctx, s),
        };

        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();

        let stateService = null;
        let dbusService = null;

        const silentModeService = new SalahSilentModeService(this._tracker, this._settings);
        const notificationService = new SalahNotificationService(this._settings, {
            silentModeService,
            ...translator,
        });
        this._tracker.addCleanup(() => notificationService.dispose());

        stateService = new SalahStateService(
            this._tracker,
            this._settings,
            notificationService,
            state => {
                dbusService?.emitStateChanged(state);
            },
            translator
        );

        dbusService = new SalahDbusService(this._tracker, {
            getState: () => stateService?.getState() ?? {available: false},
            onOpenPreferences: () => this.openPreferences(),
        });
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
