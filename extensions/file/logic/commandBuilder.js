/**
 * extensions/file/logic/commandBuilder.js
 *
 * Pure, security-hardened CLI argv builders for Nomon File.
 * Zero shell interpolation, explicit `--` option terminators, isolated
 * LibreOffice profiles, Ghostscript `-dSAFER`, ImageMagick resource limits,
 * and optional `nice -n 10` low-priority wrapping. Zero GI/Shell dependencies.
 */

import {
    IMAGE_EXTS,
    MEDIA_EXTS,
    PDF_EXTS,
    hasImageMagick,
    hasLibreOffice,
    hasTarZstd,
} from './toolCapabilities.js';
import {extractFileMetadata} from './uriParser.js';

const ALLOWED_PDF_PRESETS = new Set(['ebook', 'screen', 'printer']);
const ALLOWED_IMAGE_PRESETS = new Set(['web', 'half', '1920']);
const VIDEO_COMPRESS_PRESETS = Object.freeze({
    '1080p': Object.freeze({maxHeight: 1080, crf: '23', audioBitrate: '128k'}),
    '720p': Object.freeze({maxHeight: 720, crf: '26', audioBitrate: '128k'}),
    small: Object.freeze({maxHeight: 480, crf: '30', audioBitrate: '96k'}),
});
const ALLOWED_CONVERT_FORMATS = new Set(['pdf', 'docx', 'odt', 'png', 'jpg', 'webp', 'mp4', 'webm', 'mp3', 'wav', 'gif']);
const ALLOWED_ROTATE_DEGREES = new Set([90, -90, 180]);
const ALLOWED_PDF_IMAGE_FORMATS = new Set(['png', 'jpg']);

export const DEFAULT_PDF_RENDER_DPI = 150;
export const DEFAULT_PDF_JPEG_QUALITY = 90;

export const MAX_ARCHIVE_ENTRIES = 10000;
export const DEFAULT_MAX_EXTRACT_BYTES = 512 * 1024 * 1024;
const ARCHIVE_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Validates and normalizes rotation degrees to one of `90`, `-90`, or `180`.
 *
 * @param {number} degrees
 * @returns {90|-90|180}
 */
function normalizeRotateDegrees(degrees) {
    const num = Number(degrees);
    if (!Number.isInteger(num) || !ALLOWED_ROTATE_DEGREES.has(num))
        throw new Error(`Unsupported rotation angle: ${degrees}. Allowed values are 90, -90, or 180.`);
    return /** @type {90|-90|180} */ (num);
}

/**
 * Joins a directory and single filename safely.
 *
 * @param {string} dir
 * @param {string} name
 * @returns {string}
 */
function joinStaging(dir, name) {
    if (!dir)
        return name;
    return `${dir.replace(/\/+$/, '')}/${name}`;
}

/**
 * Percent-encodes a local filesystem path for use in a `file://` URI,
 * preserving `/` separators while encoding spaces, `#`, `?`, `%`, etc.
 *
 * @param {string} filePath
 * @returns {string}
 */
function encodeFileUriPath(filePath) {
    return String(filePath || '')
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
}

/**
 * Validates that a filesystem path is a non-empty string without embedded NUL
 * bytes, newlines, or `..` parent-directory traversal segments.
 *
 * @param {unknown} filePath
 * @param {string} [label='path']
 * @returns {string}
 */
export function assertSafePath(filePath, label = 'path') {
    if (typeof filePath !== 'string' || !filePath.trim())
        throw new Error(`Invalid ${label}: must be a non-empty path.`);
    if (/[\0\r\n]/.test(filePath))
        throw new Error(`Invalid ${label}: contains NUL or newline characters.`);
    if (filePath.split('/').includes('..'))
        throw new Error(`Invalid ${label}: parent directory traversal ("..") is not allowed.`);
    return filePath;
}

/**
 * Checks whether an input path could trigger ImageMagick option (`-`),
 * listfile (`@`), coder/protocol (`:`), glob (`*` / `?`), or read-modifier
 * (`[` / `]`) parsing.
 *
 * @param {string} inputPath
 * @returns {boolean}
 */
function needsMagickStaging(inputPath) {
    const str = String(inputPath || '');
    if (!str || !str.startsWith('/'))
        return true;
    if (/[:[\]*?\0\r\n]/.test(str))
        return true;
    const {basename} = extractFileMetadata(str);
    return basename.startsWith('-') || basename.startsWith('@');
}

/**
 * Prepares a safe ImageMagick input argument. If `inputPath` could trigger
 * option, listfile, coder, or frame-modifier injection, returns a clean
 * staged copy path inside the staging directory.
 *
 * @param {string} inputPath
 * @param {string} stagingOut
 * @returns {{magickInput: string, stagedInputCopy: string|null}}
 */
function prepareMagickInput(inputPath, stagingOut) {
    if (!needsMagickStaging(inputPath))
        return {magickInput: inputPath, stagedInputCopy: null};

    const stageDir = extractFileMetadata(stagingOut).dir;
    const rawExt = extractFileMetadata(inputPath).ext;
    const safeExt = rawExt.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const safeName = safeExt ? `input.${safeExt}` : 'input';
    const stagedInputCopy = joinStaging(stageDir, safeName);
    return {magickInput: stagedInputCopy, stagedInputCopy};
}

/**
 * Guards a `qpdf --pages` input path against `-`-prefixed option confusion
 * and `@`-prefixed response-file injection.
 *
 * @param {string} filePath
 * @returns {string}
 */
function guardQpdfInputPath(filePath) {
    const str = String(filePath || '');
    if (str.startsWith('-') || str.startsWith('@'))
        return `./${str}`;
    return str;
}

/**
 * Resolves the ImageMagick binary (`magick` preferred over legacy `convert`).
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {string|null}
 */
function resolveMagickBinary(availableTools) {
    if (availableTools?.magick)
        return 'magick';
    if (availableTools?.convert)
        return 'convert';
    return null;
}

/**
 * Resolves the LibreOffice binary (`libreoffice` preferred over `soffice`).
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {string|null}
 */
function resolveLibreOfficeBinary(availableTools) {
    if (availableTools?.libreoffice)
        return 'libreoffice';
    if (availableTools?.soffice)
        return 'soffice';
    return null;
}

/**
 * Wraps an argv vector with `nice -n 10` when available so background file
 * processing stays responsive to desktop interaction.
 *
 * @param {string[]} argv
 * @param {Record<string, boolean>} availableTools
 * @returns {string[]}
 */
export function wrapWithNice(argv, availableTools) {
    if (!Array.isArray(argv) || argv.length === 0)
        return argv;
    if (availableTools?.nice)
        return ['nice', '-n', '10', ...argv];
    return argv;
}

/**
 * Builds ImageMagick resource-limit flags so untrusted or malformed images
 * cannot exhaust memory, disk maps, or CPU time.
 *
 * @param {number} timeoutSec
 * @returns {string[]}
 */
export function buildMagickLimitArgs(timeoutSec = 120) {
    const safeTimeout = Number.isFinite(timeoutSec) && timeoutSec > 0
        ? Math.min(600, Math.floor(timeoutSec))
        : 120;
    return [
        '-limit', 'memory', '512MiB',
        '-limit', 'map', '1GiB',
        '-limit', 'time', String(safeTimeout),
    ];
}

/**
 * Builds a hardened LibreOffice headless conversion command using an isolated
 * temporary user profile so open desktop windows never block execution.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingDir
 * @param {string} params.profileDir
 * @param {string} params.targetExt
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildLibreOfficeConvert({inputPath, stagingDir, profileDir, targetExt, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingDir, 'stagingDir');
    assertSafePath(profileDir, 'profileDir');

    const bin = resolveLibreOfficeBinary(availableTools);
    if (!bin)
        throw new Error('LibreOffice is not installed.');

    const fmt = String(targetExt || '').toLowerCase();
    if (!ALLOWED_CONVERT_FORMATS.has(fmt))
        throw new Error(`Unsupported LibreOffice target format: ${fmt}`);

    const meta = extractFileMetadata(inputPath);
    const expectedOutput = joinStaging(stagingDir, `${meta.stem}.${fmt}`);

    const safeInput = inputPath.startsWith('-') ? `./${inputPath}` : inputPath;
    const argv = wrapWithNice([
        bin,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        '--nofirststartwizard',
        `-env:UserInstallation=file://${encodeFileUriPath(profileDir)}`,
        '--convert-to', fmt,
        '--outdir', stagingDir,
        safeInput,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput, tool: bin};
}

/**
 * Builds a hardened ImageMagick format conversion command.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {string} params.targetExt
 * @param {number} [params.timeoutSec=120]
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, stagedInputCopy?: string, tool: string}}
 */
export function buildImageConvert({inputPath, stagingOut, targetExt, timeoutSec = 120, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    const bin = resolveMagickBinary(availableTools);
    if (!bin)
        throw new Error('ImageMagick is not installed.');

    const fmt = String(targetExt || '').toLowerCase();
    if (!ALLOWED_CONVERT_FORMATS.has(fmt))
        throw new Error(`Unsupported image target format: ${fmt}`);

    const {magickInput, stagedInputCopy} = prepareMagickInput(inputPath, stagingOut);
    const qualityArgs = fmt === 'jpg' || fmt === 'webp' ? ['-quality', '90'] : [];
    const argv = wrapWithNice([
        bin,
        ...buildMagickLimitArgs(timeoutSec),
        magickInput,
        '-auto-orient',
        ...qualityArgs,
        stagingOut,
    ], availableTools);

    const plan = {strategy: 'argv', argv, expectedOutput: stagingOut, tool: bin};
    if (stagedInputCopy)
        plan.stagedInputCopy = stagedInputCopy;
    return plan;
}

/**
 * Builds a hardened ImageMagick image rotation command (90° CW, 90° CCW, or 180°).
 * Applies `-auto-orient`, resource limits, and staged input protection for
 * `-`-prefixed and special-character filenames.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {90|-90|180} params.degrees
 * @param {number} [params.timeoutSec=120]
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, stagedInputCopy?: string, tool: string}}
 */
export function buildImageRotate({inputPath, stagingOut, degrees, timeoutSec = 120, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    const bin = resolveMagickBinary(availableTools);
    if (!bin)
        throw new Error('ImageMagick is not installed.');

    const angle = normalizeRotateDegrees(degrees);
    const {magickInput, stagedInputCopy} = prepareMagickInput(inputPath, stagingOut);
    const argv = wrapWithNice([
        bin,
        ...buildMagickLimitArgs(timeoutSec),
        magickInput,
        '-auto-orient',
        '-rotate', String(angle),
        stagingOut,
    ], availableTools);

    const plan = {strategy: 'argv', argv, expectedOutput: stagingOut, tool: bin};
    if (stagedInputCopy)
        plan.stagedInputCopy = stagedInputCopy;
    return plan;
}

/**
 * Builds a lossless image-to-PDF plan using `img2pdf` when installed, or
 * falling back to native GJS `Cairo.PdfSurface` + `GdkPixbuf`.
 *
 * @param {object} params
 * @param {string[]} params.inputPaths
 * @param {string} params.stagingOut
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}|{strategy: 'gjs-cairo-pdf', inputPaths: string[], expectedOutput: string, tool: string}}
 */
export function buildImageToPdf({inputPaths, stagingOut, availableTools}) {
    if (!Array.isArray(inputPaths) || inputPaths.length === 0)
        throw new Error('At least one image is required to build a PDF.');
    for (const fp of inputPaths)
        assertSafePath(fp, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (availableTools?.img2pdf) {
        const argv = wrapWithNice([
            'img2pdf',
            '-o', stagingOut,
            '--',
            ...inputPaths,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'img2pdf'};
    }

    return {
        strategy: 'gjs-cairo-pdf',
        inputPaths: [...inputPaths],
        expectedOutput: stagingOut,
        tool: 'cairo-pdf',
    };
}

/**
 * Builds an FFmpeg conversion command with `-nostdin` and safe flags.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {string} params.targetExt
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildMediaConvert({inputPath, stagingOut, targetExt, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (!availableTools?.ffmpeg)
        throw new Error('FFmpeg is not installed.');

    const fmt = String(targetExt || '').toLowerCase();
    let codecArgs;
    switch (fmt) {
    case 'mp4':
        codecArgs = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'];
        break;
    case 'webm':
        codecArgs = ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-c:a', 'libopus', '-b:a', '96k'];
        break;
    case 'mp3':
        codecArgs = ['-vn', '-c:a', 'libmp3lame', '-q:a', '2'];
        break;
    case 'wav':
        codecArgs = ['-vn', '-c:a', 'pcm_s16le'];
        break;
    case 'gif':
        codecArgs = ['-vf', 'fps=12,scale=640:-1:flags=lanczos', '-loop', '0'];
        break;
    default:
        throw new Error(`Unsupported media target format: ${fmt}`);
    }

    const argv = wrapWithNice([
        'ffmpeg',
        '-nostdin',
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-protocol_whitelist', 'file',
        '-i', inputPath,
        ...codecArgs,
        stagingOut,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'ffmpeg'};
}

/**
 * Builds an FFmpeg video compression command using an aspect-ratio-preserving
 * scale filter that never upscales and ensures even width/height for H.264.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {'1080p'|'720p'|'small'} [params.preset='720p']
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildVideoCompress({inputPath, stagingOut, preset = '720p', availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (!availableTools?.ffmpeg)
        throw new Error('FFmpeg is not installed.');

    const normalizedPreset = typeof preset === 'string' ? preset.toLowerCase() : '';
    const cfg = Object.prototype.hasOwnProperty.call(VIDEO_COMPRESS_PRESETS, normalizedPreset)
        ? VIDEO_COMPRESS_PRESETS[normalizedPreset]
        : null;
    if (!cfg)
        throw new Error(`Unsupported video compression preset: ${preset}. Allowed values are 1080p, 720p, or small.`);

    const scaleFilter = `scale=-2:'min(${cfg.maxHeight},trunc(ih/2)*2)'`;
    const argv = wrapWithNice([
        'ffmpeg',
        '-nostdin',
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-protocol_whitelist', 'file',
        '-i', inputPath,
        '-vf', scaleFilter,
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', cfg.crf,
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', cfg.audioBitrate,
        '-movflags', '+faststart',
        stagingOut,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'ffmpeg'};
}

/**
 * Builds a stream-copy FFmpeg command that removes all audio tracks without
 * re-encoding the video stream.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildVideoMute({inputPath, stagingOut, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (!availableTools?.ffmpeg)
        throw new Error('FFmpeg is not installed.');

    const argv = wrapWithNice([
        'ffmpeg',
        '-nostdin',
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-protocol_whitelist', 'file',
        '-i', inputPath,
        '-c:v', 'copy',
        '-an',
        stagingOut,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'ffmpeg'};
}

/**
 * Builds a privacy-safe metadata stripping plan.
 * Prioritizes `mat2` (true anonymization, removes PDF incremental updates),
 * falling back to `exiftool` (preserving EXIF Orientation), `qpdf --linearize`,
 * or `ffmpeg -map_metadata -1 -c copy`.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingDir
 * @param {string} params.stagingOut
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv'|'mat2-staged-copy', argv: string[], expectedOutput: string, stagedInputCopy?: string, tool: string}}
 */
export function buildStripMetadata({inputPath, stagingDir, stagingOut, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingDir, 'stagingDir');
    assertSafePath(stagingOut, 'stagingOut');

    const {ext, basename} = extractFileMetadata(inputPath);

    if (availableTools?.mat2) {
        const stagedInputCopy = joinStaging(stagingDir, basename || `input.${ext || 'bin'}`);
        const argv = wrapWithNice([
            'mat2',
            '--inplace',
            '--',
            stagedInputCopy,
        ], availableTools);
        return {
            strategy: 'mat2-staged-copy',
            argv,
            stagedInputCopy,
            expectedOutput: stagedInputCopy,
            tool: 'mat2',
        };
    }

    if (IMAGE_EXTS.has(ext) && availableTools?.exiftool) {
        const argv = wrapWithNice([
            'exiftool',
            '-all=',
            '-tagsFromFile', '@',
            '-Orientation',
            '-o', stagingOut,
            '--',
            inputPath,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'exiftool'};
    }

    if (PDF_EXTS.has(ext) && availableTools?.qpdf) {
        const argv = wrapWithNice([
            'qpdf',
            '--linearize',
            '--',
            inputPath,
            stagingOut,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'qpdf'};
    }

    if (MEDIA_EXTS.has(ext) && availableTools?.ffmpeg) {
        const argv = wrapWithNice([
            'ffmpeg',
            '-nostdin',
            '-hide_banner',
            '-loglevel', 'error',
            '-y',
            '-protocol_whitelist', 'file',
            '-i', inputPath,
            '-map_metadata', '-1',
            '-c', 'copy',
            stagingOut,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'ffmpeg'};
    }

    throw new Error('No supported metadata stripping tool installed (install mat2, exiftool, qpdf, or ffmpeg).');
}

/**
 * Builds an ImageMagick compress/resize command with resource limits.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {'web'|'half'|'1920'} [params.preset='web']
 * @param {number} [params.timeoutSec=120]
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildImageCompress({inputPath, stagingOut, preset = 'web', timeoutSec = 120, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    const bin = resolveMagickBinary(availableTools);
    if (!bin)
        throw new Error('ImageMagick is not installed.');

    const safePreset = ALLOWED_IMAGE_PRESETS.has(preset) ? preset : 'web';
    let presetArgs;
    if (safePreset === 'half')
        presetArgs = ['-auto-orient', '-resize', '50%'];
    else if (safePreset === '1920')
        presetArgs = ['-auto-orient', '-resize', '1920x1920>', '-quality', '85'];
    else
        presetArgs = ['-auto-orient', '-strip', '-quality', '82'];

    const {magickInput, stagedInputCopy} = prepareMagickInput(inputPath, stagingOut);
    const argv = wrapWithNice([
        bin,
        ...buildMagickLimitArgs(timeoutSec),
        magickInput,
        ...presetArgs,
        stagingOut,
    ], availableTools);

    const plan = {strategy: 'argv', argv, expectedOutput: stagingOut, tool: bin};
    if (stagedInputCopy)
        plan.stagedInputCopy = stagedInputCopy;
    return plan;
}

/**
 * Builds a hardened PDF compression command.
 * Prefers Ghostscript with explicit `-dSAFER`; falls back to `qpdf`.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {'ebook'|'screen'|'printer'} [params.preset='ebook']
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildPdfCompress({inputPath, stagingOut, preset = 'ebook', availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    const safePreset = ALLOWED_PDF_PRESETS.has(preset) ? preset : 'ebook';

    if (availableTools?.gs) {
        const argv = wrapWithNice([
            'gs',
            '-dSAFER',
            '-dBATCH',
            '-dNOPAUSE',
            '-dQUIET',
            '-sDEVICE=pdfwrite',
            '-dCompatibilityLevel=1.4',
            `-dPDFSETTINGS=/${safePreset}`,
            `-sOutputFile=${stagingOut}`,
            '--',
            inputPath,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'gs'};
    }

    if (availableTools?.qpdf) {
        const argv = wrapWithNice([
            'qpdf',
            '--object-streams=generate',
            '--recompress-flate',
            '--linearize',
            '--',
            inputPath,
            stagingOut,
        ], availableTools);
        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'qpdf'};
    }

    throw new Error('Neither Ghostscript (gs) nor qpdf is installed.');
}

/**
 * Builds a hardened `qpdf --split-pages` command that writes individual page
 * PDFs inside an isolated staging directory.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingDir
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'pdf-split', argv: string[], stagingDir: string, outputTemplate: string, tool: string}}
 */
export function buildPdfSplit({inputPath, stagingDir, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingDir, 'stagingDir');

    if (!availableTools?.qpdf)
        throw new Error('qpdf is required to split PDF documents.');

    const {stem} = extractFileMetadata(inputPath);
    const safeStem = (stem || 'page')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/^-+/, '') || 'page';
    const outputTemplate = joinStaging(stagingDir, `${safeStem}_page.pdf`);

    const argv = wrapWithNice([
        'qpdf',
        '--split-pages',
        '--',
        guardQpdfInputPath(inputPath),
        outputTemplate,
    ], availableTools);

    return {
        strategy: 'pdf-split',
        argv,
        stagingDir,
        outputTemplate,
        tool: 'qpdf',
    };
}

/**
 * Builds a hardened `qpdf --rotate` command rotating all pages (`1-z`) by
 * `+90`, `-90`, or `180` degrees.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingOut
 * @param {90|-90|180} params.degrees
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildPdfRotate({inputPath, stagingOut, degrees, availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (!availableTools?.qpdf)
        throw new Error('qpdf is required to rotate PDF documents.');

    const angle = normalizeRotateDegrees(degrees);
    const rotateSpec = angle === 90
        ? '+90:1-z'
        : (angle === -90 ? '-90:1-z' : '180:1-z');

    const argv = wrapWithNice([
        'qpdf',
        `--rotate=${rotateSpec}`,
        '--',
        guardQpdfInputPath(inputPath),
        stagingOut,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'qpdf'};
}

/**
 * Builds a hardened Ghostscript (`gs -dSAFER`) command that renders each PDF
 * page into numbered PNG or JPG files (`page-001.<ext>`, ...) inside an
 * isolated output directory.
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.stagingDir
 * @param {'png'|'jpg'} [params.targetExt='png']
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'render-pdf-images', argv: string[], stagingDir: string, outputTemplate: string, targetExt: 'png'|'jpg', tool: 'gs'}}
 */
export function buildPdfRenderImages({inputPath, stagingDir, targetExt = 'png', availableTools}) {
    assertSafePath(inputPath, 'inputPath');
    assertSafePath(stagingDir, 'stagingDir');

    if (!availableTools?.gs)
        throw new Error('Ghostscript (gs) is required to export PDF pages as images.');

    const fmt = String(targetExt || '').toLowerCase();
    if (!ALLOWED_PDF_IMAGE_FORMATS.has(fmt))
        throw new Error(`Unsupported PDF image export format: ${targetExt}. Allowed values are png or jpg.`);

    const outputTemplate = joinStaging(stagingDir, `page-%03d.${fmt}`);
    const deviceArgs = fmt === 'png'
        ? ['-sDEVICE=png16m']
        : ['-sDEVICE=jpeg', `-dJPEGQ=${DEFAULT_PDF_JPEG_QUALITY}`];

    const argv = wrapWithNice([
        'gs',
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-dQUIET',
        `-r${DEFAULT_PDF_RENDER_DPI}`,
        ...deviceArgs,
        `-sOutputFile=${outputTemplate}`,
        '--',
        inputPath,
    ], availableTools);

    return {
        strategy: 'render-pdf-images',
        argv,
        stagingDir,
        outputTemplate,
        targetExt: /** @type {'png'|'jpg'} */ (fmt),
        tool: 'gs',
    };
}

/**
 * Builds a multi-file PDF merge plan using `qpdf` for PDFs, image-to-PDF when
 * all inputs are images, or a staged mixed pipeline (image -> intermediate PDF
 * -> `qpdf` merge) preserving exact input order for mixed PDF + image inputs.
 *
 * @param {object} params
 * @param {string[]} params.inputPaths
 * @param {string} [params.stagingDir='']
 * @param {string} params.stagingOut
 * @param {Record<string, boolean>} params.availableTools
 * @returns {object}
 */
export function buildMergePdf({inputPaths, stagingDir = '', stagingOut, availableTools}) {
    if (!Array.isArray(inputPaths) || inputPaths.length === 0)
        throw new Error('At least one file is required to merge PDFs.');
    assertSafePath(stagingOut, 'stagingOut');
    if (stagingDir)
        assertSafePath(stagingDir, 'stagingDir');

    let hasPdf = false;
    let hasImage = false;
    for (const fp of inputPaths) {
        assertSafePath(fp, 'inputPath');
        const {ext} = extractFileMetadata(fp);
        if (PDF_EXTS.has(ext))
            hasPdf = true;
        else if (IMAGE_EXTS.has(ext))
            hasImage = true;
        else
            throw new Error(`Unsupported file type for Merge PDF: .${ext || '(none)'}`);
    }

    if (hasImage && !hasPdf)
        return buildImageToPdf({inputPaths, stagingOut, availableTools});

    if (!availableTools?.qpdf)
        throw new Error('qpdf is required to merge PDF documents.');

    if (hasPdf && !hasImage) {
        const argv = wrapWithNice([
            'qpdf',
            '--empty',
            '--pages',
            ...inputPaths.map(guardQpdfInputPath),
            '--',
            stagingOut,
        ], availableTools);

        return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'qpdf'};
    }

    const effectiveStageDir = stagingDir || extractFileMetadata(stagingOut).dir;
    const imageConversions = [];
    const mergeInputs = [];

    for (let i = 0; i < inputPaths.length; i++) {
        const fp = inputPaths[i];
        const {ext} = extractFileMetadata(fp);
        if (IMAGE_EXTS.has(ext)) {
            const partOut = joinStaging(effectiveStageDir, `merge-part-${i}.pdf`);
            const stepPlan = buildImageToPdf({
                inputPaths: [fp],
                stagingOut: partOut,
                availableTools,
            });
            imageConversions.push({
                index: i,
                inputPath: fp,
                plan: stepPlan,
                outputPath: partOut,
            });
            mergeInputs.push(partOut);
        } else {
            mergeInputs.push(fp);
        }
    }

    const argv = wrapWithNice([
        'qpdf',
        '--empty',
        '--pages',
        ...mergeInputs.map(guardQpdfInputPath),
        '--',
        stagingOut,
    ], availableTools);

    return {
        strategy: 'mixed-merge-pdf',
        imageConversions,
        argv,
        expectedOutput: stagingOut,
        tool: 'qpdf',
    };
}

/**
 * Builds an archive creation command (`.zip` or `.tar.zst`).
 *
 * @param {object} params
 * @param {string[]} params.inputPaths
 * @param {string} params.stagingOut
 * @param {'zip'|'tar.zst'} params.targetExt
 * @param {Record<string, boolean>} params.availableTools
 * @returns {{strategy: 'argv', argv: string[], expectedOutput: string, tool: string}}
 */
export function buildArchive({inputPaths, stagingOut, targetExt = 'zip', availableTools}) {
    if (!Array.isArray(inputPaths) || inputPaths.length === 0)
        throw new Error('At least one file is required to create an archive.');
    for (const fp of inputPaths)
        assertSafePath(fp, 'inputPath');
    assertSafePath(stagingOut, 'stagingOut');

    if (targetExt === 'tar.zst') {
        if (!hasTarZstd(availableTools))
            throw new Error('tar and zstd are required to create .tar.zst archives.');

        const argv = ['tar', '--force-local', '--zstd', '-cf', stagingOut];
        for (const fp of inputPaths) {
            const meta = extractFileMetadata(fp);
            argv.push('-C', meta.dir || '.', `--add-file=${meta.basename}`);
        }
        return {strategy: 'argv', argv: wrapWithNice(argv, availableTools), expectedOutput: stagingOut, tool: 'tar'};
    }

    if (!availableTools?.zip)
        throw new Error('zip is not installed.');

    const argv = wrapWithNice([
        'zip',
        '-j',
        '-q',
        stagingOut,
        '--',
        ...inputPaths,
    ], availableTools);

    return {strategy: 'argv', argv, expectedOutput: stagingOut, tool: 'zip'};
}

/**
 * Validates archive member paths before extraction to block Zip-Slip traversal,
 * absolute paths, backslash separators, control/NUL bytes, and excessive member counts.
 *
 * @param {string[]} entries
 * @param {{maxEntries?: number}} [options]
 * @returns {{ok: true, count: number} | {ok: false, reason: string}}
 */
export function validateArchiveEntries(entries, {maxEntries = MAX_ARCHIVE_ENTRIES} = {}) {
    if (!Array.isArray(entries))
        return {ok: false, reason: 'Archive listing is invalid.'};

    const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : MAX_ARCHIVE_ENTRIES;
    const nonEmpty = entries.filter(entry => typeof entry === 'string' && entry.length > 0);
    if (nonEmpty.length > limit)
        return {ok: false, reason: `Archive contains too many entries (${nonEmpty.length} > ${limit}).`};

    for (const entry of entries) {
        if (typeof entry !== 'string')
            return {ok: false, reason: 'Archive contains a non-string entry path.'};
        if (entry.length === 0)
            continue;
        if (ARCHIVE_CONTROL_CHAR_RE.test(entry))
            return {ok: false, reason: 'Archive entry contains NUL or control characters.'};
        if (entry.startsWith('/') || entry.startsWith('\\'))
            return {ok: false, reason: `Archive entry uses an absolute path: ${entry}`};
        if (entry.includes('\\'))
            return {ok: false, reason: `Archive entry uses a backslash path separator: ${entry}`};
        const segments = entry.split('/');
        if (segments.includes('..'))
            return {ok: false, reason: `Archive entry attempts path traversal: ${entry}`};
    }

    return {ok: true, count: nonEmpty.length};
}

const ZIP_HEADER_ARCHIVE_RE = /^Archive:\s+/;
const ZIP_HEADER_SUMMARY_RE = /^Zip file size:\s+\d+\s+bytes,\s+number of entries:\s+(\d+)$/;
const ZIP_TOTALS_RE = /^(\d+)\s+files?,\s+(\d+)\s+bytes\s+uncompressed,\s+\d+\s+bytes\s+compressed:/;
const ZIP_ENTRY_RE = /^([\-dlhbcps?][rwxstST\-a-zA-Z]{6,9})\s+\d+\.\d+\s+[A-Za-z0-9]{2,4}\s+(\d+)\s+\S+\s+\S+\s+\d{2}-[A-Z][a-z]{2}-\d{2}\s+\d{2}:\d{2}\s(.+)$/;
const TAR_ENTRY_RE = /^([\-dlhbcps?][rwxstST\-]{9}[+.@]?)\s+.+?\s+(\d+|\d+,\s*\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s(.+)$/;

/**
 * Formats a byte limit into a readable label for user-facing error messages.
 *
 * @param {number} maxBytes
 * @returns {string}
 */
function formatByteLimit(maxBytes) {
    const mib = 1024 * 1024;
    if (maxBytes >= mib)
        return `${Math.round(maxBytes / mib)} MB`;
    return `${maxBytes} bytes`;
}

/**
 * Classifies a POSIX/zipinfo mode prefix character and returns a rejection
 * reason if the entry type is unsafe (symlink, hardlink, device, FIFO, socket).
 *
 * @param {string} modeChar
 * @param {string} entryName
 * @param {boolean} allowUnknownRegular
 * @returns {string|null}
 */
function rejectUnsafeEntryMode(modeChar, entryName, allowUnknownRegular) {
    if (modeChar === '-' || modeChar === 'd' || (allowUnknownRegular && modeChar === '?'))
        return null;
    if (modeChar === 'l')
        return `Archive rejected: symbolic link detected (${entryName}).`;
    if (modeChar === 'h')
        return `Archive rejected: hard link detected (${entryName}).`;
    if (modeChar === 'b' || modeChar === 'c' || modeChar === 'p' || modeChar === 's')
        return `Archive rejected: special file detected (${entryName}).`;
    return `Archive rejected: unsupported entry type detected (${entryName}).`;
}

/**
 * Parses locale-independent (`LC_ALL=C`) archive inspection output from
 * `unzip -Zt` / `unzip -Z` or `tar --force-local [--zstd] -tvf` into entry
 * paths, total uncompressed byte size, and entry-type safety validation.
 *
 * @param {'unzip'|'tar'} tool
 * @param {string} stdout
 * @returns {{ok: true, totalBytes: number, entryCount: number, entries: string[]|null} | {ok: false, reason: string}}
 */
export function parseArchiveInspection(tool, stdout) {
    if (typeof stdout !== 'string')
        return {ok: false, reason: 'Unable to parse archive inspection output.'};

    const lines = stdout
        .split(/\r?\n/)
        .filter(line => line.length > 0);

    if (tool === 'unzip') {
        if (lines.length === 0)
            return {ok: false, reason: 'Unable to determine archive uncompressed size.'};

        let headerEntryCount = null;
        let sawTotals = false;
        let totalsCount = 0;
        let totalsBytes = 0;
        let entryBytesSum = 0;
        let sawEntryLines = false;
        const entries = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            if (line === 'Empty zipfile.') {
                if (i !== lines.length - 1 || sawEntryLines)
                    return {ok: false, reason: 'Unable to parse zip archive inspection output.'};
                return {ok: true, totalBytes: 0, entryCount: 0, entries: []};
            }

            if (!sawEntryLines && ZIP_HEADER_ARCHIVE_RE.test(line))
                continue;

            if (!sawEntryLines) {
                const headerMatch = line.match(ZIP_HEADER_SUMMARY_RE);
                if (headerMatch) {
                    headerEntryCount = Number(headerMatch[1]);
                    if (!Number.isSafeInteger(headerEntryCount) || headerEntryCount < 0)
                        return {ok: false, reason: 'Unable to parse zip archive entry count.'};
                    continue;
                }
            }

            const totalsMatch = line.match(ZIP_TOTALS_RE);
            if (totalsMatch) {
                if (i !== lines.length - 1)
                    return {ok: false, reason: 'Unexpected trailing output in zip archive inspection.'};
                totalsCount = Number(totalsMatch[1]);
                totalsBytes = Number(totalsMatch[2]);
                if (!Number.isSafeInteger(totalsCount) || totalsCount < 0 ||
                    !Number.isSafeInteger(totalsBytes) || totalsBytes < 0)
                    return {ok: false, reason: 'Unable to determine archive uncompressed size.'};
                sawTotals = true;
                continue;
            }

            const entryMatch = line.match(ZIP_ENTRY_RE);
            if (entryMatch) {
                sawEntryLines = true;
                const mode = entryMatch[1];
                const size = Number(entryMatch[2]);
                const entryPath = entryMatch[3];
                const unsafeReason = rejectUnsafeEntryMode(mode[0], entryPath, true);
                if (unsafeReason)
                    return {ok: false, reason: unsafeReason};
                if (!Number.isSafeInteger(size) || size < 0 ||
                    !Number.isSafeInteger(entryBytesSum + size))
                    return {ok: false, reason: 'Unable to determine archive uncompressed size.'};
                entryBytesSum += size;
                entries.push(entryPath);
                continue;
            }

            return {ok: false, reason: 'Unable to parse zip archive inspection output.'};
        }

        if (!sawTotals)
            return {ok: false, reason: 'Unable to determine archive uncompressed size.'};

        if (headerEntryCount !== null && headerEntryCount !== totalsCount)
            return {ok: false, reason: 'Archive inspection entry count mismatch.'};

        if (sawEntryLines && entries.length !== totalsCount)
            return {ok: false, reason: 'Archive inspection entry count mismatch.'};

        const totalBytes = sawEntryLines ? Math.max(entryBytesSum, totalsBytes) : totalsBytes;
        return {
            ok: true,
            totalBytes,
            entryCount: totalsCount,
            entries: sawEntryLines ? entries : null,
        };
    }

    if (tool === 'tar') {
        let totalBytes = 0;
        const entries = [];

        for (const line of lines) {
            const match = line.match(TAR_ENTRY_RE);
            if (!match)
                return {ok: false, reason: 'Unable to parse tar archive inspection output.'};

            const mode = match[1];
            const rawSize = match[2];
            const entryPath = match[3];
            const unsafeReason = rejectUnsafeEntryMode(mode[0], entryPath, false);
            if (unsafeReason)
                return {ok: false, reason: unsafeReason};

            if (!/^\d+$/.test(rawSize))
                return {ok: false, reason: 'Unable to determine tar archive member size.'};

            const size = Number(rawSize);
            if (!Number.isSafeInteger(size) || size < 0 ||
                !Number.isSafeInteger(totalBytes + size))
                return {ok: false, reason: 'Unable to determine archive uncompressed size.'};

            totalBytes += size;
            entries.push(entryPath);
        }

        return {
            ok: true,
            totalBytes,
            entryCount: entries.length,
            entries,
        };
    }

    return {ok: false, reason: `Unsupported archive inspection tool: ${tool}`};
}

/**
 * Validates archive inspection output before Stage 2 extraction, enforcing
 * parseability, entry-type safety, entry count, entry path safety (when
 * available), and maximum uncompressed byte budget.
 *
 * @param {'unzip'|'tar'} tool
 * @param {string} stdout
 * @param {object} [options]
 * @param {number} [options.maxEntries=MAX_ARCHIVE_ENTRIES]
 * @param {number} [options.maxExtractBytes=DEFAULT_MAX_EXTRACT_BYTES]
 * @returns {{ok: true, totalBytes: number, entryCount: number, entries: string[]|null} | {ok: false, reason: string}}
 */
export function validateArchiveInspection(
    tool,
    stdout,
    {maxEntries = MAX_ARCHIVE_ENTRIES, maxExtractBytes = DEFAULT_MAX_EXTRACT_BYTES} = {}
) {
    const entryLimit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : MAX_ARCHIVE_ENTRIES;
    const byteLimit = Number.isFinite(maxExtractBytes) && maxExtractBytes > 0
        ? Math.floor(maxExtractBytes)
        : DEFAULT_MAX_EXTRACT_BYTES;

    const parsed = parseArchiveInspection(tool, stdout);
    if (!parsed.ok)
        return parsed;

    if (parsed.entryCount > entryLimit)
        return {ok: false, reason: `Archive contains too many entries (${parsed.entryCount} > ${entryLimit}).`};

    if (Array.isArray(parsed.entries)) {
        const pathCheck = validateArchiveEntries(parsed.entries, {maxEntries: entryLimit});
        if (!pathCheck.ok)
            return pathCheck;
    }

    if (parsed.totalBytes > byteLimit) {
        return {
            ok: false,
            reason: `Archive exceeds maximum extracted size limit (${formatByteLimit(byteLimit)}).`,
        };
    }

    return parsed;
}

/**
 * Builds an argv command to inspect archive member metadata (modes, sizes,
 * and totals) without extracting. Intended to run with `LC_ALL=C`.
 *
 * @param {string} archivePath
 * @param {Record<string, boolean>} [availableTools={}]
 * @returns {{argv: string[], tool: 'unzip'|'tar'}}
 */
export function buildArchiveInspectCommand(archivePath, availableTools = {}) {
    const safePath = assertSafePath(archivePath, 'archivePath');
    const {ext} = extractFileMetadata(safePath);

    if (ext === 'zip') {
        if (!availableTools?.unzip)
            throw new Error('unzip is required to inspect .zip archives.');
        return {
            tool: 'unzip',
            argv: wrapWithNice(['unzip', '-Z', '--', safePath], availableTools),
        };
    }

    if (ext === 'tar.zst') {
        if (!hasTarZstd(availableTools))
            throw new Error('tar and zstd are required to inspect .tar.zst archives.');
        return {
            tool: 'tar',
            argv: wrapWithNice(['tar', '--force-local', '--zstd', '-tvf', safePath], availableTools),
        };
    }

    if (ext === 'tar' || ext === 'tar.gz' || ext === 'tgz' ||
        ext === 'tar.bz2' || ext === 'tbz2' || ext === 'tar.xz' || ext === 'txz') {
        if (!availableTools?.tar)
            throw new Error('tar is required to inspect tar archives.');
        return {
            tool: 'tar',
            argv: wrapWithNice(['tar', '--force-local', '-tvf', safePath], availableTools),
        };
    }

    throw new Error(`Unsupported archive format: .${ext || '(none)'}`);
}

/**
 * Builds an argv command to list archive member paths without extracting.
 *
 * @param {string} archivePath
 * @param {Record<string, boolean>} [availableTools={}]
 * @returns {{argv: string[], tool: 'unzip'|'tar'}}
 */
export function buildArchiveListCommand(archivePath, availableTools = {}) {
    const safePath = assertSafePath(archivePath, 'archivePath');
    const {ext} = extractFileMetadata(safePath);

    if (ext === 'zip') {
        if (!availableTools?.unzip)
            throw new Error('unzip is required to inspect .zip archives.');
        return {
            tool: 'unzip',
            argv: wrapWithNice(['unzip', '-Z1', '--', safePath], availableTools),
        };
    }

    if (ext === 'tar.zst') {
        if (!hasTarZstd(availableTools))
            throw new Error('tar and zstd are required to inspect .tar.zst archives.');
        return {
            tool: 'tar',
            argv: wrapWithNice(['tar', '--force-local', '--zstd', '-tf', safePath], availableTools),
        };
    }

    if (ext === 'tar' || ext === 'tar.gz' || ext === 'tgz' ||
        ext === 'tar.bz2' || ext === 'tbz2' || ext === 'tar.xz' || ext === 'txz') {
        if (!availableTools?.tar)
            throw new Error('tar is required to inspect tar archives.');
        return {
            tool: 'tar',
            argv: wrapWithNice(['tar', '--force-local', '-tf', safePath], availableTools),
        };
    }

    throw new Error(`Unsupported archive format: .${ext || '(none)'}`);
}

/**
 * Wraps an extraction argv with `prlimit --fsize=<bytes> --` when `prlimit`
 * is available and a positive byte limit is provided.
 *
 * @param {string[]} argv
 * @param {Record<string, boolean>} availableTools
 * @param {number|null|undefined} maxExtractBytes
 * @returns {string[]}
 */
function wrapWithPrlimitFsize(argv, availableTools, maxExtractBytes) {
    if (!availableTools?.prlimit)
        return argv;
    if (typeof maxExtractBytes !== 'number' || !Number.isFinite(maxExtractBytes) || maxExtractBytes <= 0)
        return argv;
    const limitBytes = Math.floor(maxExtractBytes);
    if (limitBytes <= 0)
        return argv;
    return ['prlimit', `--fsize=${limitBytes}`, '--', ...argv];
}

/**
 * Builds an argv command to extract an archive into an isolated staging directory.
 *
 * @param {string} archivePath
 * @param {string} extractDir
 * @param {Record<string, boolean>} [availableTools={}]
 * @param {{maxExtractBytes?: number|null}} [options]
 * @returns {{argv: string[], tool: 'unzip'|'tar'}}
 */
export function buildArchiveExtractCommand(archivePath, extractDir, availableTools = {}, {maxExtractBytes = null} = {}) {
    const safePath = assertSafePath(archivePath, 'archivePath');
    const safeExtractDir = assertSafePath(extractDir, 'extractDir');
    const {ext} = extractFileMetadata(safePath);

    if (ext === 'zip') {
        if (!availableTools?.unzip)
            throw new Error('unzip is required to extract .zip archives.');
        const base = wrapWithPrlimitFsize(
            ['unzip', '-qq', '-n', '-d', safeExtractDir, '--', safePath],
            availableTools,
            maxExtractBytes
        );
        return {
            tool: 'unzip',
            argv: wrapWithNice(base, availableTools),
        };
    }

    if (ext === 'tar.zst') {
        if (!hasTarZstd(availableTools))
            throw new Error('tar and zstd are required to extract .tar.zst archives.');
        const base = wrapWithPrlimitFsize([
            'tar', '--force-local', '--zstd',
            '--no-same-owner', '--no-same-permissions',
            '-xf', safePath, '-C', safeExtractDir,
        ], availableTools, maxExtractBytes);
        return {
            tool: 'tar',
            argv: wrapWithNice(base, availableTools),
        };
    }

    if (ext === 'tar' || ext === 'tar.gz' || ext === 'tgz' ||
        ext === 'tar.bz2' || ext === 'tbz2' || ext === 'tar.xz' || ext === 'txz') {
        if (!availableTools?.tar)
            throw new Error('tar is required to extract tar archives.');
        const base = wrapWithPrlimitFsize([
            'tar', '--force-local',
            '--no-same-owner', '--no-same-permissions',
            '-xf', safePath, '-C', safeExtractDir,
        ], availableTools, maxExtractBytes);
        return {
            tool: 'tar',
            argv: wrapWithNice(base, availableTools),
        };
    }

    throw new Error(`Unsupported archive format: .${ext || '(none)'}`);
}

/**
 * High-level command dispatcher converting an action descriptor into a hardened
 * execution plan.
 *
 * @param {object} params
 * @param {object} params.action
 * @param {string[]} params.inputPaths
 * @param {string} params.stagingDir
 * @param {string} params.profileDir
 * @param {string} params.stagingOut
 * @param {number} [params.timeoutSec=120]
 * @param {Record<string, boolean>} params.availableTools
 * @returns {object}
 */
export function buildActionPlan({
    action,
    inputPaths,
    stagingDir,
    profileDir,
    stagingOut,
    timeoutSec = 120,
    availableTools = {},
}) {
    const first = inputPaths[0];
    const {ext} = extractFileMetadata(first);

    switch (action.action) {
    case 'convert': {
        if (action.targetExt === 'pdf' && IMAGE_EXTS.has(ext))
            return buildImageToPdf({inputPaths: [first], stagingOut, availableTools});
        if (IMAGE_EXTS.has(ext) && hasImageMagick(availableTools))
            return buildImageConvert({inputPath: first, stagingOut, targetExt: action.targetExt, timeoutSec, availableTools});
        if (MEDIA_EXTS.has(ext))
            return buildMediaConvert({inputPath: first, stagingOut, targetExt: action.targetExt, availableTools});
        if (hasLibreOffice(availableTools))
            return buildLibreOfficeConvert({inputPath: first, stagingDir, profileDir, targetExt: action.targetExt, availableTools});
        throw new Error(`No converter available for .${ext} -> .${action.targetExt}`);
    }
    case 'strip-metadata':
        return buildStripMetadata({inputPath: first, stagingDir, stagingOut, availableTools});
    case 'compress-image':
        return buildImageCompress({inputPath: first, stagingOut, preset: action.preset, timeoutSec, availableTools});
    case 'compress-pdf':
        return buildPdfCompress({inputPath: first, stagingOut, preset: action.preset, availableTools});
    case 'compress-video':
        return buildVideoCompress({inputPath: first, stagingOut, preset: action.preset, availableTools});
    case 'mute-video':
        return buildVideoMute({inputPath: first, stagingOut, availableTools});
    case 'split-pdf':
        return buildPdfSplit({inputPath: first, stagingDir, availableTools});
    case 'render-pdf-images':
        return buildPdfRenderImages({inputPath: first, stagingDir, targetExt: action.targetExt ?? 'png', availableTools});
    case 'pdf-to-png':
        return buildPdfRenderImages({inputPath: first, stagingDir, targetExt: 'png', availableTools});
    case 'pdf-to-jpg':
        return buildPdfRenderImages({inputPath: first, stagingDir, targetExt: 'jpg', availableTools});
    case 'rotate-pdf':
        return buildPdfRotate({inputPath: first, stagingOut, degrees: action.degrees, availableTools});
    case 'rotate-image':
        return buildImageRotate({inputPath: first, stagingOut, degrees: action.degrees, timeoutSec, availableTools});
    case 'merge-pdf':
        return buildMergePdf({inputPaths, stagingDir, stagingOut, availableTools});
    case 'archive':
        return buildArchive({inputPaths, stagingOut, targetExt: action.targetExt, availableTools});
    default:
        throw new Error(`Unknown action: ${action.action}`);
    }
}
