/**
 * extensions/file/services/fileRevealService.js
 *
 * Asynchronous file-manager reveal service for Nomon File.
 * - Invokes `org.freedesktop.FileManager1.ShowItems` over the session D-Bus
 *   so output files are highlighted in the user's file manager.
 * - Falls back to opening the parent directory via
 *   `Gio.AppInfo.launch_default_for_uri_async` if `FileManager1` is unavailable.
 * - Validates file existence asynchronously before revealing and tracks all
 *   `Gio.Cancellable` handles via `ResourceTracker`.
 * - Zero synchronous I/O and zero `../ui/` imports.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {extractFileMetadata, pathToFileUri, pathsToFileUris} from '../logic/uriParser.js';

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

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

const FILE_MANAGER_BUS = 'org.freedesktop.FileManager1';
const FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';
const FILE_MANAGER_IFACE = 'org.freedesktop.FileManager1';
const FILE_MANAGER_TIMEOUT_MS = 5000;
const EXISTENCE_CONCURRENCY = 8;

/**
 * Checks asynchronously whether a path exists on disk (file or directory).
 *
 * @param {string} filePath
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<boolean>}
 */
async function defaultPathExistsAsync(filePath, cancellable = null) {
    if (typeof filePath !== 'string' || !filePath || !filePath.startsWith('/'))
        return false;
    try {
        const file = Gio.File.new_for_path(filePath);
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
 * Opens a URI using the desktop default handler asynchronously.
 *
 * @param {string} uri
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<boolean>}
 */
function defaultLaunchUriAsync(uri, cancellable = null) {
    return new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled()) {
            reject(new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'URI launch cancelled',
            }));
            return;
        }
        try {
            Gio.AppInfo.launch_default_for_uri_async(uri, null, cancellable, (_src, res) => {
                try {
                    resolve(Boolean(Gio.AppInfo.launch_default_for_uri_finish(res)));
                } catch (err) {
                    reject(err);
                }
            });
        } catch (err) {
            reject(err);
        }
    });
}

export class FileRevealService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} [deps]
     * @param {Gio.DBusConnection} [deps.bus] Optional session bus override for tests.
     * @param {(uri: string, cancellable: Gio.Cancellable|null) => Promise<boolean>} [deps.launchDefaultForUri]
     * @param {(path: string, cancellable: Gio.Cancellable|null) => Promise<boolean>} [deps.checkExists]
     */
    constructor(tracker, {bus = undefined, launchDefaultForUri = undefined, checkExists = undefined} = {}) {
        this._tracker = tracker;
        this._bus = bus;
        this._launchDefaultForUri = launchDefaultForUri ?? defaultLaunchUriAsync;
        this._checkExists = checkExists ?? defaultPathExistsAsync;
    }

    /**
     * Filters candidate paths to those that currently exist on disk while
     * preserving input order.
     *
     * @param {string[]} paths
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string[]>}
     */
    async filterExistingPaths(paths, cancellable = null) {
        if (!Array.isArray(paths) || paths.length === 0)
            return [];
        if (this._tracker?.disposed || cancellable?.is_cancelled())
            return [];

        const validPaths = paths.filter(p => Boolean(pathToFileUri(p)));
        if (validPaths.length === 0)
            return [];

        const {mapWithConcurrency} = await loadSharedAsync();
        let flags;
        try {
            flags = await mapWithConcurrency(
                validPaths,
                EXISTENCE_CONCURRENCY,
                (filePath, _idx, workerCancellable) => this._checkExists(filePath, workerCancellable),
                {cancellable, failFast: false}
            );
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || cancellable?.is_cancelled())
                return [];
            throw err;
        }

        const existing = [];
        for (let i = 0; i < validPaths.length; i++) {
            if (flags[i])
                existing.push(validPaths[i]);
        }
        return existing;
    }

    /**
     * Reveals one or more output files in the desktop file manager using
     * `org.freedesktop.FileManager1.ShowItems`, falling back to opening the
     * parent directory if D-Bus reveal fails.
     *
     * @param {string[]} paths
     * @param {object} [options]
     * @param {string} [options.startupId='']
     * @returns {Promise<{ok: boolean, method?: 'dbus'|'fallback', uris?: string[], reason?: 'disposed'|'cancelled'|'not-found'|'failed', message?: string}>}
     */
    async revealFiles(paths, {startupId = ''} = {}) {
        if (this._tracker?.disposed)
            return {ok: false, reason: 'disposed'};

        const candidateList = Array.isArray(paths) ? paths : [];
        if (candidateList.length === 0)
            return {ok: false, reason: 'not-found', message: 'The output file no longer exists.'};

        const cancellable = this._tracker.createCancellable();
        try {
            const existingPaths = await this.filterExistingPaths(candidateList, cancellable);
            if (this._tracker?.disposed || cancellable.is_cancelled())
                return {ok: false, reason: 'cancelled'};

            if (existingPaths.length === 0) {
                return {
                    ok: false,
                    reason: 'not-found',
                    message: candidateList.length > 1
                        ? 'The output files no longer exist.'
                        : 'The output file no longer exists.',
                };
            }

            const uris = pathsToFileUris(existingPaths);
            if (uris.length === 0)
                return {ok: false, reason: 'not-found', message: 'The output file no longer exists.'};

            const {dbusCall} = await loadSharedAsync();
            try {
                await dbusCall(
                    FILE_MANAGER_BUS,
                    FILE_MANAGER_PATH,
                    FILE_MANAGER_IFACE,
                    'ShowItems',
                    {
                        bus: this._bus,
                        parameters: new GLib.Variant('(ass)', [uris, String(startupId || '')]),
                        timeoutMs: FILE_MANAGER_TIMEOUT_MS,
                        cancellable,
                    }
                );
                return {ok: true, method: 'dbus', uris};
            } catch (dbusErr) {
                if (
                    this._tracker?.disposed ||
                    cancellable.is_cancelled() ||
                    dbusErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)
                ) {
                    return {ok: false, reason: 'cancelled'};
                }
            }

            const parentDir = extractFileMetadata(existingPaths[0]).dir || '/';
            const parentUri = pathToFileUri(parentDir);
            if (!parentUri)
                return {ok: false, reason: 'failed', message: 'Could not determine output folder.'};

            try {
                await this._launchDefaultForUri(parentUri, cancellable);
                return {ok: true, method: 'fallback', uris: [parentUri]};
            } catch (launchErr) {
                if (
                    this._tracker?.disposed ||
                    cancellable.is_cancelled() ||
                    launchErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)
                ) {
                    return {ok: false, reason: 'cancelled'};
                }
                return {
                    ok: false,
                    reason: 'failed',
                    message: launchErr?.message ?? 'Could not open file manager.',
                };
            }
        } finally {
            this._tracker?.releaseCancellable?.(cancellable);
        }
    }
}
