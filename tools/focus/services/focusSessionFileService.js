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
    EXPORT_FORMATS,
    formatSessionsAsCsv,
    formatSessionsAsJson,
    resolveExportFormat,
} from '../../../shared/focusExportLogic.js';
import {
    appendSession,
    deserializeSessions,
    serializeSessions,
} from '../../../shared/focusSessionsLogic.js';

const OWNER_DIR_MODE = 0o700;
const MAX_SESSIONS_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Atomically writes formatted focus session history (CSV or JSON) to
 * `targetPath` using native asynchronous Gio/GLib APIs.
 *
 * @param {string} targetPath
 * @param {'csv'|'json'|null|undefined} format
 * @param {Array<object>} [sessions=[]]
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @returns {Promise<{path: string, format: 'csv'|'json', count: number}>}
 */
export async function exportSessionsToFile(targetPath, format, sessions = [], {cancellable = null} = {}) {
    if (typeof targetPath !== 'string' || !targetPath.trim())
        throw new TypeError('Export target path must be a non-empty string');

    const cleanPath = targetPath.trim();
    const resolvedFormat = resolveExportFormat(cleanPath, format);
    const list = Array.isArray(sessions) ? sessions : [];
    const content = resolvedFormat === EXPORT_FORMATS.JSON
        ? formatSessionsAsJson(list)
        : formatSessionsAsCsv(list);

    const parentDir = GLib.path_get_dirname(cleanPath);
    if (parentDir && parentDir !== '.')
        await ensureDirectoryAsync(parentDir, cancellable);

    await writeTextFile(cleanPath, content, {cancellable, privateOnly: true});
    return {
        path: cleanPath,
        format: resolvedFormat,
        count: list.length,
    };
}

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

    async exportSessionsToFile(targetPath, format, sessions = null, {cancellable = null} = {}) {
        if (this._disposed) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Session file service has been disposed',
            });
        }
        const sourceSessions = Array.isArray(sessions)
            ? sessions
            : await this.loadSessions(cancellable);
        return exportSessionsToFile(targetPath, format, sourceSessions, {cancellable});
    }
}
