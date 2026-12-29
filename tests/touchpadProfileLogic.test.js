/**
 * tests/touchpadProfileLogic.test.js
 *
 * Unit and contract tests for per-application (WM_CLASS) Nomon Touchpad
 * profiles: parsing, sanitization, bounds enforcement, matching, override
 * merging, HUD badge formatting, backward compatibility, and wiring.
 */

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {readTextFile} from '../shared/async.js';
import {
    APP_PROFILE_TEMPLATES,
    BROWSER_WM_CLASS_TOKENS,
    MAX_APP_PROFILES,
    MAX_PROFILE_BADGE_LENGTH,
    MAX_PROFILE_JSON_BYTES,
    formatActiveProfileBadge,
    parseAppProfiles,
    resolveEffectiveProfile,
    resolveEffectiveSurfaceConfig,
    serializeAppProfiles,
} from '../extensions/touchpad/logic/touchpadProfileLogic.js';

function makeBaseConfig() {
    return {
        edgeWidthPercent: 14,
        deadzonePercent: 3,
        leftEdgeAction: 'brightness',
        rightEdgeAction: 'volume',
        topEdgeAction: 'media-track',
        bottomEdgeAction: 'workspace',
        gridLayout: '2x3',
        gridActions: ['mic-mute', 'screenshot', 'night-light', 'media-play-pause', 'dnd-toggle', 'dark-style'],
        secondaryGridActions: ['inset-tile-left', 'inset-tile-fill', 'inset-tile-right', 'focus-toggle', 'clip-toggle', 'island-toggle'],
    };
}

describe('Nomon Touchpad - Per-Application WM_CLASS Profiles', () => {
    test('parseAppProfiles validates, sanitizes, and handles malformed JSON gracefully', () => {
        assertDeepEqual(parseAppProfiles(''), []);
        assertDeepEqual(parseAppProfiles('   '), []);
        assertDeepEqual(parseAppProfiles(null), []);
        assertDeepEqual(parseAppProfiles(undefined), []);
        assertDeepEqual(parseAppProfiles(123), []);
        assertDeepEqual(parseAppProfiles('{not valid json'), []);
        assertDeepEqual(parseAppProfiles('{"id":"not-an-array"}'), []);
        assertDeepEqual(parseAppProfiles('"string-root"'), []);

        // Oversized JSON payload is rejected safely
        const oversized = `[${'{"id":"a","name":"A","matchClasses":["editor"]},'.repeat(1000)}]`;
        assert(oversized.length > MAX_PROFILE_JSON_BYTES, 'Fixture should exceed MAX_PROFILE_JSON_BYTES');
        assertDeepEqual(parseAppProfiles(oversized), []);

        // Mixed valid and invalid entries
        const raw = JSON.stringify([
            null,
            'bad-entry',
            {id: 'no-name', name: '   ', matchClasses: ['editor']},
            {id: 'no-classes', name: 'Empty Classes', matchClasses: []},
            {
                id: '  editor-profile \n',
                name: '  Code\x07 Editor  ',
                matchClasses: [' org.example.Editor ', 'EDITOR', 'editor', '   ', 42],
                enabled: true,
                edgeOverrides: {
                    top: 'workspace',
                    left: 'none',
                    right: 'invalid-edge-action',
                    diagonal: 'volume',
                },
                gridOverrides: {
                    0: 'inset-tile-left',
                    2: 'app:org.example.Tool.desktop',
                    5: 'not-a-valid-grid-action',
                    9: 'screenshot',
                    '-1': 'overview',
                    foo: 'lock-screen',
                    3: 'app:../escape.desktop',
                },
            },
            {
                id: 'editor-profile',
                name: 'Duplicate ID Profile',
                matchClasses: ['terminal'],
                enabled: false,
            },
        ]);

        const parsed = parseAppProfiles(raw);
        assertEqual(parsed.length, 2);

        assertEqual(parsed[0].id, 'editor-profile');
        assertEqual(parsed[0].name, 'Code Editor');
        assertDeepEqual(parsed[0].matchClasses, ['org.example.Editor', 'EDITOR']);
        assertEqual(parsed[0].enabled, true);
        assertDeepEqual(parsed[0].edgeOverrides, {
            top: 'workspace',
            left: 'none',
        });
        assertDeepEqual(parsed[0].gridOverrides, {
            0: 'inset-tile-left',
            2: 'app:org.example.Tool.desktop',
        });

        // Duplicate IDs receive unique suffixes and enabled: false is preserved
        assertEqual(parsed[1].id, 'editor-profile-2');
        assertEqual(parsed[1].enabled, false);
        assertDeepEqual(parsed[1].edgeOverrides, {});
        assertDeepEqual(parsed[1].gridOverrides, {});
    });

    test('parseAppProfiles enforces MAX_APP_PROFILES count bound', () => {
        const many = [];
        for (let i = 0; i < MAX_APP_PROFILES + 12; i++) {
            many.push({
                id: `p-${i}`,
                name: `Profile ${i}`,
                matchClasses: [`org.example.App${i}`],
                enabled: true,
            });
        }

        const parsed = parseAppProfiles(JSON.stringify(many));
        assertEqual(parsed.length, MAX_APP_PROFILES);
        assertEqual(parsed[0].id, 'p-0');
        assertEqual(parsed[MAX_APP_PROFILES - 1].id, `p-${MAX_APP_PROFILES - 1}`);
    });

    test('resolveEffectiveProfile matches WM_CLASS case-insensitively and merges edge/grid overrides without mutating baseConfig', () => {
        const base = makeBaseConfig();
        const baseGridSnapshot = [...base.gridActions];

        const profiles = parseAppProfiles(JSON.stringify([
            {
                id: 'editor',
                name: 'Code Editor',
                matchClasses: ['org.example.Editor', 'code-ide'],
                enabled: true,
                edgeOverrides: {
                    top: 'workspace',
                    bottom: 'none',
                },
                gridOverrides: {
                    0: 'inset-tile-left',
                    4: 'clip-toggle',
                },
            },
            {
                id: 'terminal',
                name: 'Terminal',
                matchClasses: ['terminal'],
                enabled: true,
                edgeOverrides: {
                    right: 'mic-volume',
                },
            },
        ]));

        const resolved = resolveEffectiveProfile(base, {
            focusedWmClass: 'ORG.EXAMPLE.EDITOR',
            appProfiles: profiles,
        });

        assertEqual(resolved.activeProfile?.id, 'editor');
        assertEqual(resolved.browserContextActive, false);
        assertEqual(resolved.contextTag, 'Code Editor');

        // Edge overrides merged, non-overridden edges preserved
        assertEqual(resolved.config.leftEdgeAction, 'brightness');
        assertEqual(resolved.config.rightEdgeAction, 'volume');
        assertEqual(resolved.config.topEdgeAction, 'workspace');
        assertEqual(resolved.config.bottomEdgeAction, 'none');

        // Grid overrides merged at slots 0 and 4, other slots preserved
        assertDeepEqual(resolved.config.gridActions, [
            'inset-tile-left',
            'screenshot',
            'night-light',
            'media-play-pause',
            'clip-toggle',
            'dark-style',
        ]);

        // Base config must remain untouched
        assertEqual(base.topEdgeAction, 'media-track');
        assertDeepEqual(base.gridActions, baseGridSnapshot);

        // Shift layer combines with active custom profile badge and switches grid to secondary layer
        const withShift = resolveEffectiveProfile(base, {
            shiftActive: true,
            focusedWmClass: 'my-code-ide-window',
            appProfiles: profiles,
        });
        assertEqual(withShift.activeProfile?.id, 'editor');
        assertEqual(withShift.config.topEdgeAction, 'workspace');
        assertDeepEqual(withShift.config.gridActions, base.secondaryGridActions);
        assertEqual(withShift.contextTag, 'Shift · Code Editor');
    });

    test('resolveEffectiveProfile skips disabled profiles and respects backward-compatible contextBrowserTopEdge fallback', () => {
        const base = makeBaseConfig();
        const sampleBrowserToken = BROWSER_WM_CLASS_TOKENS[0];

        // Disabled profile must be ignored, allowing fallback to apply
        const disabledProfiles = parseAppProfiles(JSON.stringify([
            {
                id: 'disabled-browser',
                name: 'Disabled Browser',
                matchClasses: [sampleBrowserToken],
                enabled: false,
                edgeOverrides: {
                    top: 'media-seek',
                },
            },
        ]));

        const fallbackRes = resolveEffectiveProfile(base, {
            focusedWmClass: `org.example.${sampleBrowserToken}`,
            contextBrowserTopEdge: true,
            appProfiles: disabledProfiles,
        });
        assertEqual(fallbackRes.activeProfile, null);
        assertEqual(fallbackRes.browserContextActive, true);
        assertEqual(fallbackRes.config.topEdgeAction, 'browser-tab');
        assertEqual(fallbackRes.contextTag, 'Browser');

        // Enabled custom profile takes precedence over built-in contextBrowserTopEdge fallback
        const enabledProfiles = parseAppProfiles(JSON.stringify([
            {
                id: 'custom-browser',
                name: 'Custom Browser',
                matchClasses: [sampleBrowserToken],
                enabled: true,
                edgeOverrides: {
                    top: 'media-seek',
                },
            },
        ]));

        const customRes = resolveEffectiveProfile(base, {
            focusedWmClass: `org.example.${sampleBrowserToken}`,
            contextBrowserTopEdge: true,
            appProfiles: enabledProfiles,
        });
        assertEqual(customRes.activeProfile?.id, 'custom-browser');
        assertEqual(customRes.browserContextActive, false);
        assertEqual(customRes.config.topEdgeAction, 'media-seek');
        assertEqual(customRes.contextTag, 'Custom Browser');

        // Backward-compatible alias resolveEffectiveSurfaceConfig produces identical output
        const aliasRes = resolveEffectiveSurfaceConfig(base, {
            focusedWmClass: `org.example.${sampleBrowserToken}`,
            contextBrowserTopEdge: true,
            appProfiles: enabledProfiles,
        });
        assertDeepEqual(aliasRes, customRes);
    });

    test('formatActiveProfileBadge formats, trims, and truncates profile names cleanly', () => {
        assertEqual(formatActiveProfileBadge(null), '');
        assertEqual(formatActiveProfileBadge(undefined), '');
        assertEqual(formatActiveProfileBadge({name: '   '}), '');
        assertEqual(formatActiveProfileBadge({name: '  Media Player  '}), 'Media Player');

        const longName = 'Very Long Application Profile Name Exceeding Limit';
        const badge = formatActiveProfileBadge({name: longName});
        assert(badge.length <= MAX_PROFILE_BADGE_LENGTH, 'Badge length must be bounded');
        assert(badge.endsWith('…'), 'Truncated badge must end with ellipsis');
    });

    test('APP_PROFILE_TEMPLATES serialize and parse cleanly with neutral category labels', () => {
        const expectedNames = ['Browser', 'Code Editor', 'Terminal', 'Media Player'];
        assertDeepEqual(APP_PROFILE_TEMPLATES.map(t => t.name), expectedNames);

        const roundTripped = parseAppProfiles(serializeAppProfiles(APP_PROFILE_TEMPLATES));
        assertEqual(roundTripped.length, APP_PROFILE_TEMPLATES.length);
        for (let i = 0; i < APP_PROFILE_TEMPLATES.length; i++) {
            assertEqual(roundTripped[i].name, APP_PROFILE_TEMPLATES[i].name);
            assert(roundTripped[i].matchClasses.length > 0, 'Template must define matchClasses');
        }
    });

    test('schema, extension.js, prefs.js, and appProfilesPrefsView.js wire per-app profiles cleanly', async () => {
        const [schemaSrc, extSrc, prefsSrc, viewSrc] = await Promise.all([
            readTextFile('extensions/touchpad/schemas/org.gnome.shell.extensions.nomon-touchpad.gschema.xml'),
            readTextFile('extensions/touchpad/extension.js'),
            readTextFile('extensions/touchpad/prefs.js'),
            readTextFile('extensions/touchpad/ui/appProfilesPrefsView.js'),
        ]);

        assert(
            schemaSrc.includes('name="app-profiles" type="s"') &&
            schemaSrc.includes("<default>'[]'</default>") &&
            schemaSrc.includes('name="context-browser-top-edge" type="b"'),
            'GSettings schema must define app-profiles (type="s", default \'[]\') alongside context-browser-top-edge'
        );

        assert(
            extSrc.includes("'app-profiles'") &&
            extSrc.includes('parseAppProfiles') &&
            extSrc.includes('resolveEffectiveProfile') &&
            extSrc.includes('this._tracker.connect(global.display, \'notify::focus-window\''),
            'extension.js must wire app-profiles through parseAppProfiles, resolveEffectiveProfile, and ResourceTracker'
        );

        assert(
            prefsSrc.includes('createAppProfilesGroup') &&
            prefsSrc.includes("'app-profiles'"),
            'prefs.js must wire createAppProfilesGroup and include app-profiles in RESET_KEYS'
        );

        assert(
            viewSrc.includes("title: 'App Profiles'") &&
            viewSrc.includes('APP_PROFILE_TEMPLATES') &&
            viewSrc.includes('use_markup: false') &&
            !viewSrc.includes('../services/'),
            'appProfilesPrefsView.js must render App Profiles UI with presets, Pango-safe rows, and zero services/ imports'
        );
    });
});
