/**
 * tests/fullscreen.test.js
 *
 * Regression unit and integration-contract tests covering:
 * - Fullscreen visibility & edge-barrier state transitions (Overview, peek, hover-reveal setting)
 * - Fullscreen hover-peek rehide guards (hover, expanded/push mode, open shell menus, shortcuts)
 * - Compact-only menu anchor synchronization and anchored BoxPointer CSS polish
 * - WorkspaceSectionView external scrollbar policy (no visible scrollbar track)
 */

import GLib from 'gi://GLib';
import System from 'system';

import {
    assert,
    assertDeepEqual,
    assertEqual,
    describe,
    runSuites,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {
    computeFullscreenVisibility,
    shouldRehideFullscreenPeek,
} from '../extensions/island/ui/motionLogic.js';

describe('ui/motionLogic.js - Fullscreen Visibility & Edge Barrier Transitions', () => {
    test('stays visible and disables edge barrier outside fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: false,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });

    test('hides pill and enables edge barrier in fullscreen when hover-reveal is enabled', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: true, shouldSenseEdge: true}
        );
    });

    test('hides pill and disables edge barrier in fullscreen when hover-reveal is disabled', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: false,
            }),
            {shouldHide: true, shouldSenseEdge: false}
        );
    });

    test('reveals pill and disables edge barrier while peeking in fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: true,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );
    });

    test('reveals pill and disables edge barrier in Activities Overview during fullscreen', () => {
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: true,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: false, shouldSenseEdge: false}
        );

        // Exiting Overview back to fullscreen hides pill and re-arms edge barrier
        assertDeepEqual(
            computeFullscreenVisibility({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeek: false,
                hoverRevealEnabled: true,
            }),
            {shouldHide: true, shouldSenseEdge: true}
        );
    });
});

describe('ui/motionLogic.js - Fullscreen Hover-Peek Rehide Guards', () => {
    test('permits rehide when compact, unhovered, outside Overview, and no shell menu is open', () => {
        assertEqual(
            shouldRehideFullscreenPeek({
                inFullscreen: true,
                inOverview: false,
                fullscreenPeekViaHover: true,
                pillHover: false,
                mode: 'compact',
                menuOpen: false,
            }),
            true
        );
    });

    test('blocks rehide while pointer hovers pill, while expanded/push, or while shell menu is open', () => {
        const base = {
            inFullscreen: true,
            inOverview: false,
            fullscreenPeekViaHover: true,
            pillHover: false,
            mode: 'compact',
            menuOpen: false,
        };

        assertEqual(shouldRehideFullscreenPeek({...base, pillHover: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, mode: 'expanded'}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, mode: 'push'}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, menuOpen: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, inOverview: true}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, fullscreenPeekViaHover: false}), false);
        assertEqual(shouldRehideFullscreenPeek({...base, inFullscreen: false}), false);
    });
});

describe('Island Fullscreen, Menu Anchoring & Workspace Scrollbar Contracts', () => {
    test('fullscreenService.js tracks workspace switches and guards primary monitor bounds', async () => {
        const src = await readTextFile('extensions/island/services/fullscreenService.js');

        assert(src.includes('active-workspace-changed'), 'FullscreenService should re-sync on workspace switches');
        assert(src.includes('primaryIndex >= monitorCount'), 'FullscreenService should guard primaryIndex against monitors.length');
    });

    test('islandShell.js anchors menus to compact bounds and coordinates fullscreen transitions cleanly', async () => {
        const src = await readTextFile('extensions/island/ui/islandShell.js');

        assert(src.includes("this._computeTargetGeometry('compact')"), 'IslandShell._syncMenuAnchor must always anchor to compact pill geometry');
        assert(src.includes('computeFullscreenVisibility('), 'IslandShell must delegate fullscreen visibility to computeFullscreenVisibility');
        assert(src.includes('shouldRehideFullscreenPeek('), 'IslandShell must guard fullscreen hover-peek rehide via shouldRehideFullscreenPeek');
        assert(src.includes('setMenuOpen(open)'), 'IslandShell must track open shell menus to avoid premature fullscreen rehide');
        assert(src.includes('this._snapViewsToCompact()'), 'IslandShell must snap views to compact when hiding for fullscreen');
        assert(src.includes('animate: decision.animate && !this._hiddenForFullscreen'), 'IslandShell.relayout must snap silently while hidden for fullscreen');
    });

    test('animator.js hardens slideFullscreen against oversized height and unmapped hide', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');

        assert(src.includes('Math.max(MIN_DIMENSION, preferredHeight, currentHeight)'),
            'slideFullscreen must clear both targetHeight and current pill height');
        assert(src.includes('(hidden && !pill.visible)'),
            'slideFullscreen must snap immediately when hiding an already-unmapped pill');
    });

    test('shellMenuService.js styles re-anchored BoxPointer cleanly and notifies menu open state', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');

        assert(src.includes("const ANCHORED_MENU_CLASS = 'nomon-island-anchored-menu'"),
            'ShellMenuService should define a scoped anchored menu class');
        assert(src.includes('add_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should add anchored menu class on re-anchored BoxPointer');
        assert(src.includes('remove_style_class_name?.(ANCHORED_MENU_CLASS)'),
            'ShellMenuService should remove anchored menu class when restoring anchor');
        assert(src.includes('onMenuOpenChanged'), 'ShellMenuService should expose onMenuOpenChanged callback');
    });

    test('workspaceSectionView.js and stylesheet.css hide the horizontal scrollbar track cleanly', async () => {
        const [wsSrc, cssSrc] = await Promise.all([
            readTextFile('extensions/island/ui/workspaceSectionView.js'),
            readTextFile('extensions/island/stylesheet.css'),
        ]);

        assert(wsSrc.includes('hscrollbar_policy: St.PolicyType.EXTERNAL'),
            'WorkspaceSectionView should use St.PolicyType.EXTERNAL to hide the scrollbar track');
        assert(wsSrc.includes('enable_mouse_scrolling: true'),
            'WorkspaceSectionView should keep mouse/touchpad horizontal scrolling enabled');
        assert(cssSrc.includes('.nomon-island-workspace-scroll StScrollBar'),
            'stylesheet.css should include a zero-size StScrollBar safeguard for workspace scroll');
        assert(cssSrc.includes('.nomon-island-anchored-menu'),
            'stylesheet.css should define .nomon-island-anchored-menu positioning rules');
    });

    test('expand-on-hover defaults to false, stays opt-in in prefs, and never expands during fullscreen edge-reveal', async () => {
        const [schemaSrc, prefsSrc, shellSrc, visualSrc] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/test-visual-scenario.sh'),
        ]);

        assert(
            /<key name="expand-on-hover" type="b">\s*<default>false<\/default>/.test(schemaSrc),
            'expand-on-hover must default to false in gschema.xml'
        );
        assert(prefsSrc.includes("'expand-on-hover'"),
            'prefs.js must keep the expand-on-hover opt-in toggle');
        assert(shellSrc.includes('inFullscreen: this._inFullscreen'),
            'IslandShell must pass inFullscreen to canHoverExpand()');
        assert(shellSrc.includes('fullscreenPeek: this._fullscreenPeek'),
            'IslandShell must pass fullscreenPeek to canHoverExpand()');
        assert(visualSrc.includes('06-click-expanded'),
            'Visual test scenario should capture 06-click-expanded via click interaction');
        assert(!visualSrc.includes('06-hover-expanded'),
            'Visual test scenario should not rely on hover-to-expand');
    });
});

// Allow running this file standalone via `gjs -m tests/fullscreen.test.js`
if (System.programInvocationName?.endsWith('fullscreen.test.js')) {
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
