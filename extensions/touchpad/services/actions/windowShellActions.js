/**
 * extensions/touchpad/services/actions/windowShellActions.js
 *
 * Domain action handler for workspace stepping, GNOME Shell modal-yielding
 * actions (screenshot, overview, lock-screen), focused window controls, and
 * `app:<desktop-id>` launches.
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {clamp} from '../../logic/actionRegistryLogic.js';

// Linux evdev keycodes for layout-independent browser tab chords
const EVDEV_KEY_TAB = 15;
const EVDEV_KEY_LEFTCTRL = 29;
const EVDEV_KEY_LEFTSHIFT = 42;
const KEY_STEP_INTERVAL_US = 5000;
const MAX_APP_NAME_CACHE_SIZE = 128;

function buildBrowserTabKeySequence(startTimeUs, backward) {
    const t = Number.isFinite(startTimeUs) ? startTimeUs : 0;
    const step = KEY_STEP_INTERVAL_US;
    const seq = [{timeUs: t, keycode: EVDEV_KEY_LEFTCTRL, pressed: true}];
    if (backward)
        seq.push({timeUs: t + step, keycode: EVDEV_KEY_LEFTSHIFT, pressed: true});
    seq.push(
        {timeUs: t + step * 2, keycode: EVDEV_KEY_TAB, pressed: true},
        {timeUs: t + step * 3, keycode: EVDEV_KEY_TAB, pressed: false}
    );
    if (backward)
        seq.push({timeUs: t + step * 4, keycode: EVDEV_KEY_LEFTSHIFT, pressed: false});
    seq.push({timeUs: t + step * 5, keycode: EVDEV_KEY_LEFTCTRL, pressed: false});
    return seq;
}

function isWindowMaximized(win) {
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

function lookupApp(desktopId) {
    if (!desktopId)
        return null;
    try {
        return Shell.AppSystem.get_default()?.lookup_app(desktopId) ?? null;
    } catch {
        return null;
    }
}

function stepWorkspace(dir) {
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

function executeWindowAction(actionId) {
    const win = global.display?.focus_window ?? null;
    if (!win)
        return null;

    try {
        if (actionId === 'window-maximize') {
            const currentlyMaximized = isWindowMaximized(win);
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

        if (actionId === 'window-fullscreen') {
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

        if (actionId === 'window-minimize') {
            win.minimize?.();
            return {
                label: 'Window',
                valueText: 'Minimized',
                iconName: 'window-minimize-symbolic',
            };
        }

        if (actionId === 'window-above') {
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

        if (actionId === 'window-close') {
            win.delete?.(global.get_current_time());
            return {
                label: 'Window',
                valueText: 'Closed',
                iconName: 'window-close-symbolic',
            };
        }
    } catch {
        return null;
    }

    return null;
}

export function createWindowShellActions({onRequestCloseModal = null, onDispatchKeyChord = null} = {}) {
    let requestCloseModal = onRequestCloseModal ?? null;
    let dispatchKeyChord = onDispatchKeyChord ?? null;
    const appNameCache = new Map();

    const resolveAppLabel = desktopId => {
        if (!desktopId)
            return 'Application';
        if (appNameCache.has(desktopId))
            return appNameCache.get(desktopId);
        const app = lookupApp(desktopId);
        const label = app?.get_name?.() || desktopId;
        if (appNameCache.size >= MAX_APP_NAME_CACHE_SIZE) {
            const oldestKey = appNameCache.keys().next().value;
            if (oldestKey !== undefined)
                appNameCache.delete(oldestKey);
        }
        appNameCache.set(desktopId, label);
        return label;
    };

    const launchApp = desktopId => {
        const app = lookupApp(desktopId);
        if (!app)
            return null;

        requestCloseModal?.();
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
    };

    return {
        actionIds: [
            'workspace',
            'browser-tab',
            'screenshot',
            'overview',
            'lock-screen',
            'window-maximize',
            'window-fullscreen',
            'window-minimize',
            'window-above',
            'window-close',
        ],
        prefixes: ['app:'],

        executeStep(actionId, dir) {
            if (actionId === 'workspace')
                return stepWorkspace(dir);
            if (actionId === 'browser-tab') {
                const backward = dir < 0;
                const sequence = buildBrowserTabKeySequence(GLib.get_monotonic_time(), backward);
                dispatchKeyChord?.(sequence);
                return {
                    label: 'Browser Tabs',
                    valueText: backward ? 'Previous Tab' : 'Next Tab',
                    level: backward ? 0 : 1,
                    iconName: 'tab-new-symbolic',
                };
            }
            return null;
        },

        executeTile(actionId) {
            if (actionId.startsWith('app:'))
                return launchApp(actionId.slice(4).trim());

            if (actionId === 'screenshot') {
                requestCloseModal?.();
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
            }

            if (actionId === 'overview') {
                requestCloseModal?.();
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
            }

            if (actionId === 'lock-screen') {
                requestCloseModal?.();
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
            }

            return executeWindowAction(actionId);
        },

        getState(actionId) {
            if (actionId.startsWith('app:')) {
                const desktopId = actionId.slice(4).trim();
                return {
                    label: resolveAppLabel(desktopId),
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'application-x-executable-symbolic',
                };
            }

            if (actionId === 'workspace') {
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

            if (actionId === 'browser-tab') {
                return {
                    label: 'Browser Tabs',
                    valueText: 'Cycle',
                    level: 0.5,
                    active: false,
                    iconName: 'tab-new-symbolic',
                };
            }

            if (actionId === 'screenshot') {
                return {
                    label: 'Screenshot',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'applets-screenshooter-symbolic',
                };
            }

            if (actionId === 'overview') {
                const active = Boolean(Main.overview?.visible);
                return {
                    label: 'Overview',
                    valueText: active ? 'Open' : '',
                    level: active ? 1 : 0,
                    active,
                    iconName: 'view-app-grid-symbolic',
                };
            }

            if (actionId === 'lock-screen') {
                return {
                    label: 'Lock Screen',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'system-lock-screen-symbolic',
                };
            }

            if (actionId === 'window-maximize') {
                const win = global.display?.focus_window ?? null;
                const active = win ? isWindowMaximized(win) : false;
                return {
                    label: 'Maximize',
                    valueText: active ? 'Maximized' : '',
                    level: active ? 1 : 0,
                    active,
                    iconName: 'window-maximize-symbolic',
                };
            }

            if (actionId === 'window-fullscreen') {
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

            if (actionId === 'window-minimize') {
                return {
                    label: 'Minimize',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'window-minimize-symbolic',
                };
            }

            if (actionId === 'window-above') {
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

            if (actionId === 'window-close') {
                return {
                    label: 'Close Window',
                    valueText: '',
                    level: 0,
                    active: false,
                    iconName: 'window-close-symbolic',
                };
            }

            return null;
        },

        dispose() {
            appNameCache.clear();
            requestCloseModal = null;
            dispatchKeyChord = null;
        },
    };
}
