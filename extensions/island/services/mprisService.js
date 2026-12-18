/**
 * services/mprisService.js
 *
 * Single responsibility: asynchronous, event-driven MPRIS2 D-Bus media monitor
 * and playback command dispatcher (zero polling).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

export class MprisService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._cancellable = tracker.createCancellable();
        this._players = new Map();
        this._activeBusName = null;
        this._nameOwnerSubId = 0;

        this._init();
    }

    _init() {
        const bus = Gio.DBus.session;

        this._nameOwnerSubId = bus.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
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
                bus.signal_unsubscribe(this._nameOwnerSubId);
                this._nameOwnerSubId = 0;
            }
            this._disposeAllPlayers();
        });

        bus.call(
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
        if (this._players.has(busName))
            return;

        Gio.DBusProxy.new_for_bus(
            Gio.BusType.SESSION,
            Gio.DBusProxyFlags.NONE,
            null,
            busName,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            this._cancellable,
            (_src, res) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch {
                    return;
                }

                if (this._cancellable.is_cancelled() || this._players.has(busName))
                    return;

                const entry = {
                    busName,
                    proxy,
                    signalId: 0,
                    status: 'Stopped',
                    title: '',
                    artist: '',
                    artUrl: '',
                    updatedAt: GLib.get_monotonic_time(),
                };

                entry.signalId = proxy.connect('g-properties-changed', () => {
                    this._syncEntry(entry);
                    this._emitState();
                });

                this._players.set(busName, entry);
                this._syncEntry(entry);
                this._emitState();
            }
        );
    }

    _removePlayer(busName) {
        const entry = this._players.get(busName);
        if (!entry)
            return;

        if (entry.signalId)
            entry.proxy.disconnect(entry.signalId);

        this._players.delete(busName);
        if (this._activeBusName === busName)
            this._activeBusName = null;

        this._emitState();
    }

    _syncEntry(entry) {
        const statusVar = entry.proxy.get_cached_property('PlaybackStatus');
        entry.status = statusVar ? statusVar.deepUnpack() : 'Stopped';

        const metaVar = entry.proxy.get_cached_property('Metadata');
        const meta = metaVar ? metaVar.deepUnpack() : {};

        const rawTitle = meta['xesam:title']?.deepUnpack?.() ?? '';
        const rawArtists = meta['xesam:artist']?.deepUnpack?.() ?? [];
        const rawArtUrl = meta['mpris:artUrl']?.deepUnpack?.() ?? '';

        entry.title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
        entry.artist = Array.isArray(rawArtists)
            ? rawArtists.filter(Boolean).join(', ').trim()
            : String(rawArtists || '').trim();
        entry.artUrl = typeof rawArtUrl === 'string' ? rawArtUrl.trim() : '';
        entry.updatedAt = GLib.get_monotonic_time();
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
        if (!entry)
            return;

        entry.proxy.call(
            method,
            null,
            Gio.DBusCallFlags.NONE,
            2000,
            this._cancellable,
            (proxy, res) => {
                try {
                    proxy.call_finish(res);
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
        for (const entry of this._players.values()) {
            if (entry.signalId) {
                try {
                    entry.proxy.disconnect(entry.signalId);
                } catch {
                    // Ignore
                }
            }
        }
        this._players.clear();
        this._activeBusName = null;
    }
}
