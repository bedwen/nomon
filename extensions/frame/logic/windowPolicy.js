/**
 * logic/windowPolicy.js
 *
 * Single responsibility: pure window eligibility filtering and maximize-state
 * predicates. Ensures Nomon Frame only manages standard resizable/movable
 * NORMAL windows and never touches fullscreen, modal, dialog, transient,
 * override-redirect, skip-taskbar, or minimized windows.
 */

export const WINDOW_TYPE_NORMAL = 0;

/**
 * Evaluates whether a window descriptor is eligible for Nomon Frame
 * positioning or tiling.
 *
 * Only standard, resizable, movable `Meta.WindowType.NORMAL` windows that are
 * not fullscreen, modal, attached dialogs, transient children, override-redirect,
 * skip-taskbar, or minimized are eligible.
 */
export function isEligibleWindow({
    windowType = -1,
    normalType = WINDOW_TYPE_NORMAL,
    isFullscreen = false,
    isOverrideRedirect = false,
    isSkipTaskbar = false,
    hasTransientParent = false,
    isAttachedDialog = false,
    isModal = false,
    allowsResize = false,
    allowsMove = false,
    isMinimized = false,
} = {}) {
    if (windowType !== normalType)
        return false;
    if (isFullscreen)
        return false;
    if (isOverrideRedirect)
        return false;
    if (isSkipTaskbar)
        return false;
    if (hasTransientParent)
        return false;
    if (isAttachedDialog)
        return false;
    if (isModal)
        return false;
    if (!allowsResize || !allowsMove)
        return false;
    if (isMinimized)
        return false;

    return true;
}

/**
 * Returns true if the window is currently maximized along both axes (full
 * maximize), which is the condition that triggers `auto-pad-maximized`.
 */
export function isFullyMaximized({
    maximizedHorizontally = false,
    maximizedVertically = false,
} = {}) {
    return Boolean(maximizedHorizontally && maximizedVertically);
}

/**
 * Returns true if the window is maximized along either axis and should be
 * unmaximized before applying a tiled or padded frame geometry.
 */
export function isMaximizedAny({
    maximizedHorizontally = false,
    maximizedVertically = false,
} = {}) {
    return Boolean(maximizedHorizontally || maximizedVertically);
}

/**
 * Pure decision helper for the `auto-pad-maximized` handler.
 */
export function shouldAutoPadWindow({
    autoPadEnabled = false,
    eligible = false,
    fullyMaximized = false,
    suppressed = false,
} = {}) {
    return Boolean(autoPadEnabled && eligible && fullyMaximized && !suppressed);
}
