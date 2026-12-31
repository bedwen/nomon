/**
 * extensions/file/logic/outputNaming.js
 *
 * Non-destructive `_edited` output path generation and collision avoidance.
 * Guarantees originals and existing files are never overwritten.
 * Zero GI/Shell dependencies.
 */

import {extractFileMetadata} from './uriParser.js';

export const DEFAULT_OUTPUT_SUFFIX = '_edited';

/**
 * Joins a directory path and a single filename segment cleanly.
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string}
 */
export function joinPath(dir, name) {
    if (!dir)
        return name;
    if (dir === '/')
        return `/${name}`;
    return `${dir.replace(/\/+$/, '')}/${name}`;
}

/**
 * Sanitizes a user-configured output suffix so it cannot introduce path
 * separators, traversal sequences, or control characters.
 *
 * @param {string|null|undefined} suffix
 * @returns {string}
 */
export function sanitizeSuffix(suffix) {
    if (typeof suffix !== 'string')
        return DEFAULT_OUTPUT_SUFFIX;

    const cleaned = suffix
        .replace(/[/\\]/g, '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/\.\./g, '')
        .trim();

    if (!cleaned)
        return DEFAULT_OUTPUT_SUFFIX;

    return cleaned.slice(0, 32);
}

/**
 * Normalizes a target extension string (lowercase, no leading dots, safe chars).
 *
 * @param {string|null|undefined} ext
 * @returns {string}
 */
export function sanitizeExtension(ext) {
    if (typeof ext !== 'string')
        return '';
    return ext
        .toLowerCase()
        .replace(/^\.+/, '')
        .replace(/[^a-z0-9.]/g, '')
        .replace(/\.{2,}/g, '.')
        .replace(/\.+$/, '');
}

/**
 * Checks whether a candidate filename clashes with existing directory entries
 * (case-sensitive Set or iterable) or a forbidden basename.
 *
 * @param {string} candidate
 * @param {Set<string>} takenSet
 * @returns {boolean}
 */
function isTaken(candidate, takenSet) {
    return takenSet.has(candidate);
}

/**
 * Picks the first free numbered variant: `<stem><suffix>.<ext>`,
 * `<stem><suffix>_2.<ext>`, `<stem><suffix>_3.<ext>`, etc.
 *
 * @param {string} stem
 * @param {string} suffix
 * @param {string} ext
 * @param {Set<string>} takenSet
 * @returns {string}
 */
function pickNumberedName(stem, suffix, ext, takenSet) {
    const extPart = ext ? `.${ext}` : '';
    const first = `${stem}${suffix}${extPart}`;
    if (!isTaken(first, takenSet))
        return first;

    for (let i = 2; i < 10000; i++) {
        const candidate = `${stem}${suffix}_${i}${extPart}`;
        if (!isTaken(candidate, takenSet))
            return candidate;
    }

    return `${stem}${suffix}_${Date.now()}${extPart}`;
}

/**
 * Builds a collision-safe, non-destructive output path.
 *
 * Operation modes:
 * - `'same-format'`: `<stem><suffix>.<ext>` (always suffixed, never overwrites input).
 * - `'convert'`: `<stem>.<targetExt>` if `preferDirectConversionName` is true and free;
 *   otherwise `<stem><suffix>.<targetExt>`, then `<stem><suffix>_2.<targetExt>`, etc.
 * - `'merge'`: `merged<suffix>.<targetExt>` with numbered collision avoidance.
 * - `'archive'`: `archive<suffix>.<targetExt>` with numbered collision avoidance.
 *
 * @param {object} params
 * @param {string} params.inputPath Primary input file path.
 * @param {string} [params.outputDir] Output directory (defaults to input file's directory).
 * @param {'same-format'|'convert'|'merge'|'archive'} [params.operationType='same-format']
 * @param {string} [params.targetExt] Target extension (defaults to input extension).
 * @param {Iterable<string>} [params.existingNames=[]] Existing filenames in outputDir.
 * @param {string} [params.suffix='_edited'] Configured suffix.
 * @param {boolean} [params.preferDirectConversionName=true]
 * @returns {string} Absolute non-destructive output file path.
 */
export function buildOutputPath({
    inputPath,
    outputDir,
    operationType = 'same-format',
    targetExt,
    existingNames = [],
    suffix = DEFAULT_OUTPUT_SUFFIX,
    preferDirectConversionName = true,
}) {
    const meta = extractFileMetadata(inputPath);
    const dir = outputDir || meta.dir || '.';
    const safeSuffix = sanitizeSuffix(suffix);
    const ext = sanitizeExtension(targetExt ?? meta.ext);

    const taken = new Set(existingNames ?? []);
    // Always protect the input basename when writing into the same directory
    if (meta.basename && dir === meta.dir)
        taken.add(meta.basename);

    let chosenName;
    if (operationType === 'merge') {
        chosenName = pickNumberedName('merged', safeSuffix, ext || 'pdf', taken);
    } else if (operationType === 'archive') {
        chosenName = pickNumberedName('archive', safeSuffix, ext || 'zip', taken);
    } else if (operationType === 'convert') {
        const directName = ext ? `${meta.stem}.${ext}` : meta.stem;
        if (preferDirectConversionName && !isTaken(directName, taken))
            chosenName = directName;
        else
            chosenName = pickNumberedName(meta.stem, safeSuffix, ext, taken);
    } else {
        chosenName = pickNumberedName(meta.stem, safeSuffix, ext, taken);
    }

    return joinPath(dir, chosenName);
}

/**
 * Builds a collision-free subdirectory path beside the input PDF for
 * multi-output page splitting: `<stem>_pages`, `<stem>_pages_2`, etc.
 *
 * @param {object} params
 * @param {string} params.inputPath Primary input PDF path.
 * @param {string} [params.outputDir] Parent directory (defaults to input file's directory).
 * @param {Iterable<string>} [params.existingNames=[]] Existing entries in outputDir.
 * @param {string} [params.suffix='_pages'] Subdirectory suffix.
 * @returns {string} Absolute collision-free subdirectory path.
 */
export function buildSplitOutputDir({
    inputPath,
    outputDir,
    existingNames = [],
    suffix = '_pages',
}) {
    const meta = extractFileMetadata(inputPath);
    const dir = outputDir || meta.dir || '.';
    const safeSuffix = sanitizeSuffix(suffix);
    const taken = new Set(existingNames ?? []);

    if (meta.basename && dir === meta.dir)
        taken.add(meta.basename);

    const stem = meta.stem || 'document';
    const chosenName = pickNumberedName(stem, safeSuffix, '', taken);
    return joinPath(dir, chosenName);
}

const ALLOWED_PDF_IMAGE_DIR_EXTS = new Set(['png', 'jpg']);

/**
 * Builds a collision-free subdirectory path beside the input PDF for
 * exported page images: `<stem>-pages-png`, `<stem>-pages-png_2`,
 * `<stem>-pages-jpg`, `<stem>-pages-jpg_2`, etc.
 *
 * @param {object} params
 * @param {string} params.inputPath Primary input PDF path.
 * @param {string} [params.outputDir] Parent directory (defaults to input file's directory).
 * @param {'png'|'jpg'} [params.targetExt='png'] Image format suffix.
 * @param {Iterable<string>} [params.existingNames=[]] Existing entries in outputDir.
 * @returns {string} Absolute collision-free subdirectory path.
 */
export function buildPdfImagesOutputDir({
    inputPath,
    outputDir,
    targetExt = 'png',
    existingNames = [],
}) {
    const fmt = sanitizeExtension(targetExt);
    if (!ALLOWED_PDF_IMAGE_DIR_EXTS.has(fmt))
        throw new Error(`Unsupported PDF image export format: ${targetExt}. Allowed values are png or jpg.`);

    return buildSplitOutputDir({
        inputPath,
        outputDir,
        existingNames,
        suffix: `-pages-${fmt}`,
    });
}

const ARCHIVE_COMPOUND_EXT_RE = /\.(tar\.gz|tar\.bz2|tar\.xz|tar\.zst|zip|tar|tgz|tbz2|txz)$/i;

/**
 * Builds a collision-free extraction target directory beside the archive:
 * `<archive_stem>`, `<archive_stem>_2`, etc.
 *
 * @param {object} params
 * @param {string} params.inputPath Source archive path.
 * @param {string} [params.outputDir] Parent directory (defaults to archive's directory).
 * @param {Iterable<string>} [params.existingNames=[]] Existing entries in outputDir.
 * @returns {string} Absolute collision-free extraction directory path.
 */
export function buildExtractOutputDir({
    inputPath,
    outputDir,
    existingNames = [],
}) {
    const meta = extractFileMetadata(inputPath);
    const dir = outputDir || meta.dir || '.';
    const taken = new Set(existingNames ?? []);

    if (meta.basename && dir === meta.dir)
        taken.add(meta.basename);

    const rawBase = meta.basename || '';
    const stripped = rawBase.replace(ARCHIVE_COMPOUND_EXT_RE, '');
    const stem = (stripped && stripped !== rawBase ? stripped : (meta.stem || 'archive'))
        .replace(/[/\\\x00-\x1f\x7f]/g, '_')
        .replace(/^\.+/, '') || 'archive';

    const chosenName = pickNumberedName(stem, '', '', taken);
    return joinPath(dir, chosenName);
}

/**
 * Verifies a candidate output path is safe: contains no traversal segments,
 * no NUL bytes, and does not match any input path.
 *
 * @param {string} candidatePath
 * @param {string[]} [inputPaths=[]]
 * @returns {boolean}
 */
export function isSafeOutputPath(candidatePath, inputPaths = []) {
    if (typeof candidatePath !== 'string' || !candidatePath || candidatePath.includes('\0'))
        return false;

    const segments = candidatePath.split('/');
    if (segments.includes('..'))
        return false;

    for (const input of inputPaths) {
        if (candidatePath === input)
            return false;
    }

    return true;
}
