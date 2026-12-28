/**
 * tools/manager/services/extensionInstallService.js
 *
 * Strictly offline, asynchronous local repository build/install/update/uninstall
 * service for Nomon Manager. Delegates exclusively to local `scripts/build.sh`
 * with explicit argv arrays (zero shell invocation, zero network, zero git).
 */

import GLib from 'gi://GLib';

import {
    getUpdatableRepoExtensions,
    isValidExtensionSlug,
} from '../logic/extensionModel.js';

/**
 * Single responsibility: invokes local `scripts/build.sh` asynchronously for
 * installing, updating, or uninstalling repository extensions.
 */
export class ExtensionInstallService {
    /**
     * @param {string} rootDir Absolute path to the local Nomon repository checkout.
     * @param {object} options
     * @param {(argv: string[], opts?: object) => Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>} options.runCommand
     */
    constructor(rootDir, {runCommand}) {
        if (typeof runCommand !== 'function')
            throw new Error('ExtensionInstallService requires an async runCommand function.');
        this._rootDir = typeof rootDir === 'string' ? rootDir.trim() : '';
        this._runCommand = runCommand;
    }

    get buildScriptPath() {
        return GLib.build_filenamev([this._rootDir, 'scripts', 'build.sh']);
    }

    get focusAppScriptPath() {
        return GLib.build_filenamev([this._rootDir, 'scripts', 'install-focus-app.sh']);
    }

    /**
     * Registers `~/.local/bin/nomon-focus` and `local.nomon.Focus.desktop`.
     *
     * @returns {Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>}
     */
    async installFocusAppLauncher() {
        return this._runCommand([
            this.focusAppScriptPath,
            '--install',
        ]);
    }

    /**
     * Removes `~/.local/bin/nomon-focus` and `local.nomon.Focus.desktop`.
     *
     * @returns {Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>}
     */
    async uninstallFocusAppLauncher() {
        return this._runCommand([
            this.focusAppScriptPath,
            '--uninstall',
        ]);
    }

    /**
     * Builds and installs (or updates) a single repository extension by slug.
     *
     * @param {string} slug
     * @returns {Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>}
     */
    async installExtension(slug) {
        if (!isValidExtensionSlug(slug))
            throw new Error(`Invalid extension slug: ${String(slug)}`);

        return this._runCommand([
            this.buildScriptPath,
            '--install',
            '--',
            slug,
        ]);
    }

    /**
     * Uninstalls a single repository extension by slug.
     *
     * @param {string} slug
     * @returns {Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>}
     */
    async uninstallExtension(slug) {
        if (!isValidExtensionSlug(slug))
            throw new Error(`Invalid extension slug: ${String(slug)}`);

        return this._runCommand([
            this.buildScriptPath,
            '--uninstall',
            '--',
            slug,
        ]);
    }

    /**
     * Builds and installs all default core repository extensions.
     *
     * @returns {Promise<{ok: boolean, exitStatus: number, stdout: string, stderr: string}>}
     */
    async installAll() {
        return this._runCommand([
            this.buildScriptPath,
            '--install',
        ]);
    }

    /**
     * Rebuilds and reinstalls all currently installed repository extensions
     * from the local checkout. Skips non-installed and orphaned (!inRepo)
     * extensions without failing.
     *
     * @param {Array<object>} extensions
     * @returns {Promise<{
     *   ok: boolean,
     *   skipped: boolean,
     *   updatedCount: number,
     *   slugs: string[],
     *   result: {ok: boolean, exitStatus: number, stdout: string, stderr: string}|null,
     * }>}
     */
    async updateInstalledExtensions(extensions = []) {
        const eligible = getUpdatableRepoExtensions(extensions);
        const slugs = eligible.map(ext => ext.slug);

        if (slugs.length === 0) {
            return {
                ok: true,
                skipped: true,
                updatedCount: 0,
                slugs: [],
                result: null,
            };
        }

        const result = await this._runCommand([
            this.buildScriptPath,
            '--install',
            '--',
            ...slugs,
        ]);

        const ok = Boolean(result?.ok);
        return {
            ok,
            skipped: false,
            updatedCount: ok ? slugs.length : 0,
            slugs,
            result,
        };
    }
}
