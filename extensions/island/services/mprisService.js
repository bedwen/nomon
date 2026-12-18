/**
 * services/mprisService.js
 *
 * Single responsibility: asynchronous, event-driven MPRIS2 D-Bus media monitor
 * and playback command dispatcher (zero polling).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_NAMESPACE = 'org.mpris.MediaPlayer2';
const MPRIS_PREFIX = `${MPRIS_NAMESPACE}.`;
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';

function unwrapVariant(value) {
    return value && typeof value.deepUnpack === 'function' ? value.deepUnpack() : value;
}

export class MprisService {
    constructor(tracker, onChange, {bus = Gio.DBus.session} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._bus = bus;
        this._cancellable = tracker.createCancellable();
        this._players = new Map();
        this._activeBusName = null;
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

                if (newOwner && !oldOwner)
                    this._addPlayer(name);
                else if (!newOwner && oldOwner)
                    this._removePlayer(name);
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
            status: 'Stopped',
            title: '',
            artist: '',
            artUrl: '',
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

                const changed = this._applyProperties(entry, changedProps);
                const invalidatedRelevant = Array.isArray(invalidatedProps) && (
                    invalidatedProps.includes('PlaybackStatus') ||
                    invalidatedProps.includes('Metadata')
                );

                if (changed)
                    this._emitState();

                if (invalidatedRelevant)
                    this._fetchAllProperties(entry);
            }
        );

        scope.addCleanup(() => {
            if (entry.propSubId) {
                this._bus.signal_unsubscribe(entry.propSubId);
                entry.propSubId = 0;
            }
        });

        this._players.set(busName, entry);
        this._fetchAllProperties(entry);
    }

    _fetchAllProperties(entry) {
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
                this._applyProperties(entry, props);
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

        if (this._activeBusName === busName)
            this._activeBusName = null;

        this._emitState();
    }

    _applyProperties(entry, props) {
        if (!props || typeof props !== 'object')
            return false;

        let changed = false;

        if (Object.prototype.hasOwnProperty.call(props, 'PlaybackStatus')) {
            const rawStatus = unwrapVariant(props['PlaybackStatus']);
            entry.status = typeof rawStatus === 'string' && rawStatus ? rawStatus : 'Stopped';
            changed = true;
        }

        if (Object.prototype.hasOwnProperty.call(props, 'Metadata')) {
            const meta = unwrapVariant(props['Metadata']) ?? {};
            const rawTitle = unwrapVariant(meta['xesam:title']) ?? '';
            const rawArtists = unwrapVariant(meta['xesam:artist']) ?? [];
            const rawArtUrl = unwrapVariant(meta['mpris:artUrl']) ?? '';

            entry.title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
            entry.artist = Array.isArray(rawArtists)
                ? rawArtists.filter(Boolean).join(', ').trim()
                : String(rawArtists || '').trim();
            entry.artUrl = typeof rawArtUrl === 'string' ? rawArtUrl.trim() : '';
            changed = true;
        }

        if (changed)
            entry.updatedAt = GLib.get_monotonic_time();

        return changed;
    }

    _pickActiveEntry() {
        let best = null;

        for (const entry of this._players.values()) {
            if (!entry.title && entry.status === 'Stopped')
                continue;

            if (!best) {
                best = entry;
                continue;
            }

            const entryPlaying = entry.status === 'Playing';
            const bestPlaying = best.status === 'Playing';

            if (entryPlaying && !bestPlaying)
                best = entry;
            else if (entryPlaying === bestPlaying && entry.updatedAt > best.updatedAt)
                best = entry;
        }

        return best;
    }

    getState() {
        const active = this._pickActiveEntry();
        this._activeBusName = active ? active.busName : null;

        if (!active) {
            return {
                hasPlayer: false,
                playing: false,
                status: 'Stopped',
                title: '',
                artist: '',
                artUrl: '',
            };
        }

        return {
            hasPlayer: true,
            playing: active.status === 'Playing',
            status: active.status,
            title: active.title || 'Media Playing',
            artist: active.artist || '',
            artUrl: active.artUrl || '',
        };
    }

    _emitState() {
        this._onChange?.(this.getState());
    }

    _callActive(method) {
        const entry = this._activeBusName ? this._players.get(this._activeBusName) : null;
        if (!entry || entry.scope.disposed)
            return;

        this._bus.call(
            entry.busName,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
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
    }

    playPause() {
        this._callActive('PlayPause');
    }

    next() {
        this._callActive('Next');
    }

    previous() {
        this._callActive('Previous');
    }

    _disposeAllPlayers() {
        for (const entry of this._players.values())
            entry.scope.dispose();

        this._players.clear();
        this._activeBusName = null;
    }
}
