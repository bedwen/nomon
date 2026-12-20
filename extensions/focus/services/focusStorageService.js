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

import {ensureDirectoryAsync, readTextFile, writeTextFile} from '../lib/shared/async.js';
import {
    appendSession,
    deserializeSessions,
    serializeSessions,
} from '../lib/shared/focusSessionsLogic.js';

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

export class FocusStorageService {
    constructor(tracker) {
        this._tracker = tracker;
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = GLib.build_filenamev([dataDir, 'nomon-focus']);
        this._sessionsPath = GLib.build_filenamev([this._baseDir, 'sessions.json']);
        this._dirReady = false;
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
        if (this._dirReady)
            return;
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        this._dirReady = true;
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
            return Promise.resolve();

        this._queue = this._queue.then(async () => {
            if (this._disposed)
                return;
            try {
                await this._ensureDir();
                const current = await this.loadSessions();
                const updated = appendSession(current, sessionRecord);
                await writeTextFile(this._sessionsPath, serializeSessions(updated));
                await setModeAsync(this._sessionsPath, OWNER_FILE_MODE);
            } catch (err) {
                console.error('[Nomon Focus] Failed to save session:', err);
            }
        });

        return this._queue;
    }
}
