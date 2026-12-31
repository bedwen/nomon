/**
 * extensions/file/logic/toolCapabilities.js
 *
 * Pure CLI tool definitions, file classification, and radial menu slice
 * capability matrix. Zero GI/Shell dependencies.
 */

import {extractFileMetadata} from './uriParser.js';

export const DOCUMENT_EXTS = new Set([
    'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt',
    'odt', 'ods', 'odp', 'rtf', 'txt', 'html', 'htm', 'csv',
]);

export const IMAGE_EXTS = new Set([
    'png', 'jpg', 'jpeg', 'webp', 'avif', 'heic', 'heif',
    'svg', 'bmp', 'tiff', 'tif', 'gif',
]);

export const MEDIA_EXTS = new Set([
    'mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v',
    'mp3', 'wav', 'flac', 'ogg', 'm4a', 'opus', 'aac',
]);

export const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'opus', 'aac']);
export const PDF_EXTS = new Set(['pdf']);
export const ARCHIVE_EXTS = new Set([
    'zip', 'tar', 'tar.gz', 'tgz', 'tar.bz2', 'tbz2', 'tar.xz', 'txz', 'tar.zst',
]);

export const TOOL_DEFINITIONS = Object.freeze([
    Object.freeze({
        id: 'libreoffice',
        binary: 'libreoffice',
        fallbackBinary: 'soffice',
        label: 'LibreOffice',
        packageHint: 'libreoffice',
        purpose: 'Document conversion (DOCX/ODT/PDF)',
    }),
    Object.freeze({
        id: 'magick',
        binary: 'magick',
        fallbackBinary: 'convert',
        label: 'ImageMagick',
        packageHint: 'imagemagick',
        purpose: 'Image conversion, rotation, resize, and optimization',
    }),
    Object.freeze({
        id: 'img2pdf',
        binary: 'img2pdf',
        fallbackBinary: null,
        label: 'img2pdf',
        packageHint: 'img2pdf',
        purpose: 'Lossless image-to-PDF wrapping',
    }),
    Object.freeze({
        id: 'ffmpeg',
        binary: 'ffmpeg',
        fallbackBinary: null,
        label: 'FFmpeg',
        packageHint: 'ffmpeg',
        purpose: 'Audio/video conversion and stream metadata strip',
    }),
    Object.freeze({
        id: 'mat2',
        binary: 'mat2',
        fallbackBinary: null,
        label: 'mat2',
        packageHint: 'mat2',
        purpose: 'Primary privacy-safe metadata anonymizer',
    }),
    Object.freeze({
        id: 'exiftool',
        binary: 'exiftool',
        fallbackBinary: null,
        label: 'ExifTool',
        packageHint: 'perl-image-exiftool / libimage-exiftool-perl',
        purpose: 'Fallback metadata stripper for images',
    }),
    Object.freeze({
        id: 'qpdf',
        binary: 'qpdf',
        fallbackBinary: null,
        label: 'qpdf',
        packageHint: 'qpdf',
        purpose: 'PDF merge, split, rotate, linearization, and lossless optimization',
    }),
    Object.freeze({
        id: 'gs',
        binary: 'gs',
        fallbackBinary: null,
        label: 'Ghostscript',
        packageHint: 'ghostscript',
        purpose: 'PDF compression and page image export with -dSAFER sandbox',
    }),
    Object.freeze({
        id: 'zip',
        binary: 'zip',
        fallbackBinary: null,
        label: 'zip',
        packageHint: 'zip',
        purpose: 'Create .zip archives',
    }),
    Object.freeze({
        id: 'unzip',
        binary: 'unzip',
        fallbackBinary: null,
        label: 'unzip',
        packageHint: 'unzip',
        purpose: 'Extract .zip archives safely',
    }),
    Object.freeze({
        id: 'tar',
        binary: 'tar',
        fallbackBinary: null,
        label: 'tar + zstd',
        packageHint: 'tar / zstd',
        purpose: 'Create .tar.zst compressed archives',
    }),
]);

/**
 * Checks whether ImageMagick (`magick` or legacy `convert`) is available.
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {boolean}
 */
export function hasImageMagick(availableTools) {
    return Boolean(availableTools?.magick || availableTools?.convert);
}

/**
 * Checks whether LibreOffice (`libreoffice` or `soffice`) is available.
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {boolean}
 */
export function hasLibreOffice(availableTools) {
    return Boolean(availableTools?.libreoffice || availableTools?.soffice);
}

/**
 * Checks whether `tar` + `zstd` archiving is available.
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {boolean}
 */
export function hasTarZstd(availableTools) {
    return Boolean(availableTools?.tar && availableTools?.zstd);
}

/**
 * Resolves a human-friendly status for each tool definition given detected binaries.
 *
 * @param {Record<string, boolean>} availableTools
 * @returns {Array<{id: string, label: string, available: boolean, packageHint: string, purpose: string, binaryUsed: string|null}>}
 */
export function getToolStatuses(availableTools = {}) {
    return TOOL_DEFINITIONS.map(def => {
        const primary = Boolean(availableTools[def.binary]);
        const fallback = def.fallbackBinary ? Boolean(availableTools[def.fallbackBinary]) : false;
        const available = def.id === 'tar' ? hasTarZstd(availableTools) : (primary || fallback);
        const binaryUsed = primary ? def.binary : (fallback ? def.fallbackBinary : null);
        return {
            id: def.id,
            label: def.label,
            available,
            packageHint: def.packageHint,
            purpose: def.purpose,
            binaryUsed: available ? binaryUsed : null,
        };
    });
}

/**
 * Classifies an array of file paths into a coarse file category for menu generation.
 *
 * @param {string[]} filePaths
 * @returns {{kind: 'empty'|'image'|'document'|'media'|'video'|'audio'|'pdf'|'archive'|'mixed'|'other', count: number, extensions: string[], allImages: boolean, allPdfs: boolean, allDocuments: boolean, allMedia: boolean, allVideos: boolean, allPdfOrImage: boolean, allArchives: boolean}}
 */
export function classifyFiles(filePaths = []) {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
        return {
            kind: 'empty',
            count: 0,
            extensions: [],
            allImages: false,
            allPdfs: false,
            allDocuments: false,
            allMedia: false,
            allVideos: false,
            allPdfOrImage: false,
            allArchives: false,
        };
    }

    const extSet = new Set();
    let allImages = true;
    let allPdfs = true;
    let allDocuments = true;
    let allMedia = true;
    let allVideos = true;
    let allAudio = true;
    let allArchives = true;

    for (const filePath of filePaths) {
        const {ext} = extractFileMetadata(filePath);
        if (ext)
            extSet.add(ext);

        if (!IMAGE_EXTS.has(ext))
            allImages = false;
        if (!PDF_EXTS.has(ext))
            allPdfs = false;
        if (!DOCUMENT_EXTS.has(ext))
            allDocuments = false;
        if (!MEDIA_EXTS.has(ext))
            allMedia = false;
        if (!VIDEO_EXTS.has(ext))
            allVideos = false;
        if (!AUDIO_EXTS.has(ext))
            allAudio = false;
        if (!ARCHIVE_EXTS.has(ext))
            allArchives = false;
    }

    const allPdfOrImage = filePaths.every(fp => {
        const {ext} = extractFileMetadata(fp);
        return PDF_EXTS.has(ext) || IMAGE_EXTS.has(ext);
    });

    let kind = 'other';
    if (allPdfs)
        kind = 'pdf';
    else if (allImages)
        kind = 'image';
    else if (allDocuments)
        kind = 'document';
    else if (allVideos)
        kind = 'video';
    else if (allAudio)
        kind = 'audio';
    else if (allMedia)
        kind = 'media';
    else if (allArchives)
        kind = 'archive';
    else if (filePaths.length > 1)
        kind = 'mixed';

    return {
        kind,
        count: filePaths.length,
        extensions: Array.from(extSet),
        allImages,
        allPdfs,
        allDocuments,
        allMedia,
        allVideos,
        allPdfOrImage,
        allArchives,
    };
}

/**
 * Builds the ordered radial menu slices for the given file selection and
 * detected CLI tools. Sub-actions appear on the outer ring when hovering or
 * focusing a category slice.
 *
 * @param {string[]} filePaths
 * @param {Record<string, boolean>} availableTools
 * @param {object} [options]
 * @param {string} [options.imageResizePreset='web']
 * @param {string} [options.pdfCompressPreset='ebook']
 * @param {string} [options.videoCompressPreset='720p']
 * @returns {Array<{id: string, label: string, iconName: string, enabled: boolean, missingPackage: string|null, directAction: object|null, subActions: Array<object>}>}
 */
export function buildMenuSlices(
    filePaths = [],
    availableTools = {},
    {imageResizePreset = 'web', pdfCompressPreset = 'ebook', videoCompressPreset = '720p'} = {}
) {
    const info = classifyFiles(filePaths);
    const hasFiles = info.count > 0;
    const hasMagick = hasImageMagick(availableTools);
    const hasLo = hasLibreOffice(availableTools);
    const hasFfmpeg = Boolean(availableTools?.ffmpeg);
    const hasMat2 = Boolean(availableTools?.mat2);
    const hasExiftool = Boolean(availableTools?.exiftool);
    const hasQpdf = Boolean(availableTools?.qpdf);
    const hasGs = Boolean(availableTools?.gs);
    const hasZip = Boolean(availableTools?.zip);
    const hasTz = hasTarZstd(availableTools);

    // 1. Convert sub-actions based on file category
    const convertSubs = [];
    if (info.allDocuments) {
        convertSubs.push(
            {
                id: 'convert-pdf',
                label: 'PDF',
                action: 'convert',
                targetExt: 'pdf',
                tool: 'libreoffice',
                enabled: hasLo,
                missingPackage: hasLo ? null : 'libreoffice',
            },
            {
                id: 'convert-docx',
                label: 'DOCX',
                action: 'convert',
                targetExt: 'docx',
                tool: 'libreoffice',
                enabled: hasLo,
                missingPackage: hasLo ? null : 'libreoffice',
            },
            {
                id: 'convert-odt',
                label: 'ODT',
                action: 'convert',
                targetExt: 'odt',
                tool: 'libreoffice',
                enabled: hasLo,
                missingPackage: hasLo ? null : 'libreoffice',
            }
        );
    } else if (info.allImages) {
        convertSubs.push(
            {
                id: 'convert-png',
                label: 'PNG',
                action: 'convert',
                targetExt: 'png',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'convert-jpg',
                label: 'JPG',
                action: 'convert',
                targetExt: 'jpg',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'convert-webp',
                label: 'WEBP',
                action: 'convert',
                targetExt: 'webp',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'convert-pdf',
                label: 'PDF',
                action: 'convert',
                targetExt: 'pdf',
                // Always available via img2pdf or native GJS Cairo.PdfSurface fallback
                tool: availableTools?.img2pdf ? 'img2pdf' : 'cairo-pdf',
                enabled: true,
                missingPackage: null,
            },
            {
                id: 'rotate-image-90-cw',
                label: 'Rotate 90° CW',
                action: 'rotate-image',
                degrees: 90,
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'rotate-image-90-ccw',
                label: 'Rotate 90° CCW',
                action: 'rotate-image',
                degrees: -90,
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'rotate-image-180',
                label: 'Rotate 180°',
                action: 'rotate-image',
                degrees: 180,
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            }
        );
    } else if (info.allPdfs && info.count === 1) {
        convertSubs.push(
            {
                id: 'pdf-split-pages',
                label: 'Split Pages',
                action: 'split-pdf',
                tool: 'qpdf',
                enabled: hasQpdf,
                missingPackage: hasQpdf ? null : 'qpdf',
            },
            {
                id: 'pdf-rotate-90-cw',
                label: 'Rotate 90° CW',
                action: 'rotate-pdf',
                degrees: 90,
                tool: 'qpdf',
                enabled: hasQpdf,
                missingPackage: hasQpdf ? null : 'qpdf',
            },
            {
                id: 'pdf-rotate-90-ccw',
                label: 'Rotate 90° CCW',
                action: 'rotate-pdf',
                degrees: -90,
                tool: 'qpdf',
                enabled: hasQpdf,
                missingPackage: hasQpdf ? null : 'qpdf',
            },
            {
                id: 'pdf-rotate-180',
                label: 'Rotate 180°',
                action: 'rotate-pdf',
                degrees: 180,
                tool: 'qpdf',
                enabled: hasQpdf,
                missingPackage: hasQpdf ? null : 'qpdf',
            },
            {
                id: 'pdf-to-png',
                label: 'Export PNG Pages',
                action: 'render-pdf-images',
                targetExt: 'png',
                tool: 'gs',
                enabled: hasGs,
                missingPackage: hasGs ? null : 'ghostscript',
            },
            {
                id: 'pdf-to-jpg',
                label: 'Export JPG Pages',
                action: 'render-pdf-images',
                targetExt: 'jpg',
                tool: 'gs',
                enabled: hasGs,
                missingPackage: hasGs ? null : 'ghostscript',
            }
        );
    } else if (info.allMedia) {
        convertSubs.push(
            {
                id: 'convert-mp4',
                label: 'MP4',
                action: 'convert',
                targetExt: 'mp4',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            },
            {
                id: 'convert-webm',
                label: 'WEBM',
                action: 'convert',
                targetExt: 'webm',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            },
            {
                id: 'convert-mp3',
                label: 'MP3',
                action: 'convert',
                targetExt: 'mp3',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            },
            {
                id: 'convert-wav',
                label: 'WAV',
                action: 'convert',
                targetExt: 'wav',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            }
        );
        if (info.kind === 'video') {
            convertSubs.push(
                {
                    id: 'convert-gif',
                    label: 'GIF',
                    action: 'convert',
                    targetExt: 'gif',
                    tool: 'ffmpeg',
                    enabled: hasFfmpeg,
                    missingPackage: hasFfmpeg ? null : 'ffmpeg',
                },
                {
                    id: 'mute-video',
                    label: 'Mute',
                    action: 'mute-video',
                    tool: 'ffmpeg',
                    enabled: hasFfmpeg,
                    missingPackage: hasFfmpeg ? null : 'ffmpeg',
                }
            );
        }
    }

    const convertEnabled = hasFiles && convertSubs.some(s => s.enabled);
    const convertMissing = !hasFiles
        ? null
        : (convertSubs.length === 0 ? 'Unsupported type' : (convertEnabled ? null : (convertSubs[0]?.missingPackage ?? null)));

    // 2. Strip Metadata availability (mat2 preferred, safe per-type fallbacks)
    let stripEnabled = false;
    let stripMissing = null;
    if (hasFiles) {
        if (hasMat2) {
            stripEnabled = true;
        } else if (info.allImages && hasExiftool) {
            stripEnabled = true;
        } else if (info.allPdfs && hasQpdf) {
            stripEnabled = true;
        } else if (info.allMedia && hasFfmpeg) {
            stripEnabled = true;
        } else {
            stripMissing = info.allImages
                ? 'mat2 or exiftool'
                : (info.allPdfs ? 'mat2 or qpdf' : (info.allMedia ? 'mat2 or ffmpeg' : 'mat2'));
        }
    }

    // 3. Compress / Resize sub-actions
    const compressSubs = [];
    if (info.allImages) {
        compressSubs.push(
            {
                id: 'compress-web',
                label: 'Web',
                action: 'compress-image',
                preset: 'web',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'compress-half',
                label: '50%',
                action: 'compress-image',
                preset: 'half',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            },
            {
                id: 'compress-1920',
                label: '1920px',
                action: 'compress-image',
                preset: '1920',
                tool: 'magick',
                enabled: hasMagick,
                missingPackage: hasMagick ? null : 'imagemagick',
            }
        );
    } else if (info.allPdfs) {
        compressSubs.push(
            {
                id: 'compress-pdf-ebook',
                label: 'Ebook',
                action: 'compress-pdf',
                preset: 'ebook',
                tool: hasGs ? 'gs' : 'qpdf',
                enabled: hasGs || hasQpdf,
                missingPackage: (hasGs || hasQpdf) ? null : 'ghostscript or qpdf',
            },
            {
                id: 'compress-pdf-screen',
                label: 'Small',
                action: 'compress-pdf',
                preset: 'screen',
                tool: hasGs ? 'gs' : 'qpdf',
                enabled: hasGs || hasQpdf,
                missingPackage: (hasGs || hasQpdf) ? null : 'ghostscript or qpdf',
            }
        );
    } else if (info.allVideos) {
        compressSubs.push(
            {
                id: 'compress-video-1080p',
                label: '1080p',
                action: 'compress-video',
                preset: '1080p',
                targetExt: 'mp4',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            },
            {
                id: 'compress-video-720p',
                label: '720p',
                action: 'compress-video',
                preset: '720p',
                targetExt: 'mp4',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            },
            {
                id: 'compress-video-small',
                label: 'Small',
                action: 'compress-video',
                preset: 'small',
                targetExt: 'mp4',
                tool: 'ffmpeg',
                enabled: hasFfmpeg,
                missingPackage: hasFfmpeg ? null : 'ffmpeg',
            }
        );
    }

    const compressEnabled = hasFiles && compressSubs.some(s => s.enabled);
    const compressMissing = !hasFiles
        ? null
        : (compressSubs.length === 0 ? 'Image/PDF/Video only' : (compressEnabled ? null : (compressSubs[0]?.missingPackage ?? null)));

    const compressDirectAction = info.allImages
        ? {
            id: `compress-${imageResizePreset}`,
            label: 'Compress',
            action: 'compress-image',
            preset: imageResizePreset,
            tool: 'magick',
            enabled: hasMagick,
        }
        : (info.allPdfs
            ? {
                id: `compress-pdf-${pdfCompressPreset}`,
                label: 'Compress',
                action: 'compress-pdf',
                preset: pdfCompressPreset,
                tool: hasGs ? 'gs' : 'qpdf',
                enabled: hasGs || hasQpdf,
            }
            : (info.allVideos
                ? {
                    id: `compress-video-${videoCompressPreset}`,
                    label: 'Compress',
                    action: 'compress-video',
                    preset: videoCompressPreset,
                    targetExt: 'mp4',
                    tool: 'ffmpeg',
                    enabled: hasFfmpeg,
                }
                : null));

    // 4. Archive sub-actions
    const archiveSubs = [
        {
            id: 'archive-zip',
            label: 'ZIP',
            action: 'archive',
            targetExt: 'zip',
            tool: 'zip',
            enabled: hasFiles && hasZip,
            missingPackage: hasZip ? null : 'zip',
        },
        {
            id: 'archive-tar-zst',
            label: 'TAR.ZST',
            action: 'archive',
            targetExt: 'tar.zst',
            tool: 'tar',
            enabled: hasFiles && hasTz,
            missingPackage: hasTz ? null : 'tar + zstd',
        },
    ];
    const archiveEnabled = hasFiles && archiveSubs.some(s => s.enabled);

    const isSinglePdf = info.allPdfs && info.count === 1;
    const slices = [
        {
            id: 'convert',
            label: isSinglePdf ? 'PDF' : 'Convert',
            iconName: isSinglePdf ? 'document-edit-symbolic' : 'document-export-symbolic',
            enabled: convertEnabled,
            missingPackage: convertMissing,
            directAction: null,
            subActions: convertSubs,
        },
        {
            id: 'strip',
            label: 'Clean',
            iconName: 'security-high-symbolic',
            enabled: stripEnabled,
            missingPackage: stripMissing,
            directAction: stripEnabled
                ? {id: 'strip-metadata', label: 'Strip Metadata', action: 'strip-metadata', enabled: true}
                : null,
            subActions: [],
        },
        {
            id: 'compress',
            label: 'Compress',
            iconName: 'view-restore-symbolic',
            enabled: compressEnabled,
            missingPackage: compressMissing,
            directAction: compressEnabled ? compressDirectAction : null,
            subActions: compressSubs,
        },
        {
            id: 'archive',
            label: 'Archive',
            iconName: 'package-x-generic-symbolic',
            enabled: archiveEnabled,
            missingPackage: archiveEnabled || !hasFiles ? null : 'zip or tar+zstd',
            directAction: null,
            subActions: archiveSubs,
        },
        {
            id: 'sha256',
            label: 'SHA-256',
            iconName: 'edit-copy-symbolic',
            enabled: hasFiles,
            missingPackage: null,
            directAction: hasFiles
                ? {id: 'sha256', label: 'Copy SHA-256', action: 'sha256', enabled: true}
                : null,
            subActions: [],
        },
    ];

    if (info.allArchives) {
        const needsUnzip = info.extensions.includes('zip');
        const needsTarZst = info.extensions.includes('tar.zst');
        const needsTar = info.extensions.some(ext => ext !== 'zip' && ext !== 'tar.zst');
        const missingParts = [];
        if (needsUnzip && !availableTools?.unzip)
            missingParts.push('unzip');
        if (needsTarZst && !hasTz)
            missingParts.push('tar + zstd');
        if (needsTar && !availableTools?.tar && !missingParts.includes('tar + zstd'))
            missingParts.push('tar');

        const canExtract = missingParts.length === 0;
        slices.push({
            id: 'extract',
            label: 'Extract',
            iconName: 'extract-archive-symbolic',
            enabled: canExtract,
            missingPackage: canExtract ? null : missingParts.join(' and '),
            directAction: canExtract
                ? {id: 'extract-archive', label: 'Extract', action: 'extract-archive', enabled: true}
                : null,
            subActions: [],
        });
    }

    if (info.count > 1 && info.allPdfOrImage) {
        const canMerge = info.allImages || hasQpdf;
        slices.push({
            id: 'merge',
            label: 'Merge PDF',
            iconName: 'document-new-symbolic',
            enabled: canMerge,
            missingPackage: canMerge ? null : 'qpdf',
            directAction: canMerge
                ? {id: 'merge-pdf', label: 'Merge PDF', action: 'merge-pdf', targetExt: 'pdf', enabled: true}
                : null,
            subActions: [],
        });
    }

    return slices;
}
