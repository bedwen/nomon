/**
 * extensions/touchpad/logic/modeFeedbackLogic.js
 *
 * Pure decision logic mapping Touchpad input mode and Layer 1 -> Layer 2
 * fallback reasons into concise HUD banner notices and rate-limited
 * desktop notifications. Zero GI, Shell, UI, or service imports.
 */

export const FALLBACK_REASONS = Object.freeze([
    'permission-denied',
    'no-touchpad',
    'device-disconnected',
    'helper-exited',
    'spawn-failed',
    'handshake-timeout',
    'error',
]);

const REASON_ALIASES = Object.freeze({
    'timeout': 'handshake-timeout',
    'capture-failed': 'spawn-failed',
    'missing-helper-path': 'spawn-failed',
    'pipe-unavailable': 'spawn-failed',
    'read-failed': 'helper-exited',
    'write-failed': 'helper-exited',
    'protocol-overflow': 'helper-exited',
});

const REASON_COPY = Object.freeze({
    'permission-denied': Object.freeze({
        shortLabel: 'Permissions',
        bannerText: 'Gesture Mode Fallback · Permission denied — review Permissions in Nomon Manager',
        notificationBody:
            'Physical surface access was denied; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to verify udev access.',
    }),
    'no-touchpad': Object.freeze({
        shortLabel: 'No touchpad',
        bannerText: 'Gesture Mode Fallback · No physical touchpad detected',
        notificationBody:
            'No physical touchpad was detected; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to run setup diagnostics.',
    }),
    'device-disconnected': Object.freeze({
        shortLabel: 'Disconnected',
        bannerText: 'Gesture Mode Fallback · Physical touchpad disconnected',
        notificationBody:
            'The physical touchpad disconnected; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager if this persists.',
    }),
    'helper-exited': Object.freeze({
        shortLabel: 'Helper exited',
        bannerText: 'Gesture Mode Fallback · Physical helper exited unexpectedly',
        notificationBody:
            'The physical surface helper exited unexpectedly; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to verify setup.',
    }),
    'spawn-failed': Object.freeze({
        shortLabel: 'Unavailable',
        bannerText: 'Gesture Mode Fallback · Physical helper unavailable',
        notificationBody:
            'Physical surface capture could not start; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to check setup.',
    }),
    'handshake-timeout': Object.freeze({
        shortLabel: 'Timed out',
        bannerText: 'Gesture Mode Fallback · Physical surface timed out',
        notificationBody:
            'Physical surface handshake timed out; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to run setup diagnostics.',
    }),
    'error': Object.freeze({
        shortLabel: 'Permissions',
        bannerText: 'Gesture Mode Fallback · Physical surface unavailable — check Permissions',
        notificationBody:
            'Physical surface capture is unavailable; switched to Gesture mode. Open Touchpad Settings → Permissions in Nomon Manager to review udev access.',
    }),
});

export const FALLBACK_NOTIFICATION_TITLE = 'Nomon Touchpad — Gesture Mode Fallback';

/**
 * Normalize raw helper/bridge error strings into canonical fallback reason keys.
 *
 * @param {unknown} reason
 * @returns {'permission-denied'|'no-touchpad'|'device-disconnected'|'helper-exited'|'spawn-failed'|'handshake-timeout'|'error'}
 */
export function normalizeFallbackReason(reason) {
    if (typeof reason !== 'string')
        return 'error';
    const trimmed = reason.trim().toLowerCase();
    if (!trimmed)
        return 'error';
    if (Object.prototype.hasOwnProperty.call(REASON_COPY, trimmed))
        return trimmed;
    if (Object.prototype.hasOwnProperty.call(REASON_ALIASES, trimmed))
        return REASON_ALIASES[trimmed];
    return 'error';
}

/**
 * Resolve what user-facing feedback (if any) should be shown when physical
 * Layer 1 capture falls back to Layer 2 Gesture mode.
 *
 * - `gesture` mode: never fires any banner or notification.
 * - `auto` mode: silent fallback by design (never notifies or warns).
 * - `physical` mode: surfaces a concise non-intrusive HUD banner when the HUD
 *   is visible, and requests a rate-limited system notification when `showHud`
 *   is disabled.
 *
 * @param {object} [options]
 * @param {string} [options.inputMode='auto']
 * @param {string} [options.reason='error']
 * @param {boolean} [options.showHud=true]
 * @returns {{
 *   shouldShowBanner: boolean,
 *   shouldNotify: boolean,
 *   normalizedReason: string|null,
 *   bannerText: string,
 *   hudFeedback: {iconName: string, label: string, valueText: string}|null,
 *   notificationTitle: string,
 *   notificationBody: string,
 * }}
 */
export function resolvePhysicalFallbackFeedback({
    inputMode = 'auto',
    reason = 'error',
    showHud = true,
} = {}) {
    if (inputMode !== 'physical') {
        return {
            shouldShowBanner: false,
            shouldNotify: false,
            normalizedReason: null,
            bannerText: '',
            hudFeedback: null,
            notificationTitle: '',
            notificationBody: '',
        };
    }

    const normalizedReason = normalizeFallbackReason(reason);
    const copy = REASON_COPY[normalizedReason] ?? REASON_COPY.error;

    return {
        shouldShowBanner: true,
        shouldNotify: !showHud,
        normalizedReason,
        bannerText: copy.bannerText,
        hudFeedback: {
            iconName: 'dialog-warning-symbolic',
            label: 'Gesture Mode Fallback',
            valueText: copy.shortLabel,
        },
        notificationTitle: FALLBACK_NOTIFICATION_TITLE,
        notificationBody: copy.notificationBody,
    };
}
