/**
 * Pure activation state logic, action metadata, udev helpers, and shortcut validation.
 * No platform or UI imports allowed.
 */

import {formatCustomActionLabel} from './customActionLogic.js';

export const HOLD_THRESHOLD_MS = 220;

export const ACTIVATION_MODES = Object.freeze(['hybrid', 'hold', 'toggle']);

export const TWO_FINGER_ACTIONS = Object.freeze(['none', 'media-seek', 'close']);

export const UDEV_RULE_PATH = '/etc/udev/rules.d/70-nomon-touchpad.rules';

export const UDEV_GROUP_NAME = 'nomon-touchpad';

export const UDEV_RULE_CONTENT =
    `SUBSYSTEM=="input", KERNEL=="event[0-9]*", ENV{ID_INPUT_TOUCHPAD}=="1", ENV{ID_INPUT_KEYBOARD}!="1", ENV{ID_INPUT_KEY}!="1", ENV{ID_INPUT_TOUCHSCREEN}!="1", GROUP="${UDEV_GROUP_NAME}", MODE="0640"`;

export const UDEV_INSTALL_COMMAND =
    `sudo groupadd -f ${UDEV_GROUP_NAME} && sudo usermod -aG ${UDEV_GROUP_NAME} "$USER" && printf '%s\\n' '${UDEV_RULE_CONTENT}' | sudo tee '${UDEV_RULE_PATH}' >/dev/null && sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=input`;

export const UDEV_REMOVE_COMMAND =
    `sudo rm -f ${UDEV_RULE_PATH} && sudo gpasswd -d "$USER" ${UDEV_GROUP_NAME} 2>/dev/null; sudo groupdel ${UDEV_GROUP_NAME} 2>/dev/null; sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=input`;

export const EDGE_ACTION_SPECS = Object.freeze([
    Object.freeze({
        id: 'none',
        label: 'Disabled',
        shortLabel: 'Off',
        iconName: 'action-unavailable-symbolic',
        kind: 'none',
    }),
    Object.freeze({
        id: 'volume',
        label: 'Volume',
        shortLabel: 'Vol',
        iconName: 'audio-volume-high-symbolic',
        kind: 'continuous',
    }),
    Object.freeze({
        id: 'brightness',
        label: 'Brightness',
        shortLabel: 'Bright',
        iconName: 'display-brightness-symbolic',
        kind: 'continuous',
    }),
    Object.freeze({
        id: 'mic-volume',
        label: 'Microphone Volume',
        shortLabel: 'Mic',
        iconName: 'audio-input-microphone-symbolic',
        kind: 'continuous',
    }),
    Object.freeze({
        id: 'workspace',
        label: 'Workspace Switch',
        shortLabel: 'Space',
        iconName: 'view-paged-symbolic',
        kind: 'stepped',
    }),
    Object.freeze({
        id: 'media-track',
        label: 'Media Track',
        shortLabel: 'Track',
        iconName: 'media-skip-forward-symbolic',
        kind: 'stepped',
    }),
    Object.freeze({
        id: 'media-seek',
        label: 'Media Seek',
        shortLabel: 'Seek',
        iconName: 'media-seek-forward-symbolic',
        kind: 'continuous',
    }),
    Object.freeze({
        id: 'browser-tab',
        label: 'Browser Tabs',
        shortLabel: 'Tabs',
        iconName: 'tab-new-symbolic',
        kind: 'stepped',
    }),
]);

export const GRID_ACTION_SPECS = Object.freeze([
    Object.freeze({
        id: 'none',
        label: 'Disabled',
        shortLabel: 'Off',
        iconName: 'action-unavailable-symbolic',
    }),
    Object.freeze({
        id: 'mic-mute',
        label: 'Microphone Mute',
        shortLabel: 'Mic',
        iconName: 'microphone-sensitivity-muted-symbolic',
    }),
    Object.freeze({
        id: 'volume-mute',
        label: 'Volume Mute',
        shortLabel: 'Mute',
        iconName: 'audio-volume-muted-symbolic',
    }),
    Object.freeze({
        id: 'media-play-pause',
        label: 'Play / Pause',
        shortLabel: 'Play',
        iconName: 'media-playback-start-symbolic',
    }),
    Object.freeze({
        id: 'media-next',
        label: 'Next Track',
        shortLabel: 'Next',
        iconName: 'media-skip-forward-symbolic',
    }),
    Object.freeze({
        id: 'media-prev',
        label: 'Previous Track',
        shortLabel: 'Prev',
        iconName: 'media-skip-backward-symbolic',
    }),
    Object.freeze({
        id: 'screenshot',
        label: 'Screenshot',
        shortLabel: 'Shot',
        iconName: 'camera-photo-symbolic',
    }),
    Object.freeze({
        id: 'night-light',
        label: 'Night Light',
        shortLabel: 'Night',
        iconName: 'night-light-symbolic',
    }),
    Object.freeze({
        id: 'dnd-toggle',
        label: 'Do Not Disturb',
        shortLabel: 'DND',
        iconName: 'notifications-disabled-symbolic',
    }),
    Object.freeze({
        id: 'dark-style',
        label: 'Dark Style',
        shortLabel: 'Dark',
        iconName: 'weather-clear-night-symbolic',
    }),
    Object.freeze({
        id: 'overview',
        label: 'Overview',
        shortLabel: 'View',
        iconName: 'view-app-grid-symbolic',
    }),
    Object.freeze({
        id: 'lock-screen',
        label: 'Lock Screen',
        shortLabel: 'Lock',
        iconName: 'system-lock-screen-symbolic',
    }),
    Object.freeze({
        id: 'window-maximize',
        label: 'Maximize Window',
        shortLabel: 'Max',
        iconName: 'window-maximize-symbolic',
    }),
    Object.freeze({
        id: 'window-fullscreen',
        label: 'Fullscreen Window',
        shortLabel: 'Full',
        iconName: 'view-fullscreen-symbolic',
    }),
    Object.freeze({
        id: 'window-minimize',
        label: 'Minimize Window',
        shortLabel: 'Min',
        iconName: 'window-minimize-symbolic',
    }),
    Object.freeze({
        id: 'window-above',
        label: 'Always on Top',
        shortLabel: 'Top',
        iconName: 'view-pin-symbolic',
    }),
    Object.freeze({
        id: 'window-close',
        label: 'Close Window',
        shortLabel: 'Close',
        iconName: 'window-close-symbolic',
    }),
    Object.freeze({
        id: 'inset-tile-left',
        label: 'Inset: Tile Left',
        shortLabel: 'Left',
        iconName: 'view-dual-symbolic',
    }),
    Object.freeze({
        id: 'inset-tile-right',
        label: 'Inset: Tile Right',
        shortLabel: 'Right',
        iconName: 'view-dual-symbolic',
    }),
    Object.freeze({
        id: 'inset-tile-fill',
        label: 'Inset: Fill Window',
        shortLabel: 'Fill',
        iconName: 'view-fullscreen-symbolic',
    }),
    Object.freeze({
        id: 'inset-toggle',
        label: 'Inset: Toggle Framing',
        shortLabel: 'Inset',
        iconName: 'focus-windows-symbolic',
    }),
    Object.freeze({
        id: 'inset-auto-tile',
        label: 'Inset: Auto-Tile',
        shortLabel: 'AutoTile',
        iconName: 'view-grid-symbolic',
    }),
    Object.freeze({
        id: 'focus-toggle',
        label: 'Focus: Start / Pause',
        shortLabel: 'Focus',
        iconName: 'alarm-symbolic',
    }),
    Object.freeze({
        id: 'focus-skip',
        label: 'Focus: Skip Phase',
        shortLabel: 'Skip',
        iconName: 'media-skip-forward-symbolic',
    }),
    Object.freeze({
        id: 'clip-toggle',
        label: 'Clip: Clipboard History',
        shortLabel: 'Clip',
        iconName: 'edit-paste-symbolic',
    }),
    Object.freeze({
        id: 'island-toggle',
        label: 'Island: Toggle Panel',
        shortLabel: 'Island',
        iconName: 'view-more-horizontal-symbolic',
    }),
]);

const EDGE_SPEC_BY_ID = new Map(EDGE_ACTION_SPECS.map(spec => [spec.id, spec]));
const GRID_SPEC_BY_ID = new Map(GRID_ACTION_SPECS.map(spec => [spec.id, spec]));

const MODIFIER_CANONICAL_MAP = new Map([
    ['super', '<Super>'],
    ['mod4', '<Super>'],
    ['meta', '<Super>'],
    ['primary', '<Primary>'],
    ['ctrl', '<Primary>'],
    ['control', '<Primary>'],
    ['alt', '<Alt>'],
    ['mod1', '<Alt>'],
    ['shift', '<Shift>'],
    ['hyper', '<Hyper>'],
]);

const MODIFIER_ORDER = Object.freeze([
    '<Super>',
    '<Primary>',
    '<Alt>',
    '<Shift>',
    '<Hyper>',
]);

const STANDALONE_KEYS = new Map([
    ['pause', 'Pause'],
    ['menu', 'Menu'],
    ['scroll_lock', 'Scroll_Lock'],
    ['home', 'Home'],
    ['end', 'End'],
    ['insert', 'Insert'],
]);

for (let n = 1; n <= 24; n++) {
    const key = `F${n}`;
    STANDALONE_KEYS.set(key.toLowerCase(), key);
}

const CHORD_EXTRA_KEYS = new Map([
    ['space', 'space'],
    ['return', 'Return'],
    ['tab', 'Tab'],
    ['backspace', 'BackSpace'],
    ['escape', 'Escape'],
    ['delete', 'Delete'],
    ['page_up', 'Page_Up'],
    ['page_down', 'Page_Down'],
    ['left', 'Left'],
    ['right', 'Right'],
    ['up', 'Up'],
    ['down', 'Down'],
    ['grave', 'grave'],
    ['minus', 'minus'],
    ['equal', 'equal'],
    ['bracketleft', 'bracketleft'],
    ['bracketright', 'bracketright'],
    ['backslash', 'backslash'],
    ['semicolon', 'semicolon'],
    ['apostrophe', 'apostrophe'],
    ['comma', 'comma'],
    ['period', 'period'],
    ['slash', 'slash'],
]);

/**
 * Resolve edge action metadata by ID.
 * @param {string} actionId
 * @returns {{id: string, label: string, shortLabel: string, iconName: string, kind: string}}
 */
export function getEdgeActionSpec(actionId) {
    return EDGE_SPEC_BY_ID.get(actionId) ?? EDGE_ACTION_SPECS[0];
}

/**
 * Resolve grid action metadata by ID, including `app:<desktop-id>`,
 * `key:<chord>`, and `cmd:<command>` custom actions.
 * @param {string} actionId
 * @returns {{id: string, label: string, shortLabel: string, iconName: string}}
 */
export function getGridActionSpec(actionId) {
    if (typeof actionId === 'string' && actionId.startsWith('app:')) {
        const desktopId = actionId.slice(4).trim();
        const baseName = desktopId.replace(/\.desktop$/i, '') || 'App';
        const segments = baseName.split('.');
        const tail = segments[segments.length - 1] || baseName;
        const shortLabel = tail.length > 8 ? tail.slice(0, 8) : tail;
        return {
            id: actionId,
            label: baseName,
            shortLabel,
            iconName: 'application-x-executable-symbolic',
        };
    }

    if (typeof actionId === 'string' && actionId.startsWith('key:')) {
        const {label, shortLabel} = formatCustomActionLabel(actionId);
        return {
            id: actionId,
            label: label || 'Shortcut',
            shortLabel: shortLabel || 'Key',
            iconName: 'input-keyboard-symbolic',
        };
    }

    if (typeof actionId === 'string' && actionId.startsWith('cmd:')) {
        const {label, shortLabel} = formatCustomActionLabel(actionId);
        return {
            id: actionId,
            label: label || 'Command',
            shortLabel: shortLabel || 'Cmd',
            iconName: 'utilities-terminal-symbolic',
        };
    }

    return GRID_SPEC_BY_ID.get(actionId) ?? GRID_ACTION_SPECS[0];
}

/**
 * Validate and normalize a trigger shortcut accelerator.
 * Accepts `<Modifier>key` chords and standalone function/special keys.
 *
 * @param {string} accel
 * @param {{parseAccelerator?: ((value: string) => unknown) | null}} [options]
 * @returns {{valid: boolean, normalized: string, reason: string}}
 */
export function validateTouchpadAccelerator(accel, {parseAccelerator = null} = {}) {
    if (typeof accel !== 'string' || accel.length === 0)
        return {valid: false, normalized: '', reason: 'Shortcut cannot be empty.'};

    if (/[\x00-\x1f\x7f]/.test(accel))
        return {valid: false, normalized: '', reason: 'Shortcut contains control characters.'};

    if (/\s/.test(accel))
        return {valid: false, normalized: '', reason: 'Shortcut cannot contain spaces.'};

    const modifiers = new Set();
    let rest = accel;

    while (rest.startsWith('<')) {
        const closeIndex = rest.indexOf('>');
        if (closeIndex <= 1)
            return {valid: false, normalized: '', reason: 'Malformed modifier syntax.'};

        const rawMod = rest.slice(1, closeIndex).toLowerCase();
        const canonicalMod = MODIFIER_CANONICAL_MAP.get(rawMod);
        if (!canonicalMod)
            return {valid: false, normalized: '', reason: `Unknown modifier: ${rest.slice(1, closeIndex)}.`};

        if (modifiers.has(canonicalMod))
            return {valid: false, normalized: '', reason: `Duplicate modifier: ${canonicalMod}.`};

        modifiers.add(canonicalMod);
        rest = rest.slice(closeIndex + 1);
    }

    if (rest.length === 0 || rest.includes('<') || rest.includes('>'))
        return {valid: false, normalized: '', reason: 'Shortcut must end with a valid key name.'};

    const lowerKey = rest.toLowerCase();
    const standaloneKey = STANDALONE_KEYS.get(lowerKey);
    let canonicalKey = null;

    if (standaloneKey) {
        canonicalKey = standaloneKey;
    } else if (modifiers.size === 0) {
        return {
            valid: false,
            normalized: '',
            reason: 'Use a modifier chord or a standalone function/special key (F1-F24, Pause, Menu, Scroll_Lock, Home, End, Insert).',
        };
    } else if (/^[a-z0-9]$/.test(lowerKey)) {
        canonicalKey = lowerKey;
    } else if (CHORD_EXTRA_KEYS.has(lowerKey)) {
        canonicalKey = CHORD_EXTRA_KEYS.get(lowerKey);
    } else {
        return {valid: false, normalized: '', reason: `Unsupported key name: ${rest}.`};
    }

    const orderedMods = MODIFIER_ORDER.filter(mod => modifiers.has(mod)).join('');
    const normalized = `${orderedMods}${canonicalKey}`;

    if (typeof parseAccelerator === 'function') {
        try {
            const parsed = parseAccelerator(normalized);
            const invalid =
                parsed === false ||
                parsed === null ||
                parsed === undefined ||
                (Array.isArray(parsed) && parsed.length > 0 && parsed[0] === false);
            if (invalid)
                return {valid: false, normalized: '', reason: 'Shortcut could not be parsed by the desktop toolkit.'};
        } catch (_err) {
            return {valid: false, normalized: '', reason: 'Shortcut parser rejected this key combination.'};
        }
    }

    return {valid: true, normalized, reason: ''};
}

/**
 * Pure state machine managing hybrid tap-or-hold, hold-only, and toggle activation modes.
 */
export class ActivationController {
    /**
     * @param {{mode?: string, holdThresholdMs?: number}} [options]
     */
    constructor({mode = 'hybrid', holdThresholdMs = HOLD_THRESHOLD_MS} = {}) {
        this._mode = ACTIVATION_MODES.includes(mode) ? mode : 'hybrid';
        this._holdThresholdMs = Number.isFinite(holdThresholdMs) && holdThresholdMs >= 0
            ? holdThresholdMs
            : HOLD_THRESHOLD_MS;
        this._isOpen = false;
        this._latchedToggle = false;
        this._interacted = false;
        this._pressTimeMs = 0;
    }

    /**
     * @param {string} mode
     */
    setMode(mode) {
        this._mode = ACTIVATION_MODES.includes(mode) ? mode : 'hybrid';
    }

    /**
     * @returns {{isOpen: boolean, latchedToggle: boolean, interacted: boolean, pressTimeMs: number}}
     */
    get state() {
        return {
            isOpen: this._isOpen,
            latchedToggle: this._latchedToggle,
            interacted: this._interacted,
            pressTimeMs: this._pressTimeMs,
        };
    }

    /**
     * Handle trigger shortcut press.
     * @param {number} nowMs
     * @returns {{shouldOpen: boolean, shouldClose: boolean}}
     */
    onTriggerPress(nowMs) {
        if (!this._isOpen) {
            this._isOpen = true;
            this._latchedToggle = false;
            this._interacted = false;
            this._pressTimeMs = Number.isFinite(nowMs) ? nowMs : 0;
            return {shouldOpen: true, shouldClose: false};
        }

        if (this._latchedToggle) {
            this.reset();
            return {shouldOpen: false, shouldClose: true};
        }

        return {shouldOpen: false, shouldClose: false};
    }

    /**
     * Mark that the user performed a meaningful touchpad interaction while open.
     */
    onTouchInteraction() {
        if (this._isOpen)
            this._interacted = true;
    }

    /**
     * Handle trigger shortcut release.
     * @param {number} nowMs
     * @returns {{shouldClose: boolean}}
     */
    onTriggerRelease(nowMs) {
        if (!this._isOpen || this._latchedToggle)
            return {shouldClose: false};

        if (this._mode === 'hold') {
            this.reset();
            return {shouldClose: true};
        }

        if (this._mode === 'toggle') {
            this._latchedToggle = true;
            return {shouldClose: false};
        }

        const elapsed = (Number.isFinite(nowMs) ? nowMs : 0) - this._pressTimeMs;
        if (this._interacted || elapsed >= this._holdThresholdMs) {
            this.reset();
            return {shouldClose: true};
        }

        this._latchedToggle = true;
        return {shouldClose: false};
    }

    /**
     * Force-close and clear activation state.
     */
    forceClose() {
        this.reset();
    }

    /**
     * Reset all internal flags to the closed state.
     */
    reset() {
        this._isOpen = false;
        this._latchedToggle = false;
        this._interacted = false;
        this._pressTimeMs = 0;
    }
}
