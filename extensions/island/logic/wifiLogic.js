/**
 * logic/wifiLogic.js
 *
 * Pure helpers for Wi-Fi signal icon resolution, SSID decoding, access-point
 * deduplication and sorting, saved-connection matching, and accessibility
 * labeling. Zero GI, Shell, or UI imports.
 */

export const DEFAULT_WIFI_ICON = 'network-wireless-signal-excellent-symbolic';
export const WIFI_OFFLINE_ICON = 'network-wireless-offline-symbolic';

const NM_AP_FLAG_PRIVACY = 0x1;

const utf8Decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;

/**
 * Clamps a raw signal strength value into an integer percentage [0..100].
 *
 * @param {number|string|null|undefined} strength
 * @returns {number}
 */
export function clampWifiStrength(strength) {
    const num = Number(strength);
    if (!Number.isFinite(num))
        return 0;
    return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Decodes a NetworkManager SSID byte array, Uint8Array, or string into a
 * clean display string. Returns '' for hidden or empty SSIDs.
 *
 * @param {Uint8Array|number[]|string|null|undefined} rawSsid
 * @returns {string}
 */
export function decodeWifiSsid(rawSsid) {
    if (typeof rawSsid === 'string')
        return rawSsid.replace(/\0/g, '').trim();

    if (!rawSsid || typeof rawSsid.length !== 'number' || rawSsid.length === 0)
        return '';

    let bytes;
    if (rawSsid instanceof Uint8Array) {
        bytes = rawSsid;
    } else if (Array.isArray(rawSsid)) {
        bytes = new Uint8Array(rawSsid.map(b => Number(b) & 0xff));
    } else {
        return '';
    }

    if (bytes.length === 0)
        return '';

    let text = '';
    if (utf8Decoder) {
        try {
            text = utf8Decoder.decode(bytes);
        } catch {
            text = '';
        }
    }
    if (!text) {
        let fallback = '';
        for (let i = 0; i < bytes.length; i++) {
            const code = bytes[i];
            if (code !== 0)
                fallback += String.fromCharCode(code);
        }
        text = fallback;
    }

    return text.replace(/\0/g, '').trim();
}

/**
 * Determines whether a NetworkManager AccessPoint requires authentication or
 * encryption based on its Flags, WpaFlags, and RsnFlags bitmasks.
 *
 * @param {{flags?: number, wpaFlags?: number, rsnFlags?: number}} [ap]
 * @returns {boolean}
 */
export function isProtectedAccessPoint({flags = 0, wpaFlags = 0, rsnFlags = 0} = {}) {
    const f = Number(flags) || 0;
    const wpa = Number(wpaFlags) || 0;
    const rsn = Number(rsnFlags) || 0;
    return (f & NM_AP_FLAG_PRIVACY) !== 0 || wpa > 0 || rsn > 0;
}

/**
 * Resolves a GNOME symbolic icon name from a numeric signal strength [0..100].
 * Returns `network-wireless-offline-symbolic` when strength is null/undefined/NaN
 * or negative.
 *
 * @param {number|null|undefined} strength
 * @returns {string}
 */
export function resolveWifiSignalIcon(strength) {
    if (strength === null || strength === undefined || strength === '')
        return WIFI_OFFLINE_ICON;
    const num = Number(strength);
    if (!Number.isFinite(num) || num < 0)
        return WIFI_OFFLINE_ICON;
    const clamped = clampWifiStrength(num);
    if (clamped >= 80)
        return 'network-wireless-signal-excellent-symbolic';
    if (clamped >= 55)
        return 'network-wireless-signal-good-symbolic';
    if (clamped >= 30)
        return 'network-wireless-signal-ok-symbolic';
    if (clamped > 0)
        return 'network-wireless-signal-weak-symbolic';
    return 'network-wireless-signal-none-symbolic';
}

/**
 * Resolves the top-level symbolic icon for the Wi-Fi quick toggle button and
 * optional compact pill indicator.
 *
 * @param {{available?: boolean, enabled?: boolean, connected?: boolean, strength?: number}} [state]
 * @returns {string}
 */
export function resolveWifiStatusIcon({
    available = true,
    enabled = false,
    connected = false,
    strength = 0,
} = {}) {
    if (!available || !enabled)
        return WIFI_OFFLINE_ICON;
    if (!connected)
        return 'network-wireless-signal-none-symbolic';
    return resolveWifiSignalIcon(strength);
}

/**
 * Finds a matching saved wireless connection profile for a given SSID.
 *
 * @param {string} ssid
 * @param {Array<{path?: string, id?: string, ssid?: string, uuid?: string}>} [savedConnections]
 * @returns {{path: string, id: string, ssid: string, uuid: string}|null}
 */
export function matchSavedConnection(ssid, savedConnections = []) {
    if (typeof ssid !== 'string' || !ssid.trim() || !Array.isArray(savedConnections))
        return null;
    const target = ssid.trim();
    for (const conn of savedConnections) {
        if (!conn || typeof conn.path !== 'string' || !conn.path)
            continue;
        const connSsid = decodeWifiSsid(conn.ssid);
        if (connSsid && connSsid === target) {
            return {
                path: conn.path,
                id: typeof conn.id === 'string' && conn.id.trim() ? conn.id.trim() : target,
                ssid: connSsid,
                uuid: typeof conn.uuid === 'string' ? conn.uuid.trim() : '',
            };
        }
    }
    return null;
}

/**
 * Builds an accessibility label for the compact Wi-Fi toggle button.
 *
 * @param {{enabled?: boolean, expanded?: boolean, connected?: boolean, activeSsid?: string, strength?: number}} [state]
 * @returns {string}
 */
export function buildWifiToggleAccessibleName({
    enabled = false,
    expanded = false,
    connected = false,
    activeSsid = '',
    strength = 0,
} = {}) {
    const action = expanded ? 'Hide' : 'Show';
    if (!enabled)
        return `${action} Wi-Fi controls (off)`;
    if (connected && activeSsid) {
        const pct = clampWifiStrength(strength);
        return `${action} Wi-Fi controls (connected to ${activeSsid}, ${pct}%)`;
    }
    if (connected)
        return `${action} Wi-Fi controls (connected)`;
    return `${action} Wi-Fi controls (disconnected)`;
}

/**
 * Builds an accessibility label for a single Wi-Fi network row inside the drawer.
 *
 * @param {{ssid?: string, strength?: number, active?: boolean, saved?: boolean, protected?: boolean, pending?: boolean}} [network]
 * @returns {string}
 */
export function buildWifiNetworkAccessibleName({
    ssid = '',
    strength = 0,
    active = false,
    saved = false,
    protected: isProtected = false,
    pending = false,
} = {}) {
    const name = ssid || 'Wi-Fi network';
    const pct = clampWifiStrength(strength);
    if (pending)
        return `${name} (${active ? 'disconnecting' : 'connecting'})`;
    if (active)
        return `Disconnect from ${name} (connected, ${pct}% signal)`;
    if (saved)
        return `Connect to saved network ${name} (${pct}% signal)`;
    if (isProtected)
        return `Open Wi-Fi settings for protected network ${name} (${pct}% signal)`;
    return `Open Wi-Fi settings for ${name} (${pct}% signal)`;
}

/**
 * Deduplicates visible access points by SSID (retaining the active AP when
 * present, otherwise the strongest signal), enriches each network with saved
 * connection info, symbolic signal icon, and accessibility name, and sorts:
 * active first, then strongest signal descending, then alphabetical by SSID.
 *
 * @param {Array<object>} accessPoints
 * @param {object} [options]
 * @param {string} [options.activeApPath='']
 * @param {string} [options.activeSsid='']
 * @param {Array<object>} [options.savedConnections=[]]
 * @param {string} [options.pendingApPath='']
 * @param {string} [options.pendingConnectionPath='']
 * @returns {Array<{
 *   path: string,
 *   ssid: string,
 *   strength: number,
 *   active: boolean,
 *   saved: boolean,
 *   savedConnectionPath: string,
 *   protected: boolean,
 *   pending: boolean,
 *   iconName: string,
 *   accessibleName: string,
 * }>}
 */
export function prepareWifiNetworks(accessPoints = [], {
    activeApPath = '',
    activeSsid = '',
    savedConnections = [],
    pendingApPath = '',
    pendingConnectionPath = '',
} = {}) {
    if (!Array.isArray(accessPoints) || accessPoints.length === 0)
        return [];

    const normalizedActiveSsid = decodeWifiSsid(activeSsid);
    const bySsid = new Map();

    for (const ap of accessPoints) {
        if (!ap || typeof ap.path !== 'string' || !ap.path)
            continue;
        const ssid = decodeWifiSsid(ap.ssid);
        if (!ssid)
            continue;

        const strength = clampWifiStrength(ap.strength);
        const isProtected = typeof ap.protected === 'boolean'
            ? ap.protected
            : isProtectedAccessPoint(ap);
        const isActive = (Boolean(activeApPath) && ap.path === activeApPath) ||
            (Boolean(normalizedActiveSsid) && ssid === normalizedActiveSsid);

        const existing = bySsid.get(ssid);
        if (!existing) {
            bySsid.set(ssid, {
                path: ap.path,
                ssid,
                strength,
                active: isActive,
                protected: isProtected,
            });
            continue;
        }

        const preferCurrent = (isActive && !existing.active) ||
            (isActive === existing.active && strength > existing.strength);
        if (preferCurrent) {
            bySsid.set(ssid, {
                path: ap.path,
                ssid,
                strength,
                active: isActive,
                protected: isProtected || existing.protected,
            });
        } else if (isProtected && !existing.protected) {
            existing.protected = true;
        }
    }

    const prepared = [];
    for (const entry of bySsid.values()) {
        const matched = matchSavedConnection(entry.ssid, savedConnections);
        const savedConnectionPath = matched?.path ?? '';
        const saved = Boolean(savedConnectionPath);
        const pending = (Boolean(pendingApPath) && pendingApPath === entry.path) ||
            (Boolean(pendingConnectionPath) && Boolean(savedConnectionPath) && pendingConnectionPath === savedConnectionPath);
        const iconName = resolveWifiSignalIcon(entry.strength);

        prepared.push({
            path: entry.path,
            ssid: entry.ssid,
            strength: entry.strength,
            active: entry.active,
            saved,
            savedConnectionPath,
            protected: entry.protected,
            pending,
            iconName,
            accessibleName: buildWifiNetworkAccessibleName({
                ssid: entry.ssid,
                strength: entry.strength,
                active: entry.active,
                saved,
                protected: entry.protected,
                pending,
            }),
        });
    }

    return prepared.sort((a, b) => {
        if (a.active !== b.active)
            return a.active ? -1 : 1;
        if (a.strength !== b.strength)
            return b.strength - a.strength;
        return a.ssid.localeCompare(b.ssid, undefined, {sensitivity: 'base'});
    });
}
