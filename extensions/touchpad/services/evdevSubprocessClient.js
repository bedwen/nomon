/**
 * extensions/touchpad/services/evdevSubprocessClient.js
 *
 * Shell-free async subprocess client for the hardened Python evdev helper.
 * Owns isolated `python3 -I -u -B` spawn, serialized async stdin writes,
 * bounded NDJSON stdout framing, message parsing, and graceful or immediate
 * teardown. Safe to use from both GNOME Shell services and GTK 4 prefs.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    MAX_NDJSON_LINE_BYTES,
    NdjsonChunkFramer,
    parseHelperMessage,
} from '../logic/ndjsonParser.js';

const DEFAULT_GRACEFUL_STOP_MS = 150;
const NEGATIVE_AUTO_PROBE_REASONS = new Set(['permission-denied', 'no-touchpad']);
const textEncoder = new TextEncoder();

/**
 * Returns true when an evdev helper fallback reason indicates that Layer 1
 * physical capture is unavailable for the current session without user action.
 *
 * @param {unknown} reason
 * @returns {boolean}
 */
export function isNegativeAutoProbeReason(reason) {
    return typeof reason === 'string' && NEGATIVE_AUTO_PROBE_REASONS.has(reason);
}

/**
 * Session-scoped cache for negative `auto`-mode evdev probe outcomes so
 * opening the overlay does not respawn Python repeatedly when no touchpad
 * exists or `/dev/input/event*` access is denied.
 */
export class AutoModeProbeCache {
    constructor() {
        this._negativeReason = null;
    }

    /**
     * @returns {string|null}
     */
    get negativeReason() {
        return this._negativeReason;
    }

    /**
     * Whether `auto` mode should skip spawning the evdev helper for this session.
     *
     * @param {string} inputMode
     * @returns {boolean}
     */
    shouldSkipHelper(inputMode) {
        return inputMode === 'auto' && this._negativeReason !== null;
    }

    /**
     * Records a helper `status` message and reports whether the helper should
     * be terminated immediately rather than left idling for warm-idle reaping.
     *
     * @param {string} inputMode
     * @param {{layer?: number, reason?: string}|null} status
     * @returns {{shouldTerminateHelper: boolean, cachedNegative: boolean}}
     */
    recordStatus(inputMode, status) {
        if (status?.layer === 1) {
            this._negativeReason = null;
            return {shouldTerminateHelper: false, cachedNegative: false};
        }

        if (inputMode === 'auto' && status?.layer === 2 && isNegativeAutoProbeReason(status?.reason)) {
            this._negativeReason = status.reason;
            return {shouldTerminateHelper: true, cachedNegative: true};
        }

        return {shouldTerminateHelper: false, cachedNegative: false};
    }

    /**
     * Clears any cached negative result (e.g. on settings change or mode switch).
     */
    reset() {
        this._negativeReason = null;
    }
}

function defaultSpawnSubprocess(helperPath) {
    const launcher = new Gio.SubprocessLauncher({
        flags:
            Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_SILENCE,
    });
    return launcher.spawnv(['python3', '-I', '-u', '-B', helperPath]);
}

export class EvdevSubprocessClient {
    /**
     * @param {object} options
     * @param {string} options.helperPath
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
     * @param {(msg: object) => void} [options.onMessage=null]
     * @param {(reason: string) => void} [options.onError=null]
     * @param {(reason: string) => void} [options.onExit=null]
     * @param {(helperPath: string) => Gio.Subprocess} [options.spawnSubprocess=null]
     */
    constructor({
        helperPath = '',
        tracker = null,
        onMessage = null,
        onError = null,
        onExit = null,
        spawnSubprocess = null,
    } = {}) {
        this._helperPath = typeof helperPath === 'string' ? helperPath : '';
        this._tracker = tracker ?? null;
        this._onMessage = onMessage ?? null;
        this._onError = onError ?? null;
        this._onExit = onExit ?? null;
        this._spawnSubprocess = typeof spawnSubprocess === 'function'
            ? spawnSubprocess
            : defaultSpawnSubprocess;

        this._proc = null;
        this._stdinPipe = null;
        this._stdoutPipe = null;
        this._cancellable = null;
        this._framer = new NdjsonChunkFramer(MAX_NDJSON_LINE_BYTES);
        this._writeQueue = [];
        this._writing = false;
        this._stopping = false;
        this._graceTimerId = 0;
        this._generation = 0;
        this._disposed = false;
    }

    /**
     * Whether a live, non-stopping helper subprocess is currently running.
     *
     * @returns {boolean}
     */
    get running() {
        return this._proc !== null && !this._stopping && !this._disposed;
    }

    /**
     * Ensure the helper subprocess is spawned and reading NDJSON output.
     *
     * @returns {boolean}
     */
    start() {
        if (this._disposed)
            return false;

        if (this._proc && !this._stopping)
            return true;

        if (this._proc && this._stopping)
            this.terminate();

        if (!this._helperPath) {
            this._onError?.('missing-helper-path');
            return false;
        }

        let proc;
        try {
            proc = this._spawnSubprocess(this._helperPath);
        } catch {
            this._onError?.('spawn-failed');
            return false;
        }

        const stdinPipe = proc?.get_stdin_pipe?.() ?? null;
        const stdoutPipe = proc?.get_stdout_pipe?.() ?? null;
        if (!stdinPipe || !stdoutPipe) {
            try {
                proc?.force_exit?.();
            } catch {
                // Already exited
            }
            this._onError?.('pipe-unavailable');
            return false;
        }

        this._generation += 1;
        const gen = this._generation;
        const cancellable = this._tracker?.createCancellable
            ? this._tracker.createCancellable()
            : new Gio.Cancellable();

        this._proc = proc;
        this._stdinPipe = stdinPipe;
        this._stdoutPipe = stdoutPipe;
        this._cancellable = cancellable;
        this._writeQueue = [];
        this._writing = false;
        this._stopping = false;
        this._framer.reset();

        this._scheduleRead(gen);
        return true;
    }

    /**
     * Enqueue a JSON command line for serialized async writing to helper stdin.
     *
     * @param {object} payload
     * @returns {boolean}
     */
    sendCommand(payload) {
        if (this._disposed || this._stopping || !this._stdinPipe || !this._cancellable)
            return false;

        this._enqueueBytes(textEncoder.encode(`${JSON.stringify(payload)}\n`));
        return true;
    }

    /**
     * Stop the helper subprocess. When `graceful` is true, queues `{"cmd":"stop"}`
     * through the serialized write queue and tears down once flushed (or after
     * `graceTimeoutMs`). Otherwise terminates immediately.
     *
     * @param {object} [options]
     * @param {boolean} [options.graceful=false]
     * @param {number} [options.graceTimeoutMs=150]
     */
    stop({graceful = false, graceTimeoutMs = DEFAULT_GRACEFUL_STOP_MS} = {}) {
        if (!this._proc) {
            this._clearGraceTimer();
            return;
        }

        if (!graceful || this._stopping || !this._stdinPipe || !this._cancellable) {
            this.terminate();
            return;
        }

        this._stopping = true;
        const gen = this._generation;
        const timeoutMs = Number.isFinite(graceTimeoutMs) && graceTimeoutMs > 0
            ? Math.ceil(graceTimeoutMs)
            : DEFAULT_GRACEFUL_STOP_MS;

        this._clearGraceTimer();
        if (this._tracker?.timeout) {
            this._graceTimerId = this._tracker.timeout(timeoutMs, () => {
                this._graceTimerId = 0;
                if (gen === this._generation)
                    this.terminate();
                return false;
            });
        } else {
            this._graceTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                this._graceTimerId = 0;
                if (gen === this._generation)
                    this.terminate();
                return GLib.SOURCE_REMOVE;
            });
        }

        this._enqueueBytes(textEncoder.encode('{"cmd":"stop"}\n'));
    }

    /**
     * Immediately cancel pending async I/O, close streams, and force-exit the
     * helper subprocess. Safe to call repeatedly.
     */
    terminate() {
        this._generation += 1;
        this._stopping = false;
        this._clearGraceTimer();

        const cancellable = this._cancellable;
        const stdinPipe = this._stdinPipe;
        const stdoutPipe = this._stdoutPipe;
        const proc = this._proc;

        this._cancellable = null;
        this._stdinPipe = null;
        this._stdoutPipe = null;
        this._proc = null;
        this._writeQueue = [];
        this._writing = false;
        this._framer.reset();

        if (cancellable) {
            try {
                cancellable.cancel();
            } catch {
                // Already cancelled
            }
            this._tracker?.releaseCancellable?.(cancellable);
        }

        if (stdinPipe) {
            try {
                stdinPipe.close_async(GLib.PRIORITY_DEFAULT, null, null);
            } catch {
                // Best-effort stream close
            }
        }

        if (stdoutPipe) {
            try {
                stdoutPipe.close_async(GLib.PRIORITY_DEFAULT, null, null);
            } catch {
                // Best-effort stream close
            }
        }

        if (proc) {
            try {
                proc.force_exit();
            } catch {
                // Process already exited
            }
        }
    }

    /**
     * Permanently dispose this client and clear all callbacks.
     */
    dispose() {
        this._disposed = true;
        this.terminate();
        this._onMessage = null;
        this._onError = null;
        this._onExit = null;
    }

    _clearGraceTimer() {
        if (!this._graceTimerId)
            return;
        const id = this._graceTimerId;
        this._graceTimerId = 0;
        if (this._tracker?.removeSource)
            this._tracker.removeSource(id);
        else
            GLib.Source.remove(id);
    }

    _enqueueBytes(bytes) {
        this._writeQueue.push(bytes);
        if (!this._writing)
            this._flushWriteQueue(this._generation);
    }

    _scheduleRead(gen) {
        if (this._disposed || gen !== this._generation || !this._stdoutPipe || !this._cancellable)
            return;

        const stdoutPipe = this._stdoutPipe;
        const cancellable = this._cancellable;

        stdoutPipe.read_bytes_async(
            MAX_NDJSON_LINE_BYTES,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (stream, res) => {
                if (this._disposed || gen !== this._generation)
                    return;

                let gbytes;
                try {
                    gbytes = stream.read_bytes_finish(res);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    const wasStopping = this._stopping;
                    this.terminate();
                    if (!wasStopping) {
                        this._onError?.('read-failed');
                        this._onExit?.('read-failed');
                    }
                    return;
                }

                if (!gbytes || gbytes.get_size() === 0) {
                    const wasStopping = this._stopping;
                    this.terminate();
                    if (!wasStopping)
                        this._onExit?.('eof');
                    return;
                }

                if (this._stopping)
                    return;

                const chunk = gbytes.get_data();
                const {lines, overflow} = this._framer.push(chunk);

                if (overflow) {
                    this.terminate();
                    this._onError?.('protocol-overflow');
                    this._onExit?.('protocol-overflow');
                    return;
                }

                for (const line of lines) {
                    if (this._disposed || this._stopping || gen !== this._generation)
                        return;
                    const msg = parseHelperMessage(line);
                    if (msg)
                        this._onMessage?.(msg);
                }

                this._scheduleRead(gen);
            }
        );
    }

    _flushWriteQueue(gen) {
        if (this._disposed || gen !== this._generation || !this._stdinPipe || !this._cancellable) {
            this._writing = false;
            return;
        }

        if (this._writeQueue.length === 0) {
            this._writing = false;
            if (this._stopping)
                this.terminate();
            return;
        }

        this._writing = true;
        const nextBytes = this._writeQueue[0];
        const stdinPipe = this._stdinPipe;
        const cancellable = this._cancellable;

        stdinPipe.write_bytes_async(
            new GLib.Bytes(nextBytes),
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (stream, res) => {
                if (this._disposed || gen !== this._generation)
                    return;

                let written;
                try {
                    written = stream.write_bytes_finish(res);
                } catch (err) {
                    if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    const wasStopping = this._stopping;
                    this.terminate();
                    if (!wasStopping) {
                        this._onError?.('write-failed');
                        this._onExit?.('write-failed');
                    }
                    return;
                }

                if (written <= 0) {
                    const wasStopping = this._stopping;
                    this.terminate();
                    if (!wasStopping) {
                        this._onError?.('write-failed');
                        this._onExit?.('write-failed');
                    }
                    return;
                }

                if (written < nextBytes.length)
                    this._writeQueue[0] = nextBytes.subarray(written);
                else
                    this._writeQueue.shift();

                this._flushWriteQueue(gen);
            }
        );
    }
}
