/**
 * services/artLoader.js
 *
 * Single responsibility: safely resolve local (file://) and remote (http://, https://)
 * MPRIS cover art URLs asynchronously with caching, size limits, cancellation,
 * and automatic temp-file cleanup via ResourceTracker (zero sync I/O).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_MAX_ENTRIES = 16;
const READ_CHUNK_SIZE = 64 * 1024; // 64 KiB

/**
 * Classifies an MPRIS artUrl into 'file', 'remote', or 'unsupported'.
 */
export function classifyArtUrl(artUrl) {
    if (typeof artUrl !== 'string')
        return 'unsupported';

    const trimmed = artUrl.trim();
    if (!trimmed || /[\r\n]/.test(trimmed))
        return 'unsupported';

    if (trimmed.startsWith('file://'))
        return 'file';

    if (trimmed.startsWith('https://') || trimmed.startsWith('http://'))
        return 'remote';

    return 'unsupported';
}

/**
 * Escapes characters that could break a CSS url('...') declaration.
 */
export function sanitizeCssUrl(uri) {
    return String(uri ?? '')
        .trim()
        .replace(/[\r\n]/g, '')
        .replace(/'/g, '%27')
        .replace(/\)/g, '%29');
}

function readStreamWithLimit(inputStream, maxBytes, cancellable) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let totalBytes = 0;

        const closeQuietly = () => {
            try {
                inputStream.close_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
                    try {
                        s.close_finish(res);
                    } catch {
                        // Ignore close errors
                    }
                });
            } catch {
                // Already closed
            }
        };

        const readNext = () => {
            if (cancellable?.is_cancelled()) {
                closeQuietly();
                reject(new Error('Artwork download cancelled'));
                return;
            }

            inputStream.read_bytes_async(
                READ_CHUNK_SIZE,
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (stream, res) => {
                    let bytes;
                    try {
                        bytes = stream.read_bytes_finish(res);
                    } catch (err) {
                        closeQuietly();
                        reject(err);
                        return;
                    }

                    const size = bytes ? bytes.get_size() : 0;
                    if (size === 0) {
                        closeQuietly();
                        if (totalBytes === 0) {
                            reject(new Error('Empty artwork response'));
                            return;
                        }
                        const merged = new Uint8Array(totalBytes);
                        let offset = 0;
                        for (const chunk of chunks) {
                            merged.set(chunk, offset);
                            offset += chunk.byteLength;
                        }
                        resolve(merged);
                        return;
                    }

                    totalBytes += size;
                    if (totalBytes > maxBytes) {
                        closeQuietly();
                        reject(new Error(`Artwork exceeds ${maxBytes} byte limit`));
                        return;
                    }

                    chunks.push(bytes.toArray());
                    readNext();
                }
            );
        };

        readNext();
    });
}

function openRemoteStream(remoteFile, cancellable) {
    return new Promise((resolve, reject) => {
        remoteFile.read_async(
            GLib.PRIORITY_DEFAULT,
            cancellable ?? null,
            (file, res) => {
                try {
                    resolve(file.read_finish(res));
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

function writeTempBytes(targetFile, data, cancellable) {
    return new Promise((resolve, reject) => {
        const bytes = new GLib.Bytes(data);
        targetFile.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.PRIVATE,
            cancellable ?? null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                    resolve(file.get_uri());
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

function deleteFileAsync(file) {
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

export class ArtLoader {
    constructor(tracker, {
        maxBytes = DEFAULT_MAX_BYTES,
        maxEntries = DEFAULT_MAX_ENTRIES,
        cacheDir = GLib.get_tmp_dir(),
        fileFactory = uri => Gio.File.new_for_uri(uri),
    } = {}) {
        this._tracker = tracker;
        this._maxBytes = maxBytes;
        this._maxEntries = Math.max(1, maxEntries);
        this._cacheDir = cacheDir;
        this._fileFactory = fileFactory;
        this._cache = new Map(); // remoteUrl -> {file, uri}
        this._inFlight = new Map(); // remoteUrl -> Promise<string|null>
        this._seq = 0;

        this._tracker.addCleanup(() => {
            this._clearCache();
        });
    }

    /**
     * Resolves an artUrl to a local file:// URI asynchronously, or null on
     * unsupported scheme, error, oversize payload, or cancellation.
     */
    async resolve(artUrl, cancellable = null) {
        if (this._tracker.disposed || cancellable?.is_cancelled())
            return null;

        const kind = classifyArtUrl(artUrl);
        if (kind === 'unsupported')
            return null;

        const trimmed = artUrl.trim();
        if (kind === 'file')
            return trimmed;

        const cached = this._cache.get(trimmed);
        if (cached) {
            // Refresh LRU order
            this._cache.delete(trimmed);
            this._cache.set(trimmed, cached);
            return cached.uri;
        }

        if (this._inFlight.has(trimmed))
            return this._inFlight.get(trimmed);

        const promise = this._downloadRemote(trimmed, cancellable)
            .finally(() => {
                if (this._inFlight.get(trimmed) === promise)
                    this._inFlight.delete(trimmed);
            });

        this._inFlight.set(trimmed, promise);
        return promise;
    }

    async _downloadRemote(url, cancellable) {
        let tempFile = null;
        try {
            const remoteFile = this._fileFactory(url);
            const stream = await openRemoteStream(remoteFile, cancellable);
            const data = await readStreamWithLimit(stream, this._maxBytes, cancellable);

            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            const uniqueName = `nomon-island-art-${GLib.get_monotonic_time()}-${++this._seq}.img`;
            const targetPath = GLib.build_filenamev([this._cacheDir, uniqueName]);
            tempFile = Gio.File.new_for_path(targetPath);

            const localUri = await writeTempBytes(tempFile, data, cancellable);
            if (this._tracker.disposed || cancellable?.is_cancelled()) {
                deleteFileAsync(tempFile);
                return null;
            }

            this._storeCache(url, tempFile, localUri);
            return localUri;
        } catch {
            if (tempFile)
                deleteFileAsync(tempFile);
            return null;
        }
    }

    _storeCache(url, file, uri) {
        const existing = this._cache.get(url);
        if (existing) {
            deleteFileAsync(existing.file);
            this._cache.delete(url);
        }

        this._cache.set(url, {file, uri});

        while (this._cache.size > this._maxEntries) {
            const oldestKey = this._cache.keys().next().value;
            const oldest = this._cache.get(oldestKey);
            this._cache.delete(oldestKey);
            if (oldest?.file)
                deleteFileAsync(oldest.file);
        }
    }

    _clearCache() {
        for (const entry of this._cache.values()) {
            if (entry?.file)
                deleteFileAsync(entry.file);
        }
        this._cache.clear();
        this._inFlight.clear();
    }
}
