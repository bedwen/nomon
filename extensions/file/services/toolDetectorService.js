/**
 * extensions/file/services/toolDetectorService.js
 *
 * Non-blocking CLI tool availability detector using GLib.find_program_in_path
 * scheduled on idle so extension enable() never stalls GNOME Shell.
 */

import GLib from 'gi://GLib';

import {TOOL_DEFINITIONS, getToolStatuses} from '../logic/toolCapabilities.js';

const EXTRA_BINARIES = ['zstd', 'nice', 'prlimit'];

function collectBinaryNames() {
    const names = new Set(EXTRA_BINARIES);
    for (const def of TOOL_DEFINITIONS) {
        names.add(def.binary);
        if (def.fallbackBinary)
            names.add(def.fallbackBinary);
    }
    return Array.from(names);
}

const ALL_BINARIES = collectBinaryNames();

export class ToolDetectorService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     */
    constructor(tracker) {
        this._tracker = tracker;
        this._availableTools = {};
        this._detected = false;
        this._detectPromise = null;
    }

    /**
     * Returns the latest cached tool availability map.
     *
     * @returns {Record<string, boolean>}
     */
    getAvailableTools() {
        return {...this._availableTools};
    }

    /**
     * Returns human-friendly tool status rows for preferences or diagnostics.
     */
    getStatuses() {
        return getToolStatuses(this._availableTools);
    }

    /**
     * Runs an asynchronous (idle-scheduled) scan of PATH for trusted CLI tools.
     *
     * @param {object} [options]
     * @param {boolean} [options.force=false] Re-scan even if cached.
     * @returns {Promise<Record<string, boolean>>}
     */
    detectAsync({force = false} = {}) {
        if (this._detected && !force)
            return Promise.resolve(this.getAvailableTools());

        if (this._detectPromise && !force)
            return this._detectPromise;

        this._detectPromise = new Promise(resolve => {
            const result = {};
            let index = 0;

            const step = () => {
                if (this._tracker?.disposed) {
                    this._detectPromise = null;
                    resolve({...result});
                    return false;
                }

                // Probe a small batch per idle tick to keep frame times flat
                const batchEnd = Math.min(index + 4, ALL_BINARIES.length);
                for (; index < batchEnd; index++) {
                    const bin = ALL_BINARIES[index];
                    result[bin] = Boolean(GLib.find_program_in_path(bin));
                }

                if (index < ALL_BINARIES.length)
                    return true;

                this._availableTools = result;
                this._detected = true;
                this._detectPromise = null;
                resolve({...result});
                return false;
            };

            if (this._tracker)
                this._tracker.idle(step);
            else
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, step);
        });

        return this._detectPromise;
    }
}
