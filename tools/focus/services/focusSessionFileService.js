/**
 * tools/focus/services/focusSessionFileService.js
 *
 * Asynchronous reader/writer and file monitor for
 * `$XDG_DATA_HOME/nomon-focus/sessions.json` with owner-only permissions.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    ensureDirectoryAsync,
    isRealDirectoryAsync,
    readTextFile,
    writeTextFile,
} from '../../../shared/async.js';
import {
    appendSession,
    deserializeSessions,
    serializeSessions,
} from '../../../shared/focusSessionsLogic.js';

const OWNER_DIR_MODE = 0o700;
const MAX_SESSIONS_FILE_BYTES = 4 * 1024 * 1024;

export class FocusSessionFileService {
    constructor(tracker, {onChanged = null, baseDir = null} = {}) {
        this._tracker = tracker;
        this._onChanged = onChanged;
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = baseDir || GLib.build_filenamev([dataDir, 'nomon-focus']);
        this._sessionsPath = GLib.build_filenamev([this._baseDir, 'sessions.json']);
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
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        const dirSafe = await isRealDirectoryAsync(this._baseDir, cancellable);
        if (!dirSafe) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.PERMISSION_DENIED,
                message: 'Refusing to write inside symlinked Focus storage directory',
            });
        }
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
            const dirSafe = await isRealDirectoryAsync(this._baseDir, cancellable);
            if (!dirSafe || cancellable?.is_cancelled())
                return [];
            const raw = await readTextFile(this._sessionsPath, cancellable, {
                maxBytes: MAX_SESSIONS_FILE_BYTES,
                noFollowSymlinks: true,
            });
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
                await writeTextFile(this._sessionsPath, serializeSessions(updated), {privateOnly: true});
            } catch (err) {
                console.error('[Nomon Focus App] Failed to save session:', err);
            }
        });

        return this._queue.then(() => latest);
    }
}
