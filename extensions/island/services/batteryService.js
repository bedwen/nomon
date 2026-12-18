/**
 * services/batteryService.js
 *
 * Single responsibility: event-driven UPower DisplayDevice monitor over D-Bus.
 */

import Gio from 'gi://Gio';

import {createDbusProxy} from '../lib/shared/async.js';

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

        this._tracker.addCleanup(() => {
            this._proxy = null;
        });

        this._init();
    }

    async _init() {
        let proxy;
        try {
            proxy = await createDbusProxy(
                UPOWER_BUS,
                UPOWER_DISPLAY_PATH,
                UPOWER_DEVICE_IFACE,
                {
                    busType: Gio.BusType.SYSTEM,
                    flags: Gio.DBusProxyFlags.NONE,
                    cancellable: this._cancellable,
                }
            );
        } catch {
            return;
        }

        if (this._cancellable.is_cancelled() || this._tracker.disposed)
            return;

        this._proxy = proxy;
        this._tracker.connect(proxy, 'g-properties-changed', () => this._emit());
        this._emit();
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
