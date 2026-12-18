/**
 * services/batteryService.js
 *
 * Single responsibility: event-driven UPower DisplayDevice monitor over D-Bus.
 */

import Gio from 'gi://Gio';

const UPOWER_BUS = 'org.freedesktop.UPower';
const UPOWER_DISPLAY_PATH = '/org/freedesktop/UPower/devices/DisplayDevice';
const UPOWER_DEVICE_IFACE = 'org.freedesktop.UPower.Device';

const UPOWER_STATE = {
    CHARGING: 1,
    DISCHARGING: 2,
    FULLY_CHARGED: 4,
    PENDING_CHARGE: 5,
};

export class BatteryService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._cancellable = tracker.createCancellable();
        this._proxy = null;

        this._init();
    }

    _init() {
        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SYSTEM,
            Gio.DBusProxyFlags.NONE,
            null,
            UPOWER_BUS,
            UPOWER_DISPLAY_PATH,
            UPOWER_DEVICE_IFACE,
            this._cancellable,
            (_src, res) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch {
                    return;
                }

                if (this._cancellable.is_cancelled())
                    return;

                this._proxy = proxy;
                this._tracker.connect(proxy, 'g-properties-changed', () => this._emit());
                this._emit();
            }
        );

        this._tracker.addCleanup(() => {
            this._proxy = null;
        });
    }

    _emit() {
        if (!this._proxy)
            return;

        const present = Boolean(this._proxy.get_cached_property('IsPresent')?.deepUnpack?.());
        const percentage = Math.round(
            Number(this._proxy.get_cached_property('Percentage')?.deepUnpack?.() ?? 0)
        );
        const state = Number(this._proxy.get_cached_property('State')?.deepUnpack?.() ?? 0);
        const iconName =
            this._proxy.get_cached_property('IconName')?.deepUnpack?.() ||
            'battery-good-symbolic';

        const charging =
            state === UPOWER_STATE.CHARGING ||
            state === UPOWER_STATE.FULLY_CHARGED ||
            state === UPOWER_STATE.PENDING_CHARGE;

        this._onChange?.({present, percentage, charging, iconName});
    }
}
