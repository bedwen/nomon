/**
 * tests/fileExtension.test.js
 *
 * Comprehensive unit tests for Nomon File pure logic modules and static
 * architectural boundary enforcement under extensions/file/.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    test,
} from './harness.js';

import {execCommand, listDirectory, readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    POPUP_CHROME_OPTIONS,
    PopupModalSession,
    animatePopupClose,
    animatePopupOpen,
    areAnimationsEnabled,
    clampRectToWorkArea,
    computePointerCenteredPosition,
    destroyTopChromeActor,
    getMonitorAtPoint,
    getStageScaleFactor,
    getWorkAreaAtPoint,
    getWorkAreaAtPointer,
    isPointInsideActorBounds,
    mountTopChromeActor,
    observeStageScaleFactor,
    resolveMonitorScaleFactor,
} from '../shared/popupModal.js';
import {
    buildActionPlan,
    buildArchive,
    buildImageCompress,
    buildImageConvert,
    buildImageRotate,
    buildImageToPdf,
    buildLibreOfficeConvert,
    buildMagickLimitArgs,
    buildMediaConvert,
    buildMergePdf,
    buildPdfCompress,
    buildPdfRenderImages,
    buildPdfRotate,
    buildPdfSplit,
    buildStripMetadata,
    buildVideoCompress,
    buildVideoMute,
} from '../extensions/file/logic/commandBuilder.js';
import {
    buildOutputPath,
    buildPdfImagesOutputDir,
    buildSplitOutputDir,
    isSafeOutputPath,
    joinPath,
    sanitizeExtension,
    sanitizeSuffix,
} from '../extensions/file/logic/outputNaming.js';
import {
    formatMissingToolMessage,
    isCancellationError,
    sanitizeSubprocessError,
    sanitizeUserErrorMessage,
} from '../extensions/file/logic/errorSanitizer.js';
import {
    CENTER_PILL_MAX_WIDTH,
    CENTER_PILL_TEXT_MAX_WIDTH,
    DROP_CAPSULE_HIT_MARGIN,
    DROP_CAPSULE_OFFSET_X,
    DROP_CAPSULE_OFFSET_Y,
    DROP_CAPSULE_PADDING,
    DROP_CAPSULE_REANCHOR_DISTANCE,
    OUTER_RING_INNER,
    OUTER_RING_OUTER,
    PRIMARY_SLICE_LABEL_OFFSET,
    WHEEL_CANVAS_SIZE,
    WHEEL_INNER_DEAD_ZONE,
    WHEEL_RADIUS,
    clampWheelPosition,
    computeSliceAngles,
    computeSubArcAngles,
    getScaledDropCapsuleMetrics,
    getScaledRadialMetrics,
    hitTestRadial,
    isAngleInArc,
    normalizeAngle,
    normalizeScaleFactor,
    resolveDropStageCoords,
    resolveRadialKeyAction,
    resolveRadialTooltip,
} from '../extensions/file/logic/radialGeometry.js';
import {
    MAX_DBUS_URIS,
    MAX_DBUS_URI_LENGTH,
    DbusTriggerService,
    sanitizeDbusUris,
} from '../extensions/file/services/dbusTriggerService.js';
import {
    buildMenuSlices,
    classifyFiles,
    getToolStatuses,
} from '../extensions/file/logic/toolCapabilities.js';
import {
    DEFAULT_MODIFIER_PRESET,
    DEFAULT_TOGGLE_SHORTCUT,
    RIGHT_MOUSE_BUTTON,
    isTriggerButtonPress,
    matchesTriggerModifier,
    normalizeModifierPreset,
    validateToggleShortcut,
} from '../extensions/file/logic/triggerPolicy.js';
import {
    buildFileSettingsPage,
    hasMutterSuperRightClickConflict,
} from '../tools/manager/ui/settings/fileSettingsPage.js';
import {
    extractFileMetadata,
    extractUrisFromDropSource,
    fileUriToPath,
    formatGnomeCopiedFiles,
    formatUriList,
    parseUriArray,
    parseUriList,
    pathToFileUri,
    pathsToFileUris,
} from '../extensions/file/logic/uriParser.js';

describe('Nomon File - radialGeometry', () => {
    test('normalizeAngle wraps negative and oversized angles into [0, 2*PI)', () => {
        assertEqual(normalizeAngle(0), 0);
        assert(Math.abs(normalizeAngle(-Math.PI / 2) - Math.PI * 1.5) < 1e-9);
        assert(Math.abs(normalizeAngle(Math.PI * 2.5) - Math.PI * 0.5) < 1e-9);
        assertEqual(normalizeAngle(NaN), 0);
    });

    test('computeSliceAngles splits full circle evenly starting from top', () => {
        const slices = computeSliceAngles(5);
        assertEqual(slices.length, 5);
        assert(Math.abs(slices[0].start - (-Math.PI / 2)) < 1e-9);
        assert(Math.abs(slices[4].end - (Math.PI * 1.5)) < 1e-9);
        assertEqual(computeSliceAngles(0).length, 0);
    });

    test('computeSubArcAngles centers outer sub-slices around parent midpoint', () => {
        const subs = computeSubArcAngles(0, 3, Math.PI / 6, 0.04);
        assertEqual(subs.length, 3);
        assert(Math.abs(subs[1].mid) < 1e-9);
        assert(subs[0].start < 0 && subs[2].end > 0);
    });

    test('isAngleInArc handles wraparound across 0 / 2*PI', () => {
        assertEqual(isAngleInArc(0.05, Math.PI * 1.8, Math.PI * 2.2), true);
        assertEqual(isAngleInArc(Math.PI, Math.PI * 1.8, Math.PI * 2.2), false);
    });

    test('hitTestRadial distinguishes dead-zone, inner slice, outer sub-slice, and outside', () => {
        const slices = computeSliceAngles(4); // starting at -PI/2 (top)
        const subs = computeSubArcAngles(slices[0].mid, 3);

        const dead = hitTestRadial(5, 5, slices, subs);
        assertEqual(dead.zone, 'dead');
        assertEqual(dead.sliceIndex, -1);

        const inner = hitTestRadial(60, -60, slices, subs);
        assertEqual(inner.zone, 'inner');
        assertEqual(inner.sliceIndex, 0);

        const outer = hitTestRadial(120, -120, slices, subs);
        assertEqual(outer.zone, 'outer');
        assertEqual(outer.subIndex, 1);

        const outside = hitTestRadial(OUTER_RING_OUTER + 50, 0, slices, subs);
        assertEqual(outside.zone, 'outside');
    });

    test('clampWheelPosition keeps wheel strictly inside monitor work area', () => {
        const wa = {x: 0, y: 28, width: 1920, height: 1052};
        const centered = clampWheelPosition(960, 500, WHEEL_CANVAS_SIZE, wa, 12);
        assertEqual(centered.centerX, 960);
        assertEqual(centered.centerY, 500);

        const topLeft = clampWheelPosition(10, 10, WHEEL_CANVAS_SIZE, wa, 12);
        assertEqual(topLeft.x, 12);
        assertEqual(topLeft.y, 40);

        const bottomRight = clampWheelPosition(1915, 1075, WHEEL_CANVAS_SIZE, wa, 12);
        assert(bottomRight.x + WHEEL_CANVAS_SIZE <= wa.x + wa.width - 12);
        assert(bottomRight.y + WHEEL_CANVAS_SIZE <= wa.y + wa.height - 12);
        assert(WHEEL_INNER_DEAD_ZONE < WHEEL_RADIUS);
    });

    test('getScaledRadialMetrics and hitTestRadial scale radii cleanly for 200% HiDPI displays', () => {
        assertEqual(normalizeScaleFactor(2), 2);
        assertEqual(normalizeScaleFactor(0), 1);
        assertEqual(normalizeScaleFactor(NaN), 1);

        const m2 = getScaledRadialMetrics(2);
        assertEqual(m2.scaleFactor, 2);
        assertEqual(m2.innerDeadZone, WHEEL_INNER_DEAD_ZONE * 2);
        assertEqual(m2.wheelRadius, WHEEL_RADIUS * 2);
        assertEqual(m2.outerInner, OUTER_RING_INNER * 2);
        assertEqual(m2.outerOuter, OUTER_RING_OUTER * 2);
        assertEqual(m2.canvasSize, WHEEL_CANVAS_SIZE * 2);

        const slices = computeSliceAngles(4);
        const subs = computeSubArcAngles(slices[0].mid, 3);

        // At 1x, (40, -40) (~56.6px) is in inner slice; at 2x, dead-zone is 68px so it must be 'dead'
        assertEqual(hitTestRadial(40, -40, slices, subs, {scaleFactor: 1}).zone, 'inner');
        assertEqual(hitTestRadial(40, -40, slices, subs, {scaleFactor: 2}).zone, 'dead');

        // At 2x, (120, -120) (~169.7px) is inside the scaled primary wheel (68..264px)
        const inner2x = hitTestRadial(120, -120, slices, subs, {scaleFactor: 2});
        assertEqual(inner2x.zone, 'inner');
        assertEqual(inner2x.sliceIndex, 0);

        // At 2x, (240, -240) (~339.4px) is inside the scaled outer sub-arc (280..408px)
        const outer2x = hitTestRadial(240, -240, slices, subs, {scaleFactor: 2});
        assertEqual(outer2x.zone, 'outer');
        assertEqual(outer2x.subIndex, 1);

        // Beyond scaled outer ring (> 408px) must be 'outside'
        assertEqual(hitTestRadial(m2.outerOuter + 10, 0, slices, subs, {scaleFactor: 2}).zone, 'outside');

        // Scaled canvas clamps cleanly inside a 4K work area
        const wa4k = {x: 0, y: 56, width: 3840, height: 2104};
        const clamped = clampWheelPosition(3830, 2150, m2.canvasSize, wa4k, 24);
        assert(clamped.x + m2.canvasSize <= wa4k.x + wa4k.width - 24);
        assert(clamped.y + m2.canvasSize <= wa4k.y + wa4k.height - 24);
    });
});

describe('Nomon File - uriParser & outputNaming', () => {
    test('parseUriList handles gnome-copied-files, text/uri-list, encoding, and rejects remote schemes', () => {
        const raw = [
            'copy',
            '# comment line',
            'file:///home/user/My%20Photo.jpg',
            'file:///home/user/My%20Photo.jpg',
            'file://localhost/tmp/report.pdf',
            'https://example.com/file.png',
            'file:///bad%ZZescape.txt',
            '',
        ].join('\r\n');

        assertDeepEqual(parseUriList(raw), [
            '/home/user/My Photo.jpg',
            '/tmp/report.pdf',
        ]);
        assertEqual(fileUriToPath('ftp://host/a'), null);
        assertDeepEqual(parseUriArray(['file:///a.png', 'file:///b.pdf', 'file:///a.png']), [
            '/a.png',
            '/b.pdf',
        ]);
    });

    test('parseUriList and extractUrisFromDropSource handle Nautilus DnD payloads, trailing NULs, and uppercase FILE://', () => {
        assertEqual(fileUriToPath('FILE:///home/user/Doc%201.pdf\0'), '/home/user/Doc 1.pdf');
        assertEqual(fileUriToPath('file:///home/user/bad%00name.pdf'), null);

        const withLeadingBlankAndNul = '\r\n  copy\r\nfile:///tmp/one.pdf\r\nfile:///tmp/two.png\0';
        assertDeepEqual(parseUriList(withLeadingBlankAndNul), ['/tmp/one.pdf', '/tmp/two.png']);

        assertDeepEqual(
            extractUrisFromDropSource({uris: ['file:///tmp/a.pdf', 'file:///tmp/b.png']}),
            ['/tmp/a.pdf', '/tmp/b.png']
        );
        assertDeepEqual(
            extractUrisFromDropSource({
                files: [
                    {get_uri: () => 'file:///tmp/photo%201.jpg'},
                    {get_path: () => '/tmp/report.pdf'},
                ],
            }),
            ['/tmp/photo 1.jpg', '/tmp/report.pdf']
        );

        // Falls back to actor when source has no URIs and handles cyclic references safely
        const cyclic = {};
        cyclic._delegate = cyclic;
        assertDeepEqual(
            extractUrisFromDropSource(cyclic, {uri: 'file:///tmp/from-actor.webp'}),
            ['/tmp/from-actor.webp']
        );
    });

    test('extractFileMetadata preserves dotfiles and recognizes compound archive extensions', () => {
        assertDeepEqual(extractFileMetadata('/home/user/.bashrc'), {
            path: '/home/user/.bashrc',
            dir: '/home/user',
            basename: '.bashrc',
            stem: '.bashrc',
            ext: '',
        });
        assertDeepEqual(extractFileMetadata('/tmp/backup.tar.zst'), {
            path: '/tmp/backup.tar.zst',
            dir: '/tmp',
            basename: 'backup.tar.zst',
            stem: 'backup',
            ext: 'tar.zst',
        });
        assertEqual(extractFileMetadata('/dir/PHOTO.JPG').ext, 'jpg');
    });

    test('buildOutputPath generates non-destructive _edited and collision-safe paths', () => {
        assertEqual(
            buildOutputPath({
                inputPath: '/dir/photo.jpg',
                operationType: 'same-format',
                existingNames: ['photo.jpg'],
            }),
            '/dir/photo_edited.jpg'
        );

        assertEqual(
            buildOutputPath({
                inputPath: '/dir/photo.jpg',
                operationType: 'same-format',
                existingNames: ['photo.jpg', 'photo_edited.jpg', 'photo_edited_2.jpg'],
            }),
            '/dir/photo_edited_3.jpg'
        );

        assertEqual(
            buildOutputPath({
                inputPath: '/dir/report.docx',
                operationType: 'convert',
                targetExt: 'pdf',
                existingNames: ['report.docx'],
                preferDirectConversionName: true,
            }),
            '/dir/report.pdf'
        );

        assertEqual(
            buildOutputPath({
                inputPath: '/dir/report.docx',
                operationType: 'convert',
                targetExt: 'pdf',
                existingNames: ['report.docx', 'report.pdf'],
                preferDirectConversionName: true,
            }),
            '/dir/report_edited.pdf'
        );

        assertEqual(
            buildOutputPath({
                inputPath: '/dir/a.pdf',
                operationType: 'merge',
                targetExt: 'pdf',
                existingNames: ['merged_edited.pdf'],
            }),
            '/dir/merged_edited_2.pdf'
        );

        assertEqual(
            buildOutputPath({
                inputPath: '/dir/a.txt',
                operationType: 'archive',
                targetExt: 'tar.zst',
                existingNames: [],
            }),
            '/dir/archive_edited.tar.zst'
        );
    });

    test('sanitizeSuffix, sanitizeExtension, joinPath, and isSafeOutputPath reject traversal', () => {
        assertEqual(sanitizeSuffix('../_bad/\\'), '_bad');
        assertEqual(sanitizeSuffix('   '), '_edited');
        assertEqual(sanitizeExtension('..PDF!'), 'pdf');
        assertEqual(joinPath('/', 'a.txt'), '/a.txt');
        assertEqual(isSafeOutputPath('/dir/a_edited.png', ['/dir/a.png']), true);
        assertEqual(isSafeOutputPath('/dir/a.png', ['/dir/a.png']), false);
        assertEqual(isSafeOutputPath('/dir/../a.png', ['/dir/a.png']), false);
    });
});

describe('Nomon File - toolCapabilities & commandBuilder', () => {
    const ALL_TOOLS = {
        libreoffice: true,
        magick: true,
        convert: true,
        img2pdf: true,
        ffmpeg: true,
        mat2: true,
        exiftool: true,
        qpdf: true,
        gs: true,
        zip: true,
        tar: true,
        zstd: true,
        nice: true,
    };

    test('classifyFiles categorizes single, homogeneous, and mixed selections', () => {
        assertEqual(classifyFiles([]).kind, 'empty');
        assertEqual(classifyFiles(['/a/one.png', '/a/two.webp']).kind, 'image');
        assertEqual(classifyFiles(['/a/doc.docx']).kind, 'document');
        assertEqual(classifyFiles(['/a/vid.mp4']).kind, 'video');
        assertEqual(classifyFiles(['/a/song.flac']).kind, 'audio');
        assertEqual(classifyFiles(['/a/file.pdf']).kind, 'pdf');
        assertEqual(classifyFiles(['/a/file.pdf', '/a/img.png']).allPdfOrImage, true);
    });

    test('buildMenuSlices enables/disables slices based on installed tools and adds Merge PDF for multi PDF/image', () => {
        const slices = buildMenuSlices(['/a/1.pdf', '/a/2.png'], {qpdf: true});
        assert(slices.some(s => s.id === 'merge' && s.enabled));

        const noTools = buildMenuSlices(['/a/doc.docx'], {});
        const convert = noTools.find(s => s.id === 'convert');
        assertEqual(convert.enabled, false);
        assertEqual(convert.missingPackage, 'libreoffice');

        const sha = noTools.find(s => s.id === 'sha256');
        assertEqual(sha.enabled, true);

        const imgNoMagick = buildMenuSlices(['/a/pic.jpg'], {});
        const imgPdf = imgNoMagick.find(s => s.id === 'convert').subActions.find(a => a.targetExt === 'pdf');
        assertEqual(imgPdf.enabled, true);
        assertEqual(imgPdf.tool, 'cairo-pdf');

        const statuses = getToolStatuses({tar: true, zstd: false});
        assertEqual(statuses.find(s => s.id === 'tar').available, false);
    });

    test('commandBuilder applies security hardening flags across all tools', () => {
        const lo = buildLibreOfficeConvert({
            inputPath: '/tmp/in.docx',
            stagingDir: '/tmp/stage',
            profileDir: '/tmp/lo-prof',
            targetExt: 'pdf',
            availableTools: ALL_TOOLS,
        });
        assert(lo.argv.includes('--headless'));
        assert(lo.argv.includes('--norestore'));
        assert(lo.argv.includes('--nolockcheck'));
        assert(lo.argv.includes('-env:UserInstallation=file:///tmp/lo-prof'));
        assert(!lo.argv.includes('--'), 'LibreOffice rejects -- as an unknown option');
        assertEqual(lo.argv.at(-1), '/tmp/in.docx');
        assertEqual(lo.argv[0], 'nice');

        const limits = buildMagickLimitArgs(90);
        assert(limits.includes('memory') && limits.includes('512MiB'));

        const imgConv = buildImageConvert({
            inputPath: '/tmp/a.png',
            stagingOut: '/tmp/stage/a.webp',
            targetExt: 'webp',
            timeoutSec: 60,
            availableTools: ALL_TOOLS,
        });
        assert(imgConv.argv.includes('-limit') && imgConv.argv.includes('-auto-orient'));

        const imgComp = buildImageCompress({
            inputPath: '/tmp/a.jpg',
            stagingOut: '/tmp/stage/a.jpg',
            preset: '1920',
            availableTools: ALL_TOOLS,
        });
        assert(imgComp.argv.includes('1920x1920>'));

        const cairoFallback = buildImageToPdf({
            inputPaths: ['/tmp/a.png'],
            stagingOut: '/tmp/stage/a.pdf',
            availableTools: {},
        });
        assertEqual(cairoFallback.strategy, 'gjs-cairo-pdf');

        const img2pdfPlan = buildImageToPdf({
            inputPaths: ['/tmp/a.png'],
            stagingOut: '/tmp/stage/a.pdf',
            availableTools: ALL_TOOLS,
        });
        assert(img2pdfPlan.argv.includes('img2pdf') && img2pdfPlan.argv.includes('--'));

        const media = buildMediaConvert({
            inputPath: '/tmp/v.mov',
            stagingOut: '/tmp/stage/v.mp4',
            targetExt: 'mp4',
            availableTools: ALL_TOOLS,
        });
        assert(media.argv.includes('-nostdin'));

        // mat2 must be preferred over exiftool/qpdf/ffmpeg
        const mat2Plan = buildStripMetadata({
            inputPath: '/tmp/secret.pdf',
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/out.pdf',
            availableTools: ALL_TOOLS,
        });
        assertEqual(mat2Plan.strategy, 'mat2-staged-copy');
        assertEqual(mat2Plan.tool, 'mat2');

        const exifFallback = buildStripMetadata({
            inputPath: '/tmp/pic.jpg',
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/out.jpg',
            availableTools: {exiftool: true},
        });
        assertEqual(exifFallback.tool, 'exiftool');
        assert(exifFallback.argv.includes('-Orientation'));

        const qpdfFallback = buildStripMetadata({
            inputPath: '/tmp/doc.pdf',
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/out.pdf',
            availableTools: {qpdf: true},
        });
        assertEqual(qpdfFallback.tool, 'qpdf');
        assert(qpdfFallback.argv.includes('--linearize'));

        const gsPdf = buildPdfCompress({
            inputPath: '/tmp/big.pdf',
            stagingOut: '/tmp/stage/small.pdf',
            preset: 'ebook',
            availableTools: ALL_TOOLS,
        });
        assert(gsPdf.argv.includes('-dSAFER'));
        assert(gsPdf.argv.includes('-dPDFSETTINGS=/ebook'));

        const mergePlan = buildMergePdf({
            inputPaths: ['/tmp/1.pdf', '/tmp/2.pdf'],
            stagingOut: '/tmp/stage/merged.pdf',
            availableTools: ALL_TOOLS,
        });
        assert(mergePlan.argv.includes('qpdf') && mergePlan.argv.includes('--pages'));

        // Mixed PDF + image merge converts images into ordered staged PDFs before qpdf merge
        const mixedMerge = buildActionPlan({
            action: {action: 'merge-pdf', targetExt: 'pdf'},
            inputPaths: ['/tmp/a.pdf', '/tmp/cover.png', '/tmp/b.pdf', '/tmp/end.webp'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.pdf',
            availableTools: ALL_TOOLS,
        });
        assertEqual(mixedMerge.strategy, 'mixed-merge-pdf');
        assertEqual(mixedMerge.tool, 'qpdf');
        assertEqual(mixedMerge.imageConversions.length, 2);
        assertEqual(mixedMerge.imageConversions[0].index, 1);
        assertEqual(mixedMerge.imageConversions[0].inputPath, '/tmp/cover.png');
        assertEqual(mixedMerge.imageConversions[0].outputPath, '/tmp/stage/merge-part-1.pdf');
        assertEqual(mixedMerge.imageConversions[1].index, 3);
        assertEqual(mixedMerge.imageConversions[1].inputPath, '/tmp/end.webp');
        assertEqual(mixedMerge.imageConversions[1].outputPath, '/tmp/stage/merge-part-3.pdf');
        assertDeepEqual(mixedMerge.argv, [
            'nice', '-n', '10',
            'qpdf', '--empty', '--pages',
            '/tmp/a.pdf',
            '/tmp/stage/merge-part-1.pdf',
            '/tmp/b.pdf',
            '/tmp/stage/merge-part-3.pdf',
            '--',
            '/tmp/stage/output.pdf',
        ]);

        // Mixed merge without img2pdf uses gjs-cairo-pdf for image steps
        const mixedNoImg2Pdf = buildMergePdf({
            inputPaths: ['/tmp/cover.png', '/tmp/a.pdf'],
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/output.pdf',
            availableTools: {qpdf: true},
        });
        assertEqual(mixedNoImg2Pdf.strategy, 'mixed-merge-pdf');
        assertEqual(mixedNoImg2Pdf.imageConversions[0].plan.strategy, 'gjs-cairo-pdf');

        // Mixed merge without qpdf or with unsupported file types throws clear errors
        assertThrows(() => buildMergePdf({
            inputPaths: ['/tmp/cover.png', '/tmp/a.pdf'],
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/output.pdf',
            availableTools: {img2pdf: true},
        }), 'qpdf is required');
        assertThrows(() => buildMergePdf({
            inputPaths: ['/tmp/a.pdf', '/tmp/notes.txt'],
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/output.pdf',
            availableTools: ALL_TOOLS,
        }), 'Unsupported file type');

        const tarSameDir = buildArchive({
            inputPaths: ['/tmp/a.txt', '/tmp/b.txt'],
            stagingOut: '/tmp/stage/arch.tar.zst',
            targetExt: 'tar.zst',
            availableTools: ALL_TOOLS,
        });
        assert(tarSameDir.argv.includes('--zstd'));
        assert(!tarSameDir.argv.includes('--'), 'tar argv must not contain bare -- before subsequent -C flags');
        assertDeepEqual(
            tarSameDir.argv.slice(tarSameDir.argv.indexOf('tar')),
            [
                'tar', '--force-local', '--zstd', '-cf', '/tmp/stage/arch.tar.zst',
                '-C', '/tmp', '--add-file=a.txt',
                '-C', '/tmp', '--add-file=b.txt',
            ]
        );

        const tarDiffDirs = buildArchive({
            inputPaths: ['/tmp/a.txt', '/var/data/b.txt', '/home/user/c.pdf'],
            stagingOut: '/tmp/stage/multi.tar.zst',
            targetExt: 'tar.zst',
            availableTools: ALL_TOOLS,
        });
        assertDeepEqual(
            tarDiffDirs.argv.slice(tarDiffDirs.argv.indexOf('tar')),
            [
                'tar', '--force-local', '--zstd', '-cf', '/tmp/stage/multi.tar.zst',
                '-C', '/tmp', '--add-file=a.txt',
                '-C', '/var/data', '--add-file=b.txt',
                '-C', '/home/user', '--add-file=c.pdf',
            ]
        );

        const tarDashNames = buildArchive({
            inputPaths: ['/tmp/-flag.txt', '/var/--double-dash.txt'],
            stagingOut: '/tmp/stage/dash.tar.zst',
            targetExt: 'tar.zst',
            availableTools: ALL_TOOLS,
        });
        assertDeepEqual(
            tarDashNames.argv.slice(tarDashNames.argv.indexOf('tar')),
            [
                'tar', '--force-local', '--zstd', '-cf', '/tmp/stage/dash.tar.zst',
                '-C', '/tmp', '--add-file=-flag.txt',
                '-C', '/var', '--add-file=--double-dash.txt',
            ]
        );

        const zipPlan = buildArchive({
            inputPaths: ['/tmp/a.txt'],
            stagingOut: '/tmp/stage/arch.zip',
            targetExt: 'zip',
            availableTools: ALL_TOOLS,
        });
        assert(zipPlan.argv.includes('zip') && zipPlan.argv.includes('--'));

        assertThrows(() => buildActionPlan({
            action: {action: 'unknown'},
            inputPaths: ['/tmp/a.txt'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/out.txt',
            availableTools: ALL_TOOLS,
        }), 'Unknown action');
    });

    test('commandBuilder hardens ImageMagick, FFmpeg, LibreOffice, mat2, and qpdf against injection', () => {
        // 1. ImageMagick: guard '-', '@', ':', '[' inputs by staging to a clean path
        const dangerousMagickInputs = [
            '-resize.png',
            '/tmp/-evil.png',
            '@/etc/passwd',
            'ephemeral:/tmp/secret.png',
            '/tmp/photo:1.png',
            '/tmp/frame[0].png',
        ];
        for (const badInput of dangerousMagickInputs) {
            const conv = buildImageConvert({
                inputPath: badInput,
                stagingOut: '/tmp/stage/output.webp',
                targetExt: 'webp',
                availableTools: ALL_TOOLS,
            });
            assert(Boolean(conv.stagedInputCopy), `buildImageConvert must stage dangerous path: ${badInput}`);
            assert(conv.stagedInputCopy.startsWith('/tmp/stage/input'), 'staged copy must live inside staging dir');
            assert(!conv.argv.includes(badInput), `buildImageConvert argv must not contain raw dangerous path: ${badInput}`);
            assert(conv.argv.includes(conv.stagedInputCopy), 'buildImageConvert argv must reference stagedInputCopy');

            const comp = buildImageCompress({
                inputPath: badInput,
                stagingOut: '/tmp/stage/output.jpg',
                preset: 'web',
                availableTools: ALL_TOOLS,
            });
            assert(Boolean(comp.stagedInputCopy), `buildImageCompress must stage dangerous path: ${badInput}`);
            assert(!comp.argv.includes(badInput), `buildImageCompress argv must not contain raw dangerous path: ${badInput}`);
            assert(comp.argv.includes(comp.stagedInputCopy), 'buildImageCompress argv must reference stagedInputCopy');
        }

        // Safe absolute path passes directly without unnecessary staged copy
        const safeImg = buildImageConvert({
            inputPath: '/tmp/normal-photo.png',
            stagingOut: '/tmp/stage/output.webp',
            targetExt: 'webp',
            availableTools: ALL_TOOLS,
        });
        assertEqual(safeImg.stagedInputCopy, undefined);
        assert(safeImg.argv.includes('/tmp/normal-photo.png'));

        // 2. FFmpeg: -protocol_whitelist file must precede -i in both convert and strip-metadata
        const mediaConv = buildMediaConvert({
            inputPath: '/tmp/clip.mp4',
            stagingOut: '/tmp/stage/clip.webm',
            targetExt: 'webm',
            availableTools: ALL_TOOLS,
        });
        const protoIdxConv = mediaConv.argv.indexOf('-protocol_whitelist');
        const inputIdxConv = mediaConv.argv.indexOf('-i');
        assert(protoIdxConv !== -1 && mediaConv.argv[protoIdxConv + 1] === 'file', 'buildMediaConvert must set -protocol_whitelist file');
        assert(protoIdxConv < inputIdxConv, '-protocol_whitelist file must appear before -i in buildMediaConvert');

        const ffmpegStrip = buildStripMetadata({
            inputPath: '/tmp/clip.mp4',
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/out.mp4',
            availableTools: {ffmpeg: true},
        });
        const protoIdxStrip = ffmpegStrip.argv.indexOf('-protocol_whitelist');
        const inputIdxStrip = ffmpegStrip.argv.indexOf('-i');
        assert(protoIdxStrip !== -1 && ffmpegStrip.argv[protoIdxStrip + 1] === 'file', 'buildStripMetadata (ffmpeg) must set -protocol_whitelist file');
        assert(protoIdxStrip < inputIdxStrip, '-protocol_whitelist file must appear before -i in buildStripMetadata');

        // 3. LibreOffice: guard leading-dash paths (LibreOffice rejects `--`) and URI-encode profileDir
        const loEncoded = buildLibreOfficeConvert({
            inputPath: '-leading-dash.docx',
            stagingDir: '/tmp/stage',
            profileDir: '/tmp/lo prof#1?x=1%20',
            targetExt: 'pdf',
            availableTools: ALL_TOOLS,
        });
        assert(
            loEncoded.argv.includes('-env:UserInstallation=file:///tmp/lo%20prof%231%3Fx%3D1%2520'),
            'LibreOffice UserInstallation must URI-encode profileDir'
        );
        assert(!loEncoded.argv.includes('--'), 'LibreOffice rejects -- as an unknown option');
        assertEqual(loEncoded.argv.at(-1), './-leading-dash.docx', 'LibreOffice must prefix leading-dash inputPath with ./');

        // 4. mat2: -- before stagedInputCopy
        const mat2Hardened = buildStripMetadata({
            inputPath: '/tmp/-dash-secret.pdf',
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/out.pdf',
            availableTools: {mat2: true},
        });
        const mat2TermIdx = mat2Hardened.argv.indexOf('--');
        assert(
            mat2TermIdx !== -1 && mat2Hardened.argv[mat2TermIdx + 1] === mat2Hardened.stagedInputCopy,
            'mat2 must pass -- immediately before stagedInputCopy'
        );

        // 5. qpdf --pages: guard dash-prefixed and @-prefixed paths
        const qpdfDash = buildMergePdf({
            inputPaths: ['-decrypt.pdf', '@args.pdf', '/tmp/ok.pdf'],
            stagingOut: '/tmp/stage/merged.pdf',
            availableTools: {qpdf: true},
        });
        assertDeepEqual(qpdfDash.argv, [
            'qpdf', '--empty', '--pages',
            './-decrypt.pdf',
            './@args.pdf',
            '/tmp/ok.pdf',
            '--',
            '/tmp/stage/merged.pdf',
        ]);

        const qpdfMixedDash = buildMergePdf({
            inputPaths: ['-evil.pdf', '/tmp/pic.png'],
            stagingDir: '/tmp/stage',
            stagingOut: '/tmp/stage/merged.pdf',
            availableTools: {qpdf: true, img2pdf: true},
        });
        assertDeepEqual(qpdfMixedDash.argv, [
            'qpdf', '--empty', '--pages',
            './-evil.pdf',
            '/tmp/stage/merge-part-1.pdf',
            '--',
            '/tmp/stage/merged.pdf',
        ]);
    });
});

describe('Nomon File - triggerPolicy & layering', () => {
    const MASKS = {
        superMask: 1 << 6,
        ctrlMask: 1 << 2,
        shiftMask: 1 << 0,
        altMask: 1 << 3,
    };

    test('matchesTriggerModifier matches exact configured preset ignoring unrelated bits', () => {
        const numLockBit = 1 << 4;
        assertEqual(DEFAULT_MODIFIER_PRESET, 'ctrl-shift');
        assertEqual(normalizeModifierPreset('invalid'), 'ctrl-shift');
        assertEqual(normalizeModifierPreset(''), 'ctrl-shift');
        assertEqual(normalizeModifierPreset(null), 'ctrl-shift');
        assertEqual(normalizeModifierPreset(undefined), 'ctrl-shift');
        assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, MASKS.superMask | numLockBit, 'super', MASKS), true);
        assertEqual(isTriggerButtonPress(1, MASKS.superMask, 'super', MASKS), false);
        assertEqual(matchesTriggerModifier(MASKS.superMask | MASKS.shiftMask, 'super', MASKS), false);
        assertEqual(matchesTriggerModifier(MASKS.ctrlMask | MASKS.shiftMask, 'ctrl-shift', MASKS), true);
        assertEqual(matchesTriggerModifier(MASKS.altMask | MASKS.shiftMask, 'alt-shift', MASKS), true);
        assertEqual(matchesTriggerModifier(MASKS.ctrlMask | MASKS.altMask, 'ctrl-alt', MASKS), true);
    });

    test('GSettings schema defaults trigger-modifier to ctrl-shift while keeping super selectable', async () => {
        const schemaXml = await readTextFile('extensions/file/schemas/org.gnome.shell.extensions.nomon-file.gschema.xml');
        const keyMatch = schemaXml.match(/<key\s+name="trigger-modifier"[\s\S]*?<\/key>/);
        assert(keyMatch !== null, 'Expected trigger-modifier key in nomon-file GSettings schema');
        const keyXml = keyMatch[0];
        assert(
            /<default>\s*'ctrl-shift'\s*<\/default>/.test(keyXml),
            'trigger-modifier GSettings default must be ctrl-shift to avoid Mutter Super+Right-Click conflict'
        );
        assert(
            /<choice\s+value="super"\s*\/>/.test(keyXml),
            'trigger-modifier GSettings choices must retain super option'
        );
        assert(
            /<choice\s+value="ctrl-shift"\s*\/>/.test(keyXml),
            'trigger-modifier GSettings choices must include ctrl-shift option'
        );
    });

    test('hasMutterSuperRightClickConflict handles missing schema, conflicting, and non-conflicting Mutter settings', () => {
        assertEqual(
            hasMutterSuperRightClickConflict({schemaSource: {lookup: () => null}}),
            true,
            'Missing Mutter schema should safely default to showing conflict warning'
        );
        assertEqual(
            hasMutterSuperRightClickConflict({
                wmSettings: {
                    get_string: () => '<Super>',
                    get_boolean: () => true,
                },
            }),
            true,
            'Default Mutter <Super> + resize-with-right-button=true must report conflict'
        );
        assertEqual(
            hasMutterSuperRightClickConflict({
                wmSettings: {
                    get_string: () => '<super>',
                    get_boolean: () => true,
                },
            }),
            true,
            'Case-insensitive <super> + resize-with-right-button=true must report conflict'
        );
        assertEqual(
            hasMutterSuperRightClickConflict({
                wmSettings: {
                    get_string: () => '<Alt>',
                    get_boolean: () => true,
                },
            }),
            false,
            'Non-Super mouse-button-modifier must not report conflict'
        );
        assertEqual(
            hasMutterSuperRightClickConflict({
                wmSettings: {
                    get_string: () => '<Super>',
                    get_boolean: () => false,
                },
            }),
            false,
            'Disabled resize-with-right-button must not report conflict'
        );
        assertEqual(
            hasMutterSuperRightClickConflict({
                wmSettings: {
                    get_string: () => {
                        throw new Error('unreadable');
                    },
                    get_boolean: () => false,
                },
            }),
            true,
            'Errors reading Mutter settings should safely default to showing conflict warning'
        );
    });

    test('fileSettingsPage shows Mutter conflict warning only for super when conflicting and enforces layering/markup rules', async () => {
        const pageSrc = await readTextFile('tools/manager/ui/settings/fileSettingsPage.js');
        assert(
            !/import\s+[\s\S]*?from\s+['"][^'"]*\/services\//.test(pageSrc),
            'fileSettingsPage.js must not import from services/'
        );
        assert(
            /const\s+TRIGGER_MODIFIER_OPTIONS\s*=\s*\[\s*\{\s*id:\s*'ctrl-shift'/.test(pageSrc),
            'TRIGGER_MODIFIER_OPTIONS must list ctrl-shift first to match bindComboRow fallback'
        );
        assert(
            /const\s+triggerConflictRow\s*=\s*new\s+Adw\.ActionRow\(\{[\s\S]*?use_markup:\s*false/.test(pageSrc),
            'fileSettingsPage.js triggerConflictRow must set use_markup: false'
        );

        if (!Gtk.init_check() || !Gdk.Display.get_default())
            return;
        if (typeof Adw.init === 'function')
            Adw.init();

        const createMockSettings = initial => {
            const store = new Map(Object.entries(initial));
            const listeners = new Map();
            let nextId = 1;
            const emit = key => {
                for (const entry of listeners.values()) {
                    if (entry.signal === `changed::${key}`)
                        entry.cb();
                }
            };
            return {
                settings_schema: {has_key: () => true},
                get_boolean: key => Boolean(store.get(key) ?? false),
                set_boolean: (key, val) => {
                    store.set(key, Boolean(val));
                    emit(key);
                },
                get_int: key => Number(store.get(key) ?? 0),
                set_int: (key, val) => {
                    store.set(key, Math.round(Number(val)));
                    emit(key);
                },
                get_string: key => String(store.get(key) ?? ''),
                set_string: (key, val) => {
                    store.set(key, String(val));
                    emit(key);
                },
                get_strv: key => (Array.isArray(store.get(key)) ? [...store.get(key)] : []),
                set_strv: (key, val) => {
                    store.set(key, Array.isArray(val) ? [...val] : []);
                    emit(key);
                },
                connect: (signal, cb) => {
                    const id = nextId++;
                    listeners.set(id, {signal, cb});
                    return id;
                },
                disconnect: id => listeners.delete(id),
                _listenerCount: () => listeners.size,
            };
        };

        const findWidgets = (root, predicate, out = []) => {
            if (!root)
                return out;
            if (predicate(root))
                out.push(root);
            let child = root.get_first_child?.();
            while (child) {
                findWidgets(child, predicate, out);
                child = child.get_next_sibling?.();
            }
            return out;
        };

        const baseInitial = {
            'toggle-file-shortcut': ['<Super><Shift>f'],
            'trigger-modifier': 'ctrl-shift',
            'enable-drag-drop-capsule': true,
            'output-suffix': '_edited',
            'prefer-direct-conversion-name': true,
            'image-resize-preset': 'web',
            'pdf-compress-preset': 'ebook',
            'video-compress-preset': '720p',
            'command-timeout-seconds': 120,
            'max-file-size-mb': 512,
            'notify-tool-updates': true,
            'nautilus-integration-enabled': false,
            'custom-workflows-json': '[]',
        };

        // 1. Conflicting Mutter config (or missing schema fallback): hidden for ctrl-shift, visible for super
        const tracker1 = new ResourceTracker();
        const settings1 = createMockSettings(baseInitial);
        const built1 = buildFileSettingsPage({
            extension: {name: 'Nomon File'},
            settings: settings1,
            tracker: tracker1,
            detectMutterConflict: () => hasMutterSuperRightClickConflict({schemaSource: {lookup: () => null}}),
        });
        const conflictRows1 = findWidgets(
            built1.widget,
            w => w instanceof Adw.ActionRow && (w.title === 'Conflicts with Mutter Window Resize')
        );
        assertEqual(conflictRows1.length, 1, 'Expected exactly one Mutter conflict warning ActionRow');
        assertEqual(conflictRows1[0].use_markup, false, 'Conflict warning row must disable Pango markup');
        assertEqual(conflictRows1[0].visible, false, 'Warning row must be hidden when ctrl-shift is selected');

        settings1.set_string('trigger-modifier', 'super');
        assertEqual(conflictRows1[0].visible, true, 'Warning row must be visible when super is selected with conflict');

        settings1.set_string('trigger-modifier', 'ctrl-shift');
        assertEqual(conflictRows1[0].visible, false, 'Warning row must hide again when switching back to ctrl-shift');

        tracker1.dispose();
        assertEqual(settings1._listenerCount(), 0, 'Expected zero leaked settings listeners after dispose');

        // 2. Non-conflicting Mutter config: stays hidden even when super is selected
        const tracker2 = new ResourceTracker();
        const settings2 = createMockSettings({...baseInitial, 'trigger-modifier': 'super'});
        const built2 = buildFileSettingsPage({
            extension: {name: 'Nomon File'},
            settings: settings2,
            tracker: tracker2,
            detectMutterConflict: () => false,
        });
        const conflictRows2 = findWidgets(
            built2.widget,
            w => w instanceof Adw.ActionRow && (w.title === 'Conflicts with Mutter Window Resize')
        );
        assertEqual(conflictRows2.length, 1, 'Expected conflict warning ActionRow in non-conflicting case');
        assertEqual(conflictRows2[0].visible, false, 'Warning row must remain hidden when Mutter does not conflict');

        tracker2.dispose();
        assertEqual(settings2._listenerCount(), 0, 'Expected zero leaked settings listeners after dispose');
    });

    test('matchesTriggerModifier accepts SUPER_MASK-only, MOD4_MASK-only, and combined SUPER_MASK|MOD4_MASK while rejecting extra modifiers', async () => {
        const SUPER_MASK = 0x4000000;
        const MOD4_MASK = 0x40;
        const CTRL_MASK = 1 << 2;
        const SHIFT_MASK = 1 << 0;
        const ALT_MASK = 1 << 3;
        const CAPS_LOCK_MASK = 1 << 1;

        const splitMasks = {
            superMask: SUPER_MASK,
            mod4Mask: MOD4_MASK,
            ctrlMask: CTRL_MASK,
            shiftMask: SHIFT_MASK,
            altMask: ALT_MASK,
        };
        const combinedMasks = {
            superMask: SUPER_MASK | MOD4_MASK,
            ctrlMask: CTRL_MASK,
            shiftMask: SHIFT_MASK,
            altMask: ALT_MASK,
        };

        for (const masks of [splitMasks, combinedMasks]) {
            // Single-bit and dual-bit Super/Mod4 pointer events all match 'super'
            assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, SUPER_MASK, 'super', masks), true);
            assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, MOD4_MASK, 'super', masks), true);
            assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, SUPER_MASK | MOD4_MASK, 'super', masks), true);
            assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, MOD4_MASK | CAPS_LOCK_MASK, 'super', masks), true);
            assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, SUPER_MASK | CAPS_LOCK_MASK, 'super', masks), true);

            // Non-matching cases for 'super': no modifiers, wrong button, or extra Ctrl/Shift/Alt
            assertEqual(matchesTriggerModifier(0, 'super', masks), false);
            assertEqual(matchesTriggerModifier(CAPS_LOCK_MASK, 'super', masks), false);
            assertEqual(isTriggerButtonPress(1, SUPER_MASK, 'super', masks), false);
            assertEqual(matchesTriggerModifier(SUPER_MASK | CTRL_MASK, 'super', masks), false);
            assertEqual(matchesTriggerModifier(MOD4_MASK | SHIFT_MASK, 'super', masks), false);
            assertEqual(matchesTriggerModifier(SUPER_MASK | MOD4_MASK | ALT_MASK, 'super', masks), false);

            // Other presets still require exact modifiers and reject Super or Mod4
            assertEqual(matchesTriggerModifier(CTRL_MASK | SHIFT_MASK, 'ctrl-shift', masks), true);
            assertEqual(matchesTriggerModifier(CTRL_MASK | SHIFT_MASK | SUPER_MASK, 'ctrl-shift', masks), false);
            assertEqual(matchesTriggerModifier(CTRL_MASK | SHIFT_MASK | MOD4_MASK, 'ctrl-shift', masks), false);
            assertEqual(matchesTriggerModifier(CTRL_MASK, 'ctrl-shift', masks), false);
            assertEqual(matchesTriggerModifier(ALT_MASK | SHIFT_MASK | MOD4_MASK, 'alt-shift', masks), false);
            assertEqual(matchesTriggerModifier(CTRL_MASK | ALT_MASK | SUPER_MASK, 'ctrl-alt', masks), false);
        }

        // Zero super masks safely reject 'super'
        assertEqual(matchesTriggerModifier(SUPER_MASK | MOD4_MASK, 'super', {
            superMask: 0,
            mod4Mask: 0,
            ctrlMask: CTRL_MASK,
            shiftMask: SHIFT_MASK,
            altMask: ALT_MASK,
        }), false);

        const serviceSrc = await readTextFile('extensions/file/services/triggerService.js');
        assert(
            serviceSrc.includes('superMask: Clutter.ModifierType.SUPER_MASK') &&
            serviceSrc.includes('mod4Mask: Clutter.ModifierType.MOD4_MASK'),
            'triggerService.js must pass SUPER_MASK and MOD4_MASK in getModifierMasks()'
        );
    });

    test('validateToggleShortcut accepts valid accelerators, empty disable value, and rejects malformed strings', async () => {
        assertEqual(DEFAULT_TOGGLE_SHORTCUT, '<Super><Shift>f');
        assertDeepEqual(validateToggleShortcut(''), {valid: true, normalized: '', reason: null});
        assertDeepEqual(validateToggleShortcut('   '), {valid: true, normalized: '', reason: null});
        assertDeepEqual(validateToggleShortcut('<Super><Shift>f'), {
            valid: true,
            normalized: '<Super><Shift>f',
            reason: null,
        });
        assertDeepEqual(validateToggleShortcut(' <Ctrl><Alt>e '), {
            valid: true,
            normalized: '<Ctrl><Alt>e',
            reason: null,
        });

        assertEqual(validateToggleShortcut('f').valid, false);
        assertEqual(validateToggleShortcut('<Unknown>f').valid, false);
        assertEqual(validateToggleShortcut('<Super><Super>f').valid, false);
        assertEqual(validateToggleShortcut('<Super> f').valid, false);
        assertEqual(validateToggleShortcut(null).valid, false);
        assertEqual(validateToggleShortcut('<Super><Shift>f', {
            parseAccelerator: () => [false, 0, 0],
        }).valid, false);
        assertEqual(validateToggleShortcut('<Super><Shift>f', {
            parseAccelerator: () => [true, 102, 5],
        }).valid, true);

        const [schemaSrc, serviceSrc, extSrc] = await Promise.all([
            readTextFile('extensions/file/schemas/org.gnome.shell.extensions.nomon-file.gschema.xml'),
            readTextFile('extensions/file/services/fileKeybindingService.js'),
            readTextFile('extensions/file/extension.js'),
        ]);
        assert(
            schemaSrc.includes('name="toggle-file-shortcut"') &&
            schemaSrc.includes('&lt;Super&gt;&lt;Shift&gt;f'),
            'gschema must declare toggle-file-shortcut with default <Super><Shift>f'
        );
        assert(
            serviceSrc.includes('addKeybinding') &&
            serviceSrc.includes('removeKeybinding') &&
            serviceSrc.includes('addCleanup'),
            'fileKeybindingService.js must register and clean up keybinding via ResourceTracker'
        );
        assert(
            extSrc.includes('FileKeybindingService'),
            'extension.js must wire FileKeybindingService'
        );
    });

    test('enforces strict unidirectional architecture inside extensions/file/', async () => {
        const [logicFiles, serviceFiles, uiFiles] = await Promise.all([
            listDirectory('extensions/file/logic'),
            listDirectory('extensions/file/services'),
            listDirectory('extensions/file/ui'),
        ]);

        assert(logicFiles.length >= 6);
        assert(serviceFiles.length >= 6);
        assert(uiFiles.length >= 3);

        for (const f of logicFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/file/logic/${f}`);
            assert(!/from\s+['"](gi:\/\/|\.\.\/ui\/|\.\.\/services\/)/.test(src), `logic/${f} must remain pure`);
        }
        for (const f of serviceFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/file/services/${f}`);
            assert(!/from\s+['"]\.\.\/ui\//.test(src), `services/${f} must not import ui/`);
        }
        for (const f of uiFiles.filter(n => n.endsWith('.js'))) {
            const src = await readTextFile(`extensions/file/ui/${f}`);
            assert(!/from\s+['"]\.\.\/services\//.test(src), `ui/${f} must not import services/`);
        }
    });

    test('fileMenuController, radialMenuView, and dropCapsuleView delegate modal/chrome/positioning to shared/popupModal.js', async () => {
        const [menuSrc, radialSrc, capsuleSrc, sharedSrc] = await Promise.all([
            readTextFile('extensions/file/ui/fileMenuController.js'),
            readTextFile('extensions/file/ui/radialMenuView.js'),
            readTextFile('extensions/file/ui/dropCapsuleView.js'),
            readTextFile('shared/popupModal.js'),
        ]);

        assert(
            menuSrc.includes("from '../lib/shared/popupModal.js'") &&
            menuSrc.includes('new PopupModalSession(') &&
            menuSrc.includes('getWorkAreaAtPoint('),
            'fileMenuController must delegate modal grab and monitor lookup to ../lib/shared/popupModal.js'
        );
        assert(
            menuSrc.includes('overview: Main.overview') &&
            menuSrc.includes('layoutManager: Main.layoutManager') &&
            menuSrc.includes('dismissOnFocusLoss: true') &&
            menuSrc.includes('if (!this._modal.acquire())') &&
            menuSrc.includes("reason: 'modal-unavailable'"),
            'fileMenuController must wire overview/layoutManager transitions, dismissOnFocusLoss, and close on modal acquire failure'
        );
        assert(
            radialSrc.includes("from '../lib/shared/popupModal.js'") &&
            radialSrc.includes('animatePopupOpen(') &&
            radialSrc.includes('animatePopupClose(') &&
            radialSrc.includes('mountTopChromeActor(') &&
            radialSrc.includes('destroyTopChromeActor('),
            'radialMenuView must delegate chrome and GPU animations to ../lib/shared/popupModal.js'
        );
        assert(
            capsuleSrc.includes("from '../lib/shared/popupModal.js'") &&
            capsuleSrc.includes('getWorkAreaAtPoint(') &&
            capsuleSrc.includes('clampRectToWorkArea(') &&
            capsuleSrc.includes('mountTopChromeActor(') &&
            capsuleSrc.includes('destroyTopChromeActor('),
            'dropCapsuleView must delegate work-area clamping, chrome, and animations to ../lib/shared/popupModal.js'
        );

        // Shared module enforces 2-arg ResourceTracker.disconnect, Mtk.Rectangle lookup, and TOUCH_BEGIN
        assert(
            sharedSrc.includes('this._tracker.disconnect(this._stage, this._stageCaptureId)'),
            'shared/popupModal.js must pass stage to ResourceTracker.disconnect'
        );
        assert(
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(sharedSrc) &&
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(menuSrc),
            'shared/popupModal.js and fileMenuController must not call 1-arg ResourceTracker.disconnect(id)'
        );
        assert(
            sharedSrc.includes('new Mtk.Rectangle(') && sharedSrc.includes('get_monitor_index_for_rect'),
            'shared/popupModal.js must use display.get_monitor_index_for_rect with Mtk.Rectangle'
        );

        for (const [name, src] of [
            ['fileMenuController', menuSrc],
            ['dropCapsuleView', capsuleSrc],
            ['shared/popupModal', sharedSrc],
        ]) {
            assert(
                !src.includes('findMonitorIndexForRect'),
                `${name} must not call removed findMonitorIndexForRect`
            );
        }
    });

    test('fileProcessorService avoids forbidden gi://Gdk and gi://Gtk imports and uses Cairo.PDFSurface', async () => {
        const src = await readTextFile('extensions/file/services/fileProcessorService.js');

        assert(!/from\s+['"]gi:\/\/Gdk['"]/.test(src), 'fileProcessorService must not import gi://Gdk');
        assert(!/from\s+['"]gi:\/\/Gtk['"]/.test(src), 'fileProcessorService must not import gi://Gtk');
        assert(!src.includes('cairo_set_source_pixbuf'), 'fileProcessorService must not call removed Gdk.cairo_set_source_pixbuf');
        assert(src.includes('new Cairo.PDFSurface('), 'fileProcessorService must use Cairo.PDFSurface');
        assert(src.includes('Cairo.ImageSurface.createFromPNG('), 'fileProcessorService must load staged PNG into Cairo.ImageSurface');
        assert(
            src.includes('Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION'),
            'fileProcessorService must use PRIVATE | REPLACE_DESTINATION when creating staged PNGs'
        );
        assert(
            !src.includes('.nomon-pdf-page-'),
            'renderImagesToPdfAsync must not write predictable .nomon-pdf-page-N.png files in shared /tmp'
        );
        assert(
            src.includes('isSafeTempCleanupDir') && src.includes("includes('..')"),
            'fileProcessorService must enforce trailing-slash tmpRoot check and reject .. segments before cleanup'
        );
        assert(
            !src.includes("['rm', '-rf'") && !src.includes('"rm", "-rf"'),
            'fileProcessorService must not spawn rm -rf subprocesses for temp cleanup'
        );
        assert(
            /query_info_async\([\s\S]*?Gio\.FileQueryInfoFlags\.NOFOLLOW_SYMLINKS/.test(src) &&
            /enumerate_children_async\([\s\S]*?Gio\.FileQueryInfoFlags\.NOFOLLOW_SYMLINKS/.test(src),
            'fileProcessorService recursive delete must pass NOFOLLOW_SYMLINKS to both query_info_async and enumerate_children_async'
        );
    });

    test('fileProcessorService cleanupTempDirs recursively removes nested dirs and unlinks symlinks without following them', async () => {
        const {cleanupTempDirs, isSafeTempCleanupDir} = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-cleanup-test-XXXXXX');
        const safeRoot = GLib.build_filenamev([baseTmp, 'tmp-root']);
        const outsideDir = GLib.build_filenamev([baseTmp, 'outside-target']);
        const outsideSentinel = GLib.build_filenamev([outsideDir, 'keep.txt']);
        const stagingDir = GLib.build_filenamev([safeRoot, 'nomon-file-stage']);
        const nestedDir = GLib.build_filenamev([stagingDir, 'nested', 'deep']);
        const nestedFile = GLib.build_filenamev([nestedDir, 'artifact.txt']);
        const childSymlink = GLib.build_filenamev([stagingDir, 'link-to-outside']);
        const topLevelSymlink = GLib.build_filenamev([safeRoot, 'nomon-file-top-link']);

        try {
            // Defense-in-depth validation on isSafeTempCleanupDir
            assertEqual(isSafeTempCleanupDir(stagingDir, safeRoot), true);
            assertEqual(isSafeTempCleanupDir(safeRoot, safeRoot), false);
            assertEqual(isSafeTempCleanupDir(outsideDir, safeRoot), false);
            assertEqual(isSafeTempCleanupDir(`${safeRoot}/../outside-target`, safeRoot), false);
            assertEqual(isSafeTempCleanupDir(`${safeRoot}/bad\0dir`, safeRoot), false);

            GLib.mkdir_with_parents(outsideDir, 0o700);
            GLib.file_set_contents(outsideSentinel, 'preserve-me');
            GLib.mkdir_with_parents(nestedDir, 0o700);
            GLib.file_set_contents(nestedFile, 'temp-data');
            Gio.File.new_for_path(childSymlink).make_symbolic_link(outsideDir, null);
            Gio.File.new_for_path(topLevelSymlink).make_symbolic_link(outsideDir, null);

            await cleanupTempDirs([stagingDir, topLevelSymlink, outsideDir], safeRoot);

            assertEqual(
                Gio.File.new_for_path(stagingDir).query_exists(null),
                false,
                'stagingDir and all nested children must be deleted'
            );

            let topLinkExists = true;
            try {
                Gio.File.new_for_path(topLevelSymlink).query_info(
                    'standard::type',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null
                );
            } catch {
                topLinkExists = false;
            }
            assertEqual(topLinkExists, false, 'top-level symlink inside tmpRoot must be unlinked');

            assertEqual(
                Gio.File.new_for_path(outsideDir).query_exists(null),
                true,
                'outside directory targeted by symlinks and rejected by isSafeTempCleanupDir must remain intact'
            );
            assertEqual(
                Gio.File.new_for_path(outsideSentinel).query_exists(null),
                true,
                'sentinel file inside symlink target directory must never be deleted'
            );
        } finally {
            await cleanupTempDirs([outsideDir, safeRoot], baseTmp);
            try {
                Gio.File.new_for_path(baseTmp).delete(null);
            } catch {
                // Ignore cleanup error
            }
        }
    });

    test('DbusTriggerService caps OpenForUris array length and validates entries', () => {
        assertEqual(MAX_DBUS_URIS, 64);
        assertEqual(MAX_DBUS_URI_LENGTH, 4096);

        // Non-array returns empty
        assertDeepEqual(sanitizeDbusUris(null), []);
        assertDeepEqual(sanitizeDbusUris('file:///a.png'), []);

        // Filters non-strings, empty/whitespace, and oversized entries
        const tooLong = `file:///${'a'.repeat(MAX_DBUS_URI_LENGTH)}`;
        const exactLimit = `file:///${'b'.repeat(MAX_DBUS_URI_LENGTH - 'file:///'.length)}`;
        assertDeepEqual(
            sanitizeDbusUris([
                '',
                '   ',
                42,
                null,
                tooLong,
                exactLimit,
                '  file:///tmp/ok.png  ',
            ]),
            [exactLimit, 'file:///tmp/ok.png']
        );

        // Caps at MAX_DBUS_URIS
        const many = Array.from({length: 100}, (_, i) => `file:///tmp/file-${i}.png`);
        const capped = sanitizeDbusUris(many);
        assertEqual(capped.length, MAX_DBUS_URIS);
        assertEqual(capped[0], 'file:///tmp/file-0.png');
        assertEqual(capped[MAX_DBUS_URIS - 1], `file:///tmp/file-${MAX_DBUS_URIS - 1}.png`);

        // Verify OpenForUris method enforces validation without invoking callback on empty/invalid input
        const received = [];
        const fakeInstance = Object.create(DbusTriggerService.prototype);
        fakeInstance._onOpenForUris = uris => received.push(uris);

        fakeInstance.OpenForUris(['', '   ', tooLong]);
        assertEqual(received.length, 0);

        fakeInstance.OpenForUris(many);
        assertEqual(received.length, 1);
        assertEqual(received[0].length, MAX_DBUS_URIS);
    });

    test('radial submenu keyboard navigation returns to root on Escape, Backspace, and Left', async () => {
        const slices = [
            {id: 'convert', subActions: [{id: 'pdf'}, {id: 'png'}, {id: 'webp'}]},
            {id: 'compress', subActions: [{id: 'web'}, {id: 'half'}]},
            {id: 'sha256', subActions: []},
        ];

        // Inside submenu: Escape, Backspace, and Left all exit back to parent root slice
        for (const backKey of ['escape', 'backspace', 'left']) {
            const res = resolveRadialKeyAction(
                {activeSliceIndex: 0, hoveredSubIndex: 1, busy: false},
                backKey,
                slices
            );
            assertDeepEqual(res, {type: 'exit-submenu', sliceIndex: 0, subIndex: -1});
        }

        // Inside submenu: Right/Down/Tab cycle forward, Up/Shift-Tab cycle backward
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: 1, busy: false}, 'right', slices),
            {type: 'select-sub', sliceIndex: 0, subIndex: 2}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: 0, busy: false}, 'up', slices),
            {type: 'select-sub', sliceIndex: 0, subIndex: 2}
        );

        // At root menu: Escape dismisses, Left moves to previous slice, Backspace is noop
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: -1, busy: false}, 'escape', slices),
            {type: 'dismiss'}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: -1, busy: false}, 'left', slices),
            {type: 'select-slice', sliceIndex: 2, subIndex: -1}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: -1, busy: false}, 'backspace', slices),
            {type: 'noop'}
        );

        // Verify radialMenuView wires Escape, BackSpace, and Left through resolveRadialKeyAction
        const viewSrc = await readTextFile('extensions/file/ui/radialMenuView.js');
        assert(viewSrc.includes('resolveRadialKeyAction'), 'radialMenuView must delegate to resolveRadialKeyAction');
        assert(viewSrc.includes('Clutter.KEY_Escape'), 'radialMenuView must handle Clutter.KEY_Escape');
        assert(viewSrc.includes('Clutter.KEY_BackSpace'), 'radialMenuView must handle Clutter.KEY_BackSpace');
        assert(viewSrc.includes('Clutter.KEY_Left'), 'radialMenuView must handle Clutter.KEY_Left');
    });

    test('radial keyboard Right enters submenu for slices with enabled subActions and advances otherwise', async () => {
        const slices = [
            {
                id: 'convert',
                label: 'Convert',
                enabled: true,
                directAction: null,
                subActions: [
                    {id: 'pdf', label: 'PDF', enabled: false, missingPackage: 'imagemagick'},
                    {id: 'png', label: 'PNG', enabled: true},
                    {id: 'webp', label: 'WEBP', enabled: true},
                ],
            },
            {
                id: 'compress',
                label: 'Compress',
                enabled: true,
                directAction: {id: 'compress-web', label: 'Compress', action: 'compress-image', enabled: true},
                subActions: [
                    {id: 'web', label: 'Web', enabled: true},
                    {id: 'half', label: '50%', enabled: true},
                ],
            },
            {
                id: 'sha256',
                label: 'SHA-256',
                enabled: true,
                directAction: {id: 'sha256', label: 'Copy SHA-256', action: 'sha256', enabled: true},
                subActions: [],
            },
            {
                id: 'archive',
                label: 'Archive',
                enabled: false,
                missingPackage: 'zip or tar+zstd',
                directAction: null,
                subActions: [
                    {id: 'archive-zip', label: 'ZIP', enabled: false, missingPackage: 'zip'},
                    {id: 'archive-tar-zst', label: 'TAR.ZST', enabled: false, missingPackage: 'tar + zstd'},
                ],
            },
        ];

        // Main ring: Right on Compress (directAction + enabled subActions) enters submenu at first enabled sub-action
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'right', slices),
            {type: 'enter-submenu', sliceIndex: 1, subIndex: 0}
        );

        // Main ring: Right skips disabled leading sub-actions and focuses the first enabled one
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 0, hoveredSubIndex: -1, busy: false}, 'right', slices),
            {type: 'enter-submenu', sliceIndex: 0, subIndex: 1}
        );

        // Main ring: Right on slice without subActions advances to next main slice
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 2, hoveredSubIndex: -1, busy: false}, 'right', slices),
            {type: 'select-slice', sliceIndex: 3, subIndex: -1}
        );

        // Main ring: Right on slice with only disabled subActions advances to next main slice
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 3, hoveredSubIndex: -1, busy: false}, 'right', slices),
            {type: 'select-slice', sliceIndex: 0, subIndex: -1}
        );

        // Main ring: Right with no slice focused selects the first main slice
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: -1, hoveredSubIndex: -1, busy: false}, 'right', slices),
            {type: 'select-slice', sliceIndex: 0, subIndex: -1}
        );

        // Main ring: Tab, Down, Shift+Tab, and Up navigate main slices without entering submenus
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'tab', slices),
            {type: 'select-slice', sliceIndex: 2, subIndex: -1}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'down', slices),
            {type: 'select-slice', sliceIndex: 2, subIndex: -1}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'shift-tab', slices),
            {type: 'select-slice', sliceIndex: 0, subIndex: -1}
        );
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'up', slices),
            {type: 'select-slice', sliceIndex: 0, subIndex: -1}
        );

        // Main ring: Enter/Space keeps triggering activate (directAction on Compress)
        assertDeepEqual(
            resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: -1, busy: false}, 'activate', slices),
            {type: 'activate'}
        );

        // Inside Compress submenu: Left, Backspace, and Escape exit back to parent Compress slice
        for (const backKey of ['left', 'backspace', 'escape']) {
            assertDeepEqual(
                resolveRadialKeyAction({activeSliceIndex: 1, hoveredSubIndex: 0, busy: false}, backKey, slices),
                {type: 'exit-submenu', sliceIndex: 1, subIndex: -1}
            );
        }

        // Tooltip hints: keyboard focus on Compress shows both Enter default action and Right submenu hint
        assertDeepEqual(
            resolveRadialTooltip(slices[1], {hoveredSubIndex: -1, keyboardFocus: true}),
            {text: 'Enter: Compress · → Options', isWarn: false}
        );
        // Mouse hover on Compress preserves existing pointer copy
        assertDeepEqual(
            resolveRadialTooltip(slices[1], {hoveredSubIndex: -1, keyboardFocus: false}),
            {text: 'Move outward to choose format', isWarn: false}
        );
        // Keyboard focus on submenu-only slice shows keyboard hint
        assertDeepEqual(
            resolveRadialTooltip(slices[0], {hoveredSubIndex: -1, keyboardFocus: true}),
            {text: 'Press → or Enter for options', isWarn: false}
        );
        // Keyboard focus inside submenu shows active sub-action label
        assertDeepEqual(
            resolveRadialTooltip(slices[1], {hoveredSubIndex: 1, keyboardFocus: true}),
            {text: 'Compress → 50%', isWarn: false}
        );
        // Missing tool warning takes precedence
        assertDeepEqual(
            resolveRadialTooltip(slices[3], {hoveredSubIndex: -1, keyboardFocus: true}),
            {text: 'Missing: zip or tar+zstd', isWarn: true}
        );

        // Verify radialMenuView wires enter-submenu and resolveRadialTooltip
        const viewSrc = await readTextFile('extensions/file/ui/radialMenuView.js');
        assert(viewSrc.includes("case 'enter-submenu':"), 'radialMenuView must handle enter-submenu action');
        assert(viewSrc.includes('resolveRadialTooltip'), 'radialMenuView must delegate tooltip formatting to resolveRadialTooltip');
    });

    test('triggerService caches GSettings and nautilusScriptService uses owner-only 0o700 permissions', async () => {
        const triggerSrc = await readTextFile('extensions/file/services/triggerService.js');
        assert(triggerSrc.includes('changed::trigger-modifier'), 'triggerService must subscribe to changed::trigger-modifier');
        assert(triggerSrc.includes('changed::enable-drag-drop-capsule'), 'triggerService must subscribe to changed::enable-drag-drop-capsule');
        const stageCaptureStart = triggerSrc.indexOf('_connectStageCapture() {');
        assert(stageCaptureStart !== -1, 'triggerService must define _connectStageCapture()');
        assert(
            !triggerSrc.slice(stageCaptureStart).includes('this._settings.get_'),
            'triggerService must not query GSettings inside pointer or DnD event handlers'
        );

        const nautilusSrc = await readTextFile('extensions/file/services/nautilusScriptService.js');
        assert(nautilusSrc.includes('0o700'), 'nautilusScriptService must use 0o700 owner-only permissions');
        assert(!nautilusSrc.includes("'+x'"), 'nautilusScriptService must not use chmod +x');
        assert(
            nautilusSrc.includes('Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION'),
            'nautilusScriptService must create script with PRIVATE | REPLACE_DESTINATION flags'
        );
        assert(
            nautilusSrc.includes('python3 -I -c'),
            'nautilusScriptService must invoke python3 in isolated mode (-I)'
        );
        assert(
            !/python3\s+-c\b/.test(nautilusSrc),
            'nautilusScriptService must not invoke unisolated python3 -c'
        );

        const prefsSrc = await readTextFile('tools/manager/ui/settings/fileSettingsPage.js');
        assert(
            prefsSrc.includes('onSyncNautilusIntegration') && prefsSrc.includes("'nautilus-integration-enabled'"),
            'fileSettingsPage.js must wire nautilus-integration-enabled to onSyncNautilusIntegration'
        );
    });

    test('nautilusScriptService python3 -I -c ignores spoofed json.py in untrusted CWD', async () => {
        const nautilusSrc = await readTextFile('extensions/file/services/nautilusScriptService.js');
        const pyMatch = nautilusSrc.match(/python3\s+-I\s+-c\s+'([\s\S]*?)'\)/);
        assert(pyMatch !== null, 'Expected python3 -I -c snippet in nautilusScriptService.js');
        const pySnippet = pyMatch[1];

        const tmpDir = GLib.dir_make_tmp('nomon-nautilus-py-iso-XXXXXX');
        const markerPath = GLib.build_filenamev([tmpDir, 'hijacked']);
        const spoofedJsonPath = GLib.build_filenamev([tmpDir, 'json.py']);
        try {
            GLib.file_set_contents(
                spoofedJsonPath,
                `with open(${JSON.stringify(markerPath)}, "w", encoding="utf-8") as fh:\n    fh.write("pwned")\ndef dumps(v):\n    return "HIJACKED"\n`
            );

            const res = await execCommand([
                '/usr/bin/env',
                'NAUTILUS_SCRIPT_SELECTED_URIS=file:///tmp/a.png\nfile:///tmp/b.pdf\n',
                'python3',
                '-I',
                '-c',
                pySnippet,
            ], {cwd: tmpDir});

            assertEqual(res.ok, true, `Isolated python3 -I -c must succeed: ${res.stderr}`);
            assertEqual(
                Gio.File.new_for_path(markerPath).query_exists(null),
                false,
                'Spoofed json.py in CWD must never be imported under python3 -I'
            );
            assertDeepEqual(
                JSON.parse(res.stdout.trim()),
                ['file:///tmp/a.png', 'file:///tmp/b.pdf']
            );
        } finally {
            for (const p of [markerPath, spoofedJsonPath, tmpDir]) {
                try {
                    Gio.File.new_for_path(p).delete(null);
                } catch {
                    // Ignore missing files
                }
            }
        }
    });

    test('uriParser and commandBuilder reject traversal segments, stage ImageMagick globs, and bound D-Bus/DnD inputs', async () => {
        // 1. fileUriToPath rejects .. traversal in both URI and direct path forms
        assertEqual(fileUriToPath('file:///tmp/../etc/passwd'), null);
        assertEqual(fileUriToPath('file:///tmp/%2e%2e/etc/passwd'), null);
        assertEqual(fileUriToPath('/tmp/../etc/passwd'), null);
        assertEqual(fileUriToPath('/tmp/..'), null);
        assertEqual(fileUriToPath('/tmp/valid..name.png'), '/tmp/valid..name.png');

        // 2. commandBuilder rejects .. traversal and NUL bytes across builders
        assertThrows(() => buildImageConvert({
            inputPath: '/tmp/../etc/passwd',
            stagingOut: '/tmp/stage/out.webp',
            targetExt: 'webp',
            availableTools: {magick: true},
        }), 'parent directory traversal');
        assertThrows(() => buildMergePdf({
            inputPaths: ['/tmp/ok.pdf', '/tmp/../secret.pdf'],
            stagingOut: '/tmp/stage/merged.pdf',
            availableTools: {qpdf: true},
        }), 'parent directory traversal');
        assertThrows(() => buildArchive({
            inputPaths: ['/tmp/a.txt\0evil'],
            stagingOut: '/tmp/stage/out.zip',
            targetExt: 'zip',
            availableTools: {zip: true},
        }), 'NUL');

        // 3. ImageMagick stages glob wildcard paths (* and ?)
        for (const globInput of ['/tmp/photo*.png', '/tmp/photo?.png', '/tmp/photo[1]*.png']) {
            const conv = buildImageConvert({
                inputPath: globInput,
                stagingOut: '/tmp/stage/out.webp',
                targetExt: 'webp',
                availableTools: {magick: true},
            });
            assert(Boolean(conv.stagedInputCopy), `buildImageConvert must stage glob path: ${globInput}`);
            assert(!conv.argv.includes(globInput), `argv must not include raw glob path: ${globInput}`);

            const comp = buildImageCompress({
                inputPath: globInput,
                stagingOut: '/tmp/stage/out.jpg',
                preset: 'web',
                availableTools: {magick: true},
            });
            assert(Boolean(comp.stagedInputCopy), `buildImageCompress must stage glob path: ${globInput}`);
            assert(!comp.argv.includes(globInput), `argv must not include raw glob path: ${globInput}`);
        }

        // 4. DbusTriggerService enforces cooldown rate limiting on OpenForUris
        let nowMs = 1000;
        const received = [];
        const trigger = new DbusTriggerService(
            {addCleanup: () => {}},
            {
                autoExport: false,
                cooldownMs: 250,
                nowFn: () => nowMs,
                onOpenForUris: uris => received.push(uris),
                onClose: () => {},
            }
        );
        trigger.OpenForUris(['file:///tmp/a.png']);
        assertEqual(received.length, 1);
        nowMs += 100;
        trigger.OpenForUris(['file:///tmp/b.png']);
        assertEqual(received.length, 1, 'OpenForUris must ignore calls within cooldown window');
        nowMs += 200;
        trigger.OpenForUris(['file:///tmp/c.png']);
        assertEqual(received.length, 2, 'OpenForUris must accept calls after cooldown elapses');

        // 5. clipboardService uses bounded transfer limit instead of -1
        const clipSrc = await readTextFile('extensions/file/services/clipboardService.js');
        assert(clipSrc.includes('byteLimit + 1'), 'clipboardService must pass explicit byteLimit + 1 to transfer_async');
        assert(!clipSrc.includes('Meta.SelectionType.SELECTION_DND,\n                    mimeType,\n                    -1,'), 'clipboardService must not pass -1 to SELECTION_DND transfer_async');
    });
});

describe('shared/popupModal.js - Modal Lifecycle, Positioning & Animations', () => {
    const FAKE_CLUTTER = {
        EVENT_PROPAGATE: false,
        EVENT_STOP: true,
        KEY_Escape: 0xff1b,
        EventType: {
            BUTTON_PRESS: 1,
            TOUCH_BEGIN: 2,
            KEY_PRESS: 3,
            MOTION: 4,
        },
        AnimationMode: {
            EASE_OUT_EXPO: 10,
            EASE_OUT_QUAD: 11,
        },
    };

    function createMockStage() {
        let nextId = 1;
        const listeners = new Map();
        const focusHistory = [];
        let currentFocus = null;

        return {
            focusHistory,
            get_key_focus: () => currentFocus,
            set_key_focus(actor) {
                currentFocus = actor;
                focusHistory.push(actor);
            },
            setFocusAndNotify(actor) {
                currentFocus = actor;
                this.emit('notify::key-focus');
            },
            connect(signal, cb) {
                const id = nextId++;
                if (!listeners.has(signal))
                    listeners.set(signal, new Map());
                listeners.get(signal).set(id, cb);
                return id;
            },
            disconnect(id) {
                for (const map of listeners.values()) {
                    if (map.delete(id))
                        return;
                }
            },
            emit(signal, ...args) {
                const map = listeners.get(signal);
                if (!map)
                    return FAKE_CLUTTER.EVENT_PROPAGATE;
                let res = FAKE_CLUTTER.EVENT_PROPAGATE;
                for (const cb of Array.from(map.values()))
                    res = cb(this, ...args);
                return res;
            },
            listenerCount(signal) {
                return listeners.get(signal)?.size ?? 0;
            },
        };
    }

    test('getWorkAreaAtPoint and getWorkAreaAtPointer resolve monitor via Mtk.Rectangle with primary fallback', () => {
        const rects = [];
        const FakeMtk = {
            Rectangle: class {
                constructor(props) {
                    Object.assign(this, props);
                    rects.push(props);
                }
            },
        };
        const workAreas = {
            0: {x: 0, y: 28, width: 1920, height: 1052},
            1: {x: 1920, y: 0, width: 2560, height: 1440},
        };
        const layoutManager = {
            primaryIndex: 0,
            getWorkAreaForMonitor: idx => workAreas[idx] ?? workAreas[0],
        };
        const display = {
            get_monitor_index_for_rect: rect => (rect.x >= 1920 ? 1 : 0),
        };

        assertDeepEqual(
            getWorkAreaAtPoint(2100.4, 300.6, {layoutManager, display, Mtk: FakeMtk}),
            workAreas[1]
        );
        assertDeepEqual(rects[0], {x: 2100, y: 301, width: 1, height: 1});

        assertDeepEqual(
            getWorkAreaAtPointer({
                getPointer: () => [2000, 100],
                layoutManager,
                display,
                Mtk: FakeMtk,
            }),
            workAreas[1]
        );

        // Falls back cleanly when display throws or returns -1
        const failingDisplay = {
            get_monitor_index_for_rect: () => {
                throw new Error('headless');
            },
        };
        assertDeepEqual(
            getWorkAreaAtPoint(2100, 300, {layoutManager, display: failingDisplay, Mtk: FakeMtk}),
            workAreas[0]
        );
        assertDeepEqual(
            getWorkAreaAtPoint(2100, 300, {
                layoutManager,
                display: {get_monitor_index_for_rect: () => -1},
                Mtk: FakeMtk,
            }),
            workAreas[0]
        );
        assertEqual(getWorkAreaAtPoint(0, 0, {}), null);
    });

    test('clampRectToWorkArea, computePointerCenteredPosition, and isPointInsideActorBounds handle edges and oversized rects', () => {
        const wa = {x: 0, y: 28, width: 1920, height: 1052};

        // Clamping within bounds
        assertDeepEqual(
            clampRectToWorkArea({x: -50, y: 0, width: 200, height: 100, workArea: wa, padding: 12}),
            {x: 12, y: 40}
        );
        assertDeepEqual(
            clampRectToWorkArea({x: 1850, y: 1050, width: 200, height: 100, workArea: wa, padding: 12}),
            {x: 1708, y: 968}
        );

        // Oversized rect centers within workArea
        assertDeepEqual(
            clampRectToWorkArea({x: 0, y: 0, width: 500, height: 400, workArea: {x: 10, y: 20, width: 300, height: 200}, padding: 12}),
            {x: -90, y: -80}
        );

        // Pointer-centered positioning
        const centered = computePointerCenteredPosition(960, 500, 400, 400, wa, 12);
        assertDeepEqual(centered, {x: 760, y: 300, centerX: 960, centerY: 500});

        const topLeft = computePointerCenteredPosition(10, 10, 400, 400, wa, 12);
        assertDeepEqual(topLeft, {x: 12, y: 40, centerX: 212, centerY: 240});

        // Actor bounds check
        const actor = {
            get_transformed_position: () => [100, 200],
            get_transformed_size: () => [300, 150],
        };
        assertEqual(isPointInsideActorBounds(100, 200, actor), true);
        assertEqual(isPointInsideActorBounds(400, 350, actor), true);
        assertEqual(isPointInsideActorBounds(250, 275, actor), true);
        assertEqual(isPointInsideActorBounds(99, 250, actor), false);
        assertEqual(isPointInsideActorBounds(401, 250, actor), false);
        assertEqual(isPointInsideActorBounds(NaN, 250, actor), false);
        assertEqual(isPointInsideActorBounds(250, 250, null), false);
    });

    test('PopupModalSession manages pushModal/popModal, outside click/touch, Escape, focus loss, and ResourceTracker cleanup', () => {
        const tracker = new ResourceTracker();
        const stage = createMockStage();
        const rootChild = {name: 'searchEntry'};
        const outsideActor = {name: 'desktop'};
        const actor = {
            get_transformed_position: () => [100, 100],
            get_transformed_size: () => [200, 200],
            contains: target => target === rootChild,
        };

        let visible = true;
        let dismissCount = 0;
        const pushed = [];
        const popped = [];

        const session = new PopupModalSession(tracker, {
            getActor: () => actor,
            getFocusActor: () => rootChild,
            isVisible: () => visible,
            onDismiss: () => {
                dismissCount++;
                visible = false;
                session.release();
            },
            pushModal: (target, params) => {
                const grab = {id: pushed.length + 1, target, params};
                pushed.push(grab);
                return grab;
            },
            popModal: grab => popped.push(grab),
            stage,
            Clutter: FAKE_CLUTTER,
            actionMode: 42,
            dismissOnOutsidePress: true,
            dismissOnEscape: true,
            dismissOnFocusLoss: true,
        });

        assertEqual(session.acquire(), true);
        assertEqual(session.isActive, true);
        assertEqual(pushed.length, 1);
        assertEqual(pushed[0].params.actionMode, 42);
        assertEqual(stage.focusHistory[0], rootChild);
        assertEqual(stage.listenerCount('captured-event'), 1);
        assertEqual(stage.listenerCount('notify::key-focus'), 1);

        // Inside click propagates and does not dismiss
        const insideRes = stage.emit('captured-event', {
            type: () => FAKE_CLUTTER.EventType.BUTTON_PRESS,
            get_coords: () => [150, 150],
        });
        assertEqual(insideRes, FAKE_CLUTTER.EVENT_PROPAGATE);
        assertEqual(dismissCount, 0);

        // Focus staying inside actor (or child) does not dismiss
        stage.setFocusAndNotify(rootChild);
        assertEqual(dismissCount, 0);

        // Outside TOUCH_BEGIN dismisses and stops event propagation
        const touchRes = stage.emit('captured-event', {
            type: () => FAKE_CLUTTER.EventType.TOUCH_BEGIN,
            get_coords: () => [50, 50],
        });
        assertEqual(touchRes, FAKE_CLUTTER.EVENT_STOP);
        assertEqual(dismissCount, 1);
        assertEqual(popped.length, 1);
        assertEqual(stage.listenerCount('captured-event'), 0);
        assertEqual(stage.listenerCount('notify::key-focus'), 0);

        // Re-acquire and test Escape dismissal
        visible = true;
        assertEqual(session.acquire(), true);
        const escRes = stage.emit('captured-event', {
            type: () => FAKE_CLUTTER.EventType.KEY_PRESS,
            get_key_symbol: () => FAKE_CLUTTER.KEY_Escape,
        });
        assertEqual(escRes, FAKE_CLUTTER.EVENT_STOP);
        assertEqual(dismissCount, 2);

        // Re-acquire and test focus-loss dismissal to an outside actor
        visible = true;
        assertEqual(session.acquire(), true);
        stage.setFocusAndNotify(outsideActor);
        assertEqual(dismissCount, 3);

        // Re-acquire and verify ResourceTracker.dispose() releases modal and signals deterministically
        visible = true;
        assertEqual(session.acquire(), true);
        assertEqual(session.isActive, true);
        tracker.dispose();
        assertEqual(session.isActive, false);
        assertEqual(popped.length, 4);
        assertEqual(stage.listenerCount('captured-event'), 0);
        assertEqual(stage.listenerCount('notify::key-focus'), 0);
        assertEqual(session.acquire(), false);
    });

    test('PopupModalSession.acquire() aborts cleanly when pushModal returns null or throws', () => {
        const actor = {
            get_transformed_position: () => [0, 0],
            get_transformed_size: () => [100, 100],
            contains: () => false,
        };

        for (const mode of ['null', 'throw']) {
            const tracker = new ResourceTracker();
            const stage = createMockStage();
            const overview = createMockStage();
            const layoutManager = createMockStage();
            let popCount = 0;

            const session = new PopupModalSession(tracker, {
                getActor: () => actor,
                isVisible: () => true,
                onDismiss: () => {},
                pushModal: () => {
                    if (mode === 'throw')
                        throw new Error('modal busy');
                    return null;
                },
                popModal: () => {
                    popCount++;
                },
                stage,
                overview,
                layoutManager,
                Clutter: FAKE_CLUTTER,
                actionMode: 42,
                dismissOnOutsidePress: true,
                dismissOnEscape: true,
                dismissOnFocusLoss: true,
                dismissOnOverview: true,
                dismissOnMonitorsChanged: true,
            });

            assertEqual(session.acquire(), false, `acquire() must return false when pushModal (${mode}) fails`);
            assertEqual(session.isActive, false, `isActive must remain false when pushModal (${mode}) fails`);
            assertEqual(stage.listenerCount('captured-event'), 0, 'captured-event must not connect on acquire failure');
            assertEqual(stage.listenerCount('notify::key-focus'), 0, 'notify::key-focus must not connect on acquire failure');
            assertEqual(stage.focusHistory.length, 0, 'set_key_focus must not be called on acquire failure');
            assertEqual(overview.listenerCount('showing'), 0, 'overview showing must not connect on acquire failure');
            assertEqual(layoutManager.listenerCount('monitors-changed'), 0, 'monitors-changed must not connect on acquire failure');
            assertEqual(popCount, 0, 'popModal must not be called on acquire failure');

            tracker.dispose();
        }
    });

    test('PopupModalSession dismisses on overview showing and monitors-changed and disconnects cleanly', () => {
        const tracker = new ResourceTracker();
        const stage = createMockStage();
        const overview = createMockStage();
        const layoutManager = createMockStage();
        const actor = {
            get_transformed_position: () => [0, 0],
            get_transformed_size: () => [100, 100],
            contains: () => false,
        };

        let visible = true;
        let dismissCount = 0;
        let grabSeq = 0;
        const popped = [];

        const session = new PopupModalSession(tracker, {
            getActor: () => actor,
            isVisible: () => visible,
            onDismiss: () => {
                dismissCount++;
                visible = false;
                session.release();
            },
            pushModal: () => ({id: ++grabSeq}),
            popModal: grab => popped.push(grab),
            stage,
            overview,
            layoutManager,
            Clutter: FAKE_CLUTTER,
            actionMode: 42,
            dismissOnOverview: true,
            dismissOnMonitorsChanged: true,
        });

        // Overview showing dismisses visible popup and disconnects all transition listeners
        assertEqual(session.acquire(), true);
        assertEqual(overview.listenerCount('showing'), 1);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 1);

        overview.emit('showing');
        assertEqual(dismissCount, 1);
        assertEqual(session.isActive, false);
        assertEqual(popped.length, 1);
        assertEqual(overview.listenerCount('showing'), 0);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 0);

        // LayoutManager monitors-changed dismisses visible popup and disconnects cleanly
        visible = true;
        assertEqual(session.acquire(), true);
        assertEqual(overview.listenerCount('showing'), 1);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 1);

        layoutManager.emit('monitors-changed');
        assertEqual(dismissCount, 2);
        assertEqual(session.isActive, false);
        assertEqual(popped.length, 2);
        assertEqual(overview.listenerCount('showing'), 0);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 0);

        // Hidden popup ignores transition signals without invoking onDismiss
        visible = false;
        assertEqual(session.acquire(), true);
        overview.emit('showing');
        layoutManager.emit('monitors-changed');
        assertEqual(dismissCount, 2);
        assertEqual(session.isActive, true);

        // ResourceTracker.dispose() disconnects overview and layoutManager listeners
        tracker.dispose();
        assertEqual(session.isActive, false);
        assertEqual(popped.length, 3);
        assertEqual(overview.listenerCount('showing'), 0);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 0);

        // Opt-out flags prevent connecting transition signals
        const optOutTracker = new ResourceTracker();
        const optOutSession = new PopupModalSession(optOutTracker, {
            getActor: () => actor,
            isVisible: () => true,
            onDismiss: () => {
                dismissCount++;
            },
            pushModal: () => ({id: ++grabSeq}),
            popModal: () => {},
            stage,
            overview,
            layoutManager,
            Clutter: FAKE_CLUTTER,
            actionMode: 42,
            dismissOnOverview: false,
            dismissOnMonitorsChanged: false,
        });
        assertEqual(optOutSession.acquire(), true);
        assertEqual(overview.listenerCount('showing'), 0);
        assertEqual(layoutManager.listenerCount('monitors-changed'), 0);
        optOutTracker.dispose();
    });

    test('scale factor, animations, and top-chrome helpers work safely across animated, static, and headless modes', () => {
        const tracker = new ResourceTracker();
        const themeContext = createMockStage();
        themeContext.scale_factor = 2;

        let animationsOn = true;
        const FakeSt = {
            ThemeContext: {get_for_stage: () => themeContext},
            Settings: {get: () => ({enable_animations: animationsOn})},
        };

        assertEqual(getStageScaleFactor(FakeSt, {}), 2);
        themeContext.scale_factor = 0;
        assertEqual(getStageScaleFactor(FakeSt, {}), 1);
        assertEqual(getStageScaleFactor(null, null), 1);

        let scaleChanges = 0;
        const sigId = observeStageScaleFactor(tracker, {
            St: FakeSt,
            stage: {},
            onChange: () => { scaleChanges++; },
        });
        assert(sigId > 0);
        themeContext.emit('notify::scale-factor');
        assertEqual(scaleChanges, 1);

        // Animated open/close + re-open race guard
        let lastEase = null;
        let shown = false;
        let hidden = false;
        let scale = [1, 1];
        let destroyed = false;
        const actor = {
            opacity: 0,
            remove_all_transitions() {},
            show() { shown = true; hidden = false; },
            hide() { hidden = true; shown = false; },
            set_scale(sx, sy) { scale = [sx, sy]; },
            ease(params) { lastEase = params; },
            destroy() { destroyed = true; },
        };

        assertEqual(areAnimationsEnabled(FakeSt), true);
        animatePopupOpen(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, openScale: 0.86, duration: 180});
        assertEqual(shown, true);
        assertDeepEqual(scale, [0.86, 0.86]);
        assertEqual(lastEase.opacity, 255);
        assertEqual(lastEase.scale_x, 1);
        assertEqual(lastEase.duration, 180);

        // Rapid re-entry interrupting an in-flight close preserves intermediate opacity and scale
        lastEase = null;
        actor.visible = true;
        actor.opacity = 128;
        scale = [0.95, 0.95];
        animatePopupOpen(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, openScale: 0.86, duration: 180});
        assertEqual(actor.opacity, 128, 'rapid re-entry must not reset intermediate opacity to 0');
        assertDeepEqual(scale, [0.95, 0.95], 'rapid re-entry must not reset intermediate scale to openScale');
        assertEqual(lastEase.opacity, 255);
        assertEqual(lastEase.scale_x, 1);
        assertEqual(lastEase.scale_y, 1);
        assertEqual(lastEase.duration, 180);

        // Visible but fully transparent actor still resets scale for fresh open
        actor.visible = true;
        actor.opacity = 0;
        scale = [0.95, 0.95];
        animatePopupOpen(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, openScale: 0.86, duration: 180});
        assertEqual(actor.opacity, 0);
        assertDeepEqual(scale, [0.86, 0.86], 'fully transparent actor must reset scale on open');

        // Hidden actor with stale non-zero opacity still resets opacity and scale
        actor.visible = false;
        actor.opacity = 180;
        scale = [0.95, 0.95];
        animatePopupOpen(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, openScale: 0.86, duration: 180});
        assertEqual(actor.opacity, 0, 'hidden actor must reset opacity to 0 on open');
        assertDeepEqual(scale, [0.86, 0.86], 'hidden actor must reset scale to openScale on open');

        // Close while visible flips back to true before onComplete -> must not hide
        let isVis = true;
        animatePopupClose(actor, {
            St: FakeSt,
            Clutter: FAKE_CLUTTER,
            closeScale: 0.90,
            duration: 120,
            isVisible: () => isVis,
        });
        lastEase.onComplete();
        assertEqual(hidden, false, 'onComplete must not hide actor if reopened');
        isVis = false;
        lastEase.onComplete();
        assertEqual(hidden, true, 'onComplete must hide actor when still closed');

        // Disabled animations snap immediately
        animationsOn = false;
        assertEqual(areAnimationsEnabled(FakeSt), false);
        animatePopupOpen(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, openScale: 0.86});
        assertEqual(actor.opacity, 255);
        assertDeepEqual(scale, [1, 1]);
        animatePopupClose(actor, {St: FakeSt, Clutter: FAKE_CLUTTER, closeScale: 0.90});
        assertEqual(actor.opacity, 0);
        assertEqual(hidden, true);

        // Top chrome mount and destroy
        const chromeAdded = [];
        const chromeRemoved = [];
        const layoutManager = {
            addTopChrome: (a, opts) => chromeAdded.push({a, opts}),
            removeChrome: a => chromeRemoved.push(a),
        };
        mountTopChromeActor(actor, layoutManager);
        assertEqual(chromeAdded.length, 1);
        assertDeepEqual(chromeAdded[0].opts, POPUP_CHROME_OPTIONS);
        destroyTopChromeActor(actor, layoutManager);
        assertEqual(chromeRemoved.length, 1);
        assertEqual(destroyed, true);

        tracker.dispose();
        assertEqual(themeContext.listenerCount('notify::scale-factor'), 0);
    });
});

describe('Nomon File - Cancellable Release, PDF Yielding & Bounded DnD Streaming', () => {
    test('FileProcessorService releases ResourceTracker cancellables on both sha256 success and error paths', async () => {
        const {FileProcessorService} = await import('../extensions/file/services/fileProcessorService.js');
        const tracker = new ResourceTracker();
        const mockSettings = {
            get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
            get_string: () => '-processed',
            get_boolean: () => false,
        };
        const mockToolDetector = {
            detectAsync: async () => ({}),
        };
        const processor = new FileProcessorService(tracker, mockSettings, mockToolDetector);

        const tmpDir = GLib.dir_make_tmp('nomon-file-proc-cancel-XXXXXX');
        const sampleFile = GLib.build_filenamev([tmpDir, 'sample.txt']);
        try {
            GLib.file_set_contents(sampleFile, 'hello nomon file');

            // 1. Success path: sha256 returns early and must still release cancellable
            const res = await processor.executeAction({action: 'sha256'}, [sampleFile]);
            assertEqual(res.ok, true);
            assertEqual(res.checksum.length, 64);
            assertEqual(
                tracker._cancellables.size,
                0,
                'executeAction must release cancellable after sha256 returns'
            );

            // 2. Error path: nonexistent file throws and must still release cancellable
            let threw = false;
            try {
                await processor.executeAction(
                    {action: 'sha256'},
                    [GLib.build_filenamev([tmpDir, 'missing.txt'])]
                );
            } catch {
                threw = true;
            }
            assertEqual(threw, true, 'Expected executeAction to throw for missing input');
            assertEqual(
                tracker._cancellables.size,
                0,
                'executeAction must release cancellable when an error is thrown'
            );

            // Verify PDF rendering yields to the GLib main loop between page steps
            const src = await readTextFile('extensions/file/services/fileProcessorService.js');
            assert(
                src.includes('yieldToMainLoop') && src.includes('GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE'),
                'fileProcessorService must yield to GLib main loop during PDF image rendering'
            );
        } finally {
            for (const p of [sampleFile, tmpDir]) {
                try {
                    Gio.File.new_for_path(p).delete(null);
                } catch {
                    // Ignore cleanup error
                }
            }
            tracker.dispose();
        }
    });

    test('BoundedDndOutputStream and ClipboardService abort oversized DnD transfers mid-stream', async () => {
        const {BoundedDndOutputStream, ClipboardService} = await import('../extensions/file/services/clipboardService.js');

        // 1. Payload within limit succeeds
        const okCancellable = new Gio.Cancellable();
        const okStream = new BoundedDndOutputStream(16, okCancellable);
        const chunk1 = new TextEncoder().encode('file:///a\n');
        const written = okStream.write(chunk1, null);
        assertEqual(written, chunk1.length);
        assertEqual(okStream.exceeded, false);
        assertEqual(okCancellable.is_cancelled(), false);
        assertEqual(new TextDecoder().decode(okStream.toUint8Array()), 'file:///a\n');

        // 2. Payload exceeding limit aborts immediately with NO_SPACE and cancels transferCancellable
        const overCancellable = new Gio.Cancellable();
        const overStream = new BoundedDndOutputStream(10, overCancellable);
        overStream.write(new TextEncoder().encode('123456'), null);
        assertEqual(overStream.exceeded, false);

        let noSpaceCaught = false;
        try {
            overStream.write(new TextEncoder().encode('78901'), null);
        } catch (err) {
            noSpaceCaught = err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NO_SPACE) ?? false;
        }
        assertEqual(noSpaceCaught, true, 'Oversized write must fail with Gio.IOErrorEnum.NO_SPACE');
        assertEqual(overStream.exceeded, true);
        assertEqual(overCancellable.is_cancelled(), true, 'Oversized write must cancel transferCancellable');

        // 3. ClipboardService._transferDndSelection returns null when stream exceeds byteLimit
        const tracker = new ResourceTracker();
        const clipboardService = new ClipboardService(tracker, {clipboard: null});
        const mockSelection = {
            transfer_async(_source, _mime, _size, stream, cancellable, cb) {
                try {
                    stream.write(new Uint8Array(24), cancellable);
                } catch {
                    // Expected NO_SPACE abort mid-stream
                }
                cb(mockSelection, {});
            },
            transfer_finish() {
                if (overCancellable.is_cancelled())
                    return false;
                throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.NO_SPACE, message: 'exceeded'});
            },
        };

        const rejected = await clipboardService._transferDndSelection(
            mockSelection,
            'text/uri-list',
            new Gio.Cancellable(),
            {maxBytes: 16}
        );
        assertEqual(rejected, null, '_transferDndSelection must return null when BoundedDndOutputStream aborts');

        // 4. ClipboardService._transferDndSelection returns decoded string when within limit
        const mockOkSelection = {
            transfer_async(_source, _mime, _size, stream, cancellable, cb) {
                stream.write(new TextEncoder().encode('file:///tmp/ok.txt'), cancellable);
                cb(mockOkSelection, {});
            },
            transfer_finish() {
                return true;
            },
        };
        const accepted = await clipboardService._transferDndSelection(
            mockOkSelection,
            'text/uri-list',
            new Gio.Cancellable(),
            {maxBytes: 64}
        );
        assertEqual(accepted, 'file:///tmp/ok.txt');
        tracker.dispose();
    });

    test('filterExistingFiles, _validateInputSizes, multi-file sha256, and cleanupTempDirs preserve deterministic order with bounded concurrency', async () => {
        const {filterExistingFiles} = await import('../extensions/file/services/clipboardService.js');
        const {
            FileProcessorService,
            cleanupTempDirs,
            computeSha256Async,
        } = await import('../extensions/file/services/fileProcessorService.js');
        const {mapWithConcurrency} = await import('../shared/async.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-conc-test-XXXXXX');
        try {
            const subDir = GLib.build_filenamev([baseTmp, 'subdir']);
            GLib.mkdir_with_parents(subDir, 0o700);

            const filePaths = [];
            for (let i = 0; i < 12; i++) {
                const p = GLib.build_filenamev([baseTmp, `f-${String(i).padStart(2, '0')}.txt`]);
                GLib.file_set_contents(p, `payload-${i}`);
                filePaths.push(p);
            }
            const missingPath = GLib.build_filenamev([baseTmp, 'missing.txt']);

            // 1. filterExistingFiles preserves exact input order and excludes dirs/missing files
            const mixed = [missingPath, filePaths[5], subDir, filePaths[0], filePaths[11], missingPath];
            const filtered = await filterExistingFiles(mixed);
            assertDeepEqual(filtered, [filePaths[5], filePaths[0], filePaths[11]]);

            const preCancelled = new Gio.Cancellable();
            preCancelled.cancel();
            assertDeepEqual(await filterExistingFiles(filePaths, preCancelled), []);

            // 2. _validateInputSizes reports errors deterministically in input order
            const tracker = new ResourceTracker();
            const fakeSettings = {
                get_int: key => (key === 'max-file-size-mb' ? 1 : 30),
                get_string: () => '-nomon',
                get_boolean: () => false,
            };
            const fakeDetector = {detectAsync: async () => ({})};
            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector);

            const missingA = GLib.build_filenamev([baseTmp, 'first-missing.txt']);
            const missingB = GLib.build_filenamev([baseTmp, 'second-missing.txt']);
            let caughtMsg = '';
            try {
                await processor._validateInputSizes([filePaths[0], missingA, missingB], new Gio.Cancellable());
            } catch (err) {
                caughtMsg = err.message;
            }
            assert(
                caughtMsg.includes('first-missing.txt'),
                `Expected deterministic first missing file error, got: ${caughtMsg}`
            );

            // 3. Multi-file sha256 produces output lines in exact inputPaths order
            const shaResult = await processor.executeAction({action: 'sha256'}, filePaths);
            assertEqual(shaResult.ok, true);
            const expectedLines = [];
            for (const fp of filePaths) {
                const digest = await computeSha256Async(fp);
                expectedLines.push(`${digest}  ${extractFileMetadata(fp).basename}`);
            }
            assertEqual(shaResult.checksum, expectedLines.join('\n'));

            // 4. cleanupTempDirs removes multiple temp directories concurrently
            const dirs = [];
            for (let d = 0; d < 6; d++) {
                const dir = GLib.build_filenamev([baseTmp, `stage-${d}`]);
                GLib.mkdir_with_parents(dir, 0o700);
                GLib.file_set_contents(GLib.build_filenamev([dir, 'a.tmp']), 'x');
                GLib.file_set_contents(GLib.build_filenamev([dir, 'b.tmp']), 'y');
                dirs.push(dir);
            }
            await cleanupTempDirs(dirs, baseTmp);
            for (const dir of dirs)
                assertEqual(Gio.File.new_for_path(dir).query_exists(null), false);

            // 5. Concurrency speedup regression on synthetic async workload
            const work = Array.from({length: 16}, (_, i) => i);
            let active = 0;
            let peak = 0;
            const t0 = GLib.get_monotonic_time();
            const out = await mapWithConcurrency(work, 8, async item => {
                active++;
                if (active > peak)
                    peak = active;
                try {
                    await new Promise(resolve => {
                        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 15, () => {
                            resolve();
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                    return item * 2;
                } finally {
                    active--;
                }
            });
            const elapsedMs = (GLib.get_monotonic_time() - t0) / 1000;
            assertEqual(peak, 8, `Expected concurrency ceiling of 8, got ${peak}`);
            assertDeepEqual(out, work.map(i => i * 2));
            assert(elapsedMs < 150, `Expected 16x15ms at concurrency 8 to finish well under 240ms serial time, took ${elapsedMs.toFixed(1)}ms`);

            tracker.dispose();
        } finally {
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });
});

describe('Nomon File - PDF Split/Rotate, Image Rotate & Post-Action Reveal/Copy', () => {
    const ALL_TOOLS = {
        magick: true,
        convert: true,
        qpdf: true,
        gs: true,
        nice: true,
    };

    test('buildMenuSlices enables single-PDF split/rotate with qpdf and disables with qpdf hint when absent', () => {
        const withQpdf = buildMenuSlices(['/docs/report.pdf'], {qpdf: true});
        const firstEnabled = withQpdf[0];
        assertEqual(firstEnabled.id, 'convert');
        assertEqual(firstEnabled.enabled, true);
        assertEqual(firstEnabled.missingPackage, null);
        assertDeepEqual(
            firstEnabled.subActions.map(s => s.label),
            ['Split Pages', 'Rotate 90° CW', 'Rotate 90° CCW', 'Rotate 180°', 'Export PNG Pages', 'Export JPG Pages']
        );
        assertDeepEqual(
            firstEnabled.subActions.map(s => s.action),
            ['split-pdf', 'rotate-pdf', 'rotate-pdf', 'rotate-pdf', 'render-pdf-images', 'render-pdf-images']
        );
        assertDeepEqual(
            firstEnabled.subActions.slice(1, 4).map(s => s.degrees),
            [90, -90, 180]
        );
        assert(firstEnabled.subActions.slice(0, 4).every(s => s.enabled === true && s.tool === 'qpdf'));
        assert(firstEnabled.subActions.slice(4).every(s => s.enabled === false && s.tool === 'gs' && s.missingPackage === 'ghostscript'));

        const withoutTools = buildMenuSlices(['/docs/report.pdf'], {});
        const firstDisabled = withoutTools[0];
        assertEqual(firstDisabled.enabled, false);
        assertEqual(firstDisabled.missingPackage, 'qpdf');
        assertEqual(firstDisabled.subActions.length, 6);
        assert(firstDisabled.subActions.slice(0, 4).every(s => s.enabled === false && s.missingPackage === 'qpdf'));
        assert(firstDisabled.subActions.slice(4).every(s => s.enabled === false && s.missingPackage === 'ghostscript'));

        // Multi-PDF still shows Merge PDF slice and does not offer single-PDF split or image export
        const multiPdf = buildMenuSlices(['/docs/a.pdf', '/docs/b.pdf'], {qpdf: true, gs: true});
        assert(multiPdf.some(s => s.id === 'merge' && s.enabled));
        assertEqual(multiPdf[0].subActions.length, 0);
    });

    test('buildMenuSlices adds ImageMagick rotation sub-actions for single and multiple images', () => {
        for (const selection of [['/img/photo.jpg'], ['/img/a.png', '/img/b.webp']]) {
            const withMagick = buildMenuSlices(selection, {magick: true});
            const subs = withMagick[0].subActions;
            const rotSubs = subs.filter(s => s.action === 'rotate-image');
            assertDeepEqual(
                rotSubs.map(s => ({label: s.label, degrees: s.degrees, enabled: s.enabled, tool: s.tool})),
                [
                    {label: 'Rotate 90° CW', degrees: 90, enabled: true, tool: 'magick'},
                    {label: 'Rotate 90° CCW', degrees: -90, enabled: true, tool: 'magick'},
                    {label: 'Rotate 180°', degrees: 180, enabled: true, tool: 'magick'},
                ]
            );

            const withConvertOnly = buildMenuSlices(selection, {convert: true});
            const rotConvert = withConvertOnly[0].subActions.filter(s => s.action === 'rotate-image');
            assert(rotConvert.every(s => s.enabled === true && s.missingPackage === null));

            const noMagick = buildMenuSlices(selection, {});
            const rotDisabled = noMagick[0].subActions.filter(s => s.action === 'rotate-image');
            assertEqual(rotDisabled.length, 3);
            assert(rotDisabled.every(s => s.enabled === false && s.missingPackage === 'imagemagick'));
        }
    });

    test('commandBuilder builds safe argv plans for PDF split, PDF rotate, and image rotate', () => {
        // 1. PDF split
        const splitPlan = buildPdfSplit({
            inputPath: '/docs/My Report.pdf',
            stagingDir: '/tmp/stage',
            availableTools: ALL_TOOLS,
        });
        assertEqual(splitPlan.strategy, 'pdf-split');
        assertEqual(splitPlan.tool, 'qpdf');
        assertDeepEqual(splitPlan.argv, [
            'nice', '-n', '10',
            'qpdf', '--split-pages', '--',
            '/docs/My Report.pdf',
            '/tmp/stage/My_Report_page.pdf',
        ]);

        const splitViaDispatch = buildActionPlan({
            action: {action: 'split-pdf'},
            inputPaths: ['-leading.pdf'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/out.pdf',
            availableTools: {qpdf: true},
        });
        assertEqual(splitViaDispatch.strategy, 'pdf-split');
        assertDeepEqual(splitViaDispatch.argv, [
            'qpdf', '--split-pages', '--',
            './-leading.pdf',
            '/tmp/stage/leading_page.pdf',
        ]);

        assertThrows(() => buildPdfSplit({
            inputPath: '/docs/a.pdf',
            stagingDir: '/tmp/stage',
            availableTools: {},
        }), 'qpdf is required');

        // 2. PDF rotate (90 CW, 90 CCW, 180)
        const expectedRotateSpecs = [
            [90, '--rotate=+90:1-z'],
            [-90, '--rotate=-90:1-z'],
            [180, '--rotate=180:1-z'],
        ];
        for (const [degrees, flag] of expectedRotateSpecs) {
            const plan = buildPdfRotate({
                inputPath: '/docs/scan.pdf',
                stagingOut: '/tmp/stage/output.pdf',
                degrees,
                availableTools: {qpdf: true},
            });
            assertEqual(plan.strategy, 'argv');
            assertEqual(plan.tool, 'qpdf');
            assertDeepEqual(plan.argv, [
                'qpdf', flag, '--', '/docs/scan.pdf', '/tmp/stage/output.pdf',
            ]);
        }

        const pdfRotDispatch = buildActionPlan({
            action: {action: 'rotate-pdf', degrees: -90},
            inputPaths: ['/docs/scan.pdf'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.pdf',
            availableTools: ALL_TOOLS,
        });
        assert(pdfRotDispatch.argv.includes('--rotate=-90:1-z'));

        assertThrows(() => buildPdfRotate({
            inputPath: '/docs/scan.pdf',
            stagingOut: '/tmp/stage/output.pdf',
            degrees: 45,
            availableTools: {qpdf: true},
        }), 'Unsupported rotation angle');

        assertThrows(() => buildPdfRotate({
            inputPath: '/docs/scan.pdf',
            stagingOut: '/tmp/stage/output.pdf',
            degrees: 90,
            availableTools: {},
        }), 'qpdf is required');

        // 3. Image rotate (normal + dangerous filenames)
        for (const degrees of [90, -90, 180]) {
            const imgRot = buildImageRotate({
                inputPath: '/pics/photo.png',
                stagingOut: '/tmp/stage/output.png',
                degrees,
                timeoutSec: 45,
                availableTools: {magick: true},
            });
            assertEqual(imgRot.strategy, 'argv');
            assertEqual(imgRot.tool, 'magick');
            assertEqual(imgRot.stagedInputCopy, undefined);
            assertDeepEqual(imgRot.argv, [
                'magick',
                '-limit', 'memory', '512MiB',
                '-limit', 'map', '1GiB',
                '-limit', 'time', '45',
                '/pics/photo.png',
                '-auto-orient',
                '-rotate', String(degrees),
                '/tmp/stage/output.png',
            ]);
        }

        for (const dangerous of ['/tmp/-evil.png', '/tmp/@list.jpg', '/tmp/frame[0].png', '/tmp/a:b.webp', '/tmp/pic?.png']) {
            const staged = buildImageRotate({
                inputPath: dangerous,
                stagingOut: '/tmp/stage/output.png',
                degrees: 90,
                availableTools: {convert: true},
            });
            assertEqual(staged.tool, 'convert');
            assert(Boolean(staged.stagedInputCopy), `buildImageRotate must stage dangerous path: ${dangerous}`);
            assert(!staged.argv.includes(dangerous), `buildImageRotate argv must not contain raw dangerous path: ${dangerous}`);
            assert(staged.argv.includes(staged.stagedInputCopy), 'buildImageRotate argv must reference stagedInputCopy');
        }

        const imgRotDispatch = buildActionPlan({
            action: {action: 'rotate-image', degrees: 180},
            inputPaths: ['/pics/photo.jpg'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.jpg',
            timeoutSec: 60,
            availableTools: ALL_TOOLS,
        });
        assert(imgRotDispatch.argv.includes('-auto-orient') && imgRotDispatch.argv.includes('-rotate') && imgRotDispatch.argv.includes('180'));

        assertThrows(() => buildImageRotate({
            inputPath: '/pics/photo.jpg',
            stagingOut: '/tmp/stage/output.jpg',
            degrees: 270,
            availableTools: {magick: true},
        }), 'Unsupported rotation angle');

        assertThrows(() => buildImageRotate({
            inputPath: '/pics/photo.jpg',
            stagingOut: '/tmp/stage/output.jpg',
            degrees: 90,
            availableTools: {},
        }), 'ImageMagick is not installed');
    });

    test('buildSplitOutputDir produces collision-free <stem>_pages directories', () => {
        assertEqual(
            buildSplitOutputDir({
                inputPath: '/docs/report.pdf',
                existingNames: ['report.pdf'],
            }),
            '/docs/report_pages'
        );
        assertEqual(
            buildSplitOutputDir({
                inputPath: '/docs/report.pdf',
                existingNames: ['report.pdf', 'report_pages', 'report_pages_2'],
            }),
            '/docs/report_pages_3'
        );
        assertEqual(
            isSafeOutputPath('/docs/report_pages/report_page-1.pdf', ['/docs/report.pdf']),
            true
        );
    });

    test('uriParser percent-encodes file:// URIs, formats clipboard payloads, and filters invalid paths', () => {
        assertEqual(pathToFileUri('/home/user/My Photo #1?a=1%20.png'), 'file:///home/user/My%20Photo%20%231%3Fa%3D1%2520.png');
        assertEqual(pathToFileUri('/home/user/café résumé.pdf'), 'file:///home/user/caf%C3%A9%20r%C3%A9sum%C3%A9.pdf');
        assertEqual(pathToFileUri('/'), 'file:///');
        assertEqual(pathToFileUri('/tmp/trailing/'), 'file:///tmp/trailing');

        // Rejects empty, non-string, relative, NUL, newline, and traversal paths
        for (const bad of ['', '   ', null, undefined, 42, 'relative/path.pdf', './a.pdf', '/tmp/../etc/passwd', '/tmp/..', '/tmp/a\0b.pdf', '/tmp/a\nb.pdf'])
            assertEqual(pathToFileUri(bad), null, `Expected null for invalid path: ${String(bad)}`);

        const mixed = [
            '/tmp/My Photo #1.png',
            '',
            'relative.txt',
            '/tmp/../secret.txt',
            '/tmp/My Photo #1.png',
            '/tmp/report?v=2%20.pdf',
        ];
        assertDeepEqual(pathsToFileUris(mixed), [
            'file:///tmp/My%20Photo%20%231.png',
            'file:///tmp/report%3Fv%3D2%2520.pdf',
        ]);

        const gnomePayload = formatGnomeCopiedFiles(mixed);
        assertEqual(
            gnomePayload,
            'copy\nfile:///tmp/My%20Photo%20%231.png\nfile:///tmp/report%3Fv%3D2%2520.pdf'
        );
        // Round-trips cleanly through parseUriList
        assertDeepEqual(parseUriList(gnomePayload), [
            '/tmp/My Photo #1.png',
            '/tmp/report?v=2%20.pdf',
        ]);

        const uriListPayload = formatUriList(mixed);
        assertEqual(
            uriListPayload,
            'file:///tmp/My%20Photo%20%231.png\r\nfile:///tmp/report%3Fv%3D2%2520.pdf\r\n'
        );
        assertDeepEqual(parseUriList(uriListPayload), [
            '/tmp/My Photo #1.png',
            '/tmp/report?v=2%20.pdf',
        ]);

        assertEqual(formatGnomeCopiedFiles(['', 'rel.txt', '/a/../b']), '');
        assertEqual(formatUriList([]), '');
    });

    test('ClipboardService.copyFilePaths writes x-special/gnome-copied-files via set_content and falls back to set_text', async () => {
        const {ClipboardService} = await import('../extensions/file/services/clipboardService.js');
        const tracker = new ResourceTracker();
        const decoder = new TextDecoder('utf-8');

        // 1. Primary path: set_content with GLib.Bytes
        const contentCalls = [];
        const textCalls = [];
        const mockClipboard = {
            set_content(type, mime, bytes) {
                contentCalls.push({type, mime, text: decoder.decode(bytes.get_data())});
            },
            set_text(type, text) {
                textCalls.push({type, text});
            },
        };
        const service = new ClipboardService(tracker, {clipboard: mockClipboard});
        assertEqual(service.copyFilePaths(['/tmp/My File #1.pdf', '/tmp/page 2.pdf']), true);
        assertEqual(contentCalls.length, 1);
        assertEqual(contentCalls[0].mime, 'x-special/gnome-copied-files');
        assertEqual(
            contentCalls[0].text,
            'copy\nfile:///tmp/My%20File%20%231.pdf\nfile:///tmp/page%202.pdf'
        );
        assertEqual(textCalls.length, 0);

        // Invalid/empty paths return false without touching clipboard
        assertEqual(service.copyFilePaths(['', '../bad.pdf']), false);
        assertEqual(contentCalls.length, 1);

        // 2. Fallback path: set_content unavailable -> set_text with URI list
        const fallbackCalls = [];
        const fallbackService = new ClipboardService(tracker, {
            clipboard: {
                set_text(type, text) {
                    fallbackCalls.push({type, text});
                },
            },
        });
        assertEqual(fallbackService.copyFilePaths(['/tmp/a b.png']), true);
        assertEqual(fallbackCalls.length, 1);
        assertEqual(fallbackCalls[0].text, 'file:///tmp/a%20b.png');

        tracker.dispose();
    });

    test('FileRevealService calls FileManager1.ShowItems, falls back to parent dir, handles missing files, and respects dispose', async () => {
        const {FileRevealService} = await import('../extensions/file/services/fileRevealService.js');
        const tracker = new ResourceTracker();

        const tmpDir = GLib.dir_make_tmp('nomon-file-reveal-test-XXXXXX');
        const sampleFile = GLib.build_filenamev([tmpDir, 'out file #1.pdf']);
        try {
            GLib.file_set_contents(sampleFile, 'pdf-bytes');

            // 1. Primary D-Bus ShowItems succeeds and releases cancellable
            const dbusCalls = [];
            const mockBusOk = {
                call(busName, objectPath, iface, method, params, _replyType, _flags, _timeout, _cancellable, cb) {
                    dbusCalls.push({busName, objectPath, iface, method, unpacked: params.deepUnpack()});
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        cb(mockBusOk, {});
                        return GLib.SOURCE_REMOVE;
                    });
                },
                call_finish() {
                    return null;
                },
            };

            const revealOk = new FileRevealService(tracker, {bus: mockBusOk});
            const resOk = await revealOk.revealFiles([sampleFile]);
            assertEqual(resOk.ok, true);
            assertEqual(resOk.method, 'dbus');
            assertEqual(dbusCalls.length, 1);
            assertEqual(dbusCalls[0].busName, 'org.freedesktop.FileManager1');
            assertEqual(dbusCalls[0].method, 'ShowItems');
            assertDeepEqual(dbusCalls[0].unpacked[0], [pathToFileUri(sampleFile)]);
            assertEqual(tracker._cancellables.size, 0, 'revealFiles must release cancellable after completion');

            // 2. D-Bus failure falls back to parent directory launch
            const launchedUris = [];
            const mockBusFail = {
                call(_b, _p, _i, _m, _params, _rt, _f, _t, _c, cb) {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        cb(mockBusFail, {});
                        return GLib.SOURCE_REMOVE;
                    });
                },
                call_finish() {
                    throw new Error('org.freedesktop.DBus.Error.ServiceUnknown');
                },
            };
            const revealFallback = new FileRevealService(tracker, {
                bus: mockBusFail,
                launchDefaultForUri: async uri => {
                    launchedUris.push(uri);
                    return true;
                },
            });
            const resFallback = await revealFallback.revealFiles([sampleFile]);
            assertEqual(resFallback.ok, true);
            assertEqual(resFallback.method, 'fallback');
            assertDeepEqual(launchedUris, [pathToFileUri(tmpDir)]);
            assertEqual(tracker._cancellables.size, 0);

            // 3. Missing file returns clear not-found error without invoking D-Bus
            const missingPath = GLib.build_filenamev([tmpDir, 'deleted.pdf']);
            const resMissing = await revealOk.revealFiles([missingPath]);
            assertEqual(resMissing.ok, false);
            assertEqual(resMissing.reason, 'not-found');
            assert(resMissing.message.includes('no longer exists'));
            assertEqual(dbusCalls.length, 1, 'D-Bus must not be called when output files do not exist');

            // 4. Disposed tracker is a safe no-op
            tracker.dispose();
            const resDisposed = await revealOk.revealFiles([sampleFile]);
            assertEqual(resDisposed.ok, false);
            assertEqual(resDisposed.reason, 'disposed');
        } finally {
            for (const p of [sampleFile, tmpDir]) {
                try {
                    Gio.File.new_for_path(p).delete(null);
                } catch {
                    // Ignore cleanup error
                }
            }
            if (!tracker.disposed)
                tracker.dispose();
        }
    });

    test('FileProcessorService executes live PDF split, PDF rotate, and multi-image rotate without overwriting originals', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
            renderImagesToPdfAsync,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const qpdfCheck = await execCommand(['which', 'qpdf']);
        const convertCheck = await execCommand(['which', 'convert']);
        const magickCheck = await execCommand(['which', 'magick']);
        const hasQpdf = qpdfCheck.ok;
        const hasMagick = magickCheck.ok;
        const hasConvert = convertCheck.ok;

        const baseTmp = GLib.dir_make_tmp('nomon-file-ops-test-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({
                    qpdf: hasQpdf,
                    magick: hasMagick,
                    convert: hasConvert,
                }),
            };
            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector);

            if (hasMagick || hasConvert) {
                const bin = hasMagick ? 'magick' : 'convert';
                const img1 = GLib.build_filenamev([baseTmp, 'photo.png']);
                const img2 = GLib.build_filenamev([baseTmp, '-leading.png']);

                const mk1 = await execCommand([bin, '-size', '12x24', 'xc:red', img1]);
                const mk2 = await execCommand([bin, '-size', '12x24', 'xc:blue', img2]);
                assertEqual(mk1.ok, true, `Failed to create test image 1: ${mk1.stderr}`);
                assertEqual(mk2.ok, true, `Failed to create test image 2: ${mk2.stderr}`);

                // Multi-image rotate (including leading-dash filename)
                const rotRes = await processor.executeAction(
                    {action: 'rotate-image', degrees: 90, tool: 'magick'},
                    [img1, img2]
                );
                assertEqual(rotRes.ok, true);
                assertEqual(rotRes.outputPaths.length, 2);
                assertEqual(rotRes.outputPaths[0], GLib.build_filenamev([baseTmp, 'photo_edited.png']));
                assertEqual(rotRes.outputPaths[1], GLib.build_filenamev([baseTmp, '-leading_edited.png']));
                assertEqual(Gio.File.new_for_path(img1).query_exists(null), true);
                assertEqual(Gio.File.new_for_path(img2).query_exists(null), true);

                // If qpdf is also available, build a clean 2-page PDF via Cairo and test split + rotate
                if (hasQpdf) {
                    const pdfPath = GLib.build_filenamev([baseTmp, 'two-page.pdf']);
                    await renderImagesToPdfAsync([img1, img2], pdfPath);
                    assertEqual(Gio.File.new_for_path(pdfPath).query_exists(null), true);

                    const splitRes = await processor.executeAction(
                        {action: 'split-pdf', tool: 'qpdf'},
                        [pdfPath]
                    );
                    assertEqual(splitRes.ok, true);
                    assertEqual(splitRes.outputPaths.length, 2);
                    const pagesDir = GLib.build_filenamev([baseTmp, 'two-page_pages']);
                    assertEqual(Gio.File.new_for_path(pagesDir).query_exists(null), true);
                    assert(splitRes.outputPaths.every(p => p.startsWith(`${pagesDir}/`) && p.endsWith('.pdf')));
                    assert(splitRes.outputPaths.every(p => Gio.File.new_for_path(p).query_exists(null)));
                    assertEqual(Gio.File.new_for_path(pdfPath).query_exists(null), true);

                    // Second split creates collision-free two-page_pages_2
                    const splitRes2 = await processor.executeAction(
                        {action: 'split-pdf', tool: 'qpdf'},
                        [pdfPath]
                    );
                    assertEqual(splitRes2.ok, true);
                    const pagesDir2 = GLib.build_filenamev([baseTmp, 'two-page_pages_2']);
                    assertEqual(Gio.File.new_for_path(pagesDir2).query_exists(null), true);

                    // Rotate PDF 90 CW
                    const pdfRotRes = await processor.executeAction(
                        {action: 'rotate-pdf', degrees: 90, tool: 'qpdf'},
                        [pdfPath]
                    );
                    assertEqual(pdfRotRes.ok, true);
                    assertDeepEqual(pdfRotRes.outputPaths, [GLib.build_filenamev([baseTmp, 'two-page_edited.pdf'])]);
                    assertEqual(Gio.File.new_for_path(pdfRotRes.outputPaths[0]).query_exists(null), true);
                }
            }

            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('extension.js wires interactive MessageTray notifications with lifecycle guards and preserves checksum flow', async () => {
        const extSrc = await readTextFile('extensions/file/extension.js');
        assert(extSrc.includes("import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js'"));
        assert(extSrc.includes("import {FileRevealService} from './services/fileRevealService.js'"));
        assert(extSrc.includes("addAction('Show in Files'"));
        assert(extSrc.includes("'Copy Files'") && extSrc.includes("'Copy File'"));
        assert(extSrc.includes('tracker.disposed'), 'extension.js must guard notification callbacks against disposed tracker');
        assert(extSrc.includes('result?.checksum') && extSrc.includes('clipboard.copyText(result.checksum)'), 'extension.js must preserve checksum copy flow');
    });
});

describe('Nomon File - Batch Processing, Cancellation, Drop Coords/HiDPI & Error Sanitization', () => {
    test('errorSanitizer strips raw multi-line stderr dumps, ANSI codes, and staging paths', () => {
        const ffmpegStderr = [
            'ffmpeg version 6.1.1 Copyright (c) 2000-2023 the FFmpeg developers',
            '  built with gcc 13',
            '  configuration: --enable-gpl --enable-libx264',
            '  libavutil      58. 29.100 / 58. 29.100',
            '\u001b[31mError opening input file /tmp/nomon-file-Ab12Cd/input.mp4: Invalid data found when processing input\u001b[0m',
            'Error opening input files: Invalid data found when processing input',
        ].join('\n');
        const sanitizedFfmpeg = sanitizeSubprocessError('ffmpeg', {stderr: ffmpegStderr, exitStatus: 1});
        assert(!sanitizedFfmpeg.includes('\n'), 'Sanitized error must be single-line');
        assert(!sanitizedFfmpeg.includes('ffmpeg version'), 'Sanitized error must strip FFmpeg banner');
        assert(!sanitizedFfmpeg.includes('\u001b['), 'Sanitized error must strip ANSI escapes');
        assert(!sanitizedFfmpeg.includes('/tmp/nomon-file-'), 'Sanitized error must redact staging paths');
        assert(sanitizedFfmpeg.includes('Invalid data found'), `Expected concise error, got: ${sanitizedFfmpeg}`);

        const pythonTraceback = [
            'Traceback (most recent call last):',
            '  File "/usr/bin/mat2", line 42, in <module>',
            '    main()',
            '  File "/usr/lib/python3/dist-packages/libmat2/parser.py", line 88, in parse',
            '    raise ValueError("Unsupported file format: /tmp/nomon-file-Xy99Zz/secret.bin")',
            'ValueError: Unsupported file format: /tmp/nomon-file-Xy99Zz/secret.bin',
        ].join('\n');
        const sanitizedPy = sanitizeSubprocessError('mat2', {stderr: pythonTraceback, exitStatus: 1});
        assert(!sanitizedPy.includes('Traceback'), 'Must strip Python traceback header');
        assert(!sanitizedPy.includes('/usr/bin/mat2'), 'Must strip stack frame lines');
        assert(!sanitizedPy.includes('/tmp/nomon-file-'), 'Must redact temp staging path');
        assert(sanitizedPy.includes('ValueError: Unsupported file format'), `Expected final exception, got: ${sanitizedPy}`);

        assertEqual(
            sanitizeSubprocessError('gs', {timedOut: true, exitStatus: -1}),
            'gs timed out before finishing.'
        );
        assertEqual(
            sanitizeSubprocessError('qpdf', {stderr: '', stdout: '', exitStatus: 2}),
            'qpdf failed (exit code 2).'
        );

        const userMsg = sanitizeUserErrorMessage(new Error('Line 1\nLine 2\nError: /tmp/nomon-file-123/out.pdf permission denied'));
        assert(!userMsg.includes('\n'), 'sanitizeUserErrorMessage must return single line');
        assert(!userMsg.includes('/tmp/nomon-file-123'), 'sanitizeUserErrorMessage must redact staging paths');
        assert(userMsg.includes('permission denied'));

        assertEqual(isCancellationError(new Error('Operation cancelled')), true);
        assertEqual(isCancellationError(new Error('Command cancelled: magick')), true);
        assertEqual(isCancellationError(new Error('Checksum cancelled')), true);
        assertEqual(isCancellationError(new Error('Invalid image header')), false);

        assert(
            formatMissingToolMessage({label: 'WEBP', sliceLabel: 'Convert', missingPackage: 'imagemagick'})
                .includes('imagemagick'),
            'Missing tool message must name the required package'
        );
        assert(
            formatMissingToolMessage({label: 'Convert', missingPackage: 'Unsupported type'})
                .includes('not supported'),
            'Unsupported type message must be clear and not instruct to install a package'
        );
        assert(
            formatMissingToolMessage({label: 'Compress', missingPackage: 'Image/PDF only'})
                .includes('image and PDF'),
            'Image/PDF only message must be clear'
        );
    });

    test('getScaledDropCapsuleMetrics and resolveDropStageCoords handle HiDPI scaling and multi-monitor drops', () => {
        const m1 = getScaledDropCapsuleMetrics(1);
        assertEqual(m1.offsetX, DROP_CAPSULE_OFFSET_X);
        assertEqual(m1.offsetY, DROP_CAPSULE_OFFSET_Y);
        assertEqual(m1.padding, DROP_CAPSULE_PADDING);
        assertEqual(m1.reanchorDistance, DROP_CAPSULE_REANCHOR_DISTANCE);
        assertEqual(m1.hitMargin, DROP_CAPSULE_HIT_MARGIN);

        const m2 = getScaledDropCapsuleMetrics(2);
        assertEqual(m2.scaleFactor, 2);
        assertEqual(m2.offsetX, DROP_CAPSULE_OFFSET_X * 2);
        assertEqual(m2.offsetY, DROP_CAPSULE_OFFSET_Y * 2);
        assertEqual(m2.padding, DROP_CAPSULE_PADDING * 2);
        assertEqual(m2.reanchorDistance, DROP_CAPSULE_REANCHOR_DISTANCE * 2);
        assertEqual(m2.hitMargin, DROP_CAPSULE_HIT_MARGIN * 2);

        const mInvalid = getScaledDropCapsuleMetrics(0);
        assertEqual(mInvalid.scaleFactor, 1);

        // Local drop coords (42, 16) on capsule at stage (2400, 620) -> stage (2442, 636)
        assertDeepEqual(
            resolveDropStageCoords(42, 16, {actorPosition: [2400, 620], pointerPosition: [100, 100]}),
            [2442, 636]
        );
        // Falls back to pointer position when actorPosition is unavailable
        assertDeepEqual(
            resolveDropStageCoords(42, 16, {actorPosition: null, pointerPosition: [1950, 480]}),
            [1950, 480]
        );
        // Falls back to local coords when both actor and pointer are unavailable
        assertDeepEqual(
            resolveDropStageCoords(42, 16, {actorPosition: null, pointerPosition: null}),
            [42, 16]
        );
    });

    test('FileProcessorService batch-processes all selected files, reports partial failures, and supports active cancellation', async () => {
        const Cairo = (await import('cairo')).default;
        const {FileProcessorService, cleanupTempDirs} = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-batch-test-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            // Create two valid PNG images using Cairo (zero external CLI tools required)
            const img1 = GLib.build_filenamev([baseTmp, 'alpha.png']);
            const img2 = GLib.build_filenamev([baseTmp, 'beta.png']);
            const missingImg = GLib.build_filenamev([baseTmp, 'missing.png']);

            for (const [imgPath, rgb] of [[img1, [1, 0, 0]], [img2, [0, 0, 1]]]) {
                const surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 16, 16);
                const cr = new Cairo.Context(surf);
                cr.setSourceRGB(rgb[0], rgb[1], rgb[2]);
                cr.paint();
                cr.$dispose();
                surf.writeToPNG(imgPath);
                surf.finish();
            }

            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {detectAsync: async () => ({})};
            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector);

            // 1. Multi-file convert (images -> individual PDFs via Cairo fallback) processes ALL files
            const batchRes = await processor.executeAction(
                {action: 'convert', targetExt: 'pdf', tool: 'cairo-pdf'},
                [img1, img2]
            );
            assertEqual(batchRes.ok, true);
            assertEqual(batchRes.succeeded, 2);
            assertEqual(batchRes.failed, 0);
            assertEqual(batchRes.errors.length, 0);
            assertEqual(batchRes.outputPaths.length, 2);
            assertEqual(batchRes.outputPaths[0], GLib.build_filenamev([baseTmp, 'alpha.pdf']));
            assertEqual(batchRes.outputPaths[1], GLib.build_filenamev([baseTmp, 'beta.pdf']));
            assert(batchRes.outputPaths.every(p => Gio.File.new_for_path(p).query_exists(null)));

            // 2. Partial failure: valid files still succeed and errors/counts are accurately reported
            const partialRes = await processor.executeAction(
                {action: 'convert', targetExt: 'pdf', tool: 'cairo-pdf'},
                [img1, missingImg, img2]
            );
            assertEqual(partialRes.ok, true);
            assertEqual(partialRes.partial, true);
            assertEqual(partialRes.succeeded, 2);
            assertEqual(partialRes.failed, 1);
            assertEqual(partialRes.errors.length, 1);
            assertEqual(partialRes.errors[0].basename, 'missing.png');
            assertEqual(partialRes.outputPaths.length, 2);
            assert(partialRes.message.includes('2 of 3') && partialRes.message.includes('1 failed'));

            // 3. All-fail batch throws a concise sanitized error
            let allFailMsg = '';
            try {
                await processor.executeAction(
                    {action: 'convert', targetExt: 'pdf', tool: 'cairo-pdf'},
                    [missingImg, GLib.build_filenamev([baseTmp, 'also-missing.png'])]
                );
            } catch (err) {
                allFailMsg = err.message;
            }
            assert(allFailMsg.includes('Failed to process all 2 files'), `Expected batch failure summary, got: ${allFailMsg}`);
            assert(!allFailMsg.includes('\n'), 'Batch failure message must be single-line');

            // 4. External cancellable aborts execution cleanly without leaking tracked cancellables
            const extCancel = new Gio.Cancellable();
            extCancel.cancel();
            let cancelErr = null;
            try {
                await processor.executeAction(
                    {action: 'convert', targetExt: 'pdf', tool: 'cairo-pdf'},
                    [img1, img2],
                    {cancellable: extCancel}
                );
            } catch (err) {
                cancelErr = err;
            }
            assert(cancelErr !== null, 'Pre-cancelled operation must reject');
            assert(
                cancelErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || isCancellationError(cancelErr),
                `Expected cancellation error, got: ${cancelErr}`
            );

            // 5. cancelActive() cancels an in-flight operation cleanly
            let inFlightErr = null;
            const slowDetector = {
                detectAsync: async () => {
                    await new Promise(resolve => {
                        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
                            resolve();
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                    return {};
                },
            };
            const slowProcessor = new FileProcessorService(tracker, fakeSettings, slowDetector);
            const pending = slowProcessor.executeAction(
                {action: 'convert', targetExt: 'pdf', tool: 'cairo-pdf'},
                [img1, img2]
            ).catch(err => {
                inFlightErr = err;
            });
            slowProcessor.cancelActive();
            await pending;
            assert(inFlightErr !== null, 'cancelActive() must abort in-flight operation');
            assert(
                inFlightErr?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) || isCancellationError(inFlightErr),
                `Expected cancellation error from cancelActive(), got: ${inFlightErr}`
            );
            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released after batch & cancellation tests');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('UI controllers and extension uphold cancellation token, drop stage coords, HiDPI, and dead-end/stderr contracts', async () => {
        const [controllerSrc, capsuleSrc, radialSrc, extSrc] = await Promise.all([
            readTextFile('extensions/file/ui/fileMenuController.js'),
            readTextFile('extensions/file/ui/dropCapsuleView.js'),
            readTextFile('extensions/file/ui/radialMenuView.js'),
            readTextFile('extensions/file/extension.js'),
        ]);

        // 1. FileMenuController: operation token, active cancellable, empty-state notification, missing-tool handler
        assert(controllerSrc.includes('_operationToken'), 'fileMenuController must track operation generation token');
        assert(controllerSrc.includes('_activeCancellable'), 'fileMenuController must track active Gio.Cancellable');
        assert(controllerSrc.includes('this._operationToken === token'), 'fileMenuController finally block must check generation token before closing');
        assert(controllerSrc.includes('_cancelActiveOperation()'), 'fileMenuController close() must cancel active operation');
        assert(controllerSrc.includes('files.length === 0') && controllerSrc.includes('onNotify'), 'fileMenuController must notify instead of opening dead-end empty wheel');
        assert(controllerSrc.includes('formatMissingToolMessage'), 'fileMenuController must format missing tool notifications');

        // 2. DropCapsuleView: actor-local -> stage coords before hide() and HiDPI scaling
        const acceptDropIdx = capsuleSrc.indexOf('acceptDrop:');
        const getTransformedIdx = capsuleSrc.indexOf('get_transformed_position', acceptDropIdx);
        const hideIdx = capsuleSrc.indexOf('this.hide()', acceptDropIdx);
        assert(acceptDropIdx !== -1 && getTransformedIdx !== -1 && hideIdx !== -1 && getTransformedIdx < hideIdx,
            'dropCapsuleView must read get_transformed_position() before hiding actor on drop');
        assert(capsuleSrc.includes('resolveDropStageCoords('), 'dropCapsuleView must convert drop coordinates to stage space');
        assert(capsuleSrc.includes('getScaledDropCapsuleMetrics('), 'dropCapsuleView must apply HiDPI scale factor to offsets, padding, and thresholds');
        assert(capsuleSrc.includes('observeStageScaleFactor('), 'dropCapsuleView must observe stage scale-factor changes');

        // 3. RadialMenuView: missing-tool callback on disabled slice/sub-action activation
        assert(radialSrc.includes('onMissingTool'), 'radialMenuView must support onMissingTool callback for disabled slices');

        // 4. extension.js: cancelAction, onNotify, cancellation suppression, and error sanitization
        assert(extSrc.includes('cancelAction: () => processor.cancelActive()'), 'extension.js must wire cancelAction to processor.cancelActive()');
        assert(extSrc.includes('onNotify:'), 'extension.js must wire onNotify for empty-state and missing-tool feedback');
        assert(extSrc.includes('sanitizeUserErrorMessage('), 'extension.js must sanitize error messages before Main.notifyError');
        assert(extSrc.includes('isCancellationError('), 'extension.js must suppress error notifications for user cancellations');
    });

    test('FileProcessorService multi-file rotate-image runs concurrently with deterministic collision-free naming, input order, and failFast cancellation', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-rotate-conc-XXXXXX');
        const dirA = GLib.build_filenamev([baseTmp, 'dirA']);
        const dirB = GLib.build_filenamev([baseTmp, 'dirB']);
        GLib.mkdir_with_parents(dirA, 0o700);
        GLib.mkdir_with_parents(dirB, 0o700);

        const tracker = new ResourceTracker();
        try {
            const img0 = GLib.build_filenamev([dirA, 'photo.png']);
            const img1 = GLib.build_filenamev([dirA, 'photo.PNG']);
            const img2 = GLib.build_filenamev([dirA, '-leading.png']);
            const img3 = GLib.build_filenamev([dirB, 'photo.png']);
            const img4 = GLib.build_filenamev([dirB, 'second.png']);
            const existingEdited = GLib.build_filenamev([dirA, 'photo_edited.png']);

            for (const [p, payload] of [
                [img0, 'IMG0'],
                [img1, 'IMG1'],
                [img2, 'IMG2'],
                [img3, 'IMG3'],
                [img4, 'IMG4'],
                [existingEdited, 'PREEXISTING'],
            ])
                GLib.file_set_contents(p, payload);

            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({magick: true}),
            };

            // 1. Concurrent execution + out-of-order completion -> deterministic naming & input order
            const delaysMs = [45, 5, 30, 10, 20];
            let inFlight = 0;
            let maxInFlight = 0;

            const fakeExec = async (argv, {cancellable}) => {
                const outPath = argv.at(-1);
                const itemMatch = outPath.match(/\/item-(\d+)\//);
                const idx = itemMatch ? Number(itemMatch[1]) : 0;
                const delay = delaysMs[idx % delaysMs.length];
                inFlight++;
                if (inFlight > maxInFlight)
                    maxInFlight = inFlight;

                try {
                    await new Promise((resolve, reject) => {
                        if (cancellable?.is_cancelled()) {
                            reject(new Gio.IOErrorEnum({
                                code: Gio.IOErrorEnum.CANCELLED,
                                message: 'Operation cancelled',
                            }));
                            return;
                        }
                        GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                            resolve();
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                    GLib.file_set_contents(outPath, `ROTATED-${idx}`);
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                } finally {
                    inFlight--;
                }
            };

            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: fakeExec,
            });

            const inputs = [img0, img1, img2, img3, img4];
            const res = await processor.executeAction(
                {action: 'rotate-image', degrees: 90, tool: 'magick'},
                inputs
            );

            const expectedCeiling = Math.min(4, Math.max(2, GLib.get_num_processors()));
            assertEqual(res.ok, true);
            assertEqual(res.succeeded, 5);
            assertEqual(res.failed, 0);
            assert(maxInFlight >= 2, `Expected concurrent rotate-image execution (maxInFlight=${maxInFlight})`);
            assert(
                maxInFlight <= expectedCeiling,
                `Expected maxInFlight (${maxInFlight}) <= concurrency ceiling (${expectedCeiling})`
            );
            assertDeepEqual(res.outputPaths, [
                GLib.build_filenamev([dirA, 'photo_edited_2.png']),
                GLib.build_filenamev([dirA, 'photo_edited_3.png']),
                GLib.build_filenamev([dirA, '-leading_edited.png']),
                GLib.build_filenamev([dirB, 'photo_edited.png']),
                GLib.build_filenamev([dirB, 'second_edited.png']),
            ]);

            // Verify every output exists and matches its deterministic staged payload
            for (let i = 0; i < res.outputPaths.length; i++) {
                assertEqual(Gio.File.new_for_path(res.outputPaths[i]).query_exists(null), true);
                const text = await readTextFile(res.outputPaths[i]);
                assertEqual(text, `ROTATED-${i}`);
            }
            // Pre-existing file and originals remain untouched
            assertEqual(await readTextFile(existingEdited), 'PREEXISTING');
            assertEqual(await readTextFile(img0), 'IMG0');

            // 2. failFast cancellation: first failure cancels sibling workers and stops queued items
            let startedCount = 0;
            let siblingSawCancel = false;
            const failFastExec = async (argv, {cancellable}) => {
                const idx = startedCount++;
                if (idx === 0) {
                    await new Promise(resolve => {
                        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                            resolve();
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                    return {ok: false, exitStatus: 1, stdout: '', stderr: 'corrupt image header'};
                }

                await new Promise(resolve => {
                    let done = false;
                    let timerId = 0;
                    let cancelId = 0;
                    const finish = () => {
                        if (done)
                            return;
                        done = true;
                        if (timerId) {
                            GLib.Source.remove(timerId);
                            timerId = 0;
                        }
                        if (cancelId && cancellable) {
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
                        }
                        resolve();
                    };
                    if (cancellable) {
                        if (cancellable.is_cancelled()) {
                            siblingSawCancel = true;
                            finish();
                            return;
                        }
                        cancelId = cancellable.connect(() => {
                            siblingSawCancel = true;
                            finish();
                        });
                    }
                    timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                        timerId = 0;
                        finish();
                        return GLib.SOURCE_REMOVE;
                    });
                });

                if (cancellable?.is_cancelled()) {
                    throw new Gio.IOErrorEnum({
                        code: Gio.IOErrorEnum.CANCELLED,
                        message: 'Operation cancelled',
                    });
                }
                GLib.file_set_contents(argv.at(-1), `ROTATED-FF-${idx}`);
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            };

            const failFastInputs = [];
            for (let i = 0; i < 8; i++) {
                const p = GLib.build_filenamev([baseTmp, `ff_${i}.png`]);
                GLib.file_set_contents(p, `FF-${i}`);
                failFastInputs.push(p);
            }

            const ffProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: failFastExec,
            });

            let ffErr = null;
            try {
                await ffProcessor.executeAction(
                    {action: 'rotate-image', degrees: 180, tool: 'magick'},
                    failFastInputs
                );
            } catch (err) {
                ffErr = err;
            }
            assert(ffErr !== null, 'failFast rotate-image must reject on worker error');
            assert(ffErr.message.includes('corrupt image header'), `Expected worker error, got: ${ffErr.message}`);
            assertEqual(siblingSawCancel, true, 'failFast must cancel active sibling workers');
            assert(
                startedCount < failFastInputs.length,
                `failFast must prevent queued items from starting (started ${startedCount}/${failFastInputs.length})`
            );
            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released after failFast');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('FileProcessorService pdf-split preserves natural page order, rejects empty pages, and avoids per-page query_info_async calls', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-split-opt-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const pdfPath = GLib.build_filenamev([baseTmp, 'manual.pdf']);
            GLib.file_set_contents(pdfPath, '%PDF-1.4\n% 12 pages\n');

            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({qpdf: true}),
            };

            // 1. Natural page ordering + zero per-page query_info_async calls
            let capturedStageDir = '';
            const splitExecOk = async argv => {
                const templatePath = argv.at(-1);
                const stageDir = GLib.path_get_dirname(templatePath);
                capturedStageDir = stageDir;
                const stem = GLib.path_get_basename(templatePath).replace(/\.pdf$/i, '');
                // Create pages out of numeric order (1..12) plus a non-PDF file to verify filtering
                for (const pageNum of [10, 2, 12, 1, 11, 3, 9, 4, 8, 5, 7, 6]) {
                    const outFile = GLib.build_filenamev([stageDir, `${stem}-${pageNum}.pdf`]);
                    GLib.file_set_contents(outFile, `%PDF-1.4\n% page ${pageNum}\n`);
                }
                GLib.file_set_contents(GLib.build_filenamev([stageDir, 'notes.txt']), 'ignore');
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            };

            const processorOk = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: splitExecOk,
            });

            let perPageQueryInfoCalls = 0;
            const origQueryInfo = Gio.File.prototype.query_info_async;
            Gio.File.prototype.query_info_async = function (attrs, ...rest) {
                const p = this.get_path?.() ?? '';
                if (capturedStageDir && p.startsWith(`${capturedStageDir}/`) && p.endsWith('.pdf'))
                    perPageQueryInfoCalls++;
                return origQueryInfo.call(this, attrs, ...rest);
            };

            let splitRes;
            try {
                splitRes = await processorOk.executeAction(
                    {action: 'split-pdf', tool: 'qpdf'},
                    [pdfPath]
                );
            } finally {
                Gio.File.prototype.query_info_async = origQueryInfo;
            }

            assertEqual(splitRes.ok, true);
            assertEqual(perPageQueryInfoCalls, 0, 'pdf-split must not call query_info_async per split page');
            const expectedDir = GLib.build_filenamev([baseTmp, 'manual_pages']);
            const expectedOutputs = [];
            for (let pageNum = 1; pageNum <= 12; pageNum++)
                expectedOutputs.push(GLib.build_filenamev([expectedDir, `manual_page-${pageNum}.pdf`]));
            assertDeepEqual(splitRes.outputPaths, expectedOutputs);
            for (let pageNum = 1; pageNum <= 12; pageNum++) {
                const content = await readTextFile(splitRes.outputPaths[pageNum - 1]);
                assert(content.includes(`% page ${pageNum}`), `Page ${pageNum} content mismatch`);
            }

            // 2. Empty-page rejection: 0-byte generated page rejects before copying or creating target dir
            const splitExecEmpty = async argv => {
                const templatePath = argv.at(-1);
                const stageDir = GLib.path_get_dirname(templatePath);
                const stem = GLib.path_get_basename(templatePath).replace(/\.pdf$/i, '');
                GLib.file_set_contents(GLib.build_filenamev([stageDir, `${stem}-1.pdf`]), '%PDF-1.4\n% ok\n');
                GLib.file_set_contents(GLib.build_filenamev([stageDir, `${stem}-2.pdf`]), '');
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            };

            const processorEmpty = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: splitExecEmpty,
            });

            let emptyErr = null;
            try {
                await processorEmpty.executeAction(
                    {action: 'split-pdf', tool: 'qpdf'},
                    [pdfPath]
                );
            } catch (err) {
                emptyErr = err;
            }
            assert(emptyErr !== null, 'pdf-split must reject when any generated page is empty');
            assert(
                emptyErr.message.includes('Generated page file is empty') &&
                emptyErr.message.includes('manual_page-2.pdf'),
                `Expected empty page error, got: ${emptyErr.message}`
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([baseTmp, 'manual_pages_2'])).query_exists(null),
                false,
                'Empty-page failure must not create destination directory or partial outputs'
            );
            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released after pdf-split tests');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('video compression presets, stream-copy mute, and WAV extraction capabilities and argv builders', () => {
        const ALL_TOOLS = {
            ffmpeg: true,
            nice: true,
        };

        // 1. classifyFiles exposes allVideos accurately
        assertEqual(classifyFiles([]).allVideos, false);
        assertEqual(classifyFiles(['/media/clip.mp4', '/media/demo.mkv']).allVideos, true);
        assertEqual(classifyFiles(['/media/clip.mp4', '/media/song.mp3']).allVideos, false);
        assertEqual(classifyFiles(['/media/song.flac']).allVideos, false);

        // 2. buildMenuSlices for video selection with ffmpeg available
        const videoSlices = buildMenuSlices(['/media/capture.mkv'], ALL_TOOLS, {
            videoCompressPreset: '1080p',
        });
        const compressSlice = videoSlices.find(s => s.id === 'compress');
        assertEqual(compressSlice.enabled, true);
        assertEqual(compressSlice.missingPackage, null);
        assertDeepEqual(
            compressSlice.subActions.map(s => ({
                label: s.label,
                action: s.action,
                preset: s.preset,
                targetExt: s.targetExt,
                tool: s.tool,
                enabled: s.enabled,
            })),
            [
                {label: '1080p', action: 'compress-video', preset: '1080p', targetExt: 'mp4', tool: 'ffmpeg', enabled: true},
                {label: '720p', action: 'compress-video', preset: '720p', targetExt: 'mp4', tool: 'ffmpeg', enabled: true},
                {label: 'Small', action: 'compress-video', preset: 'small', targetExt: 'mp4', tool: 'ffmpeg', enabled: true},
            ]
        );
        assertDeepEqual(compressSlice.directAction, {
            id: 'compress-video-1080p',
            label: 'Compress',
            action: 'compress-video',
            preset: '1080p',
            targetExt: 'mp4',
            tool: 'ffmpeg',
            enabled: true,
        });

        // Default videoCompressPreset falls back to 720p
        const defaultVideoCompress = buildMenuSlices(['/media/capture.mp4'], ALL_TOOLS).find(s => s.id === 'compress');
        assertEqual(defaultVideoCompress.directAction.preset, '720p');
        assertEqual(defaultVideoCompress.directAction.targetExt, 'mp4');

        // Convert slice for video includes WAV and Mute
        const videoConvert = videoSlices.find(s => s.id === 'convert');
        assertEqual(videoConvert.enabled, true);
        const wavSub = videoConvert.subActions.find(s => s.targetExt === 'wav');
        assert(Boolean(wavSub), 'Convert slice must include WAV for video files');
        assertEqual(wavSub.label, 'WAV');
        assertEqual(wavSub.action, 'convert');
        assertEqual(wavSub.tool, 'ffmpeg');
        assertEqual(wavSub.enabled, true);

        const muteSub = videoConvert.subActions.find(s => s.action === 'mute-video');
        assert(Boolean(muteSub), 'Convert slice must include Mute for video files');
        assertEqual(muteSub.label, 'Mute');
        assertEqual(muteSub.tool, 'ffmpeg');
        assertEqual(muteSub.enabled, true);

        // 3. Audio selection includes WAV, omits Mute, and disables Compress with Image/PDF/Video only
        const audioSlices = buildMenuSlices(['/media/track.flac'], ALL_TOOLS);
        const audioConvert = audioSlices.find(s => s.id === 'convert');
        assert(audioConvert.subActions.some(s => s.action === 'convert' && s.targetExt === 'wav'));
        assert(!audioConvert.subActions.some(s => s.action === 'mute-video'));

        const audioCompress = audioSlices.find(s => s.id === 'compress');
        assertEqual(audioCompress.enabled, false);
        assertEqual(audioCompress.missingPackage, 'Image/PDF/Video only');
        assertEqual(audioCompress.directAction, null);
        assert(
            formatMissingToolMessage({label: 'Compress', missingPackage: 'Image/PDF/Video only'})
                .includes('image, PDF, and video'),
            'Image/PDF/Video only message must be clear and user-friendly'
        );

        // 4. Missing ffmpeg disables Compress, WAV, and Mute with missingPackage: 'ffmpeg'
        const noFfmpegSlices = buildMenuSlices(['/media/capture.mp4'], {});
        const noFfmpegCompress = noFfmpegSlices.find(s => s.id === 'compress');
        assertEqual(noFfmpegCompress.enabled, false);
        assertEqual(noFfmpegCompress.missingPackage, 'ffmpeg');
        assertEqual(noFfmpegCompress.directAction, null);
        assert(noFfmpegCompress.subActions.every(s => !s.enabled && s.missingPackage === 'ffmpeg'));

        const noFfmpegConvert = noFfmpegSlices.find(s => s.id === 'convert');
        assertEqual(noFfmpegConvert.enabled, false);
        assertEqual(noFfmpegConvert.missingPackage, 'ffmpeg');
        assertEqual(noFfmpegConvert.subActions.find(s => s.targetExt === 'wav').missingPackage, 'ffmpeg');
        assertEqual(noFfmpegConvert.subActions.find(s => s.action === 'mute-video').missingPackage, 'ffmpeg');

        // 5. buildVideoCompress argv verification across all presets
        for (const [preset, expectedHeight, expectedCrf] of [
            ['1080p', '1080', '23'],
            ['720p', '720', '26'],
            ['small', '480', '30'],
        ]) {
            const plan = buildVideoCompress({
                inputPath: '/tmp/recording.mkv',
                stagingOut: '/tmp/stage/output.mp4',
                preset,
                availableTools: ALL_TOOLS,
            });
            assertEqual(plan.strategy, 'argv');
            assertEqual(plan.tool, 'ffmpeg');
            assertEqual(plan.expectedOutput, '/tmp/stage/output.mp4');
            assertEqual(plan.argv[0], 'nice');
            assert(plan.argv.includes('-nostdin'));
            assert(plan.argv.includes('-hide_banner'));
            assert(plan.argv.includes('-loglevel') && plan.argv.includes('error'));
            assert(plan.argv.includes('-y'));
            const protoIdx = plan.argv.indexOf('-protocol_whitelist');
            const inputIdx = plan.argv.indexOf('-i');
            assert(protoIdx !== -1 && plan.argv[protoIdx + 1] === 'file');
            assert(protoIdx < inputIdx, '-protocol_whitelist file must precede -i in buildVideoCompress');
            const vfIdx = plan.argv.indexOf('-vf');
            assert(vfIdx !== -1, 'buildVideoCompress must specify a -vf scale filter');
            const vf = plan.argv[vfIdx + 1];
            assert(vf.includes('scale=-2:'), 'scale filter must preserve aspect ratio with even width (-2)');
            assert(vf.includes(`min(${expectedHeight},trunc(ih/2)*2)`), `scale filter must cap height at ${expectedHeight} without upscaling and keep even height`);
            assert(plan.argv.includes('libx264'));
            assert(plan.argv.includes('-preset') && plan.argv.includes('fast'));
            assertEqual(plan.argv[plan.argv.indexOf('-crf') + 1], expectedCrf);
            assert(plan.argv.includes('aac'));
            assert(plan.argv.includes('-movflags') && plan.argv.includes('+faststart'));
            assertEqual(plan.argv.at(-1), '/tmp/stage/output.mp4');
        }

        // Default preset when omitted is 720p
        const defaultComp = buildVideoCompress({
            inputPath: '/tmp/recording.mp4',
            stagingOut: '/tmp/stage/output.mp4',
            availableTools: {ffmpeg: true},
        });
        assertEqual(defaultComp.argv[0], 'ffmpeg');
        assert(defaultComp.argv[defaultComp.argv.indexOf('-vf') + 1].includes('min(720,trunc(ih/2)*2)'));

        // Invalid preset and missing ffmpeg errors
        assertThrows(() => buildVideoCompress({
            inputPath: '/tmp/recording.mp4',
            stagingOut: '/tmp/stage/output.mp4',
            preset: '4k',
            availableTools: ALL_TOOLS,
        }), 'Unsupported video compression preset');
        assertThrows(() => buildVideoCompress({
            inputPath: '/tmp/recording.mp4',
            stagingOut: '/tmp/stage/output.mp4',
            preset: '',
            availableTools: ALL_TOOLS,
        }), 'Unsupported video compression preset');
        assertThrows(() => buildVideoCompress({
            inputPath: '/tmp/recording.mp4',
            stagingOut: '/tmp/stage/output.mp4',
            preset: '720p',
            availableTools: {},
        }), 'FFmpeg is not installed');
        assertThrows(() => buildVideoCompress({
            inputPath: '/tmp/../escape.mp4',
            stagingOut: '/tmp/stage/output.mp4',
            preset: '720p',
            availableTools: ALL_TOOLS,
        }), 'parent directory traversal');

        // 6. buildVideoMute argv verification & error handling
        const mutePlan = buildVideoMute({
            inputPath: '/tmp/clip.mkv',
            stagingOut: '/tmp/stage/output.mkv',
            availableTools: ALL_TOOLS,
        });
        assertEqual(mutePlan.strategy, 'argv');
        assertEqual(mutePlan.tool, 'ffmpeg');
        assertEqual(mutePlan.argv[0], 'nice');
        const muteProtoIdx = mutePlan.argv.indexOf('-protocol_whitelist');
        const muteInputIdx = mutePlan.argv.indexOf('-i');
        assert(muteProtoIdx !== -1 && mutePlan.argv[muteProtoIdx + 1] === 'file');
        assert(muteProtoIdx < muteInputIdx, '-protocol_whitelist file must precede -i in buildVideoMute');
        assertEqual(mutePlan.argv[mutePlan.argv.indexOf('-c:v') + 1], 'copy');
        assert(mutePlan.argv.includes('-an'));
        assertEqual(mutePlan.argv.at(-1), '/tmp/stage/output.mkv');

        assertThrows(() => buildVideoMute({
            inputPath: '/tmp/clip.mkv',
            stagingOut: '/tmp/stage/output.mkv',
            availableTools: {},
        }), 'FFmpeg is not installed');

        // 7. buildMediaConvert WAV argv verification & missing ffmpeg
        const wavPlan = buildMediaConvert({
            inputPath: '/tmp/clip.mp4',
            stagingOut: '/tmp/stage/output.wav',
            targetExt: 'wav',
            availableTools: ALL_TOOLS,
        });
        assertEqual(wavPlan.strategy, 'argv');
        assertEqual(wavPlan.tool, 'ffmpeg');
        const wavProtoIdx = wavPlan.argv.indexOf('-protocol_whitelist');
        const wavInputIdx = wavPlan.argv.indexOf('-i');
        assert(wavProtoIdx !== -1 && wavPlan.argv[wavProtoIdx + 1] === 'file');
        assert(wavProtoIdx < wavInputIdx, '-protocol_whitelist file must precede -i in WAV convert');
        assert(wavPlan.argv.includes('-vn'));
        assertEqual(wavPlan.argv[wavPlan.argv.indexOf('-c:a') + 1], 'pcm_s16le');
        assertEqual(wavPlan.argv.at(-1), '/tmp/stage/output.wav');

        assertThrows(() => buildMediaConvert({
            inputPath: '/tmp/clip.mp4',
            stagingOut: '/tmp/stage/output.wav',
            targetExt: 'wav',
            availableTools: {},
        }), 'FFmpeg is not installed');

        // 8. buildActionPlan dispatches compress-video, mute-video, and wav convert cleanly
        const dispatchedCompress = buildActionPlan({
            action: {action: 'compress-video', preset: 'small', targetExt: 'mp4'},
            inputPaths: ['/tmp/clip.mov'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.mp4',
            availableTools: ALL_TOOLS,
        });
        assert(dispatchedCompress.argv.includes('libx264'));
        assert(dispatchedCompress.argv[dispatchedCompress.argv.indexOf('-vf') + 1].includes('min(480,trunc(ih/2)*2)'));

        const dispatchedMute = buildActionPlan({
            action: {action: 'mute-video'},
            inputPaths: ['/tmp/clip.mov'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.mov',
            availableTools: ALL_TOOLS,
        });
        assert(dispatchedMute.argv.includes('-an') && dispatchedMute.argv.includes('copy'));

        const dispatchedWav = buildActionPlan({
            action: {action: 'convert', targetExt: 'wav'},
            inputPaths: ['/tmp/clip.mov'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.wav',
            availableTools: ALL_TOOLS,
        });
        assert(dispatchedWav.argv.includes('pcm_s16le'));

        assertThrows(() => buildActionPlan({
            action: {action: 'compress-video', preset: 'invalid'},
            inputPaths: ['/tmp/clip.mov'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.mp4',
            availableTools: ALL_TOOLS,
        }), 'Unsupported video compression preset');
    });

    test('FileProcessorService runs compress-video, mute-video, and wav convert safely with staging cleanup', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-video-proc-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const mkvPath = GLib.build_filenamev([baseTmp, 'capture.mkv']);
            GLib.file_set_contents(mkvPath, 'ORIGINAL-MKV-BYTES');

            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({ffmpeg: true}),
            };

            const seenStageDirs = [];
            const mockExec = async argv => {
                const outPath = argv.at(-1);
                seenStageDirs.push(GLib.path_get_dirname(outPath));
                GLib.file_set_contents(outPath, `PROCESSED:${argv.join(' ')}`);
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            };

            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: mockExec,
            });

            // 1. compress-video produces .mp4 without modifying original .mkv
            const compRes = await processor.executeAction(
                {action: 'compress-video', preset: '720p', targetExt: 'mp4', tool: 'ffmpeg'},
                [mkvPath]
            );
            assertEqual(compRes.ok, true);
            assertDeepEqual(compRes.outputPaths, [GLib.build_filenamev([baseTmp, 'capture_edited.mp4'])]);
            assertEqual(isSafeOutputPath(compRes.outputPaths[0], [mkvPath]), true);
            assertEqual(await readTextFile(mkvPath), 'ORIGINAL-MKV-BYTES');
            assert((await readTextFile(compRes.outputPaths[0])).includes('libx264'));

            // 2. mute-video preserves source .mkv extension without modifying original
            const muteRes = await processor.executeAction(
                {action: 'mute-video', tool: 'ffmpeg'},
                [mkvPath]
            );
            assertEqual(muteRes.ok, true);
            assertDeepEqual(muteRes.outputPaths, [GLib.build_filenamev([baseTmp, 'capture_edited.mkv'])]);
            assertEqual(isSafeOutputPath(muteRes.outputPaths[0], [mkvPath]), true);
            assertEqual(await readTextFile(mkvPath), 'ORIGINAL-MKV-BYTES');
            assert((await readTextFile(muteRes.outputPaths[0])).includes('-c:v copy -an'));

            // 3. convert to WAV produces .wav without modifying original
            const wavRes = await processor.executeAction(
                {action: 'convert', targetExt: 'wav', tool: 'ffmpeg'},
                [mkvPath]
            );
            assertEqual(wavRes.ok, true);
            assertDeepEqual(wavRes.outputPaths, [GLib.build_filenamev([baseTmp, 'capture.wav'])]);
            assertEqual(isSafeOutputPath(wavRes.outputPaths[0], [mkvPath]), true);
            assert((await readTextFile(wavRes.outputPaths[0])).includes('pcm_s16le'));

            // All staging directories were cleaned up
            for (const stageDir of seenStageDirs) {
                assertEqual(
                    Gio.File.new_for_path(stageDir).query_exists(null),
                    false,
                    `Staging directory must be cleaned up: ${stageDir}`
                );
            }

            // 4. Cancellation during compress-video cleans up /tmp staging dir and leaves no partial output
            let cancelledStageDir = '';
            const cancelCancellable = new Gio.Cancellable();
            const cancelProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async (argv, {cancellable}) => {
                    cancelledStageDir = GLib.path_get_dirname(argv.at(-1));
                    GLib.file_set_contents(argv.at(-1), 'PARTIAL');
                    cancelCancellable.cancel();
                    if (cancellable?.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Operation cancelled',
                        });
                    }
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
            });

            let cancelErr = null;
            try {
                await cancelProcessor.executeAction(
                    {action: 'compress-video', preset: 'small', targetExt: 'mp4', tool: 'ffmpeg'},
                    [mkvPath],
                    {cancellable: cancelCancellable}
                );
            } catch (err) {
                cancelErr = err;
            }
            assert(cancelErr !== null, 'Cancelled compress-video must reject');
            assert(Boolean(cancelledStageDir), 'Expected staging dir to be created before cancellation');
            assertEqual(
                Gio.File.new_for_path(cancelledStageDir).query_exists(null),
                false,
                'Cancelled compress-video must clean up staging directory'
            );
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([baseTmp, 'capture_edited_2.mp4'])).query_exists(null),
                false,
                'Cancelled compress-video must not copy partial output'
            );
            assertEqual(await readTextFile(mkvPath), 'ORIGINAL-MKV-BYTES');
            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });
});

describe('Nomon File - Offline PDF-to-PNG & PDF-to-JPG Export (Ghostscript -dSAFER)', () => {
    test('toolCapabilities enables pdf-to-png and pdf-to-jpg only when gs is available', () => {
        const withGsOnly = buildMenuSlices(['/docs/report.pdf'], {gs: true});
        const pdfSliceGsOnly = withGsOnly[0];
        assertEqual(pdfSliceGsOnly.id, 'convert');
        assertEqual(pdfSliceGsOnly.label, 'PDF');
        assertEqual(pdfSliceGsOnly.enabled, true);
        assertEqual(pdfSliceGsOnly.missingPackage, null);

        const pngSub = pdfSliceGsOnly.subActions.find(s => s.id === 'pdf-to-png');
        const jpgSub = pdfSliceGsOnly.subActions.find(s => s.id === 'pdf-to-jpg');
        assertDeepEqual(pngSub, {
            id: 'pdf-to-png',
            label: 'Export PNG Pages',
            action: 'render-pdf-images',
            targetExt: 'png',
            tool: 'gs',
            enabled: true,
            missingPackage: null,
        });
        assertDeepEqual(jpgSub, {
            id: 'pdf-to-jpg',
            label: 'Export JPG Pages',
            action: 'render-pdf-images',
            targetExt: 'jpg',
            tool: 'gs',
            enabled: true,
            missingPackage: null,
        });

        // Without gs, both export actions are disabled with missingPackage: 'ghostscript'
        const withoutGs = buildMenuSlices(['/docs/report.pdf'], {qpdf: true});
        const pngDisabled = withoutGs[0].subActions.find(s => s.id === 'pdf-to-png');
        const jpgDisabled = withoutGs[0].subActions.find(s => s.id === 'pdf-to-jpg');
        assertEqual(pngDisabled.enabled, false);
        assertEqual(pngDisabled.missingPackage, 'ghostscript');
        assertEqual(jpgDisabled.enabled, false);
        assertEqual(jpgDisabled.missingPackage, 'ghostscript');

        // Multi-PDF selection does not expose single-PDF export actions
        const multiPdf = buildMenuSlices(['/docs/a.pdf', '/docs/b.pdf'], {gs: true});
        assertEqual(multiPdf[0].subActions.length, 0);
    });

    test('buildPdfImagesOutputDir produces collision-safe <stem>-pages-png and <stem>-pages-jpg directories', () => {
        assertEqual(
            buildPdfImagesOutputDir({
                inputPath: '/docs/report.pdf',
                targetExt: 'png',
                existingNames: ['report.pdf'],
            }),
            '/docs/report-pages-png'
        );
        assertEqual(
            buildPdfImagesOutputDir({
                inputPath: '/docs/report.pdf',
                targetExt: 'png',
                existingNames: ['report.pdf', 'report-pages-png', 'report-pages-png_2'],
            }),
            '/docs/report-pages-png_3'
        );
        assertEqual(
            buildPdfImagesOutputDir({
                inputPath: '/docs/My Report (2026).pdf',
                targetExt: 'jpg',
                existingNames: ['My Report (2026).pdf', 'My Report (2026)-pages-jpg'],
            }),
            '/docs/My Report (2026)-pages-jpg_2'
        );
        assertEqual(
            buildPdfImagesOutputDir({
                inputPath: '/docs/-leading-dash.pdf',
                targetExt: 'png',
                existingNames: [],
            }),
            '/docs/-leading-dash-pages-png'
        );
        assertThrows(() => buildPdfImagesOutputDir({
            inputPath: '/docs/report.pdf',
            targetExt: 'bmp',
        }), 'Unsupported PDF image export format');
    });

    test('commandBuilder builds shell-free gs -dSAFER argv for PNG/JPG and guards special/dash filenames', () => {
        const pngPlan = buildPdfRenderImages({
            inputPath: '/docs/My Report (v2).pdf',
            stagingDir: '/tmp/stage',
            targetExt: 'png',
            availableTools: {gs: true, nice: true},
        });
        assertEqual(pngPlan.strategy, 'render-pdf-images');
        assertEqual(pngPlan.tool, 'gs');
        assertEqual(pngPlan.targetExt, 'png');
        assertEqual(pngPlan.outputTemplate, '/tmp/stage/page-%03d.png');
        assertDeepEqual(pngPlan.argv, [
            'nice', '-n', '10',
            'gs',
            '-dSAFER',
            '-dBATCH',
            '-dNOPAUSE',
            '-dQUIET',
            '-r150',
            '-sDEVICE=png16m',
            '-sOutputFile=/tmp/stage/page-%03d.png',
            '--',
            '/docs/My Report (v2).pdf',
        ]);

        const jpgPlan = buildPdfRenderImages({
            inputPath: '/docs/-leading-dash $pecial #1.pdf',
            stagingDir: '/tmp/stage',
            targetExt: 'jpg',
            availableTools: {gs: true},
        });
        assertEqual(jpgPlan.strategy, 'render-pdf-images');
        assertEqual(jpgPlan.tool, 'gs');
        assertEqual(jpgPlan.targetExt, 'jpg');
        assertDeepEqual(jpgPlan.argv, [
            'gs',
            '-dSAFER',
            '-dBATCH',
            '-dNOPAUSE',
            '-dQUIET',
            '-r150',
            '-sDEVICE=jpeg',
            '-dJPEGQ=90',
            '-sOutputFile=/tmp/stage/page-%03d.jpg',
            '--',
            '/docs/-leading-dash $pecial #1.pdf',
        ]);
        const termIdx = jpgPlan.argv.indexOf('--');
        assert(termIdx !== -1 && jpgPlan.argv[termIdx + 1] === '/docs/-leading-dash $pecial #1.pdf');

        // Relative leading-dash filename is also positioned strictly after `--`
        const relDashPlan = buildActionPlan({
            action: {action: 'render-pdf-images', targetExt: 'png'},
            inputPaths: ['-evil-flag.pdf'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.png',
            availableTools: {gs: true},
        });
        assertEqual(relDashPlan.argv.includes('-dSAFER'), true);
        assertEqual(relDashPlan.argv[relDashPlan.argv.indexOf('--') + 1], '-evil-flag.pdf');

        // Alias dispatch works for pdf-to-png and pdf-to-jpg
        const aliasJpg = buildActionPlan({
            action: {action: 'pdf-to-jpg'},
            inputPaths: ['/docs/a.pdf'],
            stagingDir: '/tmp/stage',
            profileDir: '',
            stagingOut: '/tmp/stage/output.jpg',
            availableTools: {gs: true},
        });
        assertEqual(aliasJpg.targetExt, 'jpg');
        assert(aliasJpg.argv.includes('-sDEVICE=jpeg') && aliasJpg.argv.includes('-dJPEGQ=90'));

        assertThrows(() => buildPdfRenderImages({
            inputPath: '/docs/a.pdf',
            stagingDir: '/tmp/stage',
            targetExt: 'png',
            availableTools: {},
        }), 'Ghostscript (gs) is required');

        assertThrows(() => buildPdfRenderImages({
            inputPath: '/docs/a.pdf',
            stagingDir: '/tmp/stage',
            targetExt: 'gif',
            availableTools: {gs: true},
        }), 'Unsupported PDF image export format');

        assertThrows(() => buildPdfRenderImages({
            inputPath: '/docs/../escape.pdf',
            stagingDir: '/tmp/stage',
            targetExt: 'png',
            availableTools: {gs: true},
        }), 'parent directory traversal');
    });

    test('FileProcessorService render-pdf-images exports pages to collision-safe subfolder, notifies count/folder, and cleans up on failure/cancellation', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-pdf-img-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const pdfPath = GLib.build_filenamev([baseTmp, 'slides.pdf']);
            GLib.file_set_contents(pdfPath, '%PDF-1.4\n% mock slides\n');

            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({gs: true}),
            };

            const seenStageDirs = [];
            const mockGsExec = async argv => {
                assert(argv.includes('-dSAFER'), 'gs invocation must include -dSAFER');
                const outArg = argv.find(a => a.startsWith('-sOutputFile='));
                assert(Boolean(outArg), 'gs invocation must include -sOutputFile=');
                const templatePath = outArg.slice('-sOutputFile='.length);
                const stageDir = GLib.path_get_dirname(templatePath);
                seenStageDirs.push(stageDir);
                const ext = templatePath.endsWith('.jpg') ? 'jpg' : 'png';
                for (const num of [2, 1, 3]) {
                    const fileName = `page-${String(num).padStart(3, '0')}.${ext}`;
                    GLib.file_set_contents(GLib.build_filenamev([stageDir, fileName]), `IMG-${ext}-${num}`);
                }
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            };

            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: mockGsExec,
            });

            // 1. Export PNG pages into slides-pages-png
            const pngRes = await processor.executeAction(
                {id: 'pdf-to-png', action: 'render-pdf-images', targetExt: 'png', tool: 'gs'},
                [pdfPath]
            );
            assertEqual(pngRes.ok, true);
            assertEqual(pngRes.message, 'Exported 3 PNG pages to slides-pages-png');
            const pngDir = GLib.build_filenamev([baseTmp, 'slides-pages-png']);
            assertEqual(pngRes.targetDir, pngDir);
            assertDeepEqual(pngRes.outputPaths, [
                GLib.build_filenamev([pngDir, 'page-001.png']),
                GLib.build_filenamev([pngDir, 'page-002.png']),
                GLib.build_filenamev([pngDir, 'page-003.png']),
            ]);

            // 2. Collision creates slides-pages-png_2
            const pngRes2 = await processor.executeAction(
                {id: 'pdf-to-png', action: 'render-pdf-images', targetExt: 'png', tool: 'gs'},
                [pdfPath]
            );
            assertEqual(pngRes2.ok, true);
            assertEqual(pngRes2.message, 'Exported 3 PNG pages to slides-pages-png_2');
            assertEqual(pngRes2.targetDir, GLib.build_filenamev([baseTmp, 'slides-pages-png_2']));

            // 3. Export JPG pages into slides-pages-jpg
            const jpgRes = await processor.executeAction(
                {id: 'pdf-to-jpg', action: 'render-pdf-images', targetExt: 'jpg', tool: 'gs'},
                [pdfPath]
            );
            assertEqual(jpgRes.ok, true);
            assertEqual(jpgRes.message, 'Exported 3 JPG pages to slides-pages-jpg');
            const jpgDir = GLib.build_filenamev([baseTmp, 'slides-pages-jpg']);
            assertDeepEqual(jpgRes.outputPaths, [
                GLib.build_filenamev([jpgDir, 'page-001.jpg']),
                GLib.build_filenamev([jpgDir, 'page-002.jpg']),
                GLib.build_filenamev([jpgDir, 'page-003.jpg']),
            ]);

            // All staging dirs cleaned up
            for (const dir of seenStageDirs)
                assertEqual(Gio.File.new_for_path(dir).query_exists(null), false, `Staging dir leaked: ${dir}`);

            // 4. gs failure cleans up staging dir and never creates destination subfolder
            let failedStageDir = '';
            const failProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async argv => {
                    const outArg = argv.find(a => a.startsWith('-sOutputFile='));
                    failedStageDir = GLib.path_get_dirname(outArg.slice('-sOutputFile='.length));
                    GLib.file_set_contents(GLib.build_filenamev([failedStageDir, 'page-001.png']), 'PARTIAL');
                    return {ok: false, exitStatus: 1, stdout: '', stderr: 'Error: /syntaxerror in --pdf--'};
                },
            });

            let failErr = null;
            try {
                await failProcessor.executeAction(
                    {id: 'pdf-to-png', action: 'render-pdf-images', targetExt: 'png', tool: 'gs'},
                    [pdfPath]
                );
            } catch (err) {
                failErr = err;
            }
            assert(failErr !== null, 'Failed gs export must reject');
            assertEqual(Gio.File.new_for_path(failedStageDir).query_exists(null), false, 'Failed staging dir must be removed');
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([baseTmp, 'slides-pages-png_3'])).query_exists(null),
                false,
                'Failed gs export must not leave a destination folder'
            );

            // 5. Cancellation during copy cleans up partial destination subfolder cleanly
            const cancelDuringCopy = new Gio.Cancellable();
            const origCopyAsync = Gio.File.prototype.copy_async;
            let copyCalls = 0;
            Gio.File.prototype.copy_async = function (...args) {
                copyCalls++;
                if (copyCalls === 2)
                    cancelDuringCopy.cancel();
                return origCopyAsync.apply(this, args);
            };
            let copyCancelErr = null;
            try {
                await processor.executeAction(
                    {id: 'pdf-to-png', action: 'render-pdf-images', targetExt: 'png', tool: 'gs'},
                    [pdfPath],
                    {cancellable: cancelDuringCopy}
                );
            } catch (err) {
                copyCancelErr = err;
            } finally {
                Gio.File.prototype.copy_async = origCopyAsync;
            }
            assert(copyCancelErr !== null, 'Cancelled copy phase must reject');
            assertEqual(
                Gio.File.new_for_path(GLib.build_filenamev([baseTmp, 'slides-pages-png_3'])).query_exists(null),
                false,
                'Cancelled copy phase must remove partial destination folder'
            );

            // 6. Real Ghostscript end-to-end check when gs is installed
            if (GLib.find_program_in_path('gs')) {
                const realPdfPath = GLib.build_filenamev([baseTmp, '-real multi page.pdf']);
                const minimalTwoPagePdf = [
                    '%PDF-1.4',
                    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
                    '2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj',
                    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] >> endobj',
                    '4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] >> endobj',
                    'xref',
                    '0 5',
                    '0000000000 65535 f ',
                    '0000000009 00000 n ',
                    '0000000058 00000 n ',
                    '0000000125 00000 n ',
                    '0000000192 00000 n ',
                    'trailer << /Size 5 /Root 1 0 R >>',
                    'startxref',
                    '259',
                    '%%EOF',
                    '',
                ].join('\n');
                GLib.file_set_contents(realPdfPath, minimalTwoPagePdf);

                const realProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector);
                const realPng = await realProcessor.executeAction(
                    {id: 'pdf-to-png', action: 'render-pdf-images', targetExt: 'png', tool: 'gs'},
                    [realPdfPath]
                );
                assertEqual(realPng.ok, true);
                assertEqual(realPng.outputPaths.length, 2);
                assertEqual(realPng.message, 'Exported 2 PNG pages to -real multi page-pages-png');
                for (const p of realPng.outputPaths) {
                    const [ok, bytes] = GLib.file_get_contents(p);
                    assertEqual(ok, true);
                    assert(bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50, `Expected valid PNG header for ${p}`);
                }

                const realJpg = await realProcessor.executeAction(
                    {id: 'pdf-to-jpg', action: 'render-pdf-images', targetExt: 'jpg', tool: 'gs'},
                    [realPdfPath]
                );
                assertEqual(realJpg.ok, true);
                assertEqual(realJpg.outputPaths.length, 2);
                assertEqual(realJpg.message, 'Exported 2 JPG pages to -real multi page-pages-jpg');
                for (const p of realJpg.outputPaths) {
                    const [ok, bytes] = GLib.file_get_contents(p);
                    assertEqual(ok, true);
                    assert(bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8, `Expected valid JPEG header for ${p}`);
                }
            }

            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released after pdf image export tests');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });
});

describe('Nomon File - Tool-aware bounded batch concurrency', () => {
    const delayMs = (ms, cancellable = null) => new Promise((resolve, reject) => {
        if (cancellable?.is_cancelled?.()) {
            reject(new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Cancelled',
            }));
            return;
        }
        let cancelId = 0;
        let timerId = 0;
        const finish = (isErr, err = null) => {
            if (timerId) {
                GLib.Source.remove(timerId);
                timerId = 0;
            }
            if (cancelId && cancellable) {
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
            }
            if (isErr)
                reject(err);
            else
                resolve();
        };
        if (cancellable) {
            cancelId = cancellable.connect(() => {
                finish(true, new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Cancelled',
                }));
            });
        }
        timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            timerId = 0;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });
    });

    test('_resolveBatchConcurrency computes tool-aware worker limits across CPU counts', async () => {
        const {FileProcessorService} = await import('../extensions/file/services/fileProcessorService.js');
        const tracker = new ResourceTracker();
        try {
            const fakeSettings = {
                get_int: () => 30,
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {detectAsync: async () => ({})};
            const processor = new FileProcessorService(tracker, fakeSettings, fakeDetector);

            // LibreOffice (needsProfile = true) is always strictly serial
            for (const cpus of [1, 2, 4, 8]) {
                assertEqual(
                    processor._resolveBatchConcurrency({action: 'convert', targetExt: 'pdf'}, ['/a.docx', '/b.docx'], true, cpus),
                    1
                );
            }

            // Heavy actions: compress-video, mute-video, compress-pdf, media convert -> capped at min(2, cpus)
            const heavyCases = [
                [{action: 'compress-video'}, ['/a.mp4', '/b.mp4']],
                [{action: 'mute-video'}, ['/a.mp4', '/b.mp4']],
                [{action: 'compress-pdf'}, ['/a.pdf', '/b.pdf']],
                [{action: 'convert', targetExt: 'mkv'}, ['/a.mp4', '/b.mp4']],
                [{action: 'convert', targetExt: 'mp3'}, ['/a.wav', '/b.wav']],
            ];
            for (const [action, inputs] of heavyCases) {
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 1), 1);
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 2), 2);
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 8), 2);
            }

            // Lighter actions: image, metadata, PDF page, archive -> capped at min(4, cpus)
            const lightCases = [
                [{action: 'compress-image'}, ['/a.png', '/b.png']],
                [{action: 'strip-metadata'}, ['/a.jpg', '/b.jpg']],
                [{action: 'rotate-pdf'}, ['/a.pdf', '/b.pdf']],
                [{action: 'split-pdf'}, ['/a.pdf', '/b.pdf']],
                [{action: 'extract-archive'}, ['/a.zip', '/b.zip']],
                [{action: 'convert', targetExt: 'webp'}, ['/a.png', '/b.jpg']],
            ];
            for (const [action, inputs] of lightCases) {
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 1), 1);
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 2), 2);
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 4), 4);
                assertEqual(processor._resolveBatchConcurrency(action, inputs, false, 16), 4);
            }
        } finally {
            tracker.dispose();
        }
    });

    test('FileProcessorService enforces per-tool concurrency caps and outperforms sequential baseline', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-batch-conc-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: key => {
                    if (key === 'image-resize-preset')
                        return 'medium';
                    if (key === 'pdf-compress-preset')
                        return 'ebook';
                    if (key === 'video-compress-preset')
                        return 'balanced';
                    return '_edited';
                },
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({
                    magick: true,
                    ffmpeg: true,
                    gs: true,
                    libreoffice: true,
                    exiftool: true,
                }),
            };

            const numCpus = GLib.get_num_processors();
            const expectedLightCap = Math.min(4, Math.max(1, numCpus));
            const expectedHeavyCap = Math.max(1, Math.min(2, numCpus));

            // Create test input files
            const imgFiles = [];
            for (let i = 0; i < 8; i++) {
                const p = GLib.build_filenamev([baseTmp, `img-${i}.png`]);
                GLib.file_set_contents(p, `PNGDATA-${i}`);
                imgFiles.push(p);
            }
            const videoFiles = [];
            for (let i = 0; i < 4; i++) {
                const p = GLib.build_filenamev([baseTmp, `clip-${i}.mp4`]);
                GLib.file_set_contents(p, `MP4DATA-${i}`);
                videoFiles.push(p);
            }
            const pdfFiles = [];
            for (let i = 0; i < 4; i++) {
                const p = GLib.build_filenamev([baseTmp, `doc-${i}.pdf`]);
                GLib.file_set_contents(p, `%PDF-1.4\n% ${i}\n`);
                pdfFiles.push(p);
            }
            const docFiles = [];
            for (let i = 0; i < 4; i++) {
                const p = GLib.build_filenamev([baseTmp, `sheet-${i}.docx`]);
                GLib.file_set_contents(p, `DOCX-${i}`);
                docFiles.push(p);
            }

            const makeConcurrencyMock = (delayEachMs, resolveOutPath) => {
                let inFlight = 0;
                let maxInFlight = 0;
                const execCommand = async (argv, opts = {}) => {
                    inFlight += 1;
                    if (inFlight > maxInFlight)
                        maxInFlight = inFlight;
                    try {
                        await delayMs(delayEachMs, opts.cancellable ?? null);
                        const outPath = resolveOutPath(argv);
                        GLib.file_set_contents(outPath, 'OUTPUT-OK');
                        return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                    } finally {
                        inFlight -= 1;
                    }
                };
                return {execCommand, getMaxInFlight: () => maxInFlight};
            };

            // 1. Light image batch (compress-image): up to min(4, numCpus) and >1 on multi-CPU
            const imgMock = makeConcurrencyMock(30, argv => argv[argv.length - 1]);
            const imgProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: imgMock.execCommand,
            });
            const t0 = GLib.get_monotonic_time();
            const imgRes = await imgProcessor.executeAction({action: 'compress-image'}, imgFiles);
            const parallelElapsedMs = (GLib.get_monotonic_time() - t0) / 1000;
            assertEqual(imgRes.ok, true);
            assertEqual(imgRes.succeeded, 8);
            assertEqual(imgRes.failed, 0);
            assert(imgMock.getMaxInFlight() <= expectedLightCap, `Expected <= ${expectedLightCap}, got ${imgMock.getMaxInFlight()}`);
            if (numCpus > 1) {
                assert(imgMock.getMaxInFlight() > 1, `Expected >1 concurrent image workers, got ${imgMock.getMaxInFlight()}`);
                // 8 * 30ms = 240ms sequential baseline; parallel should complete well under 200ms
                assert(
                    parallelElapsedMs < 8 * 30 * 0.8,
                    `Expected parallel image batch (${parallelElapsedMs.toFixed(1)}ms) to beat sequential baseline (240ms)`
                );
            }

            // 2. Heavy video batch (compress-video): capped at <= 2
            const vidMock = makeConcurrencyMock(25, argv => argv[argv.length - 1]);
            const vidProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: vidMock.execCommand,
            });
            const vidRes = await vidProcessor.executeAction({action: 'compress-video'}, videoFiles);
            assertEqual(vidRes.ok, true);
            assertEqual(vidRes.succeeded, 4);
            assert(vidMock.getMaxInFlight() <= expectedHeavyCap, `Expected <= ${expectedHeavyCap}, got ${vidMock.getMaxInFlight()}`);
            assert(vidMock.getMaxInFlight() <= 2, 'Video compression must never exceed 2 concurrent workers');
            if (numCpus > 1)
                assertEqual(vidMock.getMaxInFlight(), 2, 'Video compression should use 2 workers on multi-CPU');

            // 3. Heavy PDF compression (compress-pdf): capped at <= 2
            const pdfMock = makeConcurrencyMock(25, argv => {
                const outFlag = argv.find(a => a.startsWith('-sOutputFile='));
                return outFlag.slice('-sOutputFile='.length);
            });
            const pdfProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: pdfMock.execCommand,
            });
            const pdfRes = await pdfProcessor.executeAction({action: 'compress-pdf'}, pdfFiles);
            assertEqual(pdfRes.ok, true);
            assertEqual(pdfRes.succeeded, 4);
            assert(pdfMock.getMaxInFlight() <= 2, 'PDF compression must never exceed 2 concurrent workers');

            // 4. LibreOffice document conversion: strictly serial (1)
            const loMock = makeConcurrencyMock(20, argv => {
                const outDirIdx = argv.indexOf('--outdir');
                const outDir = argv[outDirIdx + 1];
                const inputPath = argv[argv.length - 1];
                const base = GLib.path_get_basename(inputPath).replace(/\.[^.]+$/, '');
                return GLib.build_filenamev([outDir, `${base}.pdf`]);
            });
            const loProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: loMock.execCommand,
            });
            const loRes = await loProcessor.executeAction(
                {action: 'convert', targetExt: 'pdf', tool: 'libreoffice'},
                docFiles
            );
            assertEqual(loRes.ok, true);
            assertEqual(loRes.succeeded, 4);
            assertEqual(loMock.getMaxInFlight(), 1, 'LibreOffice batch conversion must stay strictly serial (concurrency = 1)');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('FileProcessorService parallel batch avoids filename collisions, preserves deterministic order on partial failure, reports onProgress, and handles cancellation', async () => {
        const {
            FileProcessorService,
            cleanupTempDirs,
        } = await import('../extensions/file/services/fileProcessorService.js');

        const baseTmp = GLib.dir_make_tmp('nomon-file-batch-edge-XXXXXX');
        const tracker = new ResourceTracker();
        try {
            const fakeSettings = {
                get_int: key => (key === 'command-timeout-seconds' ? 30 : 256),
                get_string: () => '_edited',
                get_boolean: () => true,
            };
            const fakeDetector = {
                detectAsync: async () => ({magick: true}),
            };

            // 1. Filename collision safety: photo.png, photo.jpg, photo.bmp, photo.gif -> .webp in same dir
            const collideDir = GLib.build_filenamev([baseTmp, 'collide']);
            GLib.mkdir_with_parents(collideDir, 0o700);
            const collideInputs = ['photo.png', 'photo.jpg', 'photo.bmp', 'photo.gif'].map(name => {
                const p = GLib.build_filenamev([collideDir, name]);
                GLib.file_set_contents(p, `SRC-${name}`);
                return p;
            });

            const collideProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async (argv, opts = {}) => {
                    // Stagger completion so workers race into output path reservation
                    const inputArg = argv.find(a => a.includes('photo.')) || '';
                    const wait = inputArg.endsWith('.png') ? 25 : (inputArg.endsWith('.jpg') ? 5 : 15);
                    await delayMs(wait, opts.cancellable ?? null);
                    GLib.file_set_contents(argv[argv.length - 1], `WEBP-${GLib.path_get_basename(inputArg)}`);
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
            });
            const collideRes = await collideProcessor.executeAction(
                {action: 'convert', targetExt: 'webp'},
                collideInputs
            );
            assertEqual(collideRes.ok, true);
            assertEqual(collideRes.succeeded, 4);
            assertEqual(collideRes.failed, 0);
            const uniqueOutNames = new Set(collideRes.outputPaths.map(p => GLib.path_get_basename(p)));
            assertEqual(uniqueOutNames.size, 4, 'All 4 colliding parallel outputs must receive unique filenames');
            for (const outPath of collideRes.outputPaths)
                assertEqual(Gio.File.new_for_path(outPath).query_exists(null), true, `Expected output file to exist: ${outPath}`);

            // 2. Partial failure deterministic outputPaths/errors order + onProgress callback
            const partialDir = GLib.build_filenamev([baseTmp, 'partial']);
            GLib.mkdir_with_parents(partialDir, 0o700);
            const partialInputs = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map(name => {
                const p = GLib.build_filenamev([partialDir, name]);
                GLib.file_set_contents(p, `DATA-${name}`);
                return p;
            });
            const progressEvents = [];
            const partialProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async (argv, opts = {}) => {
                    const inputArg = argv.find(a => a.includes('/partial/')) || '';
                    const base = GLib.path_get_basename(inputArg);
                    // Reverse delays so later files finish before earlier files
                    const delays = {'a.png': 40, 'b.png': 30, 'c.png': 20, 'd.png': 10, 'e.png': 5};
                    await delayMs(delays[base] ?? 10, opts.cancellable ?? null);
                    if (base === 'b.png' || base === 'd.png')
                        return {ok: false, exitStatus: 1, stdout: '', stderr: `corrupt ${base}`};
                    GLib.file_set_contents(argv[argv.length - 1], `OK-${base}`);
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
            });
            const partialRes = await partialProcessor.executeAction(
                {action: 'convert', targetExt: 'webp'},
                partialInputs,
                {
                    onProgress: evt => progressEvents.push({...evt}),
                }
            );
            assertEqual(partialRes.ok, true);
            assertEqual(partialRes.partial, true);
            assertEqual(partialRes.succeeded, 3);
            assertEqual(partialRes.failed, 2);
            assertDeepEqual(
                partialRes.outputPaths.map(p => GLib.path_get_basename(p)),
                ['a.webp', 'c.webp', 'e.webp']
            );
            assertDeepEqual(
                partialRes.errors.map(e => e.basename),
                ['b.png', 'd.png']
            );
            assertEqual(progressEvents.length, 5);
            assertDeepEqual(progressEvents.map(e => e.completed), [1, 2, 3, 4, 5]);
            assertDeepEqual(progressEvents[4], {completed: 5, total: 5, succeeded: 3, failed: 2});

            // 3. All items fail -> throws deterministic error naming the first input file
            const allFailProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async (argv, opts = {}) => {
                    const inputArg = argv.find(a => a.includes('/partial/')) || '';
                    const base = GLib.path_get_basename(inputArg);
                    // c.png fails first, a.png fails last
                    await delayMs(base === 'a.png' ? 30 : 5, opts.cancellable ?? null);
                    return {ok: false, exitStatus: 1, stdout: '', stderr: `boom ${base}`};
                },
            });
            let allFailErr = null;
            try {
                await allFailProcessor.executeAction(
                    {action: 'convert', targetExt: 'jpg'},
                    partialInputs.slice(0, 3)
                );
            } catch (err) {
                allFailErr = err;
            }
            assert(allFailErr !== null, 'All-failed batch must throw');
            assert(
                allFailErr.message.startsWith('Failed to process all 3 files (a.png:'),
                `Expected deterministic first-file error message, got: ${allFailErr.message}`
            );

            // 4. Cancellation aborts sibling workers and cleans up staging dirs
            const cancelDir = GLib.build_filenamev([baseTmp, 'cancel']);
            GLib.mkdir_with_parents(cancelDir, 0o700);
            const cancelInputs = [];
            for (let i = 0; i < 8; i++) {
                const p = GLib.build_filenamev([cancelDir, `c-${i}.png`]);
                GLib.file_set_contents(p, `CANCEL-${i}`);
                cancelInputs.push(p);
            }

            const batchCancellable = new Gio.Cancellable();
            const seenStageDirs = [];
            let started = 0;
            const cancelProcessor = new FileProcessorService(tracker, fakeSettings, fakeDetector, {
                execCommand: async (argv, opts = {}) => {
                    started += 1;
                    seenStageDirs.push(GLib.path_get_dirname(argv[argv.length - 1]));
                    if (started === 2)
                        batchCancellable.cancel();
                    await delayMs(120, opts.cancellable ?? null);
                    GLib.file_set_contents(argv[argv.length - 1], 'NEVER');
                    return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
                },
            });

            let cancelErr = null;
            try {
                await cancelProcessor.executeAction(
                    {action: 'compress-image'},
                    cancelInputs,
                    {cancellable: batchCancellable}
                );
            } catch (err) {
                cancelErr = err;
            }
            assert(cancelErr !== null, 'Cancelled parallel batch must reject');
            assert(started < cancelInputs.length, `Cancellation should stop queued items from starting (started ${started}/${cancelInputs.length})`);
            for (const stageDir of seenStageDirs)
                assertEqual(Gio.File.new_for_path(stageDir).query_exists(null), false, `Staging dir leaked on cancel: ${stageDir}`);

            assertEqual(tracker._cancellables.size, 0, 'All cancellables must be released after batch concurrency tests');
        } finally {
            tracker.dispose();
            await cleanupTempDirs([baseTmp], GLib.get_tmp_dir());
        }
    });

    test('radial wheel center pill fits inside inner dead-zone with ellipsization and readable disabled slice contrast', async () => {
        const [viewSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/file/ui/radialMenuView.js'),
            readTextFile('extensions/file/stylesheet.css'),
        ]);

        // 1. Center pill half-width must sit strictly inside the inner dead-zone radius
        assert(
            CENTER_PILL_MAX_WIDTH / 2 <= WHEEL_INNER_DEAD_ZONE - 4,
            `Expected center pill half-width (${CENTER_PILL_MAX_WIDTH / 2}) to have >= 4px clearance inside dead-zone (${WHEEL_INNER_DEAD_ZONE})`
        );
        assert(
            CENTER_PILL_TEXT_MAX_WIDTH < CENTER_PILL_MAX_WIDTH,
            'Center pill text max-width must stay strictly smaller than pill max-width to account for padding'
        );

        // 2. Primary slice label radius leaves comfortable clearance from both inner ring and outer sub-arc dot
        const labelR = (WHEEL_INNER_DEAD_ZONE + WHEEL_RADIUS) / 2 + PRIMARY_SLICE_LABEL_OFFSET;
        assert(
            labelR - WHEEL_INNER_DEAD_ZONE >= 40,
            `Expected >= 40px radial clearance from inner ring to slice label center (got ${labelR - WHEEL_INNER_DEAD_ZONE})`
        );
        assert(
            WHEEL_RADIUS - 9 - labelR >= 32,
            `Expected >= 32px radial clearance from slice label center to outer dot indicator (got ${WHEEL_RADIUS - 9 - labelR})`
        );

        // 3. Center pill labels enable single-line Pango ellipsization so long filenames never overflow
        assert(
            viewSrc.includes("import Pango from 'gi://Pango';"),
            'radialMenuView.js must import Pango for label ellipsization'
        );
        assert(
            viewSrc.includes('this._centerTitle.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;') &&
            viewSrc.includes('this._centerTitle.clutter_text.line_wrap = false;'),
            'Center title label must enable single-line middle ellipsization'
        );
        assert(
            viewSrc.includes('this._centerSubtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;') &&
            viewSrc.includes('this._centerSubtitle.clutter_text.line_wrap = false;'),
            'Center subtitle label must enable single-line end ellipsization'
        );

        // 4. Stylesheet constrains center pill and label max-widths within geometry budgets
        const pillMaxWidthMatch = cssSrc.match(/\.nomon-file-center-pill\s*\{[^}]*max-width:\s*(\d+)px;/);
        assert(pillMaxWidthMatch !== null, '.nomon-file-center-pill must declare max-width in px');
        assert(
            Number(pillMaxWidthMatch[1]) <= CENTER_PILL_MAX_WIDTH,
            `Center pill CSS max-width (${pillMaxWidthMatch[1]}px) must not exceed ${CENTER_PILL_MAX_WIDTH}px`
        );

        for (const cls of ['.nomon-file-center-title', '.nomon-file-center-subtitle', '.nomon-file-center-status']) {
            const re = new RegExp(`\\${cls}\\s*\\{[^}]*max-width:\\s*(\\d+)px;`);
            const match = cssSrc.match(re);
            assert(match !== null, `${cls} must declare max-width in px`);
            assert(
                Number(match[1]) <= CENTER_PILL_TEXT_MAX_WIDTH,
                `${cls} max-width (${match[1]}px) must not exceed ${CENTER_PILL_TEXT_MAX_WIDTH}px`
            );
        }

        // 5. Disabled slice text & dot contrast on dark background are clearly legible yet distinct from enabled slices
        const disabledTextMatch = viewSrc.match(/const disabledTextAlpha = isHighContrast \? ([\d.]+) : \(isLight \? ([\d.]+) : ([\d.]+)\);/);
        assert(disabledTextMatch !== null, 'radialMenuView.js must define disabledTextAlpha for dark, light, and high-contrast themes');
        const [, hcTextAlpha, lightTextAlpha, darkTextAlpha] = disabledTextMatch.map(Number);
        assert(darkTextAlpha >= 0.55 && darkTextAlpha < 0.85, `Expected dark disabledTextAlpha in [0.55, 0.85), got ${darkTextAlpha}`);
        assert(lightTextAlpha >= 0.55 && lightTextAlpha < 0.85, `Expected light disabledTextAlpha in [0.55, 0.85), got ${lightTextAlpha}`);
        assert(hcTextAlpha >= 0.65 && hcTextAlpha < 0.90, `Expected high-contrast disabledTextAlpha in [0.65, 0.90), got ${hcTextAlpha}`);

        const disabledDotMatch = viewSrc.match(/const disabledDotAlpha = isHighContrast \? ([\d.]+) : \(isLight \? ([\d.]+) : ([\d.]+)\);/);
        assert(disabledDotMatch !== null, 'radialMenuView.js must define disabledDotAlpha for dark, light, and high-contrast themes');
        const [, hcDotAlpha, lightDotAlpha, darkDotAlpha] = disabledDotMatch.map(Number);
        assert(darkDotAlpha >= 0.45 && darkDotAlpha < 0.65, `Expected dark disabledDotAlpha in [0.45, 0.65), got ${darkDotAlpha}`);
        assert(lightDotAlpha >= 0.45 && lightDotAlpha < 0.65, `Expected light disabledDotAlpha in [0.45, 0.65), got ${lightDotAlpha}`);
        assert(hcDotAlpha >= 0.55 && hcDotAlpha < 0.80, `Expected high-contrast disabledDotAlpha in [0.55, 0.80), got ${hcDotAlpha}`);
    });

    test('shared resolveMonitorScaleFactor and getMonitorAtPoint handle mixed-DPI, fractional mode, and headless fallbacks', () => {
        // Mixed-DPI: 100% external monitor alongside 200% laptop display (stage scale = 2)
        assertEqual(
            resolveMonitorScaleFactor({monitor: {geometry_scale: 1}, stageScaleFactor: 2}),
            1,
            '100% monitor must stay at scale 1 even when global stage scale is 2'
        );

        // GNOME 50/51 logical fractional mode: stage scale = 1, monitor geometry_scale = 2
        assertEqual(
            resolveMonitorScaleFactor({monitor: {geometry_scale: 2}, stageScaleFactor: 1}),
            1,
            'Logical fractional framebuffer mode (stageScaleFactor = 1) must not double-scale'
        );

        // Uniform HiDPI and 1x displays
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 2}, stageScaleFactor: 2}), 2);
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 1}, stageScaleFactor: 1}), 1);

        // Single valid factor fallbacks
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 2}, stageScaleFactor: null}), 2);
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 2}, stageScaleFactor: 0}), 2);
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 2}, stageScaleFactor: NaN}), 2);
        assertEqual(resolveMonitorScaleFactor({monitor: null, stageScaleFactor: 2}), 2);
        assertEqual(resolveMonitorScaleFactor({monitor: {geometry_scale: 0}, stageScaleFactor: 2}), 2);

        // Invalid / headless defaults
        assertEqual(resolveMonitorScaleFactor({monitor: null, stageScaleFactor: null}), 1);
        assertEqual(resolveMonitorScaleFactor({monitor: {}, stageScaleFactor: -1}), 1);
        assertEqual(resolveMonitorScaleFactor(), 1);

        // getMonitorAtPoint resolves via Mtk.Rectangle + display, bounds fallback, and primaryMonitor fallback
        const m0 = {x: 0, y: 0, width: 2880, height: 1800, geometry_scale: 2};
        const m1 = {x: 2880, y: 0, width: 1920, height: 1080, geometry_scale: 1};
        const layoutManager = {
            primaryIndex: 0,
            primaryMonitor: m0,
            monitors: [m0, m1],
        };
        const FakeMtk = {
            Rectangle: class {
                constructor(rect) {
                    Object.assign(this, rect);
                }
            },
        };
        const display = {
            get_monitor_index_for_rect: rect => (rect.x >= 2880 ? 1 : 0),
        };

        assertEqual(getMonitorAtPoint(3200, 400, {layoutManager, display, Mtk: FakeMtk}), m1);
        assertEqual(getMonitorAtPoint(500, 400, {layoutManager, display, Mtk: FakeMtk}), m0);
        assertEqual(getMonitorAtPoint(3200, 400, {layoutManager, display: null, Mtk: null}), m1);
        assertEqual(getMonitorAtPoint(NaN, NaN, {layoutManager, display: null, Mtk: null}), m0);
        assertEqual(getMonitorAtPoint(100, 100, {layoutManager: null, display: null, Mtk: null}), null);
    });

    test('RadialMenuView resolves pointer monitor scale via resolveMonitorScaleFactor consistently with DropCapsuleView', async () => {
        const viewSrc = await readTextFile('extensions/file/ui/radialMenuView.js');

        assert(
            viewSrc.includes("import Mtk from 'gi://Mtk';"),
            'radialMenuView.js must import Mtk for pointer monitor lookup'
        );
        assert(
            viewSrc.includes('resolveMonitorScaleFactor') &&
            viewSrc.includes('getMonitorAtPoint'),
            'radialMenuView.js must import resolveMonitorScaleFactor and getMonitorAtPoint from popupModal.js'
        );
        assert(
            viewSrc.includes('_getScaleFactor(x = this._lastPointerX, y = this._lastPointerY)') &&
            viewSrc.includes('this._scaleFactor = this._getScaleFactor(pointerX, pointerY);') &&
            viewSrc.includes('this._getScaleFactor(this._lastPointerX, this._lastPointerY)'),
            'radialMenuView.js must pass pointer coordinates into _getScaleFactor in open() and _onScaleFactorChanged()'
        );
        assert(
            viewSrc.includes('display?.get_monitor_scale?.(idx)') &&
            viewSrc.includes('resolveMonitorScaleFactor({monitor, stageScaleFactor})'),
            'radialMenuView.js must cap monitor scale against stageScaleFactor consistently with dropCapsuleView.js'
        );

        // Verify mixed-DPI radial metrics on a 100% monitor alongside a 200% stage
        const mixedScale = normalizeScaleFactor(resolveMonitorScaleFactor({
            monitor: {geometry_scale: 1},
            stageScaleFactor: 2,
        }));
        assertEqual(mixedScale, 1);
        assertEqual(getScaledRadialMetrics(mixedScale).canvasSize, getScaledRadialMetrics(1).canvasSize);
    });
});
