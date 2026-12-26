/**
 * extensions/island/services/dndTransferService.js
 *
 * Single responsibility: read external drag-and-drop payloads from Mutter's
 * `Meta.Selection` (`SELECTION_DND`) asynchronously with MIME negotiation,
 * strict byte caps via `BoundedOutputStream`, base64 image encoding, UTF-8
 * text/URI parsing, single-flight concurrency guard, and `ResourceTracker`
 * timeout/cancellation lifecycle.
 *
 * Zero static GNOME Shell (`resource:///`), `gi://Meta`, or `../lib/shared/`
 * imports so this service can be directly unit-tested in standalone GJS.
 */

import GLib from 'gi://GLib';

import {
    dispatchDndPayload,
    MAX_SHELF_SLOTS,
    parseDroppedPayloadText,
} from '../logic/shelfDropLogic.js';
import {BoundedOutputStream} from './boundedOutputStream.js';

export const MAX_DND_TEXT_BYTES = 256 * 1024;
export const MAX_DND_IMAGE_BYTES = 25 * 1024 * 1024;
export const DND_TRANSFER_TIMEOUT_MS = 4000;
export const PREFERRED_DND_MIMES = Object.freeze([
    'text/uri-list',
    'x-special/gnome-copied-files',
    'image/png',
    'image/jpeg',
    'text/plain;charset=utf-8',
    'text/plain',
]);

const textDecoder = new TextDecoder('utf-8');

export class DndTransferService {
    /**
     * @param {import('../../../shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} [options]
     * @param {() => object|null} [options.getSelection]
     * @param {number|undefined} [options.selectionType]
     * @param {number} [options.timeoutMs=DND_TRANSFER_TIMEOUT_MS]
     * @param {number} [options.maxTextBytes=MAX_DND_TEXT_BYTES]
     * @param {number} [options.maxImageBytes=MAX_DND_IMAGE_BYTES]
     * @param {(uri: string, slotIndex: number) => void} [options.onDropFileUri=null]
     * @param {(text: string, slotIndex: number) => void} [options.onDropText=null]
     * @param {(mime: string, base64: string, label: string, slotIndex: number) => void} [options.onDropImageBase64=null]
     */
    constructor(tracker, {
        getSelection = () => globalThis.global?.display?.get_selection?.() ?? null,
        selectionType = undefined,
        timeoutMs = DND_TRANSFER_TIMEOUT_MS,
        maxTextBytes = MAX_DND_TEXT_BYTES,
        maxImageBytes = MAX_DND_IMAGE_BYTES,
        onDropFileUri = null,
        onDropText = null,
        onDropImageBase64 = null,
    } = {}) {
        this._tracker = tracker;
        this._getSelection = getSelection;
        this._selectionType = selectionType;
        this._timeoutMs = timeoutMs;
        this._maxTextBytes = maxTextBytes;
        this._maxImageBytes = maxImageBytes;
        this._onDropFileUri = onDropFileUri;
        this._onDropText = onDropText;
        this._onDropImageBase64 = onDropImageBase64;

        this._transferInFlight = false;
        this._activeTransferCancellable = null;
        this._activeTransferTimeoutId = 0;
        this._destroyed = false;

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            this.cancelActiveTransfer();
            this._onDropFileUri = null;
            this._onDropText = null;
            this._onDropImageBase64 = null;
        });
    }

    get transferInFlight() {
        return this._transferInFlight;
    }

    cancelActiveTransfer() {
        const timeoutId = this._activeTransferTimeoutId;
        this._activeTransferTimeoutId = 0;
        if (timeoutId)
            this._tracker.removeSource(timeoutId);

        const cancellable = this._activeTransferCancellable;
        this._activeTransferCancellable = null;
        this._transferInFlight = false;
        if (cancellable) {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            this._tracker.releaseCancellable(cancellable);
        }
    }

    _decodeTransferPayload(rawBytes, chosenMime, isImage) {
        if (isImage) {
            if (rawBytes.length > this._maxImageBytes)
                return null;
            const base64 = GLib.base64_encode(rawBytes);
            const label = chosenMime === 'image/jpeg' ? 'Dropped image.jpg' : 'Dropped image.png';
            return {
                kind: 'image',
                mimeType: chosenMime,
                base64,
                label,
            };
        }

        if (rawBytes.length > this._maxTextBytes)
            return null;
        const decodedText = textDecoder.decode(rawBytes);
        const parsed = parseDroppedPayloadText(decodedText, MAX_SHELF_SLOTS);
        if (parsed.kind === 'file' && parsed.values.length > 0) {
            return {
                kind: 'file',
                uris: parsed.values,
            };
        }
        if (parsed.kind === 'text' && parsed.values.length > 0) {
            return {
                kind: 'text',
                text: parsed.values[0],
            };
        }
        return null;
    }

    /**
     * Initiates a bounded asynchronous `Meta.Selection.transfer_async` read
     * for the active DND offer while the drag is live, returning the parsed
     * payload via `onPayloadReady` without mutating Shelf directly.
     *
     * @param {object} [callbacks]
     * @param {() => boolean} [callbacks.isAvailable]
     * @param {(payload: {kind: 'file', uris: string[]}|{kind: 'text', text: string}|{kind: 'image', mimeType: string, base64: string, label: string}) => void} [callbacks.onPayloadReady]
     * @param {(hasPayload: boolean) => void} [callbacks.onTransferSettled]
     * @returns {boolean}
     */
    prefetchSelectionDndPayload({
        isAvailable = () => true,
        onPayloadReady = null,
        onTransferSettled = null,
    } = {}) {
        if (this._destroyed || this._tracker.disposed || this._transferInFlight || !isAvailable())
            return false;

        const selection = this._getSelection?.() ?? null;
        if (!selection ||
            typeof selection.get_mimetypes !== 'function' ||
            typeof selection.transfer_async !== 'function') {
            return false;
        }

        const selectionType = this._selectionType;
        if (selectionType === undefined || selectionType === null)
            return false;

        let availableMimes;
        try {
            availableMimes = selection.get_mimetypes(selectionType) ?? [];
        } catch {
            return false;
        }

        const chosenMime = PREFERRED_DND_MIMES.find(mime => availableMimes.includes(mime));
        if (!chosenMime)
            return false;

        const isImage = chosenMime === 'image/png' || chosenMime === 'image/jpeg';
        const maxBytes = isImage ? this._maxImageBytes : this._maxTextBytes;
        const cancellable = this._tracker.createCancellable();
        const stream = new BoundedOutputStream(maxBytes, cancellable);
        this._transferInFlight = true;
        this._activeTransferCancellable = cancellable;

        let timeoutId = 0;
        if (this._timeoutMs > 0) {
            timeoutId = this._tracker.timeout(this._timeoutMs, () => {
                if (this._activeTransferTimeoutId === timeoutId)
                    this._activeTransferTimeoutId = 0;
                timeoutId = 0;
                try {
                    cancellable.cancel();
                } catch {
                    // Already cancelled
                }
                return false;
            });
            this._activeTransferTimeoutId = timeoutId;
        }

        const cleanupTransfer = () => {
            const activeTimeout = timeoutId;
            timeoutId = 0;
            if (activeTimeout) {
                if (this._activeTransferTimeoutId === activeTimeout)
                    this._activeTransferTimeoutId = 0;
                this._tracker.removeSource(activeTimeout);
            }
            if (this._activeTransferCancellable === cancellable) {
                this._activeTransferCancellable = null;
                this._transferInFlight = false;
            }
            this._tracker.releaseCancellable(cancellable);
        };

        try {
            // Mutter's Meta.Selection.transfer_async signature:
            // (selection_type, mimetype, size, output, cancellable, callback)
            selection.transfer_async(
                selectionType,
                chosenMime,
                maxBytes + 1,
                stream,
                cancellable,
                (sel, res) => {
                    let rawBytes = null;
                    let cancelled = false;
                    try {
                        sel.transfer_finish(res);
                        cancelled = Boolean(cancellable.is_cancelled());
                        if (!cancelled && !stream.exceeded)
                            rawBytes = stream.toUint8Array();
                    } catch {
                        rawBytes = null;
                    } finally {
                        try {
                            stream.close(null);
                        } catch {
                            // Stream already closed
                        }
                        cleanupTransfer();
                    }

                    let payload = null;
                    if (!this._destroyed &&
                        !this._tracker.disposed &&
                        !cancelled &&
                        isAvailable() &&
                        !stream.exceeded &&
                        rawBytes &&
                        rawBytes.length > 0) {
                        payload = this._decodeTransferPayload(rawBytes, chosenMime, isImage);
                    }

                    if (payload)
                        onPayloadReady?.(payload);
                    if (!this._destroyed && !this._tracker.disposed)
                        onTransferSettled?.(payload !== null);
                }
            );
            return true;
        } catch {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            try {
                stream.close(null);
            } catch {
                // Stream already closed
            }
            cleanupTransfer();
            return false;
        }
    }

    /**
     * Initiates a bounded asynchronous `Meta.Selection.transfer_async` read
     * for the active DND offer and dispatches parsed file URIs, text, or
     * base64-encoded image payloads to the configured callbacks.
     *
     * @param {number} slotIndex
     * @param {object} [callbacks]
     * @param {() => boolean} [callbacks.isAvailable]
     * @param {(uri: string, slotIndex: number) => void} [callbacks.onDropFileUri]
     * @param {(text: string, slotIndex: number) => void} [callbacks.onDropText]
     * @param {(mime: string, base64: string, label: string, slotIndex: number) => void} [callbacks.onDropImageBase64]
     * @returns {boolean}
     */
    readSelectionDndPayload(slotIndex, {
        isAvailable = () => true,
        onDropFileUri = this._onDropFileUri,
        onDropText = this._onDropText,
        onDropImageBase64 = this._onDropImageBase64,
    } = {}) {
        return this.prefetchSelectionDndPayload({
            isAvailable,
            onPayloadReady: payload => dispatchDndPayload(payload, slotIndex, {
                onDropFileUri,
                onDropText,
                onDropImageBase64,
            }),
        });
    }
}
