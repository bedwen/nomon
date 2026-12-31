/**
 * extensions/command/services/appWindowService.js
 *
 * Asynchronous application discovery via `Shell.AppSystem`, open window
 * enumeration via `global.display.get_tab_list(...)`, window activation,
 * and clipboard text copy helper.
 *
 * Zero `../ui/` imports; all signals and idle sources tracked with ResourceTracker.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class AppWindowService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     */
    constructor(tracker) {
        this._tracker = tracker;
        this._appSystem = Shell.AppSystem.get_default();
        this._cachedApps = null;
        this._refreshPromise = null;
        this._disposed = false;

        if (this._appSystem && typeof this._appSystem.connect === 'function') {
            this._tracker.connect(this._appSystem, 'installed-changed', () => {
                this._cachedApps = null;
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._cachedApps = null;
            this._refreshPromise = null;
            this._appSystem = null;
        });
    }

    /**
     * Asynchronously discovers visible installed desktop applications without
     * blocking `enable()`, caching the normalized list until `installed-changed`.
     *
     * @returns {Promise<Array<{id: string, name: string, description: string, keywords: string[], app: object}>>}
     */
    async getInstalledApps() {
        if (this._disposed || !this._appSystem)
            return [];

        if (this._cachedApps)
            return this._cachedApps;

        if (this._refreshPromise)
            return this._refreshPromise;

        this._refreshPromise = new Promise(resolve => {
            this._tracker.idle(() => {
                if (this._disposed || !this._appSystem) {
                    resolve([]);
                    return false;
                }
                const list = [];
                try {
                    const installed = this._appSystem.get_installed() ?? [];
                    for (const app of installed) {
                        if (!app)
                            continue;
                        const appInfo = app.get_app_info?.() ?? null;
                        if (appInfo && typeof appInfo.should_show === 'function' && !appInfo.should_show())
                            continue;
                        const id = app.get_id?.() ?? '';
                        const name = app.get_name?.() ?? '';
                        if (!id || !name)
                            continue;
                        const description = app.get_description?.() ?? '';
                        const rawKeywords = appInfo?.get_keywords?.() ?? [];
                        const keywords = Array.isArray(rawKeywords)
                            ? rawKeywords.filter(k => typeof k === 'string' && k.trim().length > 0)
                            : [];
                        const genericName = appInfo?.get_generic_name?.() ?? '';
                        if (genericName)
                            keywords.push(genericName);
                        list.push({
                            id,
                            name,
                            description,
                            keywords,
                            app,
                        });
                    }
                } catch {
                    // Safe fallback if Shell.AppSystem is unavailable
                }

                if (!this._disposed)
                    this._cachedApps = list;
                resolve(list);
                return false;
            });
        }).finally(() => {
            this._refreshPromise = null;
        });

        return this._refreshPromise;
    }

    /**
     * Launches a Shell.App instance cleanly.
     *
     * @param {object} app
     * @returns {boolean}
     */
    launchApp(app) {
        if (this._disposed || !app)
            return false;
        try {
            app.open_new_window?.(-1);
            return true;
        } catch {
            try {
                app.activate?.();
                return true;
            } catch {
                return false;
            }
        }
    }

    /**
     * Enumerates open normal windows across all workspaces using
     * `global.display.get_tab_list(Meta.TabList.NORMAL, null)`.
     *
     * @returns {Array<{id: string, title: string, appName: string, workspaceIndex: number, app: object|null, window: object}>}
     */
    getOpenWindows() {
        if (this._disposed)
            return [];

        const tracker = Shell.WindowTracker.get_default?.() ?? null;
        const result = [];
        try {
            const windows = global.display?.get_tab_list?.(Meta.TabList.NORMAL, null) ?? [];
            for (const win of windows) {
                if (!win || win.skip_taskbar)
                    continue;
                const title = win.get_title?.() ?? '';
                const app = tracker?.get_window_app?.(win) ?? null;
                const appName = app?.get_name?.() ?? (win.get_wm_class?.() ?? 'Window');
                const workspace = win.get_workspace?.() ?? null;
                const workspaceIndex = workspace ? workspace.index() + 1 : 1;
                const winId = typeof win.get_id === 'function' ? String(win.get_id()) : `${appName}:${title}`;
                result.push({
                    id: winId,
                    title: title || appName,
                    appName,
                    workspaceIndex,
                    app,
                    window: win,
                });
            }
        } catch {
            // Headless safety
        }

        return result;
    }

    /**
     * Focuses and raises an open Meta.Window.
     *
     * @param {object} win
     * @returns {boolean}
     */
    activateWindow(win) {
        if (this._disposed || !win)
            return false;
        try {
            Main.activateWindow(win);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Copies plain text to the system clipboard.
     *
     * @param {string} text
     * @returns {boolean}
     */
    copyText(text) {
        if (this._disposed || typeof text !== 'string' || !text)
            return false;
        try {
            const clipboard = St.Clipboard.get_default();
            clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
            return true;
        } catch {
            return false;
        }
    }
}
