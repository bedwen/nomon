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
    ensureDirectoryAsync,
    listDirectory,
    readTextFile,
    writeBytesFile,
    writeTextFile,
} from '../lib/shared/async.js';
import {
    deserializeShelfState,
    findOrphanImageFiles,
    serializeShelfState,
} from '../logic/shelfStoreLogic.js';

Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');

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
        this._dirsReady = false;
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
        if (this._dirsReady)
            return;
        await ensureDirectoryAsync(this._baseDir, cancellable, OWNER_DIR_MODE);
        await ensureDirectoryAsync(this._imagesDir, cancellable, OWNER_DIR_MODE);
        this._dirsReady = true;
    }

    /**
     * Resolves a safe image cache path inside `images/`.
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

        await this._ensureDirs(cancellable);
        await writeBytesFile(targetPath, bytes, cancellable, {privateOnly: true});
        return filename;
    }

    /**
     * Reads a cached image back as GLib.Bytes asynchronously.
     *
     * @param {string} filename
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<GLib.Bytes|null>}
     */
    async loadImageBytes(filename, cancellable = null) {
        const targetPath = this.getImagePath(filename);
        if (!targetPath)
            return null;

        try {
            const file = Gio.File.new_for_path(targetPath);
            const [raw] = await file.load_contents_async(cancellable);
            return raw ? new GLib.Bytes(raw) : null;
        } catch {
            return null;
        }
    }

    /**
     * Deletes one or more cached image files asynchronously.
     *
     * @param {string[]} filenames
     * @param {Gio.Cancellable|null} [cancellable=null]
     */
    async deleteImages(filenames = [], cancellable = null) {
        for (const name of filenames) {
            if (cancellable?.is_cancelled())
                return;
            const targetPath = this.getImagePath(name);
            if (!targetPath)
                continue;
            try {
                const file = Gio.File.new_for_path(targetPath);
                await file.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
            } catch {
                // Already removed or cancelled
            }
        }
    }

    /**
     * Scans `images/` asynchronously and removes any cached images no longer
     * referenced by `activeItems`.
     *
     * @param {Array<object>} [activeItems=[]]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async cleanupOrphanImages(activeItems = [], cancellable = null) {
        if (cancellable?.is_cancelled())
            return [];

        let entries;
        try {
            entries = await listDirectory(this._imagesDir, cancellable);
        } catch {
            return [];
        }

        if (cancellable?.is_cancelled())
            return [];

        const orphans = findOrphanImageFiles(entries, activeItems);
        if (orphans.length > 0)
            await this.deleteImages(orphans, cancellable);

        return orphans;
    }
}
