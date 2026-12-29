/**
 * tools/manager/services/shellDbusService.js
 *
 * Asynchronous I/O services for Nomon Manager:
 * - ShellDbusService: official org.gnome.Shell.Extensions D-Bus interface
 * - ShellSettingsService: official org.gnome.shell disable-user-extensions GSettings
 * - RepoExtensionScanner: async Gio scanner for repository extensions
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {createDbusProxy, readTextFile} from '../../../shared/async.js';
import {isValidNomonUuid} from '../logic/extensionModel.js';

Gio._promisify(Gio.DBusProxy.prototype, 'call', 'call_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');

// GNOME Shell owns 'org.gnome.Shell' and exports the 'org.gnome.Shell.Extensions'
// interface at '/org/gnome/Shell' (whereas 'org.gnome.Shell.Extensions' at
// '/org/gnome/Shell/Extensions' is a D-Bus-activatable helper daemon that is not
// running by default when using DO_NOT_AUTO_START).
export const SHELL_BUS_NAME = 'org.gnome.Shell';
export const SHELL_OBJECT_PATH = '/org/gnome/Shell';
export const SHELL_INTERFACE = 'org.gnome.Shell.Extensions';
export const SHELL_SETTINGS_SCHEMA = 'org.gnome.shell';
export const DISABLE_USER_EXTENSIONS_KEY = 'disable-user-extensions';

const DBUS_TIMEOUT_MS = 5000;

export const INSTALL_BASE = GLib.build_filenamev([
    GLib.get_user_data_dir(),
    'gnome-shell',
    'extensions',
]);

/**
 * Checks asynchronously whether a path exists and is a directory.
 *
 * @param {string} path
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<boolean>}
 */
async function isDirectoryAsync(path, cancellable = null) {
    try {
        const file = Gio.File.new_for_path(path);
        const info = await file.query_info_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
        return info.get_file_type() === Gio.FileType.DIRECTORY;
    } catch (err) {
        if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw err;
        return false;
    }
}

/**
 * Recursively deletes a directory tree asynchronously without following
 * symbolic links. Symlinks encountered are unlinked directly without
 * descending into their targets.
 *
 * @param {Gio.File} dirFile
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @returns {Promise<void>}
 */
async function deleteDirectoryRecursiveAsync(dirFile, cancellable = null) {
    if (cancellable?.is_cancelled()) {
        throw new Gio.IOErrorEnum({
            code: Gio.IOErrorEnum.CANCELLED,
            message: 'Directory removal cancelled.',
        });
    }

    let enumerator;
    try {
        enumerator = await dirFile.enumerate_children_async(
            'standard::name,standard::type,standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    } catch (err) {
        if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return;
        throw err;
    }

    const entries = [];
    try {
        for (;;) {
            const infos = await enumerator.next_files_async(
                64,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            if (infos.length === 0)
                break;
            for (const info of infos) {
                entries.push({
                    name: info.get_name(),
                    isDir: !info.get_is_symlink() &&
                        info.get_file_type() === Gio.FileType.DIRECTORY,
                });
            }
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }

    for (const entry of entries) {
        const child = dirFile.get_child(entry.name);
        if (entry.isDir) {
            await deleteDirectoryRecursiveAsync(child, cancellable);
        } else {
            try {
                await child.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
            } catch (err) {
                if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw err;
            }
        }
    }

    try {
        await dirFile.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
    } catch (err) {
        if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw err;
    }
}

/**
 * Safely and asynchronously removes an installed @nomon.local extension
 * directory (or symlink) located directly inside `installBase`.
 * Enforces strict UUID validation, direct-child path containment, and
 * NOFOLLOW_SYMLINKS deletion so nothing outside `installBase` can ever be removed.
 *
 * @param {string} uuid
 * @param {object} [options]
 * @param {string} [options.installBase=INSTALL_BASE]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @returns {Promise<{removed: boolean, existed: boolean}>}
 */
export async function removeInstalledExtensionDir(
    uuid,
    {installBase = INSTALL_BASE, cancellable = null} = {}
) {
    if (!isValidNomonUuid(uuid))
        throw new Error(`Refusing to remove invalid extension UUID: ${String(uuid)}`);

    if (typeof installBase !== 'string' || !installBase.trim() || !GLib.path_is_absolute(installBase))
        throw new Error('Invalid extensions install base directory.');

    if (cancellable?.is_cancelled()) {
        throw new Gio.IOErrorEnum({
            code: Gio.IOErrorEnum.CANCELLED,
            message: `Uninstall cancelled for ${uuid}`,
        });
    }

    const baseFile = Gio.File.new_for_path(installBase);
    const targetPath = GLib.build_filenamev([installBase, uuid]);
    const targetFile = Gio.File.new_for_path(targetPath);

    const parent = targetFile.get_parent();
    const relPath = baseFile.get_relative_path(targetFile);
    if (!parent || !parent.equal(baseFile) || targetFile.get_basename() !== uuid || relPath !== uuid)
        throw new Error(`Refusing to remove path outside extensions directory: ${uuid}`);

    let info;
    try {
        info = await targetFile.query_info_async(
            'standard::type,standard::is-symlink',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    } catch (err) {
        if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return {removed: false, existed: false};
        throw err;
    }

    const isSymlink = info.get_is_symlink() ||
        info.get_file_type() === Gio.FileType.SYMBOLIC_LINK;
    if (isSymlink || info.get_file_type() !== Gio.FileType.DIRECTORY) {
        try {
            await targetFile.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
            return {removed: true, existed: true};
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return {removed: false, existed: false};
            throw err;
        }
    }

    await deleteDirectoryRecursiveAsync(targetFile, cancellable);
    return {removed: true, existed: true};
}

/**
 * Single responsibility: asynchronous D-Bus client for org.gnome.Shell.Extensions.
 */
export class ShellDbusService {
    constructor(tracker, {createProxy = createDbusProxy} = {}) {
        this._tracker = tracker;
        this._createProxy = createProxy;
        this._proxyScope = null;
        this._proxy = null;
        this._lastError = null;
        this._onStateChanged = null;
        this._onConnectionChanged = null;
    }

    get isConnected() {
        return Boolean(
            this._proxy &&
            (this._proxy.g_name_owner || this._proxy.get_name_owner?.())
        );
    }

    get lastError() {
        return this._lastError;
    }

    async connect({onStateChanged = null, onConnectionChanged = null} = {}) {
        this._onStateChanged = onStateChanged ?? this._onStateChanged;
        this._onConnectionChanged = onConnectionChanged ?? this._onConnectionChanged;

        this._resetProxy();
        this._proxyScope = this._tracker.createScope();
        const cancellable = this._proxyScope.createCancellable();

        try {
            const proxy = await this._createProxy(
                SHELL_BUS_NAME,
                SHELL_OBJECT_PATH,
                SHELL_INTERFACE,
                {
                    busType: Gio.BusType.SESSION,
                    flags:
                        Gio.DBusProxyFlags.DO_NOT_AUTO_START |
                        Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                    cancellable,
                }
            );

            if (this._proxyScope.disposed)
                return false;

            this._proxy = proxy;

            this._proxyScope.connect(this._proxy, 'g-signal', (_p, _sender, signalName, params) => {
                if (signalName === 'ExtensionStateChanged')
                    this._onStateChanged?.(params);
            });

            this._proxyScope.connect(this._proxy, 'notify::g-name-owner', () => {
                if (this.isConnected)
                    this._lastError = null;
                else
                    this._lastError = 'GNOME Shell D-Bus service is not running.';
                this._onConnectionChanged?.(this.isConnected, this._lastError);
            });

            if (this.isConnected)
                this._lastError = null;
            else
                this._lastError = 'GNOME Shell D-Bus service is not running.';

            this._onConnectionChanged?.(this.isConnected, this._lastError);
            return this.isConnected;
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return false;

            this._proxy = null;
            this._lastError = err.message || 'Unable to connect to GNOME Shell D-Bus.';
            console.warn('[Nomon Manager] Could not connect to GNOME Shell D-Bus:', this._lastError);
            this._onConnectionChanged?.(false, this._lastError);
            return false;
        }
    }

    async listExtensions(cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        try {
            const res = await this._proxy.call(
                'ListExtensions',
                null,
                Gio.DBusCallFlags.NONE,
                DBUS_TIMEOUT_MS,
                cancellable
            );
            this._lastError = null;
            return res.deepUnpack()[0] ?? {};
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this._lastError = err.message || 'Failed to query GNOME Shell extensions.';
            throw err;
        }
    }

    async enableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'EnableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async disableExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'DisableExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    async openPrefs(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        await this._proxy.call(
            'OpenExtensionPrefs',
            new GLib.Variant('(ssa{sv})', [uuid, '', {}]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
    }

    async uninstallExtension(uuid, cancellable = null) {
        if (!this.isConnected)
            throw new Error(this._lastError || 'GNOME Shell is unavailable.');

        const res = await this._proxy.call(
            'UninstallExtension',
            new GLib.Variant('(s)', [uuid]),
            Gio.DBusCallFlags.NONE,
            DBUS_TIMEOUT_MS,
            cancellable
        );
        return Boolean(res.deepUnpack()[0]);
    }

    /**
     * Reads the running GNOME Shell version via the existing org.gnome.Shell.Extensions
     * D-Bus proxy without spawning any external process.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async getShellVersion(cancellable = null) {
        if (!this.isConnected)
            return null;

        try {
            const cached = this._proxy.get_cached_property?.('ShellVersion');
            if (cached) {
                const value = typeof cached.deepUnpack === 'function'
                    ? cached.deepUnpack()
                    : (typeof cached.unpack === 'function' ? cached.unpack() : cached);
                const text = typeof value === 'string' ? value.trim() : '';
                if (text)
                    return text;
            }
        } catch {
            // Fall through to async D-Bus property query
        }

        try {
            const res = await this._proxy.call(
                'org.freedesktop.DBus.Properties.Get',
                new GLib.Variant('(ss)', [SHELL_INTERFACE, 'ShellVersion']),
                Gio.DBusCallFlags.NONE,
                DBUS_TIMEOUT_MS,
                cancellable
            );
            const unpacked = res?.deepUnpack?.()?.[0];
            const inner = typeof unpacked?.deepUnpack === 'function'
                ? unpacked.deepUnpack()
                : (typeof unpacked?.unpack === 'function' ? unpacked.unpack() : unpacked);
            const text = typeof inner === 'string' ? inner.trim() : '';
            return text || null;
        } catch (err) {
            if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return null;
        }
    }

    _resetProxy() {
        this._proxyScope?.dispose();
        this._proxyScope = null;
        this._proxy = null;
    }

    dispose() {
        this._resetProxy();
    }
}

/**
 * Single responsibility: observes and updates org.gnome.shell disable-user-extensions.
 * Gracefully degrades when the org.gnome.shell schema is not installed (e.g. headless CI).
 */
export class ShellSettingsService {
    constructor(tracker, {settings = null} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._scope = null;

        if (!this._settings) {
            try {
                const source = Gio.SettingsSchemaSource.get_default();
                const schema = source?.lookup(SHELL_SETTINGS_SCHEMA, true);
                if (schema && schema.has_key(DISABLE_USER_EXTENSIONS_KEY))
                    this._settings = new Gio.Settings({settings_schema: schema});
            } catch (err) {
                console.warn('[Nomon Manager] org.gnome.shell schema unavailable:', err.message);
                this._settings = null;
            }
        }
    }

    get isAvailable() {
        return Boolean(this._settings);
    }

    get isWritable() {
        if (!this._settings)
            return false;
        if (typeof this._settings.is_writable !== 'function')
            return true;
        try {
            return Boolean(this._settings.is_writable(DISABLE_USER_EXTENSIONS_KEY));
        } catch {
            return false;
        }
    }

    get userExtensionsDisabled() {
        if (!this._settings)
            return false;
        try {
            return Boolean(this._settings.get_boolean(DISABLE_USER_EXTENSIONS_KEY));
        } catch {
            return false;
        }
    }

    setUserExtensionsDisabled(disabled) {
        if (!this._settings || !this.isWritable)
            return false;
        try {
            return Boolean(this._settings.set_boolean(DISABLE_USER_EXTENSIONS_KEY, Boolean(disabled)));
        } catch (err) {
            console.warn('[Nomon Manager] Failed to update disable-user-extensions:', err.message);
            return false;
        }
    }

    watch(onChanged) {
        this._scope?.dispose();
        this._scope = this._tracker.createScope();

        if (!this._settings || typeof onChanged !== 'function')
            return;

        this._scope.connect(
            this._settings,
            `changed::${DISABLE_USER_EXTENSIONS_KEY}`,
            () => {
                onChanged(this.userExtensionsDisabled);
            }
        );

        if (typeof this._settings.is_writable === 'function') {
            this._scope.connect(
                this._settings,
                `writable-changed::${DISABLE_USER_EXTENSIONS_KEY}`,
                () => {
                    onChanged(this.userExtensionsDisabled);
                }
            );
        }
    }

    dispose() {
        this._scope?.dispose();
        this._scope = null;
        this._settings = null;
    }
}

const DEFAULT_SCAN_CONCURRENCY = 6;

/**
 * Runs an async worker over `items` with a fixed concurrency cap, stopping new
 * dispatches immediately when cancelled or when a worker throws a fatal error.
 *
 * @template T, R
 * @param {Array<T>} items
 * @param {number} concurrency
 * @param {Gio.Cancellable|null} cancellable
 * @param {(item: T) => Promise<R>} workerFn
 * @returns {Promise<Array<R>>}
 */
async function mapWithConcurrency(items, concurrency, cancellable, workerFn) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
    const results = new Array(items.length);
    let nextIndex = 0;
    let fatalError = null;

    const runWorker = async () => {
        while (fatalError === null) {
            if (cancellable?.is_cancelled()) {
                fatalError = new Gio.IOErrorEnum({
                    code: Gio.IOErrorEnum.CANCELLED,
                    message: 'Operation was cancelled',
                });
                return;
            }
            const index = nextIndex++;
            if (index >= items.length)
                return;
            try {
                results[index] = await workerFn(items[index]);
            } catch (err) {
                if (fatalError === null)
                    fatalError = err;
                return;
            }
        }
    };

    const workers = [];
    for (let i = 0; i < limit; i++)
        workers.push(runWorker());

    await Promise.all(workers);
    if (fatalError !== null)
        throw fatalError;

    return results;
}

/**
 * Single responsibility: scans the local Nomon repository's extensions/ directory
 * asynchronously using Gio without blocking the GTK main thread.
 */
export class RepoExtensionScanner {
    constructor(
        rootDir,
        {
            installBase = INSTALL_BASE,
            readTextFileFn = readTextFile,
            isDirectoryAsyncFn = isDirectoryAsync,
            scanConcurrency = DEFAULT_SCAN_CONCURRENCY,
        } = {}
    ) {
        this._rootDir = typeof rootDir === 'string' && rootDir.trim() ? rootDir.trim() : null;
        this._installBase = installBase;
        this._readTextFile = readTextFileFn;
        this._isDirectoryAsync = isDirectoryAsyncFn;
        this._scanConcurrency = Math.max(1, Math.floor(scanConcurrency) || DEFAULT_SCAN_CONCURRENCY);
    }

    get extensionsDir() {
        if (!this._rootDir)
            return null;
        return GLib.build_filenamev([this._rootDir, 'extensions']);
    }

    async scan(cancellable = null) {
        const extRoot = this.extensionsDir;
        if (!extRoot)
            return [];

        const dir = Gio.File.new_for_path(extRoot);

        let enumerator;
        try {
            enumerator = await dir.enumerate_children_async(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
        } catch (err) {
            if (
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY)
            )
                return [];
            throw err;
        }

        const slugs = [];
        try {
            for (;;) {
                const infos = await enumerator.next_files_async(
                    64,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (infos.length === 0)
                    break;
                for (const info of infos) {
                    if (info.get_file_type() === Gio.FileType.DIRECTORY)
                        slugs.push(info.get_name());
                }
            }
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }

        const scanned = await mapWithConcurrency(
            slugs,
            this._scanConcurrency,
            cancellable,
            async slug => {
                const metaPath = GLib.build_filenamev([extRoot, slug, 'metadata.json']);
                let raw;
                try {
                    raw = await this._readTextFile(metaPath, cancellable);
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        return null;
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    console.error(`[Nomon Manager] Failed to read metadata.json (${slug}):`, err);
                    return null;
                }

                try {
                    const meta = JSON.parse(raw);
                    const installedDir = GLib.build_filenamev([this._installBase, meta.uuid]);
                    const installedOnDisk = await this._isDirectoryAsync(installedDir, cancellable);
                    return {
                        slug,
                        meta,
                        installedOnDisk,
                    };
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    console.error(`[Nomon Manager] Failed to parse metadata.json (${slug}):`, err);
                    return null;
                }
            }
        );

        const results = scanned.filter(Boolean);
        results.sort((a, b) => a.slug.localeCompare(b.slug));
        return results;
    }

    /**
     * Scans the local GNOME Shell extensions install directory asynchronously
     * for installed @nomon.local extensions (including orphaned/legacy ones no
     * longer present in the repository).
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<Array<{uuid: string, meta: object, installedOnDisk: boolean}>>}
     */
    async scanInstalled(cancellable = null) {
        if (typeof this._installBase !== 'string' || !this._installBase.trim())
            return [];

        const dir = Gio.File.new_for_path(this._installBase);

        let enumerator;
        try {
            enumerator = await dir.enumerate_children_async(
                'standard::name,standard::type,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
        } catch (err) {
            if (
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_DIRECTORY)
            )
                return [];
            throw err;
        }

        const uuids = [];
        try {
            for (;;) {
                const infos = await enumerator.next_files_async(
                    64,
                    GLib.PRIORITY_DEFAULT,
                    cancellable
                );
                if (infos.length === 0)
                    break;
                for (const info of infos) {
                    const name = info.get_name();
                    const fileType = info.get_file_type();
                    const isDirOrLink = fileType === Gio.FileType.DIRECTORY ||
                        fileType === Gio.FileType.SYMBOLIC_LINK ||
                        info.get_is_symlink();
                    if (isDirOrLink && isValidNomonUuid(name))
                        uuids.push(name);
                }
            }
        } finally {
            await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }

        const results = await mapWithConcurrency(
            uuids,
            this._scanConcurrency,
            cancellable,
            async uuid => {
                const metaPath = GLib.build_filenamev([this._installBase, uuid, 'metadata.json']);
                let meta = {uuid};
                try {
                    const raw = await this._readTextFile(metaPath, cancellable);
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                        meta = {...parsed, uuid};
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    // Missing or malformed metadata.json: still surface orphaned entry for uninstall
                }

                return {
                    uuid,
                    meta,
                    installedOnDisk: true,
                };
            }
        );

        results.sort((a, b) => a.uuid.localeCompare(b.uuid, 'en'));
        return results;
    }
}
