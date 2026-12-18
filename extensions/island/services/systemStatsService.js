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

import {listDirectory, readTextFile} from '../lib/shared/async.js';

const WARMUP_DELAY_MS = 600;
const PREFERRED_HWMON_NAMES = ['k10temp', 'coretemp', 'zenpower', 'cpu_thermal'];
const PREFERRED_THERMAL_TYPES = ['x86_pkg_temp', 'cpu-thermal', 'cpu_thermal', 'acpitz'];

export class SystemStatsService {
    constructor(tracker, settings, onChange) {
        this._tracker = tracker;
        this._settings = settings;
        this._onChange = onChange;
        this._cancellable = tracker.createCancellable();

        this._timerId = 0;
        this._warmupId = 0;
        this._intervalSeconds = 0;
        this._suspended = false;
        this._busy = false;
        this._active = false;

        this._previousCpu = null;
        this._temperaturePath = null;
        this._temperatureResolved = false;

        this._snapshot = {cpu: null, memory: null, temperature: null};

        this._tracker.addCleanup(() => this._stop());
    }

    /**
     * Re-reads user preferences and starts/stops/retunes sampling accordingly.
     */
    sync() {
        const enabled = this._settings.get_boolean('show-system-stats');
        const interval = this._settings.get_int('stats-update-interval');

        if (!enabled || this._suspended) {
            this._stop();
            this._emit();
            return;
        }

        if (this._active && interval === this._intervalSeconds) {
            this._emit();
            return;
        }

        this._start(interval);
    }

    /**
     * Pauses all sampling while the island is not visible (e.g. fullscreen).
     */
    setSuspended(suspended) {
        if (this._suspended === suspended)
            return;

        this._suspended = suspended;
        this.sync();
    }

    _start(intervalSeconds) {
        this._stop();

        this._active = true;
        this._intervalSeconds = intervalSeconds;
        this._previousCpu = null;

        this._sample();

        // A second early sample provides the first CPU delta without a long "--" phase.
        this._warmupId = this._tracker.timeout(WARMUP_DELAY_MS, () => {
            this._warmupId = 0;
            this._sample();
            return false;
        });

        this._timerId = this._tracker.timeout(intervalSeconds * 1000, () => {
            this._sample();
            return true;
        });
    }

    _stop() {
        this._active = false;
        this._intervalSeconds = 0;

        if (this._timerId) {
            this._tracker.removeSource(this._timerId);
            this._timerId = 0;
        }
        if (this._warmupId) {
            this._tracker.removeSource(this._warmupId);
            this._warmupId = 0;
        }
    }

    async _sample() {
        if (this._busy || !this._active)
            return;

        this._busy = true;
        try {
            const wantTemperature = this._settings.get_boolean('stats-show-temperature');
            const [statText, memText, temperature] = await Promise.all([
                readTextFile('/proc/stat', this._cancellable),
                readTextFile('/proc/meminfo', this._cancellable),
                wantTemperature ? this._readTemperature() : Promise.resolve(null),
            ]);

            this._snapshot = {
                cpu: this._computeCpuLoad(statText),
                memory: this._computeMemoryUsage(memText),
                temperature,
            };
            this._emit();
        } catch (err) {
            if (!err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn('[Nomon] System stats sampling failed:', err.message);
        } finally {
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

    async _resolveTemperaturePath() {
        try {
            for (const entry of await listDirectory('/sys/class/hwmon', this._cancellable)) {
                const name = (await readTextFile(`/sys/class/hwmon/${entry}/name`, this._cancellable)).trim();
                if (PREFERRED_HWMON_NAMES.includes(name))
                    return `/sys/class/hwmon/${entry}/temp1_input`;
            }
        } catch {
            // hwmon not available; fall through to thermal zones
        }

        try {
            for (const entry of await listDirectory('/sys/class/thermal', this._cancellable)) {
                if (!entry.startsWith('thermal_zone'))
                    continue;
                const type = (await readTextFile(`/sys/class/thermal/${entry}/type`, this._cancellable)).trim();
                if (PREFERRED_THERMAL_TYPES.includes(type))
                    return `/sys/class/thermal/${entry}/temp`;
            }
        } catch {
            // No usable thermal zone
        }

        return null;
    }

    async _readTemperature() {
        if (!this._temperatureResolved) {
            this._temperaturePath = await this._resolveTemperaturePath();
            this._temperatureResolved = true;
        }
        if (!this._temperaturePath)
            return null;

        try {
            const milliDegrees = Number((await readTextFile(this._temperaturePath, this._cancellable)).trim());
            return Number.isFinite(milliDegrees) ? milliDegrees / 1000 : null;
        } catch {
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
