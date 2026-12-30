/**
 * extensions/focus/services/focusStorageService.js
 *
 * Asynchronous local persistence for completed focus sessions under
 * `$XDG_DATA_HOME/nomon-focus/sessions.json` with owner-only permissions
 * (0700 directory, 0600 file). Uses a serialized queue so concurrent saves
 * never overwrite each other.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    ensureDirectoryAsync,
    isRealDirectoryAsync,
    readTextFile,
    writeTextFile,
} from '../lib/shared/async.js';
import {
    appendSession,
    deserializeSessions,
    serializeSessions,
} from '../lib/shared/focusSessionsLogic.js';

const OWNER_DIR_MODE = 0o700;
const MAX_SESSIONS_FILE_BYTES = 4 * 1024 * 1024;

export class FocusStorageService {
    constructor(tracker) {
        this._tracker = tracker;
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = GLib.build_filenamev([dataDir, 'nomon-focus']);
        this._sessionsPath = GLib.build_filenamev([this._baseDir, 'sessions.json']);
        this._queue = Promise.resolve();
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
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
            return Promise.resolve(null);

        const task = this._queue.then(async () => {
            if (this._disposed)
                return null;
            try {
                await this._ensureDir();
                const current = await this.loadSessions();
                const updated = appendSession(current, sessionRecord);
                await writeTextFile(this._sessionsPath, serializeSessions(updated), {privateOnly: true});
                return updated;
            } catch (err) {
                console.error('[Nomon Focus] Failed to save session:', err);
                return null;
            }
        });

        this._queue = task.then(() => undefined, () => undefined);
        return task;
    }
}
