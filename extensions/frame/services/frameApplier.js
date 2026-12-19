/**
 * services/frameApplier.js
 *
 * Single responsibility: apply padded fill and gap-aware tiling geometry to
 * eligible GNOME Shell 50 / Wayland windows safely via deferred GLib.idle_add,
 * per-window re-entrancy guards, and disposed-object protection.
 * Never reserves workspace struts or adds chrome actors.
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {computeSlotGeometry, isGeometryAlreadyApplied} from '../logic/frameGeometry.js';
import {ReentrancyGuard} from '../logic/reentrancyPolicy.js';
import {TILING_SLOTS, isValidSlot} from '../logic/tilingSlots.js';
import {
    isEligibleWindow,
    isFullyMaximized,
    isMaximizedAny,
    shouldAutoPadWindow,
} from '../logic/windowPolicy.js';

function getWindowKey(window) {
    if (!window)
        return null;
    if (typeof window.get_id === 'function') {
        try {
            return window.get_id();
        } catch {
            return window;
        }
    }
    return window;
}

function readWindowDescriptor(window) {
    const windowType = typeof window.get_window_type === 'function'
        ? window.get_window_type()
        : window.window_type;

    return {
        windowType,
        normalType: Meta.WindowType.NORMAL,
        isFullscreen: Boolean(window.is_fullscreen?.()),
        isOverrideRedirect: Boolean(window.is_override_redirect?.()),
        isSkipTaskbar: Boolean(window.is_skip_taskbar?.()),
        hasTransientParent: Boolean(window.get_transient_for?.()),
        isAttachedDialog: Boolean(window.is_attached_dialog?.()),
        isModal: Boolean(window.is_modal?.()),
        allowsResize: Boolean(window.allows_resize?.()),
        allowsMove: Boolean(window.allows_move?.()),
        isMinimized: Boolean(window.minimized),
    };
}

function readMaximizeState(window) {
    const isFull = typeof window.is_maximized === 'function'
        ? Boolean(window.is_maximized())
        : false;
    const flags = typeof window.get_maximized === 'function'
        ? window.get_maximized()
        : 0;
    const horizFlag = Meta.MaximizeFlags?.HORIZONTAL ?? 1;
    const vertFlag = Meta.MaximizeFlags?.VERTICAL ?? 2;

    return {
        maximizedHorizontally: Boolean(
            isFull ||
            window.maximized_horizontally ||
            (flags & horizFlag) !== 0
        ),
        maximizedVertically: Boolean(
            isFull ||
            window.maximized_vertically ||
            (flags & vertFlag) !== 0
        ),
    };
}

function safeUnmaximize(window) {
    if (typeof window.unmaximize !== 'function')
        return;

    // GNOME Shell 49/50 removed the Meta.MaximizeFlags argument from unmaximize().
    // Support both zero-arg (GNOME 49/50) and flag-arg (GNOME 46-48) signatures.
    try {
        if (Meta.MaximizeFlags?.BOTH !== undefined && window.unmaximize.length >= 1)
            window.unmaximize(Meta.MaximizeFlags.BOTH);
        else
            window.unmaximize();
    } catch {
        try {
            window.unmaximize();
        } catch {
            // Window cannot be unmaximized in its current state
        }
    }
}

export class FrameApplier {
    constructor(tracker, settingsService, {suppressionMs} = {}) {
        this._tracker = tracker;
        this._settingsService = settingsService;
        this._guard = new ReentrancyGuard({suppressionMs});
        this._pendingIdleIds = new Map();
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._pendingIdleIds.clear();
            this._guard.clear();
            this._settingsService = null;
            this._tracker = null;
        });
    }

    _isShellAlive() {
        return Boolean(
            !this._disposed &&
            !this._tracker?.disposed &&
            this._settingsService &&
            Main.layoutManager &&
            !isObjectDisposed(Main.layoutManager.uiGroup) &&
            !isObjectDisposed(global.display)
        );
    }

    _nowMs() {
        return GLib.get_monotonic_time() / 1000;
    }

    _cancelPendingIdle(windowKey) {
        const pendingId = this._pendingIdleIds.get(windowKey);
        if (pendingId) {
            this._pendingIdleIds.delete(windowKey);
            this._tracker?.removeSource(pendingId);
        }
    }

    _resolveMonitorIndex(window) {
        const monitorCount = Main.layoutManager.monitors?.length ?? 0;
        let monitorIndex = typeof window.get_monitor === 'function'
            ? window.get_monitor()
            : -1;

        if (monitorIndex < 0 || (monitorCount > 0 && monitorIndex >= monitorCount))
            monitorIndex = Main.layoutManager.primaryIndex;

        if (monitorIndex < 0 || (monitorCount > 0 && monitorIndex >= monitorCount))
            return -1;

        return monitorIndex;
    }

    _getWorkArea(monitorIndex) {
        if (monitorIndex < 0 || !Main.layoutManager)
            return null;

        try {
            return Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        } catch {
            return null;
        }
    }

    _isWindowEligible(window) {
        if (isObjectDisposed(window))
            return false;

        try {
            return isEligibleWindow(readWindowDescriptor(window));
        } catch {
            return false;
        }
    }

    /**
     * Handles `notify::maximized-*` signals when `auto-pad-maximized` is enabled.
     */
    handleMaximizeStateChanged(window) {
        if (!this._isShellAlive() || isObjectDisposed(window))
            return false;

        const windowKey = getWindowKey(window);
        const nowMs = this._nowMs();
        const eligible = this._isWindowEligible(window);
        const fullyMaximized = eligible && isFullyMaximized(readMaximizeState(window));
        const suppressed = this._guard.isSuppressed(windowKey, nowMs);

        const shouldPad = shouldAutoPadWindow({
            autoPadEnabled: this._settingsService.isAutoPadMaximizedEnabled(),
            eligible,
            fullyMaximized,
            suppressed,
        });
        if (!shouldPad)
            return false;

        return this.applySlot(window, TILING_SLOTS.FILL, {fromAutoPad: true});
    }

    /**
     * Tiles the currently focused window to `slot`.
     */
    tileFocusedWindow(slot) {
        if (!this._isShellAlive())
            return false;

        let focusWindow = null;
        try {
            focusWindow = global.display.get_focus_window?.() ?? global.display.focus_window ?? null;
        } catch {
            return false;
        }

        if (!focusWindow || isObjectDisposed(focusWindow))
            return false;

        return this.applySlot(focusWindow, slot, {fromAutoPad: false});
    }

    /**
     * Schedules a deferred, re-entrancy-safe geometry update for `window` into `slot`.
     */
    applySlot(window, slot, {fromAutoPad = false} = {}) {
        if (!this._isShellAlive() || isObjectDisposed(window) || !isValidSlot(slot))
            return false;

        if (!this._isWindowEligible(window))
            return false;

        const windowKey = getWindowKey(window);
        const nowMs = this._nowMs();
        if (fromAutoPad && this._guard.isSuppressed(windowKey, nowMs))
            return false;

        const token = this._guard.nextToken(windowKey);
        this._guard.suppress(windowKey, nowMs);
        this._cancelPendingIdle(windowKey);

        const idleId = this._tracker.idle(() => {
            this._pendingIdleIds.delete(windowKey);
            this._commitSlot(window, windowKey, slot, token);
            return false;
        });

        if (idleId)
            this._pendingIdleIds.set(windowKey, idleId);

        return Boolean(idleId);
    }

    _commitSlot(window, windowKey, slot, token) {
        if (!this._isShellAlive() || isObjectDisposed(window))
            return;

        if (!this._guard.isCurrentToken(windowKey, token))
            return;

        if (!this._isWindowEligible(window))
            return;

        const monitorIndex = this._resolveMonitorIndex(window);
        const workArea = this._getWorkArea(monitorIndex);
        if (!workArea)
            return;

        const isPrimaryMonitor = monitorIndex === Main.layoutManager.primaryIndex;
        const gapConfig = this._settingsService.getGapConfig({isPrimaryMonitor});
        const targetRect = computeSlotGeometry(workArea, slot, gapConfig);
        if (!targetRect)
            return;

        const maxState = readMaximizeState(window);
        const currentlyMaximized = isMaximizedAny(maxState);

        // Refresh suppression window right before mutating window state so
        // resulting Mutter/Wayland notify signals never re-trigger auto-pad.
        this._guard.suppress(windowKey, this._nowMs());

        if (currentlyMaximized) {
            safeUnmaximize(window);
        } else {
            try {
                const currentRect = window.get_frame_rect?.();
                if (isGeometryAlreadyApplied(currentRect, targetRect))
                    return;
            } catch {
                // Proceed with applying geometry if frame rect cannot be read
            }
        }

        if (isObjectDisposed(window))
            return;

        try {
            window.move_resize_frame(
                false,
                targetRect.x,
                targetRect.y,
                targetRect.width,
                targetRect.height
            );
        } catch {
            // Window may have been closed or rejected resize on Wayland
        }
    }

    /**
     * Releases per-window pending idle callbacks and re-entrancy state when
     * a window is unmanaged/closed.
     */
    forgetWindow(window) {
        const windowKey = getWindowKey(window);
        if (windowKey === null || windowKey === undefined)
            return;

        this._cancelPendingIdle(windowKey);
        this._guard.clearWindow(windowKey);
    }
}
