/**
 * tests/animatorRelayout.test.js
 *
 * Zero-dependency GJS unit tests covering:
 * - RelayoutCache geometry-equality skipping and animate: false cache updates
 * - Distance-aware morph timing and reduced-motion snapping
 * - Interrupted crossfade visual state preservation
 * - Generation-counter guards for crossfade and pressFeedback/slideFullscreen
 * - Integration contracts across animator.js, islandShell.js, extension.js,
 *   and notificationsSectionView.js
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
import {canHoverExpand} from '../extensions/island/logic/fullscreenPolicy.js';
import {
    ActorGenerationMap,
    GenerationGuard,
    RelayoutCache,
    SHRINK_MAX_ASPECT_RATIO,
    SHRINK_MAX_SCALE,
    SHRINK_MIN_OPACITY,
    computeCrossfadeIncomingState,
    computeMorphTiming,
    computeShrinkCompositorTransform,
    isSameGeometry,
    sanitizeGeometry,
} from '../extensions/island/logic/motionMath.js';

describe('ui/motionLogic.js - RelayoutCache & Geometry Equality', () => {
    test('first valid layout always applies with animate: false and caches target', () => {
        const cache = new RelayoutCache();
        assertEqual(cache.hasValidLayout, false);

        const first = cache.evaluate({x: 885.4, y: 8, width: 150.2, height: 36}, true);
        assertEqual(first.shouldApply, true);
        assertEqual(first.animate, false);
        assertDeepEqual(first.geometry, {x: 885, y: 8, width: 150, height: 36});
        assertEqual(cache.hasValidLayout, true);
        assertDeepEqual(cache.lastGeometry, {x: 885, y: 8, width: 150, height: 36});
    });

    test('skips animated relayout when computed target geometry matches cached target', () => {
        const cache = new RelayoutCache({x: 885, y: 8, width: 150, height: 36});

        const same = cache.evaluate({x: 885, y: 8, width: 150, height: 36}, true);
        assertEqual(same.shouldApply, false);

        const resized = cache.evaluate({x: 768, y: 8, width: 384, height: 220}, true);
        assertEqual(resized.shouldApply, true);
        assertEqual(resized.animate, true);
        assertDeepEqual(resized.geometry, {x: 768, y: 8, width: 384, height: 220});

        const sameAgain = cache.evaluate({x: 768, y: 8, width: 384, height: 220}, true);
        assertEqual(sameAgain.shouldApply, false);
    });

    test('animate: false always applies and updates the cached geometry', () => {
        const cache = new RelayoutCache({x: 885, y: 8, width: 150, height: 36});

        // Identical geometry with animate: false (e.g. monitors-changed) must still apply
        const forcedSame = cache.evaluate({x: 885, y: 8, width: 150, height: 36}, false);
        assertEqual(forcedSame.shouldApply, true);
        assertEqual(forcedSame.animate, false);

        // New monitor geometry with animate: false updates cache
        const moved = cache.evaluate({x: 1205, y: 8, width: 150, height: 36}, false);
        assertEqual(moved.shouldApply, true);
        assertEqual(moved.animate, false);
        assertDeepEqual(cache.lastGeometry, {x: 1205, y: 8, width: 150, height: 36});

        // Subsequent animated relayout at new position is skipped
        const afterMove = cache.evaluate({x: 1205, y: 8, width: 150, height: 36}, true);
        assertEqual(afterMove.shouldApply, false);
    });

    test('ignores invalid geometry without corrupting cache and supports reset()', () => {
        const cache = new RelayoutCache({x: 100, y: 8, width: 150, height: 36});

        const invalid = cache.evaluate({x: NaN, y: 8, width: 150, height: 36}, true);
        assertEqual(invalid.shouldApply, false);
        assertDeepEqual(cache.lastGeometry, {x: 100, y: 8, width: 150, height: 36});

        cache.reset();
        assertEqual(cache.hasValidLayout, false);
        assertEqual(cache.lastGeometry, null);

        const afterReset = cache.evaluate({x: 100, y: 8, width: 150, height: 36}, true);
        assertEqual(afterReset.shouldApply, true);
        assertEqual(afterReset.animate, false);
    });

    test('sanitizeGeometry and isSameGeometry handle edge cases', () => {
        assertEqual(sanitizeGeometry(null), null);
        assertEqual(sanitizeGeometry({x: 0, y: 0, width: Infinity, height: 36}), null);
        assertDeepEqual(sanitizeGeometry({x: 10.6, y: 7.4, width: 0, height: -5}), {
            x: 11,
            y: 7,
            width: 1,
            height: 1,
        });
        assertEqual(isSameGeometry({x: 1, y: 2, width: 3, height: 4}, {x: 1, y: 2, width: 3, height: 4}), true);
        assertEqual(isSameGeometry({x: 1, y: 2, width: 3, height: 4}, {x: 1, y: 2, width: 3, height: 5}), false);
    });
});

describe('ui/motionLogic.js - Distance-Aware Timing & Reduced Motion', () => {
    const MODES = {EASE_OUT_QUINT: 'QUINT', EASE_OUT_BACK: 'BACK'};

    test('returns duration 0 when animations are disabled (reduced motion)', () => {
        const result = computeMorphTiming({
            kind: 'expand',
            distance: 240,
            speedMultiplier: 1.0,
            animationsEnabled: false,
            modes: MODES,
        });
        assertEqual(result.duration, 0);
    });

    test('returns duration 0 for sub-pixel or zero distance', () => {
        const result = computeMorphTiming({
            kind: 'resize',
            distance: 0.4,
            speedMultiplier: 1.0,
            animationsEnabled: true,
            modes: MODES,
        });
        assertEqual(result.duration, 0);
    });

    test('scales duration down and avoids EASE_OUT_BACK overshoot for small geometry changes', () => {
        const small = computeMorphTiming({
            kind: 'expand',
            distance: 16,
            speedMultiplier: 1.0,
            animationsEnabled: true,
            modes: MODES,
        });
        const large = computeMorphTiming({
            kind: 'expand',
            distance: 240,
            speedMultiplier: 1.0,
            animationsEnabled: true,
            modes: MODES,
        });

        assert(small.duration > 0 && small.duration < large.duration,
            `Small delta (${small.duration}ms) should be shorter than large delta (${large.duration}ms)`);
        assertEqual(small.mode, MODES.EASE_OUT_QUINT);
        assertEqual(large.mode, MODES.EASE_OUT_BACK);
        assertEqual(large.duration, 380);
    });

    test('respects speedMultiplier including 0 for instant snap', () => {
        const halfSpeed = computeMorphTiming({
            kind: 'collapse',
            distance: 240,
            speedMultiplier: 0.5,
            animationsEnabled: true,
            modes: MODES,
        });
        assertEqual(halfSpeed.duration, 140);

        const zeroSpeed = computeMorphTiming({
            kind: 'collapse',
            distance: 240,
            speedMultiplier: 0,
            animationsEnabled: true,
            modes: MODES,
        });
        assertEqual(zeroSpeed.duration, 0);
    });
});

describe('ui/motionLogic.js - Interrupted Crossfade & Generation Guards', () => {
    test('fresh hidden incoming actor starts from opacity 0 and default scale/offset', () => {
        const hiddenActor = {visible: false, opacity: 255, scale_x: 1.0, scale_y: 1.0, translation_y: 0};
        const state = computeCrossfadeIncomingState(hiddenActor, {defaultOffsetY: -6, defaultScale: 0.97});

        assertEqual(state.interrupted, false);
        assertEqual(state.opacity, 0);
        assertEqual(state.scaleX, 0.97);
        assertEqual(state.scaleY, 0.97);
        assertEqual(state.translationY, -6);
        assertEqual(state.remainingFraction, 1.0);
    });

    test('interrupted visible incoming actor preserves current visual opacity, scale, and offset', () => {
        const inFlightActor = {
            visible: true,
            opacity: 153,
            scale_x: 0.96,
            scale_y: 0.96,
            translation_y: -2,
        };
        const state = computeCrossfadeIncomingState(inFlightActor, {defaultOffsetY: -6, defaultScale: 0.97});

        assertEqual(state.interrupted, true);
        assertEqual(state.opacity, 153);
        assertEqual(state.scaleX, 0.96);
        assertEqual(state.scaleY, 0.96);
        assertEqual(state.translationY, -2);
        assert(state.remainingFraction > 0.39 && state.remainingFraction < 0.41,
            `Expected remainingFraction near 0.4, got ${state.remainingFraction}`);
    });

    test('ActorGenerationMap cancels stale fade-out callback when outgoing actor becomes incoming again', () => {
        const guards = new ActorGenerationMap();
        const compactActor = {name: 'compact'};
        const expandedActor = {name: 'expanded'};

        // 1. Expand: compact fades out, expanded fades in
        const compactFadeOutToken = guards.nextFor(compactActor);
        guards.nextFor(expandedActor);
        assertEqual(guards.isCurrent(compactActor, compactFadeOutToken), true);

        // 2. Interrupt & collapse: expanded fades out, compact becomes incoming again
        const expandedFadeOutToken = guards.nextFor(expandedActor);
        guards.nextFor(compactActor);

        // Stale fade-out callback for compact must be rejected
        assertEqual(guards.isCurrent(compactActor, compactFadeOutToken), false);
        // Active fade-out callback for expanded remains valid
        assertEqual(guards.isCurrent(expandedActor, expandedFadeOutToken), true);

        // 3. Disposal invalidates everything
        guards.dispose();
        assertEqual(guards.isCurrent(expandedActor, expandedFadeOutToken), false);
    });

    test('GenerationGuard prevents delayed pressFeedback callback from overwriting slideFullscreen', () => {
        const scaleGuard = new GenerationGuard();

        const pressToken = scaleGuard.next();
        assertEqual(scaleGuard.isCurrent(pressToken), true);

        // slideFullscreen invalidates the shared pill scale guard
        scaleGuard.invalidate();
        assertEqual(scaleGuard.isCurrent(pressToken), false);

        // New pressFeedback after fullscreen reveal gets a valid token until disposed
        const nextPressToken = scaleGuard.next();
        assertEqual(scaleGuard.isCurrent(nextPressToken), true);

        scaleGuard.dispose();
        assertEqual(scaleGuard.isCurrent(nextPressToken), false);
    });

    test('GenerationGuard prevents interrupted fullscreen hide callback from unmapping a revealed pill', () => {
        const fullscreenGuard = new GenerationGuard();

        const hideToken = fullscreenGuard.next();
        assertEqual(fullscreenGuard.isCurrent(hideToken), true);

        // Reveal starts before hide finishes: stale hide onComplete must be rejected
        const revealToken = fullscreenGuard.next();
        assertEqual(fullscreenGuard.isCurrent(hideToken), false);
        assertEqual(fullscreenGuard.isCurrent(revealToken), true);

        fullscreenGuard.dispose();
        assertEqual(fullscreenGuard.isCurrent(revealToken), false);
    });
});

describe('logic/motionMath.js - GPU-Composited Shrink Transform', () => {
    test('expanded-to-compact shrink clamps scale and aspect ratio to prevent border-radius squashing', () => {
        const t = computeShrinkCompositorTransform({
            curX: 768,
            curY: 8,
            curW: 384,
            curH: 300,
            curTx: 0,
            curTy: 0,
            curSx: 1.0,
            curSy: 1.0,
            targetX: 880,
            targetY: 8,
            targetW: 160,
            targetH: 32,
        });

        assertEqual(t.translationX, 0);
        assertEqual(t.translationY, 0);
        assert(t.scaleX >= 1.0 && t.scaleX <= SHRINK_MAX_SCALE,
            `Expected scaleX within [1.0, ${SHRINK_MAX_SCALE}], got ${t.scaleX}`);
        assert(t.scaleY >= 1.0 && t.scaleY <= SHRINK_MAX_SCALE,
            `Expected scaleY within [1.0, ${SHRINK_MAX_SCALE}], got ${t.scaleY}`);
        const aspect = Math.max(t.scaleX / t.scaleY, t.scaleY / t.scaleX);
        assert(aspect <= SHRINK_MAX_ASPECT_RATIO + 1e-6,
            `Expected aspect ratio <= ${SHRINK_MAX_ASPECT_RATIO}, got ${aspect}`);
        assertEqual(t.clamped, true);
        assert(t.opacity >= SHRINK_MIN_OPACITY && t.opacity < 255,
            `Expected clamped shrink opacity in [${SHRINK_MIN_OPACITY}, 254], got ${t.opacity}`);
    });

    test('small width-only shrink uses exact unclamped FLIP scale with full opacity', () => {
        const t = computeShrinkCompositorTransform({
            curX: 870,
            curY: 8,
            curW: 180,
            curH: 32,
            targetX: 885,
            targetY: 8,
            targetW: 150,
            targetH: 32,
        });

        assertEqual(t.translationX, 0);
        assertEqual(t.translationY, 0);
        assert(Math.abs(t.scaleX - 1.2) < 1e-6, `Expected scaleX 1.2, got ${t.scaleX}`);
        assertEqual(t.scaleY, 1.0);
        assertEqual(t.clamped, false);
        assertEqual(t.opacity, 255);
    });

    test('large width-only shrink bounds X/Y aspect ratio to SHRINK_MAX_ASPECT_RATIO', () => {
        const t = computeShrinkCompositorTransform({
            curX: 840,
            curY: 8,
            curW: 240,
            curH: 32,
            targetX: 885,
            targetY: 8,
            targetW: 150,
            targetH: 32,
        });

        assertEqual(t.scaleY, 1.0);
        assert(Math.abs(t.scaleX - SHRINK_MAX_ASPECT_RATIO) < 1e-6,
            `Expected scaleX clamped to ${SHRINK_MAX_ASPECT_RATIO}, got ${t.scaleX}`);
        assertEqual(t.clamped, true);
        assert(t.opacity >= SHRINK_MIN_OPACITY && t.opacity <= 255,
            `Expected valid opacity, got ${t.opacity}`);
    });

    test('compact-to-micro-capsule and interrupted mid-expand shrinks produce continuous finite transforms', () => {
        const micro = computeShrinkCompositorTransform({
            curX: 880,
            curY: 8,
            curW: 160,
            curH: 32,
            targetX: 926,
            targetY: 4,
            targetW: 68,
            targetH: 18,
        });

        assertEqual(micro.translationX, 0);
        assertEqual(micro.translationY, 4);
        assert(micro.scaleX <= SHRINK_MAX_SCALE && micro.scaleY <= SHRINK_MAX_SCALE);
        assert(Math.max(micro.scaleX / micro.scaleY, micro.scaleY / micro.scaleX) <= SHRINK_MAX_ASPECT_RATIO + 1e-6);

        // Interrupted mid-expand (50% scale, offset x/y) collapsing to compact
        const interrupted = computeShrinkCompositorTransform({
            curX: 448,
            curY: 8,
            curW: 384,
            curH: 300,
            curTx: 10,
            curTy: 4,
            curSx: 0.5,
            curSy: 0.5,
            targetX: 565,
            targetY: 8,
            targetW: 150,
            targetH: 32,
        });

        assertEqual(interrupted.translationX, 10);
        assertEqual(interrupted.translationY, 4);
        assert(interrupted.scaleX >= 1.0 && interrupted.scaleX <= SHRINK_MAX_SCALE);
        assert(interrupted.scaleY >= 1.0 && interrupted.scaleY <= SHRINK_MAX_SCALE);
        assert(Math.max(interrupted.scaleX / interrupted.scaleY, interrupted.scaleY / interrupted.scaleX) <=
            SHRINK_MAX_ASPECT_RATIO + 1e-6);

        // Invalid / NaN inputs fail safely to finite values
        const invalid = computeShrinkCompositorTransform({
            curX: NaN,
            curY: Infinity,
            curW: 0,
            curH: -5,
            targetX: NaN,
            targetY: undefined,
            targetW: 0,
            targetH: NaN,
        });
        assert(Number.isFinite(invalid.translationX) && Number.isFinite(invalid.translationY));
        assert(Number.isFinite(invalid.scaleX) && Number.isFinite(invalid.scaleY));
        assert(invalid.opacity >= SHRINK_MIN_OPACITY && invalid.opacity <= 255);
    });
});

describe('Island UI & Extension Integration Contracts', () => {
    test('animator.js uses motionLogic guards, cancels geometry transitions on snap, and preserves interrupted opacity', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');

        assert(src.includes('_cancelGeometryTransitions(pill)'), 'morphPill should cancel geometry transitions on animate: false');
        assert(src.includes('computeMorphTiming('), 'morphPill should use distance-aware computeMorphTiming');
        assert(src.includes('computeCrossfadeIncomingState('), 'crossfadeViews should preserve interrupted incoming state');
        assert(src.includes('new ActorGenerationMap()'), 'crossfadeViews should use per-actor generation map');
        assert(src.includes('this._pillScaleGuard.invalidate()'), 'slideFullscreen should invalidate shared pressFeedback scale guard');
        assert(src.includes('this._fullscreenGuard = new GenerationGuard()'), 'animator should guard fullscreen hide completion callbacks');
        assert(src.includes('onShrinkingChanged?.(true)'), 'morphPill should notify when shrink starts');
        assert(src.includes('onShrinkingChanged?.(false)'), 'morphPill should notify when shrink finishes or is interrupted');
        assert(src.includes('targetHeight = null'), 'slideFullscreen should accept targetHeight to avoid stale shrinking pill height');
        assert(src.includes('surface = null') && src.includes('onHideComplete = null'),
            'slideFullscreen should accept surface and onHideComplete for fullscreen hide stability');
        assert(src.includes('this._morphGuard.invalidate()'),
            'slideFullscreen should cancel in-flight morphPill callbacks when hiding for fullscreen');
        assert(src.includes('this._resetSurfaceTransform(surface, {resetOpacity: true})'),
            'slideFullscreen should reset surface transforms and opacity when hiding for fullscreen');
        assert(src.includes('onHideComplete?.()'),
            'slideFullscreen should invoke onHideComplete when hide finishes or snaps immediately');
        assert(src.includes('pill.visible = true'), 'slideFullscreen should restore pill visibility before revealing');
        assert(src.includes('pill.visible = false'), 'slideFullscreen should unmap pill when hide completes');
        assert(src.includes('computeShrinkCompositorTransform('), 'morphPill shrink branch should use GPU-composited shrink transform');
        assert(src.includes('surface.remove_clip()'), '_resetSurfaceTransform should clear any active clip on reset');
        assert(src.includes('if (resetOpacity)\n            surface.opacity = 255;'),
            '_resetSurfaceTransform should restore surface opacity cleanly on completion and snap');
    });

    test('zero layout-triggering .ease() calls (x/y/width/height) across extensions/island/', async () => {
        const src = await readTextFile('extensions/island/ui/animator.js');
        const checkSh = await readTextFile('scripts/check.sh');

        // Strip comments before scanning .ease({ ... }) top-level option keys
        const stripped = src
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/[^\n]*/g, '');

        const easeRegex = /\.ease\s*\(\s*\{/g;
        let match;
        let easeCount = 0;
        while ((match = easeRegex.exec(stripped)) !== null) {
            easeCount += 1;
            let depth = 1;
            let i = match.index + match[0].length;
            let topLevel = '';
            while (i < stripped.length && depth > 0) {
                const ch = stripped[i];
                if (ch === '{') {
                    depth += 1;
                } else if (ch === '}') {
                    depth -= 1;
                } else if (depth === 1) {
                    topLevel += ch;
                }
                i += 1;
            }
            assert(
                !/(^|,)\s*(x|y|width|height)\s*([:,}]|$)/.test(topLevel),
                `Layout-triggering geometry property found in .ease(): {${topLevel.trim()}}`
            );
        }

        assert(easeCount > 0, 'animator.js should contain GPU-composited .ease() calls');
        assert(checkSh.includes('find_layout_ease_calls'),
            'scripts/check.sh must enforce the layout-triggering .ease() regression guard');
    });

    test('islandShell.js removes pressFeedback from compact click handler and delegates relayout caching', async () => {
        const [src, geomSrc, interactSrc, revealSrc] = await Promise.all([
            readTextFile('extensions/island/ui/islandShell.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/islandInteractionController.js'),
            readTextFile('extensions/island/ui/islandRevealController.js'),
        ]);

        assert(!src.includes('this._animator.pressFeedback(') && !interactSrc.includes('pressFeedback('),
            'compact click handler should not call pressFeedback when expanding');
        assert(geomSrc.includes('new RelayoutCache('), 'IslandGeometryCalculator should use RelayoutCache');
        assert(geomSrc.includes('this._relayoutCache.evaluate(') && src.includes('this._geometry.evaluateRelayout('),
            'IslandShell.relayout should evaluate cached geometry via IslandGeometryCalculator');
        assert(src.includes('this._menuAnchor'), 'IslandShell should maintain a dedicated non-reactive menu anchor');
        assert(src.includes('this._geometry.syncMenuAnchor(this._menuAnchor, decision.geometry'),
            'IslandShell.relayout should sync menu anchor to target geometry');
        assert(src.includes('this._syncPillReactivity()'), 'IslandShell should synchronize pill reactivity');
        assert(src.includes('this._pill.reactive = !this._reveal.hiddenForFullscreen;'),
            'IslandShell._syncPillReactivity must keep pill reactive during compact width shrinks to prevent spurious leave-event');
        assert(!src.includes('!this._reveal.hiddenForFullscreen && !this._reveal.isShrinking'),
            'IslandShell._syncPillReactivity must not disable reactive during _isShrinking');
        assert(interactSrc.includes('shrinkingFromExpanded: this._reveal.shrinkingFromExpanded'),
            'IslandInteractionController must guard enter-event hover-reexpand with shrinkingFromExpanded instead of toggling reactive');
        assertEqual(canHoverExpand({expandOnHover: true, mode: 'compact', shrinkingFromExpanded: true}), false);
        assertEqual(canHoverExpand({expandOnHover: true, mode: 'compact', shrinkingFromExpanded: false}), true);
        assert(src.includes('onShrinkingChanged:'), 'IslandShell.relayout should wire morphPill shrink completion');
        assert(src.includes('targetHeight,') && src.includes('surface: this._surface') && src.includes('onHideComplete,'),
            'IslandShell fullscreen visibility handler should pass targetHeight, surface, and onHideComplete to slideFullscreen');
        assert(src.includes('if (!shouldSenseEdge) {\n            this._edgeBarrier.setEnabled(false);\n            return;\n        }'),
            'IslandShell._syncEdgeSensor should skip compact width measurement when edge sensor is disabled');
        assert(
            revealSrc.includes("if (this._state.mode === 'push')\n            this._onRelayout?.(true, 'resize');"),
            'IslandRevealController.showPushNotification should relayout when already in push mode'
        );
    });

    test('shellMenuService.js uses public GNOME Shell APIs, scopes signals, themes BoxPointer, and restores anchor', async () => {
        const src = await readTextFile('extensions/island/services/shellMenuService.js');

        assert(!src.includes('_boxPointer'), 'shellMenuService must not access private menu._boxPointer');
        assert(!src.includes('_arrowAlignment'), 'shellMenuService must not access private menu._arrowAlignment');
        assert(!src.includes('menu.connect('), 'shellMenuService must route menu signals through ResourceTracker');
        assert(!src.includes('menu.disconnect('), 'shellMenuService must disconnect menu signals via ResourceTracker scope');
        assert(src.includes('this._tracker.createScope()'), 'shellMenuService should use a child ResourceTracker scope per re-anchored menu');
        assert(src.includes('saved.scope.dispose()'), 'shellMenuService._restoreAnchor should dispose the per-menu signal scope');
        assert(src.includes('this._getThemedActor(menu)'), 'shellMenuService._setMenuThemeClass should theme the visible BoxPointer actor');
        assert(src.includes('menu.box?.get_parent?.()'), 'shellMenuService._getBoxPointer should traverse public Clutter hierarchy from menu.box');
        assert(src.includes('boxPointer.setPosition(saved.originalSourceActor, 0.5)'), 'shellMenuService._restoreAnchor should reposition BoxPointer to originalSourceActor');
    });

    test('extension.js uses scoped setting watchers and avoids redundant MPRIS double relayout', async () => {
        const src = await readTextFile('extensions/island/extension.js');

        const watchSettingsCalls = src.match(/\bwatchSettings\(/g) ?? [];
        const watchSettingCalls = src.match(/\bwatchSetting\(/g) ?? [];
        assertEqual(watchSettingsCalls.length + watchSettingCalls.length, 5,
            'Settings watchers should be split into 5 scoped responsibility groups');
        assert(src.includes('const relaidOut = shell.setActivityActive('),
            'MPRIS callback should check whether setActivityActive already triggered relayout');
    });

    test('notificationsSectionView.js reuses pooled row widgets without destroy_all_children()', async () => {
        const src = await readTextFile('extensions/island/ui/notificationsSectionView.js');

        assert(!src.includes('destroy_all_children'), 'NotificationsSectionView must not destroy all children on updates');
        assert(src.includes('this._rowPool'), 'NotificationsSectionView should reuse a row pool');
        assert(src.includes('this._overflowBtn'), 'NotificationsSectionView should reuse a persistent overflow button');
        assert(src.includes('accessible_name'), 'NotificationsSectionView should preserve accessibility labels');
    });

    test('push banner close waits for fade-out completion before shrinking container clip', async () => {
        const [animSrc, shellSrc] = await Promise.all([
            readTextFile('extensions/island/ui/animator.js'),
            readTextFile('extensions/island/ui/islandShell.js'),
        ]);

        assert(animSrc.includes('onComplete = null') && animSrc.includes('onComplete?.();'),
            'IslandAnimator.animateBannerVisibility must accept and invoke an onComplete callback');
        assert(shellSrc.includes('finishPushCollapse') && shellSrc.includes('onComplete: finishPushCollapse'),
            'IslandShell must defer push-to-compact relayout until banner fade-out completes');

        // Also verify IslandGeometryCalculator avoids redundant compact width measurements on syncMenuAnchor
        const {IslandGeometryCalculator} = await import('../extensions/island/ui/islandGeometry.js');
        let measureWidthCalls = 0;
        let anchorPosCalls = 0;
        let anchorSizeCalls = 0;
        const fakeSettings = {
            get_boolean: () => false,
            get_int: key => (key === 'compact-width' ? 150 : key === 'compact-height' ? 36 : key === 'expanded-width' ? 384 : 8),
        };
        const fakeActor = {
            get_stage: () => ({}),
            get_preferred_width: () => {
                measureWidthCalls += 1;
                return [120, 180];
            },
            get_preferred_height: () => [36, 36],
            add_style_class_name() {},
            remove_style_class_name() {},
            set_style() {},
        };
        const fakeAnchor = {
            visible: false,
            set_position() { anchorPosCalls += 1; },
            set_size() { anchorSizeCalls += 1; },
        };
        const geom = new IslandGeometryCalculator(fakeSettings, {
            compactView: {actor: fakeActor, getExtraWidth: () => 0},
            expandedView: {actor: fakeActor, getPreferredHeight: () => 260},
            getPrimaryMonitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            getScaleFactor: () => 1,
        });

        const compactGeom = geom.computeTargetGeometry('compact', {inOverview: false});
        const callsAfterCompact = measureWidthCalls;
        geom.syncMenuAnchor(fakeAnchor, {x: 768, y: 8, width: 384, height: 260}, {
            mode: 'expanded',
            inOverview: false,
        });
        assertEqual(measureWidthCalls, callsAfterCompact,
            'syncMenuAnchor in expanded mode should reuse cached compact geometry without re-measuring');
        assertEqual(anchorPosCalls, 1);
        assertEqual(anchorSizeCalls, 1);

        // Repeated syncMenuAnchor with identical bounds should not call set_position/set_size again
        geom.syncMenuAnchor(fakeAnchor, compactGeom, {mode: 'compact', inOverview: false});
        assertEqual(anchorPosCalls, 1);
        assertEqual(anchorSizeCalls, 1);
    });

    test('extension.js guards MPRIS and notification relayouts with view change flags and caches compact menu anchor', async () => {
        const [extSrc, geomSrc, compactSrc, mediaSrc, notifSrc] = await Promise.all([
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/islandGeometry.js'),
            readTextFile('extensions/island/ui/compactView.js'),
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('extensions/island/ui/notificationsSectionView.js'),
        ]);

        assert(extSrc.includes('const compactChanged = compactView.updateMedia(mediaState);') &&
            extSrc.includes('if (needsRelayout && !relaidOut)'),
            'extension.js must guard MPRIS relayout with view change booleans');
        assert(extSrc.includes('const compactChanged = compactView.updateNotifications(notifState);') &&
            extSrc.includes('const sectionChanged = notificationsSection.updateNotifications(notifState);'),
            'extension.js must guard notification relayout with view change booleans');
        assert(geomSrc.includes('this._lastCompactGeometry') && geomSrc.includes('this._lastMenuAnchorBounds'),
            'IslandGeometryCalculator must cache compact geometry and menu anchor bounds');
        assert(compactSrc.includes('return this._pillItemSet.has(\'media\')'),
            'CompactView.updateMedia must return whether visible compact layout changed');
        assert(mediaSrc.includes('return visibilityChanged || multiPlayerChanged || artistVisibleChanged;'),
            'MediaCardView.updateMedia must return whether expanded media card height changed');
        assert(notifSrc.includes('prevVisibleCount !== this._visibleCount'),
            'NotificationsSectionView.updateNotifications must return whether section height changed');
    });
});

// Allow running this file standalone via `gjs -m tests/animatorRelayout.test.js`
if (System.programInvocationName?.endsWith('animatorRelayout.test.js')) {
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
