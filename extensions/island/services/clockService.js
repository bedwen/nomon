/**
 * services/clockService.js
 *
 * Single responsibility: observe GNOME's event-driven WallClock and emit
 * formatted time/date snapshots without polling.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';

const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const CLOCK_FORMAT_KEY = 'clock-format';
const FORMAT_TIME_24H = '%H:%M';
const FORMAT_TIME_12H = '%-I:%M %p';
const FORMAT_DATE_TIME_24H = '%a, %x  %H:%M';
const FORMAT_DATE_TIME_12H = '%a, %x  %-I:%M %p';

export class ClockService {
    constructor(tracker, onChange, {wallClock = null, getNow = null, interfaceSettings = null} = {}) {
        this._onChange = onChange;
        this._wallClock = wallClock ?? new GnomeDesktop.WallClock();
        this._getNow = typeof getNow === 'function'
            ? getNow
            : () => GLib.DateTime.new_now_local();
        this._interfaceSettings = interfaceSettings ?? this._loadInterfaceSettings();
        this._lastTimeText = null;
        this._lastDateText = null;

        tracker.connect(this._wallClock, 'notify::clock', () => this.emit());
        if (this._interfaceSettings) {
            tracker.connect(this._interfaceSettings, `changed::${CLOCK_FORMAT_KEY}`, () => {
                this.emit();
            });
        }
        tracker.addCleanup(() => {
            this._wallClock = null;
            this._getNow = null;
            this._interfaceSettings = null;
            this._lastTimeText = null;
            this._lastDateText = null;
            this._onChange = null;
        });

        this.emit();
    }

    _loadInterfaceSettings() {
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(DESKTOP_INTERFACE_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Desktop interface schema unavailable in this environment
        }
        return null;
    }

    _is12HourFormat() {
        try {
            return this._interfaceSettings?.get_string(CLOCK_FORMAT_KEY) === '12h';
        } catch {
            return false;
        }
    }

    emit() {
        const now = this._getNow?.();
        if (!now)
            return;

        const is12h = this._is12HourFormat();
        const timeFormat = is12h ? FORMAT_TIME_12H : FORMAT_TIME_24H;
        const dateTimeFormat = is12h ? FORMAT_DATE_TIME_12H : FORMAT_DATE_TIME_24H;

        const timeText = (now.format(timeFormat) ?? '').trim();
        const dateText = (now.format(dateTimeFormat) ?? timeText).trim();
        if (this._lastTimeText === timeText && this._lastDateText === dateText)
            return;

        this._lastTimeText = timeText;
        this._lastDateText = dateText;
        this._onChange?.({timeText, dateText});
    }
}
