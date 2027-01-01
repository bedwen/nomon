/**
 * logic/bluetoothLogic.js
 *
 * Pure helpers for filtering, sorting, icon mapping, and accessibility
 * labeling of paired Bluetooth devices and controls.
 * Zero GI, Shell, or UI imports.
 */

export const DEFAULT_BLUETOOTH_ICON = 'bluetooth-active-symbolic';

const ICON_MAP = Object.freeze({
    'audio-headphones': 'audio-headphones-symbolic',
    'audio-headset': 'audio-headset-symbolic',
    'audio-card': 'audio-speakers-symbolic',
    'audio-speakers': 'audio-speakers-symbolic',
    'input-keyboard': 'input-keyboard-symbolic',
    'input-mouse': 'input-mouse-symbolic',
    'input-gaming': 'input-gaming-symbolic',
    'input-tablet': 'input-tablet-symbolic',
    phone: 'phone-symbolic',
    computer: 'computer-symbolic',
});

/**
 * Maps a BlueZ device `Icon` hint to a GNOME symbolic icon name.
 *
 * @param {string|null|undefined} rawIcon
 * @returns {string}
 */
export function resolveBluetoothDeviceIcon(rawIcon) {
    if (typeof rawIcon !== 'string')
        return DEFAULT_BLUETOOTH_ICON;
    const key = rawIcon.trim().toLowerCase().replace(/-symbolic$/, '');
    if (!key)
        return DEFAULT_BLUETOOTH_ICON;
    if (ICON_MAP[key])
        return ICON_MAP[key];
    if (key.includes('headphone'))
        return 'audio-headphones-symbolic';
    if (key.includes('headset'))
        return 'audio-headset-symbolic';
    if (key.includes('keyboard'))
        return 'input-keyboard-symbolic';
    if (key.includes('mouse'))
        return 'input-mouse-symbolic';
    return DEFAULT_BLUETOOTH_ICON;
}

/**
 * Builds an accessibility label for a paired Bluetooth device row button.
 *
 * @param {{name?: string, connected?: boolean, pending?: boolean}} device
 * @returns {string}
 */
export function buildBluetoothDeviceAccessibleName({name = '', connected = false, pending = false} = {}) {
    const label = name || 'Bluetooth device';
    if (pending)
        return `${label} (${connected ? 'disconnecting' : 'connecting'})`;
    return connected
        ? `Disconnect ${label} (connected)`
        : `Connect ${label}`;
}

/**
 * Builds an accessibility label for the compact Bluetooth drawer toggle button.
 *
 * @param {{powered?: boolean, expanded?: boolean, connectedCount?: number, deviceName?: string}} [state]
 * @returns {string}
 */
export function buildBluetoothToggleAccessibleName({
    powered = false,
    expanded = false,
    connectedCount = 0,
    deviceName = '',
} = {}) {
    const action = expanded ? 'Hide' : 'Show';
    if (!powered)
        return `${action} Bluetooth controls (off)`;
    if (connectedCount === 1 && deviceName)
        return `${action} Bluetooth controls (connected: ${deviceName})`;
    if (connectedCount > 1)
        return `${action} Bluetooth controls (${connectedCount} connected)`;
    return `${action} Bluetooth controls (on)`;
}

/**
 * Filters devices to paired entries (`paired === true`), sorts connected devices
 * first then alphabetically by display name, and attaches symbolic icons and
 * accessibility labels.
 *
 * @param {Array<object>} devices
 * @returns {Array<{path: string, name: string, address: string, iconName: string, paired: boolean, connected: boolean, pending: boolean, accessibleName: string}>}
 */
export function preparePairedBluetoothDevices(devices = []) {
    if (!Array.isArray(devices) || devices.length === 0)
        return [];

    return devices
        .filter(dev => dev && dev.paired === true && typeof dev.path === 'string' && dev.path.length > 0)
        .map(dev => {
            const name = (typeof dev.name === 'string' && dev.name.trim())
                ? dev.name.trim()
                : (typeof dev.address === 'string' && dev.address.trim() ? dev.address.trim() : 'Bluetooth Device');
            const connected = Boolean(dev.connected);
            const pending = Boolean(dev.pending);
            return {
                path: dev.path,
                name,
                address: typeof dev.address === 'string' ? dev.address.trim() : '',
                iconName: resolveBluetoothDeviceIcon(dev.icon),
                paired: true,
                connected,
                pending,
                accessibleName: buildBluetoothDeviceAccessibleName({name, connected, pending}),
            };
        })
        .sort((a, b) => {
            if (a.connected !== b.connected)
                return a.connected ? -1 : 1;
            return a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});
        });
}

/**
 * Maps a raw BlueZ / D-Bus error into a concise, user-friendly message without
 * ever leaking raw D-Bus exception names or internal object paths.
 *
 * @param {unknown} error
 * @param {object} [context]
 * @param {'connect'|'disconnect'|'power'} [context.action='connect']
 * @param {string} [context.deviceName='']
 * @param {boolean} [context.powered=false]
 * @returns {string}
 */
export function mapBluezError(error, {
    action = 'connect',
    deviceName = '',
    powered = false,
} = {}) {
    const raw = typeof error === 'string'
        ? error
        : String(error?.message ?? error ?? '');
    const lower = raw.toLowerCase();
    const safeName = typeof deviceName === 'string' ? deviceName.trim() : '';

    if (lower.includes('notready') || lower.includes('not ready'))
        return 'Bluetooth adapter is not ready.';

    if (lower.includes('serviceunknown') || lower.includes('namehasnoowner'))
        return 'Bluetooth service is unavailable.';

    if (lower.includes('inprogress') || lower.includes('in progress'))
        return 'Another Bluetooth operation is already in progress.';

    if (
        lower.includes('authenticationfailed') ||
        lower.includes('authenticationrejected') ||
        lower.includes('authenticationcanceled') ||
        lower.includes('authentication failed')
    ) {
        return safeName
            ? `Authentication failed for ${safeName}.`
            : 'Bluetooth authentication failed.';
    }

    if (lower.includes('doesnotexist') || lower.includes('unknownobject')) {
        return safeName
            ? `${safeName} is no longer available.`
            : 'Bluetooth device is no longer available.';
    }

    if (lower.includes('notauthorized') || lower.includes('accessdenied') || lower.includes('permissiondenied'))
        return 'Bluetooth action was not authorized.';

    if (lower.includes('notsupported') || lower.includes('notpermitted'))
        return 'This Bluetooth action is not supported.';

    if (
        lower.includes('timeout') ||
        lower.includes('timedout') ||
        lower.includes('timed out') ||
        lower.includes('noreply')
    ) {
        if (action === 'power')
            return powered ? 'Timed out turning Bluetooth on.' : 'Timed out turning Bluetooth off.';
        if (action === 'disconnect') {
            return safeName
                ? `Timed out disconnecting from ${safeName}.`
                : 'Timed out disconnecting Bluetooth device.';
        }
        return safeName
            ? `Could not connect to ${safeName}. Check that it is powered on.`
            : 'Could not connect to device. Check that it is powered on.';
    }

    if (action === 'power')
        return powered ? 'Could not turn Bluetooth on.' : 'Could not turn Bluetooth off.';

    if (action === 'disconnect') {
        return safeName
            ? `Could not disconnect from ${safeName}.`
            : 'Could not disconnect Bluetooth device.';
    }

    return safeName
        ? `Could not connect to ${safeName}. Check that it is powered on.`
        : 'Could not connect to device. Check that it is powered on.';
}
