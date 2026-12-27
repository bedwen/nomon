/**
 * extensions/clip/services/clipStorageService.js
 *
 * Asynchronous local persistence for clipboard history and PNG image thumbnails
 * under `$XDG_DATA_HOME/nomon-clip/` with strict owner-only permissions
 * (0700 directories, 0600 files). Zero subprocesses, zero synchronous I/O.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    deserializeHistory,
    findOrphanImageFiles,
    serializeHistory,
} from '../logic/clipStore.js';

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
        this._historyPath = GLib.build_filenamev([this._baseDir, 'history.json']);
    }

    get imagesDir() {
        return this._imagesDir;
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

        const baseDirSafe = await this._isRealDirectoryAsync(this._baseDir, cancellable);
        const imagesDirSafe = baseDirSafe && await this._isRealDirectoryAsync(this._imagesDir, cancellable);
        if (!baseDirSafe || !imagesDirSafe) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.PERMISSION_DENIED,
                message: 'Refusing to write inside symlinked Clip storage directory',
            });
        }
    }

    /**
     * Resolves a safe image thumbnail path inside `images/`.
     *
     * @param {string} imageFile
     * @returns {string|null}
     */
    getImagePath(imageFile) {
        if (typeof imageFile !== 'string' || !imageFile)
            return null;
        if (imageFile.includes('/') || imageFile.includes('..') || imageFile.includes('\0'))
            return null;
        return GLib.build_filenamev([this._imagesDir, imageFile]);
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
     * Deletes one or more persisted image thumbnail files asynchronously after
     * verifying storage directories and each target are non-symlink regular files.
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

        const {deleteFileNoFollowAsync} = await ensureAsyncHelpers();
        const deleted = [];
        for (const name of filenames) {
            if (cancellable?.is_cancelled())
                return deleted;
            const targetPath = this.getImagePath(name);
            if (!targetPath)
                continue;
            try {
                const file = Gio.File.new_for_path(targetPath);
                if (await deleteFileNoFollowAsync(file, cancellable))
                    deleted.push(name);
            } catch {
                // Already removed or cancelled
            }
        }
        return deleted;
    }

    /**
     * Scans `images/` asynchronously and removes any `.png` files that are no
     * longer referenced by any entry in `activeItems`, only when both storage
     * directories are real non-symlink directories.
     *
     * @param {Array<object>} [activeItems=[]]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>} Removed orphan filenames.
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
