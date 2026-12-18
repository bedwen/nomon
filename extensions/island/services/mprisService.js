/**
 * services/mprisService.js
 *
 * Single responsibility: asynchronous, event-driven multi-player MPRIS2 D-Bus
 * media monitor, capability tracker, and playback command dispatcher (zero polling).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_NAMESPACE = 'org.mpris.MediaPlayer2';
const MPRIS_PREFIX = `${MPRIS_NAMESPACE}.`;
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

const RELEVANT_INVALIDATED_PROPS = new Set([
    'PlaybackStatus',
    'Metadata',
    'CanControl',
    'CanGoNext',
    'CanGoPrevious',
    'CanPlay',
    'CanPause',
]);

function unwrapVariant(value) {
    return value && typeof value.deepUnpack === 'function' ? value.deepUnpack() : value;
}

function parseOptionalBool(value, fallback) {
    const unwrapped = unwrapVariant(value);
    return typeof unwrapped === 'boolean' ? unwrapped : fallback;
}

function parseMicroseconds(value) {
    const unwrapped = unwrapVariant(value);
    if (typeof unwrapped === 'number' && Number.isFinite(unwrapped) && unwrapped >= 0)
        return Math.trunc(unwrapped);
    if (typeof unwrapped === 'bigint' && unwrapped >= 0n)
        return Number(unwrapped);
    return null;
}

/**
 * Derives a human-readable fallback player identity from an MPRIS2 bus name.
 * Example: "org.mpris.MediaPlayer2.firefox.instance_1_23" -> "Firefox".
 */
export function derivePlayerIdentity(busName) {
    if (typeof busName !== 'string' || !busName)
        return 'Media Player';

    let suffix = busName.startsWith(MPRIS_PREFIX)
        ? busName.slice(MPRIS_PREFIX.length)
        : busName;

    const instanceIdx = suffix.indexOf('.instance');
    if (instanceIdx > 0)
        suffix = suffix.slice(0, instanceIdx);

    const base = suffix.split('.').filter(Boolean)[0] ?? '';
    if (!base)
        return 'Media Player';

    return base.charAt(0).toUpperCase() + base.slice(1);
}

export class MprisService {
    constructor(tracker, onChange, {bus = Gio.DBus.session} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._bus = bus;
        this._cancellable = tracker.createCancellable();
        this._players = new Map();
        this._activeBusName = null;
        this._selectedBusName = null;
        this._nameOwnerSubId = 0;

        this._init();
    }

    _init() {
        if (!this._bus)
            return;

        this._nameOwnerSubId = this._bus.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            MPRIS_NAMESPACE,
            Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;

                if (newOwner && !oldOwner) {
                    this._addPlayer(name);
                } else if (!newOwner && oldOwner) {
                    this._removePlayer(name);
                } else if (newOwner && oldOwner && newOwner !== oldOwner) {
                    this._removePlayer(name);
                    this._addPlayer(name);
                }
            }
        );

        this._tracker.addCleanup(() => {
            if (this._nameOwnerSubId) {
                this._bus.signal_unsubscribe(this._nameOwnerSubId);
                this._nameOwnerSubId = 0;
            }
            this._disposeAllPlayers();
        });

        this._bus.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            GLib.VariantType.new('(as)'),
            Gio.DBusCallFlags.NONE,
            3000,
            this._cancellable,
            (conn, res) => {
                try {
                    const reply = conn.call_finish(res);
                    const [names] = reply.deepUnpack();
                    for (const name of names) {
                        if (name.startsWith(MPRIS_PREFIX))
                            this._addPlayer(name);
                    }
                } catch {
                    // Cancelled or D-Bus unavailable
                }
            }
        );
    }

    _addPlayer(busName) {
        if (this._tracker.disposed || this._players.has(busName))
            return;

        const scope = this._tracker.createScope();
        const cancellable = scope.createCancellable();

        const entry = {
            busName,
            scope,
            cancellable,
            propSubId: 0,
            identity: derivePlayerIdentity(busName),
            status: 'Stopped',
            title: '',
            artist: '',
            artUrl: '',
            canControl: true,
            canGoNext: true,
            canGoPrevious: true,
            canPlay: true,
            canPause: true,
            canRaise: false,
            position: null,
            length: null,
            updatedAt: GLib.get_monotonic_time(),
        };

        entry.propSubId = this._bus.signal_subscribe(
            busName,
            DBUS_PROPERTIES_IFACE,
            'PropertiesChanged',
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (scope.disposed)
                    return;

                const [ifaceName, changedProps, invalidatedProps] = params.deepUnpack();
                if (ifaceName !== MPRIS_PLAYER_IFACE)
                    return;

                const changed = this._applyPlayerProperties(entry, changedProps);
                const invalidatedRelevant = Array.isArray(invalidatedProps) &&
                    invalidatedProps.some(prop => RELEVANT_INVALIDATED_PROPS.has(prop));

                if (changed)
                    this._emitState();

                if (invalidatedRelevant)
                    this._fetchPlayerProperties(entry);
            }
        );

        scope.addCleanup(() => {
            if (entry.propSubId) {
                this._bus.signal_unsubscribe(entry.propSubId);
                entry.propSubId = 0;
            }
        });

        this._players.set(busName, entry);
        this._fetchPlayerProperties(entry);
        this._fetchRootProperties(entry);
    }

    _fetchPlayerProperties(entry) {
        if (entry.scope.disposed || !this._players.has(entry.busName))
            return;

        this._bus.call(
            entry.busName,
            MPRIS_PATH,
            DBUS_PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [MPRIS_PLAYER_IFACE]),
            GLib.VariantType.new('(a{sv})'),
            Gio.DBusCallFlags.NONE,
            3000,
            entry.cancellable,
            (conn, res) => {
                let reply;
                try {
                    reply = conn.call_finish(res);
                } catch {
                    return;
                }

                if (entry.scope.disposed || !this._players.has(entry.busName))
                    return;

                const [props] = reply.deepUnpack();
                this._applyPlayerProperties(entry, props);
                this._emitState();
            }
        );
    }

    _fetchRootProperties(entry) {
        if (entry.scope.disposed || !this._players.has(entry.busName))
            return;

        this._bus.call(
            entry.busName,
            MPRIS_PATH,
            DBUS_PROPERTIES_IFACE,
            'GetAll',
            new GLib.Variant('(s)', [MPRIS_NAMESPACE]),
            GLib.VariantType.new('(a{sv})'),
            Gio.DBusCallFlags.NONE,
            3000,
            entry.cancellable,
            (conn, res) => {
                let reply;
                try {
                    reply = conn.call_finish(res);
                } catch {
                    return;
                }

                if (entry.scope.disposed || !this._players.has(entry.busName))
                    return;

                const [props] = reply.deepUnpack();
                if (this._applyRootProperties(entry, props) && this._isEligibleEntry(entry))
                    this._emitState();
            }
        );
    }

    _removePlayer(busName) {
        const entry = this._players.get(busName);
        if (!entry)
            return;

        this._players.delete(busName);
        entry.scope.dispose();

        if (this._selectedBusName === busName)
            this._selectedBusName = null;
        if (this._activeBusName === busName)
            this._activeBusName = null;

        this._emitState();
    }

    _applyRootProperties(entry, props) {
        if (!props || typeof props !== 'object')
            return false;

        let changed = false;

        if (Object.prototype.hasOwnProperty.call(props, 'Identity')) {
            const rawIdentity = unwrapVariant(props['Identity']);
            const nextIdentity = typeof rawIdentity === 'string' && rawIdentity.trim()
                ? rawIdentity.trim()
                : derivePlayerIdentity(entry.busName);
            if (nextIdentity !== entry.identity) {
                entry.identity = nextIdentity;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanRaise')) {
            const nextCanRaise = parseOptionalBool(props['CanRaise'], false);
            if (nextCanRaise !== entry.canRaise) {
                entry.canRaise = nextCanRaise;
                changed = true;
            }
        }

        return changed;
    }

    _applyPlayerProperties(entry, props) {
        if (!props || typeof props !== 'object')
            return false;

        let changed = false;

        if (Object.prototype.hasOwnProperty.call(props, 'PlaybackStatus')) {
            const rawStatus = unwrapVariant(props['PlaybackStatus']);
            const nextStatus = typeof rawStatus === 'string' && rawStatus ? rawStatus : 'Stopped';
            if (nextStatus !== entry.status) {
                entry.status = nextStatus;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'Metadata')) {
            const meta = unwrapVariant(props['Metadata']) ?? {};
            const rawTitle = unwrapVariant(meta['xesam:title']) ?? '';
            const rawArtists = unwrapVariant(meta['xesam:artist']) ?? [];
            const rawArtUrl = unwrapVariant(meta['mpris:artUrl']) ?? '';

            const nextTitle = typeof rawTitle === 'string' ? rawTitle.trim() : '';
            const nextArtist = Array.isArray(rawArtists)
                ? rawArtists.filter(Boolean).join(', ').trim()
                : String(rawArtists || '').trim();
            const nextArtUrl = typeof rawArtUrl === 'string' ? rawArtUrl.trim() : '';
            const nextLength = Object.prototype.hasOwnProperty.call(meta, 'mpris:length')
                ? parseMicroseconds(meta['mpris:length'])
                : null;

            if (nextTitle !== entry.title ||
                nextArtist !== entry.artist ||
                nextArtUrl !== entry.artUrl ||
                nextLength !== entry.length) {
                entry.title = nextTitle;
                entry.artist = nextArtist;
                entry.artUrl = nextArtUrl;
                entry.length = nextLength;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanControl')) {
            const next = parseOptionalBool(props['CanControl'], true);
            if (next !== entry.canControl) {
                entry.canControl = next;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanGoNext')) {
            const next = parseOptionalBool(props['CanGoNext'], true);
            if (next !== entry.canGoNext) {
                entry.canGoNext = next;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanGoPrevious')) {
            const next = parseOptionalBool(props['CanGoPrevious'], true);
            if (next !== entry.canGoPrevious) {
                entry.canGoPrevious = next;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanPlay')) {
            const next = parseOptionalBool(props['CanPlay'], true);
            if (next !== entry.canPlay) {
                entry.canPlay = next;
                changed = true;
            }
        }

        if (Object.prototype.hasOwnProperty.call(props, 'CanPause')) {
            const next = parseOptionalBool(props['CanPause'], true);
            if (next !== entry.canPause) {
                entry.canPause = next;
                changed = true;
            }
        }

        // Snapshot Position opportunistically without triggering UI wakeups on Position-only signals
        if (Object.prototype.hasOwnProperty.call(props, 'Position'))
            entry.position = parseMicroseconds(props['Position']);

        if (changed)
            entry.updatedAt = GLib.get_monotonic_time();

        return changed;
    }

    _isEligibleEntry(entry) {
        return Boolean(entry && (entry.title || entry.status !== 'Stopped'));
    }

    _getEligibleEntries() {
        const eligible = [];
        for (const entry of this._players.values()) {
            if (this._isEligibleEntry(entry))
                eligible.push(entry);
        }
        eligible.sort((a, b) => a.busName.localeCompare(b.busName));
        return eligible;
    }

    _pickActiveEntry(eligibleEntries = this._getEligibleEntries()) {
        if (this._selectedBusName) {
            const selected = eligibleEntries.find(e => e.busName === this._selectedBusName);
            if (selected)
                return selected;
            this._selectedBusName = null;
        }

        let best = null;
        for (const entry of eligibleEntries) {
            if (!best) {
                best = entry;
                continue;
            }

            const entryPlaying = entry.status === 'Playing';
            const bestPlaying = best.status === 'Playing';

            if (entryPlaying && !bestPlaying) {
                best = entry;
            } else if (entryPlaying === bestPlaying) {
                if (entry.updatedAt > best.updatedAt)
                    best = entry;
                else if (entry.updatedAt === best.updatedAt && entry.busName.localeCompare(best.busName) < 0)
                    best = entry;
            }
        }

        return best;
    }

    getState() {
        const eligibleEntries = this._getEligibleEntries();
        const active = this._pickActiveEntry(eligibleEntries);
        this._activeBusName = active ? active.busName : null;

        const players = eligibleEntries.map(entry => ({
            busName: entry.busName,
            identity: entry.identity,
            playing: entry.status === 'Playing',
            title: entry.title || 'Media Playing',
            artist: entry.artist || '',
        }));

        if (!active) {
            return {
                hasPlayer: false,
                activeBusName: null,
                identity: '',
                playing: false,
                status: 'Stopped',
                title: '',
                artist: '',
                artUrl: '',
                canGoNext: false,
                canGoPrevious: false,
                canPlay: false,
                canPause: false,
                canRaise: false,
                position: null,
                length: null,
                players,
            };
        }

        const canControl = Boolean(active.canControl);
        return {
            hasPlayer: true,
            activeBusName: active.busName,
            identity: active.identity,
            playing: active.status === 'Playing',
            status: active.status,
            title: active.title || 'Media Playing',
            artist: active.artist || '',
            artUrl: active.artUrl || '',
            canGoNext: canControl && Boolean(active.canGoNext),
            canGoPrevious: canControl && Boolean(active.canGoPrevious),
            canPlay: canControl && Boolean(active.canPlay),
            canPause: canControl && Boolean(active.canPause),
            canRaise: Boolean(active.canRaise),
            position: active.position,
            length: active.length,
            players,
        };
    }

    _emitState() {
        this._onChange?.(this.getState());
    }

    /**
     * Switches the active media player to the given MPRIS bus name if active.
     */
    selectPlayer(busName) {
        if (!busName || typeof busName !== 'string')
            return false;

        const entry = this._players.get(busName);
        if (!this._isEligibleEntry(entry))
            return false;

        this._selectedBusName = busName;
        this._activeBusName = busName;
        this._emitState();
        return true;
    }

    /**
     * Cycles to the next eligible player in deterministic busName order.
     */
    cyclePlayer() {
        const eligibleEntries = this._getEligibleEntries();
        if (eligibleEntries.length <= 1)
            return this._activeBusName;

        const currentIdx = eligibleEntries.findIndex(e => e.busName === this._activeBusName);
        const nextEntry = eligibleEntries[(currentIdx + 1) % eligibleEntries.length];
        this.selectPlayer(nextEntry.busName);
        return nextEntry.busName;
    }

    _callActive(ifaceName, method) {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || entry.scope.disposed)
            return false;

        this._bus.call(
            entry.busName,
            MPRIS_PATH,
            ifaceName,
            method,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            2000,
            entry.cancellable,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch {
                    // Ignore transient player errors
                }
            }
        );
        return true;
    }

    playPause() {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || !entry.canControl)
            return false;
        if (entry.status === 'Playing' && !entry.canPause)
            return false;
        if (entry.status !== 'Playing' && !entry.canPlay)
            return false;

        return this._callActive(MPRIS_PLAYER_IFACE, 'PlayPause');
    }

    next() {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || !entry.canControl || !entry.canGoNext)
            return false;

        return this._callActive(MPRIS_PLAYER_IFACE, 'Next');
    }

    previous() {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || !entry.canControl || !entry.canGoPrevious)
            return false;

        return this._callActive(MPRIS_PLAYER_IFACE, 'Previous');
    }

    raisePlayer() {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || !entry.canRaise)
            return false;

        return this._callActive(MPRIS_NAMESPACE, 'Raise');
    }

    _disposeAllPlayers() {
        for (const entry of this._players.values())
            entry.scope.dispose();

        this._players.clear();
        this._activeBusName = null;
        this._selectedBusName = null;
    }
}
