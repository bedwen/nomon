/**
 * extensions/island/logic/osdDropletLogic.js
 *
 * Pure, GI/Clutter-free classification, normalization, visibility policy,
 * and geometry calculation for Nomon Island's slim liquid-droplet OSD chin.
 */

const VOLUME_ICON_PREFIX = 'audio-volume-';
const BRIGHTNESS_ICON_PREFIX = 'display-brightness';
const KEYBOARD_BRIGHTNESS_ICON_PREFIX = 'keyboard-brightness';
const MIC_ICON_PREFIX = 'microphone-sensitivity-';
const TOUCHPAD_ICON_PREFIXES = ['touchpad-disabled', 'touchpad-enabled', 'input-touchpad'];
const AIRPLANE_ICON_PREFIX = 'airplane-mode';
const ROTATION_ICON_PREFIXES = ['rotation-locked', 'rotation-allowed'];
const KEYBOARD_LAYOUT_ICON_PREFIX = 'input-keyboard';

const BASE_BODY_WIDTH = 128;
const BASE_FILLET_WIDTH = 14;
const BASE_HEIGHT = 24;

export const OSD_DISPLAY_MODES = Object.freeze({
    BAR: 'bar',
    STATUS: 'status',
});

export const OSD_DROPLET_PHASES = Object.freeze({
    HIDDEN: 'hidden',
    OPENING: 'opening',
    OPEN: 'open',
    HIDING: 'hiding',
});

export const OSD_DROPLET_CLOSED_STATE = Object.freeze({
    opacity: 0,
    scaleY: 0.25,
    translationY: -4,
});

export const OSD_DROPLET_OPEN_STATE = Object.freeze({
    opacity: 255,
    scaleY: 1.0,
    translationY: 0,
});

export const MAX_OSD_LABEL_LENGTH = 16;

const BAR_KINDS = new Set(['volume', 'brightness', 'keyboard-brightness']);

const DEFAULT_ICONS = Object.freeze({
    'volume': 'audio-volume-medium-symbolic',
    'brightness': 'display-brightness-symbolic',
    'keyboard-brightness': 'keyboard-brightness-symbolic',
    'mic-mute': 'microphone-sensitivity-high-symbolic',
    'touchpad': 'input-touchpad-symbolic',
    'airplane-mode': 'airplane-mode-symbolic',
    'rotation-lock': 'rotation-allowed-symbolic',
    'keyboard-layout': 'input-keyboard-symbolic',
});

function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.max(min, Math.min(max, value));
}

function startsWithAny(value, prefixes) {
    return prefixes.some(prefix => value.startsWith(prefix));
}

/**
 * Normalizes and truncates an OSD text label for concise display inside the
 * slim liquid-droplet chin without overflowing.
 *
 * @param {string|null|undefined} label
 * @param {number} [maxLength=MAX_OSD_LABEL_LENGTH]
 * @returns {string}
 */
export function normalizeOsdLabel(label, maxLength = MAX_OSD_LABEL_LENGTH) {
    if (typeof label !== 'string')
        return '';

    const collapsed = label.replace(/\s+/g, ' ').trim();
    if (!collapsed)
        return '';

    const safeMax = Number.isFinite(maxLength) && maxLength > 1
        ? Math.floor(maxLength)
        : MAX_OSD_LABEL_LENGTH;

    if (collapsed.length <= safeMax)
        return collapsed;

    const sliced = collapsed.slice(0, safeMax - 1).trimEnd();
    return `${sliced}…`;
}

/**
 * Classifies a GNOME Shell OSD icon/label pair into a supported droplet OSD
 * descriptor with its display mode (`bar` or `status`).
 * Returns null for unrecognized or unsupported OSDs so they pass straight
 * through to GNOME Shell's native OsdWindowManager.
 *
 * @param {string|null|undefined} iconName
 * @param {string|null|undefined} [label=null]
 * @param {object} [options]
 * @param {boolean} [options.hasLevel=false]
 * @returns {{kind: string, displayMode: 'bar'|'status', iconName: string}|null}
 */
export function classifyOsdIcon(iconName, label = null, {hasLevel = false} = {}) {
    const normalized = typeof iconName === 'string' ? iconName.trim() : '';
    const normalizedLabel = normalizeOsdLabel(label);

    if (normalized) {
        if (normalized.startsWith(VOLUME_ICON_PREFIX))
            return {kind: 'volume', displayMode: OSD_DISPLAY_MODES.BAR, iconName: normalized};

        if (normalized.startsWith(BRIGHTNESS_ICON_PREFIX))
            return {kind: 'brightness', displayMode: OSD_DISPLAY_MODES.BAR, iconName: normalized};

        if (normalized.startsWith(KEYBOARD_BRIGHTNESS_ICON_PREFIX))
            return {kind: 'keyboard-brightness', displayMode: OSD_DISPLAY_MODES.BAR, iconName: normalized};

        if (normalized.startsWith(MIC_ICON_PREFIX))
            return {kind: 'mic-mute', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: normalized};

        if (startsWithAny(normalized, TOUCHPAD_ICON_PREFIXES))
            return {kind: 'touchpad', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: normalized};

        if (normalized.startsWith(AIRPLANE_ICON_PREFIX))
            return {kind: 'airplane-mode', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: normalized};

        if (startsWithAny(normalized, ROTATION_ICON_PREFIXES))
            return {kind: 'rotation-lock', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: normalized};

        if (normalized.startsWith(KEYBOARD_LAYOUT_ICON_PREFIX) && normalizedLabel)
            return {kind: 'keyboard-layout', displayMode: OSD_DISPLAY_MODES.STATUS, iconName: normalized};

        return null;
    }

    if (normalizedLabel && !hasLevel) {
        return {
            kind: 'keyboard-layout',
            displayMode: OSD_DISPLAY_MODES.STATUS,
            iconName: DEFAULT_ICONS['keyboard-layout'],
        };
    }

    return null;
}

function resolveStatusDetails(kind, iconName, normalizedLabel) {
    const lowerIcon = String(iconName || '').toLowerCase();
    const labelIndicatesOff = /\b(off|disabled|muted)\b/i.test(normalizedLabel);

    switch (kind) {
    case 'mic-mute': {
        const muted = lowerIcon.includes('muted');
        return {
            label: normalizedLabel || (muted ? 'Mic Muted' : 'Mic On'),
            muted,
        };
    }
    case 'touchpad': {
        const disabled = lowerIcon.includes('disabled') || labelIndicatesOff;
        return {
            label: normalizedLabel || (disabled ? 'Touchpad Off' : 'Touchpad On'),
            muted: disabled,
        };
    }
    case 'airplane-mode': {
        const disabled = lowerIcon.includes('disabled') || labelIndicatesOff;
        return {
            label: normalizedLabel || (disabled ? 'Airplane Off' : 'Airplane On'),
            muted: disabled,
        };
    }
    case 'rotation-lock': {
        const locked = lowerIcon.includes('locked');
        return {
            label: normalizedLabel || (locked ? 'Rotation Lock' : 'Auto Rotate'),
            muted: false,
        };
    }
    case 'keyboard-layout':
    default:
        return {
            label: normalizedLabel || 'Layout',
            muted: false,
        };
    }
}

/**
 * Normalizes raw GNOME OsdWindowManager parameters into a clean droplet payload
 * supporting both level-bar indicators and concise status-label indicators.
 *
 * @param {object} params
 * @param {string} [params.kind='volume']
 * @param {'bar'|'status'} [params.displayMode]
 * @param {string} [params.iconName]
 * @param {string|null|undefined} [params.label]
 * @param {number|null|undefined} [params.level]
 * @param {number|null|undefined} [params.maxLevel=1]
 * @returns {{kind: string, displayMode: 'bar'|'status', iconName: string, label: string, level: number, percentage: number, muted: boolean}}
 */
export function normalizeOsdPayload({
    kind = 'volume',
    displayMode = null,
    iconName,
    label = null,
    level = 0,
    maxLevel = 1,
} = {}) {
    const safeKind = Object.prototype.hasOwnProperty.call(DEFAULT_ICONS, kind) ? kind : 'volume';
    const resolvedMode = displayMode === OSD_DISPLAY_MODES.BAR || displayMode === OSD_DISPLAY_MODES.STATUS
        ? displayMode
        : (BAR_KINDS.has(safeKind) ? OSD_DISPLAY_MODES.BAR : OSD_DISPLAY_MODES.STATUS);
    const safeIconName = typeof iconName === 'string' && iconName.trim()
        ? iconName.trim()
        : DEFAULT_ICONS[safeKind];

    if (resolvedMode === OSD_DISPLAY_MODES.STATUS) {
        const normalizedLabel = normalizeOsdLabel(label);
        const status = resolveStatusDetails(safeKind, safeIconName, normalizedLabel);
        return {
            kind: safeKind,
            displayMode: OSD_DISPLAY_MODES.STATUS,
            iconName: safeIconName,
            label: status.label,
            level: 0,
            percentage: 0,
            muted: status.muted,
        };
    }

    const safeMax = Number.isFinite(maxLevel) && maxLevel > 0 ? maxLevel : 1;
    const rawLevel = Number.isFinite(level) ? level : 0;
    const ratio = clamp(rawLevel / safeMax, 0, 1);
    const percentage = Math.round(ratio * 100);
    const lowerIcon = safeIconName.toLowerCase();
    const muted = (safeKind === 'volume' && (lowerIcon.includes('muted') || percentage === 0)) ||
        (safeKind === 'keyboard-brightness' && (lowerIcon.includes('off') || percentage === 0));

    return {
        kind: safeKind,
        displayMode: OSD_DISPLAY_MODES.BAR,
        iconName: safeIconName,
        label: '',
        level: muted ? 0 : ratio,
        percentage: muted ? 0 : percentage,
        muted,
    };
}

/**
 * Computes pure UI widget visibility and bar animation intent for a droplet
 * update, ensuring clean bar <-> status transitions with zero stale widgets.
 *
 * @param {object} payload
 * @param {object} [previous]
 * @param {boolean} [previous.wasVisible=false]
 * @param {'bar'|'status'|null} [previous.previousMode=null]
 * @param {boolean} [previous.animationsEnabled=true]
 * @returns {{displayMode: 'bar'|'status', showBar: boolean, showStatus: boolean, animateBar: boolean, targetScaleX: number, pctText: string, statusText: string, iconName: string, muted: boolean}}
 */
export function resolveDropletDisplayState(payload = {}, {
    wasVisible = false,
    previousMode = null,
    animationsEnabled = true,
} = {}) {
    const isStatus = payload.displayMode === OSD_DISPLAY_MODES.STATUS;
    const displayMode = isStatus ? OSD_DISPLAY_MODES.STATUS : OSD_DISPLAY_MODES.BAR;
    const targetScaleX = isStatus
        ? 0
        : clamp(Number.isFinite(payload.level) ? payload.level : 0, 0, 1);
    const percentage = isStatus
        ? 0
        : Math.round(clamp(Number.isFinite(payload.percentage) ? payload.percentage : 0, 0, 100));

    return {
        displayMode,
        showBar: !isStatus,
        showStatus: isStatus,
        animateBar: !isStatus && wasVisible && previousMode === OSD_DISPLAY_MODES.BAR && Boolean(animationsEnabled),
        targetScaleX,
        pctText: `${percentage}%`,
        statusText: isStatus ? normalizeOsdLabel(payload.label) : '',
        iconName: typeof payload.iconName === 'string' && payload.iconName.trim()
            ? payload.iconName.trim()
            : DEFAULT_ICONS.volume,
        muted: Boolean(payload.muted),
    };
}

/**
 * Plans the container transition action for OsdDropletView.show() based on the
 * current lifecycle phase and animation preference.
 *
 * - From `hidden`: prepare initial closed/open transform and opacity and
 *   invalidate the Cairo surface before revealing the container.
 * - From `hiding`: cancel the in-progress hide transition without resetting to
 *   the closed state, then smoothly ease to open from current interpolated values.
 * - From `opening` / `open`: keep the ongoing entrance or open state intact
 *   without calling remove_all_transitions() or snapping mid-entrance (unless
 *   animations were disabled while opening).
 *
 * @param {object} [params]
 * @param {'hidden'|'opening'|'open'|'hiding'} [params.phase='hidden']
 * @param {boolean} [params.animationsEnabled=true]
 * @returns {{
 *   cancelTransitions: boolean,
 *   resetToClosedBeforeShow: boolean,
 *   snapToOpen: boolean,
 *   invalidateCanvasBeforeShow: boolean,
 *   startShowAnimation: boolean,
 *   nextPhase: 'opening'|'open',
 * }}
 */
export function resolveDropletShowTransition({
    phase = OSD_DROPLET_PHASES.HIDDEN,
    animationsEnabled = true,
} = {}) {
    const animate = Boolean(animationsEnabled);

    if (phase === OSD_DROPLET_PHASES.OPENING) {
        if (animate) {
            return {
                cancelTransitions: false,
                resetToClosedBeforeShow: false,
                snapToOpen: false,
                invalidateCanvasBeforeShow: false,
                startShowAnimation: false,
                nextPhase: OSD_DROPLET_PHASES.OPENING,
            };
        }

        return {
            cancelTransitions: true,
            resetToClosedBeforeShow: false,
            snapToOpen: true,
            invalidateCanvasBeforeShow: false,
            startShowAnimation: false,
            nextPhase: OSD_DROPLET_PHASES.OPEN,
        };
    }

    if (phase === OSD_DROPLET_PHASES.OPEN) {
        return {
            cancelTransitions: false,
            resetToClosedBeforeShow: false,
            snapToOpen: false,
            invalidateCanvasBeforeShow: false,
            startShowAnimation: false,
            nextPhase: OSD_DROPLET_PHASES.OPEN,
        };
    }

    if (phase === OSD_DROPLET_PHASES.HIDING) {
        return {
            cancelTransitions: true,
            resetToClosedBeforeShow: false,
            snapToOpen: !animate,
            invalidateCanvasBeforeShow: false,
            startShowAnimation: animate,
            nextPhase: animate ? OSD_DROPLET_PHASES.OPENING : OSD_DROPLET_PHASES.OPEN,
        };
    }

    return {
        cancelTransitions: true,
        resetToClosedBeforeShow: animate,
        snapToOpen: !animate,
        invalidateCanvasBeforeShow: true,
        startShowAnimation: animate,
        nextPhase: animate ? OSD_DROPLET_PHASES.OPENING : OSD_DROPLET_PHASES.OPEN,
    };
}

/**
 * Determines whether Nomon Island should intercept a volume/brightness OSD
 * and whether to display the liquid droplet chin.
 *
 * - When hidden in fullscreen (or pill invisible): do not intercept so GNOME's
 *   native OSD still gives feedback during fullscreen playback.
 * - When expanded: suppress GNOME's redundant OSD because the expanded card
 *   already displays live inline controls, without stacking a droplet below it.
 * - When compact or micro-capsule: intercept and show the slim liquid droplet.
 *
 * @param {object} state
 * @param {boolean} [state.visible=true]
 * @param {string} [state.mode='compact']
 * @param {boolean} [state.hiddenForFullscreen=false]
 * @returns {{intercept: boolean, showDroplet: boolean}}
 */
export function resolveOsdAction({
    visible = true,
    mode = 'compact',
    hiddenForFullscreen = false,
} = {}) {
    if (!visible || hiddenForFullscreen)
        return {intercept: false, showDroplet: false};

    if (mode === 'expanded')
        return {intercept: true, showDroplet: false};

    return {intercept: true, showDroplet: true};
}

/**
 * Computes the pixel-aligned position, body width, shoulder fillet width, and
 * fusion mode of the slim droplet chin anchored beneath the Island pill.
 *
 * @param {object} params
 * @param {{x: number, y: number, width: number, height: number}|null} params.anchorRect
 * @param {number} [params.scaleFactor=1]
 * @returns {{x: number, y: number, totalWidth: number, bodyWidth: number, filletWidth: number, height: number, fused: boolean}|null}
 */
export function computeDropletGeometry({anchorRect, scaleFactor = 1} = {}) {
    if (!anchorRect || !Number.isFinite(anchorRect.x) || !Number.isFinite(anchorRect.y) ||
        !Number.isFinite(anchorRect.width) || !Number.isFinite(anchorRect.height) ||
        anchorRect.width <= 0 || anchorRect.height <= 0)
        return null;

    const sf = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const height = Math.round(BASE_HEIGHT * sf);
    const bodyWidth = Math.round(BASE_BODY_WIDTH * sf);
    const maxFillet = Math.round(BASE_FILLET_WIDTH * sf);
    const minPillWidthForFusion = bodyWidth + Math.round(12 * sf);
    const fused = anchorRect.width >= minPillWidthForFusion;

    const availableShoulder = fused
        ? Math.max(0, Math.floor((anchorRect.width - bodyWidth) / 2) - Math.round(4 * sf))
        : 0;
    const filletWidth = fused ? Math.min(maxFillet, Math.max(Math.round(6 * sf), availableShoulder)) : 0;
    const totalWidth = bodyWidth + filletWidth * 2;
    const x = Math.round(anchorRect.x + (anchorRect.width - totalWidth) / 2);
    const y = fused
        ? Math.round(anchorRect.y + anchorRect.height - 1)
        : Math.round(anchorRect.y + anchorRect.height + Math.round(5 * sf));

    return {
        x,
        y,
        totalWidth,
        bodyWidth,
        filletWidth,
        height,
        fused,
    };
}
