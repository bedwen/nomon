/**
 * services/artLoader.js
 *
 * Single responsibility: safely resolve local (file://) and opt-in remote (https://)
 * MPRIS cover art URLs asynchronously with caching, size limits, SSRF validation,
 * cancellation, and automatic temp-file cleanup via ResourceTracker (zero sync I/O).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    classifyArtUrl,
    isSafeRemoteArtUrl,
    sanitizeCssUrl,
} from '../logic/artUrlLogic.js';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/mpris.test.js).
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

export {classifyArtUrl, isSafeRemoteArtUrl, sanitizeCssUrl};

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_MAX_ENTRIES = 16;
const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds
const READ_CHUNK_SIZE = 64 * 1024; // 64 KiB

function readStreamWithLimit(inputStream, maxBytes, cancellable) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let totalBytes = 0;
        let settled = false;
        let cancelHandlerId = 0;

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

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;

            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler(cancellable, id, inCancelCallback);
            }

            closeQuietly();
            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Artwork download cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Artwork download cancelled'), true);
            });
        }

        const readNext = () => {
            if (settled)
                return;

            if (cancellable?.is_cancelled()) {
                finish(true, new Error('Artwork download cancelled'));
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
                        finish(true, err);
                        return;
                    }

                    if (settled)
                        return;

                    const size = bytes ? bytes.get_size() : 0;
                    if (size === 0) {
                        if (totalBytes === 0) {
                            finish(true, new Error('Empty artwork response'));
                            return;
                        }
                        const merged = new Uint8Array(totalBytes);
                        let offset = 0;
                        for (const chunk of chunks) {
                            merged.set(chunk, offset);
                            offset += chunk.byteLength;
                        }
                        finish(false, merged);
                        return;
                    }

                    totalBytes += size;
                    if (totalBytes > maxBytes) {
                        finish(true, new Error(`Artwork exceeds ${maxBytes} byte limit`));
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
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;

            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler(cancellable, id, inCancelCallback);
            }

            if (isError)
                reject(result);
            else
                resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            finish(true, new Error('Artwork download cancelled'));
            return;
        }

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish(true, new Error('Artwork download cancelled'), true);
            });
        }

        remoteFile.read_async(
            GLib.PRIORITY_DEFAULT,
            cancellable ?? null,
            (file, res) => {
                try {
                    const stream = file.read_finish(res);
                    if (settled) {
                        try {
                            stream?.close_async(GLib.PRIORITY_DEFAULT, null, (s, closeRes) => {
                                try {
                                    s.close_finish(closeRes);
                                } catch {
                                    // Ignore close errors
                                }
                            });
                        } catch {
                            // Ignore close errors
                        }
                        return;
                    }
                    finish(false, stream);
                } catch (err) {
                    finish(true, err);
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
        timeoutMs = DEFAULT_TIMEOUT_MS,
        cacheDir = GLib.get_tmp_dir(),
        fileFactory = uri => Gio.File.new_for_uri(uri),
        allowRemote = false,
    } = {}) {
        this._tracker = tracker;
        this._maxBytes = maxBytes;
        this._maxEntries = Math.max(1, maxEntries);
        this._timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
            ? Math.ceil(timeoutMs)
            : DEFAULT_TIMEOUT_MS;
        this._cacheDir = cacheDir;
        this._fileFactory = fileFactory;
        this._allowRemote = Boolean(allowRemote);
        this._cache = new Map(); // remoteUrl -> {file, uri}
        this._inFlight = new Map(); // remoteUrl -> {scope, cancellable, waiters, settled, promise}
        this._seq = 0;

        this._tracker.addCleanup(() => {
            this._clearCache();
        });
    }

    get allowRemote() {
        return this._allowRemote;
    }

    setAllowRemote(enabled) {
        const next = Boolean(enabled);
        if (this._allowRemote === next)
            return;

        this._allowRemote = next;
        if (!next) {
            for (const flight of this._inFlight.values())
                flight.cancellable.cancel();
            this._clearCache();
        }
    }

    /**
     * Resolves an artUrl to a local file:// URI asynchronously, or null when
     * remote fetching is disabled (default), on unsupported/blocked URL, error,
     * oversize payload, timeout, or cancellation.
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

        // Offline by default: never fetch remote URLs unless explicitly opted in
        // and validated as a public HTTPS URL.
        if (!this._allowRemote || !isSafeRemoteArtUrl(trimmed))
            return null;

        const cached = this._cache.get(trimmed);
        if (cached) {
            // Refresh LRU order
            this._cache.delete(trimmed);
            this._cache.set(trimmed, cached);
            return cached.uri;
        }

        if (!disconnectCancellableHandler) {
            await ensureDisconnectCancellableHandler();
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;
        }

        let flight = this._inFlight.get(trimmed);
        if (!flight || flight.cancellable.is_cancelled())
            flight = this._startFlight(trimmed);

        return this._awaitFlight(flight, cancellable);
    }

    _startFlight(url) {
        const scope = this._tracker.createScope();
        const internalCancellable = scope.createCancellable();

        const flight = {
            url,
            scope,
            cancellable: internalCancellable,
            waiters: 0,
            settled: false,
            promise: null,
        };

        scope.timeout(this._timeoutMs, () => {
            internalCancellable.cancel();
            return false;
        });

        flight.promise = this._downloadRemote(url, internalCancellable)
            .finally(() => {
                flight.settled = true;
                if (this._inFlight.get(url) === flight)
                    this._inFlight.delete(url);
                scope.dispose();
            });

        this._inFlight.set(url, flight);
        return flight;
    }

    _awaitFlight(flight, cancellable) {
        flight.waiters += 1;

        if (!cancellable) {
            return flight.promise.finally(() => {
                flight.waiters = Math.max(0, flight.waiters - 1);
            });
        }

        return new Promise(resolve => {
            let done = false;
            let cancelHandlerId = 0;

            const finish = (value, inCancelCallback = false) => {
                if (done)
                    return;
                done = true;

                if (cancelHandlerId) {
                    const id = cancelHandlerId;
                    cancelHandlerId = 0;
                    disconnectCancellableHandler(cancellable, id, inCancelCallback);
                }

                flight.waiters = Math.max(0, flight.waiters - 1);
                if (inCancelCallback && flight.waiters === 0 && !flight.settled)
                    flight.cancellable.cancel();

                resolve(value);
            };

            if (cancellable.is_cancelled()) {
                finish(null, true);
                return;
            }

            cancelHandlerId = cancellable.connect(() => {
                finish(null, true);
            });

            flight.promise.then(
                uri => finish(cancellable.is_cancelled() ? null : uri, false),
                () => finish(null, false)
            );
        });
    }

    async _downloadRemote(url, cancellable) {
        if (!this._allowRemote || !isSafeRemoteArtUrl(url))
            return null;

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
