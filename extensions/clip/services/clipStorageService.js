/**
 * extensions/clip/services/clipStorageService.js
 *
 * Asynchronous local persistence for clipboard history and PNG image thumbnails
 * under `$XDG_DATA_HOME/nomon-clip/` with strict owner-only permissions
 * (0700 directories, 0600 files). Zero subprocesses, zero synchronous I/O.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectoryAsync, listDirectory, readTextFile} from '../lib/shared/async.js';
import {
    deserializeHistory,
    findOrphanImageFiles,
    serializeHistory,
} from '../logic/clipStore.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.File.prototype, 'set_attributes_async', 'set_attributes_finish');

const OWNER_FILE_MODE = 0o600;
const OWNER_DIR_MODE = 0o700;
const PRIVATE_REPLACE_FLAGS =
    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION;
const textEncoder = new TextEncoder();

/**
 * Sets POSIX mode bits asynchronously (best effort).
 *
 * @param {string} path
 * @param {number} mode
 * @param {Gio.Cancellable|null} [cancellable=null]
 */
async function setModeAsync(path, mode, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(path);
        const info = new Gio.FileInfo();
        info.set_attribute_uint32('unix::mode', mode);
        await file.set_attributes_async(
            info,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    } catch {
        // Ignore on filesystems without POSIX mode support
    }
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
        this._historyPath = GLib.build_filenamev([this._baseDir, 'history.json']);
        this._dirsReady = false;
    }

    get imagesDir() {
        return this._imagesDir;
    }

    get historyPath() {
        return this._historyPath;
    }

    async _ensureDirs(cancellable = null) {
        if (this._dirsReady)
            return;
        await ensureDirectoryAsync(this._imagesDir, cancellable, OWNER_DIR_MODE);
        await setModeAsync(this._baseDir, OWNER_DIR_MODE, cancellable);
        await setModeAsync(this._imagesDir, OWNER_DIR_MODE, cancellable);
        this._dirsReady = true;
    }

    async _writePrivateBytesAsync(targetPath, bytes, cancellable = null) {
        const file = Gio.File.new_for_path(targetPath);
        await file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            PRIVATE_REPLACE_FLAGS,
            cancellable
        );
        await setModeAsync(targetPath, OWNER_FILE_MODE, cancellable);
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
            const raw = await readTextFile(this._historyPath, cancellable);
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
        await this._ensureDirs(cancellable);
        const json = serializeHistory(items);
        const bytes = new GLib.Bytes(textEncoder.encode(json));
        await this._writePrivateBytesAsync(this._historyPath, bytes, cancellable);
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

        await this._ensureDirs(cancellable);
        await this._writePrivateBytesAsync(targetPath, bytes, cancellable);
        return filename;
    }

    /**
     * Reads a persisted PNG image back as GLib.Bytes asynchronously.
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
     * Deletes one or more persisted image thumbnail files asynchronously.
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
     * Scans `images/` asynchronously and removes any `.png` files that are no
     * longer referenced by any entry in `activeItems`.
     *
     * @param {Array<object>} [activeItems=[]]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>} Removed orphan filenames.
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
