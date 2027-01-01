/**
 * extensions/clip/services/clipboardMonitorService.js
 *
 * Event-driven GNOME Shell clipboard monitor using `Meta.Selection` and
 * `St.Clipboard`. Enforces password-manager MIME (`x-kde-passwordManagerHint`)
 * and `WM_CLASS` filtering plus strict byte-size DoS caps.
 * Zero subprocesses, zero synchronous I/O.
 */

import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';

const Meta = await import('gi://Meta').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

import {
    classifyTextContent,
    formatGnomeCopiedFilesPayload,
    formatPreviewText,
    preparePasteText,
} from '../logic/clipClassifier.js';
import {
    MAX_MEMORY_IMAGE_BYTES,
    computeSimpleHash,
    getImageExtensionForMime,
    resolveImageMime,
    selectSupportedImageMime,
} from '../logic/clipStore.js';
import {selectTextMimeCandidates, shouldIgnoreCapture} from '../logic/privacyFilter.js';

let sharedAsyncPromise = null;

function loadSharedAsync() {
    if (!sharedAsyncPromise) {
        sharedAsyncPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'));
    }
    return sharedAsyncPromise;
}

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();
const TRANSFER_TIMEOUT_MS = 2000;
const DEFAULT_MAX_STREAM_BYTES = 20 * 1024 * 1024;

const BoundedClipboardOutputStream = GObject.registerClass({
    Implements: [Gio.PollableOutputStream],
}, class BoundedClipboardOutputStream extends Gio.OutputStream {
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
                message: 'Clipboard transfer cancelled',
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
                message: `Clipboard payload exceeded maximum size of ${this._maxBytes} bytes`,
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

    toBytes() {
        if (this._exceeded || this._totalBytes === 0)
            return null;
        const merged = new Uint8Array(this._totalBytes);
        let offset = 0;
        for (const chunk of this._chunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
        }
        this._chunks = [];
        return GLib.Bytes.new(merged);
    }
});

function generateItemId() {
    return `${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(16)}`;
}

function safeDecodeUriComponent(raw) {
    if (typeof raw !== 'string')
        return '';
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

export class ClipboardMonitorService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {import('./clipStorageService.js').ClipStorageService} storage
     * @param {object} callbacks
     * @param {(item: object) => void} callbacks.onItemCaptured
     */
    constructor(tracker, settings, storage, {
        onItemCaptured,
        clipboard = null,
        dbusCallFn = null,
        checkFileExistsFn = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._storage = storage;
        this._onItemCaptured = onItemCaptured;
        this._clipboard = clipboard ?? St?.Clipboard?.get_default?.() ?? null;
        this._dbusCallFn = typeof dbusCallFn === 'function' ? dbusCallFn : null;
        this._checkFileExistsFn = typeof checkFileExistsFn === 'function' ? checkFileExistsFn : null;
        this._cancellable = this._tracker.createCancellable();
        this._transferCancellable = null;
        this._debounceTimerId = 0;
        this._ignoreNextOwnerChange = false;
        this._captureSeq = 0;
        this._maxMemoryImageBytes = MAX_MEMORY_IMAGE_BYTES;
        this._memoryImageBuffers = new Map(); // hash -> {item, byteSize}
        this._memoryImageTotalBytes = 0;

        this._tracker.addCleanup(() => {
            this._cancelDebounceTimer();
            this._cancelActiveTransfer();
            this._clearMemoryImageBuffers();
        });
        this._connectSelectionListener();
    }

    _clearMemoryImageBuffers() {
        for (const entry of this._memoryImageBuffers.values()) {
            if (entry?.item)
                entry.item.imageBytes = null;
        }
        this._memoryImageBuffers.clear();
        this._memoryImageTotalBytes = 0;
    }

    _trackMemoryImageBuffer(item) {
        if (!item || !item.imageBytes || !item.hash)
            return;

        const size = typeof item.imageBytes.get_size === 'function'
            ? item.imageBytes.get_size()
            : (item.byteSize ?? 0);

        if (!Number.isFinite(size) || size <= 0 || size > this._maxMemoryImageBytes) {
            item.imageBytes = null;
            return;
        }

        const existing = this._memoryImageBuffers.get(item.hash);
        if (existing) {
            this._memoryImageTotalBytes = Math.max(0, this._memoryImageTotalBytes - existing.byteSize);
            this._memoryImageBuffers.delete(item.hash);
        }

        this._memoryImageBuffers.set(item.hash, {item, byteSize: size});
        this._memoryImageTotalBytes += size;

        while (this._memoryImageTotalBytes > this._maxMemoryImageBytes && this._memoryImageBuffers.size > 0) {
            const oldestKey = this._memoryImageBuffers.keys().next().value;
            const oldest = this._memoryImageBuffers.get(oldestKey);
            this._memoryImageBuffers.delete(oldestKey);
            if (oldest) {
                this._memoryImageTotalBytes = Math.max(0, this._memoryImageTotalBytes - oldest.byteSize);
                if (oldest.item && oldest.item !== item)
                    oldest.item.imageBytes = null;
            }
        }
    }

    _cancelDebounceTimer() {
        if (this._debounceTimerId) {
            this._tracker.removeSource(this._debounceTimerId);
            this._debounceTimerId = 0;
        }
    }

    _cancelActiveTransfer() {
        if (!this._transferCancellable)
            return;
        const active = this._transferCancellable;
        this._transferCancellable = null;
        try {
            active.cancel();
        } catch {
            // Already cancelled
        }
    }

    _connectSelectionListener() {
        if (typeof global === 'undefined')
            return;
        const selection = global.display?.get_selection?.();
        if (!selection || !Meta)
            return;

        this._tracker.connect(selection, 'owner-changed', (_sel, selectionType) => {
            if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
                return;

            if (this._ignoreNextOwnerChange) {
                this._ignoreNextOwnerChange = false;
                return;
            }

            // Cancel any pending debounce timer or in-flight transfer and defer
            // briefly so the source application finishes publishing MIME targets.
            this._cancelDebounceTimer();
            this._cancelActiveTransfer();
            const seq = ++this._captureSeq;
            this._debounceTimerId = this._tracker.timeout(40, () => {
                this._debounceTimerId = 0;
                if (seq === this._captureSeq && !this._tracker.disposed)
                    this._captureCurrentClipboard(seq).catch(() => {});
                return false;
            });
        });
    }

    _getFocusedWmClass() {
        try {
            return global.display.focus_window?.get_wm_class?.() ?? null;
        } catch {
            return null;
        }
    }

    _getMimeTypes() {
        try {
            if (typeof this._clipboard.get_mimetypes === 'function')
                return this._clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
        } catch {
            // Fall through
        }
        return [];
    }

    _getContentAsync(
        mimeType,
        maxBytes = -1,
        {timeoutMs = TRANSFER_TIMEOUT_MS, allowClipboardFallback = true, onExceeded = null} = {}
    ) {
        return new Promise(resolve => {
            if (this._tracker.disposed) {
                resolve(null);
                return;
            }

            this._cancelActiveTransfer();
            const transferCancellable = new Gio.Cancellable();
            this._transferCancellable = transferCancellable;

            let settled = false;
            let timeoutId = 0;
            let stream = null;

            const closeStreamSafely = () => {
                try {
                    if (stream && !stream.is_closed())
                        stream.close(null);
                } catch {
                    // Stream already closed
                }
            };

            const settle = value => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    this._tracker.removeSource(timeoutId);
                    timeoutId = 0;
                }
                if (this._transferCancellable === transferCancellable)
                    this._transferCancellable = null;
                resolve(value);
            };

            if (timeoutMs > 0) {
                timeoutId = this._tracker.timeout(timeoutMs, () => {
                    timeoutId = 0;
                    try {
                        transferCancellable.cancel();
                    } catch {
                        // Already cancelled
                    }
                    settle(null);
                    return false;
                });
            }

            const selection = global.display?.get_selection?.();
            if (selection && typeof selection.transfer_async === 'function') {
                try {
                    const streamLimit = Number.isFinite(maxBytes) && maxBytes > 0
                        ? Math.floor(maxBytes)
                        : DEFAULT_MAX_STREAM_BYTES;
                    stream = new BoundedClipboardOutputStream(streamLimit, transferCancellable);
                    selection.transfer_async(
                        Meta.SelectionType.SELECTION_CLIPBOARD,
                        mimeType,
                        streamLimit + 1,
                        stream,
                        transferCancellable,
                        (sourceSelection, res) => {
                            try {
                                sourceSelection.transfer_finish(res);
                                if (stream.exceeded) {
                                    onExceeded?.();
                                    settle(null);
                                    return;
                                }
                                if (this._tracker.disposed || transferCancellable.is_cancelled()) {
                                    settle(null);
                                    return;
                                }
                                stream.close(null);
                                const bytes = stream.toBytes();
                                settle(bytes && bytes.get_size() > 0 ? bytes : null);
                            } catch {
                                if (stream?.exceeded)
                                    onExceeded?.();
                                settle(null);
                            } finally {
                                closeStreamSafely();
                            }
                        }
                    );
                    return;
                } catch {
                    closeStreamSafely();
                    settle(null);
                    return;
                }
            }

            if (!allowClipboardFallback || !this._clipboard || typeof this._clipboard.get_content !== 'function') {
                settle(null);
                return;
            }
            try {
                // Copy payload bytes synchronously inside the callback so GJS never
                // accesses a potentially freed GBytes wrapper after an async yield.
                this._clipboard.get_content(St.ClipboardType.CLIPBOARD, mimeType, (_cb, bytes) => {
                    if (!bytes || this._tracker.disposed || transferCancellable.is_cancelled()) {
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
                        settle(data ? GLib.Bytes.new(data) : null);
                    } catch {
                        settle(null);
                    }
                });
            } catch {
                settle(null);
            }
        });
    }

    _getTextAsync({timeoutMs = TRANSFER_TIMEOUT_MS} = {}) {
        return new Promise(resolve => {
            if (this._tracker.disposed || !this._clipboard || typeof this._clipboard.get_text !== 'function') {
                resolve(null);
                return;
            }

            let settled = false;
            let timeoutId = 0;

            const settle = value => {
                if (settled)
                    return;
                settled = true;
                if (timeoutId) {
                    this._tracker.removeSource(timeoutId);
                    timeoutId = 0;
                }
                resolve(value);
            };

            if (timeoutMs > 0) {
                timeoutId = this._tracker.timeout(timeoutMs, () => {
                    timeoutId = 0;
                    settle(null);
                    return false;
                });
            }

            try {
                this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                    if (this._tracker.disposed) {
                        settle(null);
                        return;
                    }
                    settle(typeof text === 'string' ? text : null);
                });
            } catch {
                settle(null);
            }
        });
    }

    async _getBoundedTextAsync(mimeTypes, maxTextBytes, isStale) {
        const selection = global.display?.get_selection?.();
        if (selection && typeof selection.transfer_async === 'function') {
            const candidates = selectTextMimeCandidates(mimeTypes);
            for (const mime of candidates) {
                let exceeded = false;
                const bytes = await this._getContentAsync(mime, maxTextBytes, {
                    allowClipboardFallback: false,
                    onExceeded: () => {
                        exceeded = true;
                    },
                });
                if (isStale())
                    return {stale: true, oversized: false, text: null, byteSize: 0};
                if (exceeded)
                    return {stale: false, oversized: true, text: null, byteSize: maxTextBytes + 1};
                if (!bytes)
                    continue;

                const size = bytes.get_size();
                if (size <= 0)
                    continue;
                if (Number.isFinite(maxTextBytes) && maxTextBytes > 0 && size > maxTextBytes)
                    return {stale: false, oversized: true, text: null, byteSize: size};

                const rawData = bytes.get_data();
                if (!rawData)
                    continue;
                return {
                    stale: false,
                    oversized: false,
                    text: textDecoder.decode(rawData),
                    byteSize: size,
                };
            }
        }

        const fallbackText = await this._getTextAsync();
        if (isStale())
            return {stale: true, oversized: false, text: null, byteSize: 0};
        if (typeof fallbackText !== 'string')
            return {stale: false, oversized: false, text: null, byteSize: 0};
        if (Number.isFinite(maxTextBytes) && maxTextBytes > 0 && fallbackText.length > maxTextBytes)
            return {stale: false, oversized: true, text: null, byteSize: fallbackText.length};

        const encodedLength = textEncoder.encode(fallbackText).length;
        if (Number.isFinite(maxTextBytes) && maxTextBytes > 0 && encodedLength > maxTextBytes)
            return {stale: false, oversized: true, text: null, byteSize: encodedLength};

        return {
            stale: false,
            oversized: false,
            text: fallbackText,
            byteSize: encodedLength,
        };
    }

    async _captureCurrentClipboard(seq = this._captureSeq) {
        const isStale = () => this._tracker.disposed || seq !== this._captureSeq;
        if (isStale())
            return;

        const incognito = this._settings.get_boolean('incognito-mode');
        const ignorePasswordManagers = this._settings.get_boolean('ignore-password-managers');
        const ignoredWmClasses = this._settings.get_strv('ignored-wm-classes');
        const maxTextBytes = this._settings.get_int('max-text-bytes');
        const maxImageBytes = this._settings.get_int('max-image-bytes');

        const mimeTypes = this._getMimeTypes();
        const wmClass = this._getFocusedWmClass();

        // Fast-path privacy rejection before reading clipboard payload bytes
        if (shouldIgnoreCapture({
            incognito,
            ignorePasswordManagers,
            mimeTypes,
            wmClass,
            ignoredWmClasses,
            byteSize: 1,
            maxBytes: Infinity,
        })) {
            return;
        }

        // 1. Prefer supported image payload if advertised (PNG > JPEG > WebP)
        const imageMime = selectSupportedImageMime(mimeTypes);
        if (imageMime) {
            const bytes = await this._getContentAsync(imageMime, maxImageBytes);
            if (isStale() || !bytes)
                return;
            const size = bytes.get_size();
            if (shouldIgnoreCapture({
                incognito,
                ignorePasswordManagers,
                mimeTypes,
                wmClass,
                ignoredWmClasses,
                byteSize: size,
                maxBytes: maxImageBytes,
            })) {
                return;
            }

            const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
            if (!hash)
                return;
            const id = generateItemId();
            const persistHistory = this._settings.get_boolean('persist-history');
            const ext = getImageExtensionForMime(imageMime);
            const imageFile = persistHistory ? `${hash}${ext}` : null;
            if (persistHistory && !incognito) {
                await this._storage.saveImageBytes(imageFile, bytes, this._cancellable);
                if (isStale())
                    return;
                await this._storage.saveThumbnailFromBytes?.(imageFile, bytes, this._cancellable)
                    ?.catch?.(() => null);
                if (isStale())
                    return;
            }

            const capturedItem = {
                id,
                kind: 'image',
                text: '',
                preview: `Image (${Math.max(1, Math.round(size / 1024))} KB)`,
                colorValue: null,
                host: null,
                imageFile,
                imageMime,
                imageBytes: persistHistory ? null : bytes,
                imageWidth: 0,
                imageHeight: 0,
                uris: [],
                pinned: false,
                byteSize: size,
                hash,
            };
            if (!persistHistory)
                this._trackMemoryImageBuffer(capturedItem);

            this._onItemCaptured?.(capturedItem);
            return;
        }

        // 2. Check copied local file URI lists
        for (const mime of ['x-special/gnome-copied-files', 'text/uri-list']) {
            if (!mimeTypes.includes(mime))
                continue;
            const bytes = await this._getContentAsync(mime, maxTextBytes);
            if (isStale())
                return;
            if (!bytes)
                continue;
            const size = bytes.get_size();
            if (size <= 0 || size > maxTextBytes)
                continue;
            const raw = textDecoder.decode(bytes.get_data());
            const classified = classifyTextContent(raw);
            if (classified.kind === 'files' && classified.uris.length > 0) {
                const label = classified.uris.length === 1
                    ? safeDecodeUriComponent(classified.uris[0].split('/').pop() || classified.uris[0])
                    : `${classified.uris.length} files`;
                this._onItemCaptured?.({
                    id: generateItemId(),
                    kind: 'files',
                    text: classified.uris.join('\n'),
                    preview: formatPreviewText(label),
                    colorValue: null,
                    host: null,
                    imageFile: null,
                    imageWidth: 0,
                    imageHeight: 0,
                    uris: classified.uris,
                    pinned: false,
                    byteSize: size,
                    hash: computeSimpleHash(classified.uris.join('\n')),
                });
                return;
            }
        }

        // 3. Bounded UTF-8 text capture (prefers Meta.Selection.transfer_async
        // with maxTextBytes + 1 before falling back to St.Clipboard.get_text)
        const textResult = await this._getBoundedTextAsync(mimeTypes, maxTextBytes, isStale);
        if (textResult.stale || textResult.oversized)
            return;
        const {text, byteSize} = textResult;
        if (typeof text !== 'string' || !text.trim())
            return;

        if (shouldIgnoreCapture({
            incognito,
            ignorePasswordManagers,
            mimeTypes,
            wmClass,
            ignoredWmClasses,
            byteSize,
            maxBytes: maxTextBytes,
        })) {
            return;
        }

        const classified = classifyTextContent(text);
        this._onItemCaptured?.({
            id: generateItemId(),
            kind: classified.kind,
            text,
            preview: formatPreviewText(text),
            colorValue: classified.colorValue,
            host: classified.host,
            imageFile: null,
            imageWidth: 0,
            imageHeight: 0,
            uris: classified.uris,
            pinned: false,
            byteSize,
            hash: computeSimpleHash(text),
        });
    }

    /**
     * Restores a history item back to the clipboard without re-triggering capture.
     *
     * @param {object} item
     * @param {object} [options]
     * @param {boolean} [options.stripTrailingNewline=true]
     * @returns {Promise<boolean>}
     */
    async restoreToClipboard(item, {stripTrailingNewline = true} = {}) {
        if (!item || !this._clipboard)
            return false;

        const clipboardType = St?.ClipboardType?.CLIPBOARD ?? 1;

        if (item.kind === 'image') {
            let bytes = item.imageBytes ?? null;
            if (bytes && typeof bytes.get_size === 'function' && bytes.get_size() <= 0)
                bytes = null;
            if (bytes && item.hash && this._memoryImageBuffers.has(item.hash)) {
                const entry = this._memoryImageBuffers.get(item.hash);
                this._memoryImageBuffers.delete(item.hash);
                this._memoryImageBuffers.set(item.hash, entry);
            }
            if (!bytes && item.imageFile) {
                const maxImageBytes = this._settings?.get_int('max-image-bytes');
                bytes = await this._storage.loadImageBytes(
                    item.imageFile,
                    this._cancellable,
                    maxImageBytes
                );
            }
            if (this._tracker.disposed || !bytes)
                return false;
            const imageMime = resolveImageMime(item.imageMime, item.imageFile);
            this._ignoreNextOwnerChange = true;
            this._clipboard.set_content(clipboardType, imageMime, bytes);
            return true;
        }

        if (item.kind === 'files') {
            const payload = formatGnomeCopiedFilesPayload(item.uris, 'copy');
            if (payload && typeof this._clipboard.set_content === 'function') {
                try {
                    const bytes = new GLib.Bytes(textEncoder.encode(payload));
                    this._ignoreNextOwnerChange = true;
                    this._clipboard.set_content(
                        clipboardType,
                        'x-special/gnome-copied-files',
                        bytes
                    );
                    return true;
                } catch {
                    // Fall back safely to plain-text URI list below
                }
            }

            const fallbackText = payload
                ? payload.slice(payload.indexOf('\n') + 1)
                : (Array.isArray(item.uris) && item.uris.length > 0
                    ? item.uris.join('\n')
                    : preparePasteText(item.text ?? '', {stripTrailingNewline}));

            if (typeof this._clipboard.set_text === 'function') {
                this._ignoreNextOwnerChange = true;
                this._clipboard.set_text(clipboardType, fallbackText);
                return true;
            }

            this._ignoreNextOwnerChange = false;
            return false;
        }

        const prepared = preparePasteText(item.text ?? '', {stripTrailingNewline});

        if (typeof this._clipboard.set_text !== 'function')
            return false;

        this._ignoreNextOwnerChange = true;
        this._clipboard.set_text(clipboardType, prepared);
        return true;
    }

    async _checkLocalUriExistsAsync(uri, cancellable = null) {
        if (typeof uri !== 'string' || !uri.trim())
            return false;

        let localPath = null;
        try {
            const [filename] = GLib.filename_from_uri(uri.trim());
            localPath = filename || null;
        } catch {
            return false;
        }
        if (!localPath)
            return false;

        if (this._checkFileExistsFn) {
            try {
                return Boolean(await this._checkFileExistsFn(localPath, cancellable));
            } catch {
                return false;
            }
        }

        try {
            const file = Gio.File.new_for_path(localPath);
            await file.query_info_async(
                'standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Sends file or image URIs directly to Nomon File over typed session D-Bus
     * (zero shell execution, async existence verification before handoff).
     *
     * @param {object} item
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{ok: boolean, reason: ''|'no-files'|'missing-files'|'no-matching-action'|'file-unavailable'}>}
     */
    async openInNomonFile(item, cancellable = null) {
        if (!item || typeof item !== 'object')
            return {ok: false, reason: 'no-files'};

        let uris = [];
        if (item.kind === 'files' && Array.isArray(item.uris) && item.uris.length > 0) {
            uris = item.uris.filter(u => typeof u === 'string' && u.trim().length > 0);
        } else if (item.kind === 'image' && item.imageFile) {
            const path = this._storage?.getImagePath?.(item.imageFile);
            if (path) {
                try {
                    uris = [GLib.filename_to_uri(path, null)];
                } catch {
                    uris = [];
                }
            }
        }

        if (uris.length === 0)
            return {ok: false, reason: 'no-files'};

        const effectiveCancellable = cancellable ?? this._cancellable;
        const existingUris = [];
        for (const uri of uris) {
            if (this._tracker?.disposed || effectiveCancellable?.is_cancelled?.())
                return {ok: false, reason: 'file-unavailable'};
            if (await this._checkLocalUriExistsAsync(uri, effectiveCancellable))
                existingUris.push(uri);
        }

        if (existingUris.length === 0)
            return {ok: false, reason: 'missing-files'};

        try {
            const callDbus = this._dbusCallFn ?? (await loadSharedAsync()).dbusCall;
            try {
                const reply = await callDbus(
                    'org.nomon.File',
                    '/org/nomon/File',
                    'org.nomon.File',
                    'OpenForUrisWithStatus',
                    {
                        parameters: new GLib.Variant('(as)', [existingUris]),
                        replyType: '(s)',
                        timeoutMs: 3000,
                        cancellable: effectiveCancellable,
                    }
                );
                const unpacked = reply?.deepUnpack?.();
                const rawJson = Array.isArray(unpacked) ? unpacked[0] : unpacked;
                if (typeof rawJson === 'string' && rawJson.trim()) {
                    try {
                        const parsed = JSON.parse(rawJson);
                        if (parsed && typeof parsed.ok === 'boolean') {
                            return {
                                ok: parsed.ok,
                                reason: typeof parsed.reason === 'string' ? parsed.reason : '',
                            };
                        }
                    } catch {
                        // Fall through to ok if reply could not be parsed
                    }
                }
                return {ok: true, reason: ''};
            } catch (err) {
                const msg = String(err?.message ?? err ?? '');
                if (/UnknownMethod|no such method/i.test(msg)) {
                    await callDbus(
                        'org.nomon.File',
                        '/org/nomon/File',
                        'org.nomon.File',
                        'OpenForUris',
                        {
                            parameters: new GLib.Variant('(as)', [existingUris]),
                            timeoutMs: 3000,
                            cancellable: effectiveCancellable,
                        }
                    );
                    return {ok: true, reason: ''};
                }
                throw err;
            }
        } catch {
            return {ok: false, reason: 'file-unavailable'};
        }
    }
}
