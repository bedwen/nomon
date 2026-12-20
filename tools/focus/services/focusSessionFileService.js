/**
 * tools/focus/services/focusSessionFileService.js
 *
 * Asynchronous reader/writer and file monitor for
 * `$XDG_DATA_HOME/nomon-focus/sessions.json` with owner-only permissions.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectoryAsync, readTextFile, writeTextFile} from '../../../shared/async.js';
import {
    appendSession,
    deserializeSessions,
    serializeSessions,
} from '../../../shared/focusSessionsLogic.js';

Gio._promisify(Gio.File.prototype, 'set_attributes_async', 'set_attributes_finish');

const OWNER_DIR_MODE = 0o700;
const OWNER_FILE_MODE = 0o600;

async function setModeAsync(path, mode) {
    try {
        const file = Gio.File.new_for_path(path);
        const info = new Gio.FileInfo();
        info.set_attribute_uint32('unix::mode', mode);
        await file.set_attributes_async(
            info,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            null
        );
    } catch {
        // Ignore on filesystems without POSIX mode support
    }
}

export class FocusSessionFileService {
    constructor(tracker, {onChanged = null} = {}) {
        this._tracker = tracker;
        this._onChanged = onChanged;
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = GLib.build_filenamev([dataDir, 'nomon-focus']);
        this._sessionsPath = GLib.build_filenamev([this._baseDir, 'sessions.json']);
        this._dirReady = false;
        this._queue = Promise.resolve();
        this._monitor = null;
        this._disposed = false;

        this._startMonitor();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChanged = null;
            if (this._monitor) {
                try {
                    this._monitor.cancel();
                } catch {
                    // Already cancelled
                }
                this._monitor = null;
            }
        });
    }

    get path() {
        return this._sessionsPath;
    }

    async _ensureDir(cancellable = null) {
        if (this._dirReady)
            return;
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        this._dirReady = true;
    }

    _startMonitor() {
        try {
            const file = Gio.File.new_for_path(this._sessionsPath);
            this._monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            const notify = this._tracker.debounce(150, () => {
                if (!this._disposed)
                    this._onChanged?.();
            });
            this._tracker.connect(this._monitor, 'changed', (_mon, _f, _other, eventType) => {
                if (
                    eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED ||
                    eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    eventType === Gio.FileMonitorEvent.DELETED
                ) {
                    notify();
                }
            });
        } catch {
            // File monitor unavailable
        }
    }

    async loadSessions(cancellable = null) {
        try {
            const raw = await readTextFile(this._sessionsPath, cancellable);
            return deserializeSessions(raw);
        } catch {
            return [];
        }
    }

    recordSession(sessionRecord) {
        if (!sessionRecord || this._disposed)
            return Promise.resolve([]);

        let latest = [];
        this._queue = this._queue.then(async () => {
            if (this._disposed)
                return;
            try {
                await this._ensureDir();
                const current = await this.loadSessions();
                const updated = appendSession(current, sessionRecord);
                latest = updated;
                await writeTextFile(this._sessionsPath, serializeSessions(updated));
                await setModeAsync(this._sessionsPath, OWNER_FILE_MODE);
            } catch (err) {
                console.error('[Nomon Focus App] Failed to save session:', err);
            }
        });

        return this._queue.then(() => latest);
    }
}
