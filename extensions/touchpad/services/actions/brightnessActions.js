/**
 * extensions/touchpad/services/actions/brightnessActions.js
 *
 * Domain action handler for throttled display brightness control via
 * GNOME Shell's BrightnessManager API.
 */

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {clamp, formatPercent} from '../../logic/actionRegistryLogic.js';

const SUPPRESS_OSD_KEY = 'suppress-system-osd';
const BRIGHTNESS_THROTTLE_MS = 24;
const BRIGHTNESS_PENDING_STALE_US = 200_000;

export function createBrightnessActions({tracker, settings = null}) {
    let pendingBrightness = null;
    let pendingBrightnessAtUs = 0;
    let disposed = false;
    let activeSettings = settings ?? null;

    const shouldSuppressSystemOsd = () => {
        if (!activeSettings)
            return false;
        try {
            return Boolean(activeSettings.get_boolean(SUPPRESS_OSD_KEY));
        } catch {
            return false;
        }
    };

    const readBrightnessLevel = () => {
        const nowUs = GLib.get_monotonic_time();
        if (
            pendingBrightness !== null &&
            (nowUs - pendingBrightnessAtUs) <= BRIGHTNESS_PENDING_STALE_US
        )
            return pendingBrightness;

        const scale = Main.brightnessManager?.globalScale ?? null;
        if (!scale || typeof scale.value !== 'number')
            return 0;
        return clamp(scale.value, 0, 1);
    };

    const flushBrightness = () => {
        if (disposed || pendingBrightness === null)
            return;

        const scale = Main.brightnessManager?.globalScale ?? null;
        if (!scale || typeof scale.value !== 'number')
            return;

        try {
            scale.value = pendingBrightness;
            if (shouldSuppressSystemOsd())
                Main.osdWindowManager?.hideAll?.();
        } catch {
            // Backlight interface unavailable
        }
    };

    const flushBrightnessThrottled = tracker.throttle(
        BRIGHTNESS_THROTTLE_MS,
        flushBrightness
    );

    return {
        actionIds: ['brightness'],

        executeContinuous(_actionId, delta) {
            const scale = Main.brightnessManager?.globalScale ?? null;
            if (!scale || typeof scale.value !== 'number')
                return null;

            const base = readBrightnessLevel();
            const nextLevel = clamp(base + delta, 0, 1);
            pendingBrightness = nextLevel;
            pendingBrightnessAtUs = GLib.get_monotonic_time();
            flushBrightnessThrottled();

            return {
                label: 'Brightness',
                valueText: formatPercent(nextLevel),
                level: nextLevel,
                iconName: 'display-brightness-symbolic',
            };
        },

        getState() {
            const level = readBrightnessLevel();
            return {
                label: 'Brightness',
                valueText: formatPercent(level),
                level,
                active: level > 0,
                iconName: 'display-brightness-symbolic',
            };
        },

        dispose() {
            disposed = true;
            pendingBrightness = null;
            activeSettings = null;
        },
    };
}
