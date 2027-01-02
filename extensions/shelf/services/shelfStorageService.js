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
import {ensureAsyncHelpers} from './sharedAsyncLoader.js';

Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');

const OWNER_DIR_MODE = 0o700;
const MAX_STATE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SESSION_MARKER_BYTES = 1024;
const IMAGE_DELETE_CONCURRENCY = 4;

export class ShelfStorageService {
    /**
     * @param {object} [options]
     * @param {string|null} [options.baseDir=null] Optional storage root override.
     * @param {string|null} [options.runtimeDir=null] Optional runtime directory override for session marker isolation.
     * @param {Function|null} [options.deleteFileNoFollowAsync=null] Optional delete helper override for testing.
     */
    constructor({baseDir = null, runtimeDir = null, deleteFileNoFollowAsync = null} = {}) {
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = typeof baseDir === 'string' && baseDir
            ? baseDir
            : GLib.build_filenamev([dataDir, 'nomon-shelf']);
        this._imagesDir = GLib.build_filenamev([this._baseDir, 'images']);
        this._statePath = GLib.build_filenamev([this._baseDir, 'items.json']);
        const resolvedRuntimeRoot = runtimeDir !== null && runtimeDir !== undefined
            ? (typeof runtimeDir === 'string' ? runtimeDir.trim() : '')
            : (GLib.get_user_runtime_dir() ?? '');
        this._runtimeDir = resolvedRuntimeRoot
            ? GLib.build_filenamev([resolvedRuntimeRoot, 'nomon-shelf'])
            : null;
        this._sessionMarkerPath = this._runtimeDir
            ? GLib.build_filenamev([this._runtimeDir, 'session-marker'])
            : null;
        this._deleteFileNoFollowOverride = typeof deleteFileNoFollowAsync === 'function'
            ? deleteFileNoFollowAsync
            : null;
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

    get sessionMarkerPath() {
        return this._sessionMarkerPath;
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
        const {isRealDirectoryAsync} = await ensureAsyncHelpers();
        return isRealDirectoryAsync(dirPath, cancellable);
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
        const {isSafeRegularFileAsync} = await ensureAsyncHelpers();
        return isSafeRegularFileAsync(file, maxBytes, cancellable);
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
            const {readTextFile} = await ensureAsyncHelpers();
            const raw = await readTextFile(this._statePath, cancellable, {
                maxBytes: MAX_STATE_FILE_BYTES,
                noFollowSymlinks: true,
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
     * Reads the current runtime session marker asynchronously without following
     * symbolic links. Returns `null` when missing, empty, or unreadable.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async readSessionMarker(cancellable = null) {
        if (!this._sessionMarkerPath)
            return null;
        try {
            const {readTextFile} = await ensureAsyncHelpers();
            const raw = await readTextFile(this._sessionMarkerPath, cancellable, {
                maxBytes: MAX_SESSION_MARKER_BYTES,
                noFollowSymlinks: true,
            });
            const trimmed = typeof raw === 'string' ? raw.trim() : '';
            return trimmed || null;
        } catch {
            return null;
        }
    }

    /**
     * Writes the runtime session marker atomically with owner-only (`0600`)
     * permissions inside an owner-only (`0700`) runtime directory.
     *
     * @param {string} token
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<boolean>}
     */
    async writeSessionMarker(token, cancellable = null) {
        if (!this._sessionMarkerPath || !this._runtimeDir)
            return false;
        const normalized = typeof token === 'string' ? token.trim() : '';
        if (!normalized)
            return false;
        try {
            const {ensureDirectoryAsync, writeTextFile} = await ensureAsyncHelpers();
            await ensureDirectoryAsync(this._runtimeDir, cancellable, OWNER_DIR_MODE);
            await writeTextFile(this._sessionMarkerPath, `${normalized}\n`, cancellable, {
                privateOnly: true,
            });
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Deletes the runtime session marker asynchronously without following
     * symbolic links. Never throws on missing or inaccessible paths.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<boolean>}
     */
    async deleteSessionMarker(cancellable = null) {
        if (!this._sessionMarkerPath)
            return false;
        try {
            const {deleteFileNoFollowAsync} = await ensureAsyncHelpers();
            const deleteFileFn = this._deleteFileNoFollowOverride ?? deleteFileNoFollowAsync;
            return await deleteFileFn(this._sessionMarkerPath, cancellable);
        } catch {
            return false;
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
            const {readBytesFile} = await ensureAsyncHelpers();
            const file = Gio.File.new_for_path(targetPath);
            const raw = await readBytesFile(file, {
                maxBytes,
                cancellable,
                noFollowSymlinks: true,
            });
            return raw ? new GLib.Bytes(raw) : null;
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

        const {deleteFileNoFollowAsync, mapWithConcurrency} = await ensureAsyncHelpers();
        if (cancellable?.is_cancelled())
            return [];

        const deleteFileFn = this._deleteFileNoFollowOverride ?? deleteFileNoFollowAsync;
        const deletedFlags = new Array(filenames.length).fill(false);

        try {
            await mapWithConcurrency(
                filenames,
                IMAGE_DELETE_CONCURRENCY,
                async (name, index, workerCancellable) => {
                    if (workerCancellable.is_cancelled())
                        return;
                    const targetPath = this.getImagePath(name);
                    if (!targetPath)
                        return;
                    try {
                        const file = Gio.File.new_for_path(targetPath);
                        if (await deleteFileFn(file, workerCancellable))
                            deletedFlags[index] = true;
                    } catch {
                        // Already removed or cancelled
                    }
                },
                {cancellable, failFast: false}
            );
        } catch {
            // Return filenames deleted so far when cancelled without throwing
        }

        const deleted = [];
        for (let i = 0; i < filenames.length; i++) {
            if (deletedFlags[i])
                deleted.push(filenames[i]);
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
