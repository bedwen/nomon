/**
 * tools/manager/services/systemInfoService.js
 *
 * Read-only system and extension environment collector for Nomon Manager diagnostics.
 * Uses native GLib APIs and the existing ShellDbusService proxy with zero shell spawning
 * and zero UI imports.
 */

import GLib from 'gi://GLib';

export const DEFAULT_APP_VERSION = 'Nomon Manager';

/**
 * Single responsibility: collects read-only OS, GNOME Shell, session, and installed
 * Nomon extension metadata for diagnostics reports without spawning shell processes.
 */
export class SystemInfoService {
    /**
     * @param {object} [options]
     * @param {import('./shellDbusService.js').ShellDbusService|null} [options.shellService=null]
     * @param {string} [options.appVersion=DEFAULT_APP_VERSION]
     * @param {(key: string) => string|null} [options.getOsInfo]
     * @param {(key: string) => string|null} [options.getenv]
     * @param {() => string|null} [options.getHomeDir]
     */
    constructor({
        shellService = null,
        appVersion = DEFAULT_APP_VERSION,
        getOsInfo = key => GLib.get_os_info(key),
        getenv = key => GLib.getenv(key),
        getHomeDir = () => GLib.get_home_dir(),
    } = {}) {
        this._shellService = shellService;
        this._appVersion = typeof appVersion === 'string' && appVersion.trim()
            ? appVersion.trim()
            : DEFAULT_APP_VERSION;
        this._getOsInfo = getOsInfo;
        this._getenv = getenv;
        this._getHomeDir = getHomeDir;
    }

    /**
     * Reads the OS display name using GLib.get_os_info without spawning a shell.
     *
     * @returns {string}
     */
    getOsName() {
        try {
            const pretty = this._getOsInfo('PRETTY_NAME');
            if (typeof pretty === 'string' && pretty.trim())
                return pretty.trim();

            const name = this._getOsInfo('NAME');
            const version = this._getOsInfo('VERSION_ID') || this._getOsInfo('VERSION');
            if (typeof name === 'string' && name.trim()) {
                return typeof version === 'string' && version.trim()
                    ? `${name.trim()} ${version.trim()}`
                    : name.trim();
            }
        } catch {
            // Fall through to generic fallback
        }
        return 'Linux';
    }

    /**
     * Reads XDG_SESSION_TYPE from the current process environment.
     *
     * @returns {string}
     */
    getSessionType() {
        try {
            const session = this._getenv('XDG_SESSION_TYPE');
            if (typeof session === 'string' && session.trim())
                return session.trim();
        } catch {
            // Fall through to fallback
        }
        return 'unknown';
    }

    /**
     * Reads the current user's home directory path for local redaction.
     *
     * @returns {string|null}
     */
    getHomeDir() {
        try {
            const dir = this._getHomeDir();
            if (typeof dir === 'string' && dir.trim())
                return dir.trim();
        } catch {
            // Fall through
        }
        return null;
    }

    /**
     * Queries GNOME Shell version asynchronously through the existing D-Bus proxy.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async getGnomeShellVersion(cancellable = null) {
        if (!this._shellService || typeof this._shellService.getShellVersion !== 'function')
            return null;
        return this._shellService.getShellVersion(cancellable);
    }

    /**
     * Extracts installed Nomon extension summaries from already-loaded manager models.
     *
     * @param {Array<object>|null|undefined} extensions
     * @returns {Array<object>}
     */
    summarizeInstalledExtensions(extensions) {
        if (!Array.isArray(extensions))
            return [];

        return extensions
            .filter(ext => {
                if (!ext || typeof ext !== 'object')
                    return false;
                if (ext.status && typeof ext.status.isInstalled === 'boolean')
                    return ext.status.isInstalled;
                return Boolean(ext.installedOnDisk || ext.inShell);
            })
            .map(ext => ({
                uuid: ext.uuid,
                displayName: ext.displayName ?? ext.name ?? ext.uuid,
                versionLabel: ext.versionLabel ?? ext.version ?? 'v1',
                status: ext.status ?? null,
                enabled: Boolean(ext.status?.isActive || ext.enabled),
            }));
    }

    /**
     * Collects all read-only diagnostics fields required by `formatDiagnosticsReport()`.
     *
     * @param {object} [options]
     * @param {Array<object>} [options.extensions=[]]
     * @param {object|null} [options.focusExtension=null]
     * @param {string|Array<string>|null} [options.recentLogs=null]
     * @param {Gio.Cancellable|null} [options.cancellable=null]
     * @returns {Promise<object>}
     */
    async collect({
        extensions = [],
        focusExtension = null,
        recentLogs = null,
        cancellable = null,
    } = {}) {
        const gnomeShellVersion = await this.getGnomeShellVersion(cancellable);
        return {
            appVersion: this._appVersion,
            osName: this.getOsName(),
            gnomeShellVersion: gnomeShellVersion || 'Unavailable',
            sessionType: this.getSessionType(),
            homeDir: this.getHomeDir(),
            extensions: this.summarizeInstalledExtensions(extensions),
            focusExtension,
            recentLogs,
        };
    }
}
