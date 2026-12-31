/**
 * extensions/command/services/systemActionsService.js
 *
 * Asynchronous system actions for Nomon Command:
 * - Screen Lock (`org.gnome.ScreenSaver` over session D-Bus)
 * - Sleep / Suspend (`org.freedesktop.login1.Manager` over system D-Bus)
 * - Theme Toggle (via shared `ThemeConfigService`)
 *
 * Zero synchronous I/O, zero subprocesses, zero `../ui/` imports.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {dbusCall} from '../lib/shared/async.js';
import {ThemeConfigService} from '../lib/shared/themeConfigService.js';

const SCREENSAVER_BUS_NAME = 'org.gnome.ScreenSaver';
const SCREENSAVER_OBJECT_PATH = '/org/gnome/ScreenSaver';
const SCREENSAVER_INTERFACE = 'org.gnome.ScreenSaver';

const LOGIN1_BUS_NAME = 'org.freedesktop.login1';
const LOGIN1_OBJECT_PATH = '/org/freedesktop/login1';
const LOGIN1_INTERFACE = 'org.freedesktop.login1.Manager';

export class SystemActionsService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} [options]
     * @param {Function} [options.dbusCallFn]
     * @param {ThemeConfigService|null} [options.themeService]
     */
    constructor(tracker, {
        dbusCallFn = dbusCall,
        themeService = null,
    } = {}) {
        this._tracker = tracker;
        this._dbusCall = dbusCallFn;
        this._cancellable = tracker.createCancellable();
        this._themeService = themeService ?? new ThemeConfigService(tracker, {
            autoLoad: true,
            watchFile: false,
        });
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._themeService = null;
        });
    }

    /**
     * Locks the screen asynchronously via `org.gnome.ScreenSaver.Lock`.
     *
     * @returns {Promise<boolean>}
     */
    async lockScreen() {
        if (this._disposed)
            return false;
        try {
            await this._dbusCall(
                SCREENSAVER_BUS_NAME,
                SCREENSAVER_OBJECT_PATH,
                SCREENSAVER_INTERFACE,
                'Lock',
                {
                    bus: Gio.DBus.session,
                    timeoutMs: 3000,
                    cancellable: this._cancellable,
                }
            );
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Suspends the system asynchronously via `org.freedesktop.login1.Manager.Suspend`.
     *
     * @returns {Promise<boolean>}
     */
    async suspendSystem() {
        if (this._disposed)
            return false;
        try {
            await this._dbusCall(
                LOGIN1_BUS_NAME,
                LOGIN1_OBJECT_PATH,
                LOGIN1_INTERFACE,
                'Suspend',
                {
                    bus: Gio.DBus.system,
                    parameters: new GLib.Variant('(b)', [true]),
                    timeoutMs: 3000,
                    cancellable: this._cancellable,
                }
            );
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Toggles the shared Nomon theme configuration between dark and light
     * via `ThemeConfigService`.
     *
     * @returns {Promise<{ok: boolean, nextMode: string|null}>}
     */
    async toggleTheme() {
        if (this._disposed || !this._themeService)
            return {ok: false, nextMode: null};

        try {
            const current = this._themeService.getConfig?.() ?? {};
            const resolved = this._themeService.getResolvedTheme?.();
            const isCurrentlyDark = resolved ? Boolean(resolved.dark) : current.themeMode !== 'light';
            const nextMode = isCurrentlyDark ? 'light' : 'dark';
            await this._themeService.save({
                ...current,
                themeMode: nextMode,
            });
            return {ok: true, nextMode};
        } catch {
            return {ok: false, nextMode: null};
        }
    }

    /**
     * Returns the catalog of built-in system action descriptors.
     *
     * @returns {Array<{id: string, title: string, subtitle: string, iconName: string, keywords: string[], run: () => Promise<any>}>}
     */
    getSystemActions() {
        const resolved = this._themeService?.getResolvedTheme?.();
        const isDark = resolved ? Boolean(resolved.dark) : true;

        return [
            {
                id: 'system:lock',
                title: 'Lock Screen',
                subtitle: 'Lock the current desktop session',
                iconName: 'system-lock-screen-symbolic',
                keywords: ['lock', 'screen', 'screensaver', 'security'],
                run: () => this.lockScreen(),
            },
            {
                id: 'system:suspend',
                title: 'Suspend / Sleep',
                subtitle: 'Put the computer into low-power suspend state',
                iconName: 'weather-clear-night-symbolic',
                keywords: ['sleep', 'suspend', 'power', 'standby'],
                run: () => this.suspendSystem(),
            },
            {
                id: 'system:toggle-theme',
                title: isDark ? 'Switch Theme to Light' : 'Switch Theme to Dark',
                subtitle: 'Toggle Nomon dark and light appearance across extensions',
                iconName: isDark ? 'weather-clear-symbolic' : 'weather-clear-night-symbolic',
                keywords: ['theme', 'dark', 'light', 'appearance', 'toggle', 'color'],
                run: () => this.toggleTheme(),
            },
        ];
    }
}
