/**
 * services/systemStatsService.js
 *
 * Single responsibility: sample lightweight system metrics (CPU load, memory
 * usage, optional CPU temperature) straight from /proc and /sys.
 *
 * Cost model: a few hundred bytes of fully asynchronous reads every N seconds,
 * only while the feature is enabled AND the island is actually visible. There
 * are no subprocesses, no 3rd-party tools, and nothing runs while suspended.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {listDirectory, readTextFile} from '../lib/shared/async.js';

const WARMUP_DELAY_MS = 600;
const PREFERRED_HWMON_NAMES = ['k10temp', 'coretemp', 'zenpower', 'cpu_thermal'];
const PREFERRED_THERMAL_TYPES = ['x86_pkg_temp', 'cpu-thermal', 'cpu_thermal', 'acpitz'];

export class SystemStatsService {
    constructor(tracker, settings, onChange, {now = null} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onChange = onChange;
        this._now = typeof now === 'function'
            ? now
            : () => Math.floor(GLib.get_monotonic_time() / 1000);

        this._pollScope = null;
        this._intervalSeconds = 0;
        this._visible = true;
        this._suspended = false;
        this._locked = Boolean(Main.sessionMode?.isLocked);
        this._busy = false;
        this._active = false;
        this._lastSampleTimeMs = null;

        this._previousCpu = null;
        this._temperaturePath = null;
        this._temperatureResolved = false;

        this._snapshot = {cpu: null, memory: null, temperature: null};

        if (Main.sessionMode) {
            this._tracker.connect(Main.sessionMode, 'updated', () => {
                const locked = Boolean(Main.sessionMode.isLocked);
                if (this._locked === locked)
                    return;

                this._locked = locked;
                this.sync();
            });
        }

        this._tracker.connect(this._settings, 'changed::show-system-stats', () => {
            this.sync();
        });

        this._tracker.addCleanup(() => this._stop());
    }

    /**
     * Re-reads user preferences and starts/stops/retunes sampling accordingly.
     */
    sync() {
        const enabled = this._settings.get_boolean('show-system-stats');
        const interval = this._settings.get_int('stats-update-interval');
        this._locked = Boolean(Main.sessionMode?.isLocked);

        if (!enabled || !this._visible || this._suspended || this._locked) {
            this._stop();
            this._emit();
            return;
        }

        if (this._active && interval === this._intervalSeconds) {
            this._emit();
            return;
        }

        this._start(interval, {immediate: this._isSnapshotStale(interval)});
    }

    /**
     * Pauses periodic polling when compact stats are not visible (e.g.
     * micro-capsule, fullscreen-hidden, or expanded mode) and resumes cleanly
     * with an immediate refresh if the cached snapshot is stale, while
     * respecting the user's show-system-stats setting.
     */
    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this._visible === nextVisible && this._suspended === !nextVisible)
            return;

        this._visible = nextVisible;
        this._suspended = !nextVisible;
        this.sync();
    }

    /**
     * Pauses all sampling while the island is not visible (e.g. fullscreen).
     */
    setSuspended(suspended) {
        this.setVisible(!suspended);
    }

    _isSnapshotStale(intervalSeconds) {
        if (this._lastSampleTimeMs === null)
            return true;

        const intervalMs = Math.max(1, Math.round(intervalSeconds)) * 1000;
        return (this._now() - this._lastSampleTimeMs) >= intervalMs;
    }

    _start(intervalSeconds, {immediate = true} = {}) {
        this._stop();

        if (this._tracker.disposed)
            return;

        const scope = this._tracker.createScope();
        const cancellable = scope.createCancellable();
        const seconds = Math.max(1, Math.round(intervalSeconds));

        this._pollScope = scope;
        this._active = true;
        this._intervalSeconds = intervalSeconds;
        this._busy = false;

        if (immediate) {
            this._previousCpu = null;
            this._sample(scope, cancellable);

            // A second early sample provides the first CPU delta without a long "--" phase.
            scope.timeout(WARMUP_DELAY_MS, () => {
                this._sample(scope, cancellable);
                return false;
            });
        } else {
            this._emit();
        }

        let timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            if (scope.disposed || !this._active) {
                timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._sample(scope, cancellable);
            return GLib.SOURCE_CONTINUE;
        });

        scope.addCleanup(() => {
            if (timerId) {
                const id = timerId;
                timerId = 0;
                try {
                    GLib.Source.remove(id);
                } catch {
                    // Source already removed
                }
            }
        });
    }

    _stop() {
        this._active = false;
        this._intervalSeconds = 0;
        this._busy = false;

        if (this._pollScope) {
            this._pollScope.dispose();
            this._pollScope = null;
        }
    }

    async _sample(scope, cancellable) {
        if (this._busy || !this._active || scope.disposed || this._pollScope !== scope)
            return;

        this._busy = true;
        try {
            const wantTemperature = this._settings.get_boolean('stats-show-temperature');
            const [statText, memText, temperature] = await Promise.all([
                readTextFile('/proc/stat', cancellable),
                readTextFile('/proc/meminfo', cancellable),
                wantTemperature ? this._readTemperature(cancellable) : Promise.resolve(null),
            ]);

            if (!this._active || scope.disposed || this._pollScope !== scope)
                return;

            this._snapshot = {
                cpu: this._computeCpuLoad(statText),
                memory: this._computeMemoryUsage(memText),
                temperature,
            };
            this._lastSampleTimeMs = this._now();
            this._emit();
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn('[Nomon] System stats sampling failed:', err.message);
        } finally {
            if (this._pollScope === scope)
                this._busy = false;
        }
    }

    _computeCpuLoad(statText) {
        const line = statText.split('\n', 1)[0];
        const fields = line.trim().split(/\s+/).slice(1, 9).map(Number);
        if (fields.length < 5 || fields.some(Number.isNaN))
            return this._snapshot.cpu;

        const idle = fields[3] + (fields[4] ?? 0);
        const total = fields.reduce((sum, value) => sum + value, 0);

        const previous = this._previousCpu;
        this._previousCpu = {idle, total};
        if (!previous)
            return null;

        const deltaTotal = total - previous.total;
        const deltaIdle = idle - previous.idle;
        if (deltaTotal <= 0)
            return this._snapshot.cpu;

        return Math.max(0, Math.min(100, (1 - deltaIdle / deltaTotal) * 100));
    }

    _computeMemoryUsage(memText) {
        const totalMatch = memText.match(/^MemTotal:\s+(\d+)/m);
        const availableMatch = memText.match(/^MemAvailable:\s+(\d+)/m);
        if (!totalMatch || !availableMatch)
            return this._snapshot.memory;

        const total = Number(totalMatch[1]);
        const available = Number(availableMatch[1]);
        if (!total)
            return this._snapshot.memory;

        return Math.max(0, Math.min(100, ((total - available) / total) * 100));
    }

    async _isReadableTemperatureFile(path, cancellable) {
        try {
            const raw = (await readTextFile(path, cancellable)).trim();
            return raw.length > 0 && Number.isFinite(Number(raw));
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return false;
        }
    }

    async _resolveTemperaturePath(cancellable) {
        try {
            const entries = await listDirectory('/sys/class/hwmon', cancellable);
            for (const entry of entries) {
                try {
                    const name = (await readTextFile(`/sys/class/hwmon/${entry}/name`, cancellable)).trim();
                    if (!PREFERRED_HWMON_NAMES.includes(name))
                        continue;

                    const candidatePath = `/sys/class/hwmon/${entry}/temp1_input`;
                    if (await this._isReadableTemperatureFile(candidatePath, cancellable))
                        return candidatePath;
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    // Single hwmon entry failed to read; continue scanning remaining sensors
                }
            }
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            // hwmon not available; fall through to thermal zones
        }

        try {
            const entries = await listDirectory('/sys/class/thermal', cancellable);
            for (const entry of entries) {
                if (!entry.startsWith('thermal_zone'))
                    continue;
                try {
                    const type = (await readTextFile(`/sys/class/thermal/${entry}/type`, cancellable)).trim();
                    if (!PREFERRED_THERMAL_TYPES.includes(type))
                        continue;

                    const candidatePath = `/sys/class/thermal/${entry}/temp`;
                    if (await this._isReadableTemperatureFile(candidatePath, cancellable))
                        return candidatePath;
                } catch (err) {
                    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        throw err;
                    // Single thermal zone failed to read; continue scanning remaining zones
                }
            }
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            // No usable thermal zone
        }

        return null;
    }

    async _readTemperature(cancellable) {
        if (!this._temperatureResolved) {
            this._temperaturePath = await this._resolveTemperaturePath(cancellable);
            this._temperatureResolved = true;
        }
        if (!this._temperaturePath)
            return null;

        try {
            const raw = (await readTextFile(this._temperaturePath, cancellable)).trim();
            const milliDegrees = raw.length > 0 ? Number(raw) : NaN;
            return Number.isFinite(milliDegrees) ? milliDegrees / 1000 : null;
        } catch (err) {
            if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw err;
            return null;
        }
    }

    _emit() {
        this._onChange?.({
            enabled: this._settings.get_boolean('show-system-stats'),
            showTemperature: this._settings.get_boolean('stats-show-temperature'),
            ...this._snapshot,
        });
    }
}
