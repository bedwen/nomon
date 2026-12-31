/**
 * services/wifiService.js
 *
 * Single responsibility: event-driven NetworkManager D-Bus monitor and control
 * service for Wi-Fi power, visible access points, and saved wireless profiles.
 * Uses Gio.bus_watch_name and signal subscriptions over the system bus — zero
 * polling, zero synchronous I/O, never reads or stores Wi-Fi passwords/secrets,
 * and guarantees strict ResourceTracker cleanup.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    clampWifiStrength,
    decodeWifiSsid,
    isProtectedAccessPoint,
    resolveWifiStatusIcon,
} from '../logic/wifiLogic.js';

const NM_BUS = 'org.freedesktop.NetworkManager';
const NM_PATH = '/org/freedesktop/NetworkManager';
const NM_IFACE = 'org.freedesktop.NetworkManager';
const NM_DEVICE_IFACE = 'org.freedesktop.NetworkManager.Device';
const NM_WIRELESS_IFACE = 'org.freedesktop.NetworkManager.Device.Wireless';
const NM_AP_IFACE = 'org.freedesktop.NetworkManager.AccessPoint';
const NM_SETTINGS_PATH = '/org/freedesktop/NetworkManager/Settings';
const NM_SETTINGS_IFACE = 'org.freedesktop.NetworkManager.Settings';
const NM_SETTINGS_CONN_IFACE = 'org.freedesktop.NetworkManager.Settings.Connection';
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

const NM_DEVICE_TYPE_WIFI = 2;
const NM_EMPTY_PATH = '/';
const DBUS_READ_TIMEOUT_MS = 3000;
const DBUS_WRITE_TIMEOUT_MS = 10000;
const EMIT_COALESCE_MS = 16;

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

function readBoolProp(props, key, fallback = false) {
    if (!props || !(key in props))
        return fallback;
    return unwrapVariant(props[key]) === true;
}

function readNumberProp(props, key, fallback = 0) {
    if (!props || !(key in props))
        return fallback;
    const val = Number(unwrapVariant(props[key]));
    return Number.isFinite(val) ? val : fallback;
}

function readStringProp(props, key) {
    if (!props || !(key in props))
        return '';
    const val = unwrapVariant(props[key]);
    return typeof val === 'string' ? val.trim() : '';
}

function readPathProp(props, key) {
    const path = readStringProp(props, key);
    return path && path !== NM_EMPTY_PATH ? path : '';
}

function readPathListProp(props, key) {
    if (!props || !(key in props))
        return [];
    const val = unwrapVariant(props[key]);
    if (!Array.isArray(val))
        return [];
    return val.filter(item => typeof item === 'string' && item.length > 0 && item !== NM_EMPTY_PATH);
}

function unpackFirst(reply) {
    if (!reply)
        return null;
    const unpacked = unwrapVariant(reply);
    if (Array.isArray(unpacked))
        return unpacked[0];
    return unpacked;
}

function defaultLaunchWifiSettings() {
    try {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.NONE,
        });
        launcher.spawnv(['gnome-control-center', 'wifi']);
        return true;
    } catch {
        return false;
    }
}

export class WifiService {
    constructor(tracker, onChange, {
        bus = null,
        watchName = null,
        unwatchName = null,
        onControlChange = null,
        launchSettings = null,
    } = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._onControlChange = onControlChange;
        this._bus = bus;
        this._watchNameFn = typeof watchName === 'function' ? watchName : Gio.bus_watch_name;
        this._unwatchNameFn = typeof unwatchName === 'function' ? unwatchName : Gio.bus_unwatch_name;
        this._launchSettingsFn = typeof launchSettings === 'function'
            ? launchSettings
            : defaultLaunchWifiSettings;
        this._cancellable = tracker.createCancellable();

        this._nmAvailable = false;
        this._wirelessEnabled = false;
        this._wirelessHardwareEnabled = true;
        this._powerPending = false;
        this._scanning = false;
        this._pendingApPath = '';
        this._pendingConnectionPath = '';
        this._disconnectPending = false;

        this._wifiDevices = new Map();
        this._accessPoints = new Map();
        this._savedConnections = new Map();
        this._subIds = [];
        this._watchId = 0;
        this._emitSourceId = 0;
        this._lastCompactKey = '';
        this._lastControlKey = '';
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._cancelScheduledEmit();
            this._unwatch();
            this._unsubscribeAll();
            this._wifiDevices.clear();
            this._accessPoints.clear();
            this._savedConnections.clear();
            this._nmAvailable = false;
            this._wirelessEnabled = false;
            this._powerPending = false;
            this._scanning = false;
            this._pendingApPath = '';
            this._pendingConnectionPath = '';
            this._disconnectPending = false;
            this._lastCompactKey = '';
            this._lastControlKey = '';
            this._bus = null;
            this._watchNameFn = null;
            this._unwatchNameFn = null;
            this._launchSettingsFn = null;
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

        // 1. NetworkManager root PropertiesChanged (WirelessEnabled, WirelessHardwareEnabled, Devices)
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            PROPERTIES_IFACE,
            'PropertiesChanged',
            NM_PATH,
            NM_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                try {
                    const unpacked = unwrapVariant(params);
                    const changed = unpacked?.[1];
                    if (!changed || typeof changed !== 'object')
                        return;

                    let shouldEmit = false;
                    if ('WirelessEnabled' in changed) {
                        this._wirelessEnabled = readBoolProp(changed, 'WirelessEnabled');
                        if (!this._wirelessEnabled) {
                            for (const dev of this._wifiDevices.values()) {
                                dev.activeApPath = '';
                                dev.activeConnectionPath = '';
                            }
                        }
                        shouldEmit = true;
                    }
                    if ('WirelessHardwareEnabled' in changed) {
                        this._wirelessHardwareEnabled = readBoolProp(changed, 'WirelessHardwareEnabled', true);
                        shouldEmit = true;
                    }
                    if ('Devices' in changed) {
                        const devicePaths = readPathListProp(changed, 'Devices');
                        this._reconcileDevices(devicePaths);
                    }
                    if (shouldEmit)
                        this._scheduleEmit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        // 2. Wireless device PropertiesChanged (ActiveAccessPoint, AccessPoints)
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            PROPERTIES_IFACE,
            'PropertiesChanged',
            null,
            NM_WIRELESS_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, objectPath, _iface, _signal, params) => {
                if (this._disposed || !objectPath || !this._wifiDevices.has(objectPath))
                    return;
                try {
                    const unpacked = unwrapVariant(params);
                    const changed = unpacked?.[1];
                    if (!changed || typeof changed !== 'object')
                        return;

                    const dev = this._wifiDevices.get(objectPath);
                    let shouldEmit = false;
                    if ('ActiveAccessPoint' in changed) {
                        dev.activeApPath = readPathProp(changed, 'ActiveAccessPoint');
                        if (dev.activeApPath && !this._accessPoints.has(dev.activeApPath))
                            this._loadAccessPoint(dev.activeApPath);
                        shouldEmit = true;
                    }
                    if ('AccessPoints' in changed) {
                        const apPaths = readPathListProp(changed, 'AccessPoints');
                        this._reconcileDeviceAccessPoints(objectPath, apPaths);
                        shouldEmit = true;
                    }
                    if (shouldEmit)
                        this._scheduleEmit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        // 3. Base Device PropertiesChanged (ActiveConnection, State)
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            PROPERTIES_IFACE,
            'PropertiesChanged',
            null,
            NM_DEVICE_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, objectPath, _iface, _signal, params) => {
                if (this._disposed || !objectPath || !this._wifiDevices.has(objectPath))
                    return;
                try {
                    const unpacked = unwrapVariant(params);
                    const changed = unpacked?.[1];
                    if (!changed || typeof changed !== 'object')
                        return;

                    const dev = this._wifiDevices.get(objectPath);
                    if ('ActiveConnection' in changed) {
                        dev.activeConnectionPath = readPathProp(changed, 'ActiveConnection');
                        this._scheduleEmit();
                    }
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        // 4. AccessPoint PropertiesChanged (Strength, Ssid, Flags, WpaFlags, RsnFlags)
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            PROPERTIES_IFACE,
            'PropertiesChanged',
            null,
            NM_AP_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, objectPath, _iface, _signal, params) => {
                if (this._disposed || !objectPath || !this._accessPoints.has(objectPath))
                    return;
                try {
                    const unpacked = unwrapVariant(params);
                    const changed = unpacked?.[1];
                    if (!changed || typeof changed !== 'object')
                        return;

                    const prev = this._accessPoints.get(objectPath);
                    const next = {
                        ...prev,
                        ssid: 'Ssid' in changed ? decodeWifiSsid(unwrapVariant(changed.Ssid)) : prev.ssid,
                        strength: 'Strength' in changed ? clampWifiStrength(unwrapVariant(changed.Strength)) : prev.strength,
                        flags: 'Flags' in changed ? readNumberProp(changed, 'Flags', prev.flags) : prev.flags,
                        wpaFlags: 'WpaFlags' in changed ? readNumberProp(changed, 'WpaFlags', prev.wpaFlags) : prev.wpaFlags,
                        rsnFlags: 'RsnFlags' in changed ? readNumberProp(changed, 'RsnFlags', prev.rsnFlags) : prev.rsnFlags,
                    };
                    next.protected = isProtectedAccessPoint(next);
                    this._accessPoints.set(objectPath, next);
                    this._scheduleEmit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        // 5. AccessPointAdded / AccessPointRemoved on wireless devices
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            NM_WIRELESS_IFACE,
            'AccessPointAdded',
            null,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, devicePath, _iface, _signal, params) => {
                if (this._disposed || !devicePath || !this._wifiDevices.has(devicePath))
                    return;
                try {
                    const apPath = unpackFirst(params);
                    if (typeof apPath !== 'string' || !apPath || apPath === NM_EMPTY_PATH)
                        return;
                    const dev = this._wifiDevices.get(devicePath);
                    dev.accessPointPaths.add(apPath);
                    this._loadAccessPoint(apPath);
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            NM_WIRELESS_IFACE,
            'AccessPointRemoved',
            null,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, devicePath, _iface, _signal, params) => {
                if (this._disposed || !devicePath || !this._wifiDevices.has(devicePath))
                    return;
                try {
                    const apPath = unpackFirst(params);
                    if (typeof apPath !== 'string' || !apPath)
                        return;
                    const dev = this._wifiDevices.get(devicePath);
                    dev.accessPointPaths.delete(apPath);
                    if (dev.activeApPath === apPath)
                        dev.activeApPath = '';
                    this._pruneOrphanAccessPoints();
                    this._scheduleEmit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        // 6. Settings NewConnection / ConnectionRemoved
        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            NM_SETTINGS_IFACE,
            'NewConnection',
            NM_SETTINGS_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                try {
                    const connPath = unpackFirst(params);
                    if (typeof connPath === 'string' && connPath && connPath !== NM_EMPTY_PATH)
                        this._loadSavedConnection(connPath);
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        this._subIds.push(bus.signal_subscribe(
            NM_BUS,
            NM_SETTINGS_IFACE,
            'ConnectionRemoved',
            NM_SETTINGS_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._disposed)
                    return;
                try {
                    const connPath = unpackFirst(params);
                    if (typeof connPath === 'string' && this._savedConnections.delete(connPath))
                        this._scheduleEmit();
                } catch {
                    // Malformed signal payload
                }
            }
        ));

        try {
            this._watchId = this._watchNameFn(
                Gio.BusType.SYSTEM,
                NM_BUS,
                Gio.BusNameWatcherFlags.NONE,
                () => {
                    if (this._disposed)
                        return;
                    this._nmAvailable = true;
                    this._refreshAll();
                },
                () => {
                    if (this._disposed)
                        return;
                    this._nmAvailable = false;
                    this._wirelessEnabled = false;
                    this._powerPending = false;
                    this._scanning = false;
                    this._pendingApPath = '';
                    this._pendingConnectionPath = '';
                    this._disconnectPending = false;
                    this._wifiDevices.clear();
                    this._accessPoints.clear();
                    this._savedConnections.clear();
                    this._flushEmit();
                }
            ) || 0;
        } catch {
            this._nmAvailable = false;
            this._flushEmit();
        }
    }

    _callBus(path, iface, method, params, replyType, timeoutMs, onReply) {
        const bus = this._bus;
        if (!bus || this._disposed || this._cancellable.is_cancelled())
            return false;

        try {
            bus.call(
                NM_BUS,
                path,
                iface,
                method,
                params,
                replyType ? new GLib.VariantType(replyType) : null,
                Gio.DBusCallFlags.NONE,
                timeoutMs,
                this._cancellable,
                (conn, res) => {
                    if (this._disposed || this._cancellable.is_cancelled())
                        return;
                    let reply = null;
                    let error = null;
                    try {
                        reply = conn.call_finish(res);
                    } catch (err) {
                        error = err;
                    }
                    if (this._disposed || this._cancellable.is_cancelled())
                        return;
                    onReply(reply, error);
                }
            );
            return true;
        } catch {
            return false;
        }
    }

    _refreshAll() {
        this._callBus(
            NM_PATH,
            PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [NM_IFACE]),
            '(a{sv})',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply) {
                    this._nmAvailable = false;
                    this._wifiDevices.clear();
                    this._accessPoints.clear();
                    this._flushEmit();
                    return;
                }
                const props = unpackFirst(reply);
                if (!props || typeof props !== 'object')
                    return;

                this._wirelessEnabled = readBoolProp(props, 'WirelessEnabled');
                this._wirelessHardwareEnabled = readBoolProp(props, 'WirelessHardwareEnabled', true);
                const devicePaths = readPathListProp(props, 'Devices');
                this._reconcileDevices(devicePaths);
                this._scheduleEmit();
            }
        );

        this._refreshSavedConnections();
    }

    _reconcileDevices(devicePaths) {
        const nextSet = new Set(devicePaths);
        let removedAny = false;
        for (const existingPath of [...this._wifiDevices.keys()]) {
            if (!nextSet.has(existingPath)) {
                this._wifiDevices.delete(existingPath);
                removedAny = true;
            }
        }
        if (removedAny) {
            this._pruneOrphanAccessPoints();
            this._scheduleEmit();
        }
        for (const devicePath of devicePaths) {
            if (!this._wifiDevices.has(devicePath))
                this._inspectDevice(devicePath);
        }
    }

    _inspectDevice(devicePath) {
        this._callBus(
            devicePath,
            PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [NM_DEVICE_IFACE]),
            '(a{sv})',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply)
                    return;
                const props = unpackFirst(reply);
                if (!props || typeof props !== 'object')
                    return;

                const deviceType = readNumberProp(props, 'DeviceType', 0);
                if (deviceType !== NM_DEVICE_TYPE_WIFI)
                    return;

                const activeConnectionPath = readPathProp(props, 'ActiveConnection');
                if (!this._wifiDevices.has(devicePath)) {
                    this._wifiDevices.set(devicePath, {
                        path: devicePath,
                        activeApPath: '',
                        activeConnectionPath,
                        accessPointPaths: new Set(),
                    });
                } else {
                    this._wifiDevices.get(devicePath).activeConnectionPath = activeConnectionPath;
                }
                this._loadWirelessDevice(devicePath);
                this._scheduleEmit();
            }
        );
    }

    _loadWirelessDevice(devicePath) {
        this._callBus(
            devicePath,
            PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [NM_WIRELESS_IFACE]),
            '(a{sv})',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply || !this._wifiDevices.has(devicePath))
                    return;
                const props = unpackFirst(reply);
                if (!props || typeof props !== 'object')
                    return;

                const dev = this._wifiDevices.get(devicePath);
                dev.activeApPath = readPathProp(props, 'ActiveAccessPoint');
                const apPaths = readPathListProp(props, 'AccessPoints');
                this._reconcileDeviceAccessPoints(devicePath, apPaths);
                if (dev.activeApPath && !this._accessPoints.has(dev.activeApPath))
                    this._loadAccessPoint(dev.activeApPath);
                this._scheduleEmit();
            }
        );
    }

    _reconcileDeviceAccessPoints(devicePath, apPaths) {
        const dev = this._wifiDevices.get(devicePath);
        if (!dev)
            return;
        dev.accessPointPaths = new Set(apPaths);
        this._pruneOrphanAccessPoints();
        for (const apPath of apPaths) {
            if (!this._accessPoints.has(apPath))
                this._loadAccessPoint(apPath);
        }
    }

    _pruneOrphanAccessPoints() {
        const referenced = new Set();
        for (const dev of this._wifiDevices.values()) {
            for (const apPath of dev.accessPointPaths)
                referenced.add(apPath);
            if (dev.activeApPath)
                referenced.add(dev.activeApPath);
        }
        for (const apPath of [...this._accessPoints.keys()]) {
            if (!referenced.has(apPath))
                this._accessPoints.delete(apPath);
        }
    }

    _loadAccessPoint(apPath) {
        if (!apPath || apPath === NM_EMPTY_PATH)
            return;

        this._callBus(
            apPath,
            PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [NM_AP_IFACE]),
            '(a{sv})',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply)
                    return;
                const props = unpackFirst(reply);
                if (!props || typeof props !== 'object')
                    return;

                const ssid = decodeWifiSsid(unwrapVariant(props.Ssid));
                const strength = clampWifiStrength(unwrapVariant(props.Strength));
                const flags = readNumberProp(props, 'Flags', 0);
                const wpaFlags = readNumberProp(props, 'WpaFlags', 0);
                const rsnFlags = readNumberProp(props, 'RsnFlags', 0);

                this._accessPoints.set(apPath, {
                    path: apPath,
                    ssid,
                    strength,
                    flags,
                    wpaFlags,
                    rsnFlags,
                    protected: isProtectedAccessPoint({flags, wpaFlags, rsnFlags}),
                });
                this._scheduleEmit();
            }
        );
    }

    _refreshSavedConnections() {
        this._callBus(
            NM_SETTINGS_PATH,
            NM_SETTINGS_IFACE,
            'ListConnections',
            null,
            '(ao)',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply)
                    return;
                const paths = unpackFirst(reply);
                if (!Array.isArray(paths))
                    return;

                const validPaths = paths.filter(p => typeof p === 'string' && p.length > 0 && p !== NM_EMPTY_PATH);
                const nextSet = new Set(validPaths);
                for (const existing of [...this._savedConnections.keys()]) {
                    if (!nextSet.has(existing))
                        this._savedConnections.delete(existing);
                }
                for (const connPath of validPaths)
                    this._loadSavedConnection(connPath);
            }
        );
    }

    _loadSavedConnection(connPath) {
        // Only read non-secret connection metadata (type, id, uuid, wireless ssid).
        // Never invoke GetSecrets or inspect wireless-security credentials.
        this._callBus(
            connPath,
            NM_SETTINGS_CONN_IFACE,
            'GetSettings',
            null,
            '(a{sa{sv}})',
            DBUS_READ_TIMEOUT_MS,
            (reply, error) => {
                if (error || !reply)
                    return;
                const settings = unpackFirst(reply);
                if (!settings || typeof settings !== 'object')
                    return;

                const connSection = settings.connection;
                const wirelessSection = settings['802-11-wireless'];
                if (!connSection || !wirelessSection)
                    return;

                const type = readStringProp(connSection, 'type');
                if (type !== '802-11-wireless')
                    return;

                const ssid = decodeWifiSsid(unwrapVariant(wirelessSection.ssid));
                if (!ssid)
                    return;

                this._savedConnections.set(connPath, {
                    path: connPath,
                    id: readStringProp(connSection, 'id') || ssid,
                    uuid: readStringProp(connSection, 'uuid'),
                    ssid,
                });
                this._scheduleEmit();
            }
        );
    }

    _resolvePrimaryDevice() {
        for (const dev of this._wifiDevices.values()) {
            if (dev.activeApPath)
                return dev;
        }
        const first = this._wifiDevices.values().next();
        return first.done ? null : first.value;
    }

    getState() {
        const primary = this._resolvePrimaryDevice();
        const available = Boolean(this._nmAvailable && primary && this._wirelessHardwareEnabled);
        const enabled = Boolean(available && this._wirelessEnabled);
        const activeAp = enabled && primary?.activeApPath
            ? (this._accessPoints.get(primary.activeApPath) ?? null)
            : null;
        const connected = Boolean(enabled && (activeAp || primary?.activeConnectionPath));
        const activeSsid = activeAp?.ssid ?? '';
        const strength = activeAp ? activeAp.strength : 0;
        const iconName = resolveWifiStatusIcon({
            available,
            enabled,
            connected,
            strength,
        });

        return {
            available,
            enabled,
            connected,
            activeSsid,
            strength,
            iconName,
        };
    }

    getControlState() {
        const compact = this.getState();
        const primary = this._resolvePrimaryDevice();
        const hasDevice = Boolean(this._nmAvailable && primary);
        const activeApPath = compact.enabled && primary?.activeApPath ? primary.activeApPath : '';
        const activeConnectionPath = compact.enabled && primary?.activeConnectionPath
            ? primary.activeConnectionPath
            : '';

        const accessPoints = [];
        if (compact.enabled) {
            for (const ap of this._accessPoints.values()) {
                if (!ap || !ap.ssid)
                    continue;
                accessPoints.push({
                    path: ap.path,
                    ssid: ap.ssid,
                    strength: ap.strength,
                    flags: ap.flags,
                    wpaFlags: ap.wpaFlags,
                    rsnFlags: ap.rsnFlags,
                    protected: ap.protected,
                });
            }
        }

        const savedConnections = [...this._savedConnections.values()];

        return {
            available: compact.available,
            hasDevice,
            hardwareEnabled: Boolean(this._wirelessHardwareEnabled),
            enabled: compact.enabled,
            connected: compact.connected,
            powerPending: Boolean(this._powerPending),
            scanning: Boolean(this._scanning),
            activeApPath,
            activeConnectionPath,
            activeSsid: compact.activeSsid,
            strength: compact.strength,
            iconName: compact.iconName,
            accessPoints,
            savedConnections,
            pendingApPath: this._pendingApPath,
            pendingConnectionPath: this._pendingConnectionPath,
            disconnectPending: Boolean(this._disconnectPending),
        };
    }

    setEnabled(enabled) {
        const bus = this._bus;
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;
        if (!this._nmAvailable || !this._wirelessHardwareEnabled || this._wifiDevices.size === 0)
            return false;
        if (this._powerPending)
            return false;

        const targetEnabled = Boolean(enabled);
        this._powerPending = true;
        this._flushEmit();

        const started = this._callBus(
            NM_PATH,
            PROPERTIES_IFACE,
            'Set',
            new GLib.Variant('(ssv)', [
                NM_IFACE,
                'WirelessEnabled',
                new GLib.Variant('b', targetEnabled),
            ]),
            null,
            DBUS_WRITE_TIMEOUT_MS,
            (_reply, error) => {
                this._powerPending = false;
                if (!error) {
                    this._wirelessEnabled = targetEnabled;
                    if (!targetEnabled) {
                        for (const dev of this._wifiDevices.values()) {
                            dev.activeApPath = '';
                            dev.activeConnectionPath = '';
                        }
                    }
                }
                this._flushEmit();
            }
        );

        if (!started) {
            this._powerPending = false;
            this._flushEmit();
            return false;
        }
        return true;
    }

    requestScan() {
        const bus = this._bus;
        const primary = this._resolvePrimaryDevice();
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;
        if (!this._nmAvailable || !this._wirelessEnabled || !this._wirelessHardwareEnabled || !primary)
            return false;
        if (this._scanning)
            return false;

        this._scanning = true;
        this._flushEmit();

        const started = this._callBus(
            primary.path,
            NM_WIRELESS_IFACE,
            'RequestScan',
            new GLib.Variant('(a{sv})', [{}]),
            null,
            DBUS_WRITE_TIMEOUT_MS,
            () => {
                this._scanning = false;
                this._loadWirelessDevice(primary.path);
                this._flushEmit();
            }
        );

        if (!started) {
            this._scanning = false;
            this._flushEmit();
            return false;
        }
        return true;
    }

    activateSavedConnection(connectionPath, apPath = NM_EMPTY_PATH) {
        const bus = this._bus;
        const primary = this._resolvePrimaryDevice();
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;
        if (!this._nmAvailable || !this._wirelessEnabled || !primary)
            return false;
        if (typeof connectionPath !== 'string' || !connectionPath || connectionPath === NM_EMPTY_PATH)
            return false;
        if (this._pendingConnectionPath || this._pendingApPath || this._disconnectPending)
            return false;

        const targetAp = typeof apPath === 'string' && apPath ? apPath : NM_EMPTY_PATH;
        this._pendingConnectionPath = connectionPath;
        this._pendingApPath = targetAp !== NM_EMPTY_PATH ? targetAp : '';
        this._flushEmit();

        const started = this._callBus(
            NM_PATH,
            NM_IFACE,
            'ActivateConnection',
            new GLib.Variant('(ooo)', [connectionPath, primary.path, targetAp]),
            '(o)',
            DBUS_WRITE_TIMEOUT_MS,
            (reply, error) => {
                this._pendingConnectionPath = '';
                this._pendingApPath = '';
                if (!error) {
                    const activeConnPath = unpackFirst(reply);
                    if (typeof activeConnPath === 'string' && activeConnPath && activeConnPath !== NM_EMPTY_PATH)
                        primary.activeConnectionPath = activeConnPath;
                    if (targetAp !== NM_EMPTY_PATH)
                        primary.activeApPath = targetAp;
                }
                this._flushEmit();
            }
        );

        if (!started) {
            this._pendingConnectionPath = '';
            this._pendingApPath = '';
            this._flushEmit();
            return false;
        }
        return true;
    }

    disconnectActive() {
        const bus = this._bus;
        const primary = this._resolvePrimaryDevice();
        if (this._disposed || !bus || this._cancellable.is_cancelled())
            return false;
        if (!this._nmAvailable || !primary)
            return false;
        if (!primary.activeConnectionPath && !primary.activeApPath)
            return false;
        if (this._disconnectPending || this._pendingConnectionPath || this._pendingApPath)
            return false;

        this._disconnectPending = true;
        this._pendingApPath = primary.activeApPath || '';
        this._flushEmit();

        const useDeactivate = Boolean(primary.activeConnectionPath);
        const started = useDeactivate
            ? this._callBus(
                NM_PATH,
                NM_IFACE,
                'DeactivateConnection',
                new GLib.Variant('(o)', [primary.activeConnectionPath]),
                null,
                DBUS_WRITE_TIMEOUT_MS,
                (_reply, error) => {
                    this._disconnectPending = false;
                    this._pendingApPath = '';
                    if (!error) {
                        primary.activeConnectionPath = '';
                        primary.activeApPath = '';
                    }
                    this._flushEmit();
                }
            )
            : this._callBus(
                primary.path,
                NM_DEVICE_IFACE,
                'Disconnect',
                null,
                null,
                DBUS_WRITE_TIMEOUT_MS,
                (_reply, error) => {
                    this._disconnectPending = false;
                    this._pendingApPath = '';
                    if (!error) {
                        primary.activeConnectionPath = '';
                        primary.activeApPath = '';
                    }
                    this._flushEmit();
                }
            );

        if (!started) {
            this._disconnectPending = false;
            this._pendingApPath = '';
            this._flushEmit();
            return false;
        }
        return true;
    }

    openWifiSettings() {
        if (this._disposed)
            return false;
        return Boolean(this._launchSettingsFn?.());
    }

    _cancelScheduledEmit() {
        if (!this._emitSourceId)
            return;
        const id = this._emitSourceId;
        this._emitSourceId = 0;
        this._tracker?.removeSource(id);
    }

    _scheduleEmit() {
        if (this._disposed || !this._tracker || this._emitSourceId)
            return;
        this._emitSourceId = this._tracker.timeout(EMIT_COALESCE_MS, () => {
            this._emitSourceId = 0;
            if (this._disposed)
                return false;
            this._emit();
            return false;
        });
    }

    _flushEmit() {
        this._cancelScheduledEmit();
        if (this._disposed)
            return;
        this._emit();
    }

    _emitControl() {
        if (this._disposed || typeof this._onControlChange !== 'function')
            return;
        const control = this.getControlState();
        const key = `${control.available ? 1 : 0}|${control.enabled ? 1 : 0}|${control.hardwareEnabled ? 1 : 0}|` +
            `${control.powerPending ? 1 : 0}|${control.scanning ? 1 : 0}|${control.disconnectPending ? 1 : 0}|` +
            `${control.activeApPath}|${control.activeConnectionPath}|${control.pendingApPath}|${control.pendingConnectionPath}|` +
            control.accessPoints
                .map(ap => `${ap.path}:${ap.ssid}:${ap.strength}:${ap.protected ? 1 : 0}`)
                .sort()
                .join(';') + '|' +
            control.savedConnections
                .map(c => `${c.path}:${c.ssid}`)
                .sort()
                .join(';');
        if (key === this._lastControlKey)
            return;
        this._lastControlKey = key;
        this._onControlChange(control);
    }

    _emit() {
        if (this._disposed)
            return;
        const compact = this.getState();
        const compactKey = `${compact.available ? 1 : 0}|${compact.enabled ? 1 : 0}|` +
            `${compact.connected ? 1 : 0}|${compact.activeSsid}|${compact.strength}|${compact.iconName}`;
        if (compactKey !== this._lastCompactKey) {
            this._lastCompactKey = compactKey;
            this._onChange?.(compact);
        }
        this._emitControl();
    }
}
