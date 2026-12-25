/**
 * extensions/touchpad/services/evdevBridgeService.js
 *
 * Manages the hardened Python evdev helper subprocess with bounded NDJSON
 * framing, serialized async pipe writes, open-on-demand capture control,
 * warm-idle reaping, and immediate teardown on screen lock or disable.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {EvdevSubprocessClient} from './evdevSubprocessClient.js';

const DEFAULT_WARM_IDLE_SECONDS = 30;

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
        this._onFrame = onFrame;
        this._onReset = onReset;
        this._onStatus = onStatus;
        this._onProbe = onProbe;
        this._onError = onError;
        this._warmIdleSeconds = Number.isFinite(warmIdleSeconds) && warmIdleSeconds > 0
            ? Math.ceil(warmIdleSeconds)
            : DEFAULT_WARM_IDLE_SECONDS;

        this._reaperTimerId = 0;
        this._capturing = false;
        this._disposed = false;

        this._client = new EvdevSubprocessClient({
            helperPath,
            tracker,
            onMessage: msg => this._handleMessage(msg),
            onError: reason => this._onError?.(reason),
            onExit: reason => this._handleExit(reason),
        });

        if (Main.sessionMode && typeof Main.sessionMode.connect === 'function') {
            this._tracker.connect(Main.sessionMode, 'updated', () => {
                if (Main.sessionMode.isLocked)
                    this.terminateHelper();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._capturing = false;
            this._clearReaperTimer();
            this._client.dispose();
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

        if (!this._client.start()) {
            this._capturing = false;
            return false;
        }

        this._client.sendCommand({cmd: 'start'});
        return true;
    }

    /**
     * Stop active evdev capture immediately (closing /dev/input/event*) and arm
     * the warm-idle reaper so the idle helper exits cleanly after warmIdleSeconds.
     */
    stopCapture() {
        this._capturing = false;

        if (!this._client.running) {
            this._clearReaperTimer();
            return;
        }

        this._client.sendCommand({cmd: 'stop'});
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

        if (!this._client.start())
            return false;

        this._client.sendCommand({cmd: 'probe'});
        if (!this._capturing)
            this._armReaperTimer();
        return true;
    }

    /**
     * Immediately terminate the helper subprocess, cancel pending async I/O,
     * and release pipe streams. Safe to call repeatedly.
     */
    terminateHelper() {
        this._capturing = false;
        this._clearReaperTimer();
        this._client.terminate();
    }

    _clearReaperTimer() {
        if (this._reaperTimerId) {
            this._tracker?.removeSource?.(this._reaperTimerId);
            this._reaperTimerId = 0;
        }
    }

    _armReaperTimer() {
        this._clearReaperTimer();
        if (this._disposed || !this._client.running)
            return;

        this._reaperTimerId = this._tracker.timeoutSeconds(this._warmIdleSeconds, () => {
            this._reaperTimerId = 0;
            this.terminateHelper();
            return false;
        });
    }

    _handleExit(reason) {
        const wasCapturing = this._capturing;
        this._capturing = false;
        this._clearReaperTimer();
        if (wasCapturing && reason !== 'protocol-overflow')
            this._onStatus?.({type: 'status', layer: 2, reason: 'helper-exited'});
    }

    _handleMessage(msg) {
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
}
