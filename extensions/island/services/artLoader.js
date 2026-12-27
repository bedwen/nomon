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
    hasValidRasterMagicBytes,
    isBlockedRemoteHost,
    isLocalFileArtUrl,
    isSafeRemoteArtUrl,
    parseHttpsUrlHost,
    resolveRedirectUrl,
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

// Lazily loaded Soup 3.0 binding — never imported while offline-by-default is active.
let cachedSoup = null;
let soupLoaderPromise = null;

function loadSoup3() {
    if (cachedSoup)
        return Promise.resolve(cachedSoup);

    if (!soupLoaderPromise) {
        soupLoaderPromise = import('gi://Soup?version=3.0')
            .then(mod => {
                cachedSoup = mod.default ?? mod;
                return cachedSoup;
            })
            .catch(() => null);
    }

    return soupLoaderPromise;
}

export {classifyArtUrl, hasValidRasterMagicBytes, isSafeRemoteArtUrl, sanitizeCssUrl};

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_MAX_ENTRIES = 16;
const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds
const READ_CHUNK_SIZE = 64 * 1024; // 64 KiB
const HEADER_SNIFF_BYTES = 16;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function getDefaultCacheDir() {
    const baseDir = GLib.get_user_runtime_dir() || GLib.get_tmp_dir();
    return GLib.build_filenamev([baseDir, 'nomon-island-art']);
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

function queryFileInfoAsync(file, cancellable) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new Error('Artwork validation cancelled'));
            return;
        }

        file.query_info_async(
            'standard::type,standard::size',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable ?? null,
            (f, res) => {
                try {
                    resolve(f.query_info_finish(res));
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

function readHeaderBytesAsync(inputStream, maxHeaderBytes, cancellable) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            closeStreamQuietly(inputStream);
            reject(new Error('Artwork validation cancelled'));
            return;
        }

        inputStream.read_bytes_async(
            maxHeaderBytes,
            GLib.PRIORITY_DEFAULT,
            cancellable ?? null,
            (stream, res) => {
                try {
                    const bytes = stream.read_bytes_finish(res);
                    closeStreamQuietly(stream);
                    resolve(bytes ? bytes.toArray() : new Uint8Array(0));
                } catch (err) {
                    closeStreamQuietly(stream);
                    reject(err);
                }
            }
        );
    });
}

function resolveHostAddressesAsync(resolver, host, cancellable) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new Error('Artwork DNS lookup cancelled'));
            return;
        }

        resolver.lookup_by_name_async(
            host,
            cancellable ?? null,
            (r, res) => {
                try {
                    const addresses = r.lookup_by_name_finish(res);
                    resolve(Array.isArray(addresses) ? addresses : []);
                } catch (err) {
                    reject(err);
                }
            }
        );
    });
}

function normalizeIpAddress(rawIp) {
    if (typeof rawIp !== 'string')
        return null;
    let trimmed = rawIp.trim();
    if (!trimmed)
        return null;
    if (trimmed.startsWith('[') && trimmed.endsWith(']'))
        trimmed = trimmed.slice(1, -1).trim();
    if (!trimmed)
        return null;

    try {
        const inet = Gio.InetAddress.new_from_string(trimmed);
        if (inet) {
            const canonical = inet.to_string();
            if (typeof canonical === 'string' && canonical)
                return canonical.toLowerCase();
        }
    } catch {
        // Fall through to lowercased trimmed string
    }

    return trimmed.toLowerCase();
}

function extractPeerIp(connection) {
    if (!connection)
        return null;

    let remoteAddress = null;
    if (typeof connection.get_remote_address === 'function') {
        try {
            remoteAddress = connection.get_remote_address();
        } catch {
            remoteAddress = null;
        }
    }

    if (!remoteAddress && typeof connection.get_base_io_stream === 'function') {
        try {
            const baseStream = connection.get_base_io_stream();
            if (typeof baseStream?.get_remote_address === 'function')
                remoteAddress = baseStream.get_remote_address();
        } catch {
            remoteAddress = null;
        }
    }

    if (!remoteAddress)
        return null;

    let inetAddress = remoteAddress;
    if (typeof remoteAddress.get_address === 'function') {
        try {
            inetAddress = remoteAddress.get_address();
        } catch {
            return null;
        }
    }

    const rawIp = typeof inetAddress === 'string'
        ? inetAddress
        : (typeof inetAddress?.to_string === 'function' ? inetAddress.to_string() : '');
    return normalizeIpAddress(rawIp);
}

function ensureCacheDirAsync(cacheDir, cancellable) {
    return new Promise((resolve, reject) => {
        const dirFile = Gio.File.new_for_path(cacheDir);

        const applyPermissions = () => {
            const info = new Gio.FileInfo();
            info.set_attribute_uint32('unix::mode', 0o700);
            dirFile.set_attributes_async(
                info,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                cancellable ?? null,
                (file, res) => {
                    try {
                        file.set_attributes_finish(res);
                    } catch {
                        // Ignore on filesystems without unix::mode support
                    }
                    resolve(dirFile);
                }
            );
        };

        dirFile.make_directory_async(
            GLib.PRIORITY_DEFAULT,
            cancellable ?? null,
            (file, res) => {
                try {
                    file.make_directory_finish(res);
                } catch (err) {
                    if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                        reject(err);
                        return;
                    }
                }
                applyPermissions();
            }
        );
    });
}

function cleanupStaleArtFilesAsync(cacheDir, activePrefix, cancellable) {
    const dirFile = Gio.File.new_for_path(cacheDir);
    try {
        dirFile.enumerate_children_async(
            'standard::name,standard::type',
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
                                if (!name || !name.startsWith('nomon-island-art-') || !name.endsWith('.img'))
                                    continue;
                                if (activePrefix && name.startsWith(activePrefix))
                                    continue;
                                if (info.get_file_type() !== Gio.FileType.REGULAR)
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

function readStreamWithLimit(inputStream, maxBytes, cancellable) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let totalBytes = 0;
        let settled = false;
        let cancelHandlerId = 0;

        const finish = (isError, result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;

            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler?.(cancellable, id, inCancelCallback);
            }

            closeStreamQuietly(inputStream);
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
                disconnectCancellableHandler?.(cancellable, id, inCancelCallback);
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
                        closeStreamQuietly(stream);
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
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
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
        cacheDir = getDefaultCacheDir(),
        fileFactory = null,
        localFileFactory = uri => Gio.File.new_for_uri(uri),
        resolver = null,
        httpTransport = null,
        soupLoader = loadSoup3,
        validateLocalFiles = undefined,
        validateMagicBytes = undefined,
        cleanupStaleOnInit = undefined,
        allowRemote = false,
    } = {}) {
        const hasLegacyFileFactory = typeof fileFactory === 'function' && !httpTransport;

        this._tracker = tracker;
        this._maxBytes = maxBytes;
        this._maxEntries = Math.max(1, maxEntries);
        this._timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
            ? Math.ceil(timeoutMs)
            : DEFAULT_TIMEOUT_MS;
        this._cacheDir = cacheDir;
        this._fileFactory = fileFactory ?? (uri => Gio.File.new_for_uri(uri));
        this._localFileFactory = localFileFactory;
        this._resolver = resolver;
        this._httpTransport = httpTransport;
        this._soupLoader = typeof soupLoader === 'function' ? soupLoader : loadSoup3;
        this._useLegacyFileFactory = hasLegacyFileFactory;
        this._validateLocalFiles = validateLocalFiles ?? !hasLegacyFileFactory;
        this._validateMagicBytes = validateMagicBytes ?? !hasLegacyFileFactory;
        this._allowRemote = Boolean(allowRemote);
        this._cache = new Map(); // remoteUrl -> {file, uri}
        this._inFlight = new Map(); // remoteUrl -> {scope, cancellable, waiters, settled, promise}
        this._seq = 0;
        this._instancePrefix = `nomon-island-art-${GLib.get_monotonic_time()}-`;
        this._soupSession = null;
        this._cacheDirReady = false;

        const shouldCleanupStale = cleanupStaleOnInit ?? !hasLegacyFileFactory;
        if (shouldCleanupStale) {
            const cleanupCancellable = this._tracker.createCancellable();
            cleanupStaleArtFilesAsync(this._cacheDir, this._instancePrefix, cleanupCancellable);
        }

        this._tracker.addCleanup(() => {
            if (this._soupSession) {
                try {
                    this._soupSession.abort();
                } catch {
                    // Ignore session abort errors
                }
                this._soupSession = null;
            }
            this._clearCache();
        });
    }

    get allowRemote() {
        return this._allowRemote;
    }

    get cacheDir() {
        return this._cacheDir;
    }

    setAllowRemote(enabled) {
        const next = Boolean(enabled);
        if (this._allowRemote === next)
            return;

        this._allowRemote = next;
        if (!next) {
            for (const flight of this._inFlight.values())
                flight.cancellable.cancel();
            if (this._soupSession) {
                try {
                    this._soupSession.abort();
                } catch {
                    // Ignore session abort errors
                }
            }
            this._clearCache();
        }
    }

    /**
     * Resolves an artUrl to a validated local file:// URI asynchronously, or null
     * when remote fetching is disabled (default), on unsupported/blocked URL,
     * invalid/non-regular/oversized local file, non-raster payload, error, timeout,
     * or cancellation.
     */
    async resolve(artUrl, cancellable = null) {
        if (this._tracker.disposed || cancellable?.is_cancelled())
            return null;

        const kind = classifyArtUrl(artUrl);
        if (kind === 'unsupported')
            return null;

        const trimmed = artUrl.trim();
        if (kind === 'file') {
            if (!this._validateLocalFiles)
                return trimmed;
            return this._validateLocalFile(trimmed, cancellable);
        }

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

    async _validateLocalFile(uri, cancellable) {
        if (!isLocalFileArtUrl(uri) || this._tracker.disposed || cancellable?.is_cancelled())
            return null;

        if (!disconnectCancellableHandler) {
            await ensureDisconnectCancellableHandler();
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;
        }

        try {
            const localFile = this._localFileFactory(uri);
            const info = await queryFileInfoAsync(localFile, cancellable);
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            if (info.get_file_type() !== Gio.FileType.REGULAR)
                return null;

            const size = info.get_size();
            if (!Number.isFinite(size) || size <= 0 || size > this._maxBytes)
                return null;

            const stream = await openRemoteStream(localFile, cancellable);
            const header = await readHeaderBytesAsync(stream, HEADER_SNIFF_BYTES, cancellable);
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            if (!hasValidRasterMagicBytes(header))
                return null;

            return uri;
        } catch {
            return null;
        }
    }

    async _resolveAndValidateHost(host, cancellable) {
        const resolver = this._resolver ?? Gio.Resolver.get_default();
        if (!resolver || typeof resolver.lookup_by_name_async !== 'function')
            return null;

        try {
            const addresses = await resolveHostAddressesAsync(resolver, host, cancellable);
            if (!addresses || addresses.length === 0)
                return null;

            const validatedIps = new Set();
            for (const addr of addresses) {
                const rawIp = typeof addr === 'string'
                    ? addr.trim()
                    : (typeof addr?.to_string === 'function' ? addr.to_string() : '');
                if (!rawIp || isBlockedRemoteHost(rawIp, rawIp.includes(':')))
                    return null;

                const normalizedIp = normalizeIpAddress(rawIp);
                if (!normalizedIp || isBlockedRemoteHost(normalizedIp, normalizedIp.includes(':')))
                    return null;

                validatedIps.add(normalizedIp);
            }
            return validatedIps.size > 0 ? validatedIps : null;
        } catch {
            return null;
        }
    }

    async _sendSoupRequest(url, cancellable, allowedIps = null) {
        if (!(allowedIps instanceof Set) || allowedIps.size === 0)
            return null;

        const Soup = await this._soupLoader();
        if (!Soup || this._tracker.disposed || cancellable?.is_cancelled())
            return null;

        if (!this._soupSession) {
            this._soupSession = new Soup.Session({
                timeout: Math.max(1, Math.ceil(this._timeoutMs / 1000)),
            });
        }

        const msg = Soup.Message.new('GET', url);
        if (!msg)
            return null;

        msg.set_flags?.(Soup.MessageFlags?.NO_REDIRECT ?? 0);
        const requestHeaders = typeof msg.get_request_headers === 'function'
            ? msg.get_request_headers()
            : msg.request_headers;
        requestHeaders?.replace?.('Connection', 'close');

        const requestCancellable = new Gio.Cancellable();
        let outerCancelId = 0;
        let networkEventId = 0;
        let blockedByPeerCheck = false;

        if (cancellable?.is_cancelled()) {
            requestCancellable.cancel();
            return null;
        }

        const cleanup = (inCancelCallback = false) => {
            if (networkEventId) {
                const id = networkEventId;
                networkEventId = 0;
                try {
                    msg.disconnect?.(id);
                } catch {
                    // Already disconnected
                }
            }
            if (outerCancelId) {
                const id = outerCancelId;
                outerCancelId = 0;
                disconnectCancellableHandler?.(cancellable, id, inCancelCallback);
            }
        };

        if (cancellable) {
            outerCancelId = cancellable.connect(() => {
                try {
                    requestCancellable.cancel();
                } catch {
                    // Already cancelled
                }
            });
        }

        if (typeof msg.connect === 'function') {
            networkEventId = msg.connect('network-event', (_message, event, connection) => {
                // GSocketClientEvent ABI values: CONNECTED = 3, TLS_HANDSHAKING = 6
                if (event !== 3 && event !== 6)
                    return;

                const peerIp = extractPeerIp(connection);
                if (
                    !peerIp ||
                    isBlockedRemoteHost(peerIp, peerIp.includes(':')) ||
                    !allowedIps.has(peerIp)
                ) {
                    blockedByPeerCheck = true;
                    try {
                        requestCancellable.cancel();
                    } catch {
                        // Already cancelled
                    }
                }
            });
        }

        return new Promise((resolve, reject) => {
            try {
                this._soupSession.send_async(
                    msg,
                    GLib.PRIORITY_DEFAULT,
                    requestCancellable,
                    (session, res) => {
                        cleanup(false);
                        let stream = null;
                        try {
                            stream = session.send_finish(res);
                            if (blockedByPeerCheck || requestCancellable.is_cancelled()) {
                                closeStreamQuietly(stream);
                                reject(new Error('Artwork connection blocked by peer IP validation'));
                                return;
                            }
                            const status = msg.get_status();
                            const headers = typeof msg.get_response_headers === 'function'
                                ? msg.get_response_headers()
                                : msg.response_headers;
                            const location = headers ? headers.get_one('Location') : null;
                            resolve({status, location, stream});
                        } catch (err) {
                            closeStreamQuietly(stream);
                            reject(err);
                        }
                    }
                );
            } catch (err) {
                cleanup(false);
                reject(err);
            }
        });
    }

    async _downloadViaValidatedTransport(startUrl, cancellable) {
        let currentUrl = startUrl;

        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            if (!isSafeRemoteArtUrl(currentUrl))
                return null;

            const parsed = parseHttpsUrlHost(currentUrl);
            if (!parsed)
                return null;

            const allowedIps = await this._resolveAndValidateHost(parsed.host, cancellable);
            if (!allowedIps || allowedIps.size === 0 || this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            const response = this._httpTransport
                ? await this._httpTransport(currentUrl, cancellable, allowedIps)
                : await this._sendSoupRequest(currentUrl, cancellable, allowedIps);

            if (!response || this._tracker.disposed || cancellable?.is_cancelled()) {
                closeStreamQuietly(response?.stream);
                return null;
            }

            if (REDIRECT_STATUSES.has(response.status)) {
                closeStreamQuietly(response.stream);
                if (hop >= MAX_REDIRECTS)
                    return null;
                const nextUrl = resolveRedirectUrl(currentUrl, response.location);
                if (!nextUrl)
                    return null;
                currentUrl = nextUrl;
                continue;
            }

            if (response.status !== 200) {
                closeStreamQuietly(response.stream);
                return null;
            }

            if (response.stream)
                return readStreamWithLimit(response.stream, this._maxBytes, cancellable);

            if (response.bytes instanceof Uint8Array) {
                if (response.bytes.byteLength === 0 || response.bytes.byteLength > this._maxBytes)
                    return null;
                return response.bytes;
            }

            return null;
        }

        return null;
    }

    async _ensureCacheDir(cancellable) {
        if (this._cacheDirReady)
            return;
        await ensureCacheDirAsync(this._cacheDir, cancellable);
        this._cacheDirReady = true;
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
                    disconnectCancellableHandler?.(cancellable, id, inCancelCallback);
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
            let data;
            if (this._useLegacyFileFactory) {
                const remoteFile = this._fileFactory(url);
                const stream = await openRemoteStream(remoteFile, cancellable);
                data = await readStreamWithLimit(stream, this._maxBytes, cancellable);
            } else {
                data = await this._downloadViaValidatedTransport(url, cancellable);
            }

            if (!data || this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            if (this._validateMagicBytes && !hasValidRasterMagicBytes(data))
                return null;

            await this._ensureCacheDir(cancellable);
            if (this._tracker.disposed || cancellable?.is_cancelled())
                return null;

            const uniqueName = `${this._instancePrefix}${++this._seq}.img`;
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
