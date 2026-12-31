/**
 * tools/manager/services/managerStateService.js
 *
 * Asynchronous persistence for Nomon Manager state (such as first-run
 * onboarding completion) stored at `$XDG_CONFIG_HOME/nomon/manager-state.json`.
 * Zero synchronous I/O; zero UI imports.
 */

import GLib from 'gi://GLib';

import {
    ensureDirectoryAsync,
    readTextFile,
    writeTextFile,
} from '../../../shared/async.js';
import {
    DEFAULT_ONBOARDING_STATE,
    ONBOARDING_STATE_VERSION,
    parseOnboardingStateJson,
    serializeOnboardingState,
} from '../logic/onboardingLogic.js';

const OWNER_DIR_MODE = 0o700;
const MAX_STATE_FILE_BYTES = 64 * 1024;

function resolveDefaultConfigDir() {
    return GLib.build_filenamev([GLib.get_user_config_dir(), 'nomon']);
}

/**
 * Returns the canonical manager state JSON file path.
 *
 * @param {string|null} [baseDir=null]
 * @returns {string}
 */
export function getManagerStatePath(baseDir = null) {
    const dir = baseDir || resolveDefaultConfigDir();
    return GLib.build_filenamev([dir, 'manager-state.json']);
}

export class ManagerStateService {
    /**
     * @param {object} [options]
     * @param {string|null} [options.baseDir=null]
     * @param {typeof readTextFile} [options.readTextFileFn=readTextFile]
     * @param {typeof writeTextFile} [options.writeTextFileFn=writeTextFile]
     * @param {typeof ensureDirectoryAsync} [options.ensureDirFn=ensureDirectoryAsync]
     */
    constructor({
        baseDir = null,
        readTextFileFn = readTextFile,
        writeTextFileFn = writeTextFile,
        ensureDirFn = ensureDirectoryAsync,
    } = {}) {
        this._baseDir = baseDir || resolveDefaultConfigDir();
        this._filePath = getManagerStatePath(this._baseDir);
        this._readTextFile = readTextFileFn;
        this._writeTextFile = writeTextFileFn;
        this._ensureDir = ensureDirFn;
    }

    get filePath() {
        return this._filePath;
    }

    /**
     * Loads persisted onboarding state, falling back safely to defaults when
     * missing or unreadable.
     *
     * @param {import('gi://Gio').Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{version: number, completed: boolean, dismissedAt: string|null, selectedProfileId: string|null}>}
     */
    async load(cancellable = null) {
        try {
            const raw = await this._readTextFile(this._filePath, {
                cancellable,
                maxBytes: MAX_STATE_FILE_BYTES,
            });
            return parseOnboardingStateJson(raw);
        } catch {
            return {...DEFAULT_ONBOARDING_STATE};
        }
    }

    /**
     * Saves manager state asynchronously with owner-only directory permissions.
     *
     * @param {object} state
     * @param {import('gi://Gio').Gio.Cancellable|null} [cancellable=null]
     * @returns {Promise<{version: number, completed: boolean, dismissedAt: string|null, selectedProfileId: string|null}>}
     */
    async save(state, cancellable = null) {
        const normalized = parseOnboardingStateJson(serializeOnboardingState(state));
        await this._ensureDir(this._baseDir, {mode: OWNER_DIR_MODE, cancellable});
        await this._writeTextFile(this._filePath, serializeOnboardingState(normalized), {
            cancellable,
            privateOnly: true,
        });
        return normalized;
    }

    /**
     * Marks the First-Run Quick Setup flow as completed and persists the selection.
     *
     * @param {string|null} [selectedProfileId=null]
     * @param {import('gi://Gio').Gio.Cancellable|null} [cancellable=null]
     */
    async markOnboardingCompleted(selectedProfileId = null, cancellable = null) {
        const nextState = {
            version: ONBOARDING_STATE_VERSION,
            completed: true,
            dismissedAt: new Date().toISOString(),
            selectedProfileId: typeof selectedProfileId === 'string' && selectedProfileId.trim()
                ? selectedProfileId.trim()
                : null,
        };
        return this.save(nextState, cancellable);
    }
}
