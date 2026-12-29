/**
 * extensions/island/services/shelfThumbnailService.js
 *
 * Strictly offline asynchronous thumbnail loader and bounded LRU cache for
 * Nomon Shelf items inside Nomon Island.
 *
 * - Reads cached shelf images from `$XDG_DATA_HOME/nomon-shelf/images` and
 *   local raster image files (PNG, JPEG, WebP) from disk.
 * - Zero network imports or remote fetches.
 * - Zero synchronous I/O: all filesystem queries, reads, writes, and deletions
 *   are async with Gio.Cancellable and ResourceTracker lifecycle cleanup.
 * - Uses Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS to reject symbolic links
 *   and enforces strict file-size and magic-byte validation before decoding.
 */

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    classifyShelfItemPreview,
    DEFAULT_MAX_CACHE_ENTRIES,
    DEFAULT_MAX_THUMBNAIL_FILE_BYTES,
    DEFAULT_SLOT_THUMB_SIZE,
    hasValidShelfImageMagicBytes,
    isValidThumbnailFileSize,
    SHELF_PREVIEW_KINDS,
} from '../logic/shelfPreviewLogic.js';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests.
let disconnectCancellableHandler = null;
let disconnectLoaderPromise = null;

function ensureDisconnectCancellableHandler() {
    if (disconnectCancellableHandler)
        return Promise.resolve(disconnectCancellableHandler);

    if (!disconnectLoaderPromise) {
        disconnectLoaderPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'))
            .then(mod => {
                disconnectCancellableHandler = mod.disconnectCancellableHandler;
                return disconnectCancellableHandler;
            });
    }

    return disconnectLoaderPromise;
}

export const READ_CHUNK_SIZE = 256 * 1024; // 256 KiB
const MAGIC_HEADER_BYTES = 12;
const MIN_TARGET_SIZE = 24;
const MAX_TARGET_SIZE = 512;
const THUMB_FILE_PREFIX = 'nomon-island-shelf-thumb-';

function getDefaultShelfImagesDir() {
    const dataDir = GLib.get_user_data_dir();
    return GLib.build_filenamev([dataDir, 'nomon-shelf', 'images']);
}

function getDefaultThumbCacheDir() {
    const baseDir = GLib.get_user_runtime_dir() || GLib.get_tmp_dir();
    return GLib.build_filenamev([baseDir, 'nomon-island-shelf-thumbs']);
}

function clampTargetSize(size) {
    if (typeof size !== 'number' || !Number.isFinite(size))
        return DEFAULT_SLOT_THUMB_SIZE;
    return Math.max(MIN_TARGET_SIZE, Math.min(MAX_TARGET_SIZE, Math.round(size)));
}

function readLeadingBytes(bytes, maxLen) {
    if (!bytes)
        return null;
    const size = bytes.get_size();
    if (size <= 0)
        return null;
    const count = Math.min(size, maxLen);
    try {
        if (typeof bytes.new_from_bytes === 'function') {
            const slice = bytes.new_from_bytes(0, count);
            return slice.get_data() ?? slice.toArray();
        }
        if (typeof GLib.Bytes.new_from_bytes === 'function') {
            const slice = GLib.Bytes.new_from_bytes(bytes, 0, count);
            return slice.get_data() ?? slice.toArray();
        }
    } catch {
        // Fall through to get_data() on runtimes with different GBytes introspection
    }
    const data = bytes.get_data();
    return data ? data.subarray(0, count) : null;
}

function closeStreamQuietly(stream) {
    if (!stream || typeof stream.close_async !== 'function')
        return;
    try {
        stream.close_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
            try {
                s.close_finish(res);
            } catch {
                // Ignore close errors
            }
        });
    } catch {
        // Already closed
    }
}

function deleteFileAsync(file) {
    if (!file)
        return;
    try {
        file.delete_async(GLib.PRIORITY_DEFAULT, null, (f, res) => {
            try {
                f.delete_finish(res);
            } catch {
                // Already deleted or missing
            }
        });
    } catch {
        // Ignore cleanup errors
    }
}

function safeDisconnectCancellable(cancellable, handlerId, defer = false) {
    if (!cancellable || !handlerId)
        return;

    if (disconnectCancellableHandler) {
        disconnectCancellableHandler(cancellable, handlerId, defer);
        return;
    }

    const disconnect = () => {
        try {
            cancellable.disconnect(handlerId);
        } catch {
            // Handler already disconnected
        }
    };

    if (defer) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            disconnect();
            return GLib.SOURCE_REMOVE;
        });
    } else {
        disconnect();
    }
}

function abortOutputStreamQuietly(outStream, targetFile = null) {
    if (outStream && typeof outStream.close_async === 'function') {
        const abortCancellable = new Gio.Cancellable();
        abortCancellable.cancel();
        try {
            outStream.close_async(GLib.PRIORITY_DEFAULT, abortCancellable, (stream, res) => {
                try {
                    stream.close_finish(res);
                } catch {
                    // Expected when aborting output stream
                }
                if (targetFile)
                    deleteFileAsync(targetFile);
            });
            return;
        } catch {
            // Fall through to delete targetFile
        }
    }
    if (targetFile)
        deleteFileAsync(targetFile);
}

function queryInfoNoFollowAsync(file, attributes, cancellable) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail file query cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail file query cancelled'), true);
            });
        }

        try {
            file.query_info_async(
                attributes,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (f, res) => {
                    let info;
                    try {
                        info = f.query_info_finish(res);
                    } catch (err) {
                        finish(true, err);
                        return;
                    }
                    if (settled)
                        return;
                    finish(false, info);
                }
            );
        } catch (err) {
            finish(true, err);
        }
    });
}

async function isRealDirectoryNoFollowAsync(dirPath, cancellable) {
    try {
        const dirFile = Gio.File.new_for_path(dirPath);
        const info = await queryInfoNoFollowAsync(
            dirFile,
            'standard::type,standard::is-symlink',
            cancellable
        );
        return !info.get_is_symlink() && info.get_file_type() === Gio.FileType.DIRECTORY;
    } catch {
        return false;
    }
}

function openFileStreamAsync(file, cancellable) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail read cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail read cancelled'), true);
            });
        }

        try {
            file.read_async(
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (f, res) => {
                    try {
                        const stream = f.read_finish(res);
                        if (settled) {
                            closeStreamQuietly(stream);
                            return;
                        }
                        finish(false, stream);
                    } catch (err) {
                        finish(true, err);
                    }
                }
            );
        } catch (err) {
            finish(true, err);
        }
    });
}

export function readStreamWithLimitAsync(inputStream, maxBytes, cancellable) {
    return new Promise((resolve, reject) => {
        const memStream = Gio.MemoryInputStream.new();
        let totalBytes = 0;
        let headerChecked = false;
        let headerBuf = null;
        let headerLen = 0;
        let settled = false;
        let readPending = false;
        let inputClosed = false;
        let cancelHandlerId = 0;

        const closeInputOnce = (defer = false) => {
            if (inputClosed)
                return;
            inputClosed = true;
            if (defer) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    closeStreamQuietly(inputStream);
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                closeStreamQuietly(inputStream);
            }
        };

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (!readPending)
                closeInputOnce(inCancelCallback);
            if (isError) {
                if (inCancelCallback) {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        closeStreamQuietly(memStream);
                        return GLib.SOURCE_REMOVE;
                    });
                } else {
                    closeStreamQuietly(memStream);
                }
                reject(result);
            } else {
                resolve(result);
            }
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail stream cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail stream cancelled'), true);
            });
        }

        const readNext = () => {
            if (settled)
                return;
            if (cancellable?.is_cancelled()) {
                finish(true, new Error('Thumbnail stream cancelled'));
                return;
            }

            readPending = true;
            try {
                inputStream.read_bytes_async(
                    READ_CHUNK_SIZE,
                    GLib.PRIORITY_DEFAULT,
                    cancellable ?? null,
                    (stream, res) => {
                        readPending = false;
                        try {
                            let bytes;
                            try {
                                bytes = stream.read_bytes_finish(res);
                            } catch (err) {
                                if (settled) {
                                    closeInputOnce(false);
                                    return;
                                }
                                finish(true, err);
                                return;
                            }

                            if (settled) {
                                closeInputOnce(false);
                                return;
                            }

                            const size = bytes ? bytes.get_size() : 0;
                            if (size === 0) {
                                if (totalBytes === 0) {
                                    finish(true, new Error('Empty image file'));
                                    return;
                                }
                                if (!headerChecked) {
                                    const headerBytes = headerBuf ? headerBuf.subarray(0, headerLen) : null;
                                    if (!hasValidShelfImageMagicBytes(headerBytes)) {
                                        finish(true, new Error('Invalid image header'));
                                        return;
                                    }
                                }
                                finish(false, memStream);
                                return;
                            }

                            totalBytes += size;
                            if (totalBytes > maxBytes) {
                                finish(true, new Error(`Image exceeds ${maxBytes} byte limit`));
                                return;
                            }

                            if (!headerChecked) {
                                if (headerLen === 0 && size >= MAGIC_HEADER_BYTES) {
                                    const headerBytes = readLeadingBytes(bytes, MAGIC_HEADER_BYTES);
                                    headerChecked = true;
                                    if (!hasValidShelfImageMagicBytes(headerBytes)) {
                                        finish(true, new Error('Invalid image header'));
                                        return;
                                    }
                                } else {
                                    if (!headerBuf)
                                        headerBuf = new Uint8Array(MAGIC_HEADER_BYTES);
                                    const needed = Math.min(MAGIC_HEADER_BYTES - headerLen, size);
                                    const headerBytes = readLeadingBytes(bytes, needed);
                                    if (!headerBytes || headerBytes.length < needed) {
                                        finish(true, new Error('Invalid image header'));
                                        return;
                                    }
                                    headerBuf.set(headerBytes, headerLen);
                                    headerLen += needed;
                                    if (headerLen >= MAGIC_HEADER_BYTES) {
                                        headerChecked = true;
                                        if (!hasValidShelfImageMagicBytes(headerBuf)) {
                                            finish(true, new Error('Invalid image header'));
                                            return;
                                        }
                                    }
                                }
                            }

                            memStream.add_bytes(bytes);
                            readNext();
                        } catch (err) {
                            if (settled) {
                                closeInputOnce(false);
                                return;
                            }
                            finish(true, err);
                        }
                    }
                );
            } catch (err) {
                readPending = false;
                finish(true, err);
            }
        };

        readNext();
    });
}

function decodeScaledPixbufAsync(memStream, targetSize, cancellable) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            closeStreamQuietly(memStream);
            finish(true, new Error('Thumbnail decode cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail decode cancelled'), true);
            });
        }

        try {
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                memStream,
                targetSize,
                targetSize,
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
                    closeStreamQuietly(memStream);
                    if (settled)
                        return;
                    if (error)
                        finish(true, error);
                    else
                        finish(false, pixbuf);
                }
            );
        } catch (err) {
            closeStreamQuietly(memStream);
            finish(true, err);
        }
    });
}

function ensureCacheDirAsync(cacheDir, cancellable) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail cache dir setup cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail cache dir setup cancelled'), true);
            });
        }

        const dirFile = Gio.File.new_for_path(cacheDir);

        const verifyAndApplyPermissions = () => {
            if (settled)
                return;
            queryInfoNoFollowAsync(dirFile, 'standard::type,standard::is-symlink', cancellable)
                .then(info => {
                    if (settled)
                        return;
                    if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.DIRECTORY) {
                        finish(true, new Error('Thumbnail cache directory is not a regular directory'));
                        return;
                    }
                    const modeInfo = new Gio.FileInfo();
                    modeInfo.set_attribute_uint32('unix::mode', 0o700);
                    try {
                        dirFile.set_attributes_async(
                            modeInfo,
                            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                            GLib.PRIORITY_DEFAULT,
                            cancellable ?? null,
                            (file, res) => {
                                try {
                                    file.set_attributes_finish(res);
                                } catch {
                                    // Ignore on filesystems without unix::mode support
                                }
                                finish(false, dirFile);
                            }
                        );
                    } catch {
                        finish(false, dirFile);
                    }
                })
                .catch(err => {
                    finish(true, err);
                });
        };

        try {
            dirFile.make_directory_async(
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (file, res) => {
                    try {
                        try {
                            file.make_directory_finish(res);
                        } catch (err) {
                            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                                finish(true, err);
                                return;
                            }
                        }
                        if (settled)
                            return;
                        verifyAndApplyPermissions();
                    } catch (err) {
                        finish(true, err);
                    }
                }
            );
        } catch (err) {
            finish(true, err);
        }
    });
}

function closeOutputStreamAsync(outStream, cancellable = null, targetFile = null) {
    return new Promise((resolve, reject) => {
        if (!outStream || typeof outStream.close_async !== 'function') {
            resolve();
            return;
        }

        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail close cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail close cancelled'), true);
            });
        }

        try {
            outStream.close_async(GLib.PRIORITY_DEFAULT, cancellable ?? null, (stream, res) => {
                let error = null;
                try {
                    stream.close_finish(res);
                } catch (err) {
                    error = err;
                }
                if (settled) {
                    if (targetFile)
                        deleteFileAsync(targetFile);
                    return;
                }
                if (error)
                    finish(true, error);
                else
                    finish(false, undefined);
            });
        } catch (err) {
            finish(true, err);
        }
    });
}

function replaceFileOutputStreamAsync(targetFile, cancellable) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Thumbnail write cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail write cancelled'), true);
            });
        }

        try {
            targetFile.replace_async(
                null,
                false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (file, res) => {
                    let stream;
                    try {
                        stream = file.replace_finish(res);
                    } catch (err) {
                        finish(true, err);
                        return;
                    }
                    if (settled) {
                        abortOutputStreamQuietly(stream, targetFile);
                        return;
                    }
                    finish(false, stream);
                }
            );
        } catch (err) {
            finish(true, err);
        }
    });
}

function savePixbufToStreamAsync(pixbuf, outStream, cancellable, onCallbackDone = null) {
    return new Promise((resolve, reject) => {
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                safeDisconnectCancellable(cancellable, id, inCancelCallback);
            }
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            onCallbackDone?.(false);
            finish(true, new Error('Thumbnail encode cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Thumbnail encode cancelled'), true);
            });
        }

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
                    const wasSettled = settled;
                    try {
                        onCallbackDone?.(wasSettled);
                    } catch {
                        // Ignore cleanup callback errors
                    }
                    if (wasSettled)
                        return;
                    if (error) {
                        finish(true, error);
                        return;
                    }
                    if (!saved) {
                        finish(true, new Error('Failed to encode PNG thumbnail'));
                        return;
                    }
                    finish(false, undefined);
                }
            );
        } catch (err) {
            onCallbackDone?.(false);
            finish(true, err);
        }
    });
}

async function savePixbufToTempPngAsync(targetFile, pixbuf, cancellable) {
    const outStream = await replaceFileOutputStreamAsync(targetFile, cancellable);
    let savePending = true;
    try {
        await savePixbufToStreamAsync(pixbuf, outStream, cancellable, wasSettled => {
            savePending = false;
            if (wasSettled)
                abortOutputStreamQuietly(outStream, targetFile);
        });
        if (cancellable?.is_cancelled())
            throw new Error('Thumbnail encode cancelled');
        await closeOutputStreamAsync(outStream, cancellable, targetFile);
        return targetFile.get_uri();
    } catch (err) {
        if (!savePending)
            abortOutputStreamQuietly(outStream, targetFile);
        else
            deleteFileAsync(targetFile);
        throw err;
    }
}

function cleanupStaleThumbFilesAsync(cacheDir, activePrefix, cancellable) {
    const dirFile = Gio.File.new_for_path(cacheDir);
    try {
        dirFile.enumerate_children_async(
            'standard::name,standard::type,standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_LOW,
            cancellable ?? null,
            (file, res) => {
                let enumerator;
                try {
                    enumerator = file.enumerate_children_finish(res);
                } catch {
                    return;
                }

                const closeEnumerator = () => {
                    try {
                        enumerator.close_async(GLib.PRIORITY_LOW, null, (e, closeRes) => {
                            try {
                                e.close_finish(closeRes);
                            } catch {
                                // Ignore close errors
                            }
                        });
                    } catch {
                        // Ignore close errors
                    }
                };

                const nextBatch = () => {
                    if (cancellable?.is_cancelled()) {
                        closeEnumerator();
                        return;
                    }

                    enumerator.next_files_async(
                        32,
                        GLib.PRIORITY_LOW,
                        cancellable ?? null,
                        (e, batchRes) => {
                            let infos;
                            try {
                                infos = e.next_files_finish(batchRes);
                            } catch {
                                closeEnumerator();
                                return;
                            }

                            if (!infos || infos.length === 0) {
                                closeEnumerator();
                                return;
                            }

                            for (const info of infos) {
                                const name = info.get_name();
                                if (!name || !name.startsWith(THUMB_FILE_PREFIX) || !name.endsWith('.png'))
                                    continue;
                                if (activePrefix && name.startsWith(activePrefix))
                                    continue;
                                if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
                                    continue;
                                deleteFileAsync(dirFile.get_child(name));
                            }
                            nextBatch();
                        }
                    );
                };

                nextBatch();
            }
        );
    } catch {
        // Ignore enumeration errors
    }
}

export class ShelfThumbnailService {
    constructor(tracker, {
        maxBytes = DEFAULT_MAX_THUMBNAIL_FILE_BYTES,
        maxEntries = DEFAULT_MAX_CACHE_ENTRIES,
        imagesDir = getDefaultShelfImagesDir(),
        cacheDir = getDefaultThumbCacheDir(),
        cleanupStaleOnInit = true,
    } = {}) {
        this._tracker = tracker;
        this._maxBytes = Number.isFinite(maxBytes) && maxBytes > 0
            ? Math.floor(maxBytes)
            : DEFAULT_MAX_THUMBNAIL_FILE_BYTES;
        this._maxEntries = Math.max(1, Number.isFinite(maxEntries) ? Math.floor(maxEntries) : DEFAULT_MAX_CACHE_ENTRIES);
        this._imagesDir = typeof imagesDir === 'string' && imagesDir
            ? imagesDir
            : getDefaultShelfImagesDir();
        this._cacheDir = typeof cacheDir === 'string' && cacheDir
            ? cacheDir
            : getDefaultThumbCacheDir();

        this._cache = new Map(); // fullKey -> {file, itemCacheKey, meta}
        this._inFlight = new Map(); // fullKey -> {scope, cancellable, itemCacheKey, waiters, settled, promise}
        this._seq = 0;
        this._cacheDirReady = false;
        this._instancePrefix = `${THUMB_FILE_PREFIX}${GLib.get_monotonic_time()}-`;

        if (cleanupStaleOnInit) {
            const cleanupCancellable = this._tracker.createCancellable();
            cleanupStaleThumbFilesAsync(this._cacheDir, this._instancePrefix, cleanupCancellable);
        }

        this._tracker.addCleanup(() => {
            this.clear();
        });
    }

    get imagesDir() {
        return this._imagesDir;
    }

    get cacheDir() {
        return this._cacheDir;
    }

    get cacheSize() {
        return this._cache.size;
    }

    /**
     * Resolves a safe local filesystem path for an image shelf item, or null
     * if the item is not a supported local/cached raster image.
     *
     * @param {object|null} item
     * @returns {{filePath: string, itemCacheKey: string, isCachedImage: boolean}|null}
     */
    _resolveSource(item) {
        const classification = classifyShelfItemPreview(item);
        if (classification.kind === SHELF_PREVIEW_KINDS.IMAGE_CACHE && classification.source) {
            const resolved = GLib.build_filenamev([this._imagesDir, classification.source]);
            const prefix = this._imagesDir.endsWith('/') ? this._imagesDir : `${this._imagesDir}/`;
            if (!resolved.startsWith(prefix))
                return null;
            return {
                filePath: resolved,
                itemCacheKey: classification.cacheKey,
                isCachedImage: true,
            };
        }

        if (classification.kind === SHELF_PREVIEW_KINDS.IMAGE_FILE && classification.source) {
            return {
                filePath: classification.source,
                itemCacheKey: classification.cacheKey,
                isCachedImage: false,
            };
        }

        return null;
    }

    /**
     * Asynchronously loads, validates, and scales a local thumbnail for a
     * shelf item. Returns `{uri, width, height, sizeBytes, cacheKey}` on
     * success, or `null` when unsupported, invalid, symlinked, oversized,
     * unreadable, or cancelled.
     *
     * @param {object|null} item
     * @param {object} [options]
     * @param {number} [options.targetSize=DEFAULT_SLOT_THUMB_SIZE]
     * @param {Gio.Cancellable|null} [options.cancellable=null]
     * @returns {Promise<{uri: string, width: number, height: number, sizeBytes: number, cacheKey: string}|null>}
     */
    async loadThumbnail(item, {
        targetSize = DEFAULT_SLOT_THUMB_SIZE,
        cancellable = null,
    } = {}) {
        if (this._tracker.disposed || cancellable?.is_cancelled())
            return null;

        const source = this._resolveSource(item);
        if (!source)
            return null;

        const clampedSize = clampTargetSize(targetSize);
        const fullKey = `${source.itemCacheKey}@${clampedSize}`;

        const cached = this._cache.get(fullKey);
        if (cached) {
            // Refresh LRU order
            this._cache.delete(fullKey);
            this._cache.set(fullKey, cached);
            return {...cached.meta};
        }

        if (!disconnectCancellableHandler) {
            await ensureDisconnectCancellableHandler();
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;
        }

        let flight = this._inFlight.get(fullKey);
        if (!flight || flight.cancellable.is_cancelled())
            flight = this._startFlight(source, fullKey, clampedSize);

        return this._awaitFlight(flight, cancellable);
    }

    _startFlight(source, fullKey, targetSize) {
        const scope = this._tracker.createScope();
        const flightCancellable = scope.createCancellable();
        const flight = {
            scope,
            cancellable: flightCancellable,
            itemCacheKey: source.itemCacheKey,
            waiters: 0,
            settled: false,
            promise: null,
        };

        flight.promise = this._decodeAndCache(source, fullKey, targetSize, flightCancellable)
            .catch(() => null)
            .finally(() => {
                flight.settled = true;
                if (this._inFlight.get(fullKey) === flight)
                    this._inFlight.delete(fullKey);
                scope.dispose();
            });

        this._inFlight.set(fullKey, flight);
        return flight;
    }

    _awaitFlight(flight, cancellable) {
        if (this._tracker.disposed || cancellable?.is_cancelled() || flight.cancellable.is_cancelled())
            return Promise.resolve(null);

        flight.waiters += 1;

        return new Promise(resolve => {
            let done = false;
            let cancelHandlerId = 0;
            let flightCancelHandlerId = 0;

            const finish = (value, cancelSource = null) => {
                if (done)
                    return;
                done = true;

                if (cancelHandlerId) {
                    const id = cancelHandlerId;
                    cancelHandlerId = 0;
                    safeDisconnectCancellable(cancellable, id, cancelSource === 'caller');
                }

                if (flightCancelHandlerId) {
                    const id = flightCancelHandlerId;
                    flightCancelHandlerId = 0;
                    safeDisconnectCancellable(flight.cancellable, id, cancelSource === 'flight');
                }

                flight.waiters = Math.max(0, flight.waiters - 1);
                if (flight.waiters === 0 && !flight.settled && !flight.cancellable.is_cancelled())
                    flight.cancellable.cancel();

                resolve(value);
            };

            if (cancellable) {
                cancelHandlerId = cancellable.connect(() => {
                    finish(null, 'caller');
                });
            }

            flightCancelHandlerId = flight.cancellable.connect(() => {
                if (!flight.settled)
                    finish(null, 'flight');
            });

            flight.promise.then(meta => {
                if (this._tracker.disposed || cancellable?.is_cancelled())
                    finish(null);
                else
                    finish(meta ? {...meta} : null);
            });
        });
    }

    async _decodeAndCache(source, fullKey, targetSize, cancellable) {
        if (this._tracker.disposed || cancellable.is_cancelled())
            return null;

        if (source.isCachedImage) {
            const safeDir = await isRealDirectoryNoFollowAsync(this._imagesDir, cancellable);
            if (!safeDir || this._tracker.disposed || cancellable.is_cancelled())
                return null;
        }

        const localFile = Gio.File.new_for_path(source.filePath);
        const info = await queryInfoNoFollowAsync(
            localFile,
            'standard::type,standard::size,standard::is-symlink',
            cancellable
        );
        if (this._tracker.disposed || cancellable.is_cancelled())
            return null;

        if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
            return null;

        const fileSize = info.get_size();
        if (!isValidThumbnailFileSize(fileSize, this._maxBytes))
            return null;

        const stream = await openFileStreamAsync(localFile, cancellable);
        const memStream = await readStreamWithLimitAsync(stream, this._maxBytes, cancellable);
        if (this._tracker.disposed || cancellable.is_cancelled()) {
            closeStreamQuietly(memStream);
            return null;
        }

        const pixbuf = await decodeScaledPixbufAsync(memStream, targetSize, cancellable);
        if (!pixbuf || this._tracker.disposed || cancellable.is_cancelled())
            return null;

        const width = pixbuf.get_width();
        const height = pixbuf.get_height();
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
            return null;

        if (!this._cacheDirReady) {
            await ensureCacheDirAsync(this._cacheDir, cancellable);
            this._cacheDirReady = true;
        }
        if (this._tracker.disposed || cancellable.is_cancelled())
            return null;

        const thumbPath = GLib.build_filenamev([
            this._cacheDir,
            `${this._instancePrefix}${++this._seq}.png`,
        ]);
        const targetFile = Gio.File.new_for_path(thumbPath);

        let uri;
        try {
            uri = await savePixbufToTempPngAsync(targetFile, pixbuf, cancellable);
        } catch {
            deleteFileAsync(targetFile);
            return null;
        }

        if (this._tracker.disposed || cancellable.is_cancelled()) {
            deleteFileAsync(targetFile);
            return null;
        }

        const meta = {
            uri,
            width,
            height,
            sizeBytes: fileSize,
            cacheKey: source.itemCacheKey,
        };
        this._storeCacheEntry(fullKey, targetFile, source.itemCacheKey, meta);
        return meta;
    }

    _storeCacheEntry(fullKey, file, itemCacheKey, meta) {
        const existing = this._cache.get(fullKey);
        if (existing) {
            deleteFileAsync(existing.file);
            this._cache.delete(fullKey);
        }

        this._cache.set(fullKey, {file, itemCacheKey, meta});

        while (this._cache.size > this._maxEntries) {
            const oldestKey = this._cache.keys().next().value;
            const oldest = this._cache.get(oldestKey);
            this._cache.delete(oldestKey);
            if (oldest)
                deleteFileAsync(oldest.file);
        }
    }

    /**
     * Evicts all cached thumbnail sizes for a single shelf item and cancels
     * any in-flight reads for it.
     *
     * @param {object|null} item
     */
    evictItem(item) {
        const classification = classifyShelfItemPreview(item);
        if (!classification.cacheKey)
            return;
        this._evictByItemCacheKey(classification.cacheKey);
    }

    /**
     * Synchronizes the thumbnail cache with the current shelf item list,
     * evicting and deleting cached thumbnails for any removed items.
     *
     * @param {Array<object>} items
     */
    syncItems(items) {
        const activeKeys = new Set();
        if (Array.isArray(items)) {
            for (const item of items) {
                const classification = classifyShelfItemPreview(item);
                if (classification.cacheKey)
                    activeKeys.add(classification.cacheKey);
            }
        }

        for (const [fullKey, entry] of [...this._cache.entries()]) {
            if (!activeKeys.has(entry.itemCacheKey)) {
                this._cache.delete(fullKey);
                deleteFileAsync(entry.file);
            }
        }

        for (const [fullKey, flight] of [...this._inFlight.entries()]) {
            if (!activeKeys.has(flight.itemCacheKey)) {
                if (!flight.cancellable.is_cancelled())
                    flight.cancellable.cancel();
                this._inFlight.delete(fullKey);
            }
        }
    }

    _evictByItemCacheKey(itemCacheKey) {
        for (const [fullKey, entry] of [...this._cache.entries()]) {
            if (entry.itemCacheKey === itemCacheKey) {
                this._cache.delete(fullKey);
                deleteFileAsync(entry.file);
            }
        }

        for (const [fullKey, flight] of [...this._inFlight.entries()]) {
            if (flight.itemCacheKey === itemCacheKey) {
                if (!flight.cancellable.is_cancelled())
                    flight.cancellable.cancel();
                this._inFlight.delete(fullKey);
            }
        }
    }

    /**
     * Cancels all in-flight thumbnail loads and deletes all cached thumbnail
     * files asynchronously.
     */
    clear() {
        for (const flight of this._inFlight.values()) {
            try {
                if (!flight.cancellable.is_cancelled())
                    flight.cancellable.cancel();
            } catch {
                // Ignore cancellation errors
            }
        }
        this._inFlight.clear();

        for (const entry of this._cache.values())
            deleteFileAsync(entry.file);
        this._cache.clear();
    }
}
