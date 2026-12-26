/**
 * services/bluetoothService.js
 *
 * Single responsibility: event-driven BlueZ D-Bus monitor tracking whether one
 * or more Bluetooth devices are currently connected. Uses ObjectManager
 * (GetManagedObjects + InterfacesAdded/Removed), PropertiesChanged signals,
 * and bus name watching over the system bus — zero polling, strict
 * ResourceTracker teardown.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BLUEZ_BUS = 'org.bluez';
const BLUEZ_ROOT_PATH = '/';
const OBJECT_MANAGER_IFACE = 'org.freedesktop.DBus.ObjectManager';
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';
const DEVICE_IFACE = 'org.bluez.Device1';

function unpackBoolean(variant) {
    if (!variant)
        return false;
    try {
        return Boolean(variant.deepUnpack?.());
    } catch {
        return false;
    }
}

function unpackString(variant) {
    if (!variant)
        return '';
    try {
        const val = variant.deepUnpack?.();
        return typeof val === 'string' ? val : '';
    } catch {
        return '';
    }
}

export class BluetoothService {
    constructor(tracker, onChange, {
        bus = null,
        watchName = null,
        unwatchName = null,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._bus = bus;
        this._watchNameFn = typeof watchName === 'function' ? watchName : Gio.bus_watch_name;
        this._unwatchNameFn = typeof unwatchName === 'function' ? unwatchName : Gio.bus_unwatch_name;
        this._cancellable = tracker.createCancellable();
        this._devices = new Map();
        this._subIds = [];
        this._watchId = 0;
        this._lastSnapshot = null;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unwatch();
            this._unsubscribeAll();
            this._devices.clear();
            this._lastSnapshot = null;
            this._bus = null;
            this._watchNameFn = null;
            this._unwatchNameFn = null;
            this._onChange = null;
        });

        this._init();
    }

    _resolveBus() {
        if (this._bus)
            return this._bus;
        try {
            this._bus = Gio.DBus.system ?? null;
        } catch {
            this._bus = null;
        }
        return this._bus;
    }

    _unwatch() {
        if (!this._watchId)
            return;
        const id = this._watchId;
        this._watchId = 0;
        try {
            this._unwatchNameFn?.(id);
        } catch {
            // Already unwatched
        }
    }

    _unsubscribeAll() {
        const bus = this._bus;
        if (!bus) {
            this._subIds = [];
            return;
        }
        for (const id of this._subIds) {
            try {
                bus.signal_unsubscribe(id);
            } catch {
                // Already unsubscribed
            }
        }
        this._subIds = [];
    }

    _init() {
        const bus = this._resolveBus();
        if (!bus)
            return;

        this._subIds.push(bus.signal_subscribe(
            BLUEZ_BUS,
            OBJECT_MANAGER_IFACE,
            'InterfacesAdded',
            BLUEZ_ROOT_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                try {
                    const [objectPath, interfaces] = params.deepUnpack();
                    const devProps = interfaces?.[DEVICE_IFACE];
                    if (objectPath && devProps) {
                        this._devices.set(objectPath, {
                            connected: Boolean(devProps.Connected),
                            name: typeof devProps.Alias === 'string' && devProps.Alias.trim()
                                ? devProps.Alias.trim()
                                : (typeof devProps.Name === 'string' ? devProps.Name.trim() : ''),
                        });
                        this._emit();
                    }
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        this._subIds.push(bus.signal_subscribe(
            BLUEZ_BUS,
            OBJECT_MANAGER_IFACE,
            'InterfacesRemoved',
            BLUEZ_ROOT_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                try {
                    const [objectPath, interfaces] = params.deepUnpack();
                    if (objectPath && Array.isArray(interfaces) && interfaces.includes(DEVICE_IFACE)) {
                        if (this._devices.delete(objectPath))
                            this._emit();
                    }
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        this._subIds.push(bus.signal_subscribe(
            BLUEZ_BUS,
            PROPERTIES_IFACE,
            'PropertiesChanged',
            null,
            DEVICE_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, objectPath, _iface, _signal, params) => {
                if (this._disposed || !objectPath)
                    return;
                try {
                    const [, changed] = params.deepUnpack();
                    if (!changed || (!('Connected' in changed) && !('Alias' in changed) && !('Name' in changed)))
                        return;
                    const prev = this._devices.get(objectPath) ?? {connected: false, name: ''};
                    const next = {
                        connected: 'Connected' in changed ? Boolean(changed.Connected) : prev.connected,
                        name: 'Alias' in changed && typeof changed.Alias === 'string' && changed.Alias.trim()
                            ? changed.Alias.trim()
                            : ('Name' in changed && typeof changed.Name === 'string' && changed.Name.trim()
                                ? changed.Name.trim()
                                : prev.name),
                    };
                    this._devices.set(objectPath, next);
                    this._emit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        try {
            this._watchId = this._watchNameFn(
                Gio.BusType.SYSTEM,
                BLUEZ_BUS,
                Gio.BusNameWatcherFlags.NONE,
                () => {
                    if (!this._disposed)
                        this._refreshManagedObjects();
                },
                () => {
                    if (this._disposed)
                        return;
                    if (this._devices.size > 0) {
                        this._devices.clear();
                        this._emit();
                    }
                }
            ) || 0;
        } catch {
            this._refreshManagedObjects();
        }
    }

    _refreshManagedObjects() {
        const bus = this._bus;
        if (!bus || this._disposed || this._cancellable.is_cancelled())
            return;

        bus.call(
            BLUEZ_BUS,
            BLUEZ_ROOT_PATH,
            OBJECT_MANAGER_IFACE,
            'GetManagedObjects',
            null,
            new GLib.VariantType('(a{oa{sa{sv}}})'),
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            (conn, res) => {
                let reply;
                try {
                    reply = conn.call_finish(res);
                } catch {
                    // BlueZ unavailable or cancelled
                    return;
                }
                if (this._disposed || this._cancellable.is_cancelled() || !reply)
                    return;

                try {
                    const [objects] = reply.unpack();
                    const entries = objects?.deepUnpack?.() ?? {};
                    this._devices.clear();
                    for (const [objectPath, interfaces] of Object.entries(entries)) {
                        const devProps = interfaces?.[DEVICE_IFACE];
                        if (!devProps)
                            continue;
                        const connected = Boolean(devProps.Connected);
                        const alias = typeof devProps.Alias === 'string' ? devProps.Alias.trim() : '';
                        const name = typeof devProps.Name === 'string' ? devProps.Name.trim() : '';
                        this._devices.set(objectPath, {
                            connected,
                            name: alias || name,
                        });
                    }
                    this._emit();
                } catch {
                    // Fallback: safe GLib.Variant traversal without deepUnpack issues
                    try {
                        const dict = reply.get_child_value(0);
                        const count = dict.n_children();
                        this._devices.clear();
                        for (let i = 0; i < count; i++) {
                            const entry = dict.get_child_value(i);
                            const objectPath = entry.get_child_value(0).get_string()[0];
                            const ifaces = entry.get_child_value(1);
                            const devProps = ifaces.lookup_value(DEVICE_IFACE, new GLib.VariantType('a{sv}'));
                            if (!devProps)
                                continue;
                            const connected = unpackBoolean(devProps.lookup_value('Connected', new GLib.VariantType('b')));
                            const alias = unpackString(devProps.lookup_value('Alias', new GLib.VariantType('s')));
                            const name = unpackString(devProps.lookup_value('Name', new GLib.VariantType('s')));
                            this._devices.set(objectPath, {
                                connected,
                                name: alias.trim() || name.trim(),
                            });
                        }
                        this._emit();
                    } catch {
                        // Ignore unexpected BlueZ reply format
                    }
                }
            }
        );
    }

    getState() {
        let count = 0;
        let deviceName = '';
        for (const info of this._devices.values()) {
            if (info?.connected) {
                count += 1;
                if (!deviceName && info.name)
                    deviceName = info.name;
            }
        }
        return {
            connected: count > 0,
            count,
            deviceName,
        };
    }

    _emit() {
        if (this._disposed)
            return;
        const snapshot = this.getState();
        if (this._lastSnapshot &&
            this._lastSnapshot.connected === snapshot.connected &&
            this._lastSnapshot.count === snapshot.count &&
            this._lastSnapshot.deviceName === snapshot.deviceName) {
            return;
        }
        this._lastSnapshot = snapshot;
        this._onChange?.(snapshot);
    }
}
