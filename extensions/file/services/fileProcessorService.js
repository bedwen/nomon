/**
 * extensions/file/services/fileProcessorService.js
 *
 * Non-destructive, staging-isolated asynchronous file processor.
 * - Validates input file sizes against configured limits before execution.
 * - Runs every operation inside a fresh `/tmp/nomon-file-XXXXXX/` directory.
 * - Verifies `exitStatus === 0` and staged output exists with `size > 0`
 *   before writing a collision-safe output file to the original directory.
 * - Provides native GJS Cairo.PDFSurface + GdkPixbuf fallback for Image->PDF
 *   and streaming async SHA-256 checksum calculation via GLib.Checksum.
 * - Zero synchronous I/O.
 */

import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DEFAULT_MAX_EXTRACT_BYTES,
    MAX_ARCHIVE_ENTRIES,
    buildActionPlan,
    buildArchiveExtractCommand,
    buildArchiveInspectCommand,
    buildArchiveListCommand,
    validateArchiveEntries,
    validateArchiveInspection,
} from '../logic/commandBuilder.js';
import {isCancellationError, sanitizeSubprocessError, sanitizeUserErrorMessage} from '../logic/errorSanitizer.js';
import {
    buildExtractOutputDir,
    buildOutputPath,
    buildPdfImagesOutputDir,
    buildSplitOutputDir,
    isSafeOutputPath,
    joinPath,
} from '../logic/outputNaming.js';
import {DOCUMENT_EXTS, MEDIA_EXTS, hasLibreOffice} from '../logic/toolCapabilities.js';
import {extractFileMetadata} from '../logic/uriParser.js';
import {planWorkflowSteps} from '../logic/workflowLogic.js';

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
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.File.prototype, 'copy_async', 'copy_finish');
Gio._promisify(Gio.File.prototype, 'move_async', 'move_finish');
Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(Gio.File.prototype, 'replace_async', 'replace_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');
Gio._promisify(Gio.InputStream.prototype, 'close_async', 'close_finish');
Gio._promisify(Gio.OutputStream.prototype, 'close_async', 'close_finish');

const HASH_CHUNK_BYTES = 65536;
const BYTES_PER_MIB = 1024 * 1024;
const EXTRACT_MONITOR_INTERVAL_MS = 25;
const SIGXFSZ_NUM = 25;
const SIZE_VALIDATE_CONCURRENCY = 8;
const SHA256_CONCURRENCY = 4;
const CLEANUP_CONCURRENCY = 8;
const COPY_CONCURRENCY = 8;
const AUDIT_CONCURRENCY = 8;
const MAX_BATCH_CONCURRENCY = 4;
const HEAVY_BATCH_CONCURRENCY = 2;
const HEAVY_BATCH_ACTIONS = new Set(['compress-video', 'mute-video', 'compress-pdf']);
const EXTRACTED_DIR_MODE = 0o755;

function formatExtractLimit(maxBytes) {
    if (maxBytes >= BYTES_PER_MIB)
        return `${Math.round(maxBytes / BYTES_PER_MIB)} MB`;
    return `${maxBytes} bytes`;
}

function isFileSizeLimitError(res) {
    if (!res)
        return false;
    if (res.termSignal === SIGXFSZ_NUM || res.exitStatus === 128 + SIGXFSZ_NUM)
        return true;
    const stderr = String(res.stderr || '');
    return /file size limit exceeded/i.test(stderr);
}

/**
 * Recursively measures regular-file bytes under `rootDir` without following
 * symlinks, stopping early as soon as `maxBytes` is exceeded. Ignores transient
 * NOT_FOUND errors caused by concurrent extraction activity.
 *
 * @param {string} rootDir
 * @param {number} maxBytes
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<number>}
 */
async function measureExtractedBytesAsync(rootDir, maxBytes, cancellable = null) {
    let totalBytes = 0;

    const walk = async absDir => {
        if (totalBytes > maxBytes || cancellable?.is_cancelled?.())
            return;

        let enumerator;
        try {
            const dirFile = Gio.File.new_for_path(absDir);
            enumerator = await dirFile.enumerate_children_async(
                'standard::name,standard::type,standard::size,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            return;
        }

        try {
            for (;;) {
                if (totalBytes > maxBytes || cancellable?.is_cancelled?.())
                    return;
                const children = await enumerator.next_files_async(
                    64,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (!children || children.length === 0)
                    break;

                for (const info of children) {
                    const name = info.get_name();
                    if (!name || name === '.' || name === '..')
                        continue;

                    const fileType = info.get_file_type();
                    const isSymlink = info.get_is_symlink?.() || fileType === Gio.FileType.SYMBOLIC_LINK;
                    if (isSymlink)
                        continue;

                    if (fileType === Gio.FileType.DIRECTORY) {
                        await walk(joinPath(absDir, name));
                    } else if (fileType === Gio.FileType.REGULAR) {
                        totalBytes += Math.max(0, info.get_size());
                        if (totalBytes > maxBytes)
                            return;
                    }
                }
            }
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    };

    await walk(rootDir);
    return totalBytes;
}

/**
 * Validates that a temporary directory path is strictly a direct descendant
 * under `tmpRoot/` and contains no `..` traversal segments or NUL bytes.
 *
 * @param {string} dir
 * @param {string} [tmpRoot=GLib.get_tmp_dir()]
 * @returns {boolean}
 */
export function isSafeTempCleanupDir(dir, tmpRoot = GLib.get_tmp_dir()) {
    if (typeof dir !== 'string' || !dir || dir.includes('\0'))
        return false;
    if (typeof tmpRoot !== 'string' || !tmpRoot)
        return false;
    const normalizedRoot = tmpRoot === '/' ? '/' : tmpRoot.replace(/\/+$/, '');
    const prefix = normalizedRoot === '/' ? '/' : `${normalizedRoot}/`;
    if (!dir.startsWith(prefix) || dir.length <= prefix.length)
        return false;
    if (dir.split('/').includes('..'))
        return false;
    return true;
}

/**
 * Creates a unique private (0700) temporary staging directory asynchronously.
 *
 * @param {string} prefix
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<string>}
 */
async function createPrivateTempDir(prefix, cancellable = null) {
    const {execCommand} = await loadSharedAsync();
    const tmpRoot = GLib.get_tmp_dir();
    const res = await execCommand(
        ['mktemp', '-d', '-p', tmpRoot, `${prefix}-XXXXXX`],
        {cancellable, timeoutMs: 5000}
    );
    const dirPath = res.stdout.trim();
    if (!res.ok || !dirPath || !isSafeTempCleanupDir(dirPath, tmpRoot))
        throw new Error('Failed to create isolated staging directory.');
    return dirPath;
}

function isCrossFilesystemMoveError(err) {
    if (!err)
        return false;
    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED))
        return true;
    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_RECURSE))
        return true;
    const msg = String(err?.message ?? err);
    return /\bEXDEV\b|cross-device|invalid cross-device link/i.test(msg);
}

/**
 * Atomically moves `srcPath` to `dstPath` on the same filesystem without
 * following symlinks or falling back to GIO's internal recursive copy.
 *
 * @param {string} srcPath
 * @param {string} dstPath
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<void>}
 */
async function moveDirectoryAtomicAsync(srcPath, dstPath, cancellable = null) {
    const srcFile = Gio.File.new_for_path(srcPath);
    const dstFile = Gio.File.new_for_path(dstPath);
    await srcFile.move_async(
        dstFile,
        Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE,
        GLib.PRIORITY_DEFAULT,
        cancellable,
        null
    );
}

/**
 * Cross-filesystem fallback that creates audited subdirectories grouped by
 * depth using a cached `ensureDirectoryAsync` pass and copies regular files
 * in parallel with a bounded worker pool without following symlinks.
 *
 * @param {object} params
 * @param {string} params.extractDir
 * @param {string} params.targetDir
 * @param {{dirs: string[], files: Array<{relPath: string, size: number}>}} params.audit
 * @param {Function} params.ensureDirectoryAsync
 * @param {Function} params.mapWithConcurrency
 * @param {Gio.Cancellable|null} [params.cancellable=null]
 * @returns {Promise<void>}
 */
async function copyExtractedTreeParallelAsync({
    extractDir,
    targetDir,
    audit,
    ensureDirectoryAsync,
    mapWithConcurrency,
    cancellable = null,
}) {
    const createdDirs = new Set([targetDir]);
    const dirsByDepth = new Map();
    for (const relDir of audit.dirs) {
        const depth = relDir.split('/').length;
        let bucket = dirsByDepth.get(depth);
        if (!bucket) {
            bucket = [];
            dirsByDepth.set(depth, bucket);
        }
        bucket.push(relDir);
    }

    const sortedDepths = Array.from(dirsByDepth.keys()).sort((a, b) => a - b);
    for (const depth of sortedDepths) {
        const levelDirs = dirsByDepth.get(depth);
        await mapWithConcurrency(
            levelDirs,
            COPY_CONCURRENCY,
            async (relDir, _idx, workerCancellable) => {
                const dstDir = joinPath(targetDir, relDir);
                if (createdDirs.has(dstDir))
                    return;
                await ensureDirectoryAsync(dstDir, workerCancellable);
                createdDirs.add(dstDir);
            },
            {cancellable, failFast: true}
        );
    }

    await mapWithConcurrency(
        audit.files,
        COPY_CONCURRENCY,
        async (fileEntry, _idx, workerCancellable) => {
            const srcPath = joinPath(extractDir, fileEntry.relPath);
            const dstPath = joinPath(targetDir, fileEntry.relPath);
            const srcFile = Gio.File.new_for_path(srcPath);
            const dstFile = Gio.File.new_for_path(dstPath);
            await srcFile.copy_async(
                dstFile,
                Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                workerCancellable,
                null
            );
        },
        {cancellable, failFast: true}
    );
}

/**
 * Recursively walks an extracted staging directory without following symlinks,
 * closes each directory's Gio.FileEnumerator before traversing its children
 * across a bounded concurrency pool, rejects symlinks and special files, and
 * enforces entry count and total byte limits (Zip-bomb guard).
 *
 * @param {string} rootDir
 * @param {object} [options]
 * @param {number} [options.maxEntries=MAX_ARCHIVE_ENTRIES]
 * @param {number} [options.maxBytes=DEFAULT_MAX_EXTRACT_BYTES]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @returns {Promise<{dirs: string[], files: Array<{relPath: string, size: number}>, totalBytes: number}>}
 */
export async function auditExtractedTreeAsync(
    rootDir,
    {maxEntries = MAX_ARCHIVE_ENTRIES, maxBytes = DEFAULT_MAX_EXTRACT_BYTES, cancellable = null} = {}
) {
    const {mapWithConcurrency} = await loadSharedAsync();
    const dirs = [];
    const files = [];
    let totalBytes = 0;
    let entryCount = 0;

    const scanDirectory = async ({absDir, relPrefix}, _idx, workerCancellable) => {
        if (workerCancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Operation cancelled',
            });
        }

        const dirFile = Gio.File.new_for_path(absDir);
        const enumerator = await dirFile.enumerate_children_async(
            'standard::name,standard::type,standard::size,standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            workerCancellable
        );
        const subdirs = [];
        try {
            for (;;) {
                if (workerCancellable?.is_cancelled()) {
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Operation cancelled',
                    });
                }
                const children = await enumerator.next_files_async(
                    64,
                    GLib.PRIORITY_DEFAULT,
                    workerCancellable
                );
                if (!children || children.length === 0)
                    break;

                for (const info of children) {
                    if (workerCancellable?.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Operation cancelled',
                        });
                    }

                    const name = info.get_name();
                    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0'))
                        throw new Error('Archive extracted an unsafe entry name.');

                    entryCount++;
                    if (entryCount > maxEntries)
                        throw new Error(`Archive contains too many extracted entries (${entryCount} > ${maxEntries}).`);

                    const fileType = info.get_file_type();
                    const isSymlink = info.get_is_symlink?.() || fileType === Gio.FileType.SYMBOLIC_LINK;
                    if (isSymlink)
                        throw new Error(`Archive rejected: symbolic link detected (${name}).`);

                    const relPath = relPrefix ? `${relPrefix}/${name}` : name;
                    if (fileType === Gio.FileType.DIRECTORY) {
                        dirs.push(relPath);
                        subdirs.push({absDir: joinPath(absDir, name), relPrefix: relPath});
                    } else if (fileType === Gio.FileType.REGULAR) {
                        const size = Math.max(0, info.get_size());
                        totalBytes += size;
                        if (totalBytes > maxBytes) {
                            throw new Error(
                                `Archive exceeds maximum extracted size limit (${formatExtractLimit(maxBytes)}).`
                            );
                        }
                        files.push({relPath, size});
                    } else {
                        throw new Error(`Archive rejected: unsupported special file detected (${name}).`);
                    }
                }
            }
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }

        subdirs.sort((a, b) => a.relPrefix.localeCompare(b.relPrefix));
        return subdirs;
    };

    let currentLevel = [{absDir: rootDir, relPrefix: ''}];
    while (currentLevel.length > 0) {
        const nestedLevels = await mapWithConcurrency(
            currentLevel,
            AUDIT_CONCURRENCY,
            scanDirectory,
            {cancellable, failFast: true}
        );
        const nextLevel = [];
        for (const childList of nestedLevels) {
            if (Array.isArray(childList) && childList.length > 0)
                nextLevel.push(...childList);
        }
        currentLevel = nextLevel;
    }

    dirs.sort((a, b) => a.length - b.length || a.localeCompare(b));
    files.sort((a, b) => a.relPath.localeCompare(b.relPath));
    return {dirs, files, totalBytes};
}

/**
 * Recursively deletes a file or directory asynchronously without ever following
 * symbolic links (symlinks are unlinked directly).
 *
 * @param {Gio.File} file
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<void>}
 */
async function deleteFileRecursiveAsync(file, cancellable = null) {
    let info;
    try {
        info = await file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    } catch (err) {
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return;
        throw err;
    }

    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const enumerator = await file.enumerate_children_async(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        try {
            for (;;) {
                const children = await enumerator.next_files_async(
                    32,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (!children || children.length === 0)
                    break;

                const {mapWithConcurrency} = await loadSharedAsync();
                await mapWithConcurrency(
                    children,
                    CLEANUP_CONCURRENCY,
                    async (childInfo, _idx, workerCancellable) => {
                        const name = childInfo.get_name();
                        if (!name)
                            return;
                        const childFile = file.get_child(name);
                        if (childInfo.get_file_type() === Gio.FileType.DIRECTORY) {
                            await deleteFileRecursiveAsync(childFile, workerCancellable);
                        } else {
                            await childFile.delete_async(GLib.PRIORITY_DEFAULT, workerCancellable).catch(err => {
                                if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                                    throw err;
                            });
                        }
                    },
                    {cancellable, failFast: false}
                );
            }
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    }

    await file.delete_async(GLib.PRIORITY_DEFAULT, cancellable).catch(err => {
        if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw err;
    });
}

/**
 * Recursively removes a filesystem path asynchronously without following symlinks.
 *
 * @param {string} targetPath
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<void>}
 */
export async function deletePathRecursiveAsync(targetPath, cancellable = null) {
    if (typeof targetPath !== 'string' || !targetPath)
        return;
    await deleteFileRecursiveAsync(Gio.File.new_for_path(targetPath), cancellable);
}

/**
 * Removes temporary staging directories safely in the background using async
 * Gio.File recursive deletion without following symlinks.
 *
 * @param {string[]} dirs
 * @param {string} [tmpRoot=GLib.get_tmp_dir()]
 * @returns {Promise<void>}
 */
export async function cleanupTempDirs(dirs, tmpRoot = GLib.get_tmp_dir()) {
    if (!Array.isArray(dirs) || dirs.length === 0)
        return;

    const safeDirs = dirs.filter(dir => isSafeTempCleanupDir(dir, tmpRoot));
    if (safeDirs.length === 0)
        return;

    const {mapWithConcurrency} = await loadSharedAsync();
    await mapWithConcurrency(
        safeDirs,
        CLEANUP_CONCURRENCY,
        dir => deletePathRecursiveAsync(dir).catch(() => {}),
        {failFast: false}
    );
}

/**
 * Returns a file's size in bytes asynchronously, or -1 if inaccessible.
 *
 * @param {string} filePath
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<number>}
 */
async function getFileSizeAsync(filePath, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(filePath);
        const info = await file.query_info_async(
            'standard::size',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return info.get_size();
    } catch {
        return -1;
    }
}

/**
 * Enumerates direct children of `dirPath` with name and byte size in a single
 * async GIO pass to avoid per-file `query_info_async` round-trips.
 *
 * @param {string} dirPath
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<Array<{name: string, size: number}>>}
 */
async function listDirectoryWithSizesAsync(dirPath, cancellable = null) {
    const dirFile = Gio.File.new_for_path(dirPath);
    const enumerator = await dirFile.enumerate_children_async(
        'standard::name,standard::size',
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );
    const entries = [];
    try {
        for (;;) {
            if (cancellable?.is_cancelled()) {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Operation cancelled',
                });
            }
            const children = await enumerator.next_files_async(
                64,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            if (!children || children.length === 0)
                break;

            for (const info of children) {
                const name = info.get_name();
                if (name)
                    entries.push({name, size: info.get_size()});
            }
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }
    return entries;
}

/**
 * Loads a GdkPixbuf asynchronously from a local image file.
 *
 * @param {string} filePath
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<GdkPixbuf.Pixbuf>}
 */
function loadPixbufAsync(filePath, cancellable = null) {
    return new Promise((resolve, reject) => {
        const file = Gio.File.new_for_path(filePath);
        file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (_src, readRes) => {
            let stream;
            try {
                stream = file.read_finish(readRes);
            } catch (err) {
                reject(err);
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_async(stream, cancellable, (_s, pixRes) => {
                let pixbuf;
                try {
                    pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);
                } catch (err) {
                    stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
                    reject(err);
                    return;
                }
                stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
                resolve(pixbuf);
            });
        });
    });
}

/**
 * Encodes a GdkPixbuf to a temporary PNG file asynchronously without blocking
 * the main loop.
 *
 * @param {GdkPixbuf.Pixbuf} pixbuf
 * @param {string} pngPath
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<void>}
 */
async function savePixbufAsPngAsync(pixbuf, pngPath, cancellable = null) {
    const file = Gio.File.new_for_path(pngPath);
    const stream = await file.replace_async(
        null,
        false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );
    try {
        await new Promise((resolve, reject) => {
            pixbuf.save_to_streamv_async(stream, 'png', [], [], cancellable, (_src, res) => {
                try {
                    GdkPixbuf.Pixbuf.save_to_stream_finish(res);
                    resolve();
                } catch (err) {
                    reject(err);
                }
            });
        });
    } finally {
        await stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }
}

/**
 * Yields control back to the GLib main loop for one idle turn so heavy
 * multi-page rendering never starves GNOME Shell frames or input events.
 *
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<void>}
 */
function yieldToMainLoop(cancellable = null) {
    if (cancellable?.is_cancelled())
        return Promise.reject(new Error('Cancelled'));

    return new Promise((resolve, reject) => {
        let settled = false;
        let idleId = 0;
        let cancelId = 0;

        const finish = err => {
            if (settled)
                return;
            settled = true;
            if (idleId) {
                GLib.Source.remove(idleId);
                idleId = 0;
            }
            if (err)
                reject(err);
            else
                resolve();
        };

        if (cancellable) {
            cancelId = cancellable.connect(() => {
                const id = cancelId;
                cancelId = 0;
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    try {
                        cancellable.disconnect(id);
                    } catch {
                        // Already disconnected
                    }
                    return GLib.SOURCE_REMOVE;
                });
                finish(new Error('Cancelled'));
            });
        }

        idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            idleId = 0;
            if (cancelId && cancellable) {
                const id = cancelId;
                cancelId = 0;
                try {
                    cancellable.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
            if (cancellable?.is_cancelled())
                finish(new Error('Cancelled'));
            else
                finish(null);
            return GLib.SOURCE_REMOVE;
        });
    });
}

/**
 * Renders one or more image files losslessly into a PDF using native GJS
 * Cairo.PDFSurface and GdkPixbuf (used when `img2pdf` is not installed).
 * Uses only GNOME Shell-safe APIs (zero Gdk/Gtk imports) and yields to the
 * GLib main loop between per-page stages so compositor frames stay responsive.
 *
 * @param {string[]} inputPaths
 * @param {string} outputPath
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<void>}
 */
export async function renderImagesToPdfAsync(inputPaths, outputPath, cancellable = null) {
    const stageDir = await createPrivateTempDir('nomon-pdf-stage', cancellable);
    let surface = null;
    let pageWidth = 0;
    let pageHeight = 0;

    try {
        for (let i = 0; i < inputPaths.length; i++) {
            if (cancellable?.is_cancelled())
                throw new Error('Cancelled');

            const raw = await loadPixbufAsync(inputPaths[i], cancellable);
            await yieldToMainLoop(cancellable);

            const pixbuf = raw.apply_embedded_orientation?.() ?? raw;
            const width = Math.max(1, pixbuf.get_width());
            const height = Math.max(1, pixbuf.get_height());

            const tmpPngPath = joinPath(stageDir, `page-${i}.png`);
            const tmpPngFile = Gio.File.new_for_path(tmpPngPath);
            let imgSurface = null;

            try {
                await savePixbufAsPngAsync(pixbuf, tmpPngPath, cancellable);
                await yieldToMainLoop(cancellable);

                imgSurface = Cairo.ImageSurface.createFromPNG(tmpPngPath);
                await yieldToMainLoop(cancellable);

                if (!surface) {
                    pageWidth = width;
                    pageHeight = height;
                    surface = new Cairo.PDFSurface(outputPath, pageWidth, pageHeight);
                }

                const cr = new Cairo.Context(surface);
                try {
                    const scale = Math.min(1, pageWidth / width, pageHeight / height);
                    const drawW = width * scale;
                    const drawH = height * scale;
                    const offsetX = (pageWidth - drawW) / 2;
                    const offsetY = (pageHeight - drawH) / 2;

                    cr.save();
                    cr.translate(offsetX, offsetY);
                    if (scale !== 1)
                        cr.scale(scale, scale);
                    cr.setSourceSurface(imgSurface, 0, 0);
                    cr.paint();
                    cr.restore();
                    cr.showPage();
                } finally {
                    cr.$dispose();
                }
            } finally {
                imgSurface?.finish?.();
                await tmpPngFile.delete_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
            }

            await yieldToMainLoop(cancellable);
        }
    } finally {
        if (surface) {
            await yieldToMainLoop(null).catch(() => {});
            surface.finish?.();
        }
        await cleanupTempDirs([stageDir]);
    }
}

/**
 * Computes a streaming SHA-256 hex digest of a file without blocking the main thread.
 *
 * @param {string} filePath
 * @param {Gio.Cancellable|null} cancellable
 * @returns {Promise<string>}
 */
export async function computeSha256Async(filePath, cancellable = null) {
    const file = Gio.File.new_for_path(filePath);
    const stream = await file.read_async(GLib.PRIORITY_DEFAULT, cancellable);
    const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);

    try {
        for (;;) {
            if (cancellable?.is_cancelled())
                throw new Error('Checksum cancelled');

            const bytes = await stream.read_bytes_async(
                HASH_CHUNK_BYTES,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            if (!bytes || bytes.get_size() === 0)
                break;

            const chunk = bytes.get_data();
            if (chunk && chunk.length > 0)
                checksum.update(chunk);
        }
    } finally {
        await stream.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }

    return checksum.get_string();
}

export class FileProcessorService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings} settings
     * @param {import('./toolDetectorService.js').ToolDetectorService} toolDetector
     * @param {object} [deps]
     * @param {Function} [deps.execCommand] Optional subprocess runner override.
     * @param {(outputUri: string, cancellable?: import('gi://Gio').Cancellable|null) => Promise<unknown>} [deps.onStageToShelf] Optional Shelf auto-stage callback.
     * @param {(outputPaths: string[]) => (boolean|Promise<boolean>)} [deps.onCopyOutputPaths] Optional clipboard copy callback for workflow `copy-path` steps.
     * @param {(payload: object) => unknown} [deps.onActivityProgress] Optional Island Live Activity progress callback.
     * @param {(activityId: string) => unknown} [deps.onActivityClear] Optional Island Live Activity clear callback.
     */
    constructor(tracker, settings, toolDetector, deps = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._toolDetector = toolDetector;
        this._execCommandOverride = typeof deps?.execCommand === 'function' ? deps.execCommand : null;
        this._onStageToShelf = typeof deps?.onStageToShelf === 'function' ? deps.onStageToShelf : null;
        this._onCopyOutputPaths = typeof deps?.onCopyOutputPaths === 'function' ? deps.onCopyOutputPaths : null;
        this._onActivityProgress = typeof deps?.onActivityProgress === 'function' ? deps.onActivityProgress : null;
        this._onActivityClear = typeof deps?.onActivityClear === 'function' ? deps.onActivityClear : null;
        this._activeCancellable = null;
        this._operationToken = 0;
    }

    _emitActivity(payload) {
        if (!this._onActivityProgress || !payload || typeof payload !== 'object')
            return;
        try {
            const maybePromise = this._onActivityProgress({
                source: 'nomon-file',
                priority: 60,
                ...payload,
            });
            if (maybePromise && typeof maybePromise.catch === 'function')
                maybePromise.catch(() => {});
        } catch {
            // Best-effort live activity reporting
        }
    }

    _clearActivity(activityId) {
        if (!this._onActivityClear || !activityId)
            return;
        try {
            const maybePromise = this._onActivityClear(activityId);
            if (maybePromise && typeof maybePromise.catch === 'function')
                maybePromise.catch(() => {});
        } catch {
            // Best-effort live activity clearing
        }
    }

    _describeActivityStart(action, count) {
        const verb = action?.action === 'workflow'
            ? (action?.label || 'Recipe')
            : action?.action === 'archive'
                ? 'Archiving'
                : action?.action === 'extract-archive'
                    ? 'Extracting'
                    : action?.action === 'merge-pdf'
                        ? 'Merging PDF'
                        : action?.action === 'compress-video'
                            ? 'Compressing video'
                            : action?.action === 'rotate-image'
                                ? 'Rotating'
                                : action?.action === 'convert'
                                    ? 'Converting'
                                    : 'Processing';
        const iconName = action?.action === 'archive' || action?.action === 'extract-archive'
            ? 'package-x-generic-symbolic'
            : action?.action === 'compress-video'
                ? 'video-x-generic-symbolic'
                : 'system-run-symbolic';
        return {
            verb,
            iconName,
            startLabel: count > 1 ? `${verb} 1/${count}` : verb,
            doneLabel: count > 1 ? `Done (${count} files)` : 'Done',
        };
    }

    async _stageOutputsToShelf(result, options, cancellable) {
        if (
            options?.stageBackToShelf !== true ||
            !this._onStageToShelf ||
            !result?.ok ||
            result?.partial ||
            !Array.isArray(result.outputPaths) ||
            result.outputPaths.length === 0
        ) {
            return result;
        }

        const outputs = result.outputPaths.filter(p => typeof p === 'string' && p.length > 0).slice(0, 8);
        let stagedCount = 0;
        for (const outPath of outputs) {
            if (cancellable?.is_cancelled?.())
                break;
            try {
                const uri = GLib.filename_to_uri(outPath, null);
                if (!uri)
                    continue;
                await this._onStageToShelf(uri, cancellable);
                stagedCount += 1;
            } catch {
                // Best-effort synergy: never fail the completed file transformation
            }
        }
        return stagedCount > 0 ? {...result, stagedToShelfCount: stagedCount} : result;
    }

    /**
     * Cancels any currently running operation so its background subprocess
     * terminates cleanly.
     */
    cancelActive() {
        const active = this._activeCancellable;
        this._activeCancellable = null;
        this._operationToken++;
        if (active && !active.is_cancelled()) {
            try {
                active.cancel();
            } catch {
                // Already cancelled
            }
        }
    }

    _isCancelled(err, cancellable = null) {
        if (cancellable?.is_cancelled?.())
            return true;
        if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            return true;
        return isCancellationError(err);
    }

    /**
     * Computes a safe, tool-aware worker limit for single-input batch actions.
     *
     * @param {object} action Action descriptor.
     * @param {string[]} inputPaths Input file paths in the batch.
     * @param {boolean} needsProfile True when LibreOffice shares a single profileDir.
     * @param {number} [numCpus] Available logical CPU count.
     * @returns {number} Bounded concurrency limit in [1, 4].
     */
    _resolveBatchConcurrency(action, inputPaths, needsProfile, numCpus = GLib.get_num_processors()) {
        if (needsProfile)
            return 1;

        const cpus = Number.isFinite(numCpus) && numCpus >= 1
            ? Math.floor(numCpus)
            : 1;

        const actionName = action?.action;
        const isMediaConvert = actionName === 'convert' && (
            MEDIA_EXTS.has(String(action?.targetExt ?? '').toLowerCase()) ||
            (Array.isArray(inputPaths) && inputPaths.some(fp => MEDIA_EXTS.has(extractFileMetadata(fp).ext)))
        );

        if (HEAVY_BATCH_ACTIONS.has(actionName) || isMediaConvert)
            return Math.max(1, Math.min(HEAVY_BATCH_CONCURRENCY, cpus));

        return Math.min(MAX_BATCH_CONCURRENCY, Math.max(1, cpus));
    }

    async _validateSingleInputSize(filePath, maxMb, maxBytes, cancellable) {
        if (cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Operation cancelled',
            });
        }
        const size = await getFileSizeAsync(filePath, cancellable);
        if (cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Operation cancelled',
            });
        }
        if (size < 0)
            throw new Error(`Cannot read file: ${extractFileMetadata(filePath).basename}`);
        if (size > maxBytes) {
            const name = extractFileMetadata(filePath).basename;
            throw new Error(`${name} exceeds the ${maxMb} MB safety limit.`);
        }
    }

    async _executeSingleInputItem({
        action,
        itemPath,
        allInputPaths,
        itemStageDir,
        profileDir,
        timeoutMs,
        suffix,
        preferDirect,
        availableTools,
        dirTakenCache,
        cancellable,
        helpers,
        maxExtractBytes = DEFAULT_MAX_EXTRACT_BYTES,
    }) {
        const {ensureDirectoryAsync, execCommand, listDirectory, mapWithConcurrency} = helpers;
        const itemMeta = extractFileMetadata(itemPath);
        const outputDir = itemMeta.dir || GLib.get_home_dir();
        const getTakenSet = async () => {
            if (!dirTakenCache.has(outputDir)) {
                const existing = await listDirectory(outputDir, cancellable).catch(() => []);
                dirTakenCache.set(outputDir, new Set(existing));
            }
            return dirTakenCache.get(outputDir);
        };

        if (action.action === 'extract-archive') {
            const inspectEnv = {LC_ALL: 'C'};

            // Stage 1: Locale-independent pre-flight listing, entry-type, and
            // uncompressed byte-size validation before touching disk.
            const inspectPlan = buildArchiveInspectCommand(itemPath, availableTools);
            if (inspectPlan.tool === 'unzip') {
                const listPlan = buildArchiveListCommand(itemPath, availableTools);
                const listRes = await execCommand(listPlan.argv, {
                    cancellable,
                    timeoutMs,
                    env: inspectEnv,
                });
                if (!listRes.ok || listRes.exitStatus !== 0)
                    throw new Error(sanitizeSubprocessError(listPlan.tool, listRes));

                const entries = listRes.stdout
                    .split(/\r?\n/)
                    .filter(line => line.length > 0);
                const validation = validateArchiveEntries(entries, {maxEntries: MAX_ARCHIVE_ENTRIES});
                if (!validation.ok)
                    throw new Error(validation.reason);
            }

            const inspectRes = await execCommand(inspectPlan.argv, {
                cancellable,
                timeoutMs,
                env: inspectEnv,
            });
            if (!inspectRes.ok || inspectRes.exitStatus !== 0)
                throw new Error(sanitizeSubprocessError(inspectPlan.tool, inspectRes));

            const inspection = validateArchiveInspection(inspectPlan.tool, inspectRes.stdout, {
                maxEntries: MAX_ARCHIVE_ENTRIES,
                maxExtractBytes,
            });
            if (!inspection.ok)
                throw new Error(inspection.reason);

            // Stage 2: Extract strictly into an isolated staging directory with
            // runtime size enforcement (prlimit --fsize + active directory monitor)
            // and guaranteed staging cleanup.
            const extractDir = joinPath(itemStageDir, 'extracted');
            await ensureDirectoryAsync(extractDir, cancellable, 0o700);

            try {
                const extractPlan = buildArchiveExtractCommand(
                    itemPath,
                    extractDir,
                    availableTools,
                    {maxExtractBytes}
                );

                const stage2Cancellable = new Gio.Cancellable();
                const monitorCancellable = new Gio.Cancellable();
                const sharedAsync = await loadSharedAsync();
                const disconnectHandler = helpers.disconnectCancellableHandler ??
                    sharedAsync.disconnectCancellableHandler;

                let parentCancelId = 0;
                let cancelledViaParentCallback = false;
                let runtimeLimitExceeded = false;
                let monitorTimerId = 0;
                let monitorPolling = false;
                let monitorStopped = false;

                if (cancellable) {
                    if (cancellable.is_cancelled()) {
                        stage2Cancellable.cancel();
                    } else {
                        parentCancelId = cancellable.connect(() => {
                            cancelledViaParentCallback = true;
                            try {
                                stage2Cancellable.cancel();
                            } catch {
                                // Already cancelled
                            }
                        });
                    }
                }

                monitorTimerId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    EXTRACT_MONITOR_INTERVAL_MS,
                    () => {
                        if (monitorStopped || stage2Cancellable.is_cancelled()) {
                            monitorTimerId = 0;
                            return GLib.SOURCE_REMOVE;
                        }
                        if (monitorPolling)
                            return GLib.SOURCE_CONTINUE;

                        monitorPolling = true;
                        measureExtractedBytesAsync(extractDir, maxExtractBytes, monitorCancellable)
                            .then(bytes => {
                                if (!monitorStopped && bytes > maxExtractBytes) {
                                    runtimeLimitExceeded = true;
                                    try {
                                        stage2Cancellable.cancel();
                                    } catch {
                                        // Already cancelled
                                    }
                                }
                            })
                            .catch(() => {})
                            .finally(() => {
                                monitorPolling = false;
                            });
                        return GLib.SOURCE_CONTINUE;
                    }
                );

                let extractRes;
                try {
                    extractRes = await execCommand(extractPlan.argv, {
                        cancellable: stage2Cancellable,
                        timeoutMs,
                        env: inspectEnv,
                    });
                } catch (err) {
                    if (runtimeLimitExceeded) {
                        throw new Error(
                            `Archive exceeds maximum extracted size limit (${formatExtractLimit(maxExtractBytes)}).`
                        );
                    }
                    throw err;
                } finally {
                    monitorStopped = true;
                    if (monitorTimerId) {
                        GLib.source_remove(monitorTimerId);
                        monitorTimerId = 0;
                    }
                    if (!monitorCancellable.is_cancelled()) {
                        try {
                            monitorCancellable.cancel();
                        } catch {
                            // Already cancelled
                        }
                    }
                    if (parentCancelId) {
                        const id = parentCancelId;
                        parentCancelId = 0;
                        disconnectHandler(cancellable, id, cancelledViaParentCallback);
                    }
                }

                if (runtimeLimitExceeded || isFileSizeLimitError(extractRes)) {
                    throw new Error(
                        `Archive exceeds maximum extracted size limit (${formatExtractLimit(maxExtractBytes)}).`
                    );
                }

                if (!extractRes.ok || extractRes.exitStatus !== 0)
                    throw new Error(sanitizeSubprocessError(extractPlan.tool, extractRes));

                // Audit extracted tree asynchronously without following symlinks
                const audit = await auditExtractedTreeAsync(extractDir, {
                    maxEntries: MAX_ARCHIVE_ENTRIES,
                    maxBytes: maxExtractBytes,
                    cancellable,
                });

                const takenSet = await getTakenSet();
                const targetDir = buildExtractOutputDir({
                    inputPath: itemPath,
                    outputDir,
                    existingNames: takenSet,
                });

                if (!isSafeOutputPath(targetDir, allInputPaths))
                    throw new Error('Refused unsafe extraction directory to protect original files.');

                for (const relDir of audit.dirs) {
                    const dstDir = joinPath(targetDir, relDir);
                    if (!isSafeOutputPath(dstDir, allInputPaths))
                        throw new Error('Refused unsafe extracted directory path.');
                }

                for (const fileEntry of audit.files) {
                    const dstPath = joinPath(targetDir, fileEntry.relPath);
                    if (!isSafeOutputPath(dstPath, allInputPaths))
                        throw new Error('Refused unsafe extracted file path.');
                }

                if (cancellable?.is_cancelled?.()) {
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Operation cancelled',
                    });
                }

                takenSet.add(extractFileMetadata(targetDir).basename);

                const moveDirectoryAsync = helpers.moveDirectoryAsync ?? moveDirectoryAtomicAsync;
                const setModeNoFollowAsync = helpers.setModeNoFollowAsync ?? sharedAsync.setModeNoFollowAsync;

                let movedAtomically = false;
                try {
                    await moveDirectoryAsync(extractDir, targetDir, cancellable);
                    movedAtomically = true;
                } catch (err) {
                    if (this._isCancelled(err, cancellable) || !isCrossFilesystemMoveError(err))
                        throw err;
                }

                if (movedAtomically) {
                    await setModeNoFollowAsync(targetDir, EXTRACTED_DIR_MODE, cancellable);
                } else {
                    await ensureDirectoryAsync(targetDir, cancellable);
                    await copyExtractedTreeParallelAsync({
                        extractDir,
                        targetDir,
                        audit,
                        ensureDirectoryAsync,
                        mapWithConcurrency,
                        cancellable,
                    });
                }

                return {
                    strategy: 'extract-archive',
                    targetDir,
                    outputPaths: [targetDir],
                    fileCount: audit.files.length,
                };
            } finally {
                await deletePathRecursiveAsync(extractDir).catch(() => {});
            }
        }

        const operationType = action.action === 'convert' ? 'convert' : 'same-format';
        const targetExt = action.targetExt ?? itemMeta.ext;
        const stagingOut = joinPath(
            itemStageDir,
            targetExt ? `output.${targetExt}` : 'output'
        );

        const plan = buildActionPlan({
            action,
            inputPaths: [itemPath],
            stagingDir: itemStageDir,
            profileDir,
            stagingOut,
            timeoutSec: Math.floor(timeoutMs / 1000),
            availableTools,
        });

        if (plan.strategy === 'pdf-split') {
            const res = await execCommand(plan.argv, {cancellable, timeoutMs});
            if (!res.ok || res.exitStatus !== 0)
                throw new Error(sanitizeSubprocessError(plan.tool, res));

            const stagedEntries = await listDirectoryWithSizesAsync(plan.stagingDir, cancellable);
            const pageEntries = stagedEntries
                .filter(entry => entry.name.toLowerCase().endsWith('.pdf'))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'}));

            if (pageEntries.length === 0)
                throw new Error(`No split page files were produced (${plan.tool}).`);

            for (const entry of pageEntries) {
                if (entry.size <= 0)
                    throw new Error(`Generated page file is empty (${entry.name}).`);
            }

            const takenSet = await getTakenSet();
            const targetDir = buildSplitOutputDir({
                inputPath: itemPath,
                outputDir,
                existingNames: takenSet,
            });

            if (!isSafeOutputPath(targetDir, allInputPaths))
                throw new Error('Refused unsafe output directory to protect original files.');

            const reservedPageNames = new Set();
            const pageCopyJobs = pageEntries.map(entry => {
                const stagedPagePath = joinPath(plan.stagingDir, entry.name);
                const finalPagePath = joinPath(targetDir, entry.name);
                if (reservedPageNames.has(entry.name) || !isSafeOutputPath(finalPagePath, allInputPaths))
                    throw new Error('Refused unsafe output path to protect original files.');
                reservedPageNames.add(entry.name);
                return {stagedPagePath, finalPagePath};
            });

            takenSet.add(extractFileMetadata(targetDir).basename);
            await ensureDirectoryAsync(targetDir, cancellable);

            const itemOutputs = await mapWithConcurrency(
                pageCopyJobs,
                COPY_CONCURRENCY,
                async (job, _idx, workerCancellable) => {
                    const srcFile = Gio.File.new_for_path(job.stagedPagePath);
                    const dstFile = Gio.File.new_for_path(job.finalPagePath);
                    await srcFile.copy_async(
                        dstFile,
                        Gio.FileCopyFlags.NONE,
                        GLib.PRIORITY_DEFAULT,
                        workerCancellable,
                        null
                    );
                    return job.finalPagePath;
                },
                {cancellable, failFast: true}
            );

            return {
                strategy: 'pdf-split',
                targetDir,
                outputPaths: itemOutputs,
            };
        }

        if (plan.strategy === 'render-pdf-images') {
            await ensureDirectoryAsync(plan.stagingDir, cancellable, 0o700);
            const res = await execCommand(plan.argv, {cancellable, timeoutMs});
            if (!res.ok || res.exitStatus !== 0)
                throw new Error(sanitizeSubprocessError(plan.tool, res));

            const expectedExt = `.${plan.targetExt}`;
            const stagedEntries = await listDirectoryWithSizesAsync(plan.stagingDir, cancellable);
            const pageEntries = stagedEntries
                .filter(entry => entry.name.toLowerCase().endsWith(expectedExt))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'}));

            if (pageEntries.length === 0)
                throw new Error(`No exported page images were produced (${plan.tool}).`);

            for (const entry of pageEntries) {
                if (entry.size <= 0)
                    throw new Error(`Generated page image is empty (${entry.name}).`);
            }

            const takenSet = await getTakenSet();
            const targetDir = buildPdfImagesOutputDir({
                inputPath: itemPath,
                outputDir,
                targetExt: plan.targetExt,
                existingNames: takenSet,
            });

            if (!isSafeOutputPath(targetDir, allInputPaths))
                throw new Error('Refused unsafe output directory to protect original files.');

            const reservedPageNames = new Set();
            const pageCopyJobs = pageEntries.map(entry => {
                const stagedPagePath = joinPath(plan.stagingDir, entry.name);
                const finalPagePath = joinPath(targetDir, entry.name);
                if (reservedPageNames.has(entry.name) || !isSafeOutputPath(finalPagePath, allInputPaths))
                    throw new Error('Refused unsafe output path to protect original files.');
                reservedPageNames.add(entry.name);
                return {stagedPagePath, finalPagePath};
            });

            takenSet.add(extractFileMetadata(targetDir).basename);
            await ensureDirectoryAsync(targetDir, cancellable);
            let itemOutputs;
            try {
                itemOutputs = await mapWithConcurrency(
                    pageCopyJobs,
                    COPY_CONCURRENCY,
                    async (job, _idx, workerCancellable) => {
                        const srcFile = Gio.File.new_for_path(job.stagedPagePath);
                        const dstFile = Gio.File.new_for_path(job.finalPagePath);
                        await srcFile.copy_async(
                            dstFile,
                            Gio.FileCopyFlags.NONE,
                            GLib.PRIORITY_DEFAULT,
                            workerCancellable,
                            null
                        );
                        return job.finalPagePath;
                    },
                    {cancellable, failFast: true}
                );
            } catch (err) {
                await deletePathRecursiveAsync(targetDir).catch(() => {});
                throw err;
            }

            return {
                strategy: 'render-pdf-images',
                targetDir,
                targetExt: plan.targetExt,
                outputPaths: itemOutputs,
            };
        }

        if (plan.stagedInputCopy) {
            const src = Gio.File.new_for_path(itemPath);
            const dst = Gio.File.new_for_path(plan.stagedInputCopy);
            await src.copy_async(
                dst,
                Gio.FileCopyFlags.OVERWRITE,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                null
            );
        }

        if (plan.strategy === 'gjs-cairo-pdf') {
            await renderImagesToPdfAsync(plan.inputPaths, plan.expectedOutput, cancellable);
        } else {
            const res = await execCommand(plan.argv, {cancellable, timeoutMs});
            if (!res.ok || res.exitStatus !== 0) {
                if (plan.tool === 'img2pdf')
                    await renderImagesToPdfAsync([itemPath], plan.expectedOutput, cancellable);
                else
                    throw new Error(sanitizeSubprocessError(plan.tool, res));
            }
        }

        const producedSize = await getFileSizeAsync(plan.expectedOutput, cancellable);
        if (producedSize <= 0)
            throw new Error(`Expected output was not produced or is empty (${plan.tool}).`);

        const takenSet = await getTakenSet();
        const finalPath = buildOutputPath({
            inputPath: itemPath,
            outputDir,
            operationType,
            targetExt,
            existingNames: takenSet,
            suffix,
            preferDirectConversionName: preferDirect,
        });

        if (!isSafeOutputPath(finalPath, allInputPaths))
            throw new Error('Refused unsafe output path to protect original files.');

        takenSet.add(extractFileMetadata(finalPath).basename);
        const stagedFile = Gio.File.new_for_path(plan.expectedOutput);
        const finalFile = Gio.File.new_for_path(finalPath);
        await stagedFile.copy_async(
            finalFile,
            Gio.FileCopyFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            null
        );

        return {
            strategy: plan.strategy,
            finalPath,
            outputPaths: [finalPath],
        };
    }

    /**
     * Validates that every input file exists and does not exceed `max-file-size-mb`.
     *
     * @param {string[]} inputPaths
     * @param {Gio.Cancellable} cancellable
     */
    async _validateInputSizes(inputPaths, cancellable) {
        const maxMb = this._settings.get_int('max-file-size-mb');
        const maxBytes = maxMb * BYTES_PER_MIB;
        const {mapWithConcurrency} = await loadSharedAsync();

        const sizes = await mapWithConcurrency(
            inputPaths,
            SIZE_VALIDATE_CONCURRENCY,
            (fp, _idx, workerCancellable) => getFileSizeAsync(fp, workerCancellable),
            {cancellable, failFast: true}
        );

        for (let i = 0; i < inputPaths.length; i++) {
            const fp = inputPaths[i];
            const size = sizes[i];
            if (size < 0)
                throw new Error(`Cannot read file: ${extractFileMetadata(fp).basename}`);
            if (size > maxBytes) {
                const name = extractFileMetadata(fp).basename;
                throw new Error(`${name} exceeds the ${maxMb} MB safety limit.`);
            }
        }
    }

    /**
     * Creates a unique temporary staging directory (mode 0700) asynchronously.
     *
     * @param {string} prefix
     * @param {Gio.Cancellable} cancellable
     * @returns {Promise<string>}
     */
    async _createTempDir(prefix, cancellable) {
        return createPrivateTempDir(prefix, cancellable);
    }

    /**
     * Removes temporary staging directories safely in the background.
     *
     * @param {string[]} dirs
     */
    async _cleanupTempDirs(dirs) {
        await cleanupTempDirs(dirs);
    }

    async _executeWorkflow({
        action,
        inputPaths,
        stagingDir,
        profileDir,
        timeoutMs,
        suffix,
        preferDirect,
        availableTools,
        cancellable,
        helpers,
        emitProgress,
    }) {
        const {ensureDirectoryAsync, execCommand, listDirectory} = helpers;
        const presets = {
            imageResizePreset: this._settings.get_string('image-resize-preset'),
            pdfCompressPreset: this._settings.get_string('pdf-compress-preset'),
            videoCompressPreset: this._settings.get_string('video-compress-preset'),
        };
        const workflowPlan = planWorkflowSteps(action, {filePaths: inputPaths, presets});
        if (!workflowPlan.ok || workflowPlan.steps.length === 0)
            throw new Error(workflowPlan.reason || 'Invalid workflow recipe.');

        await this._validateInputSizes(inputPaths, cancellable);
        await ensureDirectoryAsync(stagingDir, cancellable, 0o700);

        const totalSteps = workflowPlan.steps.length;
        const hasArchiveStep = workflowPlan.steps.some(s => s.actionType === 'archive');
        const sideEffectSteps = [];
        let currentPaths = [...inputPaths];
        let finalOperationType = 'same-format';
        let finalExt = extractFileMetadata(inputPaths[0]).ext;

        for (const step of workflowPlan.steps) {
            if (cancellable.is_cancelled()) {
                throw new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Operation cancelled',
                });
            }

            if (step.isSideEffect) {
                sideEffectSteps.push(step);
                continue;
            }

            emitProgress(
                `Step ${step.index + 1}/${totalSteps}: ${step.label}`,
                step.index / totalSteps
            );

            const stepDir = joinPath(stagingDir, `step-${step.index}`);
            await ensureDirectoryAsync(stepDir, cancellable, 0o700);

            if (step.actionType === 'archive') {
                const targetExt = step.action.targetExt || 'zip';
                const stagingOut = joinPath(stepDir, `output.${targetExt}`);
                const plan = buildActionPlan({
                    action: step.action,
                    inputPaths: currentPaths,
                    stagingDir: stepDir,
                    profileDir,
                    stagingOut,
                    timeoutSec: Math.floor(timeoutMs / 1000),
                    availableTools,
                });
                const res = await execCommand(plan.argv, {cancellable, timeoutMs});
                if (!res.ok || res.exitStatus !== 0)
                    throw new Error(sanitizeSubprocessError(plan.tool, res));
                const producedSize = await getFileSizeAsync(plan.expectedOutput, cancellable);
                if (producedSize <= 0)
                    throw new Error(`Step ${step.index + 1}/${totalSteps} produced an empty output (${plan.tool}).`);
                currentPaths = [plan.expectedOutput];
                finalOperationType = 'archive';
                finalExt = targetExt;
                continue;
            }

            const nextPaths = [];
            for (let fileIdx = 0; fileIdx < currentPaths.length; fileIdx++) {
                if (cancellable.is_cancelled()) {
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Operation cancelled',
                    });
                }

                const curPath = currentPaths[fileIdx];
                const curMeta = extractFileMetadata(curPath);
                const itemDir = currentPaths.length > 1
                    ? joinPath(stepDir, `item-${fileIdx}`)
                    : stepDir;
                if (itemDir !== stepDir)
                    await ensureDirectoryAsync(itemDir, cancellable, 0o700);

                const outExt = step.action.targetExt ?? curMeta.ext;
                const stagingOut = joinPath(itemDir, outExt ? `output.${outExt}` : 'output');
                const plan = buildActionPlan({
                    action: step.action,
                    inputPaths: [curPath],
                    stagingDir: itemDir,
                    profileDir,
                    stagingOut,
                    timeoutSec: Math.floor(timeoutMs / 1000),
                    availableTools,
                });

                if (plan.stagedInputCopy) {
                    const src = Gio.File.new_for_path(curPath);
                    const dst = Gio.File.new_for_path(plan.stagedInputCopy);
                    await src.copy_async(
                        dst,
                        Gio.FileCopyFlags.OVERWRITE,
                        GLib.PRIORITY_DEFAULT,
                        cancellable,
                        null
                    );
                }

                if (plan.strategy === 'gjs-cairo-pdf') {
                    await renderImagesToPdfAsync(plan.inputPaths, plan.expectedOutput, cancellable);
                } else {
                    const res = await execCommand(plan.argv, {cancellable, timeoutMs});
                    if (!res.ok || res.exitStatus !== 0) {
                        if (plan.tool === 'img2pdf')
                            await renderImagesToPdfAsync([curPath], plan.expectedOutput, cancellable);
                        else
                            throw new Error(sanitizeSubprocessError(plan.tool, res));
                    }
                }

                const producedSize = await getFileSizeAsync(plan.expectedOutput, cancellable);
                if (producedSize <= 0)
                    throw new Error(`Step ${step.index + 1}/${totalSteps} produced an empty output (${plan.tool}).`);

                nextPaths.push(plan.expectedOutput);
                finalExt = outExt;
            }

            currentPaths = nextPaths;
            if (step.action.operationType === 'convert')
                finalOperationType = 'convert';
            else if (!hasArchiveStep)
                finalOperationType = 'same-format';
        }

        // Copy final staged artifact(s) to non-destructive path(s) beside the original input(s)
        const dirTakenCache = new Map();
        const getTakenSet = async dir => {
            if (!dirTakenCache.has(dir)) {
                const existing = await listDirectory(dir, cancellable).catch(() => []);
                dirTakenCache.set(dir, new Set(existing));
            }
            return dirTakenCache.get(dir);
        };

        const outputPaths = [];
        const didTransform = currentPaths.length > 0 && currentPaths.some((p, idx) => p !== inputPaths[idx]);
        if (didTransform) {
            for (let i = 0; i < currentPaths.length; i++) {
                const stagedPath = currentPaths[i];
                const sourceInput = inputPaths[i] ?? inputPaths[0];
                const sourceMeta = extractFileMetadata(sourceInput);
                const outputDir = sourceMeta.dir || GLib.get_home_dir();
                const takenSet = await getTakenSet(outputDir);
                const stagedExt = extractFileMetadata(stagedPath).ext || finalExt;

                const finalPath = buildOutputPath({
                    inputPath: sourceInput,
                    outputDir,
                    operationType: finalOperationType,
                    targetExt: stagedExt,
                    existingNames: takenSet,
                    suffix,
                    preferDirectConversionName: preferDirect,
                });

                if (!isSafeOutputPath(finalPath, inputPaths))
                    throw new Error('Refused unsafe output path to protect original files.');

                const stagedFile = Gio.File.new_for_path(stagedPath);
                const finalFile = Gio.File.new_for_path(finalPath);
                await stagedFile.copy_async(
                    finalFile,
                    Gio.FileCopyFlags.NONE,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    null
                );
                takenSet.add(extractFileMetadata(finalPath).basename);
                outputPaths.push(finalPath);
            }
        } else {
            outputPaths.push(...inputPaths);
        }

        // Execute terminal side-effect steps on final output paths
        let stagedToShelfCount = 0;
        let copiedPath = false;
        for (const step of sideEffectSteps) {
            if (cancellable.is_cancelled())
                break;
            emitProgress(
                `Step ${step.index + 1}/${totalSteps}: ${step.label}`,
                step.index / totalSteps
            );
            if (step.stepId === 'copy-path' && this._onCopyOutputPaths) {
                try {
                    copiedPath = Boolean(await this._onCopyOutputPaths(outputPaths));
                } catch {
                    copiedPath = false;
                }
            } else if (step.stepId === 'send-to-shelf' && this._onStageToShelf) {
                for (const outPath of outputPaths.slice(0, 8)) {
                    if (cancellable.is_cancelled())
                        break;
                    try {
                        const uri = GLib.filename_to_uri(outPath, null);
                        if (!uri)
                            continue;
                        await this._onStageToShelf(uri, cancellable);
                        stagedToShelfCount += 1;
                    } catch {
                        // Best-effort synergy
                    }
                }
            }
        }

        const recipeName = action.label || 'Recipe';
        const finalSummary = outputPaths.length === 1
            ? extractFileMetadata(outputPaths[0]).basename
            : `${outputPaths.length} files`;
        emitProgress(`${recipeName} complete`, 1, 'done');
        return {
            ok: true,
            outputPaths,
            succeeded: outputPaths.length,
            failed: 0,
            errors: [],
            ...(stagedToShelfCount > 0 ? {stagedToShelfCount} : {}),
            ...(copiedPath ? {copiedPath: true} : {}),
            message: `Completed "${recipeName}" → ${finalSummary}`,
        };
    }

    /**
     * Executes a radial menu action safely on the selected file paths.
     *
     * @param {object} action Action descriptor from `buildMenuSlices`.
     * @param {string[]} inputPaths Absolute paths to input files.
     * @param {object} [options]
     * @param {Gio.Cancellable|null} [options.cancellable=null] Optional external cancellable.
     * @returns {Promise<{ok: boolean, message: string, outputPaths?: string[], checksum?: string, succeeded?: number, failed?: number, errors?: Array<{inputPath: string, basename: string, message: string}>, partial?: boolean}>}
     */
    async executeAction(action, inputPaths, options = {}) {
        const result = await this._executeActionInternal(action, inputPaths, options);
        return this._stageOutputsToShelf(result, options, options?.cancellable ?? null);
    }

    async _executeActionInternal(action, inputPaths, options = {}) {
        if (!action || !Array.isArray(inputPaths) || inputPaths.length === 0)
            throw new Error('No files selected.');

        const externalCancellable = options?.cancellable ?? null;
        const ownsCancellable = !externalCancellable;
        const cancellable = externalCancellable ?? this._tracker.createCancellable();
        const token = ++this._operationToken;
        this._activeCancellable = cancellable;
        const tempDirs = [];
        const activityId = `nomon-file-${token}`;
        const activityMeta = this._describeActivityStart(action, inputPaths.length);
        const shouldReportActivity = (
            inputPaths.length > 1 ||
            action.action === 'workflow' ||
            action.action === 'archive' ||
            action.action === 'merge-pdf' ||
            action.action === 'compress-video'
        );
        let activityEmitted = false;
        let activityCompleted = false;
        const emitProgress = (label, progress = null, status = 'active') => {
            if (!shouldReportActivity || !this._onActivityProgress)
                return;
            activityEmitted = true;
            this._emitActivity({
                id: activityId,
                label,
                iconName: status === 'done' ? 'object-select-symbolic' : activityMeta.iconName,
                progress,
                status,
                ttlMs: status === 'done' ? 1400 : 45000,
            });
        };
        try {
            const sharedAsync = await loadSharedAsync();
            const {
                ensureDirectoryAsync,
                listDirectory,
                mapWithConcurrency,
                setModeNoFollowAsync,
            } = sharedAsync;
            const execCommand = this._execCommandOverride ?? sharedAsync.execCommand;
            const timeoutMs = Math.max(10, this._settings.get_int('command-timeout-seconds')) * 1000;
            const suffix = this._settings.get_string('output-suffix');
            const preferDirect = this._settings.get_boolean('prefer-direct-conversion-name');
            const availableTools = await this._toolDetector.detectAsync();

            if (action.action === 'sha256') {
                await this._validateInputSizes(inputPaths, cancellable);
                const lines = await mapWithConcurrency(
                    inputPaths,
                    SHA256_CONCURRENCY,
                    async (fp, _idx, workerCancellable) => {
                        const digest = await computeSha256Async(fp, workerCancellable);
                        return inputPaths.length === 1
                            ? digest
                            : `${digest}  ${extractFileMetadata(fp).basename}`;
                    },
                    {cancellable, failFast: true}
                );
                const checksum = lines.join('\n');
                return {
                    ok: true,
                    checksum,
                    succeeded: inputPaths.length,
                    failed: 0,
                    errors: [],
                    message: inputPaths.length === 1
                        ? `SHA-256 copied (${checksum.slice(0, 12)}…)`
                        : `Copied SHA-256 for ${inputPaths.length} files`,
                };
            }

            const isMultiOp = action.action === 'archive' || action.action === 'merge-pdf';
            const stagingDir = await this._createTempDir('nomon-file', cancellable);
            tempDirs.push(stagingDir);

            let profileDir = '';
            const needsProfile = (
                (action.action === 'convert' && (
                    action.tool === 'libreoffice' ||
                    (hasLibreOffice(availableTools) &&
                        inputPaths.some(fp => DOCUMENT_EXTS.has(extractFileMetadata(fp).ext)))
                )) ||
                (action.action === 'workflow' &&
                    Array.isArray(action.steps) &&
                    action.steps.includes('convert-pdf') &&
                    hasLibreOffice(availableTools) &&
                    inputPaths.some(fp => DOCUMENT_EXTS.has(extractFileMetadata(fp).ext)))
            );
            if (needsProfile) {
                profileDir = await this._createTempDir('nomon-lo', cancellable);
                tempDirs.push(profileDir);
            }

            if (action.action === 'workflow') {
                const helpers = {
                    ensureDirectoryAsync,
                    execCommand,
                    listDirectory,
                    mapWithConcurrency,
                    setModeNoFollowAsync,
                };
                const wfResult = await this._executeWorkflow({
                    action,
                    inputPaths,
                    stagingDir,
                    profileDir,
                    timeoutMs,
                    suffix,
                    preferDirect,
                    availableTools,
                    cancellable,
                    helpers,
                    emitProgress,
                });
                activityCompleted = true;
                return wfResult;
            }

            if (!isMultiOp) {
                const helpers = {
                    ensureDirectoryAsync,
                    execCommand,
                    listDirectory,
                    mapWithConcurrency,
                    setModeNoFollowAsync,
                };
                const dirTakenCache = new Map();
                const maxExtractBytes = Number.isFinite(options?.maxExtractBytes) && options.maxExtractBytes > 0
                    ? options.maxExtractBytes
                    : DEFAULT_MAX_EXTRACT_BYTES;

                if (action.action === 'rotate-image' && inputPaths.length > 1) {
                    await this._validateInputSizes(inputPaths, cancellable);

                    const uniqueOutputDirs = [];
                    const seenOutputDirs = new Set();
                    for (const itemPath of inputPaths) {
                        const outputDir = extractFileMetadata(itemPath).dir || GLib.get_home_dir();
                        if (!seenOutputDirs.has(outputDir)) {
                            seenOutputDirs.add(outputDir);
                            uniqueOutputDirs.push(outputDir);
                        }
                    }

                    const dirListings = await mapWithConcurrency(
                        uniqueOutputDirs,
                        COPY_CONCURRENCY,
                        (outputDir, _idx, workerCancellable) =>
                            listDirectory(outputDir, workerCancellable).catch(err => {
                                if (this._isCancelled(err, workerCancellable))
                                    throw err;
                                return [];
                            }),
                        {cancellable, failFast: true}
                    );
                    for (let i = 0; i < uniqueOutputDirs.length; i++)
                        dirTakenCache.set(uniqueOutputDirs[i], new Set(dirListings[i]));

                    const rotationConcurrency = Math.min(4, Math.max(2, GLib.get_num_processors()));
                    let rotatedDone = 0;
                    emitProgress(`${activityMeta.verb} 0/${inputPaths.length}`, 0);
                    const stagedItems = await mapWithConcurrency(
                        inputPaths,
                        rotationConcurrency,
                        async (itemPath, index, workerCancellable) => {
                            const itemMeta = extractFileMetadata(itemPath);
                            const outputDir = itemMeta.dir || GLib.get_home_dir();
                            const targetExt = action.targetExt ?? itemMeta.ext;
                            const itemStageDir = joinPath(stagingDir, `item-${index}`);
                            await ensureDirectoryAsync(itemStageDir, workerCancellable, 0o700);

                            const stagingOut = joinPath(
                                itemStageDir,
                                targetExt ? `output.${targetExt}` : 'output'
                            );
                            const plan = buildActionPlan({
                                action,
                                inputPaths: [itemPath],
                                stagingDir: itemStageDir,
                                profileDir,
                                stagingOut,
                                timeoutSec: Math.floor(timeoutMs / 1000),
                                availableTools,
                            });

                            if (plan.stagedInputCopy) {
                                const src = Gio.File.new_for_path(itemPath);
                                const dst = Gio.File.new_for_path(plan.stagedInputCopy);
                                await src.copy_async(
                                    dst,
                                    Gio.FileCopyFlags.OVERWRITE,
                                    GLib.PRIORITY_DEFAULT,
                                    workerCancellable,
                                    null
                                );
                            }

                            const res = await execCommand(plan.argv, {
                                cancellable: workerCancellable,
                                timeoutMs,
                            });
                            if (!res.ok || res.exitStatus !== 0)
                                throw new Error(sanitizeSubprocessError(plan.tool, res));

                            const producedSize = await getFileSizeAsync(plan.expectedOutput, workerCancellable);
                            if (workerCancellable.is_cancelled()) {
                                throw new Gio.IOErrorEnum({
                                    code: Gio.IOErrorEnum.CANCELLED,
                                    message: 'Operation cancelled',
                                });
                            }
                            if (producedSize <= 0)
                                throw new Error(`Expected output was not produced or is empty (${plan.tool}).`);

                            rotatedDone += 1;
                            emitProgress(
                                `${activityMeta.verb} ${rotatedDone}/${inputPaths.length}`,
                                rotatedDone / inputPaths.length
                            );

                            return {
                                itemPath,
                                outputDir,
                                targetExt,
                                expectedOutput: plan.expectedOutput,
                            };
                        },
                        {cancellable, failFast: true}
                    );

                    const copyJobs = stagedItems.map(item => {
                        let takenSet = dirTakenCache.get(item.outputDir);
                        if (!takenSet) {
                            takenSet = new Set();
                            dirTakenCache.set(item.outputDir, takenSet);
                        }
                        const finalPath = buildOutputPath({
                            inputPath: item.itemPath,
                            outputDir: item.outputDir,
                            operationType: 'same-format',
                            targetExt: item.targetExt,
                            existingNames: takenSet,
                            suffix,
                            preferDirectConversionName: preferDirect,
                        });
                        if (!isSafeOutputPath(finalPath, inputPaths))
                            throw new Error('Refused unsafe output path to protect original files.');
                        takenSet.add(extractFileMetadata(finalPath).basename);
                        return {
                            stagedPath: item.expectedOutput,
                            finalPath,
                        };
                    });

                    const outputPaths = await mapWithConcurrency(
                        copyJobs,
                        COPY_CONCURRENCY,
                        async (job, _idx, workerCancellable) => {
                            const stagedFile = Gio.File.new_for_path(job.stagedPath);
                            const finalFile = Gio.File.new_for_path(job.finalPath);
                            await stagedFile.copy_async(
                                finalFile,
                                Gio.FileCopyFlags.NONE,
                                GLib.PRIORITY_DEFAULT,
                                workerCancellable,
                                null
                            );
                            return job.finalPath;
                        },
                        {cancellable, failFast: true}
                    );

                    emitProgress(activityMeta.doneLabel, 1, 'done');
                    activityCompleted = true;
                    return {
                        ok: true,
                        outputPaths,
                        succeeded: outputPaths.length,
                        failed: 0,
                        errors: [],
                        message: `Saved ${outputPaths.length} rotated images`,
                    };
                }

                if (inputPaths.length === 1) {
                    if (shouldReportActivity)
                        emitProgress(activityMeta.startLabel, null);
                    await this._validateInputSizes(inputPaths, cancellable);
                    const singleRes = await this._executeSingleInputItem({
                        action,
                        itemPath: inputPaths[0],
                        allInputPaths: inputPaths,
                        itemStageDir: stagingDir,
                        profileDir,
                        timeoutMs,
                        suffix,
                        preferDirect,
                        availableTools,
                        dirTakenCache,
                        cancellable,
                        helpers,
                        maxExtractBytes,
                    });

                    if (singleRes.strategy === 'extract-archive') {
                        const dirName = extractFileMetadata(singleRes.targetDir).basename;
                        const fileWord = singleRes.fileCount === 1 ? 'file' : 'files';
                        return {
                            ok: true,
                            outputPaths: singleRes.outputPaths,
                            succeeded: 1,
                            failed: 0,
                            errors: [],
                            message: `Extracted ${singleRes.fileCount} ${fileWord} to ${dirName}`,
                        };
                    }

                    if (singleRes.strategy === 'pdf-split') {
                        const dirName = extractFileMetadata(singleRes.targetDir).basename;
                        const pageWord = singleRes.outputPaths.length === 1 ? 'page' : 'pages';
                        return {
                            ok: true,
                            outputPaths: singleRes.outputPaths,
                            succeeded: 1,
                            failed: 0,
                            errors: [],
                            message: `Split into ${singleRes.outputPaths.length} ${pageWord} in ${dirName}`,
                        };
                    }

                    if (singleRes.strategy === 'render-pdf-images') {
                        const dirName = extractFileMetadata(singleRes.targetDir).basename;
                        const pageWord = singleRes.outputPaths.length === 1 ? 'page' : 'pages';
                        const fmtLabel = String(singleRes.targetExt || action.targetExt || 'png').toUpperCase();
                        return {
                            ok: true,
                            outputPaths: singleRes.outputPaths,
                            targetDir: singleRes.targetDir,
                            succeeded: 1,
                            failed: 0,
                            errors: [],
                            message: `Exported ${singleRes.outputPaths.length} ${fmtLabel} ${pageWord} to ${dirName}`,
                        };
                    }

                    const finalName = extractFileMetadata(singleRes.finalPath).basename;
                    if (shouldReportActivity) {
                        emitProgress(activityMeta.doneLabel, 1, 'done');
                        activityCompleted = true;
                    }
                    return {
                        ok: true,
                        outputPaths: singleRes.outputPaths,
                        succeeded: 1,
                        failed: 0,
                        errors: [],
                        message: `Saved ${finalName}`,
                    };
                }

                // Batch-process all selected files for single-input operations
                const maxMb = this._settings.get_int('max-file-size-mb');
                const maxBytes = maxMb * BYTES_PER_MIB;
                const onProgress = typeof options?.onProgress === 'function' ? options.onProgress : null;
                const batchConcurrency = this._resolveBatchConcurrency(action, inputPaths, needsProfile);

                // Preload unique output directories once so parallel workers can
                // reserve collision-safe output names synchronously without races.
                const uniqueOutputDirs = [];
                const seenOutputDirs = new Set();
                for (const itemPath of inputPaths) {
                    const outputDir = extractFileMetadata(itemPath).dir || GLib.get_home_dir();
                    if (!seenOutputDirs.has(outputDir)) {
                        seenOutputDirs.add(outputDir);
                        uniqueOutputDirs.push(outputDir);
                    }
                }

                const dirListings = await mapWithConcurrency(
                    uniqueOutputDirs,
                    COPY_CONCURRENCY,
                    (outputDir, _idx, workerCancellable) =>
                        listDirectory(outputDir, workerCancellable).catch(err => {
                            if (this._isCancelled(err, workerCancellable))
                                throw err;
                            return [];
                        }),
                    {cancellable, failFast: true}
                );
                for (let i = 0; i < uniqueOutputDirs.length; i++)
                    dirTakenCache.set(uniqueOutputDirs[i], new Set(dirListings[i]));

                let completed = 0;
                let completedSucceeded = 0;
                let completedFailed = 0;
                emitProgress(`${activityMeta.verb} 0/${inputPaths.length}`, 0);

                const reportItemDone = ok => {
                    completed += 1;
                    if (ok)
                        completedSucceeded += 1;
                    else
                        completedFailed += 1;
                    emitProgress(
                        `${activityMeta.verb} ${completed}/${inputPaths.length}`,
                        completed / inputPaths.length
                    );
                    if (onProgress) {
                        try {
                            onProgress({
                                completed,
                                total: inputPaths.length,
                                succeeded: completedSucceeded,
                                failed: completedFailed,
                            });
                        } catch {
                            // Ignore caller progress callback errors
                        }
                    }
                };

                const itemResults = await mapWithConcurrency(
                    inputPaths,
                    batchConcurrency,
                    async (itemPath, index, workerCancellable) => {
                        if (workerCancellable.is_cancelled()) {
                            throw new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.CANCELLED,
                                message: 'Operation cancelled',
                            });
                        }

                        const itemMeta = extractFileMetadata(itemPath);
                        const itemStageDir = joinPath(stagingDir, `item-${index}`);
                        let stageDirCreated = false;
                        try {
                            await this._validateSingleInputSize(itemPath, maxMb, maxBytes, workerCancellable);
                            await ensureDirectoryAsync(itemStageDir, workerCancellable, 0o700);
                            stageDirCreated = true;

                            const itemRes = await this._executeSingleInputItem({
                                action,
                                itemPath,
                                allInputPaths: inputPaths,
                                itemStageDir,
                                profileDir,
                                timeoutMs,
                                suffix,
                                preferDirect,
                                availableTools,
                                dirTakenCache,
                                cancellable: workerCancellable,
                                helpers,
                                maxExtractBytes,
                            });
                            reportItemDone(true);
                            return {
                                ok: true,
                                outputPaths: itemRes.outputPaths,
                            };
                        } catch (err) {
                            if (this._isCancelled(err, workerCancellable) || this._isCancelled(err, cancellable))
                                throw err;
                            reportItemDone(false);
                            return {
                                ok: false,
                                error: {
                                    inputPath: itemPath,
                                    basename: itemMeta.basename,
                                    message: sanitizeUserErrorMessage(err),
                                },
                            };
                        } finally {
                            if (stageDirCreated)
                                await deletePathRecursiveAsync(itemStageDir).catch(() => {});
                        }
                    },
                    {cancellable, failFast: true}
                );

                const outputPaths = [];
                const errors = [];
                let succeeded = 0;
                let failed = 0;
                for (const entry of itemResults) {
                    if (entry.ok) {
                        outputPaths.push(...entry.outputPaths);
                        succeeded++;
                    } else {
                        failed++;
                        errors.push(entry.error);
                    }
                }

                if (succeeded === 0) {
                    if (errors.length === 1)
                        throw new Error(errors[0].message);
                    throw new Error(
                        `Failed to process all ${failed} files (${errors[0].basename}: ${errors[0].message})`
                    );
                }

                let message;
                if (failed === 0) {
                    if (action.action === 'rotate-image')
                        message = `Saved ${outputPaths.length} rotated images`;
                    else if (action.action === 'split-pdf')
                        message = `Split ${succeeded} PDFs into ${outputPaths.length} pages`;
                    else if (action.action === 'render-pdf-images')
                        message = `Exported ${outputPaths.length} pages from ${succeeded} PDFs`;
                    else if (action.action === 'extract-archive')
                        message = `Extracted ${outputPaths.length} archives`;
                    else
                        message = `Saved ${outputPaths.length} files`;
                } else {
                    message = `Processed ${succeeded} of ${inputPaths.length} files (${failed} failed: ${errors[0].basename})`;
                }

                emitProgress(
                    failed === 0 ? activityMeta.doneLabel : `Done (${succeeded}/${inputPaths.length})`,
                    1,
                    'done'
                );
                activityCompleted = true;
                return {
                    ok: true,
                    partial: failed > 0,
                    outputPaths,
                    succeeded,
                    failed,
                    errors,
                    message,
                };
            }

            await this._validateInputSizes(inputPaths, cancellable);
            emitProgress(
                action.action === 'archive'
                    ? `Archiving ${inputPaths.length} ${inputPaths.length === 1 ? 'file' : 'files'}`
                    : `Merging ${inputPaths.length} ${inputPaths.length === 1 ? 'file' : 'files'}`,
                null
            );

            const firstMeta = extractFileMetadata(inputPaths[0]);
            const operationType = action.action === 'archive' ? 'archive' : 'merge';
            const targetExt = action.targetExt ?? firstMeta.ext;
            const stagingOut = joinPath(
                stagingDir,
                targetExt ? `output.${targetExt}` : 'output'
            );

            const plan = buildActionPlan({
                action,
                inputPaths,
                stagingDir,
                profileDir,
                stagingOut,
                timeoutSec: Math.floor(timeoutMs / 1000),
                availableTools,
            });

            if (plan.strategy === 'gjs-cairo-pdf') {
                await renderImagesToPdfAsync(plan.inputPaths, plan.expectedOutput, cancellable);
            } else if (plan.strategy === 'mixed-merge-pdf') {
                const conversionConcurrency = Math.min(4, Math.max(2, GLib.get_num_processors()));
                await mapWithConcurrency(
                    plan.imageConversions,
                    conversionConcurrency,
                    async (step, _idx, workerCancellable) => {
                        if (step.plan.strategy === 'gjs-cairo-pdf') {
                            await renderImagesToPdfAsync(step.plan.inputPaths, step.outputPath, workerCancellable);
                        } else {
                            const convRes = await execCommand(step.plan.argv, {
                                cancellable: workerCancellable,
                                timeoutMs,
                            });
                            if (!convRes.ok || convRes.exitStatus !== 0)
                                await renderImagesToPdfAsync([step.inputPath], step.outputPath, workerCancellable);
                        }
                        const partSize = await getFileSizeAsync(step.outputPath, workerCancellable);
                        if (partSize <= 0)
                            throw new Error(`Failed to convert image to PDF before merging (${extractFileMetadata(step.inputPath).basename}).`);
                    },
                    {cancellable, failFast: true}
                );
                const res = await execCommand(plan.argv, {cancellable, timeoutMs});
                if (!res.ok || res.exitStatus !== 0)
                    throw new Error(sanitizeSubprocessError(plan.tool, res));
            } else {
                const res = await execCommand(plan.argv, {cancellable, timeoutMs});
                if (!res.ok || res.exitStatus !== 0) {
                    if (plan.tool === 'img2pdf')
                        await renderImagesToPdfAsync(inputPaths, plan.expectedOutput, cancellable);
                    else
                        throw new Error(sanitizeSubprocessError(plan.tool, res));
                }
            }

            const producedSize = await getFileSizeAsync(plan.expectedOutput, cancellable);
            if (producedSize <= 0)
                throw new Error(`Expected output was not produced or is empty (${plan.tool}).`);

            const outputDir = firstMeta.dir || GLib.get_home_dir();
            const existingNames = await listDirectory(outputDir, cancellable).catch(() => []);
            const finalPath = buildOutputPath({
                inputPath: inputPaths[0],
                outputDir,
                operationType,
                targetExt,
                existingNames,
                suffix,
                preferDirectConversionName: preferDirect,
            });

            if (!isSafeOutputPath(finalPath, inputPaths))
                throw new Error('Refused unsafe output path to protect original files.');

            const stagedFile = Gio.File.new_for_path(plan.expectedOutput);
            const finalFile = Gio.File.new_for_path(finalPath);
            await stagedFile.copy_async(
                finalFile,
                Gio.FileCopyFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                null
            );

            const finalName = extractFileMetadata(finalPath).basename;
            emitProgress(activityMeta.doneLabel, 1, 'done');
            activityCompleted = true;
            return {
                ok: true,
                outputPaths: [finalPath],
                succeeded: 1,
                failed: 0,
                errors: [],
                message: `Saved ${finalName}`,
            };
        } finally {
            if (activityEmitted && !activityCompleted)
                this._clearActivity(activityId);
            if (this._operationToken === token)
                this._activeCancellable = null;
            if (ownsCancellable)
                this._tracker?.releaseCancellable?.(cancellable);
            if (tempDirs.length > 0)
                await this._cleanupTempDirs(tempDirs);
        }
    }
}
