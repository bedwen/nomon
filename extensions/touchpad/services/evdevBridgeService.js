/**
 * extensions/touchpad/services/evdevBridgeService.js
 *
 * Manages the hardened Python evdev helper subprocess with bounded NDJSON
 * framing, serialized async pipe writes, open-on-demand capture control,
 * warm-idle reaping, and immediate teardown on screen lock or disable.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    MAX_NDJSON_LINE_BYTES,
    NdjsonChunkFramer,
    parseHelperMessage,
} from '../logic/ndjsonParser.js';

const DEFAULT_WARM_IDLE_SECONDS = 30;
const textEncoder = new TextEncoder();

export class EvdevBridgeService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} options
     * @param {string} options.helperPath
     * @param {(frame: object) => void} [options.onFrame]
     * @param {() => void} [options.onReset]
     * @param {(status: object) => void} [options.onStatus]
     * @param {(probeResult: object) => void} [options.onProbe]
     * @param {(reason: string) => void} [options.onError]
     * @param {number} [options.warmIdleSeconds=30]
     */
    constructor(
        tracker,
        {
            helperPath,
            onFrame = null,
            onReset = null,
            onStatus = null,
            onProbe = null,
            onError = null,
            warmIdleSeconds = DEFAULT_WARM_IDLE_SECONDS,
        } = {}
    ) {
        this._tracker = tracker;
        this._helperPath = typeof helperPath === 'string' ? helperPath : '';
        this._onFrame = onFrame;
        this._onReset = onReset;
        this._onStatus = onStatus;
        this._onProbe = onProbe;
        this._onError = onError;
        this._warmIdleSeconds = Number.isFinite(warmIdleSeconds) && warmIdleSeconds > 0
            ? Math.ceil(warmIdleSeconds)
            : DEFAULT_WARM_IDLE_SECONDS;

        this._proc = null;
        this._stdinPipe = null;
        this._stdoutPipe = null;
        this._cancellable = null;
        this._framer = new NdjsonChunkFramer(MAX_NDJSON_LINE_BYTES);
        this._writeQueue = [];
        this._writing = false;
        this._reaperTimerId = 0;
        this._capturing = false;
        this._generation = 0;
        this._disposed = false;

        if (Main.sessionMode && typeof Main.sessionMode.connect === 'function') {
            this._tracker.connect(Main.sessionMode, 'updated', () => {
                if (Main.sessionMode.isLocked)
                    this.terminateHelper();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this.terminateHelper();
            this._onFrame = null;
            this._onReset = null;
            this._onStatus = null;
            this._onProbe = null;
            this._onError = null;
        });
    }

    /**
     * Start Layer 1 evdev capture, spawning the helper subprocess if needed.
     * @returns {boolean}
     */
    startCapture() {
        if (this._disposed || Main.sessionMode?.isLocked)
            return false;

        this._clearReaperTimer();
        this._capturing = true;

        if (!this._ensureHelperSpawned()) {
            this._capturing = false;
            return false;
        }

        this._sendCommand({cmd: 'start'});
        return true;
    }

    /**
     * Stop active evdev capture immediately (closing /dev/input/event*) and arm
     * the warm-idle reaper so the idle helper exits cleanly after warmIdleSeconds.
     */
    stopCapture() {
        this._capturing = false;

        if (!this._proc) {
            this._clearReaperTimer();
            return;
        }

        this._sendCommand({cmd: 'stop'});
        this._armReaperTimer();
    }

    /**
     * Probe available touchpad nodes asynchronously via the helper subprocess.
     * @returns {boolean}
     */
    probe() {
        if (this._disposed || Main.sessionMode?.isLocked)
            return false;

        this._clearReaperTimer();

        if (!this._ensureHelperSpawned())
            return false;

        this._sendCommand({cmd: 'probe'});
        if (!this._capturing)
            this._armReaperTimer();
        return true;
    }

    /**
     * Immediately terminate the helper subprocess, cancel pending async I/O,
     * and release pipe streams. Safe to call repeatedly.
     */
    terminateHelper() {
        this._generation += 1;
        this._capturing = false;
        this._clearReaperTimer();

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

    _clearReaperTimer() {
        if (this._reaperTimerId) {
            this._tracker?.removeSource?.(this._reaperTimerId);
            this._reaperTimerId = 0;
        }
    }

    _armReaperTimer() {
        this._clearReaperTimer();
        if (this._disposed || !this._proc)
            return;

        this._reaperTimerId = this._tracker.timeoutSeconds(this._warmIdleSeconds, () => {
            this._reaperTimerId = 0;
            this.terminateHelper();
            return false;
        });
    }

    _ensureHelperSpawned() {
        if (this._proc)
            return true;

        if (!this._helperPath) {
            this._onError?.('missing-helper-path');
            return false;
        }

        const flags =
            Gio.SubprocessFlags.STDIN_PIPE |
            Gio.SubprocessFlags.STDOUT_PIPE |
            Gio.SubprocessFlags.STDERR_SILENCE;

        let proc;
        try {
            const launcher = new Gio.SubprocessLauncher({flags});
            proc = launcher.spawnv(['python3', '-I', '-u', '-B', this._helperPath]);
        } catch {
            this._onError?.('spawn-failed');
            return false;
        }

        const stdinPipe = proc.get_stdin_pipe();
        const stdoutPipe = proc.get_stdout_pipe();
        if (!stdinPipe || !stdoutPipe) {
            try {
                proc.force_exit();
            } catch {
                // Already exited
            }
            this._onError?.('pipe-unavailable');
            return false;
        }

        this._generation += 1;
        const gen = this._generation;
        const cancellable = this._tracker.createCancellable();

        this._proc = proc;
        this._stdinPipe = stdinPipe;
        this._stdoutPipe = stdoutPipe;
        this._cancellable = cancellable;
        this._writeQueue = [];
        this._writing = false;
        this._framer.reset();

        this._scheduleRead(gen);
        return true;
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
                    const wasCapturing = this._capturing;
                    this.terminateHelper();
                    this._onError?.('read-failed');
                    if (wasCapturing)
                        this._onStatus?.({type: 'status', layer: 2, reason: 'helper-exited'});
                    return;
                }

                if (!gbytes || gbytes.get_size() === 0) {
                    const wasCapturing = this._capturing;
                    this.terminateHelper();
                    if (wasCapturing)
                        this._onStatus?.({type: 'status', layer: 2, reason: 'helper-exited'});
                    return;
                }

                const chunk = gbytes.get_data();
                const {lines, overflow} = this._framer.push(chunk);

                if (overflow) {
                    this.terminateHelper();
                    this._onError?.('protocol-overflow');
                    return;
                }

                for (const line of lines) {
                    if (this._disposed || gen !== this._generation)
                        return;
                    this._handleLine(line);
                }

                this._scheduleRead(gen);
            }
        );
    }

    _handleLine(line) {
        const msg = parseHelperMessage(line);
        if (!msg)
            return;

        switch (msg.type) {
        case 'frame':
            this._onFrame?.(msg);
            break;
        case 'reset':
            this._onReset?.();
            break;
        case 'status':
            this._onStatus?.(msg);
            break;
        case 'probe':
            this._onProbe?.(msg);
            break;
        case 'error':
            this._onError?.(msg.reason);
            break;
        case 'ready':
        default:
            break;
        }
    }

    _sendCommand(payload) {
        if (this._disposed || !this._stdinPipe || !this._cancellable)
            return;

        const encoded = textEncoder.encode(`${JSON.stringify(payload)}\n`);
        this._writeQueue.push(encoded);
        if (!this._writing)
            this._flushWriteQueue(this._generation);
    }

    _flushWriteQueue(gen) {
        if (this._disposed || gen !== this._generation || !this._stdinPipe || !this._cancellable) {
            this._writing = false;
            return;
        }

        if (this._writeQueue.length === 0) {
            this._writing = false;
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
                    const wasCapturing = this._capturing;
                    this.terminateHelper();
                    this._onError?.('write-failed');
                    if (wasCapturing)
                        this._onStatus?.({type: 'status', layer: 2, reason: 'helper-exited'});
                    return;
                }

                if (written <= 0) {
                    const wasCapturing = this._capturing;
                    this.terminateHelper();
                    this._onError?.('write-failed');
                    if (wasCapturing)
                        this._onStatus?.({type: 'status', layer: 2, reason: 'helper-exited'});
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
