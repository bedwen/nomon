/**
 * extensions/file/logic/uriParser.js
 *
 * Pure clipboard URI list parsing and local path metadata extraction.
 * Supports `text/uri-list` and `x-special/gnome-copied-files` formats.
 * Zero GI/Shell dependencies.
 */

const COMPOUND_EXTENSIONS = new Set([
    'tar.gz',
    'tar.bz2',
    'tar.xz',
    'tar.zst',
]);

/**
 * Safely percent-decodes a URI path segment, returning null on malformed escapes
 * or embedded NUL bytes.
 *
 * @param {string} rawPath
 * @returns {string|null}
 */
function safeDecodeUriPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath)
        return null;

    let decoded;
    try {
        decoded = decodeURIComponent(rawPath);
    } catch {
        return null;
    }

    if (decoded.includes('\0'))
        return null;

    return decoded;
}

/**
 * Returns true if the path contains any `..` parent-directory traversal segment.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function hasParentTraversalSegment(filePath) {
    return filePath.split('/').includes('..');
}

/**
 * Converts a single `file://` URI into a normalized local absolute path.
 * Rejects non-file schemes, remote hostnames (accepts empty or `localhost`),
 * embedded NUL bytes, and `..` traversal segments.
 *
 * @param {string} entry
 * @returns {string|null}
 */
export function fileUriToPath(entry) {
    if (typeof entry !== 'string')
        return null;

    const trimmed = entry.replace(/\0+$/, '').trim();
    if (!trimmed || trimmed.startsWith('#'))
        return null;

    let rawPath = null;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('file:///')) {
        rawPath = trimmed.slice('file://'.length);
    } else if (lower.startsWith('file://localhost/')) {
        rawPath = trimmed.slice('file://localhost'.length);
    } else if (trimmed.startsWith('/')) {
        // Direct absolute path fallback (used only when no scheme is present)
        if (trimmed.includes('\0') || hasParentTraversalSegment(trimmed))
            return null;
        return normalizeTrailingSlash(trimmed);
    } else {
        return null;
    }

    // Strip optional fragment or query component if present
    const qIdx = rawPath.indexOf('?');
    if (qIdx !== -1)
        rawPath = rawPath.slice(0, qIdx);
    const hIdx = rawPath.indexOf('#');
    if (hIdx !== -1)
        rawPath = rawPath.slice(0, hIdx);

    const decoded = safeDecodeUriPath(rawPath);
    if (!decoded || !decoded.startsWith('/') || hasParentTraversalSegment(decoded))
        return null;

    return normalizeTrailingSlash(decoded);
}

/**
 * Strips trailing slashes from a path while preserving root `/`.
 *
 * @param {string} filePath
 * @returns {string}
 */
function normalizeTrailingSlash(filePath) {
    if (filePath.length > 1)
        return filePath.replace(/\/+$/, '') || '/';
    return filePath;
}

/**
 * Parses clipboard content in `text/uri-list` or `x-special/gnome-copied-files`
 * format into deduplicated local filesystem paths.
 *
 * @param {string|null|undefined} raw
 * @returns {string[]}
 */
export function parseUriList(raw) {
    if (typeof raw !== 'string')
        return [];

    const cleaned = raw.replace(/\0+$/, '');
    if (!cleaned.trim())
        return [];

    const lines = cleaned.split(/\r?\n/);
    const seen = new Set();
    const paths = [];
    let sawContentLine = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#'))
            continue;

        // First non-empty line of `x-special/gnome-copied-files` is "copy" or "cut"
        if (!sawContentLine) {
            sawContentLine = true;
            if (line === 'copy' || line === 'cut')
                continue;
        }

        const path = fileUriToPath(line);
        if (!path || seen.has(path))
            continue;

        seen.add(path);
        paths.push(path);
    }

    return paths;
}

/**
 * Converts an array of raw URIs (such as from D-Bus `as`) into deduplicated
 * normalized local paths.
 *
 * @param {string[]} uris
 * @returns {string[]}
 */
export function parseUriArray(uris) {
    if (!Array.isArray(uris))
        return [];

    const seen = new Set();
    const paths = [];
    for (const entry of uris) {
        const path = fileUriToPath(entry);
        if (!path || seen.has(path))
            continue;
        seen.add(path);
        paths.push(path);
    }
    return paths;
}

/**
 * Collects raw URI/path strings from a GNOME Shell DnD source or actor object
 * (such as Nautilus / Files drag payloads or Gio.File wrappers).
 *
 * @param {any} candidate
 * @param {Set<any>} visited
 * @param {string[]} out
 * @param {number} depth
 */
function collectRawUris(candidate, visited, out, depth = 0) {
    if (candidate === null || candidate === undefined || depth > 3)
        return;

    if (typeof candidate === 'string') {
        for (const line of candidate.replace(/\0+$/, '').split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed && trimmed !== 'copy' && trimmed !== 'cut' && !trimmed.startsWith('#'))
                out.push(trimmed);
        }
        return;
    }

    if (typeof candidate !== 'object')
        return;
    if (visited.has(candidate))
        return;
    visited.add(candidate);

    if (Array.isArray(candidate)) {
        for (const item of candidate)
            collectRawUris(item, visited, out, depth + 1);
        return;
    }

    try {
        if (typeof candidate.get_uri === 'function')
            collectRawUris(candidate.get_uri(), visited, out, depth + 1);
        else if (typeof candidate.getUri === 'function')
            collectRawUris(candidate.getUri(), visited, out, depth + 1);
        else if (typeof candidate.get_path === 'function')
            collectRawUris(candidate.get_path(), visited, out, depth + 1);
        else if (typeof candidate.getPath === 'function')
            collectRawUris(candidate.getPath(), visited, out, depth + 1);

        if (typeof candidate.get_uris === 'function')
            collectRawUris(candidate.get_uris(), visited, out, depth + 1);
        else if (typeof candidate.getUris === 'function')
            collectRawUris(candidate.getUris(), visited, out, depth + 1);
    } catch {
        // Ignore host object getter failures
    }

    for (const key of ['uris', 'uri', 'files', 'file', 'path', 'paths', '_delegate']) {
        if (key in candidate)
            collectRawUris(candidate[key], visited, out, depth + 1);
    }
}

/**
 * Extracts deduplicated local file paths from GNOME Shell DnD `source` / `actor`
 * payloads. Returns an empty array if no valid local file URIs are present.
 *
 * @param {any} source
 * @param {any} [actor=null]
 * @returns {string[]}
 */
export function extractUrisFromDropSource(source, actor = null) {
    const raw = [];
    const visited = new Set();
    collectRawUris(source, visited, raw, 0);
    if (raw.length === 0 && actor)
        collectRawUris(actor, visited, raw, 0);
    return parseUriArray(raw);
}

/**
 * Extracts directory, basename, stem, and lowercase extension (without dot)
 * from a POSIX path. Correctly preserves dotfiles (e.g. `.gitignore` has no ext)
 * and recognizes common compound archive extensions (`tar.zst`, `tar.gz`, etc.).
 *
 * @param {string} filePath
 * @returns {{path: string, dir: string, basename: string, stem: string, ext: string}}
 */
export function extractFileMetadata(filePath) {
    if (typeof filePath !== 'string' || !filePath)
        return {path: '', dir: '', basename: '', stem: '', ext: ''};

    const normalized = normalizeTrailingSlash(filePath);
    const lastSlash = normalized.lastIndexOf('/');
    const dir = lastSlash === -1 ? '' : (lastSlash === 0 ? '/' : normalized.slice(0, lastSlash));
    const basename = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);

    if (!basename || basename === '.' || basename === '..')
        return {path: normalized, dir, basename, stem: basename, ext: ''};

    const lower = basename.toLowerCase();
    for (const compound of COMPOUND_EXTENSIONS) {
        const suffix = `.${compound}`;
        if (lower.endsWith(suffix) && basename.length > suffix.length) {
            return {
                path: normalized,
                dir,
                basename,
                stem: basename.slice(0, basename.length - suffix.length),
                ext: compound,
            };
        }
    }

    const dotIdx = basename.lastIndexOf('.');
    // Leading dot with no other dot means a dotfile without an extension (e.g. `.bashrc`)
    if (dotIdx <= 0 || dotIdx === basename.length - 1)
        return {path: normalized, dir, basename, stem: basename, ext: ''};

    return {
        path: normalized,
        dir,
        basename,
        stem: basename.slice(0, dotIdx),
        ext: basename.slice(dotIdx + 1).toLowerCase(),
    };
}

/**
 * Percent-encodes a local absolute POSIX path into a `file://` URI, preserving
 * `/` path separators while encoding spaces, `#`, `?`, `%`, and non-ASCII bytes.
 * Returns `null` for invalid, empty, relative, NUL/newline, or `..`-containing paths.
 *
 * @param {string} filePath
 * @returns {string|null}
 */
export function pathToFileUri(filePath) {
    if (typeof filePath !== 'string')
        return null;

    if (!filePath || /[\0\r\n]/.test(filePath))
        return null;

    if (!filePath.startsWith('/'))
        return null;

    const normalized = normalizeTrailingSlash(filePath);
    if (hasParentTraversalSegment(normalized))
        return null;

    const encoded = normalized
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');

    return `file://${encoded}`;
}

/**
 * Converts an array of local absolute paths into deduplicated `file://` URIs,
 * filtering out invalid, empty, relative, or `..`-containing entries.
 *
 * @param {string[]} paths
 * @returns {string[]}
 */
export function pathsToFileUris(paths) {
    if (!Array.isArray(paths) || paths.length === 0)
        return [];

    const seen = new Set();
    const uris = [];
    for (const filePath of paths) {
        const uri = pathToFileUri(filePath);
        if (!uri || seen.has(uri))
            continue;
        seen.add(uri);
        uris.push(uri);
    }
    return uris;
}

/**
 * Formats local absolute paths into a `text/uri-list` payload (`\r\n`-delimited).
 * Returns an empty string if no valid paths are supplied.
 *
 * @param {string[]} paths
 * @returns {string}
 */
export function formatUriList(paths) {
    const uris = pathsToFileUris(paths);
    if (uris.length === 0)
        return '';
    return `${uris.join('\r\n')}\r\n`;
}

/**
 * Formats local absolute paths into an `x-special/gnome-copied-files` payload
 * (`copy\nfile://...` or `cut\nfile://...`).
 * Returns an empty string if no valid paths are supplied.
 *
 * @param {string[]} paths
 * @param {'copy'|'cut'} [operation='copy']
 * @returns {string}
 */
export function formatGnomeCopiedFiles(paths, operation = 'copy') {
    const uris = pathsToFileUris(paths);
    if (uris.length === 0)
        return '';
    const op = operation === 'cut' ? 'cut' : 'copy';
    return `${op}\n${uris.join('\n')}`;
}
