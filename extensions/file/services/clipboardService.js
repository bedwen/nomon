/**
 * extensions/file/services/clipboardService.js
 *
 * Asynchronous clipboard reader/writer for `x-special/gnome-copied-files`,
 * `text/uri-list`, and plain text fallback via St.Clipboard.
 * Validates discovered paths asynchronously using Gio.File.query_info_async.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {parseUriArray, parseUriList} from '../logic/uriParser.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

const textDecoder = new TextDecoder('utf-8');

const URI_MIME_CANDIDATES = [
    'x-special/gnome-copied-files',
    'text/uri-list',
];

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
 * Filters candidate paths to existing regular files asynchronously.
 *
 * @param {string[]} paths
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<string[]>}
 */
export async function filterExistingFiles(paths, cancellable = null) {
    if (!Array.isArray(paths) || paths.length === 0)
        return [];

    const valid = [];
    for (const path of paths) {
        if (cancellable?.is_cancelled())
            break;
        if (await isExistingRegularFile(path, cancellable))
            valid.push(path);
    }
    return valid;
}

export class ClipboardService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     */
    constructor(tracker) {
        this._tracker = tracker;
        this._clipboard = St.Clipboard.get_default();
    }

    /**
     * Reads raw content for a single MIME type from St.Clipboard asynchronously.
     *
     * @param {string} mimeType
     * @returns {Promise<string|null>}
     */
    _getContent(mimeType) {
        return new Promise(resolve => {
            if (!this._clipboard || typeof this._clipboard.get_content !== 'function') {
                resolve(null);
                return;
            }
            try {
                this._clipboard.get_content(St.ClipboardType.CLIPBOARD, mimeType, (_cb, bytes) => {
                    if (!bytes) {
                        resolve(null);
                        return;
                    }
                    try {
                        const data = bytes.get_data();
                        resolve(data ? textDecoder.decode(data) : null);
                    } catch {
                        resolve(null);
                    }
                });
            } catch {
                resolve(null);
            }
        });
    }

    /**
     * Reads plain clipboard text as a fallback when MIME content is unavailable.
     *
     * @returns {Promise<string|null>}
     */
    _getText() {
        return new Promise(resolve => {
            if (!this._clipboard || typeof this._clipboard.get_text !== 'function') {
                resolve(null);
                return;
            }
            try {
                this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                    resolve(typeof text === 'string' ? text : null);
                });
            } catch {
                resolve(null);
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
            const raw = await this._getContent(mime);
            const parsed = parseUriList(raw);
            if (parsed.length > 0) {
                const existing = await filterExistingFiles(parsed, cancellable);
                if (existing.length > 0)
                    return existing;
            }
        }

        if (cancellable?.is_cancelled())
            return [];

        const text = await this._getText();
        const fallbackPaths = parseUriList(text);
        if (fallbackPaths.length > 0)
            return filterExistingFiles(fallbackPaths, cancellable);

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
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    }
}
