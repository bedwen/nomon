/**
 * extensions/file/services/toolUpdateNotifierService.js
 *
 * Periodic (weekly), 100% offline/cache-only CLI security update notifier.
 * Delays execution after enable() so GNOME Shell startup stays instant,
 * respects `notify-tool-updates` and `last-tool-update-check` GSettings keys,
 * and emits a single non-intrusive callback when security-sensitive tools
 * have pending updates or fall below their safe version baseline.
 */

import {PackageUpdateService} from '../lib/shared/packageUpdateService.js';
import {
    buildUpdateNotificationSummary,
    shouldRunPeriodicCheck,
} from '../lib/shared/packageUpdatesLogic.js';

const STARTUP_DELAY_MS = 12000;
const EXTENSION_UUID = 'file@nomon.local';

export class ToolUpdateNotifierService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {object} callbacks
     * @param {(summary: {title: string, body: string, count: number}) => void} callbacks.onUpdatesFound
     */
    constructor(tracker, settings, {onUpdatesFound}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onUpdatesFound = onUpdatesFound;
        this._service = new PackageUpdateService();

        this._scheduleCheck();
    }

    _scheduleCheck() {
        if (!this._settings.get_boolean('notify-tool-updates'))
            return;

        const nowSec = Math.floor(Date.now() / 1000);
        const lastCheck = this._settings.get_int64('last-tool-update-check');
        if (!shouldRunPeriodicCheck(lastCheck, nowSec))
            return;

        this._tracker.timeout(STARTUP_DELAY_MS, () => {
            this._runCheck().catch(() => {});
            return false;
        });
    }

    async _runCheck() {
        if (this._tracker.disposed || !this._settings.get_boolean('notify-tool-updates'))
            return;

        const cancellable = this._tracker.createCancellable();
        const result = await this._service.checkForExtension(EXTENSION_UUID, cancellable);
        if (this._tracker.disposed)
            return;

        this._settings.set_int64('last-tool-update-check', result.checkedAt);

        const summary = buildUpdateNotificationSummary(result.reports, {securityOnly: true});
        if (summary)
            this._onUpdatesFound?.(summary);
    }
}
