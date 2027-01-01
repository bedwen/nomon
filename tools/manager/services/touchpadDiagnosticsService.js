/**
 * tools/manager/services/touchpadDiagnosticsService.js
 *
 * Asynchronous, read-only setup diagnostics service for Nomon Touchpad inside
 * Nomon Manager. Verifies the optional udev rule file, current user membership
 * in `nomon-touchpad`, and runs a one-shot `evdev_helper.py` `probe` using
 * isolated `python3 -I -u -B` with explicit argv arrays, timeout, and
 * Gio.Cancellable cleanup.
 *
 * Guardrails:
 * - Zero synchronous I/O.
 * - Zero shell command strings.
 * - Zero privilege escalation (`sudo`/`pkexec`).
 * - Zero live capture sessions (one-shot `probe` + `quit` only).
 * - Zero UI imports.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    disconnectCancellableHandler,
    execCommand,
    isSafeRegularFileAsync,
} from '../../../shared/async.js';
import {
    TOUCHPAD_UDEV_GROUP_NAME,
    TOUCHPAD_UDEV_RULE_PATH,
} from '../logic/touchpadDiagnosticsLogic.js';

export const DEFAULT_DIAGNOSTICS_TIMEOUT_MS = 4000;
const TOUCHPAD_UUID = 'touchpad@nomon.local';

function isCancelledError(err) {
    return Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
}

function isTimeoutError(err) {
    return Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT));
}

/**
 * Parse NDJSON lines from `evdev_helper.py` stdout and extract the `probe` payload.
 *
 * @param {string} stdout
 * @returns {object|null}
 */
export function parseTouchpadProbeStdout(stdout) {
    if (typeof stdout !== 'string' || !stdout.trim())
        return null;

    const lines = stdout.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line)
            continue;
        try {
            const msg = JSON.parse(line);
            if (msg && typeof msg === 'object' && msg.type === 'probe')
                return msg;
        } catch {
            // Ignore malformed lines
        }
    }
    return null;
}

/**
 * Run a one-shot `probe` against `evdev_helper.py` using `python3 -I -u -B`
 * with explicit argv array, timeout, and linked Gio.Cancellable cleanup.
 *
 * @param {string} helperPath
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @param {number} [options.timeoutMs=DEFAULT_DIAGNOSTICS_TIMEOUT_MS]
 * @returns {Promise<{ok: boolean, stdout: string, stderr: string, timedOut: boolean}>}
 */
async function defaultRunHelperProbe(
    helperPath,
    {cancellable = null, timeoutMs = DEFAULT_DIAGNOSTICS_TIMEOUT_MS} = {}
) {
    if (cancellable?.is_cancelled()) {
        throw new Gio.IOErrorEnum({
            code: Gio.IOErrorEnum.CANCELLED,
            message: 'Touchpad probe cancelled before spawn',
        });
    }

    const launcher = new Gio.SubprocessLauncher({
        flags:
            Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_PIPE,
    });

    const proc = launcher.spawnv(['python3', '-I', '-u', '-B', helperPath]);
    const internalCancellable = new Gio.Cancellable();
    let timedOut = false;
    let timeoutId = 0;
    let cancelHandlerId = 0;
    let cancelledViaCallback = false;

    const abortProcess = () => {
        try {
            proc.force_exit();
        } catch {
            // Process already exited
        }
        try {
            internalCancellable.cancel();
        } catch {
            // Already cancelled
        }
    };

    if (cancellable) {
        cancelHandlerId = cancellable.connect(() => {
            cancelledViaCallback = true;
            abortProcess();
        });
    }

    const clampedTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0
        ? Math.ceil(timeoutMs)
        : DEFAULT_DIAGNOSTICS_TIMEOUT_MS;
    timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, clampedTimeout, () => {
        timeoutId = 0;
        timedOut = true;
        abortProcess();
        return GLib.SOURCE_REMOVE;
    });

    try {
        const [stdout, stderr] = await proc.communicate_utf8_async(
            '{"cmd":"probe"}\n{"cmd":"quit"}\n',
            internalCancellable
        );
        return {
            ok: proc.get_successful(),
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            timedOut: false,
        };
    } catch (err) {
        if (timedOut) {
            return {
                ok: false,
                stdout: '',
                stderr: '',
                timedOut: true,
            };
        }
        if (cancellable?.is_cancelled() || isCancelledError(err))
            throw err;
        throw err;
    } finally {
        if (timeoutId) {
            GLib.Source.remove(timeoutId);
            timeoutId = 0;
        }
        if (cancelHandlerId) {
            const id = cancelHandlerId;
            cancelHandlerId = 0;
            disconnectCancellableHandler(cancellable, id, cancelledViaCallback);
        }
    }
}

export class TouchpadDiagnosticsService {
    /**
     * @param {object} [options]
     * @param {string|null} [options.rootDir=null]
     * @param {string} [options.rulePath=TOUCHPAD_UDEV_RULE_PATH]
     * @param {string} [options.groupName=TOUCHPAD_UDEV_GROUP_NAME]
     * @param {string[]|null} [options.helperCandidates=null]
     * @param {(path: string, cancellable: Gio.Cancellable|null) => Promise<boolean>} [options.checkFileExists]
     * @param {(argv: string[], opts?: object) => Promise<{ok: boolean, stdout: string, stderr: string}>} [options.exec]
     * @param {(helperPath: string, opts?: object) => Promise<{ok: boolean, stdout: string, stderr: string, timedOut?: boolean}>} [options.runHelperProbe]
     * @param {() => string} [options.getUserName]
     * @param {() => string} [options.getUserDataDir]
     * @param {number} [options.timeoutMs=DEFAULT_DIAGNOSTICS_TIMEOUT_MS]
     */
    constructor({
        rootDir = null,
        rulePath = TOUCHPAD_UDEV_RULE_PATH,
        groupName = TOUCHPAD_UDEV_GROUP_NAME,
        helperCandidates = null,
        checkFileExists = (path, cancellable) => isSafeRegularFileAsync(path, null, cancellable),
        exec = execCommand,
        runHelperProbe = defaultRunHelperProbe,
        getUserName = () => GLib.get_user_name(),
        getUserDataDir = () => GLib.get_user_data_dir(),
        timeoutMs = DEFAULT_DIAGNOSTICS_TIMEOUT_MS,
    } = {}) {
        this._rootDir = typeof rootDir === 'string' && rootDir.trim() ? rootDir.trim() : null;
        this._rulePath = rulePath;
        this._groupName = groupName;
        this._explicitHelperCandidates = Array.isArray(helperCandidates) ? [...helperCandidates] : null;
        this._checkFileExists = checkFileExists;
        this._exec = exec;
        this._runHelperProbe = runHelperProbe;
        this._getUserName = getUserName;
        this._getUserDataDir = getUserDataDir;
        this._timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0
            ? Math.ceil(timeoutMs)
            : DEFAULT_DIAGNOSTICS_TIMEOUT_MS;
    }

    /**
     * Build ordered candidate paths for `evdev_helper.py` (installed copy first,
     * local repository copy as fallback).
     *
     * @returns {string[]}
     */
    getHelperCandidates() {
        if (this._explicitHelperCandidates)
            return [...this._explicitHelperCandidates];

        const candidates = [];
        try {
            const dataDir = this._getUserDataDir();
            if (typeof dataDir === 'string' && dataDir.trim()) {
                candidates.push(GLib.build_filenamev([
                    dataDir.trim(),
                    'gnome-shell',
                    'extensions',
                    TOUCHPAD_UUID,
                    'helpers',
                    'evdev_helper.py',
                ]));
            }
        } catch {
            // Fall through to repo fallback
        }

        if (this._rootDir) {
            candidates.push(GLib.build_filenamev([
                this._rootDir,
                'extensions',
                'touchpad',
                'helpers',
                'evdev_helper.py',
            ]));
        }

        return candidates;
    }

    /**
     * Asynchronously locate an existing, regular, non-symlink `evdev_helper.py`.
     *
     * @param {Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<string|null>}
     */
    async resolveHelperPath(cancellable = null) {
        const candidates = this.getHelperCandidates();
        for (const candidate of candidates) {
            if (!candidate)
                continue;
            const exists = await this._checkFileExists(candidate, cancellable);
            if (exists)
                return candidate;
        }
        return null;
    }

    /**
     * Asynchronously check whether the current session (or configured user DB)
     * includes `this._groupName` via `id -nG` with zero shell invocation.
     *
     * @param {object} [options]
     * @param {Gio.Cancellable|null} [options.cancellable=null]
     * @param {number} [options.timeoutMs]
     * @returns {Promise<{inGroup: boolean, pendingRelogin: boolean}>}
     */
    async checkGroupMembership({cancellable = null, timeoutMs = this._timeoutMs} = {}) {
        let inGroup = false;
        let pendingRelogin = false;

        try {
            const currentRes = await this._exec(['id', '-nG'], {cancellable, timeoutMs});
            if (currentRes?.ok && typeof currentRes.stdout === 'string') {
                const groups = currentRes.stdout.trim().split(/\s+/).filter(Boolean);
                inGroup = groups.includes(this._groupName);
            }
        } catch (err) {
            if (isCancelledError(err))
                throw err;
        }

        if (!inGroup) {
            let userName = '';
            try {
                const rawUser = this._getUserName();
                userName = typeof rawUser === 'string' ? rawUser.trim() : '';
            } catch {
                userName = '';
            }
            if (userName) {
                try {
                    const dbRes = await this._exec(['id', '-nG', userName], {cancellable, timeoutMs});
                    if (dbRes?.ok && typeof dbRes.stdout === 'string') {
                        const dbGroups = dbRes.stdout.trim().split(/\s+/).filter(Boolean);
                        pendingRelogin = dbGroups.includes(this._groupName);
                    }
                } catch (err) {
                    if (isCancelledError(err))
                        throw err;
                }
            }
        }

        return {inGroup, pendingRelogin};
    }

    /**
     * Run full asynchronous read-only Touchpad setup diagnostics.
     *
     * @param {object} [options]
     * @param {Gio.Cancellable|null} [options.cancellable=null]
     * @param {number} [options.timeoutMs]
     * @returns {Promise<object>}
     */
    async diagnose({cancellable = null, timeoutMs = this._timeoutMs} = {}) {
        if (cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Touchpad diagnostics cancelled',
            });
        }

        const [ruleInstalled, groupInfo, helperPath] = await Promise.all([
            this._checkFileExists(this._rulePath, cancellable).catch(err => {
                if (isCancelledError(err))
                    throw err;
                return false;
            }),
            this.checkGroupMembership({cancellable, timeoutMs}),
            this.resolveHelperPath(cancellable),
        ]);

        const base = {
            ruleInstalled: Boolean(ruleInstalled),
            rulePath: this._rulePath,
            inGroup: Boolean(groupInfo.inGroup),
            pendingRelogin: Boolean(groupInfo.pendingRelogin),
            groupName: this._groupName,
            helperFound: Boolean(helperPath),
            helperPath: helperPath ?? null,
        };

        if (!helperPath) {
            return {
                ...base,
                probe: {
                    status: 'missing-helper',
                    accessible: false,
                    deviceName: null,
                    foundNodes: 0,
                    aspectRatio: null,
                    reason: 'missing-helper',
                    errorDetail: null,
                },
            };
        }

        try {
            const res = await this._runHelperProbe(helperPath, {cancellable, timeoutMs});
            if (res?.timedOut) {
                return {
                    ...base,
                    probe: {
                        status: 'timeout',
                        accessible: false,
                        deviceName: null,
                        foundNodes: 0,
                        aspectRatio: null,
                        reason: 'timeout',
                        errorDetail: null,
                    },
                };
            }

            const parsed = parseTouchpadProbeStdout(res?.stdout ?? '');
            if (parsed) {
                const reason = typeof parsed.reason === 'string' && parsed.reason
                    ? parsed.reason
                    : (parsed.accessible ? 'ok' : 'error');
                return {
                    ...base,
                    probe: {
                        status: reason,
                        accessible: Boolean(parsed.accessible),
                        deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : null,
                        foundNodes: Number.isInteger(parsed.foundNodes) ? parsed.foundNodes : 0,
                        aspectRatio: Number.isFinite(parsed.aspectRatio) ? parsed.aspectRatio : null,
                        reason,
                        errorDetail: null,
                    },
                };
            }

            const stderr = typeof res?.stderr === 'string' ? res.stderr.trim() : '';
            return {
                ...base,
                probe: {
                    status: 'error',
                    accessible: false,
                    deviceName: null,
                    foundNodes: 0,
                    aspectRatio: null,
                    reason: 'error',
                    errorDetail: stderr || 'Helper exited without a probe response',
                },
            };
        } catch (err) {
            if (isCancelledError(err))
                throw err;
            if (isTimeoutError(err)) {
                return {
                    ...base,
                    probe: {
                        status: 'timeout',
                        accessible: false,
                        deviceName: null,
                        foundNodes: 0,
                        aspectRatio: null,
                        reason: 'timeout',
                        errorDetail: null,
                    },
                };
            }
            return {
                ...base,
                probe: {
                    status: 'error',
                    accessible: false,
                    deviceName: null,
                    foundNodes: 0,
                    aspectRatio: null,
                    reason: 'error',
                    errorDetail: err?.message ? String(err.message) : String(err),
                },
            };
        }
    }
}
