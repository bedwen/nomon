/**
 * ui/islandGeometry.js
 *
 * Single responsibility: multi-monitor layout calculations, scale-factor &
 * top-margin geometry, container sizing/positioning, style-string caching,
 * menu-anchor alignment, RelayoutCache evaluation, and top-edge hold-corridor
 * hit-testing for Nomon Island.
 *
 * Consumes pure math/style/policy helpers from ../logic/ and accepts runtime
 * dependencies via constructor DI so it can be unit-tested directly in GJS.
 */

import {
    DEFAULT_HOLD_CORRIDOR_MARGIN_X,
    DEFAULT_HOLD_CORRIDOR_MARGIN_Y,
    DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT,
    isPointerInTopRevealZone,
} from '../logic/fullscreenPolicy.js';
import {RelayoutCache} from '../logic/motionMath.js';
import {
    computeCompactPillStyle,
    computeCompactWidth,
    computeEffectiveCompactHeight,
    computeEffectiveTopMargin,
    computeMicroCapsuleStyle,
    computeMicroCapsuleWidth,
    computeSurfaceBorderRadius,
    formatCompactSurfaceStyle,
    resolveCompactHeight,
} from '../logic/pillStyleLogic.js';

export const MIN_PILL_DIMENSION = 1;
export const DEFAULT_COMPACT_WIDTH = 150;
export const DEFAULT_EXPANDED_WIDTH = 384;
export const ACTIVITY_EXTRA_WIDTH = 96;
export const RECORDING_EXTRA_WIDTH = 64;
export const PUSH_BANNER_WIDTH = 360;

/**
 * Single-source-of-truth GNOME Shell chrome registration options.
 * Guarantees the floating island never reserves workspace struts and
 * manages fullscreen visibility via its own FullscreenStateMachine.
 */
export const CHROME_OPTIONS = Object.freeze({
    affectsStruts: false,
    trackFullscreen: false,
});

function defaultIsActorAlive(actor) {
    if (!actor)
        return false;
    if (typeof actor.is_finalized === 'function') {
        try {
            return !actor.is_finalized();
        } catch {
            return false;
        }
    }
    return true;
}

function defaultMeasurePreferredHeight(actor, fallbackPx = 0, {forWidth = -1} = {}) {
    if (!defaultIsActorAlive(actor) || !actor.get_stage?.())
        return fallbackPx;
    try {
        const [, natHeight] = actor.get_preferred_height(forWidth);
        return Number.isFinite(natHeight) && natHeight > 0 ? Math.ceil(natHeight) : fallbackPx;
    } catch {
        return fallbackPx;
    }
}

export class IslandGeometryCalculator {
    constructor(settings, {
        compactView,
        microCapsuleView = null,
        expandedView,
        pushBannerView = null,
        getPrimaryMonitor = () => null,
        getScaleFactor = () => 1,
        getSurfaceHorizontalChrome = () => 0,
        getSurfaceVerticalChrome = () => 0,
        isActorAlive = defaultIsActorAlive,
        measurePreferredHeight = defaultMeasurePreferredHeight,
    } = {}) {
        this._settings = settings;
        this._compactView = compactView;
        this._microCapsuleView = microCapsuleView;
        this._expandedView = expandedView;
        this._pushBannerView = pushBannerView;
        this._getPrimaryMonitor = getPrimaryMonitor;
        this._getScaleFactor = getScaleFactor;
        this._getSurfaceHorizontalChrome = getSurfaceHorizontalChrome;
        this._getSurfaceVerticalChrome = getSurfaceVerticalChrome;
        this._isActorAlive = isActorAlive;
        this._measurePreferredHeight = measurePreferredHeight;

        this._relayoutCache = new RelayoutCache(null);
        this._lastCompactViewStyle = null;
        this._lastMicroCapsuleStyle = null;
        this._lastSurfaceStyle = null;
        this._lastTopHuggingMode = null;
        this._lastMicroCapsuleClass = null;
        this._lastCompactWidth = null;
        this._lastCompactWidthScale = null;
        this._lastCompactGeometry = null;
        this._lastCompactGeometryKey = null;
        this._lastMenuAnchorBounds = null;
    }

    get hasValidLayout() {
        return this._relayoutCache.hasValidLayout;
    }

    get lastGeometry() {
        return this._relayoutCache.lastGeometry;
    }

    initRelayoutCache(initialGeometry) {
        this._relayoutCache = new RelayoutCache(initialGeometry);
    }

    evaluateRelayout(geometry, animate = true) {
        return this._relayoutCache.evaluate(geometry, animate);
    }

    resetCache() {
        this._relayoutCache.reset();
        this._lastCompactWidth = null;
        this._lastCompactWidthScale = null;
        this._lastCompactGeometry = null;
        this._lastCompactGeometryKey = null;
        this._lastMenuAnchorBounds = null;
    }

    _buildCompactCacheKey({
        scaleFactor = this.getScaleFactor(),
        inOverview = false,
        hasActiveActivity = false,
        isRecording = false,
    } = {}) {
        const monitor = this._getPrimaryMonitor?.();
        const monKey = monitor
            ? `${Math.round(monitor.x ?? 0)},${Math.round(monitor.y ?? 0)},${Math.round(monitor.width ?? 0)},${Math.round(monitor.height ?? 0)}`
            : 'none';
        return [
            monKey,
            scaleFactor,
            Boolean(inOverview) ? 1 : 0,
            Boolean(hasActiveActivity) ? 1 : 0,
            Boolean(isRecording) ? 1 : 0,
            this.isTopHuggingMode() ? 1 : 0,
            this._settings.get_int('top-margin'),
            this._settings.get_int('compact-width'),
            this._settings.get_int('compact-height'),
        ].join('|');
    }

    getScaleFactor() {
        const factor = this._getScaleFactor?.();
        return Number.isFinite(factor) && factor > 0 ? factor : 1;
    }

    isTopHuggingMode() {
        return Boolean(this._settings.get_boolean('top-hugging-mode'));
    }

    getEffectiveTopMargin(microCapsule = false) {
        return computeEffectiveTopMargin(
            this._settings.get_int('top-margin'),
            this.isTopHuggingMode(),
            {microCapsule: Boolean(microCapsule)}
        );
    }

    getCompactHeight() {
        const rawHeight = resolveCompactHeight(this._settings.get_int('compact-height'));
        return computeEffectiveCompactHeight(rawHeight, this.isTopHuggingMode());
    }

    computeFallbackDimensions() {
        const scaleFactor = this.getScaleFactor();
        const rawCompact = this._settings.get_int('compact-width');
        const width = Math.max(
            MIN_PILL_DIMENSION,
            Math.round((Number.isFinite(rawCompact) && rawCompact > 0 ? rawCompact : DEFAULT_COMPACT_WIDTH) * scaleFactor)
        );
        const height = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(this.getCompactHeight() * scaleFactor)
        );
        return {width, height};
    }

    _measureNaturalWidth(actor) {
        if (!this._isActorAlive(actor) || !actor.get_stage?.())
            return 0;
        try {
            const [, natWidth] = actor.get_preferred_width(-1);
            return Number.isFinite(natWidth) && natWidth > 0 ? Math.ceil(natWidth) : 0;
        } catch {
            return 0;
        }
    }

    _measureMinWidth(actor) {
        if (!this._isActorAlive(actor) || !actor.get_stage?.())
            return 0;
        try {
            const [minWidth] = actor.get_preferred_width(-1);
            return Number.isFinite(minWidth) && minWidth > 0 ? Math.ceil(minWidth) : 0;
        } catch {
            return 0;
        }
    }

    _measureNaturalHeight(actor, forWidth = -1) {
        return this._measurePreferredHeight(actor, 0, {forWidth});
    }

    syncMicroCapsuleStyle() {
        if (!this._isActorAlive(this._microCapsuleView?.actor))
            return;

        const topHuggingMode = this.isTopHuggingMode();
        const {innerMinHeight, verticalPadding, horizontalPadding} = computeMicroCapsuleStyle({
            topHuggingMode,
        });
        const contentMinHeight = Math.max(0, innerMinHeight - verticalPadding * 2);
        const nextStyle = `min-height: ${contentMinHeight}px; padding: ${verticalPadding}px ${horizontalPadding}px;`;
        if (this._lastMicroCapsuleStyle === nextStyle)
            return;

        this._lastMicroCapsuleStyle = nextStyle;
        this._microCapsuleView.actor.set_style(nextStyle);
    }

    syncCompactViewStyle() {
        if (!this._isActorAlive(this._compactView?.actor))
            return;

        const topHuggingMode = this.isTopHuggingMode();
        if (topHuggingMode)
            this._compactView.actor.add_style_class_name?.('nomon-island-compact-top-hugging');
        else
            this._compactView.actor.remove_style_class_name?.('nomon-island-compact-top-hugging');

        const {innerMinHeight, verticalPadding} = computeCompactPillStyle(
            this.getCompactHeight(),
            {topHuggingMode}
        );
        const hasLeadingCapsule = this._compactView?.hasLeadingCapsule?.() ?? false;
        const leftPadding = topHuggingMode
            ? (hasLeadingCapsule ? 5 : 10)
            : (hasLeadingCapsule ? 5 : 12);
        const rightPadding = topHuggingMode ? 10 : 12;
        const contentMinHeight = Math.max(0, innerMinHeight - verticalPadding * 2);
        const nextStyle = `min-height: ${contentMinHeight}px; padding: ${verticalPadding}px ${rightPadding}px ${verticalPadding}px ${leftPadding}px;`;
        if (this._lastCompactViewStyle === nextStyle)
            return;

        this._lastCompactViewStyle = nextStyle;
        this._compactView.actor.set_style(nextStyle);
    }

    syncSurfaceRadius({
        surface,
        mode = 'compact',
        isMicroCapsule = false,
        shrinkingFromExpanded = false,
        geometry = null,
    } = {}) {
        if (!this._isActorAlive(surface))
            return;

        const topHuggingMode = this.isTopHuggingMode();
        if (this._lastTopHuggingMode !== topHuggingMode) {
            this._lastTopHuggingMode = topHuggingMode;
            if (topHuggingMode)
                surface.add_style_class_name?.('nomon-island-pill-top-hugging');
            else
                surface.remove_style_class_name?.('nomon-island-pill-top-hugging');
        }

        const isMicro = Boolean(mode === 'compact' && isMicroCapsule);
        if (this._lastMicroCapsuleClass !== isMicro) {
            this._lastMicroCapsuleClass = isMicro;
            if (isMicro)
                surface.add_style_class_name?.('nomon-island-pill-micro');
            else
                surface.remove_style_class_name?.('nomon-island-pill-micro');
        }

        let nextStyle = null;
        if (mode === 'compact') {
            const scaleFactor = this.getScaleFactor();
            const fallbackHeight = isMicro
                ? computeMicroCapsuleStyle({topHuggingMode}).height
                : this.getCompactHeight();
            const logicalHeight = geometry?.height > 0
                ? Math.round(geometry.height / scaleFactor)
                : fallbackHeight;
            const compactRadius = Math.round(logicalHeight / 2);
            const radius = computeSurfaceBorderRadius({
                mode,
                compactRadius,
                isShrinkingFromExpanded: shrinkingFromExpanded,
            });
            nextStyle = formatCompactSurfaceStyle(radius, {topHuggingMode});
        }

        if (this._lastSurfaceStyle === nextStyle)
            return;

        this._lastSurfaceStyle = nextStyle;
        surface.set_style(nextStyle);
    }

    computeCompactDimensions(scaleFactor, compactBase, scaledCompactHeight, {
        hasActiveActivity = false,
        isRecording = false,
    } = {}) {
        const rawExtra = this._compactView?.getExtraWidth?.(scaleFactor);
        const extraWidth = Number.isFinite(rawExtra) ? Math.max(0, rawExtra) : 0;
        const chromeAllowance = Math.round(4 * scaleFactor);
        const verticalChromeAllowance = Math.round((this.isTopHuggingMode() ? 1 : 2) * scaleFactor);
        const natCompactWidth = this._measureNaturalWidth(this._compactView?.actor);
        const width = computeCompactWidth({
            compactBase,
            measuredNaturalWidth: natCompactWidth,
            chromeAllowance,
            fallbackExtraWidth: extraWidth,
            activityExtraWidth: hasActiveActivity ? Math.round(ACTIVITY_EXTRA_WIDTH * scaleFactor) : 0,
            recordingExtraWidth: isRecording ? Math.round(RECORDING_EXTRA_WIDTH * scaleFactor) : 0,
        });
        const natCompactHeight = this._measureNaturalHeight(this._compactView?.actor, width);
        const requiredCompactHeight = natCompactHeight > 0 ? natCompactHeight + verticalChromeAllowance : 0;
        const height = Math.max(scaledCompactHeight, requiredCompactHeight);
        return {width, height};
    }

    computeTargetGeometry(mode = 'compact', {
        inOverview = false,
        isMicroCapsule = false,
        hasActiveActivity = false,
        isRecording = false,
        forceFullCompact = false,
    } = {}) {
        const monitor = this._getPrimaryMonitor?.();
        if (!monitor ||
            !Number.isFinite(monitor.width) || !Number.isFinite(monitor.height) ||
            monitor.width < MIN_PILL_DIMENSION || monitor.height < MIN_PILL_DIMENSION)
            return null;

        const useMicroCapsule = Boolean(
            !forceFullCompact &&
            mode === 'compact' &&
            isMicroCapsule &&
            this._microCapsuleView
        );
        this.syncCompactViewStyle();
        this.syncMicroCapsuleStyle();

        const scaleFactor = this.getScaleFactor();
        const scaledCompactHeight = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(this.getCompactHeight() * scaleFactor)
        );
        const edgeMargin = Math.round(16 * scaleFactor);

        const topMargin = Math.max(
            0,
            Math.round(this.getEffectiveTopMargin(useMicroCapsule) * scaleFactor)
        );

        const rawCompact = this._settings.get_int('compact-width');
        const compactBase = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(
                (Number.isFinite(rawCompact) && rawCompact > 0 ? rawCompact : DEFAULT_COMPACT_WIDTH) *
                scaleFactor
            )
        );

        const rawExpanded = this._settings.get_int('expanded-width');
        const expandedBase = Math.max(
            MIN_PILL_DIMENSION,
            Math.round(
                (Number.isFinite(rawExpanded) && rawExpanded > 0 ? rawExpanded : DEFAULT_EXPANDED_WIDTH) *
                scaleFactor
            )
        );

        let width;
        let height;

        if (mode === 'expanded') {
            const minExpandedWidth = this._measureMinWidth(this._expandedView?.actor);
            const rawHeaderWidth = this._expandedView?.getMinHeaderWidth?.();
            const rawSurfaceChrome = this._getSurfaceHorizontalChrome?.();
            const surfaceChrome = Number.isFinite(rawSurfaceChrome) && rawSurfaceChrome > 0
                ? Math.ceil(rawSurfaceChrome)
                : 0;
            const headerWidth = Number.isFinite(rawHeaderWidth) && rawHeaderWidth > 0
                ? Math.ceil(rawHeaderWidth) + surfaceChrome
                : 0;
            width = Math.max(expandedBase, minExpandedWidth, headerWidth);
            const rawSurfaceVerticalChrome = this._getSurfaceVerticalChrome?.();
            const surfaceVerticalChrome = Number.isFinite(rawSurfaceVerticalChrome) && rawSurfaceVerticalChrome > 0
                ? Math.ceil(rawSurfaceVerticalChrome)
                : 0;
            const preferred = this._expandedView?.getPreferredHeight?.(width);
            height = Number.isFinite(preferred) && preferred > 0
                ? preferred + surfaceVerticalChrome
                : scaledCompactHeight;
        } else if (mode === 'push' && this._pushBannerView) {
            const compactDims = this.computeCompactDimensions(
                scaleFactor,
                compactBase,
                scaledCompactHeight,
                {hasActiveActivity, isRecording}
            );
            width = Math.max(Math.round(PUSH_BANNER_WIDTH * scaleFactor), compactDims.width);
            const natBannerHeight = this._measureNaturalHeight(this._pushBannerView.actor, width);
            let bannerHeight;
            if (natBannerHeight > 0) {
                bannerHeight = natBannerHeight;
            } else {
                const rawFallback = this._pushBannerView.getPreferredHeight?.();
                bannerHeight = Number.isFinite(rawFallback) && rawFallback > 0
                    ? Math.ceil(rawFallback)
                    : scaledCompactHeight;
            }
            height = compactDims.height + bannerHeight;
        } else if (useMicroCapsule) {
            const microStyle = computeMicroCapsuleStyle({
                topHuggingMode: this.isTopHuggingMode(),
            });
            const natMicroWidth = this._measureNaturalWidth(this._microCapsuleView.actor);
            width = computeMicroCapsuleWidth({
                measuredNaturalWidth: natMicroWidth,
                dotCount: this._microCapsuleView.getDotCount?.() ?? 1,
                hasStatusDot: Boolean(this._microCapsuleView.hasStatusDot?.()),
                scaleFactor,
            });
            height = Math.max(MIN_PILL_DIMENSION, Math.round(microStyle.height * scaleFactor));
        } else {
            const compactDims = this.computeCompactDimensions(
                scaleFactor,
                compactBase,
                scaledCompactHeight,
                {hasActiveActivity, isRecording}
            );
            width = compactDims.width;
            height = compactDims.height;
        }

        const monitorWidth = Math.round(monitor.width);
        const monitorHeight = Math.round(monitor.height);
        const monitorX = Number.isFinite(monitor.x) ? Math.round(monitor.x) : 0;
        const monitorY = Number.isFinite(monitor.y) ? Math.round(monitor.y) : 0;

        const maxWidth = monitorWidth > edgeMargin * 2 ? monitorWidth - edgeMargin * 2 : monitorWidth;
        width = Math.max(MIN_PILL_DIMENSION, Math.round(Math.min(width, maxWidth)));
        if (mode === 'compact' && !useMicroCapsule) {
            this._lastCompactWidth = width;
            this._lastCompactWidthScale = scaleFactor;
        }

        const maxHeight = Math.max(MIN_PILL_DIMENSION, monitorHeight - topMargin);
        height = Math.max(MIN_PILL_DIMENSION, Math.round(Math.min(height, maxHeight)));

        const x = inOverview
            ? Math.max(monitorX, monitorX + monitorWidth - width - edgeMargin)
            : monitorX + Math.round((monitorWidth - width) / 2);
        const y = monitorY + topMargin;

        const result = {x, y, width, height};
        if (mode === 'compact' && !useMicroCapsule) {
            this._lastCompactGeometry = result;
            this._lastCompactGeometryKey = this._buildCompactCacheKey({
                scaleFactor,
                inOverview,
                hasActiveActivity,
                isRecording,
            });
        }

        return result;
    }

    /**
     * Always anchors shell menus (Quick Settings / Calendar) to the full compact
     * pill bounds so their vertical origin never drifts to an expanded card's
     * height or a resting micro-capsule's dimensions.
     */
    syncMenuAnchor(menuAnchor, geometry, {
        mode = 'compact',
        isMicroCapsule = false,
        inOverview = false,
        hasActiveActivity = false,
        isRecording = false,
    } = {}) {
        if (!this._isActorAlive(menuAnchor) || !geometry)
            return;

        let anchorGeometry;
        if (mode === 'compact' && !isMicroCapsule) {
            anchorGeometry = geometry;
        } else {
            const cacheKey = this._buildCompactCacheKey({
                inOverview,
                hasActiveActivity,
                isRecording,
            });
            anchorGeometry =
                (this._lastCompactGeometryKey === cacheKey ? this._lastCompactGeometry : null) ??
                this.computeTargetGeometry('compact', {
                    inOverview,
                    isMicroCapsule: false,
                    hasActiveActivity,
                    isRecording,
                    forceFullCompact: true,
                }) ??
                geometry;
        }

        const safeX = Math.round(anchorGeometry.x);
        const safeY = Math.round(anchorGeometry.y);
        const safeWidth = Math.max(MIN_PILL_DIMENSION, Math.round(anchorGeometry.width));
        const safeHeight = Math.max(MIN_PILL_DIMENSION, Math.round(anchorGeometry.height));
        const prev = this._lastMenuAnchorBounds;
        if (!prev || prev.x !== safeX || prev.y !== safeY)
            menuAnchor.set_position(safeX, safeY);
        if (!prev || prev.width !== safeWidth || prev.height !== safeHeight)
            menuAnchor.set_size(safeWidth, safeHeight);
        this._lastMenuAnchorBounds = {x: safeX, y: safeY, width: safeWidth, height: safeHeight};
        if (!menuAnchor.visible)
            menuAnchor.visible = true;
    }

    getCompactWidthForEdgeSensor({
        mode = 'compact',
        isMicroCapsule = false,
        inOverview = false,
        hasActiveActivity = false,
        isRecording = false,
    } = {}) {
        const scaleFactor = this.getScaleFactor();
        const cachedCompactWidth = mode === 'compact' && !isMicroCapsule
            ? this._relayoutCache.lastGeometry?.width
            : (this._lastCompactWidthScale === scaleFactor ? this._lastCompactWidth : null);
        return (
            cachedCompactWidth ??
            this.computeTargetGeometry('compact', {
                inOverview,
                isMicroCapsule: false,
                hasActiveActivity,
                isRecording,
                forceFullCompact: true,
            })?.width ??
            Math.round((this._settings.get_int('compact-width') || DEFAULT_COMPACT_WIDTH) * scaleFactor)
        );
    }

    getSlideFullscreenMetrics({isMicroCapsule = false} = {}) {
        const scaleFactor = this.getScaleFactor();
        const topMargin = Math.round(this.getEffectiveTopMargin(isMicroCapsule) * scaleFactor);
        const targetHeight =
            this._relayoutCache.lastGeometry?.height ??
            Math.round(this.getCompactHeight() * scaleFactor);
        return {topMargin, targetHeight};
    }

    isPointerInTopMarginZone({
        pointerX,
        pointerY,
        state = {},
        edgeSegment = null,
        includeEdgeCorridor = false,
    } = {}) {
        const scaleFactor = this.getScaleFactor();
        const geometry = this._relayoutCache.lastGeometry ??
            this.computeTargetGeometry('compact', state);
        const monitorY = this._getPrimaryMonitor?.()?.y ?? 0;
        const marginX = Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_X * scaleFactor);
        const marginY = Math.round(DEFAULT_HOLD_CORRIDOR_MARGIN_Y * scaleFactor);

        if (!includeEdgeCorridor) {
            return isPointerInTopRevealZone(pointerX, pointerY, geometry, monitorY, {
                marginX,
                marginY,
            });
        }

        const corridorHeight = Math.max(
            Math.round(DEFAULT_HOLD_CORRIDOR_MIN_HEIGHT * scaleFactor),
            (edgeSegment?.height ?? 0) + marginY
        );
        return isPointerInTopRevealZone(pointerX, pointerY, geometry, monitorY, {
            segment: edgeSegment,
            marginX,
            marginY,
            corridorHeight,
        });
    }
}
