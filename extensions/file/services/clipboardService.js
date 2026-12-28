/**
 * extensions/file/services/clipboardService.js
 *
 * Asynchronous clipboard reader/writer for `x-special/gnome-copied-files`,
 * `text/uri-list`, and plain text fallback via St.Clipboard.
 * Validates discovered paths asynchronously using Gio.File.query_info_async.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

const Meta = await import('gi://Meta').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);

import {
    formatGnomeCopiedFiles,
    formatUriList,
    parseUriArray,
    parseUriList,
} from '../logic/uriParser.js';

// Load from bundled extension path (dist/<uuid>/lib/shared/async.js) with
// repository-tree fallback for direct GJS unit tests (tests/fileExtension.test.js).
let sharedAsyncPromise = null;

function loadSharedAsync() {
    if (!sharedAsyncPromise) {
        sharedAsyncPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'));
    }
    return sharedAsyncPromise;
}

const FILE_EXISTENCE_CONCURRENCY = 8;

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.OutputStream.prototype, 'close_async', 'close_finish');

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

export const MAX_CLIPBOARD_BYTES = 256 * 1024;
export const TRANSFER_TIMEOUT_MS = 2000;

const URI_MIME_CANDIDATES = [
    'x-special/gnome-copied-files',
    'text/uri-list',
];

/**
 * Bounded Gio.OutputStream implementing Gio.PollableOutputStream so Wayland/X11
 * DnD selection transfers enforce `maxBytes` during streaming writes and abort
 * immediately on overflow without buffering unbounded memory.
 */
export const BoundedDndOutputStream = GObject.registerClass({
    Implements: [Gio.PollableOutputStream],
}, class BoundedDndOutputStream extends Gio.OutputStream {
    _init(maxBytes, cancellable = null) {
        super._init();
        this._maxBytes = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : 0;
        this._cancellable = cancellable;
        this._chunks = [];
        this._totalBytes = 0;
        this._exceeded = false;
    }

    get exceeded() {
        return this._exceeded;
    }

    get totalBytes() {
        return this._totalBytes;
    }

    _appendChunk(buffer, cancellable) {
        if (cancellable?.is_cancelled() || this._cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Operation was cancelled',
            });
        }

        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (this._totalBytes + bytes.length > this._maxBytes) {
            this._exceeded = true;
            this._chunks = [];
            this._totalBytes = 0;
            try {
                this._cancellable?.cancel();
            } catch {
                // Already cancelled
            }
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.NO_SPACE,
                message: `Payload exceeded maximum size of ${this._maxBytes} bytes`,
            });
        }

        if (bytes.length > 0) {
            this._chunks.push(bytes.slice());
            this._totalBytes += bytes.length;
        }
        return bytes.length;
    }

    vfunc_can_poll() {
        return true;
    }

    vfunc_is_writable() {
        return !this._exceeded;
    }

    vfunc_write_nonblocking(buffer, cancellable) {
        return this._appendChunk(buffer, cancellable);
    }

    vfunc_create_source(cancellable) {
        return Gio.pollable_source_new_full(this, null, cancellable);
    }

    vfunc_write_fn(buffer, cancellable) {
        return this._appendChunk(buffer, cancellable);
    }

    toUint8Array() {
        if (this._exceeded || this._totalBytes === 0)
            return new Uint8Array(0);
        const out = new Uint8Array(this._totalBytes);
        let offset = 0;
        for (const chunk of this._chunks) {
            out.set(chunk, offset);
            offset += chunk.length;
        }
        return out;
    }
});

/**
 * Checks whether a path refers to an existing regular file asynchronously.
 *
 * @param {string} path
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<boolean>}
 */
export async function isExistingRegularFile(path, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(path);
        const info = await file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return info.get_file_type() === Gio.FileType.REGULAR;
    } catch {
        return false;
    }
}

/**
 * Filters candidate paths to existing regular files asynchronously using
 * bounded concurrency while preserving input order.
 *
 * @param {string[]} paths
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<string[]>}
 */
export async function filterExistingFiles(paths, cancellable = null) {
    if (!Array.isArray(paths) || paths.length === 0)
        return [];

    if (cancellable?.is_cancelled())
        return [];

    const {mapWithConcurrency} = await loadSharedAsync();
    let flags;
    try {
        flags = await mapWithConcurrency(
            paths,
            FILE_EXISTENCE_CONCURRENCY,
            (path, _index, workerCancellable) => isExistingRegularFile(path, workerCancellable),
            {cancellable, failFast: false}
        );
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || cancellable?.is_cancelled())
            return [];
        throw err;
    }

    const valid = [];
    for (let i = 0; i < paths.length; i++) {
        if (flags[i])
            valid.push(paths[i]);
    }
    return valid;
}

export class ClipboardService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     */
    constructor(tracker, {clipboard = undefined} = {}) {
        this._tracker = tracker;
        this._clipboard = clipboard !== undefined
            ? clipboard
            : (St?.Clipboard?.get_default?.() ?? null);
    }

    /**
     * Reads raw content for a single MIME type from St.Clipboard asynchronously
     * with byte-size and timeout bounds.
     *
     * @param {string} mimeType
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {number} [options.maxBytes=MAX_CLIPBOARD_BYTES]
     * @param {number} [options.timeoutMs=TRANSFER_TIMEOUT_MS]
     * @returns {Promise<string|null>}
     */
    _getContent(
        mimeType,
        cancellable = null,
        {maxBytes = MAX_CLIPBOARD_BYTES, timeoutMs = TRANSFER_TIMEOUT_MS} = {}
    ) {
        return new Promise(resolve => {
            if (
                cancellable?.is_cancelled() ||
                this._tracker?.disposed ||
                !this._clipboard ||
                typeof this._clipboard.get_content !== 'function'
            ) {
                resolve(null);
                return;
            }

            let settled = false;
            let timeoutId = 0;
            let cancelHandlerId = 0;

            const cleanup = () => {
                if (timeoutId) {
                    if (typeof this._tracker?.removeSource === 'function')
                        this._tracker.removeSource(timeoutId);
                    else
                        GLib.Source.remove(timeoutId);
                    timeoutId = 0;
                }
                if (cancelHandlerId && cancellable) {
                    const id = cancelHandlerId;
                    cancelHandlerId = 0;
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        try {
                            cancellable.disconnect(id);
                        } catch {
                            // Already disconnected
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };

            const settle = value => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve(value);
            };

            if (cancellable)
                cancelHandlerId = cancellable.connect(() => settle(null));

            if (timeoutMs > 0) {
                const onTimeout = () => {
                    timeoutId = 0;
                    settle(null);
                    return false;
                };
                timeoutId = typeof this._tracker?.timeout === 'function'
                    ? this._tracker.timeout(timeoutMs, onTimeout)
                    : GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                        onTimeout();
                        return GLib.SOURCE_REMOVE;
                    });
            }

            try {
                this._clipboard.get_content(St.ClipboardType.CLIPBOARD, mimeType, (_cb, bytes) => {
                    if (!bytes || cancellable?.is_cancelled() || this._tracker?.disposed) {
                        settle(null);
                        return;
                    }
                    try {
                        const size = bytes.get_size?.() ?? 0;
                        if (size <= 0 || (Number.isFinite(maxBytes) && maxBytes > 0 && size > maxBytes)) {
                            settle(null);
                            return;
                        }
                        const data = bytes.get_data();
                        settle(data ? textDecoder.decode(data) : null);
                    } catch {
                        settle(null);
                    }
                });
            } catch {
                settle(null);
            }
        });
    }

    /**
     * Reads plain clipboard text as a fallback when MIME content is unavailable,
     * with byte-size and timeout bounds.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {number} [options.maxBytes=MAX_CLIPBOARD_BYTES]
     * @param {number} [options.timeoutMs=TRANSFER_TIMEOUT_MS]
     * @returns {Promise<string|null>}
     */
    _getText(
        cancellable = null,
        {maxBytes = MAX_CLIPBOARD_BYTES, timeoutMs = TRANSFER_TIMEOUT_MS} = {}
    ) {
        return new Promise(resolve => {
            if (
                cancellable?.is_cancelled() ||
                this._tracker?.disposed ||
                !this._clipboard ||
                typeof this._clipboard.get_text !== 'function'
            ) {
                resolve(null);
                return;
            }

            let settled = false;
            let timeoutId = 0;
            let cancelHandlerId = 0;

            const cleanup = () => {
                if (timeoutId) {
                    if (typeof this._tracker?.removeSource === 'function')
                        this._tracker.removeSource(timeoutId);
                    else
                        GLib.Source.remove(timeoutId);
                    timeoutId = 0;
                }
                if (cancelHandlerId && cancellable) {
                    const id = cancelHandlerId;
                    cancelHandlerId = 0;
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        try {
                            cancellable.disconnect(id);
                        } catch {
                            // Already disconnected
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
            };

            const settle = value => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve(value);
            };

            if (cancellable)
                cancelHandlerId = cancellable.connect(() => settle(null));

            if (timeoutMs > 0) {
                const onTimeout = () => {
                    timeoutId = 0;
                    settle(null);
                    return false;
                };
                timeoutId = typeof this._tracker?.timeout === 'function'
                    ? this._tracker.timeout(timeoutMs, onTimeout)
                    : GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                        onTimeout();
                        return GLib.SOURCE_REMOVE;
                    });
            }

            try {
                this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                    if (typeof text !== 'string' || cancellable?.is_cancelled() || this._tracker?.disposed) {
                        settle(null);
                        return;
                    }
                    if (Number.isFinite(maxBytes) && maxBytes > 0) {
                        if (text.length > maxBytes || textEncoder.encode(text).length > maxBytes) {
                            settle(null);
                            return;
                        }
                    }
                    settle(text);
                });
            } catch {
                settle(null);
            }
        });
    }

    /**
     * Reads and validates file URIs currently stored in the clipboard.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async readFilePaths(cancellable = null) {
        for (const mime of URI_MIME_CANDIDATES) {
            if (cancellable?.is_cancelled())
                return [];
            const raw = await this._getContent(mime, cancellable);
            const parsed = parseUriList(raw);
            if (parsed.length > 0) {
                const existing = await filterExistingFiles(parsed, cancellable);
                if (existing.length > 0)
                    return existing;
            }
        }

        if (cancellable?.is_cancelled())
            return [];

        const text = await this._getText(cancellable);
        const fallbackPaths = parseUriList(text);
        if (fallbackPaths.length > 0)
            return filterExistingFiles(fallbackPaths, cancellable);

        return [];
    }

    /**
     * Reads raw content for a single MIME type from Mutter's SELECTION_DND
     * offer asynchronously (Wayland and X11 Nautilus drags) with an explicit
     * byte cap and timeout.
     *
     * @param {Meta.Selection} selection
     * @param {string} mimeType
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @param {object} [options]
     * @param {number} [options.maxBytes=MAX_CLIPBOARD_BYTES]
     * @param {number} [options.timeoutMs=TRANSFER_TIMEOUT_MS]
     * @returns {Promise<string|null>}
     */
    async _transferDndSelection(
        selection,
        mimeType,
        cancellable = null,
        {maxBytes = MAX_CLIPBOARD_BYTES, timeoutMs = TRANSFER_TIMEOUT_MS} = {}
    ) {
        if (cancellable?.is_cancelled() || this._tracker?.disposed)
            return null;

        const transferCancellable = new Gio.Cancellable();
        const byteLimit = Number.isFinite(maxBytes) && maxBytes > 0
            ? Math.floor(maxBytes)
            : MAX_CLIPBOARD_BYTES;
        const stream = new BoundedDndOutputStream(byteLimit, transferCancellable);

        let timeoutId = 0;
        let cancelHandlerId = 0;

        const cleanup = () => {
            if (timeoutId) {
                if (typeof this._tracker?.removeSource === 'function')
                    this._tracker.removeSource(timeoutId);
                else
                    GLib.Source.remove(timeoutId);
                timeoutId = 0;
            }
            if (cancelHandlerId && cancellable) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    try {
                        cancellable.disconnect(id);
                    } catch {
                        // Already disconnected
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
        };

        try {
            if (cancellable) {
                cancelHandlerId = cancellable.connect(() => {
                    try {
                        transferCancellable.cancel();
                    } catch {
                        // Already cancelled
                    }
                });
            }

            await new Promise((resolve, reject) => {
                let settled = false;
                const finish = (ok, err = null) => {
                    if (settled)
                        return;
                    settled = true;
                    cleanup();
                    if (ok)
                        resolve();
                    else
                        reject(err ?? new Error('DnD transfer failed'));
                };

                if (timeoutMs > 0) {
                    const onTimeout = () => {
                        timeoutId = 0;
                        try {
                            transferCancellable.cancel();
                        } catch {
                            // Already cancelled
                        }
                        finish(false, new Error('DnD transfer timed out'));
                        return false;
                    };
                    timeoutId = typeof this._tracker?.timeout === 'function'
                        ? this._tracker.timeout(timeoutMs, onTimeout)
                        : GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                            onTimeout();
                            return GLib.SOURCE_REMOVE;
                        });
                }

                selection.transfer_async(
                    Meta?.SelectionType?.SELECTION_DND ?? 2,
                    mimeType,
                    byteLimit + 1,
                    stream,
                    transferCancellable,
                    (_sel, res) => {
                        try {
                            selection.transfer_finish(res);
                            finish(true);
                        } catch (err) {
                            finish(false, err);
                        }
                    }
                );
            });

            if (
                stream.exceeded ||
                cancellable?.is_cancelled() ||
                transferCancellable.is_cancelled() ||
                this._tracker?.disposed
            ) {
                await stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
                return null;
            }

            await stream.close_async(GLib.PRIORITY_DEFAULT, null);
            const data = stream.toUint8Array();
            if (data.length <= 0 || data.length > byteLimit)
                return null;
            return textDecoder.decode(data);
        } catch {
            cleanup();
            await stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
            return null;
        }
    }

    /**
     * Reads and validates file URIs currently offered in Mutter's SELECTION_DND
     * selection (used when dropping files dragged from Nautilus).
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async readDndFilePaths(cancellable = null) {
        const selection = global.display?.get_selection?.();
        if (!selection || typeof selection.get_mimetypes !== 'function' ||
            typeof selection.transfer_async !== 'function')
            return [];

        let mimetypes;
        try {
            mimetypes = selection.get_mimetypes(Meta.SelectionType.SELECTION_DND) ?? [];
        } catch {
            return [];
        }

        const candidates = [
            ...URI_MIME_CANDIDATES,
            'text/plain;charset=utf-8',
            'text/plain',
        ];

        for (const mime of candidates) {
            if (cancellable?.is_cancelled())
                return [];
            if (!mimetypes.includes(mime))
                continue;
            const raw = await this._transferDndSelection(selection, mime, cancellable);
            const parsed = parseUriList(raw);
            if (parsed.length > 0) {
                const existing = await filterExistingFiles(parsed, cancellable);
                if (existing.length > 0)
                    return existing;
            }
        }

        return [];
    }

    /**
     * Validates an explicit list of URIs (from D-Bus or Drag & Drop).
     *
     * @param {string[]} uris
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async resolveUris(uris, cancellable = null) {
        const parsed = parseUriArray(uris);
        return filterExistingFiles(parsed, cancellable);
    }

    /**
     * Copies plain UTF-8 text to the clipboard.
     *
     * @param {string} text
     */
    copyText(text) {
        if (!this._clipboard || typeof text !== 'string')
            return;
        const clipboardType = St?.ClipboardType?.CLIPBOARD ?? 1;
        this._clipboard.set_text(clipboardType, text);
    }

    /**
     * Copies local file paths to the clipboard as `x-special/gnome-copied-files`
     * via `St.Clipboard.set_content` (`GLib.Bytes`), falling back to a plain-text
     * `text/uri-list` payload via `set_text` if `set_content` is unsupported.
     *
     * @param {string[]} paths
     * @returns {boolean} True if at least one valid path was written to the clipboard.
     */
    copyFilePaths(paths) {
        if (!this._clipboard)
            return false;

        const gnomePayload = formatGnomeCopiedFiles(paths, 'copy');
        if (!gnomePayload)
            return false;

        const clipboardType = St?.ClipboardType?.CLIPBOARD ?? 1;

        if (typeof this._clipboard.set_content === 'function') {
            try {
                const bytes = new GLib.Bytes(textEncoder.encode(gnomePayload));
                this._clipboard.set_content(
                    clipboardType,
                    'x-special/gnome-copied-files',
                    bytes
                );
                return true;
            } catch {
                // Fall back to plain-text URI list below
            }
        }

        if (typeof this._clipboard.set_text === 'function') {
            const uriList = formatUriList(paths).trimEnd();
            if (!uriList)
                return false;
            this._clipboard.set_text(clipboardType, uriList);
            return true;
        }

        return false;
    }
}
