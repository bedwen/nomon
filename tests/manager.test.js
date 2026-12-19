/**
 * tests/manager.test.js
 *
 * Unit tests for Nomon Manager pure logic, preview registry/factory,
 * and Cairo mini GNOME desktop vector preview renderers.
 */

import cairo from 'cairo';
import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    assertThrows,
    describe,
    runSuites,
    test,
} from './harness.js';

import {
    EXT_STATE,
    STATUS_KIND,
    formatVersion,
    isNomonExtension,
    mergeAndSortExtensions,
    resolveExtensionStatus,
    unpackValue,
} from '../tools/manager/extensionModel.js';

import {
    PreviewRegistry,
    createDefaultPreviewRegistry,
} from '../tools/manager/previewRegistry.js';

function createRecordingCairoContext() {
    const ops = [];
    const record = name => (...args) => {
        ops.push({name, args});
    };

    return {
        ops,
        cr: {
            save: record('save'),
            restore: record('restore'),
            clip: record('clip'),
            newSubPath: record('newSubPath'),
            closePath: record('closePath'),
            arc: record('arc'),
            rectangle: record('rectangle'),
            moveTo: record('moveTo'),
            lineTo: record('lineTo'),
            fill: record('fill'),
            stroke: record('stroke'),
            setSource: record('setSource'),
            setSourceRGBA: record('setSourceRGBA'),
            setLineWidth: record('setLineWidth'),
            setDash: record('setDash'),
        },
    };
}

function variantLike(value) {
    return {
        unpack: () => value,
    };
}

describe('Nomon Manager - extensionModel.js Filtering, Sorting & Status Mapping', () => {
    test('isNomonExtension() accepts only valid @nomon.local UUIDs', () => {
        assertEqual(isNomonExtension('island@nomon.local'), true);
        assertEqual(isNomonExtension('inset@nomon.local'), true);
        assertEqual(isNomonExtension('frame@nomon.local'), true);
        assertEqual(isNomonExtension('custom-ext@nomon.local'), true);

        assertEqual(isNomonExtension('@nomon.local'), false);
        assertEqual(isNomonExtension('dash-to-dock@micxgx.gmail.com'), false);
        assertEqual(isNomonExtension('island@nomon.local.evil'), false);
        assertEqual(isNomonExtension(''), false);
        assertEqual(isNomonExtension(null), false);
        assertEqual(isNomonExtension(42), false);
    });

    test('unpackValue() and formatVersion() normalize GLib.Variant and primitive values', () => {
        assertEqual(unpackValue(variantLike(1)), 1);
        assertEqual(unpackValue('hello'), 'hello');
        assertEqual(unpackValue(null), null);

        assertEqual(formatVersion(1), 'v1');
        assertEqual(formatVersion('2.3'), 'v2.3');
        assertEqual(formatVersion('v4'), 'v4');
        assertEqual(formatVersion(variantLike(7)), 'v7');
        assertEqual(formatVersion(''), '');
        assertEqual(formatVersion(null), '');
    });

    test('resolveExtensionStatus() maps all GNOME Shell states accurately', () => {
        const notInstalled = resolveExtensionStatus({
            installedOnDisk: false,
            shellInfo: null,
            shellConnected: true,
        });
        assertEqual(notInstalled.kind, STATUS_KIND.NOT_INSTALLED);
        assertEqual(notInstalled.label, 'Not Installed');
        assertEqual(notInstalled.canToggle, false);
        assertEqual(notInstalled.canOpenPrefs, false);

        const restartRequired = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: null,
            shellConnected: true,
        });
        assertEqual(restartRequired.kind, STATUS_KIND.RESTART_REQUIRED);
        assertEqual(restartRequired.label, 'Restart Required');
        assertEqual(restartRequired.canToggle, false);

        const offline = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: null,
            shellConnected: false,
        });
        assertEqual(offline.kind, STATUS_KIND.OFFLINE);
        assertEqual(offline.canToggle, false);
        assert(offline.prefsSubtitle.includes('offline'));

        const activeWithPrefs = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: variantLike(EXT_STATE.ACTIVE),
                hasPrefs: variantLike(true),
            },
            shellConnected: true,
        });
        assertEqual(activeWithPrefs.kind, STATUS_KIND.ENABLED);
        assertEqual(activeWithPrefs.label, 'Enabled');
        assertEqual(activeWithPrefs.isActive, true);
        assertEqual(activeWithPrefs.canToggle, true);
        assertEqual(activeWithPrefs.canOpenPrefs, true);

        const disabledNoPrefs = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: EXT_STATE.INITIALIZED,
                hasPrefs: false,
            },
            shellConnected: true,
        });
        assertEqual(disabledNoPrefs.kind, STATUS_KIND.DISABLED);
        assertEqual(disabledNoPrefs.isActive, false);
        assertEqual(disabledNoPrefs.canToggle, true);
        assertEqual(disabledNoPrefs.canOpenPrefs, false);
        assert(disabledNoPrefs.prefsSubtitle.includes('does not provide'));

        const errored = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: variantLike(EXT_STATE.ERROR),
                error: variantLike('SyntaxError: unexpected token'),
                hasPrefs: variantLike(false),
            },
            shellConnected: true,
        });
        assertEqual(errored.kind, STATUS_KIND.ERROR);
        assertEqual(errored.label, 'Error');
        assertEqual(errored.errorMessage, 'SyntaxError: unexpected token');

        const outOfDate = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: variantLike(EXT_STATE.OUT_OF_DATE),
            },
            shellConnected: true,
        });
        assertEqual(outOfDate.kind, STATUS_KIND.OUT_OF_DATE);
        assertEqual(outOfDate.label, 'Out of Date');
        assertEqual(outOfDate.canToggle, false);
    });

    test('resolveExtensionStatus() reflects disable-user-extensions context without losing prefs access', () => {
        const status = resolveExtensionStatus({
            installedOnDisk: true,
            shellInfo: {
                state: EXT_STATE.INACTIVE,
                hasPrefs: true,
            },
            shellConnected: true,
            userExtensionsDisabled: true,
        });
        assertEqual(status.kind, STATUS_KIND.DISABLED);
        assertEqual(status.canOpenPrefs, true);
        assert(status.prefsSubtitle.includes('globally paused'));
    });

    test('mergeAndSortExtensions() filters to @nomon.local, merges repo + shell, and sorts deterministically', () => {
        const merged = mergeAndSortExtensions({
            repoExtensions: [
                {
                    slug: 'island',
                    meta: {
                        uuid: 'island@nomon.local',
                        name: 'Nomon Island',
                        description: 'Dynamic Island',
                        version: 2,
                    },
                    installedOnDisk: true,
                },
                {
                    slug: 'third-party',
                    meta: {
                        uuid: 'other@example.com',
                        name: 'Ignored Extension',
                    },
                    installedOnDisk: false,
                },
            ],
            shellExtensions: {
                'island@nomon.local': {
                    state: variantLike(EXT_STATE.ACTIVE),
                    hasPrefs: variantLike(true),
                    version: variantLike(2),
                },
                'frame@nomon.local': {
                    name: variantLike('Nomon Frame'),
                    description: variantLike('Gap-aware tiling'),
                    state: variantLike(EXT_STATE.INACTIVE),
                    hasPrefs: variantLike(false),
                    version: variantLike(1),
                },
                'inset@nomon.local': {
                    name: variantLike('Nomon Inset'),
                    description: variantLike('Padded floating windows'),
                    state: variantLike(EXT_STATE.ACTIVE),
                    hasPrefs: variantLike(true),
                    version: variantLike(1),
                },
                'user-theme@gnome-shell-extensions.gcampax.github.com': {
                    name: variantLike('User Themes'),
                    state: variantLike(EXT_STATE.ACTIVE),
                },
            },
            shellConnected: true,
            userExtensionsDisabled: false,
        });

        assertDeepEqual(
            merged.map(e => e.uuid),
            ['frame@nomon.local', 'inset@nomon.local', 'island@nomon.local']
        );

        const [frame, inset, island] = merged;
        assertEqual(frame.inRepo, false);
        assertEqual(frame.status.kind, STATUS_KIND.DISABLED);
        assertEqual(frame.version, 'v1');

        assertEqual(inset.inRepo, false);
        assertEqual(inset.status.kind, STATUS_KIND.ENABLED);
        assertEqual(inset.status.canOpenPrefs, true);

        assertEqual(island.inRepo, true);
        assertEqual(island.status.kind, STATUS_KIND.ENABLED);
        assertEqual(island.version, 'v2');
    });
});

describe('Nomon Manager - PreviewRegistry & Factory (Open/Closed Principle)', () => {
    test('createDefaultPreviewRegistry() resolves built-in Nomon extensions and fallback', () => {
        const registry = createDefaultPreviewRegistry();

        assertDeepEqual(
            registry.listRegisteredUuids().sort(),
            ['frame@nomon.local', 'inset@nomon.local', 'island@nomon.local']
        );

        const island = registry.resolve('island@nomon.local');
        assertEqual(island.id, 'island');
        assertEqual(island.isFallback, false);
        assertEqual(typeof island.draw, 'function');

        const inset = registry.resolve('inset@nomon.local');
        assertEqual(inset.id, 'inset');
        assertEqual(inset.isFallback, false);

        const frame = registry.resolve('frame@nomon.local');
        assertEqual(frame.id, 'frame');
        assertEqual(frame.isFallback, false);

        const unknown = registry.resolve('future-widget@nomon.local');
        assertEqual(unknown.id, 'generic');
        assertEqual(unknown.isFallback, true);
        assertEqual(typeof unknown.draw, 'function');

        const empty = registry.resolve(null);
        assertEqual(empty.id, 'generic');
        assertEqual(empty.isFallback, true);
    });

    test('PreviewRegistry supports custom registration, unregistration, and input validation', () => {
        const registry = new PreviewRegistry();
        let called = false;

        registry.register('dock@nomon.local', {
            id: 'dock',
            title: 'Nomon Dock',
            caption: 'Floating glass dock',
            draw: () => {
                called = true;
            },
        });

        assertEqual(registry.has('dock@nomon.local'), true);
        const resolved = registry.resolve('dock@nomon.local');
        assertEqual(resolved.id, 'dock');
        assertEqual(resolved.isFallback, false);
        resolved.draw(null, 100, 50);
        assertEqual(called, true);

        assertEqual(registry.unregister('dock@nomon.local'), true);
        assertEqual(registry.has('dock@nomon.local'), false);
        assertEqual(registry.resolve('dock@nomon.local').isFallback, true);

        assertThrows(() => registry.register('', () => {}), /non-empty UUID/);
        assertThrows(() => registry.register('bad@nomon.local', {}), /draw\(\) function/);
    });
});

describe('Nomon Manager - Cairo Mini GNOME Desktop Preview Renderers', () => {
    test('all registered and fallback renderers draw cleanly on a real Cairo ImageSurface', () => {
        const registry = createDefaultPreviewRegistry();
        const uuids = [
            'island@nomon.local',
            'inset@nomon.local',
            'frame@nomon.local',
            'unknown-future@nomon.local',
        ];

        for (const uuid of uuids) {
            const descriptor = registry.resolve(uuid);
            for (const [w, h] of [[440, 224], [880, 448]]) {
                const surface = new cairo.ImageSurface(cairo.Format.ARGB32, w, h);
                const cr = new cairo.Context(surface);
                descriptor.draw(cr, w, h, {uuid, name: uuid});
                assertEqual(surface.getWidth(), w);
                assertEqual(surface.getHeight(), h);
            }
        }
    });

    test('all renderers emit vector operations on a recording Cairo context and guard 0x0 sizes', () => {
        const registry = createDefaultPreviewRegistry();
        const uuids = [
            'island@nomon.local',
            'inset@nomon.local',
            'frame@nomon.local',
            'unknown-future@nomon.local',
        ];

        for (const uuid of uuids) {
            const descriptor = registry.resolve(uuid);
            const {cr, ops} = createRecordingCairoContext();
            descriptor.draw(cr, 440, 224, {uuid});

            assert(ops.length > 20, `Expected ${uuid} renderer to emit Cairo drawing ops`);
            assert(ops.some(op => op.name === 'fill'), `${uuid} should invoke fill()`);
            assert(ops.some(op => op.name === 'stroke'), `${uuid} should invoke stroke()`);
            assert(ops.some(op => op.name === 'arc'), `${uuid} should invoke arc() for rounded geometry`);

            // Zero-size safety
            const zeroRec = createRecordingCairoContext();
            descriptor.draw(zeroRec.cr, 0, 0, {uuid});
            assertEqual(zeroRec.ops.length, 0);
        }
    });
});

// Allow running this file standalone via `gjs -m tests/manager.test.js`
if (System.programInvocationName?.endsWith('manager.test.js')) {
    const loop = new GLib.MainLoop(null, false);
    let exitCode = 1;

    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        runSuites()
            .then(({failed}) => {
                exitCode = failed === 0 ? 0 : 1;
            })
            .catch(err => {
                printerr(`Fatal test error: ${err?.message ?? err}`);
                if (err?.stack)
                    printerr(err.stack);
                exitCode = 1;
            })
            .finally(() => {
                loop.quit();
            });
        return GLib.SOURCE_REMOVE;
    });

    loop.run();
    System.exit(exitCode);
}
