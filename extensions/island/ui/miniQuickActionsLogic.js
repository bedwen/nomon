/**
 * ui/miniQuickActionsLogic.js
 *
 * Pure presentation logic for the symmetric half-width Mini Quick Actions card
 * inside ExpandedView. Kept free of GNOME Shell and Clutter imports so every
 * state transition, icon choice, and accessibility label is unit-testable in GJS.
 */

export const MINI_QUICK_ACTION_IDS = Object.freeze([
    'dnd',
    'night-light',
    'keep-awake',
    'screenshot',
    'lock-screen',
]);

export function resolveDndActionPresentation({available = false, enabled = false} = {}) {
    const isAvailable = Boolean(available);
    const isActive = isAvailable && Boolean(enabled);

    return {
        id: 'dnd',
        iconName: isActive
            ? 'notifications-disabled-symbolic'
            : 'preferences-system-notifications-symbolic',
        accessibleName: !isAvailable
            ? 'Do Not Disturb unavailable'
            : isActive
                ? 'Disable Do Not Disturb'
                : 'Enable Do Not Disturb',
        active: isActive,
        reactive: isAvailable,
    };
}

export function resolveNightLightActionPresentation({available = false, enabled = false} = {}) {
    const isAvailable = Boolean(available);
    const isActive = isAvailable && Boolean(enabled);

    return {
        id: 'night-light',
        iconName: 'night-light-symbolic',
        accessibleName: !isAvailable
            ? 'Night Light unavailable'
            : isActive
                ? 'Disable Night Light'
                : 'Enable Night Light',
        active: isActive,
        reactive: isAvailable,
    };
}

export function resolveKeepAwakeActionPresentation({available = false, enabled = false} = {}) {
    const isAvailable = Boolean(available);
    const isActive = isAvailable && Boolean(enabled);

    return {
        id: 'keep-awake',
        iconName: isActive
            ? 'view-reveal-symbolic'
            : 'view-conceal-symbolic',
        accessibleName: !isAvailable
            ? 'Keep Awake unavailable'
            : isActive
                ? 'Disable Keep Awake'
                : 'Enable Keep Awake',
        active: isActive,
        reactive: isAvailable,
    };
}

export function resolveScreenshotActionPresentation() {
    return {
        id: 'screenshot',
        iconName: 'camera-photo-symbolic',
        accessibleName: 'Take screenshot',
        active: false,
        reactive: true,
    };
}

export function resolveLockScreenActionPresentation() {
    return {
        id: 'lock-screen',
        iconName: 'system-lock-screen-symbolic',
        accessibleName: 'Lock screen',
        active: false,
        reactive: true,
    };
}
