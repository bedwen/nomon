/**
 * extensions/focus/services/focusAppLauncherService.js
 *
 * Asynchronously launches or activates the standalone GTK 4 / Libadwaita
 * Nomon Focus app with a Wayland XDG activation token so it reliably raises
 * on GNOME Shell 50/51 Wayland. Tries the installed desktop entry first, then
 * falls back to `nomon-focus` on PATH without blocking the main thread.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DESKTOP_ENTRY_ID = 'local.nomon.Focus.desktop';

export class FocusAppLauncherService {
    constructor({
        shellGlobal = null,
        desktopAppInfoLoader = id => Gio.DesktopAppInfo.new(id),
        findProgramInPath = name => GLib.find_program_in_path(name),
        subprocessLauncherFactory = () => new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.NONE,
        }),
    } = {}) {
        this._shellGlobal = shellGlobal;
        this._desktopAppInfoLoader = desktopAppInfoLoader;
        this._findProgramInPath = findProgramInPath;
        this._subprocessLauncherFactory = subprocessLauncherFactory;
    }

    _getShellGlobal() {
        if (this._shellGlobal)
            return this._shellGlobal;
        return typeof global !== 'undefined' ? global : null;
    }

    _getActivationTimestamp(shellGlobal) {
        try {
            const currentTime = typeof shellGlobal?.get_current_time === 'function'
                ? shellGlobal.get_current_time()
                : 0;
            if (Number.isFinite(currentTime) && currentTime > 0)
                return currentTime;
        } catch {
            // Fall through to roundtrip timestamp
        }

        try {
            const roundtrip = typeof shellGlobal?.display?.get_current_time_roundtrip === 'function'
                ? shellGlobal.display.get_current_time_roundtrip()
                : 0;
            if (Number.isFinite(roundtrip) && roundtrip > 0)
                return roundtrip;
        } catch {
            // Headless or display unavailable
        }

        return 0;
    }

    _createLaunchContext() {
        const shellGlobal = this._getShellGlobal();
        if (shellGlobal && typeof shellGlobal.create_app_launch_context === 'function') {
            try {
                const timestamp = this._getActivationTimestamp(shellGlobal);
                const ctx = shellGlobal.create_app_launch_context(timestamp, -1);
                if (ctx)
                    return ctx;
            } catch {
                // Fall back to plain Gio.AppLaunchContext
            }
        }

        try {
            return new Gio.AppLaunchContext();
        } catch {
            return null;
        }
    }

    _extractActivationToken(launchContext, appInfo = null) {
        if (!launchContext || typeof launchContext.get_startup_notify_id !== 'function')
            return null;
        try {
            const token = launchContext.get_startup_notify_id(appInfo, []);
            return typeof token === 'string' && token.length > 0 ? token : null;
        } catch {
            return null;
        }
    }

    _spawnWithActivation(argv, launchContext) {
        const launcher = this._subprocessLauncherFactory();
        const token = this._extractActivationToken(launchContext, null);
        if (token && typeof launcher.setenv === 'function') {
            launcher.setenv('XDG_ACTIVATION_TOKEN', token, true);
            launcher.setenv('DESKTOP_STARTUP_ID', token, true);
        }
        launcher.spawnv(argv);
    }

    open() {
        const launchContext = this._createLaunchContext();

        // 1. Installed desktop entry (Meta.LaunchContext supplies Wayland activation token)
        try {
            const appInfo = this._desktopAppInfoLoader(DESKTOP_ENTRY_ID);
            if (appInfo) {
                appInfo.launch([], launchContext);
                return true;
            }
        } catch {
            // Desktop entry not installed; try binary fallback
        }

        // 2. Installed wrapper binary on PATH
        try {
            const binPath = this._findProgramInPath('nomon-focus');
            if (binPath) {
                this._spawnWithActivation([binPath], launchContext);
                return true;
            }
        } catch {
            // Fallback failed
        }

        // 3. Direct user-local binary path fallback
        try {
            const localBin = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'nomon-focus']);
            this._spawnWithActivation([localBin], launchContext);
            return true;
        } catch (err) {
            console.warn('[Nomon Focus] Could not launch Nomon Focus app:', err?.message ?? err);
            return false;
        }
    }
}
