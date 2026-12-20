/**
 * extensions/clip/logic/keybindingConflict.js
 *
 * Pure helper functions for detecting and cleanly resolving accelerator
 * collisions between Nomon Clip and built-in GNOME Shell keybindings
 * (such as `org.gnome.shell.keybindings` `toggle-message-tray` claiming `<Super>v`).
 */

/**
 * Normalize an accelerator string for case-insensitive comparison.
 *
 * @param {string} accel
 * @returns {string}
 */
export function normalizeAccelerator(accel) {
    return typeof accel === 'string' ? accel.trim().toLowerCase() : '';
}

/**
 * Split existing shell bindings into those colliding with `desiredBindings`
 * (`claimed`) and those that should remain untouched (`remaining`).
 *
 * @param {string[]} desiredBindings
 * @param {string[]} shellBindings
 * @returns {{claimed: string[], remaining: string[]}}
 */
export function resolveKeybindingConflict(desiredBindings, shellBindings) {
    const desiredSet = new Set(
        (desiredBindings ?? [])
            .map(normalizeAccelerator)
            .filter(Boolean)
    );

    const claimed = [];
    const remaining = [];

    for (const binding of shellBindings ?? []) {
        const norm = normalizeAccelerator(binding);
        if (norm && desiredSet.has(norm))
            claimed.push(binding);
        else
            remaining.push(binding);
    }

    return {claimed, remaining};
}

/**
 * Merge previously claimed bindings back into the current shell bindings
 * without introducing case-insensitive duplicates.
 *
 * @param {string[]} currentShellBindings
 * @param {string[]} claimedBindings
 * @returns {string[]}
 */
export function restoreClaimedBindings(currentShellBindings, claimedBindings) {
    const result = [...(currentShellBindings ?? [])];
    const existing = new Set(result.map(normalizeAccelerator).filter(Boolean));

    for (const binding of claimedBindings ?? []) {
        const norm = normalizeAccelerator(binding);
        if (norm && !existing.has(norm)) {
            result.push(binding);
            existing.add(norm);
        }
    }

    return result;
}
