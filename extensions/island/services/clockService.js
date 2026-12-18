/**
 * services/clockService.js
 *
 * Single responsibility: observe GNOME's event-driven WallClock and emit
 * formatted time/date snapshots without polling.
 */

import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';

export class ClockService {
    constructor(tracker, onChange) {
        this._onChange = onChange;
        this._wallClock = new GnomeDesktop.WallClock();

        tracker.connect(this._wallClock, 'notify::clock', () => this.emit());
        tracker.addCleanup(() => {
            this._wallClock = null;
        });

        this.emit();
    }

    emit() {
        const now = GLib.DateTime.new_now_local();
        if (!now)
            return;

        const timeText = now.format('%H:%M') ?? '';
        const dateText = now.format('%a, %b %-d  %H:%M') ?? timeText;
        this._onChange?.({timeText, dateText});
    }
}
