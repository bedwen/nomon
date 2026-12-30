/**
 * shared/async.js
 *
 * Non-blocking asynchronous I/O, subprocess, and D-Bus helpers for GNOME Shell.
 * Uses only built-in GLib and Gio APIs.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(
    Gio.File.prototype,
    'replace_contents_bytes_async',
    'replace_contents_finish'
);
Gio._promisify(
    Gio.Subprocess.prototype,
    'communicate_utf8_async',
    'communicate_utf8_finish'
);

Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.File.prototype, 'make_directory_async', 'make_directory_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'set_attributes_async', 'set_attributes_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

const DBUS_PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties';
const DBUS_DEFAULT_TIMEOUT_MS = -1;

/**
 * Creates a standardized GIO cancellation error.
 *
 * @param {string} message
 * @returns {Gio.IOErrorEnum}
 */
function createCancelledError(message) {
    return new Gio.IOErrorEnum({
        code: Gio.IOErrorEnum.CANCELLED,
        message,
    });
}

/**
 * Creates a standardized GIO timeout error.
 *
 * @param {string} message
 * @returns {Gio.IOErrorEnum}
 */
function createTimeoutError(message) {
    return new Gio.IOErrorEnum({
        code: Gio.IOErrorEnum.TIMED_OUT,
        message,
    });
}

/**
 * Validates an optional timeout value in milliseconds.
 *
 * @param {number|null|undefined} timeoutMs
 * @param {object} [options]
 * @param {boolean} [options.allowDefault=false] Whether -1 (GLib default) is accepted.
 * @returns {number} Normalized timeout in ms (0 for no timeout, or -1 when allowDefault is true).
 */
function validateTimeoutMs(timeoutMs, {allowDefault = false} = {}) {
    if (timeoutMs === null || timeoutMs === undefined || timeoutMs === 0)
        return allowDefault ? DBUS_DEFAULT_TIMEOUT_MS : 0;

    if (allowDefault && timeoutMs === DBUS_DEFAULT_TIMEOUT_MS)
        return DBUS_DEFAULT_TIMEOUT_MS;

    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0)
        throw new RangeError(`Invalid timeoutMs value: ${timeoutMs}`);

    return Math.ceil(timeoutMs);
}

/**
 * Normalizes a D-Bus replyType parameter into a GLib.VariantType or null.
 *
 * @param {GLib.VariantType|string|null|undefined} replyType
 * @returns {GLib.VariantType|null}
 */
function normalizeVariantType(replyType) {
    if (replyType === null || replyType === undefined)
        return null;

    if (typeof replyType === 'string')
        return GLib.VariantType.new(replyType);

    return replyType;
}

/**
 * Safely disconnects a Gio.Cancellable handler, deferring via GLib.idle_add when
 * called from inside the cancellable's own `cancelled` callback to avoid GLib
 * mutex deadlock.
 *
 * @param {Gio.Cancellable|null} cancellable
 * @param {number} handlerId
 * @param {boolean} [defer=false]
 */
export function disconnectCancellableHandler(cancellable, handlerId, defer = false) {
    if (!cancellable || !handlerId)
        return;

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

/**
 * Maps `items` asynchronously using a bounded pool of concurrent workers while
 * preserving deterministic input order in the returned array.
 *
 * - Supports external `Gio.Cancellable` propagation via a linked internal
 *   cancellable so cancellation stops new work and aborts active workers.
 * - When `failFast` is `true` (default), the first worker error cancels the
 *   internal cancellable for sibling workers and rejects once active workers
 *   settle.
 * - When `failFast` is `false`, all remaining items are processed despite
 *   individual errors (unless cancelled), and the lowest-index error is thrown
 *   after all workers complete.
 *
 * @template T, R
 * @param {Iterable<T>} items Input items to process.
 * @param {number} concurrency Maximum number of concurrent workers (>= 1).
 * @param {(item: T, index: number, cancellable: Gio.Cancellable) => Promise<R>|R} worker
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional external cancellable.
 * @param {boolean} [options.failFast=true] Abort sibling workers on first error when true.
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(
    items,
    concurrency,
    worker,
    {cancellable = null, failFast = true} = {}
) {
    if (typeof worker !== 'function')
        throw new TypeError('mapWithConcurrency worker must be a function');

    if (typeof concurrency !== 'number' || !Number.isFinite(concurrency) || concurrency < 1)
        throw new RangeError(`Invalid concurrency value: ${concurrency}`);

    const list = Array.isArray(items) ? items : Array.from(items ?? []);
    if (cancellable?.is_cancelled())
        throw createCancelledError('Concurrent map cancelled');

    if (list.length === 0)
        return [];

    const workerCount = Math.min(Math.floor(concurrency), list.length);
    const results = new Array(list.length);
    const internalCancellable = new Gio.Cancellable();

    let nextIndex = 0;
    let firstError = null;
    let hasError = false;
    let lowestErrorIndex = Number.POSITIVE_INFINITY;
    let cancelHandlerId = 0;
    let cancelledViaCallback = false;

    if (cancellable) {
        cancelHandlerId = cancellable.connect(() => {
            cancelledViaCallback = true;
            try {
                internalCancellable.cancel();
            } catch {
                // Already cancelled
            }
        });
    }

    const runWorker = async () => {
        for (;;) {
            if (cancellable?.is_cancelled() || internalCancellable.is_cancelled())
                return;
            if (failFast && hasError)
                return;

            const idx = nextIndex++;
            if (idx >= list.length)
                return;

            try {
                results[idx] = await worker(list[idx], idx, internalCancellable);
            } catch (err) {
                if (failFast) {
                    if (!hasError) {
                        hasError = true;
                        firstError = err;
                        try {
                            internalCancellable.cancel();
                        } catch {
                            // Already cancelled
                        }
                    }
                    return;
                }
                if (idx < lowestErrorIndex) {
                    lowestErrorIndex = idx;
                    firstError = err;
                    hasError = true;
                }
            }
        }
    };

    try {
        const workers = new Array(workerCount);
        for (let w = 0; w < workerCount; w++)
            workers[w] = runWorker();
        await Promise.all(workers);
    } finally {
        if (cancelHandlerId) {
            const id = cancelHandlerId;
            cancelHandlerId = 0;
            disconnectCancellableHandler(cancellable, id, cancelledViaCallback);
        }
    }

    if (cancellable?.is_cancelled())
        throw createCancelledError('Concurrent map cancelled');

    if (hasError)
        throw firstError;

    return results;
}

/**
 * Runs an asynchronous operation with linked Gio.Cancellable propagation and an
 * optional GLib timeout, guaranteeing timer and signal handler cleanup without
 * leaks.
 *
 * @template T
 * @param {Gio.Cancellable|null} cancellable External cancellable.
 * @param {number} timeoutMs Positive timeout in milliseconds, or 0 for no timeout.
 * @param {(internalCancellable: Gio.Cancellable) => Promise<T>} executor
 * @param {object} options
 * @param {string} options.timeoutMessage Error message on timeout.
 * @param {string} options.cancelMessage Error message on cancellation.
 * @param {(reason: 'timeout'|'cancelled') => void} [options.onAbort]
 * @returns {Promise<T>}
 */
function runWithCancellableAndTimeout(
    cancellable,
    timeoutMs,
    executor,
    {timeoutMessage, cancelMessage, onAbort = null}
) {
    if (cancellable?.is_cancelled())
        return Promise.reject(createCancelledError(cancelMessage));

    return new Promise((resolve, reject) => {
        const internalCancellable = new Gio.Cancellable();
        let settled = false;
        let timeoutId = 0;
        let cancelHandlerId = 0;

        const cleanup = (inCancelCallback = false) => {
            if (timeoutId) {
                GLib.Source.remove(timeoutId);
                timeoutId = 0;
            }
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler(cancellable, id, inCancelCallback);
            }
        };

        const abort = (reason, inCancelCallback = false) => {
            if (settled)
                return;

            settled = true;
            cleanup(inCancelCallback);

            try {
                onAbort?.(reason);
            } catch {
                // Best-effort abort cleanup (e.g. subprocess already exited)
            }

            try {
                internalCancellable.cancel();
            } catch {
                // Already cancelled
            }

            reject(
                reason === 'timeout'
                    ? createTimeoutError(timeoutMessage)
                    : createCancelledError(cancelMessage)
            );
        };

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                abort('cancelled', true);
            });
        }

        if (timeoutMs > 0) {
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                timeoutId = 0;
                abort('timeout', false);
                return GLib.SOURCE_REMOVE;
            });
        }

        let operation;
        try {
            operation = executor(internalCancellable);
        } catch (err) {
            if (!settled) {
                settled = true;
                cleanup(false);
                reject(err);
            }
            return;
        }

        Promise.resolve(operation).then(
            value => {
                if (settled)
                    return;
                settled = true;
                cleanup(false);
                resolve(value);
            },
            err => {
                if (settled)
                    return;
                settled = true;
                cleanup(false);
                reject(err);
            }
        );
    });
}

/**
 * Applies POSIX mode bits asynchronously without following symbolic links.
 * Rejects if the target path is a symbolic link, propagates cancellation and
 * unexpected I/O errors, and returns `false` only when the filesystem reports
 * `Gio.IOErrorEnum.NOT_SUPPORTED`.
 *
 * @param {Gio.File|string} fileOrPath Target file or filesystem path.
 * @param {number} mode POSIX permission bits (e.g. 0o700 or 0o600).
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @returns {Promise<boolean>} True if mode was applied, false if unsupported by filesystem.
 */
export async function setModeNoFollowAsync(fileOrPath, mode, cancellable = null) {
    if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0)
        throw new RangeError(`Invalid POSIX mode value: ${mode}`);

    let file;
    if (typeof fileOrPath === 'string') {
        if (!fileOrPath)
            throw new TypeError('Path must be a non-empty string');
        file = Gio.File.new_for_path(fileOrPath);
    } else if (fileOrPath && typeof fileOrPath.query_info_async === 'function') {
        file = fileOrPath;
    } else {
        throw new TypeError('Target must be a Gio.File or non-empty path string');
    }

    const label = file.get_path?.() ?? String(fileOrPath);
    if (cancellable?.is_cancelled())
        throw createCancelledError(`Mode update cancelled: ${label}`);

    const currentInfo = await file.query_info_async(
        'standard::is-symlink,standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );

    if (
        currentInfo.get_is_symlink() ||
        currentInfo.get_file_type() === Gio.FileType.SYMBOLIC_LINK
    ) {
        throw new Gio.IOErrorEnum({
            code: Gio.IOErrorEnum.PERMISSION_DENIED,
            message: `Refusing to change permissions on symbolic link: ${label}`,
        });
    }

    try {
        const attrInfo = new Gio.FileInfo();
        attrInfo.set_attribute_uint32('unix::mode', mode);
        await file.set_attributes_async(
            attrInfo,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return true;
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED))
            return false;
        throw err;
    }
}

/**
 * Ensures a directory and any missing parent directories exist asynchronously
 * without blocking the main loop. When `mode` is provided, applies POSIX mode
 * bits safely (without following symlinks) to newly created directories and
 * also tightens the target directory when it already exists.
 *
 * @param {string} dirPath Directory path to create.
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @param {number|null} [mode=null] Optional POSIX mode bits (e.g. 0o700).
 * @returns {Promise<void>}
 */
export async function ensureDirectoryAsync(dirPath, cancellable = null, mode = null) {
    if (typeof dirPath !== 'string' || !dirPath)
        throw new TypeError('Directory path must be a non-empty string');

    if (cancellable?.is_cancelled())
        throw createCancelledError(`Directory creation cancelled: ${dirPath}`);

    const applyMode = async file => {
        if (typeof mode !== 'number')
            return;
        await setModeNoFollowAsync(file, mode, cancellable);
    };

    const ensureFile = async (file, isTarget) => {
        if (cancellable?.is_cancelled())
            throw createCancelledError(`Directory creation cancelled: ${file.get_path() ?? dirPath}`);

        try {
            await file.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable);
            await applyMode(file);
            return;
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                if (isTarget)
                    await applyMode(file);
                return;
            }

            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                const parent = file.get_parent();
                if (!parent || parent.equal(file))
                    throw err;

                await ensureFile(parent, false);

                try {
                    await file.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable);
                    await applyMode(file);
                } catch (retryErr) {
                    if (retryErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                        if (isTarget)
                            await applyMode(file);
                        return;
                    }
                    throw retryErr;
                }
                return;
            }

            throw err;
        }
    };

    await ensureFile(Gio.File.new_for_path(dirPath), true);
}

/**
 * Lists the entry names of a directory asynchronously.
 *
 * @param {string} path Directory path to list.
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @returns {Promise<string[]>}
 */
export async function listDirectory(path, cancellable = null) {
    const dir = Gio.File.new_for_path(path);
    const enumerator = await dir.enumerate_children_async(
        'standard::name',
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );

    const names = [];
    try {
        for (;;) {
            const infos = await enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable);
            if (infos.length === 0)
                break;
            for (const info of infos)
                names.push(info.get_name());
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }

    return names;
}

/**
 * Resolves a string path or Gio.File into a Gio.File instance.
 *
 * @param {Gio.File|string} fileOrPath
 * @returns {Gio.File}
 */
function resolveFileArg(fileOrPath) {
    if (typeof fileOrPath === 'string') {
        if (!fileOrPath)
            throw new TypeError('Path must be a non-empty string');
        return Gio.File.new_for_path(fileOrPath);
    }
    if (fileOrPath && typeof fileOrPath.query_info_async === 'function')
        return fileOrPath;
    throw new TypeError('Target must be a Gio.File or non-empty path string');
}

/**
 * Verifies asynchronously that a path is a real non-symlink directory without
 * following symbolic links. Propagates cancellation and returns false on other
 * errors or invalid targets.
 *
 * @param {Gio.File|string} dirOrFile Directory path or Gio.File.
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @returns {Promise<boolean>}
 */
export async function isRealDirectoryAsync(dirOrFile, cancellable = null) {
    if (cancellable?.is_cancelled())
        throw createCancelledError('Directory check cancelled');

    let file;
    try {
        file = resolveFileArg(dirOrFile);
    } catch {
        return false;
    }

    try {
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
 * Verifies asynchronously that a path is a non-symlink regular file, and
 * optionally within `maxBytes`, without following symbolic links. Propagates
 * cancellation and returns false on non-regular/symlink/oversized/missing files.
 *
 * @param {Gio.File|string} fileOrPath Target file or filesystem path.
 * @param {number|Gio.Cancellable|null} [maxBytes=null] Optional maximum allowed size in bytes.
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @returns {Promise<boolean>}
 */
export async function isSafeRegularFileAsync(fileOrPath, maxBytes = null, cancellable = null) {
    let limit = maxBytes;
    let activeCancellable = cancellable;
    if (maxBytes instanceof Gio.Cancellable) {
        activeCancellable = maxBytes;
        limit = null;
    }

    if (activeCancellable?.is_cancelled())
        throw createCancelledError('Regular file check cancelled');

    if (limit !== null && limit !== undefined) {
        if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0)
            return false;
    }

    let file;
    try {
        file = resolveFileArg(fileOrPath);
    } catch {
        return false;
    }

    try {
        const info = await file.query_info_async(
            'standard::is-symlink,standard::type,standard::size',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            activeCancellable
        );
        if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
            return false;
        if (limit !== null && limit !== undefined) {
            const size = info.get_size();
            if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > limit)
                return false;
        }
        return true;
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        return false;
    }
}

/**
 * Deletes a file asynchronously only if it is a non-symlink regular file.
 * Refuses symlinks and non-regular files (returning false), propagates
 * cancellation, and returns false when the file is already absent.
 *
 * @param {Gio.File|string} fileOrPath Target file or filesystem path.
 * @param {Gio.Cancellable|null} [cancellable=null] Optional cancellable.
 * @returns {Promise<boolean>} True if a regular file was deleted, false otherwise.
 */
export async function deleteFileNoFollowAsync(fileOrPath, cancellable = null) {
    if (cancellable?.is_cancelled())
        throw createCancelledError('File deletion cancelled');

    let file;
    try {
        file = resolveFileArg(fileOrPath);
    } catch {
        return false;
    }

    try {
        const info = await file.query_info_async(
            'standard::is-symlink,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
            return false;
        await file.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
        return true;
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        return false;
    }
}

/**
 * Reads raw file bytes asynchronously with optional symlink rejection and
 * pre-/post-read byte cap enforcement.
 *
 * @param {Gio.File|string} fileOrPath Target file or filesystem path.
 * @param {object} [options]
 * @param {number|null} [options.maxBytes=null] Maximum allowed file size in bytes.
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional cancellable.
 * @param {boolean} [options.noFollowSymlinks=false] When true, reject symlinks and non-regular files.
 * @returns {Promise<Uint8Array>}
 */
export async function readBytesFile(
    fileOrPath,
    {maxBytes = null, cancellable = null, noFollowSymlinks = false} = {}
) {
    if (maxBytes !== null && maxBytes !== undefined) {
        if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0)
            throw new RangeError(`Invalid maxBytes value: ${maxBytes}`);
    }

    const file = resolveFileArg(fileOrPath);
    const label = file.get_path?.() ?? String(fileOrPath);

    if (cancellable?.is_cancelled())
        throw createCancelledError(`File read cancelled: ${label}`);

    if (noFollowSymlinks || (maxBytes !== null && maxBytes !== undefined)) {
        const attrs = noFollowSymlinks
            ? 'standard::is-symlink,standard::type,standard::size'
            : 'standard::size';
        const flags = noFollowSymlinks
            ? Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS
            : Gio.FileQueryInfoFlags.NONE;
        const info = await file.query_info_async(
            attrs,
            flags,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        if (noFollowSymlinks) {
            if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR) {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.PERMISSION_DENIED,
                    message: `Refusing to read symbolic link or non-regular file: ${label}`,
                });
            }
        }
        if (maxBytes !== null && maxBytes !== undefined) {
            const size = info.get_size();
            if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > maxBytes)
                throw new RangeError(`File exceeds maximum allowed size (${size} > ${maxBytes} bytes): ${label}`);
        }
    }

    const [bytes] = await file.load_contents_async(cancellable);
    if (maxBytes !== null && maxBytes !== undefined && bytes.length > maxBytes)
        throw new RangeError(`File exceeds maximum allowed size (${bytes.length} > ${maxBytes} bytes): ${label}`);

    return bytes;
}

/**
 * Reads a UTF-8 text file asynchronously with an optional pre-read byte cap
 * and optional symlink rejection.
 *
 * Accepts either `(path, cancellable, options)` or `(path, options)`.
 * When `options.maxBytes` is provided, checks `standard::size` via
 * `query_info_async` before reading contents into memory and re-validates the
 * loaded byte length after reading.
 *
 * @param {string} path File path to read.
 * @param {Gio.Cancellable|{cancellable?: Gio.Cancellable|null, maxBytes?: number|null, noFollowSymlinks?: boolean}|null} [cancellableOrOptions=null]
 * @param {object} [options]
 * @param {number|null} [options.maxBytes=null] Maximum allowed file size in bytes.
 * @param {boolean} [options.noFollowSymlinks=false] When true, reject symlinks and non-regular files.
 * @returns {Promise<string>}
 */
export async function readTextFile(path, cancellableOrOptions = null, options = {}) {
    let cancellable = null;
    let maxBytes = null;
    let noFollowSymlinks = false;

    if (cancellableOrOptions instanceof Gio.Cancellable) {
        cancellable = cancellableOrOptions;
        maxBytes = options?.maxBytes ?? null;
        noFollowSymlinks = Boolean(options?.noFollowSymlinks);
    } else if (cancellableOrOptions && typeof cancellableOrOptions === 'object') {
        cancellable = cancellableOrOptions.cancellable ?? null;
        maxBytes = cancellableOrOptions.maxBytes ?? null;
        noFollowSymlinks = Boolean(cancellableOrOptions.noFollowSymlinks);
    } else {
        maxBytes = options?.maxBytes ?? null;
        noFollowSymlinks = Boolean(options?.noFollowSymlinks);
    }

    const bytes = await readBytesFile(path, {maxBytes, cancellable, noFollowSymlinks});
    return textDecoder.decode(bytes);
}

/**
 * Resolves write options for `writeTextFile` / `writeBytesFile`.
 *
 * @param {Gio.Cancellable|object|null} cancellableOrOptions
 * @param {object} options
 * @returns {{cancellable: Gio.Cancellable|null, flags: Gio.FileCreateFlags}}
 */
function resolveWriteOptions(cancellableOrOptions, options) {
    let cancellable = null;
    let privateOnly = false;

    if (cancellableOrOptions instanceof Gio.Cancellable) {
        cancellable = cancellableOrOptions;
        privateOnly = Boolean(options?.privateOnly ?? options?.privateFile);
    } else if (cancellableOrOptions && typeof cancellableOrOptions === 'object') {
        cancellable = cancellableOrOptions.cancellable ?? null;
        privateOnly = Boolean(cancellableOrOptions.privateOnly ?? cancellableOrOptions.privateFile);
    } else {
        privateOnly = Boolean(options?.privateOnly ?? options?.privateFile);
    }

    const flags = privateOnly
        ? (Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION)
        : Gio.FileCreateFlags.REPLACE_DESTINATION;

    return {cancellable, flags};
}

/**
 * Writes raw bytes to a file atomically and asynchronously.
 *
 * Accepts either `(path, bytes, cancellable, options)` or
 * `(path, bytes, options)`. When `options.privateOnly` (or `options.privateFile`)
 * is true, creates the file with `Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION`
 * (mode 0600) so it is never transiently world-readable.
 *
 * @param {string} path File path to write.
 * @param {GLib.Bytes|Uint8Array} bytes Binary payload to write.
 * @param {Gio.Cancellable|{cancellable?: Gio.Cancellable|null, privateOnly?: boolean, privateFile?: boolean}|null} [cancellableOrOptions=null]
 * @param {object} [options]
 * @param {boolean} [options.privateOnly=false] Whether to create the file with 0600 permissions.
 * @param {boolean} [options.privateFile=false] Alias for `privateOnly`.
 * @returns {Promise<void>}
 */
export async function writeBytesFile(path, bytes, cancellableOrOptions = null, options = {}) {
    const {cancellable, flags} = resolveWriteOptions(cancellableOrOptions, options);
    const payload = bytes instanceof GLib.Bytes ? bytes : new GLib.Bytes(bytes);
    const file = Gio.File.new_for_path(path);
    await file.replace_contents_bytes_async(
        payload,
        null,
        false,
        flags,
        cancellable
    );
}

/**
 * Writes a UTF-8 text file atomically and asynchronously.
 *
 * Accepts either `(path, content, cancellable, options)` or
 * `(path, content, options)`. When `options.privateOnly` (or `options.privateFile`)
 * is true, creates the file with `Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION`
 * (mode 0600) to avoid a 0644 TOCTOU window.
 *
 * @param {string} path File path to write.
 * @param {string} content UTF-8 text content.
 * @param {Gio.Cancellable|{cancellable?: Gio.Cancellable|null, privateOnly?: boolean, privateFile?: boolean}|null} [cancellableOrOptions=null]
 * @param {object} [options]
 * @param {boolean} [options.privateOnly=false] Whether to create the file with 0600 permissions.
 * @param {boolean} [options.privateFile=false] Alias for `privateOnly`.
 * @returns {Promise<void>}
 */
export async function writeTextFile(path, content, cancellableOrOptions = null, options = {}) {
    const bytes = new GLib.Bytes(textEncoder.encode(content));
    await writeBytesFile(path, bytes, cancellableOrOptions, options);
}

/**
 * Executes an external command asynchronously without blocking the main thread.
 * On timeout or cancellation, terminates the child process with force_exit(),
 * removes any timeout source, and rejects with a Gio.IOErrorEnum error.
 *
 * @param {string[]} argv Command and arguments vector.
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional cancellable.
 * @param {string|null} [options.cwd=null] Optional working directory.
 * @param {number} [options.timeoutMs=0] Optional timeout in milliseconds (0 = no timeout).
 * @param {Record<string, string>|null} [options.env=null] Optional environment overrides.
 * @returns {Promise<{ok: boolean, exitStatus: number, termSignal: number|null, stdout: string, stderr: string}>}
 */
export async function execCommand(argv, {cancellable = null, cwd = null, timeoutMs = 0, env = null} = {}) {
    const normalizedTimeout = validateTimeoutMs(timeoutMs);

    if (cancellable?.is_cancelled())
        throw createCancelledError(`Command cancelled before spawn: ${argv?.[0] ?? ''}`);

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });

    if (cwd)
        launcher.set_cwd(cwd);

    if (env && typeof env === 'object') {
        for (const [key, value] of Object.entries(env)) {
            if (typeof key === 'string' && key.length > 0 && value !== undefined && value !== null)
                launcher.setenv(key, String(value), true);
        }
    }

    const proc = launcher.spawnv(argv);
    const cmdLabel = argv?.[0] ?? 'command';

    const [stdout, stderr] = await runWithCancellableAndTimeout(
        cancellable,
        normalizedTimeout,
        internalCancellable => proc.communicate_utf8_async(null, internalCancellable),
        {
            timeoutMessage: `Command timed out after ${normalizedTimeout}ms: ${cmdLabel}`,
            cancelMessage: `Command cancelled: ${cmdLabel}`,
            onAbort: () => {
                proc.force_exit();
            },
        }
    );

    const ok = proc.get_successful();
    let exitStatus;
    let termSignal = null;

    if (proc.get_if_exited()) {
        exitStatus = proc.get_exit_status();
    } else if (proc.get_if_signaled()) {
        termSignal = proc.get_term_sig();
        exitStatus = 128 + termSignal;
    } else {
        exitStatus = ok ? 0 : -1;
    }

    return {
        ok,
        exitStatus,
        termSignal,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
    };
}

/**
 * Calls a D-Bus method asynchronously with cancellation and optional timeout support.
 *
 * @param {string} busName Well-known or unique D-Bus name.
 * @param {string} objectPath D-Bus object path.
 * @param {string} interfaceName D-Bus interface name.
 * @param {string} methodName D-Bus method name.
 * @param {object} [options]
 * @param {Gio.DBusConnection} [options.bus] D-Bus connection (defaults to Gio.DBus.session).
 * @param {GLib.Variant|null} [options.parameters=null] Method call parameters.
 * @param {GLib.VariantType|string|null} [options.replyType=null] Expected reply variant type.
 * @param {Gio.DBusCallFlags} [options.flags=Gio.DBusCallFlags.NONE] Call flags.
 * @param {number} [options.timeoutMs=-1] Timeout in ms (-1 or 0 uses GLib default).
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional cancellable.
 * @returns {Promise<GLib.Variant>}
 */
export async function dbusCall(
    busName,
    objectPath,
    interfaceName,
    methodName,
    {
        bus,
        parameters = null,
        replyType = null,
        flags = Gio.DBusCallFlags.NONE,
        timeoutMs = DBUS_DEFAULT_TIMEOUT_MS,
        cancellable = null,
    } = {}
) {
    const normalizedTimeout = validateTimeoutMs(timeoutMs, {allowDefault: true});
    const jsTimeout = normalizedTimeout > 0 ? normalizedTimeout : 0;
    const variantReplyType = normalizeVariantType(replyType);

    if (cancellable?.is_cancelled())
        throw createCancelledError(`D-Bus call cancelled: ${interfaceName}.${methodName}`);

    const connection = bus ?? Gio.DBus.session;
    if (!connection)
        throw new Error('No D-Bus connection available');

    return runWithCancellableAndTimeout(
        cancellable,
        jsTimeout,
        internalCancellable => new Promise((resolve, reject) => {
            connection.call(
                busName,
                objectPath,
                interfaceName,
                methodName,
                parameters,
                variantReplyType,
                flags,
                normalizedTimeout,
                internalCancellable,
                (conn, res) => {
                    try {
                        resolve(conn.call_finish(res));
                    } catch (err) {
                        reject(err);
                    }
                }
            );
        }),
        {
            timeoutMessage: `D-Bus call timed out after ${jsTimeout}ms: ${interfaceName}.${methodName}`,
            cancelMessage: `D-Bus call cancelled: ${interfaceName}.${methodName}`,
        }
    );
}

/**
 * Calls a D-Bus method asynchronously and parses its string reply as JSON.
 *
 * @param {string} busName Well-known or unique D-Bus name.
 * @param {string} objectPath D-Bus object path.
 * @param {string} interfaceName D-Bus interface name.
 * @param {string} methodName D-Bus method name.
 * @param {object} [options] Same options as {@link dbusCall}.
 * @returns {Promise<any>} Parsed JSON value.
 */
export async function dbusCallJson(busName, objectPath, interfaceName, methodName, options = {}) {
    const reply = await dbusCall(busName, objectPath, interfaceName, methodName, {
        replyType: '(s)',
        ...options,
    });

    const unpacked = reply && typeof reply.deepUnpack === 'function' ? reply.deepUnpack() : reply;
    const raw = Array.isArray(unpacked) && unpacked.length === 1 ? unpacked[0] : unpacked;

    if (typeof raw !== 'string') {
        throw new TypeError(
            `Expected D-Bus method "${interfaceName}.${methodName}" to return a JSON string`
        );
    }

    return JSON.parse(raw);
}

/**
 * Reads a D-Bus property asynchronously via org.freedesktop.DBus.Properties.Get.
 *
 * @param {string} busName Well-known or unique D-Bus name.
 * @param {string} objectPath D-Bus object path.
 * @param {string} interfaceName Target interface owning the property.
 * @param {string} propertyName Property name to read.
 * @param {object} [options]
 * @param {Gio.DBusConnection} [options.bus] D-Bus connection (defaults to Gio.DBus.session).
 * @param {Gio.DBusCallFlags} [options.flags=Gio.DBusCallFlags.NONE] Call flags.
 * @param {number} [options.timeoutMs=-1] Timeout in ms (-1 or 0 uses GLib default).
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional cancellable.
 * @param {boolean} [options.unpack=true] Recursively unpack the returned GLib.Variant when true.
 * @returns {Promise<any>}
 */
export async function dbusGetProperty(
    busName,
    objectPath,
    interfaceName,
    propertyName,
    {
        bus,
        flags = Gio.DBusCallFlags.NONE,
        timeoutMs = DBUS_DEFAULT_TIMEOUT_MS,
        cancellable = null,
        unpack = true,
    } = {}
) {
    const reply = await dbusCall(
        busName,
        objectPath,
        DBUS_PROPERTIES_INTERFACE,
        'Get',
        {
            bus,
            parameters: new GLib.Variant('(ss)', [interfaceName, propertyName]),
            replyType: '(v)',
            flags,
            timeoutMs,
            cancellable,
        }
    );

    const unpacked = reply && typeof reply.deepUnpack === 'function' ? reply.deepUnpack() : reply;
    const innerVariant = Array.isArray(unpacked) ? unpacked[0] : unpacked;

    if (!unpack)
        return innerVariant;

    if (innerVariant && typeof innerVariant.recursiveUnpack === 'function')
        return innerVariant.recursiveUnpack();

    if (innerVariant && typeof innerVariant.deepUnpack === 'function')
        return innerVariant.deepUnpack();

    return innerVariant;
}

/**
 * Creates a Gio.DBusProxy asynchronously without blocking the main loop.
 *
 * @param {string} busName Well-known or unique D-Bus name.
 * @param {string} objectPath D-Bus object path.
 * @param {string} interfaceName D-Bus interface name.
 * @param {object} [options]
 * @param {Gio.BusType} [options.busType=Gio.BusType.SESSION] Bus type (ignored if connection is provided).
 * @param {Gio.DBusConnection|null} [options.connection=null] Existing D-Bus connection.
 * @param {Gio.DBusProxyFlags} [options.flags=Gio.DBusProxyFlags.NONE] Proxy creation flags.
 * @param {Gio.DBusInterfaceInfo|null} [options.interfaceInfo=null] Optional interface info.
 * @param {number} [options.timeoutMs=0] Optional timeout in ms (0 = no timeout).
 * @param {Gio.Cancellable|null} [options.cancellable=null] Optional cancellable.
 * @returns {Promise<Gio.DBusProxy>}
 */
export async function createDbusProxy(
    busName,
    objectPath,
    interfaceName,
    {
        busType = Gio.BusType.SESSION,
        connection = null,
        flags = Gio.DBusProxyFlags.NONE,
        interfaceInfo = null,
        timeoutMs = 0,
        cancellable = null,
    } = {}
) {
    const normalizedTimeout = validateTimeoutMs(timeoutMs);

    if (!connection && busType !== Gio.BusType.SESSION && busType !== Gio.BusType.SYSTEM)
        throw new RangeError(`Invalid D-Bus busType: ${busType}`);

    return runWithCancellableAndTimeout(
        cancellable,
        normalizedTimeout,
        internalCancellable => new Promise((resolve, reject) => {
            if (connection) {
                Gio.DBusProxy.new(
                    connection,
                    flags,
                    interfaceInfo,
                    busName,
                    objectPath,
                    interfaceName,
                    internalCancellable,
                    (_source, res) => {
                        try {
                            resolve(Gio.DBusProxy.new_finish(res));
                        } catch (err) {
                            reject(err);
                        }
                    }
                );
            } else {
                Gio.DBusProxy.new_for_bus(
                    busType,
                    flags,
                    interfaceInfo,
                    busName,
                    objectPath,
                    interfaceName,
                    internalCancellable,
                    (_source, res) => {
                        try {
                            resolve(Gio.DBusProxy.new_for_bus_finish(res));
                        } catch (err) {
                            reject(err);
                        }
                    }
                );
            }
        }),
        {
            timeoutMessage: `D-Bus proxy creation timed out after ${normalizedTimeout}ms: ${interfaceName}`,
            cancelMessage: `D-Bus proxy creation cancelled: ${interfaceName}`,
        }
    );
}
