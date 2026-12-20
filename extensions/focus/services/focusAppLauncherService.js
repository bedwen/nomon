/**
 * extensions/focus/services/focusAppLauncherService.js
 *
 * Asynchronously launches the standalone GTK 4 / Libadwaita Nomon Focus app.
 * Tries the installed desktop entry first, then falls back to `nomon-focus`
 * on PATH without blocking the GNOME Shell main thread.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DESKTOP_ENTRY_ID = 'local.nomon.Focus.desktop';

export class FocusAppLauncherService {
    open() {
        // 1. Installed desktop entry
        try {
            const appInfo = Gio.DesktopAppInfo.new(DESKTOP_ENTRY_ID);
            if (appInfo) {
                appInfo.launch([], null);
                return true;
            }
        } catch {
            // Desktop entry not installed; try binary fallback
        }

        // 2. Installed wrapper binary on PATH
        try {
            const binPath = GLib.find_program_in_path('nomon-focus');
            if (binPath) {
                const launcher = new Gio.SubprocessLauncher({
                    flags: Gio.SubprocessFlags.NONE,
                });
                launcher.spawnv([binPath]);
                return true;
            }
        } catch {
            // Fallback failed
        }

        // 3. Direct user-local binary path fallback
        try {
            const localBin = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'nomon-focus']);
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.NONE,
            });
            launcher.spawnv([localBin]);
            return true;
        } catch (err) {
            console.warn('[Nomon Focus] Could not launch Nomon Focus app:', err?.message ?? err);
            return false;
        }
    }
}
