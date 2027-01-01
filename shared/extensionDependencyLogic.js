/**
 * shared/extensionDependencyLogic.js
 *
 * Pure, dependency-free GNOME Shell extension state classification and banner
 * presentation mapping for companion extension requirements (e.g. Nomon Shelf
 * requiring Nomon Island).
 *
 * Architectural contract:
 * - Zero `gi://`, `resource:///`, `ui/`, or `services/` imports.
 */

export const EXTENSION_STATES = Object.freeze({
    ENABLED: 1,
    DISABLED: 2,
    ERROR: 3,
    OUT_OF_DATE: 4,
    DOWNLOADING: 5,
    INITIALIZED: 6,
    DEACTIVATING: 7,
    ACTIVATING: 8,
    UNINSTALLED: 99,
});

export const DEPENDENCY_STATUS = Object.freeze({
    ENABLED: 'enabled',
    DISABLED: 'disabled',
    NOT_INSTALLED: 'not-installed',
    UNAVAILABLE: 'unavailable',
});

/**
 * Normalizes a `GetExtensionInfo` dictionary (unpacked from `a{sv}`) into a
 * structured dependency status.
 *
 * GNOME Shell returns an empty dictionary `{}` when an extension UUID is not
 * installed, or `{ state: 1, enabled: true, ... }` when installed.
 *
 * @param {Record<string, unknown>|null|undefined} info
 * @returns {'enabled'|'disabled'|'not-installed'|'unavailable'}
 */
export function classifyExtensionDependencyInfo(info) {
    if (!info || typeof info !== 'object')
        return DEPENDENCY_STATUS.UNAVAILABLE;

    const keys = Object.keys(info);
    if (keys.length === 0)
        return DEPENDENCY_STATUS.NOT_INSTALLED;

    const state = typeof info.state === 'number' ? info.state : null;
    if (state === EXTENSION_STATES.UNINSTALLED)
        return DEPENDENCY_STATUS.NOT_INSTALLED;

    if (
        state === EXTENSION_STATES.ENABLED ||
        state === EXTENSION_STATES.ACTIVATING ||
        info.enabled === true
    ) {
        return DEPENDENCY_STATUS.ENABLED;
    }

    if (
        state === EXTENSION_STATES.DISABLED ||
        state === EXTENSION_STATES.INITIALIZED ||
        state === EXTENSION_STATES.ERROR ||
        state === EXTENSION_STATES.OUT_OF_DATE ||
        state === EXTENSION_STATES.DEACTIVATING ||
        info.enabled === false ||
        typeof info.uuid === 'string'
    ) {
        return DEPENDENCY_STATUS.DISABLED;
    }

    return DEPENDENCY_STATUS.UNAVAILABLE;
}

/**
 * Maps a dependency status into plain-language banner presentation state for
 * Libadwaita `Adw.Banner`.
 *
 * @param {'enabled'|'disabled'|'not-installed'|'unavailable'} status
 * @param {object} [options]
 * @param {string} [options.dependencyName='Nomon Island']
 * @param {string} [options.dependentName='Nomon Shelf']
 * @param {boolean} [options.enableFailed=false]
 * @returns {{revealed: boolean, title: string, buttonLabel: string, canEnable: boolean}}
 */
export function buildDependencyBannerState(status, {
    dependencyName = 'Nomon Island',
    dependentName = 'Nomon Shelf',
    enableFailed = false,
} = {}) {
    switch (status) {
    case DEPENDENCY_STATUS.NOT_INSTALLED:
        return {
            revealed: true,
            title: `${dependencyName} is not installed. Install ${dependencyName} to use ${dependentName}.`,
            buttonLabel: '',
            canEnable: false,
        };
    case DEPENDENCY_STATUS.DISABLED:
        if (enableFailed) {
            return {
                revealed: true,
                title: `Could not enable ${dependencyName} automatically. Open the GNOME Extensions app to enable ${dependencyName}.`,
                buttonLabel: 'Retry Enable',
                canEnable: true,
            };
        }
        return {
            revealed: true,
            title: `${dependencyName} is disabled. Enable ${dependencyName} for ${dependentName} to appear.`,
            buttonLabel: `Enable ${dependencyName}`,
            canEnable: true,
        };
    case DEPENDENCY_STATUS.ENABLED:
    case DEPENDENCY_STATUS.UNAVAILABLE:
    default:
        return {
            revealed: false,
            title: '',
            buttonLabel: '',
            canEnable: false,
        };
    }
}
