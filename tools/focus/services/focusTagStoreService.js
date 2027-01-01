/**
 * tools/focus/services/focusTagStoreService.js
 *
 * Asynchronous reader/writer for `$XDG_DATA_HOME/nomon-focus/tags.json`
 * with `0o700` directory permissions and owner-only file permissions.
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
    deserializeTagStoreState,
    normalizeCustomTags,
    normalizeTagStoreState,
    serializeCustomTags,
    serializeTagStoreState,
} from '../logic/focusTagLogic.js';

const OWNER_DIR_MODE = 0o700;
const MAX_TAGS_FILE_BYTES = 64 * 1024;

export class FocusTagStoreService {
    constructor(tracker, {baseDir = null} = {}) {
        this._tracker = tracker;
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = baseDir || GLib.build_filenamev([dataDir, 'nomon-focus']);
        this._tagsPath = GLib.build_filenamev([this._baseDir, 'tags.json']);
        this._queue = Promise.resolve();
        this._disposed = false;

        this._tracker?.addCleanup(() => {
            this._disposed = true;
        });
    }

    get path() {
        return this._tagsPath;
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

    async loadTagState(cancellable = null) {
        if (this._disposed)
            return {tags: [], hiddenTags: []};
        try {
            const dirSafe = await isRealDirectoryAsync(this._baseDir, cancellable);
            if (!dirSafe || cancellable?.is_cancelled())
                return {tags: [], hiddenTags: []};
            const raw = await readTextFile(this._tagsPath, cancellable, {
                maxBytes: MAX_TAGS_FILE_BYTES,
                noFollowSymlinks: true,
            });
            return deserializeTagStoreState(raw);
        } catch {
            return {tags: [], hiddenTags: []};
        }
    }

    async loadTags(cancellable = null) {
        const state = await this.loadTagState(cancellable);
        return state.tags;
    }

    saveTagState(rawState = {}) {
        if (this._disposed)
            return Promise.resolve({tags: [], hiddenTags: []});

        const normalized = normalizeTagStoreState(rawState);
        let saved = normalized;

        this._queue = this._queue.then(async () => {
            if (this._disposed)
                return;
            try {
                await this._ensureDir();
                await writeTextFile(this._tagsPath, serializeTagStoreState(normalized), {
                    privateOnly: true,
                });
                saved = normalized;
            } catch (err) {
                console.error('[Nomon Focus App] Failed to save tag state:', err);
            }
        });

        return this._queue.then(() => saved);
    }

    saveTags(tags) {
        if (this._disposed)
            return Promise.resolve([]);

        const normalized = normalizeCustomTags(tags);
        let saved = normalized;

        this._queue = this._queue.then(async () => {
            if (this._disposed)
                return;
            try {
                await this._ensureDir();
                await writeTextFile(this._tagsPath, serializeCustomTags(normalized), {
                    privateOnly: true,
                });
                saved = normalized;
            } catch (err) {
                console.error('[Nomon Focus App] Failed to save custom tags:', err);
            }
        });

        return this._queue.then(() => saved);
    }
}
