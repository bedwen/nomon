/**
 * extensions/clip/services/clipStorageService.js
 *
 * Asynchronous local persistence for clipboard history and PNG image thumbnails
 * under `$XDG_DATA_HOME/nomon-clip/` with strict owner-only permissions
 * (0700 directories, 0600 files). Zero subprocesses, zero synchronous I/O.
 */

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    deserializeHistory,
    findOrphanImageFiles,
    serializeHistory,
} from '../logic/clipStore.js';
import {
    THUMBNAIL_MAX_SIZE,
    isValidImageFilename,
} from '../logic/imagePreview.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/clipExtension.test.js).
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
const MAX_HISTORY_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_FILE_BYTES = 512 * 1024;

function closeStreamAsyncQuietly(stream) {
    if (!stream)
        return;
    try {
        if (!stream.is_closed())
            stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
    } catch {
        // Already closed
    }
}

function decodeScaledPixbufAsync(imageBytes, maxSize = THUMBNAIL_MAX_SIZE, cancellable = null) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Thumbnail decode cancelled',
            }));
            return;
        }

        const payload = imageBytes instanceof GLib.Bytes
            ? imageBytes
            : new GLib.Bytes(imageBytes);
        const memStream = Gio.MemoryInputStream.new_from_bytes(payload);

        try {
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                memStream,
                maxSize,
                maxSize,
                true,
                cancellable ?? null,
                (_source, res) => {
                    let pixbuf = null;
                    let error = null;
                    try {
                        pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(res);
                    } catch (err) {
                        error = err;
                    }
                    closeStreamAsyncQuietly(memStream);
                    if (error)
                        reject(error);
                    else
                        resolve(pixbuf);
                }
            );
        } catch (err) {
            closeStreamAsyncQuietly(memStream);
            reject(err);
        }
    });
}

function encodePixbufToPngBytesAsync(pixbuf, cancellable = null) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Thumbnail encode cancelled',
            }));
            return;
        }

        const outStream = Gio.MemoryOutputStream.new_resizable();
        try {
            pixbuf.save_to_streamv_async(
                outStream,
                'png',
                [],
                [],
                cancellable ?? null,
                (_source, res) => {
                    let saved = false;
                    let error = null;
                    try {
                        saved = GdkPixbuf.Pixbuf.save_to_stream_finish(res);
                    } catch (err) {
                        error = err;
                    }

                    if (error || !saved) {
                        closeStreamAsyncQuietly(outStream);
                        reject(error ?? new Error('Failed to encode PNG thumbnail'));
                        return;
                    }

                    outStream.close_async(GLib.PRIORITY_DEFAULT, cancellable ?? null, (stream, closeRes) => {
                        try {
                            stream.close_finish(closeRes);
                            const bytes = stream.steal_as_bytes();
                            resolve(bytes);
                        } catch (closeErr) {
                            reject(closeErr);
                        }
                    });
                }
            );
        } catch (err) {
            closeStreamAsyncQuietly(outStream);
            reject(err);
        }
    });
}

export class ClipStorageService {
    /**
     * @param {object} [options]
     * @param {string} [options.baseDir] Optional storage root override.
     */
    constructor({baseDir = null} = {}) {
        const dataDir = GLib.get_user_data_dir();
        this._baseDir = typeof baseDir === 'string' && baseDir
            ? baseDir
            : GLib.build_filenamev([dataDir, 'nomon-clip']);
        this._imagesDir = GLib.build_filenamev([this._baseDir, 'images']);
        this._thumbsDir = GLib.build_filenamev([this._baseDir, 'thumbs']);
        this._historyPath = GLib.build_filenamev([this._baseDir, 'history.json']);
        this._inFlightThumbs = new Map();
    }

    get imagesDir() {
        return this._imagesDir;
    }

    get thumbsDir() {
        return this._thumbsDir;
    }

    get historyPath() {
        return this._historyPath;
    }

    async _isRealDirectoryAsync(dirPath, cancellable = null) {
        const {isRealDirectoryAsync} = await ensureAsyncHelpers();
        return isRealDirectoryAsync(dirPath, cancellable);
    }

    async _ensureDirs(cancellable = null) {
        const {ensureDirectoryAsync} = await ensureAsyncHelpers();
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        await ensureDirectoryAsync(this._imagesDir, cancellable, OWNER_DIR_MODE);
        await ensureDirectoryAsync(this._thumbsDir, cancellable, OWNER_DIR_MODE);

        const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
        const imagesDirSafe = baseDirSafe && await this._isRealDirectoryAsync(this._imagesDir, cancellable);
        const thumbsDirSafe = imagesDirSafe && await this._isRealDirectoryAsync(this._thumbsDir, cancellable);
        if (!baseDirSafe || !imagesDirSafe || !thumbsDirSafe) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.PERMISSION_DENIED,
                message: 'Refusing to write inside symlinked Clip storage directory',
            });
        }
    }

    /**
     * Resolves a safe full-resolution image path inside `images/`.
     *
     * @param {string} imageFile
     * @returns {string|null}
     */
    getImagePath(imageFile) {
        if (!isValidImageFilename(imageFile))
            return null;
        return GLib.build_filenamev([this._imagesDir, imageFile.trim()]);
    }

    /**
     * Resolves a safe 68x68px PNG thumbnail path inside `thumbs/`.
     *
     * @param {string} imageFile
     * @returns {string|null}
     */
    getThumbPath(imageFile) {
        if (!isValidImageFilename(imageFile))
            return null;
        return GLib.build_filenamev([this._thumbsDir, imageFile.trim()]);
    }

    /**
     * Loads persisted history asynchronously. Returns [] when missing or corrupt.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<Array<object>>}
     */
    async loadHistory(cancellable = null) {
        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return [];
            const {readTextFile} = await ensureAsyncHelpers();
            const raw = await readTextFile(this._historyPath, cancellable, {
                maxBytes: MAX_HISTORY_FILE_BYTES,
                noFollowSymlinks: true,
            });
            return deserializeHistory(raw);
        } catch {
            return [];
        }
    }

    /**
     * Persists clipboard history atomically with PRIVATE (0600) permissions.
     *
     * @param {Array<object>} items
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<void>}
     */
    async saveHistory(items, cancellable = null) {
        const {writeTextFile} = await ensureAsyncHelpers();
        await this._ensureDirs(cancellable);
        const json = serializeHistory(items);
        await writeTextFile(this._historyPath, json, cancellable, {privateOnly: true});
    }

    /**
     * Writes a captured PNG image buffer atomically with PRIVATE (0600) permissions.
     *
     * @param {string} filename
     * @param {GLib.Bytes} bytes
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
     * Decodes and scales raw PNG bytes asynchronously to at most 68x68px via
     * GdkPixbuf and writes the resulting PNG thumbnail atomically to `thumbs/`
     * with PRIVATE (0600) permissions.
     *
     * @param {string} filename
     * @param {GLib.Bytes|Uint8Array} imageBytes
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>} Resolved thumbnail file path on success, or null.
     */
    async saveThumbnailFromBytes(filename, imageBytes, cancellable = null) {
        const targetPath = this.getThumbPath(filename);
        if (!targetPath || !imageBytes || cancellable?.is_cancelled())
            return null;

        await this._ensureDirs(cancellable);
        if (cancellable?.is_cancelled())
            return null;

        const pixbuf = await decodeScaledPixbufAsync(imageBytes, THUMBNAIL_MAX_SIZE, cancellable);
        if (!pixbuf || cancellable?.is_cancelled())
            return null;

        const pngBytes = await encodePixbufToPngBytesAsync(pixbuf, cancellable);
        if (!pngBytes || pngBytes.get_size() <= 0 || cancellable?.is_cancelled())
            return null;

        const {writeBytesFile} = await ensureAsyncHelpers();
        await writeBytesFile(targetPath, pngBytes, cancellable, {privateOnly: true});
        return targetPath;
    }

    /**
     * Ensures a 68x68px PNG thumbnail exists under `thumbs/` for `imageFile`.
     * Returns the existing thumbnail path if already present, or asynchronously
     * generates it on-demand from `images/<imageFile>` without blocking the
     * main thread. Returns null safely on missing/corrupt files, symlinked
     * directories, or cancellation.
     *
     * @param {string} imageFile
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {number} [options.maxImageBytes=DEFAULT_MAX_IMAGE_BYTES]
     * @returns {Promise<string|null>}
     */
    async ensureThumbnail(imageFile, cancellable = null, {maxImageBytes = DEFAULT_MAX_IMAGE_BYTES} = {}) {
        const thumbPath = this.getThumbPath(imageFile);
        if (!thumbPath || cancellable?.is_cancelled())
            return null;

        const cleanName = imageFile.trim();
        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return null;

            const thumbsDirSafe = await this._isRealDirectoryAsync(this._thumbsDir, cancellable);
            if (cancellable?.is_cancelled())
                return null;

            if (thumbsDirSafe) {
                const {isSafeRegularFileAsync} = await ensureAsyncHelpers();
                const exists = await isSafeRegularFileAsync(thumbPath, MAX_THUMBNAIL_FILE_BYTES, cancellable);
                if (cancellable?.is_cancelled())
                    return null;
                if (exists)
                    return thumbPath;
            }

            let pending = this._inFlightThumbs.get(cleanName);
            if (!pending) {
                pending = (async () => {
                    try {
                        const rawBytes = await this.loadImageBytes(cleanName, null, maxImageBytes);
                        if (!rawBytes)
                            return null;
                        return await this.saveThumbnailFromBytes(cleanName, rawBytes, null);
                    } catch {
                        return null;
                    } finally {
                        this._inFlightThumbs.delete(cleanName);
                    }
                })();
                this._inFlightThumbs.set(cleanName, pending);
            }

            const resultPath = await pending;
            if (cancellable?.is_cancelled())
                return null;
            return resultPath;
        } catch {
            return null;
        }
    }

    /**
     * Reads a persisted PNG image back as GLib.Bytes asynchronously after
     * verifying it is a non-symlink regular file within `maxBytes`.
     *
     * Accepts `(filename, cancellable, maxBytes)` or `(filename, maxBytes, cancellable)`.
     *
     * @param {string} filename
     * @param {Gio.Cancellable|number|null} [cancellableOrMaxBytes=null]
     * @param {number|Gio.Cancellable|null} [maybeMaxBytes=null]
     * @returns {Promise<GLib.Bytes|null>}
     */
    async loadImageBytes(filename, cancellableOrMaxBytes = null, maybeMaxBytes = null) {
        const targetPath = this.getImagePath(filename);
        if (!targetPath)
            return null;

        let cancellable = null;
        let maxBytes = DEFAULT_MAX_IMAGE_BYTES;

        if (cancellableOrMaxBytes instanceof Gio.Cancellable) {
            cancellable = cancellableOrMaxBytes;
            if (typeof maybeMaxBytes === 'number' && Number.isFinite(maybeMaxBytes) && maybeMaxBytes > 0)
                maxBytes = maybeMaxBytes;
        } else if (typeof cancellableOrMaxBytes === 'number' &&
            Number.isFinite(cancellableOrMaxBytes) &&
            cancellableOrMaxBytes > 0) {
            maxBytes = cancellableOrMaxBytes;
            if (maybeMaxBytes instanceof Gio.Cancellable)
                cancellable = maybeMaxBytes;
        } else if (typeof maybeMaxBytes === 'number' && Number.isFinite(maybeMaxBytes) && maybeMaxBytes > 0) {
            maxBytes = maybeMaxBytes;
        }

        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return null;
            const imagesDirSafe = await this._isRealDirectoryAsync(this._imagesDir, cancellable);
            if (!imagesDirSafe || cancellable?.is_cancelled())
                return null;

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
     * Deletes one or more persisted full-resolution image files and their
     * corresponding thumbnails asynchronously after verifying storage
     * directories and each target are non-symlink regular files.
     *
     * @param {string[]} filenames
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async deleteImages(filenames = [], cancellable = null) {
        if (!Array.isArray(filenames) || filenames.length === 0 || cancellable?.is_cancelled())
            return [];

        let imagesDirSafe = false;
        let thumbsDirSafe = false;
        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return [];
            imagesDirSafe = await this._isRealDirectoryAsync(this._imagesDir, cancellable);
            if (cancellable?.is_cancelled())
                return [];
            thumbsDirSafe = await this._isRealDirectoryAsync(this._thumbsDir, cancellable);
            if ((!imagesDirSafe && !thumbsDirSafe) || cancellable?.is_cancelled())
                return [];
        } catch {
            return [];
        }

        const {deleteFileNoFollowAsync} = await ensureAsyncHelpers();
        const deleted = [];
        for (const name of filenames) {
            if (cancellable?.is_cancelled())
                return deleted;
            let removedAny = false;
            if (imagesDirSafe) {
                const targetPath = this.getImagePath(name);
                if (targetPath) {
                    try {
                        const file = Gio.File.new_for_path(targetPath);
                        if (await deleteFileNoFollowAsync(file, cancellable))
                            removedAny = true;
                    } catch {
                        // Already removed or cancelled
                    }
                }
            }
            if (thumbsDirSafe && !cancellable?.is_cancelled()) {
                const thumbPath = this.getThumbPath(name);
                if (thumbPath) {
                    try {
                        const thumbFile = Gio.File.new_for_path(thumbPath);
                        if (await deleteFileNoFollowAsync(thumbFile, cancellable))
                            removedAny = true;
                    } catch {
                        // Already removed or cancelled
                    }
                }
            }
            if (removedAny)
                deleted.push(name);
        }
        return deleted;
    }

    /**
     * Scans `images/` and `thumbs/` asynchronously and removes any `.png` files
     * that are no longer referenced by any entry in `activeItems`, only when
     * the corresponding storage directories are real non-symlink directories.
     *
     * @param {Array<object>} [activeItems=[]]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>} Removed orphan filenames.
     */
    async cleanupOrphanImages(activeItems = [], cancellable = null) {
        if (cancellable?.is_cancelled())
            return [];

        let imagesDirSafe = false;
        let thumbsDirSafe = false;
        try {
            const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
            if (!baseDirSafe || cancellable?.is_cancelled())
                return [];
            imagesDirSafe = await this._isRealDirectoryAsync(this._imagesDir, cancellable);
            if (cancellable?.is_cancelled())
                return [];
            thumbsDirSafe = await this._isRealDirectoryAsync(this._thumbsDir, cancellable);
            if ((!imagesDirSafe && !thumbsDirSafe) || cancellable?.is_cancelled())
                return [];
        } catch {
            return [];
        }

        const {listDirectory} = await ensureAsyncHelpers();
        const orphanSet = new Set();

        if (imagesDirSafe) {
            try {
                const entries = await listDirectory(this._imagesDir, cancellable);
                for (const orphan of findOrphanImageFiles(entries, activeItems))
                    orphanSet.add(orphan);
            } catch {
                // Ignore transient listing error
            }
        }

        if (cancellable?.is_cancelled())
            return [];

        if (thumbsDirSafe) {
            try {
                const thumbEntries = await listDirectory(this._thumbsDir, cancellable);
                for (const orphan of findOrphanImageFiles(thumbEntries, activeItems))
                    orphanSet.add(orphan);
            } catch {
                // Ignore transient listing error
            }
        }

        if (cancellable?.is_cancelled())
            return [];

        const orphans = Array.from(orphanSet);
        if (orphans.length > 0)
            return this.deleteImages(orphans, cancellable);

        return [];
    }
}
