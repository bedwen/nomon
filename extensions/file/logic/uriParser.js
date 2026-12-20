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
 * Converts a single `file://` URI into a normalized local absolute path.
 * Rejects non-file schemes and remote hostnames (accepts empty or `localhost`).
 *
 * @param {string} entry
 * @returns {string|null}
 */
export function fileUriToPath(entry) {
    if (typeof entry !== 'string')
        return null;

    const trimmed = entry.trim();
    if (!trimmed || trimmed.startsWith('#'))
        return null;

    let rawPath = null;
    if (trimmed.startsWith('file:///')) {
        rawPath = trimmed.slice('file://'.length);
    } else if (trimmed.toLowerCase().startsWith('file://localhost/')) {
        rawPath = trimmed.slice('file://localhost'.length);
    } else if (trimmed.startsWith('/')) {
        // Direct absolute path fallback (used only when no scheme is present)
        if (trimmed.includes('\0'))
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
    if (!decoded || !decoded.startsWith('/'))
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
    if (typeof raw !== 'string' || !raw.trim())
        return [];

    const lines = raw.split(/\r?\n/);
    const seen = new Set();
    const paths = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('#'))
            continue;

        // First line of `x-special/gnome-copied-files` is "copy" or "cut"
        if (i === 0 && (line === 'copy' || line === 'cut'))
            continue;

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
