/**
 * extensions/island/services/osdInterceptorService.js
 *
 * Single responsibility: cleanly intercept supported GNOME Shell OSD popups
 * (volume, display/keyboard brightness, mic mute, touchpad, airplane mode,
 * keyboard layout, and screen rotation lock) via InjectionManager so Nomon
 * Island can display its fused liquid-droplet OSD instead, while letting
 * unrelated OSDs and fullscreen-hidden OSDs pass straight through untouched.
 */

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    classifyOsdIcon,
    normalizeOsdPayload,
    resolveOsdAction,
} from '../logic/osdDropletLogic.js';

function extractIconName(icon) {
    if (!icon)
        return null;
    if (typeof icon === 'string')
        return icon;
    if (typeof icon.get_names === 'function') {
        const names = icon.get_names();
        if (Array.isArray(names) && names.length > 0 && typeof names[0] === 'string')
            return names[0];
    }
    if (typeof icon.to_string === 'function')
        return icon.to_string();
    return null;
}

function extractLevelFromMap(levels) {
    if (!levels || typeof levels !== 'object')
        return {level: 0, maxLevel: 1, hasLevel: false};

    const entries = Object.values(levels);
    for (const entry of entries) {
        if (entry && typeof entry === 'object' && Number.isFinite(entry.level)) {
            return {
                level: entry.level,
                maxLevel: Number.isFinite(entry.maxLevel) && entry.maxLevel > 0 ? entry.maxLevel : 1,
                hasLevel: true,
            };
        }
    }
    return {level: 0, maxLevel: 1, hasLevel: false};
}

export class OsdInterceptorService {
    constructor(tracker, {
        getIslandState = () => ({visible: true, mode: 'compact', hiddenForFullscreen: false}),
        onOsd = null,
        osdWindowManager = undefined,
        injectionManager = null,
    } = {}) {
        this._tracker = tracker;
        this._getIslandState = getIslandState;
        this._onOsd = onOsd;
        this._osdManager = osdWindowManager !== undefined
            ? osdWindowManager
            : (Main.osdWindowManager ?? null);
        this._injectionManager = injectionManager ?? new InjectionManager();
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._injectionManager?.clear();
            this._injectionManager = null;
            this._osdManager = null;
            this._onOsd = null;
            this._getIslandState = null;
        });

        this._install();
    }

    _handleCandidate(icon, label, level, maxLevel, hasLevel = false) {
        if (this._disposed)
            return false;

        const iconName = extractIconName(icon);
        const classified = classifyOsdIcon(iconName, label, {hasLevel});
        if (!classified)
            return false;

        const islandState = this._getIslandState?.() ?? {};
        const {intercept, showDroplet} = resolveOsdAction(islandState);
        if (!intercept)
            return false;

        if (showDroplet) {
            const payload = normalizeOsdPayload({
                kind: classified.kind,
                displayMode: classified.displayMode,
                iconName: classified.iconName,
                label,
                level,
                maxLevel,
            });
            this._onOsd?.(payload);
        }
        return true;
    }

    _install() {
        const manager = this._osdManager;
        if (!manager)
            return;

        const proto = Object.getPrototypeOf(manager);
        const target = proto && proto !== Object.prototype ? proto : manager;
        const self = this;

        if (typeof target.show === 'function') {
            this._injectionManager.overrideMethod(target, 'show', originalMethod => {
                return function (icon, label, levels, ...rest) {
                    const {level, maxLevel, hasLevel} = extractLevelFromMap(levels);
                    if (self._handleCandidate(icon, label, level, maxLevel, hasLevel))
                        return;
                    return originalMethod.call(this, icon, label, levels, ...rest);
                };
            });
        }

        if (typeof target.showAll === 'function') {
            this._injectionManager.overrideMethod(target, 'showAll', originalMethod => {
                return function (icon, label, level, maxLevel, ...rest) {
                    const hasLevel = Number.isFinite(level);
                    if (self._handleCandidate(icon, label, level, maxLevel, hasLevel))
                        return;
                    return originalMethod.call(this, icon, label, level, maxLevel, ...rest);
                };
            });
        }
    }
}
