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

import {mapBluezError} from '../logic/bluetoothLogic.js';

const BLUEZ_BUS = 'org.bluez';
const BLUEZ_ROOT_PATH = '/';
const OBJECT_MANAGER_IFACE = 'org.freedesktop.DBus.ObjectManager';
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';
const ADAPTER_IFACE = 'org.bluez.Adapter1';
const DEVICE_IFACE = 'org.bluez.Device1';
const ADAPTER_PATH_RE = /^(\/org\/bluez\/hci\d+)\//;
const DBUS_WRITE_TIMEOUT_MS = 10000;

function unwrapVariant(value) {
    let current = value;
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
        if (typeof current.recursiveUnpack === 'function') {
            try {
                current = current.recursiveUnpack();
                continue;
            } catch {
                // Fall through to deepUnpack / unpack
            }
        }
        if (typeof current.deepUnpack === 'function') {
            try {
                const next = current.deepUnpack();
                if (next === current)
                    break;
                current = next;
                continue;
            } catch {
                // Fall through to unpack
            }
        }
        if (typeof current.unpack === 'function') {
            try {
                const next = current.unpack();
                if (next === current)
                    break;
                current = next;
                continue;
            } catch {
                break;
            }
        }
        break;
    }
    return current;
}

function readBoolProp(props, key) {
    if (!props || !(key in props))
        return false;
    return unwrapVariant(props[key]) === true;
}

function readStringProp(props, key) {
    if (!props || !(key in props))
        return '';
    const unwrapped = unwrapVariant(props[key]);
    return typeof unwrapped === 'string' ? unwrapped.trim() : '';
}

function deriveAdapterPath(objectPath, props) {
    const explicit = readStringProp(props, 'Adapter');
    if (explicit)
        return explicit;
    if (typeof objectPath === 'string') {
        const match = ADAPTER_PATH_RE.exec(objectPath);
        if (match)
            return match[1];
    }
    return '';
}

function unpackBoolean(variant) {
    if (!variant)
        return false;
    return unwrapVariant(variant) === true;
}

function unpackString(variant) {
    if (!variant)
        return '';
    const val = unwrapVariant(variant);
    return typeof val === 'string' ? val.trim() : '';
}

export class BluetoothService {
    constructor(tracker, onChange, {
        bus = null,
        watchName = null,
        unwatchName = null,
        onControlChange = null,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._onControlChange = onControlChange;
        this._bus = bus;
        this._watchNameFn = typeof watchName === 'function' ? watchName : Gio.bus_watch_name;
        this._unwatchNameFn = typeof unwatchName === 'function' ? unwatchName : Gio.bus_unwatch_name;
        this._cancellable = tracker.createCancellable();
        this._adapters = new Map();
        this._devices = new Map();
        this._adapterPending = new Set();
        this._pendingDevices = new Set();
        this._subIds = [];
        this._watchId = 0;
        this._lastSnapshot = null;
        this._lastControlKey = '';
        this._lastError = null;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unwatch();
            this._unsubscribeAll();
            this._adapters.clear();
            this._devices.clear();
            this._adapterPending.clear();
            this._pendingDevices.clear();
            this._lastSnapshot = null;
            this._lastControlKey = '';
            this._bus = null;
            this._watchNameFn = null;
            this._unwatchNameFn = null;
            this._onChange = null;
            this._onControlChange = null;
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
                    const unpacked = typeof params.recursiveUnpack === 'function'
                        ? params.recursiveUnpack()
                        : params.deepUnpack();
                    const [objectPath, interfaces] = unpacked;
                    if (!objectPath || !interfaces)
                        return;
                    let changed = false;
                    const adapterProps = interfaces[ADAPTER_IFACE];
                    if (adapterProps && 'Powered' in adapterProps) {
                        this._adapters.set(objectPath, readBoolProp(adapterProps, 'Powered'));
                        changed = true;
                    }
                    const devProps = interfaces[DEVICE_IFACE];
                    if (devProps) {
                        const alias = readStringProp(devProps, 'Alias');
                        const name = readStringProp(devProps, 'Name');
                        this._devices.set(objectPath, {
                            connected: readBoolProp(devProps, 'Connected'),
                            name: alias || name,
                            adapter: deriveAdapterPath(objectPath, devProps),
                            paired: readBoolProp(devProps, 'Paired'),
                            icon: readStringProp(devProps, 'Icon'),
                            address: readStringProp(devProps, 'Address'),
                        });
                        changed = true;
                    }
                    if (changed)
                        this._emit();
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
                    const unpacked = typeof params.recursiveUnpack === 'function'
                        ? params.recursiveUnpack()
                        : params.deepUnpack();
                    const [objectPath, interfaces] = unpacked;
                    if (!objectPath || !Array.isArray(interfaces))
                        return;
                    let changed = false;
                    if (interfaces.includes(ADAPTER_IFACE) && this._adapters.delete(objectPath))
                        changed = true;
                    if (interfaces.includes(DEVICE_IFACE) && this._devices.delete(objectPath))
                        changed = true;
                    if (changed)
                        this._emit();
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
            ADAPTER_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, objectPath, _iface, _signal, params) => {
                if (this._disposed || !objectPath)
                    return;
                try {
                    const unpacked = typeof params.recursiveUnpack === 'function'
                        ? params.recursiveUnpack()
                        : params.deepUnpack();
                    const [, changed] = unpacked;
                    if (!changed || !('Powered' in changed))
                        return;
                    this._adapters.set(objectPath, readBoolProp(changed, 'Powered'));
                    this._emit();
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
                    const unpacked = typeof params.recursiveUnpack === 'function'
                        ? params.recursiveUnpack()
                        : params.deepUnpack();
                    const [, changed] = unpacked;
                    if (!changed || (
                        !('Connected' in changed) &&
                        !('Alias' in changed) &&
                        !('Name' in changed) &&
                        !('Adapter' in changed) &&
                        !('Paired' in changed) &&
                        !('Icon' in changed) &&
                        !('Address' in changed)
                    ))
                        return;
                    const prev = this._devices.get(objectPath) ?? {
                        connected: false,
                        name: '',
                        adapter: deriveAdapterPath(objectPath, null),
                        paired: false,
                        icon: '',
                        address: '',
                    };
                    const alias = 'Alias' in changed ? readStringProp(changed, 'Alias') : '';
                    const name = 'Name' in changed ? readStringProp(changed, 'Name') : '';
                    const next = {
                        connected: 'Connected' in changed ? readBoolProp(changed, 'Connected') : prev.connected,
                        name: alias || name || prev.name,
                        adapter: 'Adapter' in changed
                            ? (readStringProp(changed, 'Adapter') || prev.adapter)
                            : prev.adapter,
                        paired: 'Paired' in changed ? readBoolProp(changed, 'Paired') : Boolean(prev.paired),
                        icon: 'Icon' in changed ? readStringProp(changed, 'Icon') : (prev.icon || ''),
                        address: 'Address' in changed ? readStringProp(changed, 'Address') : (prev.address || ''),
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
                    if (this._devices.size > 0 || this._adapters.size > 0) {
                        this._adapters.clear();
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
                    const entries = typeof reply.recursiveUnpack === 'function'
                        ? (reply.recursiveUnpack()?.[0] ?? {})
                        : (reply.unpack()?.[0]?.deepUnpack?.() ?? {});
                    this._adapters.clear();
                    this._devices.clear();
                    for (const [objectPath, interfaces] of Object.entries(entries)) {
                        const adapterProps = interfaces?.[ADAPTER_IFACE];
                        if (adapterProps && 'Powered' in adapterProps)
                            this._adapters.set(objectPath, readBoolProp(adapterProps, 'Powered'));
                        const devProps = interfaces?.[DEVICE_IFACE];
                        if (!devProps)
                            continue;
                        const alias = readStringProp(devProps, 'Alias');
                        const name = readStringProp(devProps, 'Name');
                        this._devices.set(objectPath, {
                            connected: readBoolProp(devProps, 'Connected'),
                            name: alias || name,
                            adapter: deriveAdapterPath(objectPath, devProps),
                            paired: readBoolProp(devProps, 'Paired'),
                            icon: readStringProp(devProps, 'Icon'),
                            address: readStringProp(devProps, 'Address'),
                        });
                    }
                    this._emit();
                } catch {
                    // Fallback: safe GLib.Variant traversal without recursiveUnpack issues
                    try {
                        const dict = reply.get_child_value(0);
                        const count = dict.n_children();
                        this._adapters.clear();
                        this._devices.clear();
                        for (let i = 0; i < count; i++) {
                            const entry = dict.get_child_value(i);
                            const objectPath = entry.get_child_value(0).get_string()[0];
                            const ifaces = entry.get_child_value(1);
                            const adapterProps = ifaces.lookup_value(ADAPTER_IFACE, new GLib.VariantType('a{sv}'));
                            if (adapterProps) {
                                const poweredVar = adapterProps.lookup_value('Powered', new GLib.VariantType('b'));
                                if (poweredVar)
                                    this._adapters.set(objectPath, unpackBoolean(poweredVar));
                            }
                            const devProps = ifaces.lookup_value(DEVICE_IFACE, new GLib.VariantType('a{sv}'));
                            if (!devProps)
                                continue;
                            const connected = unpackBoolean(devProps.lookup_value('Connected', new GLib.VariantType('b')));
                            const alias = unpackString(devProps.lookup_value('Alias', new GLib.VariantType('s')));
                            const name = unpackString(devProps.lookup_value('Name', new GLib.VariantType('s')));
                            const adapter = unpackString(devProps.lookup_value('Adapter', new GLib.VariantType('o')))
                                || deriveAdapterPath(objectPath, null);
                            const paired = unpackBoolean(devProps.lookup_value('Paired', new GLib.VariantType('b')));
                            const icon = unpackString(devProps.lookup_value('Icon', new GLib.VariantType('s')));
                            const address = unpackString(devProps.lookup_value('Address', new GLib.VariantType('s')));
                            this._devices.set(objectPath, {
                                connected,
                                name: alias || name,
                                adapter,
                                paired,
                                icon,
                                address,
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
            if (info?.connected !== true)
                continue;
            if (info.adapter && this._adapters.get(info.adapter) === false)
                continue;
            count += 1;
            if (!deviceName && info.name)
                deviceName = info.name;
        }
        return {
            connected: count > 0,
            count,
            deviceName,
        };
    }

    getControlState() {
        const adapterEntries = [...this._adapters.entries()];
        const hasAdapter = adapterEntries.length > 0;
        const primaryAdapter = hasAdapter ? adapterEntries[0] : null;
        const adapterPath = primaryAdapter ? primaryAdapter[0] : '';
        const powered = adapterEntries.some(([, isOn]) => isOn === true);
        const adapterPending = adapterPath ? this._adapterPending.has(adapterPath) : false;

        const devices = [];
        for (const [path, info] of this._devices.entries()) {
            if (!info || info.paired !== true)
                continue;
            const effectiveConnected = info.connected === true &&
                !(info.adapter && this._adapters.get(info.adapter) === false);
            devices.push({
                path,
                name: info.name || '',
                address: info.address || '',
                icon: info.icon || '',
                paired: true,
                connected: effectiveConnected,
                pending: this._pendingDevices.has(path),
            });
        }

        return {
            hasAdapter,
            adapterPath,
            powered,
            adapterPending,
            devices,
            lastError: this._lastError ? {...this._lastError} : null,
        };
    }

    _resolvePrimaryAdapterPath() {
        const first = this._adapters.keys().next();
        return first.done ? '' : first.value;
    }

    setPowered(powered) {
        const bus = this._bus;
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;

        const adapterPath = this._resolvePrimaryAdapterPath();
        if (!adapterPath || this._adapterPending.has(adapterPath))
            return false;

        const targetPowered = Boolean(powered);
        this._lastError = null;
        this._adapterPending.add(adapterPath);
        this._emitControl();

        try {
            bus.call(
                BLUEZ_BUS,
                adapterPath,
                PROPERTIES_IFACE,
                'Set',
                new GLib.Variant('(ssv)', [ADAPTER_IFACE, 'Powered', new GLib.Variant('b', targetPowered)]),
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_WRITE_TIMEOUT_MS,
                this._cancellable,
                (conn, res) => {
                    this._adapterPending.delete(adapterPath);
                    if (this._disposed)
                        return;
                    try {
                        conn.call_finish(res);
                        this._lastError = null;
                        if (this._adapters.has(adapterPath))
                            this._adapters.set(adapterPath, targetPowered);
                    } catch (err) {
                        // Roll back to last known BlueZ state by leaving _adapters unchanged
                        this._lastError = {
                            message: mapBluezError(err, {action: 'power', powered: targetPowered}),
                            devicePath: '',
                            timestamp: Date.now(),
                        };
                    }
                    this._emit();
                }
            );
            return true;
        } catch (err) {
            this._adapterPending.delete(adapterPath);
            this._lastError = {
                message: mapBluezError(err, {action: 'power', powered: targetPowered}),
                devicePath: '',
                timestamp: Date.now(),
            };
            this._emitControl();
            return false;
        }
    }

    connectDevice(path) {
        return this._callDeviceMethod(path, 'Connect');
    }

    disconnectDevice(path) {
        return this._callDeviceMethod(path, 'Disconnect');
    }

    _callDeviceMethod(path, method) {
        const bus = this._bus;
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;
        if (typeof path !== 'string' || !this._devices.has(path))
            return false;
        if (this._pendingDevices.has(path))
            return false;

        const deviceName = this._devices.get(path)?.name || '';
        const action = method === 'Disconnect' ? 'disconnect' : 'connect';
        this._lastError = null;
        this._pendingDevices.add(path);
        this._emitControl();

        try {
            bus.call(
                BLUEZ_BUS,
                path,
                DEVICE_IFACE,
                method,
                null,
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_WRITE_TIMEOUT_MS,
                this._cancellable,
                (conn, res) => {
                    this._pendingDevices.delete(path);
                    if (this._disposed)
                        return;
                    try {
                        conn.call_finish(res);
                        this._lastError = null;
                        const prev = this._devices.get(path);
                        if (prev) {
                            this._devices.set(path, {
                                ...prev,
                                connected: method === 'Connect',
                            });
                        }
                    } catch (err) {
                        // Roll back to last known BlueZ state by leaving _devices unchanged
                        this._lastError = {
                            message: mapBluezError(err, {action, deviceName}),
                            devicePath: path,
                            timestamp: Date.now(),
                        };
                    }
                    this._emit();
                }
            );
            return true;
        } catch (err) {
            this._pendingDevices.delete(path);
            this._lastError = {
                message: mapBluezError(err, {action, deviceName}),
                devicePath: path,
                timestamp: Date.now(),
            };
            this._emitControl();
            return false;
        }
    }

    _emitControl() {
        if (this._disposed || typeof this._onControlChange !== 'function')
            return;
        const control = this.getControlState();
        const errKey = control.lastError
            ? `${control.lastError.timestamp}:${control.lastError.devicePath}:${control.lastError.message}`
            : '';
        const key = `${control.hasAdapter ? 1 : 0}|${control.adapterPath}|${control.powered ? 1 : 0}|${control.adapterPending ? 1 : 0}|${errKey}|` +
            control.devices.map(d => `${d.path}:${d.name}:${d.icon}:${d.connected ? 1 : 0}:${d.pending ? 1 : 0}`).join(';');
        if (key === this._lastControlKey)
            return;
        this._lastControlKey = key;
        this._onControlChange(control);
    }

    _emit() {
        if (this._disposed)
            return;
        const snapshot = this.getState();
        const compactChanged = !this._lastSnapshot ||
            this._lastSnapshot.connected !== snapshot.connected ||
            this._lastSnapshot.count !== snapshot.count ||
            this._lastSnapshot.deviceName !== snapshot.deviceName;
        if (compactChanged) {
            this._lastSnapshot = snapshot;
            this._onChange?.(snapshot);
        }
        this._emitControl();
    }
}
