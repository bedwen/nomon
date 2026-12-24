/**
 * extensions/touchpad/services/actionExecutorService.js
 *
 * Executes continuous sliders, stepped controls, system toggles, window
 * actions, MPRIS2 media commands, and application launches for Nomon Touchpad
 * using strictly non-blocking GNOME Shell, GSettings, and D-Bus APIs.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {dbusCall} from '../lib/shared/async.js';

const NOTIFICATIONS_SCHEMA = 'org.gnome.desktop.notifications';
const SHOW_BANNERS_KEY = 'show-banners';

const COLOR_PLUGINS_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
const NIGHT_LIGHT_KEY = 'night-light-enabled';

const DESKTOP_INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const COLOR_SCHEME_KEY = 'color-scheme';

const SUPPRESS_OSD_KEY = 'suppress-system-osd';

const DBUS_BUS_NAME = 'org.freedesktop.DBus';
const DBUS_OBJECT_PATH = '/org/freedesktop/DBus';
const DBUS_INTERFACE = 'org.freedesktop.DBus';
const DBUS_PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_PLAYER_INTERFACE = 'org.mpris.MediaPlayer2.Player';
const MPRIS_TIMEOUT_MS = 1500;

const BRIGHTNESS_THROTTLE_MS = 24;
const BRIGHTNESS_PENDING_STALE_US = 200_000;

/**
 * Clamp a number into [min, max].
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Format a normalized [0..1] level as a whole percentage string.
 * @param {number} level
 * @returns {string}
 */
function formatPercent(level) {
    return `${Math.round(clamp(level, 0, 1) * 100)}%`;
}

export class ActionExecutorService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings|null} settings
     * @param {object} [options]
     * @param {(() => void)|null} [options.onRequestCloseModal=null]
     */
    constructor(tracker, settings, {onRequestCloseModal = null} = {}) {
        this._tracker = tracker;
        this._settings = settings ?? null;
        this._onRequestCloseModal = onRequestCloseModal ?? null;
        this._settingsCache = new Map();
        this._pendingBrightness = null;
        this._pendingBrightnessAtUs = 0;
        this._disposed = false;

        this._flushBrightnessThrottled = this._tracker.throttle(
            BRIGHTNESS_THROTTLE_MS,
            () => this._flushBrightness()
        );

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._settingsCache.clear();
            this._pendingBrightness = null;
            this._onRequestCloseModal = null;
            this._settings = null;
        });
    }

    /**
     * Execute a continuous delta action ('volume', 'mic-volume', 'brightness').
     *
     * @param {string} actionId
     * @param {number} delta Signed normalized delta (e.g. -0.05..0.05)
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeContinuous(actionId, delta) {
        if (this._disposed || typeof actionId !== 'string' || !Number.isFinite(delta))
            return null;

        switch (actionId) {
        case 'volume':
            return this._adjustMixerStream('sink', delta);
        case 'mic-volume':
            return this._adjustMixerStream('source', delta);
        case 'brightness':
            return this._adjustBrightness(delta);
        default:
            return null;
        }
    }

    /**
     * Execute a stepped action ('workspace', 'media-track').
     *
     * @param {string} actionId
     * @param {number} step -1 or 1
     * @returns {{label: string, valueText: string, level: number, iconName: string}|null}
     */
    executeStep(actionId, step) {
        if (this._disposed || typeof actionId !== 'string' || !Number.isFinite(step) || step === 0)
            return null;

        const dir = step > 0 ? 1 : -1;

        switch (actionId) {
        case 'workspace':
            return this._stepWorkspace(dir);
        case 'media-track': {
            const method = dir > 0 ? 'Next' : 'Previous';
            this._invokeMpris(method);
            return {
                label: 'Media',
                valueText: dir > 0 ? 'Next Track' : 'Previous Track',
                level: dir > 0 ? 1 : 0,
                iconName: dir > 0 ? 'media-skip-forward-symbolic' : 'media-skip-backward-symbolic',
            };
        }
        default:
            return null;
        }
    }

    /**
     * Execute a discrete tile action (toggles, media, modal-yielding Shell
     * actions, window actions, or 'app:<desktop-id>' launches).
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, iconName: string}|null}
     */
    executeTile(actionId) {
        if (this._disposed || typeof actionId !== 'string' || actionId.length === 0 || actionId === 'none')
            return null;

        if (actionId.startsWith('app:'))
            return this._launchApp(actionId.slice(4).trim());

        switch (actionId) {
        case 'mic-mute':
            return this._toggleMute('source');
        case 'volume-mute':
            return this._toggleMute('sink');
        case 'media-play-pause':
            this._invokeMpris('PlayPause');
            return {
                label: 'Media',
                valueText: 'Play / Pause',
                iconName: 'media-playback-start-symbolic',
            };
        case 'media-next':
            this._invokeMpris('Next');
            return {
                label: 'Media',
                valueText: 'Next Track',
                iconName: 'media-skip-forward-symbolic',
            };
        case 'media-prev':
            this._invokeMpris('Previous');
            return {
                label: 'Media',
                valueText: 'Previous Track',
                iconName: 'media-skip-backward-symbolic',
            };
        case 'dnd-toggle':
            return this._toggleDnd();
        case 'night-light':
            return this._toggleNightLight();
        case 'dark-style':
            return this._toggleDarkStyle();
        case 'screenshot':
            this._onRequestCloseModal?.();
            try {
                Main.screenshotUI?.open?.();
            } catch {
                // Screenshot UI unavailable
            }
            return {
                label: 'Screenshot',
                valueText: 'Capture',
                iconName: 'applets-screenshooter-symbolic',
            };
        case 'overview':
            this._onRequestCloseModal?.();
            try {
                Main.overview?.toggle?.();
            } catch {
                // Overview unavailable
            }
            return {
                label: 'Overview',
                valueText: 'Toggle',
                iconName: 'view-app-grid-symbolic',
            };
        case 'lock-screen':
            this._onRequestCloseModal?.();
            try {
                Main.screenShield?.lock?.(true);
            } catch {
                // Screen shield unavailable
            }
            return {
                label: 'Lock Screen',
                valueText: 'Locked',
                iconName: 'system-lock-screen-symbolic',
            };
        case 'window-maximize':
        case 'window-fullscreen':
        case 'window-minimize':
        case 'window-above':
        case 'window-close':
            return this._executeWindowAction(actionId);
        default:
            return null;
        }
    }

    /**
     * Query live display state for any supported action ID for HUD readouts.
     *
     * @param {string} actionId
     * @returns {{label: string, valueText: string, level: number, active: boolean, iconName: string}}
     */
    getActionState(actionId) {
        if (typeof actionId !== 'string' || actionId.length === 0 || actionId === 'none') {
            return {
                label: 'Unassigned',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'action-unavailable-symbolic',
            };
        }

        if (actionId.startsWith('app:')) {
            const desktopId = actionId.slice(4).trim();
            const app = this._lookupApp(desktopId);
            return {
                label: app?.get_name?.() || desktopId || 'Application',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'application-x-executable-symbolic',
            };
        }

        switch (actionId) {
        case 'volume': {
            const state = this._readMixerState('sink');
            return {
                label: 'Volume',
                valueText: state.muted ? 'Muted' : formatPercent(state.level),
                level: state.muted ? 0 : state.level,
                active: !state.muted && state.level > 0,
                iconName: this._volumeIcon(state.level, state.muted),
            };
        }
        case 'volume-mute': {
            const state = this._readMixerState('sink');
            return {
                label: 'Mute Audio',
                valueText: state.muted ? 'Muted' : formatPercent(state.level),
                level: state.muted ? 0 : state.level,
                active: state.muted,
                iconName: this._volumeIcon(state.level, state.muted),
            };
        }
        case 'mic-volume': {
            const state = this._readMixerState('source');
            return {
                label: 'Microphone',
                valueText: state.muted ? 'Muted' : formatPercent(state.level),
                level: state.muted ? 0 : state.level,
                active: !state.muted && state.level > 0,
                iconName: this._micIcon(state.level, state.muted),
            };
        }
        case 'mic-mute': {
            const state = this._readMixerState('source');
            return {
                label: 'Mute Mic',
                valueText: state.muted ? 'Muted' : 'Live',
                level: state.muted ? 0 : state.level,
                active: state.muted,
                iconName: this._micIcon(state.level, state.muted),
            };
        }
        case 'brightness': {
            const level = this._readBrightnessLevel();
            return {
                label: 'Brightness',
                valueText: formatPercent(level),
                level,
                active: level > 0,
                iconName: 'display-brightness-symbolic',
            };
        }
        case 'workspace': {
            const wm = global.workspace_manager;
            const count = wm?.get_n_workspaces?.() ?? wm?.n_workspaces ?? 1;
            const idx = wm?.get_active_workspace_index?.() ?? 0;
            const level = count > 1 ? clamp(idx / (count - 1), 0, 1) : 1;
            return {
                label: 'Workspace',
                valueText: `${idx + 1} / ${count}`,
                level,
                active: false,
                iconName: 'preferences-desktop-workspaces-symbolic',
            };
        }
        case 'media-track':
            return {
                label: 'Media Track',
                valueText: 'Skip',
                level: 0.5,
                active: false,
                iconName: 'media-skip-forward-symbolic',
            };
        case 'media-play-pause':
            return {
                label: 'Play / Pause',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'media-playback-start-symbolic',
            };
        case 'media-next':
            return {
                label: 'Next Track',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'media-skip-forward-symbolic',
            };
        case 'media-prev':
            return {
                label: 'Previous Track',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'media-skip-backward-symbolic',
            };
        case 'dnd-toggle': {
            const dnd = this._readDndEnabled();
            return {
                label: 'Do Not Disturb',
                valueText: dnd ? 'On' : 'Off',
                level: dnd ? 1 : 0,
                active: dnd,
                iconName: dnd ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic',
            };
        }
        case 'night-light': {
            const enabled = this._readNightLightEnabled();
            return {
                label: 'Night Light',
                valueText: enabled ? 'On' : 'Off',
                level: enabled ? 1 : 0,
                active: enabled,
                iconName: 'night-light-symbolic',
            };
        }
        case 'dark-style': {
            const dark = this._readDarkStyleEnabled();
            return {
                label: 'Dark Style',
                valueText: dark ? 'On' : 'Off',
                level: dark ? 1 : 0,
                active: dark,
                iconName: 'dark-mode-symbolic',
            };
        }
        case 'screenshot':
            return {
                label: 'Screenshot',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'applets-screenshooter-symbolic',
            };
        case 'overview': {
            const active = Boolean(Main.overview?.visible);
            return {
                label: 'Overview',
                valueText: active ? 'Open' : '',
                level: active ? 1 : 0,
                active,
                iconName: 'view-app-grid-symbolic',
            };
        }
        case 'lock-screen':
            return {
                label: 'Lock Screen',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'system-lock-screen-symbolic',
            };
        case 'window-maximize': {
            const win = global.display?.focus_window ?? null;
            const active = win ? this._isWindowMaximized(win) : false;
            return {
                label: 'Maximize',
                valueText: active ? 'Maximized' : '',
                level: active ? 1 : 0,
                active,
                iconName: 'window-maximize-symbolic',
            };
        }
        case 'window-fullscreen': {
            const win = global.display?.focus_window ?? null;
            const active = Boolean(win?.is_fullscreen?.());
            return {
                label: 'Fullscreen',
                valueText: active ? 'On' : '',
                level: active ? 1 : 0,
                active,
                iconName: 'view-fullscreen-symbolic',
            };
        }
        case 'window-minimize':
            return {
                label: 'Minimize',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'window-minimize-symbolic',
            };
        case 'window-above': {
            const win = global.display?.focus_window ?? null;
            const active = Boolean(win?.is_above?.());
            return {
                label: 'Always on Top',
                valueText: active ? 'Pinned' : '',
                level: active ? 1 : 0,
                active,
                iconName: 'view-pin-symbolic',
            };
        }
        case 'window-close':
            return {
                label: 'Close Window',
                valueText: '',
                level: 0,
                active: false,
                iconName: 'window-close-symbolic',
            };
        default:
            return {
                label: actionId,
                valueText: '',
                level: 0,
                active: false,
                iconName: 'system-run-symbolic',
            };
        }
    }

    _getExternalSettings(schemaId) {
        if (this._settingsCache.has(schemaId))
            return this._settingsCache.get(schemaId);

        let instance = null;
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(schemaId, true);
            if (schema)
                instance = new Gio.Settings({settings_schema: schema});
        } catch {
            instance = null;
        }

        this._settingsCache.set(schemaId, instance);
        return instance;
    }

    _shouldSuppressSystemOsd() {
        if (!this._settings)
            return false;
        try {
            return Boolean(this._settings.get_boolean(SUPPRESS_OSD_KEY));
        } catch {
            return false;
        }
    }

    _getMixerStream(kind) {
        try {
            const control = Volume.getMixerControl?.() ?? null;
            if (!control)
                return {control: null, stream: null};
            const stream = kind === 'source'
                ? control.get_default_source?.() ?? null
                : control.get_default_sink?.() ?? null;
            return {control, stream};
        } catch {
            return {control: null, stream: null};
        }
    }

    _readMixerState(kind) {
        const {control, stream} = this._getMixerStream(kind);
        if (!control || !stream)
            return {available: false, level: 0, muted: false};

        const maxNorm = Math.max(1, control.get_vol_max_norm?.() ?? 65536);
        const level = clamp((stream.volume ?? 0) / maxNorm, 0, 1);
        const muted = Boolean(stream.is_muted);
        return {available: true, level, muted};
    }

    _adjustMixerStream(kind, delta) {
        const {control, stream} = this._getMixerStream(kind);
        if (!control || !stream)
            return null;

        const maxNorm = Math.max(1, control.get_vol_max_norm?.() ?? 65536);
        const currentLevel = clamp((stream.volume ?? 0) / maxNorm, 0, 1);
        const nextLevel = clamp(currentLevel + delta, 0, 1);
        const nextVolume = Math.round(nextLevel * maxNorm);

        try {
            stream.volume = nextVolume;
            if (delta > 0 && nextVolume > 0 && stream.is_muted)
                stream.change_is_muted(false);
            stream.push_volume();
        } catch {
            return null;
        }

        const muted = Boolean(stream.is_muted) && !(delta > 0 && nextVolume > 0);
        const isMic = kind === 'source';
        return {
            label: isMic ? 'Microphone' : 'Volume',
            valueText: formatPercent(nextLevel),
            level: nextLevel,
            iconName: isMic
                ? this._micIcon(nextLevel, muted)
                : this._volumeIcon(nextLevel, muted),
        };
    }

    _toggleMute(kind) {
        const {stream} = this._getMixerStream(kind);
        if (!stream)
            return null;

        const nextMuted = !Boolean(stream.is_muted);
        try {
            stream.change_is_muted(nextMuted);
        } catch {
            return null;
        }

        const isMic = kind === 'source';
        return {
            label: isMic ? 'Microphone' : 'Volume',
            valueText: nextMuted ? 'Muted' : 'Unmuted',
            iconName: isMic
                ? (nextMuted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic')
                : (nextMuted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic'),
        };
    }

    _volumeIcon(level, muted) {
        if (muted || level <= 0.001)
            return 'audio-volume-muted-symbolic';
        if (level < 0.34)
            return 'audio-volume-low-symbolic';
        if (level < 0.67)
            return 'audio-volume-medium-symbolic';
        return 'audio-volume-high-symbolic';
    }

    _micIcon(level, muted) {
        if (muted || level <= 0.001)
            return 'microphone-sensitivity-muted-symbolic';
        if (level < 0.34)
            return 'microphone-sensitivity-low-symbolic';
        if (level < 0.67)
            return 'microphone-sensitivity-medium-symbolic';
        return 'microphone-sensitivity-high-symbolic';
    }

    _readBrightnessLevel() {
        const nowUs = GLib.get_monotonic_time();
        if (
            this._pendingBrightness !== null &&
            (nowUs - this._pendingBrightnessAtUs) <= BRIGHTNESS_PENDING_STALE_US
        ) {
            return this._pendingBrightness;
        }

        const scale = Main.brightnessManager?.globalScale ?? null;
        if (!scale || typeof scale.value !== 'number')
            return 0;
        return clamp(scale.value, 0, 1);
    }

    _adjustBrightness(delta) {
        const scale = Main.brightnessManager?.globalScale ?? null;
        if (!scale || typeof scale.value !== 'number')
            return null;

        const base = this._readBrightnessLevel();
        const nextLevel = clamp(base + delta, 0, 1);
        this._pendingBrightness = nextLevel;
        this._pendingBrightnessAtUs = GLib.get_monotonic_time();
        this._flushBrightnessThrottled();

        return {
            label: 'Brightness',
            valueText: formatPercent(nextLevel),
            level: nextLevel,
            iconName: 'display-brightness-symbolic',
        };
    }

    _flushBrightness() {
        if (this._disposed || this._pendingBrightness === null)
            return;

        const scale = Main.brightnessManager?.globalScale ?? null;
        if (!scale || typeof scale.value !== 'number')
            return;

        try {
            scale.value = this._pendingBrightness;
            if (this._shouldSuppressSystemOsd())
                Main.osdWindowManager?.hideAll?.();
        } catch {
            // Backlight interface unavailable
        }
    }

    _stepWorkspace(dir) {
        const wm = global.workspace_manager;
        if (!wm)
            return null;

        const count = wm.get_n_workspaces?.() ?? wm.n_workspaces ?? 0;
        if (count <= 0)
            return null;

        const current = wm.get_active_workspace_index?.() ?? 0;
        const target = clamp(current + dir, 0, count - 1);
        try {
            wm.get_workspace_by_index?.(target)?.activate(global.get_current_time());
        } catch {
            return null;
        }

        return {
            label: 'Workspace',
            valueText: `${target + 1} / ${count}`,
            level: count > 1 ? target / (count - 1) : 1,
            iconName: 'preferences-desktop-workspaces-symbolic',
        };
    }

    _readDndEnabled() {
        const s = this._getExternalSettings(NOTIFICATIONS_SCHEMA);
        if (!s)
            return false;
        try {
            return !s.get_boolean(SHOW_BANNERS_KEY);
        } catch {
            return false;
        }
    }

    _toggleDnd() {
        const s = this._getExternalSettings(NOTIFICATIONS_SCHEMA);
        if (!s)
            return null;

        try {
            const currentShowBanners = s.get_boolean(SHOW_BANNERS_KEY);
            s.set_boolean(SHOW_BANNERS_KEY, !currentShowBanners);
            const dndEnabled = currentShowBanners;
            return {
                label: 'Do Not Disturb',
                valueText: dndEnabled ? 'On' : 'Off',
                iconName: dndEnabled
                    ? 'notifications-disabled-symbolic'
                    : 'preferences-system-notifications-symbolic',
            };
        } catch {
            return null;
        }
    }

    _readNightLightEnabled() {
        const s = this._getExternalSettings(COLOR_PLUGINS_SCHEMA);
        if (!s)
            return false;
        try {
            return Boolean(s.get_boolean(NIGHT_LIGHT_KEY));
        } catch {
            return false;
        }
    }

    _toggleNightLight() {
        const s = this._getExternalSettings(COLOR_PLUGINS_SCHEMA);
        if (!s)
            return null;

        try {
            const next = !s.get_boolean(NIGHT_LIGHT_KEY);
            s.set_boolean(NIGHT_LIGHT_KEY, next);
            return {
                label: 'Night Light',
                valueText: next ? 'On' : 'Off',
                iconName: 'night-light-symbolic',
            };
        } catch {
            return null;
        }
    }

    _readDarkStyleEnabled() {
        const s = this._getExternalSettings(DESKTOP_INTERFACE_SCHEMA);
        if (!s)
            return false;
        try {
            return s.get_string(COLOR_SCHEME_KEY) === 'prefer-dark';
        } catch {
            return false;
        }
    }

    _toggleDarkStyle() {
        const s = this._getExternalSettings(DESKTOP_INTERFACE_SCHEMA);
        if (!s)
            return null;

        try {
            const nextDark = s.get_string(COLOR_SCHEME_KEY) !== 'prefer-dark';
            s.set_string(COLOR_SCHEME_KEY, nextDark ? 'prefer-dark' : 'default');
            return {
                label: 'Dark Style',
                valueText: nextDark ? 'On' : 'Off',
                iconName: 'dark-mode-symbolic',
            };
        } catch {
            return null;
        }
    }

    _isWindowMaximized(win) {
        try {
            if (typeof win.is_maximized === 'function')
                return Boolean(win.is_maximized());
            if (typeof win.get_maximized === 'function' && Meta.MaximizeFlags?.BOTH !== undefined)
                return win.get_maximized() === Meta.MaximizeFlags.BOTH;
        } catch {
            // Fall through
        }
        return false;
    }

    _executeWindowAction(actionId) {
        const win = global.display?.focus_window ?? null;
        if (!win)
            return null;

        try {
            switch (actionId) {
            case 'window-maximize': {
                const currentlyMaximized = this._isWindowMaximized(win);
                if (currentlyMaximized) {
                    if (Meta.MaximizeFlags?.BOTH !== undefined && win.unmaximize.length > 0)
                        win.unmaximize(Meta.MaximizeFlags.BOTH);
                    else
                        win.unmaximize();
                } else {
                    if (Meta.MaximizeFlags?.BOTH !== undefined && win.maximize.length > 0)
                        win.maximize(Meta.MaximizeFlags.BOTH);
                    else
                        win.maximize();
                }
                return {
                    label: 'Window',
                    valueText: currentlyMaximized ? 'Restored' : 'Maximized',
                    iconName: 'window-maximize-symbolic',
                };
            }
            case 'window-fullscreen': {
                const currentlyFs = Boolean(win.is_fullscreen?.());
                if (currentlyFs)
                    win.unmake_fullscreen?.();
                else
                    win.make_fullscreen?.();
                return {
                    label: 'Fullscreen',
                    valueText: currentlyFs ? 'Off' : 'On',
                    iconName: 'view-fullscreen-symbolic',
                };
            }
            case 'window-minimize':
                win.minimize?.();
                return {
                    label: 'Window',
                    valueText: 'Minimized',
                    iconName: 'window-minimize-symbolic',
                };
            case 'window-above': {
                const currentlyAbove = Boolean(win.is_above?.());
                if (currentlyAbove)
                    win.unmake_above?.();
                else
                    win.make_above?.();
                return {
                    label: 'Always on Top',
                    valueText: currentlyAbove ? 'Unpinned' : 'Pinned',
                    iconName: 'view-pin-symbolic',
                };
            }
            case 'window-close':
                win.delete?.(global.get_current_time());
                return {
                    label: 'Window',
                    valueText: 'Closed',
                    iconName: 'window-close-symbolic',
                };
            default:
                return null;
            }
        } catch {
            return null;
        }
    }

    _lookupApp(desktopId) {
        if (!desktopId)
            return null;
        try {
            return Shell.AppSystem.get_default()?.lookup_app(desktopId) ?? null;
        } catch {
            return null;
        }
    }

    _launchApp(desktopId) {
        const app = this._lookupApp(desktopId);
        if (!app)
            return null;

        this._onRequestCloseModal?.();
        try {
            app.activate();
        } catch {
            return null;
        }

        return {
            label: app.get_name?.() || desktopId,
            valueText: 'Launch',
            iconName: 'application-x-executable-symbolic',
        };
    }

    _invokeMpris(method) {
        if (this._disposed)
            return;

        const cancellable = this._tracker.createCancellable();
        this._dispatchMprisAsync(method, cancellable)
            .catch(() => {
                // No active MPRIS player or D-Bus call cancelled
            })
            .finally(() => {
                this._tracker?.releaseCancellable?.(cancellable);
            });
    }

    async _dispatchMprisAsync(method, cancellable) {
        const reply = await dbusCall(
            DBUS_BUS_NAME,
            DBUS_OBJECT_PATH,
            DBUS_INTERFACE,
            'ListNames',
            {
                replyType: '(as)',
                timeoutMs: MPRIS_TIMEOUT_MS,
                cancellable,
            }
        );

        const unpacked = reply?.deepUnpack?.() ?? [];
        const names = Array.isArray(unpacked[0]) ? unpacked[0] : [];
        const players = names.filter(
            name => typeof name === 'string' && name.startsWith(MPRIS_PREFIX)
        );
        if (players.length === 0)
            return;

        let target = players[0];
        if (players.length > 1) {
            for (const player of players) {
                if (this._disposed || cancellable.is_cancelled())
                    return;
                try {
                    const statusReply = await dbusCall(
                        player,
                        MPRIS_OBJECT_PATH,
                        DBUS_PROPERTIES_INTERFACE,
                        'Get',
                        {
                            parameters: new GLib.Variant('(ss)', [
                                MPRIS_PLAYER_INTERFACE,
                                'PlaybackStatus',
                            ]),
                            replyType: '(v)',
                            timeoutMs: MPRIS_TIMEOUT_MS,
                            cancellable,
                        }
                    );
                    const inner = statusReply?.deepUnpack?.()?.[0];
                    const status = inner?.deepUnpack?.() ?? inner;
                    if (status === 'Playing') {
                        target = player;
                        break;
                    }
                } catch {
                    // Try next player
                }
            }
        }

        if (this._disposed || cancellable.is_cancelled())
            return;

        await dbusCall(
            target,
            MPRIS_OBJECT_PATH,
            MPRIS_PLAYER_INTERFACE,
            method,
            {
                timeoutMs: MPRIS_TIMEOUT_MS,
                cancellable,
            }
        );
    }
}
