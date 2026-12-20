/**
 * tests/fileExtension.test.js
 *
 * Comprehensive unit tests for Nomon File pure logic modules and static
 * architectural boundary enforcement under extensions/file/.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    test,
} from './harness.js';

import {listDirectory, readTextFile} from '../shared/async.js';
import {
    buildActionPlan,
    buildArchive,
    buildImageCompress,
    buildImageConvert,
    buildImageToPdf,
    buildLibreOfficeConvert,
    buildMagickLimitArgs,
    buildMediaConvert,
    buildMergePdf,
    buildPdfCompress,
    buildStripMetadata,
} from '../extensions/file/logic/commandBuilder.js';
import {
    buildOutputPath,
    isSafeOutputPath,
    joinPath,
    sanitizeExtension,
    sanitizeSuffix,
} from '../extensions/file/logic/outputNaming.js';
import {
    OUTER_RING_INNER,
    OUTER_RING_OUTER,
    WHEEL_CANVAS_SIZE,
    WHEEL_INNER_DEAD_ZONE,
    WHEEL_RADIUS,
    clampWheelPosition,
    computeSliceAngles,
    computeSubArcAngles,
    getScaledRadialMetrics,
    hitTestRadial,
    isAngleInArc,
    normalizeAngle,
    normalizeScaleFactor,
} from '../extensions/file/logic/radialGeometry.js';
import {
    buildMenuSlices,
    classifyFiles,
    getToolStatuses,
} from '../extensions/file/logic/toolCapabilities.js';
import {
    RIGHT_MOUSE_BUTTON,
    isTriggerButtonPress,
    matchesTriggerModifier,
    normalizeModifierPreset,
} from '../extensions/file/logic/triggerPolicy.js';
import {
    extractFileMetadata,
    extractUrisFromDropSource,
    fileUriToPath,
    parseUriArray,
    parseUriList,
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
                'tar', '--zstd', '-cf', '/tmp/stage/arch.tar.zst',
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
                'tar', '--zstd', '-cf', '/tmp/stage/multi.tar.zst',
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
                'tar', '--zstd', '-cf', '/tmp/stage/dash.tar.zst',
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
        assertEqual(normalizeModifierPreset('invalid'), 'super');
        assertEqual(isTriggerButtonPress(RIGHT_MOUSE_BUTTON, MASKS.superMask | numLockBit, 'super', MASKS), true);
        assertEqual(isTriggerButtonPress(1, MASKS.superMask, 'super', MASKS), false);
        assertEqual(matchesTriggerModifier(MASKS.superMask | MASKS.shiftMask, 'super', MASKS), false);
        assertEqual(matchesTriggerModifier(MASKS.ctrlMask | MASKS.shiftMask, 'ctrl-shift', MASKS), true);
        assertEqual(matchesTriggerModifier(MASKS.altMask | MASKS.shiftMask, 'alt-shift', MASKS), true);
        assertEqual(matchesTriggerModifier(MASKS.ctrlMask | MASKS.altMask, 'ctrl-alt', MASKS), true);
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

    test('fileMenuController and dropCapsuleView avoid stage signal leaks and use Mtk.Rectangle monitor lookup', async () => {
        const menuSrc = await readTextFile('extensions/file/ui/fileMenuController.js');
        const capsuleSrc = await readTextFile('extensions/file/ui/dropCapsuleView.js');

        assert(
            menuSrc.includes('this._tracker.disconnect(global.stage, this._stageCaptureId)'),
            'fileMenuController must pass global.stage to ResourceTracker.disconnect'
        );
        assert(
            !/this\._tracker\.disconnect\(\s*[^,)]+\s*\)/.test(menuSrc),
            'fileMenuController must not call 1-arg ResourceTracker.disconnect(id)'
        );

        for (const [name, src] of [['fileMenuController', menuSrc], ['dropCapsuleView', capsuleSrc]]) {
            assert(src.includes("import Mtk from 'gi://Mtk'"), `${name} must import gi://Mtk`);
            assert(
                src.includes('new Mtk.Rectangle(') && src.includes('get_monitor_index_for_rect'),
                `${name} must use global.display.get_monitor_index_for_rect with Mtk.Rectangle`
            );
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
    });
});
