/**
 * shared/packageUpdateService.js
 *
 * Zero-dependency, 100% offline/cache-only asynchronous service for checking
 * local CLI tool versions and pending system package updates.
 * - Primary backend: PackageKit D-Bus (`org.freedesktop.PackageKit`, cache-only).
 * - Fallback backends: cache-only `apt`, `dnf`, `pacman`, or `zypper` CLI.
 * - Offline floor: local `--version` check against recommended safe baselines.
 * - Zero network requests, zero root/sudo prompts, zero synchronous I/O.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {dbusCall, disconnectCancellableHandler, execCommand} from './async.js';
import {
    SECURITY_TOOL_SPECS,
    WEEKLY_CHECK_INTERVAL_SEC,
    evaluateToolUpdateStatus,
    getDependenciesForExtension,
    parseAptUpgradable,
    parseDnfCheckUpdate,
    parsePackageKitUpdates,
    parsePacmanQu,
    parseZypperUpdates,
} from './packageUpdatesLogic.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');

const PK_BUS_NAME = 'org.freedesktop.PackageKit';
const PK_ROOT_PATH = '/org/freedesktop/PackageKit';
const PK_ROOT_IFACE = 'org.freedesktop.PackageKit';
const PK_TX_IFACE = 'org.freedesktop.PackageKit.Transaction';
const PK_EXIT_ENUM_SUCCESS = 1;
const PK_OFFLINE_HINTS = Object.freeze(['cache-age=4294967295']);

const CLI_LOCALE_ENV = Object.freeze({LC_ALL: 'C', LANG: 'C'});

const DEFAULT_PK_CREATE_TIMEOUT_MS = 4000;
const DEFAULT_PK_GET_UPDATES_TIMEOUT_MS = 5000;
const DEFAULT_PK_TOTAL_TIMEOUT_MS = 6000;

function execCommandWithEnv(argv, options = {}) {
    const {env = null, ...rest} = options ?? {};
    if (env && typeof env === 'object') {
        const pairs = Object.entries(env)
            .filter(([k, v]) => typeof k === 'string' && k.length > 0 && v !== undefined && v !== null)
            .map(([k, v]) => `${k}=${String(v)}`);
        if (pairs.length > 0) {
            const envBin = GLib.find_program_in_path('env') ?? '/usr/bin/env';
            return execCommand([envBin, ...pairs, ...argv], rest);
        }
    }
    return execCommand(argv, rest);
}

const CACHE_STAMP_PATHS = Object.freeze({
    apt: [
        '/var/lib/apt/periodic/update-success-stamp',
        '/var/cache/apt/pkgcache.bin',
        '/var/lib/apt/lists',
    ],
    dnf: [
        '/var/cache/dnf',
        '/var/cache/libdnf5',
    ],
    pacman: [
        '/var/lib/pacman/sync',
    ],
    zypper: [
        '/var/cache/zypp/raw',
    ],
    packagekit: [
        '/var/lib/PackageKit/transactions.db',
        '/var/lib/apt/periodic/update-success-stamp',
        '/var/cache/apt/pkgcache.bin',
        '/var/cache/dnf',
        '/var/cache/libdnf5',
        '/var/lib/pacman/sync',
        '/var/cache/zypp/raw',
    ],
});

const SOFTWARE_UPDATER_CANDIDATES = Object.freeze([
    Object.freeze({id: 'gnome-software', binary: 'gnome-software', args: ['--mode=updates']}),
    Object.freeze({id: 'update-manager', binary: 'update-manager', args: []}),
]);

function formatCacheAge(ageSeconds) {
    if (!Number.isFinite(ageSeconds) || ageSeconds < 0)
        return null;
    if (ageSeconds < 60)
        return 'just now';
    if (ageSeconds < 3600)
        return `${Math.floor(ageSeconds / 60)}m ago`;
    if (ageSeconds < 86400)
        return `${Math.floor(ageSeconds / 3600)}h ago`;
    return `${Math.floor(ageSeconds / 86400)}d ago`;
}

function buildCacheHint({backend, cacheQueryFailed, cacheAgeSeconds, cacheStale}) {
    if (backend === 'local-only') {
        if (cacheQueryFailed)
            return 'Local package cache query failed — checked offline against local version baselines only';
        return 'Checked offline against local version baselines only (no local package cache available)';
    }

    const ageLabel = formatCacheAge(cacheAgeSeconds);
    if (ageLabel) {
        return cacheStale
            ? `Checked offline via ${backend} local cache (updated ${ageLabel} — cache may be stale)`
            : `Checked offline via ${backend} local cache (updated ${ageLabel})`;
    }

    return `Checked offline via ${backend} local cache (cache age unknown)`;
}

async function probeCacheAgeSeconds(backend, nowSec, cancellable = null, deps = {}) {
    if (cancellable?.is_cancelled() || backend === 'local-only')
        return null;

    if (typeof deps.getCacheTimestampSec === 'function') {
        try {
            const ts = await deps.getCacheTimestampSec(backend, cancellable);
            if (Number.isFinite(ts) && ts > 0)
                return Math.max(0, Math.floor(nowSec - ts));
            return null;
        } catch {
            return null;
        }
    }

    const paths = CACHE_STAMP_PATHS[backend] ?? [];
    let newestSec = null;

    for (const cachePath of paths) {
        if (cancellable?.is_cancelled())
            return null;
        try {
            const file = Gio.File.new_for_path(cachePath);
            const info = await file.query_info_async(
                'time::modified',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
            const dt = info?.get_modification_date_time?.();
            const mtimeSec = dt ? dt.to_unix() : null;
            if (Number.isFinite(mtimeSec) && mtimeSec > 0 && mtimeSec <= nowSec + 60) {
                if (newestSec === null || mtimeSec > newestSec)
                    newestSec = mtimeSec;
            }
        } catch {
            // Missing or unreadable cache path — continue checking remaining candidates
        }
    }

    return newestSec !== null ? Math.max(0, Math.floor(nowSec - newestSec)) : null;
}

function createEmptyResult(cacheQueryFailed = false) {
    return {
        backend: 'local-only',
        reports: [],
        pendingCount: 0,
        securityPendingCount: 0,
        checkedAt: Math.floor(Date.now() / 1000),
        offline: true,
        cacheQueryFailed,
        cacheAgeSeconds: null,
        cacheStale: false,
        cacheHint: buildCacheHint({
            backend: 'local-only',
            cacheQueryFailed,
            cacheAgeSeconds: null,
            cacheStale: false,
        }),
    };
}

/**
 * Queries PackageKit's existing local package cache via system D-Bus without
 * refreshing caches or touching the network.
 *
 * @param {Gio.Cancellable|null} cancellable
 * @param {object} deps
 * @returns {Promise<{updates: Map<string, object>|null, failed: boolean}>}
 */
async function queryPackageKitCacheOnly(cancellable = null, deps = {}) {
    if (cancellable?.is_cancelled())
        return {updates: null, failed: false};

    const systemBus = deps.getSystemBus ? deps.getSystemBus() : Gio.DBus.system;
    if (!systemBus)
        return {updates: null, failed: false};

    const callDbus = deps.dbusCallFn ?? dbusCall;
    const pkCreateTimeoutMs = deps.pkCreateTimeoutMs ?? DEFAULT_PK_CREATE_TIMEOUT_MS;
    const pkGetUpdatesTimeoutMs = deps.pkGetUpdatesTimeoutMs ?? DEFAULT_PK_GET_UPDATES_TIMEOUT_MS;
    const pkTimeoutMs = deps.pkTimeoutMs ?? DEFAULT_PK_TOTAL_TIMEOUT_MS;

    let txPath = null;
    try {
        const reply = await callDbus(
            PK_BUS_NAME,
            PK_ROOT_PATH,
            PK_ROOT_IFACE,
            'CreateTransaction',
            {
                bus: systemBus,
                replyType: '(o)',
                timeoutMs: pkCreateTimeoutMs,
                cancellable,
            }
        );
        const unpacked = reply?.deepUnpack?.();
        txPath = Array.isArray(unpacked) ? unpacked[0] : null;
    } catch {
        return {updates: null, failed: !cancellable?.is_cancelled()};
    }

    let cancelSent = false;
    const cancelTransaction = () => {
        if (cancelSent || !txPath)
            return;
        cancelSent = true;
        try {
            Promise.resolve(
                callDbus(
                    PK_BUS_NAME,
                    txPath,
                    PK_TX_IFACE,
                    'Cancel',
                    {
                        bus: systemBus,
                        timeoutMs: pkCreateTimeoutMs,
                    }
                )
            ).catch(() => {
                // Best-effort: ignore errors if the transaction already finished
            });
        } catch {
            // Best-effort: ignore synchronous errors from stubbed/closed bus
        }
    };

    if (!txPath || cancellable?.is_cancelled()) {
        if (txPath && cancellable?.is_cancelled())
            cancelTransaction();
        return {updates: null, failed: !cancellable?.is_cancelled()};
    }

    try {
        await callDbus(
            PK_BUS_NAME,
            txPath,
            PK_TX_IFACE,
            'SetHints',
            {
                bus: systemBus,
                parameters: new GLib.Variant('(as)', [PK_OFFLINE_HINTS]),
                timeoutMs: pkCreateTimeoutMs,
                cancellable,
            }
        );
    } catch {
        if (cancellable?.is_cancelled())
            cancelTransaction();
        return {updates: null, failed: !cancellable?.is_cancelled()};
    }

    if (cancellable?.is_cancelled()) {
        cancelTransaction();
        return {updates: null, failed: false};
    }

    const updates = await new Promise(resolve => {
        const entries = [];
        let pkgSubId = 0;
        let errorSubId = 0;
        let finishSubId = 0;
        let timeoutId = 0;
        let cancelHandlerId = 0;
        let txError = false;
        let settled = false;

        const done = (result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (timeoutId) {
                try {
                    GLib.Source.remove(timeoutId);
                } catch {
                    // Source already removed
                }
                timeoutId = 0;
            }
            if (pkgSubId) {
                try {
                    systemBus.signal_unsubscribe(pkgSubId);
                } catch {
                    // Already unsubscribed
                }
                pkgSubId = 0;
            }
            if (errorSubId) {
                try {
                    systemBus.signal_unsubscribe(errorSubId);
                } catch {
                    // Already unsubscribed
                }
                errorSubId = 0;
            }
            if (finishSubId) {
                try {
                    systemBus.signal_unsubscribe(finishSubId);
                } catch {
                    // Already unsubscribed
                }
                finishSubId = 0;
            }
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler(cancellable, id, inCancelCallback);
            }
            resolve(result);
        };

        if (cancellable?.is_cancelled()) {
            cancelTransaction();
            done(null, false);
            return;
        }

        pkgSubId = systemBus.signal_subscribe(
            PK_BUS_NAME,
            PK_TX_IFACE,
            'Package',
            txPath,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (settled || cancellable?.is_cancelled())
                    return;
                try {
                    const [, packageId, summary] = params.deepUnpack();
                    entries.push({packageId, summary});
                } catch {
                    // Ignore malformed signal payload
                }
            }
        );

        errorSubId = systemBus.signal_subscribe(
            PK_BUS_NAME,
            PK_TX_IFACE,
            'ErrorCode',
            txPath,
            null,
            Gio.DBusSignalFlags.NONE,
            () => {
                if (settled || cancellable?.is_cancelled())
                    return;
                txError = true;
            }
        );

        finishSubId = systemBus.signal_subscribe(
            PK_BUS_NAME,
            PK_TX_IFACE,
            'Finished',
            txPath,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (settled || cancellable?.is_cancelled())
                    return;
                let exitCode = null;
                try {
                    const unpacked = params?.deepUnpack?.();
                    if (Array.isArray(unpacked) && unpacked.length > 0)
                        exitCode = unpacked[0];
                } catch {
                    exitCode = null;
                }
                if (txError || exitCode !== PK_EXIT_ENUM_SUCCESS) {
                    done(null, false);
                    return;
                }
                done(parsePackageKitUpdates(entries), false);
            }
        );

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                cancelTransaction();
                done(null, true);
            });
        }

        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, pkTimeoutMs, () => {
            timeoutId = 0;
            cancelTransaction();
            done(null, false);
            return GLib.SOURCE_REMOVE;
        });

        // GetUpdates(filter=0) reads the local PackageKit cache without network refresh
        callDbus(
            PK_BUS_NAME,
            txPath,
            PK_TX_IFACE,
            'GetUpdates',
            {
                bus: systemBus,
                parameters: new GLib.Variant('(t)', [0]),
                timeoutMs: pkGetUpdatesTimeoutMs,
                cancellable,
            }
        ).catch(() => done(null, false));
    });

    return {
        updates,
        failed: updates === null && !cancellable?.is_cancelled(),
    };
}

/**
 * Fallback cache-only package manager CLI query (never runs network refresh).
 *
 * @param {Gio.Cancellable|null} cancellable
 * @param {object} deps
 * @returns {Promise<{backend: string, updates: Map<string, object>, failed: boolean}>}
 */
async function queryDistroCliCacheOnly(cancellable = null, deps = {}) {
    const findProgram = deps.findProgramInPath ?? (name => GLib.find_program_in_path(name));
    const runCommand = deps.execCommandFn ?? execCommandWithEnv;
    let attempted = false;

    if (cancellable?.is_cancelled())
        return {backend: 'local-only', updates: new Map(), failed: false};

    if (findProgram('apt')) {
        attempted = true;
        try {
            const res = await runCommand(
                ['apt', 'list', '--upgradable'],
                {cancellable, timeoutMs: 8000, env: CLI_LOCALE_ENV}
            );
            if (res.ok)
                return {backend: 'apt', updates: parseAptUpgradable(res.stdout), failed: false};
        } catch {
            // Fall through
        }
    }

    if (cancellable?.is_cancelled())
        return {backend: 'local-only', updates: new Map(), failed: false};

    if (findProgram('dnf')) {
        attempted = true;
        try {
            // dnf check-update exits with 100 when updates are available, 0 when none
            const res = await runCommand(
                ['dnf', 'check-update', '--cacheonly', '-q'],
                {cancellable, timeoutMs: 8000, env: CLI_LOCALE_ENV}
            );
            if (res.exitStatus === 0 || res.exitStatus === 100)
                return {backend: 'dnf', updates: parseDnfCheckUpdate(res.stdout), failed: false};
        } catch {
            // Fall through
        }
    }

    if (cancellable?.is_cancelled())
        return {backend: 'local-only', updates: new Map(), failed: false};

    if (findProgram('pacman')) {
        attempted = true;
        try {
            const res = await runCommand(
                ['pacman', '-Qu'],
                {cancellable, timeoutMs: 6000, env: CLI_LOCALE_ENV}
            );
            // pacman -Qu exits 0 when updates exist, 1 when up to date
            if (res.exitStatus === 0 || res.exitStatus === 1)
                return {backend: 'pacman', updates: parsePacmanQu(res.stdout), failed: false};
        } catch {
            // Fall through
        }
    }

    if (cancellable?.is_cancelled())
        return {backend: 'local-only', updates: new Map(), failed: false};

    if (findProgram('zypper')) {
        attempted = true;
        try {
            const res = await runCommand(
                ['zypper', '--non-interactive', '--no-refresh', 'list-updates'],
                {cancellable, timeoutMs: 8000, env: CLI_LOCALE_ENV}
            );
            if (res.ok)
                return {backend: 'zypper', updates: parseZypperUpdates(res.stdout), failed: false};
        } catch {
            // Fall through
        }
    }

    return {backend: 'local-only', updates: new Map(), failed: attempted && !cancellable?.is_cancelled()};
}

/**
 * Probes installed binary version strings asynchronously in parallel.
 *
 * @param {Array<object>} specs
 * @param {Record<string, boolean>} installedBinaries
 * @param {Gio.Cancellable|null} cancellable
 * @param {object} deps
 * @returns {Promise<Record<string, string|null>>}
 */
async function probeLocalVersions(specs, installedBinaries, cancellable = null, deps = {}) {
    const runCommand = deps.execCommandFn ?? execCommand;
    const versions = {};
    const tasks = specs.map(async spec => {
        if (cancellable?.is_cancelled()) {
            versions[spec.id] = null;
            return;
        }
        const bin = installedBinaries[spec.binary]
            ? spec.binary
            : (spec.fallbackBinary && installedBinaries[spec.fallbackBinary] ? spec.fallbackBinary : null);
        if (!bin || !spec.versionArgs) {
            versions[spec.id] = null;
            return;
        }
        try {
            const res = await runCommand([bin, ...spec.versionArgs], {cancellable, timeoutMs: 3000});
            const firstLine = (res.stdout || res.stderr || '').split(/\r?\n/).find(l => l.trim()) ?? '';
            versions[spec.id] = firstLine.trim() || null;
        } catch {
            versions[spec.id] = null;
        }
    });

    await Promise.all(tasks);
    return versions;
}

/**
 * Detects which binaries from `specs` are present on PATH (idle-scheduled,
 * cancellable without leaking pending idle sources).
 *
 * @param {Array<object>} specs
 * @param {Gio.Cancellable|null} [cancellable=null]
 * @param {(name: string) => string|null} [findProgramInPath]
 * @returns {Promise<Record<string, boolean>>}
 */
function detectSpecBinaries(
    specs,
    cancellable = null,
    findProgramInPath = name => GLib.find_program_in_path(name)
) {
    if (cancellable?.is_cancelled())
        return Promise.resolve({});

    const names = new Set();
    for (const spec of specs) {
        names.add(spec.binary);
        if (spec.fallbackBinary)
            names.add(spec.fallbackBinary);
        if (spec.requiresBinary)
            names.add(spec.requiresBinary);
    }
    const list = Array.from(names);
    const found = {};
    let idx = 0;

    return new Promise(resolve => {
        let idleId = 0;
        let cancelHandlerId = 0;
        let settled = false;

        const finish = (result, inCancelCallback = false) => {
            if (settled)
                return;
            settled = true;
            if (idleId) {
                try {
                    GLib.Source.remove(idleId);
                } catch {
                    // Source already removed
                }
                idleId = 0;
            }
            if (cancelHandlerId) {
                const id = cancelHandlerId;
                cancelHandlerId = 0;
                disconnectCancellableHandler(cancellable, id, inCancelCallback);
            }
            resolve(result);
        };

        if (cancellable) {
            cancelHandlerId = cancellable.connect(() => {
                finish({}, true);
            });
        }

        idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (settled || cancellable?.is_cancelled()) {
                idleId = 0;
                finish({}, false);
                return GLib.SOURCE_REMOVE;
            }
            const end = Math.min(idx + 4, list.length);
            for (; idx < end; idx++)
                found[list[idx]] = Boolean(findProgramInPath(list[idx]));
            if (idx < list.length)
                return GLib.SOURCE_CONTINUE;
            idleId = 0;
            finish(found, false);
            return GLib.SOURCE_REMOVE;
        });
    });
}

export class PackageUpdateService {
    /**
     * @param {object} [options] Optional dependency overrides (primarily for testing).
     * @param {Gio.DBusConnection|null} [options.systemBus] Custom system D-Bus connection.
     * @param {typeof dbusCall} [options.dbusCallFn] Custom async D-Bus call function.
     * @param {typeof execCommand} [options.execCommandFn] Custom async subprocess runner.
     * @param {(name: string) => string|null} [options.findProgramInPath] Custom PATH lookup.
     * @param {number} [options.pkTimeoutMs] PackageKit total wait timeout in ms.
     * @param {number} [options.pkCreateTimeoutMs] PackageKit CreateTransaction timeout in ms.
     * @param {number} [options.pkGetUpdatesTimeoutMs] PackageKit GetUpdates timeout in ms.
     * @param {(argv: string[]) => void} [options.spawnDetached] Custom detached process spawner.
     */
    constructor(options = {}) {
        const hasSystemBus = Object.prototype.hasOwnProperty.call(options, 'systemBus');
        this._deps = {
            getSystemBus: hasSystemBus ? () => options.systemBus : () => Gio.DBus.system,
            dbusCallFn: options.dbusCallFn ?? dbusCall,
            execCommandFn: options.execCommandFn ?? execCommandWithEnv,
            findProgramInPath: options.findProgramInPath ?? (name => GLib.find_program_in_path(name)),
            pkTimeoutMs: options.pkTimeoutMs ?? DEFAULT_PK_TOTAL_TIMEOUT_MS,
            pkCreateTimeoutMs: options.pkCreateTimeoutMs ?? DEFAULT_PK_CREATE_TIMEOUT_MS,
            pkGetUpdatesTimeoutMs: options.pkGetUpdatesTimeoutMs ?? DEFAULT_PK_GET_UPDATES_TIMEOUT_MS,
            getCacheTimestampSec: options.getCacheTimestampSec ?? null,
            nowSec: options.nowSec ?? (() => Math.floor(Date.now() / 1000)),
            spawnDetached: options.spawnDetached ?? (argv => {
                const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
                launcher.spawnv(argv);
            }),
        };
    }

    /**
     * Checks local CLI tool availability, versions, and cache-only package
     * updates for the given tool specs.
     *
     * @param {Array<object>} [specs=SECURITY_TOOL_SPECS]
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{backend: string, reports: Array<object>, pendingCount: number, securityPendingCount: number, checkedAt: number, offline: boolean, cacheQueryFailed: boolean, cacheAgeSeconds: number|null, cacheStale: boolean, cacheHint: string}>}
     */
    async checkSpecs(specs = SECURITY_TOOL_SPECS, cancellable = null) {
        if (!Array.isArray(specs) || specs.length === 0 || cancellable?.is_cancelled())
            return createEmptyResult();

        const installedBinaries = await detectSpecBinaries(
            specs,
            cancellable,
            this._deps.findProgramInPath
        );
        if (cancellable?.is_cancelled())
            return createEmptyResult();

        const [installedVersions, pkResult] = await Promise.all([
            probeLocalVersions(specs, installedBinaries, cancellable, this._deps),
            queryPackageKitCacheOnly(cancellable, this._deps),
        ]);
        if (cancellable?.is_cancelled())
            return createEmptyResult();

        let backend = 'packagekit';
        let pendingUpdates = pkResult.updates;
        let cacheQueryFailed = false;

        if (!pendingUpdates) {
            const fallback = await queryDistroCliCacheOnly(cancellable, this._deps);
            if (cancellable?.is_cancelled())
                return createEmptyResult();
            backend = fallback.backend;
            pendingUpdates = fallback.updates;
            cacheQueryFailed = backend === 'local-only' && (pkResult.failed || fallback.failed);
        }

        const checkedAt = this._deps.nowSec();
        const cacheAgeSeconds = await probeCacheAgeSeconds(backend, checkedAt, cancellable, this._deps);
        if (cancellable?.is_cancelled())
            return createEmptyResult();

        const cacheStale = cacheAgeSeconds !== null && cacheAgeSeconds >= WEEKLY_CHECK_INTERVAL_SEC;
        const cacheHint = buildCacheHint({
            backend,
            cacheQueryFailed,
            cacheAgeSeconds,
            cacheStale,
        });

        const reports = evaluateToolUpdateStatus(specs, {
            installedBinaries,
            installedVersions,
            pendingUpdates,
        });

        const pendingCount = reports.filter(
            r => r.status === 'update-available' || r.status === 'outdated-floor'
        ).length;
        const securityPendingCount = reports.filter(
            r => r.securitySensitive && (r.status === 'update-available' || r.status === 'outdated-floor')
        ).length;

        return {
            backend,
            reports,
            pendingCount,
            securityPendingCount,
            checkedAt,
            offline: true,
            cacheQueryFailed,
            cacheAgeSeconds,
            cacheStale,
            cacheHint,
        };
    }

    /**
     * Checks all declared CLI dependencies for a specific Nomon extension UUID.
     *
     * @param {string} uuid
     * @param {Gio.Cancellable|null} [cancellable=null]
     */
    async checkForExtension(uuid, cancellable = null) {
        const specs = getDependenciesForExtension(uuid);
        return this.checkSpecs(specs, cancellable);
    }

    /**
     * Detects the preferred graphical software updater available on PATH
     * (GNOME Software first, then Ubuntu's update-manager fallback).
     *
     * @returns {{id: string, binary: string, path: string, argv: string[]}|null}
     */
    detectSoftwareUpdater() {
        for (const candidate of SOFTWARE_UPDATER_CANDIDATES) {
            const bin = this._deps.findProgramInPath(candidate.binary);
            if (bin) {
                return {
                    id: candidate.id,
                    binary: candidate.binary,
                    path: bin,
                    argv: [bin, ...candidate.args],
                };
            }
        }
        return null;
    }

    /**
     * Launches GNOME Software on the Updates page or falls back to Ubuntu's
     * Software Updater (`update-manager`) if installed.
     *
     * @returns {boolean} True if an updater was launched, false otherwise.
     */
    openSoftwareUpdates() {
        for (const candidate of SOFTWARE_UPDATER_CANDIDATES) {
            const bin = this._deps.findProgramInPath(candidate.binary);
            if (!bin)
                continue;

            try {
                this._deps.spawnDetached([bin, ...candidate.args]);
                return true;
            } catch {
                // Fall through to next available updater candidate
            }
        }
        return false;
    }
}
