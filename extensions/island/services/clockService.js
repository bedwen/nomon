/**
 * services/clockService.js
 *
 * Single responsibility: observe GNOME's event-driven WallClock and emit
 * formatted time/date snapshots without polling.
 */

import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';

export class ClockService {
    constructor(tracker, onChange, {wallClock = null, getNow = null} = {}) {
        this._onChange = onChange;
        this._wallClock = wallClock ?? new GnomeDesktop.WallClock();
        this._getNow = typeof getNow === 'function'
            ? getNow
            : () => GLib.DateTime.new_now_local();
        this._lastTimeText = null;
        this._lastDateText = null;

        tracker.connect(this._wallClock, 'notify::clock', () => this.emit());
        tracker.addCleanup(() => {
            this._wallClock = null;
            this._getNow = null;
            this._lastTimeText = null;
            this._lastDateText = null;
            this._onChange = null;
        });

        this.emit();
    }

    emit() {
        const now = this._getNow?.();
        if (!now)
            return;

        const timeText = now.format('%H:%M') ?? '';
        const dateText = now.format('%a, %b %-d  %H:%M') ?? timeText;
        if (this._lastTimeText === timeText && this._lastDateText === dateText)
            return;

        this._lastTimeText = timeText;
        this._lastDateText = dateText;
        this._onChange?.({timeText, dateText});
    }
}
