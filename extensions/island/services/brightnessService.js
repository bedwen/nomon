/**
 * services/brightnessService.js
 *
 * Single responsibility: observe and control global display brightness via
 * GNOME Shell's native Main.brightnessManager (event-driven, zero polling).
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

const BRIGHTNESS_ICON = 'display-brightness-symbolic';

function clampLevel(value) {
    if (!Number.isFinite(value))
        return 0;
    return Math.max(0, Math.min(1, value));
}

export class BrightnessService {
    constructor(tracker, onChange, {brightnessManager = undefined} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._manager = brightnessManager !== undefined
            ? brightnessManager
            : (Main.brightnessManager ?? null);
        this._scale = null;
        this._scaleScope = null;
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._unbindScale();
            this._manager = null;
            this._onChange = null;
            this._tracker = null;
        });

        if (this._manager && !isObjectDisposed(this._manager)) {
            this._tracker.connect(this._manager, 'changed', () => this._syncScale());
            this._syncScale();
        } else {
            this._emit();
        }
    }

    _unbindScale() {
        this._scaleScope?.dispose();
        this._scaleScope = null;
        this._scale = null;
    }

    _syncScale() {
        if (this._disposed || !this._manager || isObjectDisposed(this._manager))
            return;

        const nextScale = this._manager.globalScale ?? null;
        if (nextScale === this._scale) {
            this._emit();
            return;
        }

        this._unbindScale();
        this._scale = nextScale;

        if (this._scale && !isObjectDisposed(this._scale) && this._tracker) {
            this._scaleScope = this._tracker.createScope();
            this._scaleScope.connect(this._scale, 'notify::value', () => this._emit());
        } else {
            this._scale = null;
        }

        this._emit();
    }

    _emit() {
        if (this._disposed)
            return;

        if (!this._scale || isObjectDisposed(this._scale)) {
            this._onChange?.({
                available: false,
                level: 0,
                percentage: 0,
                iconName: BRIGHTNESS_ICON,
            });
            return;
        }

        const level = clampLevel(this._scale.value);
        this._onChange?.({
            available: true,
            level,
            percentage: Math.round(level * 100),
            iconName: BRIGHTNESS_ICON,
        });
    }

    setLevel(level) {
        if (this._disposed || !this._scale || isObjectDisposed(this._scale))
            return null;

        const clamped = clampLevel(level);
        this._scale.value = clamped;
        return {
            available: true,
            level: clamped,
            percentage: Math.round(clamped * 100),
            iconName: BRIGHTNESS_ICON,
        };
    }
}
