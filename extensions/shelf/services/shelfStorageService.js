/**
 * extensions/shelf/services/shelfStorageService.js
 *
 * Asynchronous, owner-only (0700 dirs, 0600 files) local persistence and
 * bounded image cache for Nomon Shelf under `$XDG_DATA_HOME/nomon-shelf/`.
 * Zero synchronous I/O, zero network calls, zero `Gio.File.new_for_uri`.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DEFAULT_MAX_IMAGE_BYTES,
    IMAGE_FILE_REGEX,
} from '../logic/shelfItemLogic.js';
import {
    deserializeShelfState,
    findOrphanImageFiles,
    serializeShelfState,
} from '../logic/shelfStoreLogic.js';

Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/shelfExtension.test.js).
let asyncHelpers = null;
let asyncHelpersPromise = null;

function ensureAsyncHelpers() {
    if (asyncHelpers)
        return Promise.resolve(asyncHelpers);
    if (!asyncHelpersPromise) {
        asyncHelpersPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'))
            .then(mod => {
                asyncHelpers = mod;
                return asyncHelpers;
            });
    }
    return asyncHelpersPromise;
}

const OWNER_DIR_MODE = 0o700;
const MAX_STATE_FILE_BYTES = 4 * 1024 * 1024;

export class ShelfStorageService {
    /**
     * @param {object} [options]
     * @param {string|null} [options.baseDir=null] Optional storage root override.
     */
    constructor({baseDir = null} = {}) {
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = typeof baseDir === 'string' && baseDir
            ? baseDir
            : GLib.build_filenamev([dataDir, 'nomon-shelf']);
        this._imagesDir = GLib.build_filenamev([this._baseDir, 'images']);
        this._statePath = GLib.build_filenamev([this._baseDir, 'items.json']);
    }

    get baseDir() {
        return this._baseDir;
    }

    get imagesDir() {
        return this._imagesDir;
    }

    get statePath() {
        return this._statePath;
    }

    async _ensureDirs(cancellable = null) {
        const {ensureDirectoryAsync} = await ensureAsyncHelpers();
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        await ensureDirectoryAsync(this._imagesDir, cancellable, OWNER_DIR_MODE);
    }

    /**
     * Verifies a path is a real non-symlink directory without following symlinks.
     *
     * @param {string} dirPath
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<boolean>}
     */
    async _isRealDirectoryAsync(dirPath, cancellable = null) {
        try {
            const file = Gio.File.new_for_path(dirPath);
            const info = await file.query_info_async(
                'standard::is-symlink,standard::type',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            return !info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY;
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return false;
        }
    }

    /**
     * Verifies a path is a non-symlink regular file within `maxBytes` before reading.
     *
     * @param {Gio.File} file
     * @param {number} maxBytes
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<boolean>}
     */
    async _isSafeRegularFileAsync(file, maxBytes, cancellable = null) {
        const info = await file.query_info_async(
            'standard::is-symlink,standard::type,standard::size',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
            return false;
        const size = info.get_size();
        if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > maxBytes)
            return false;
        return true;
    }

    /**
     * Resolves a safe image cache path inside `images/`.
     *
     * @param {string} imageFile
     * @returns {string|null}
     */
    getImagePath(imageFile) {
        if (typeof imageFile !== 'string' || !IMAGE_FILE_REGEX.test(imageFile))
            return null;
        const resolved = GLib.build_filenamev([this._imagesDir, imageFile]);
        const prefix = this._imagesDir.endsWith('/') ? this._imagesDir : `${this._imagesDir}/`;
        if (!resolved.startsWith(prefix))
            return null;
        return resolved;
    }

    /**
     * Checks asynchronously whether a local filesystem path exists and whether
     * it is a directory. Never blocks the main loop.
     *
     * @param {string} path
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{exists: boolean, isDirectory: boolean}>}
     */
    async checkFileExistsAsync(path, cancellable = null) {
        if (typeof path !== 'string' || !path.startsWith('/'))
            return {exists: false, isDirectory: false};

        try {
            const file = Gio.File.new_for_path(path);
            const info = await file.query_info_async(
                'standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            return {
                exists: true,
                isDirectory: info.get_file_type() === Gio.FileType.DIRECTORY,
            };
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return {exists: false, isDirectory: false};
        }
    }

    /**
     * Loads persisted shelf items asynchronously. Returns [] when missing or corrupt.
     *
     * @param {object} [options]
     * @param {number} [options.slotCount]
     * @param {number} [options.maxImageBytes]
     * @param {Gio.Cancellable|null} [options.cancellable=null]
     * @returns {Promise<Array<object>>}
     */
    async loadItems({slotCount, maxImageBytes, cancellable = null} = {}) {
        try {
            const file = Gio.File.new_for_path(this._statePath);
            const safe = await this._isSafeRegularFileAsync(file, MAX_STATE_FILE_BYTES, cancellable);
            if (!safe)
                return [];
            const {readTextFile} = await ensureAsyncHelpers();
            const raw = await readTextFile(this._statePath, cancellable, {
                maxBytes: MAX_STATE_FILE_BYTES,
            });
            return deserializeShelfState(raw, {slotCount, maxImageBytes});
        } catch {
            return [];
        }
    }

    /**
     * Persists shelf items atomically with PRIVATE (0600) permissions.
     *
     * @param {Array<object>} items
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<void>}
     */
    async saveItems(items, cancellable = null) {
        const {writeTextFile} = await ensureAsyncHelpers();
        await this._ensureDirs(cancellable);
        const json = serializeShelfState(items);
        await writeTextFile(this._statePath, json, cancellable, {privateOnly: true});
    }

    /**
     * Removes the persisted items file when persistence is turned off or cleared.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     */
    async deleteStateFile(cancellable = null) {
        try {
            const file = Gio.File.new_for_path(this._statePath);
            await file.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
        } catch {
            // File already absent or cancelled
        }
    }

    /**
     * Writes an image buffer atomically into `images/` with 0600 permissions.
     *
     * @param {string} filename
     * @param {GLib.Bytes|Uint8Array} bytes
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async saveImageBytes(filename, bytes, cancellable = null) {
        const targetPath = this.getImagePath(filename);
        if (!targetPath || !bytes)
            return null;

        const {writeBytesFile} = await ensureAsyncHelpers();
        await this._ensureDirs(cancellable);
        await writeBytesFile(targetPath, bytes, cancellable, {privateOnly: true});
        return filename;
    }

    /**
     * Reads a cached image back as GLib.Bytes asynchronously after verifying
     * it is a non-symlink regular file within `maxBytes`.
     *
     * @param {string} filename
     * @param {number|Gio.Cancellable|null} [maxBytesOrCancellable=DEFAULT_MAX_IMAGE_BYTES]
     * @param {Gio.Cancellable|null} [maybeCancellable=null]
     * @returns {Promise<GLib.Bytes|null>}
     */
    async loadImageBytes(
        filename,
        maxBytesOrCancellable = DEFAULT_MAX_IMAGE_BYTES,
        maybeCancellable = null
    ) {
        const targetPath = this.getImagePath(filename);
        if (!targetPath)
            return null;

        let maxBytes = DEFAULT_MAX_IMAGE_BYTES;
        let cancellable = maybeCancellable;
        if (maxBytesOrCancellable instanceof Gio.Cancellable) {
            cancellable = maxBytesOrCancellable;
        } else if (typeof maxBytesOrCancellable === 'number' &&
            Number.isFinite(maxBytesOrCancellable) &&
            maxBytesOrCancellable > 0) {
            maxBytes = maxBytesOrCancellable;
        }

        try {
            const file = Gio.File.new_for_path(targetPath);
            const safe = await this._isSafeRegularFileAsync(file, maxBytes, cancellable);
            if (!safe)
                return null;
            const [raw] = await file.load_contents_async(cancellable);
            if (!raw || raw.length > maxBytes)
                return null;
            return new GLib.Bytes(raw);
        } catch {
            return null;
        }
    }

    /**
     * Deletes one or more cached image files asynchronously after verifying
     * storage directories and each target are non-symlink regular files.
     *
     * @param {string[]} filenames
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async deleteImages(filenames = [], cancellable = null) {
        if (!Array.isArray(filenames) || filenames.length === 0 || cancellable?.is_cancelled())
            return [];

        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return [];
            const imagesDirSafe = await this._isRealDirectoryAsync(this._imagesDir, cancellable);
            if (!imagesDirSafe || cancellable?.is_cancelled())
                return [];
        } catch {
            return [];
        }

        const deleted = [];
        for (const name of filenames) {
            if (cancellable?.is_cancelled())
                return deleted;
            const targetPath = this.getImagePath(name);
            if (!targetPath)
                continue;
            try {
                const file = Gio.File.new_for_path(targetPath);
                const info = await file.query_info_async(
                    'standard::is-symlink,standard::type',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                await file.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
                deleted.push(name);
            } catch {
                // Already removed or cancelled
            }
        }
        return deleted;
    }

    /**
     * Scans `images/` asynchronously and removes any cached images no longer
     * referenced by `activeItems`, only when both storage directories are real
     * non-symlink directories.
     *
     * @param {Array<object>} [activeItems=[]]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async cleanupOrphanImages(activeItems = [], cancellable = null) {
        if (cancellable?.is_cancelled())
            return [];

        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return [];
            const imagesDirSafe = await this._isRealDirectoryAsync(this._imagesDir, cancellable);
            if (!imagesDirSafe || cancellable?.is_cancelled())
                return [];
        } catch {
            return [];
        }

        let entries;
        try {
            const {listDirectory} = await ensureAsyncHelpers();
            entries = await listDirectory(this._imagesDir, cancellable);
        } catch {
            return [];
        }

        if (cancellable?.is_cancelled())
            return [];

        const orphans = findOrphanImageFiles(entries, activeItems);
        if (orphans.length > 0)
            return this.deleteImages(orphans, cancellable);

        return [];
    }
}
