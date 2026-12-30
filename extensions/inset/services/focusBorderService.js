/**
 * services/focusBorderService.js
 *
 * Tracks the active focused window, its geometry/state changes, overview
 * visibility, workspace switches, and monitor changes to compute active
 * window focus border state.
 *
 * Architectural contract:
 * - Zero imports from ../ui/.
 * - Emits computed { rect, borderWidth, borderColor } or null via injected
 *   onFocusBorderChange callback.
 * - All signals managed via ResourceTracker and a per-window child scope.
 */

import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    computeFocusBorderState,
} from '../logic/focusBorderLogic.js';
import {
    extractEligibilityInfo,
    getMonitorScale,
} from './insetWindowUtils.js';

export class FocusBorderService {
    constructor(tracker, settings, {
        display = global.display,
        workspaceManager = global.workspace_manager,
        layoutManager = Main.layoutManager,
        overview = Main.overview,
        getStageScaleFactor = null,
        onFocusBorderChange = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._workspaceManager = workspaceManager;
        this._layoutManager = layoutManager;
        this._overview = overview;
        this._getStageScaleFactor = typeof getStageScaleFactor === 'function'
            ? getStageScaleFactor
            : null;
        this._onFocusBorderChange = typeof onFocusBorderChange === 'function'
            ? onFocusBorderChange
            : null;

        this._windowScope = null;
        this._focusedWindow = null;
        this._overviewVisible = Boolean(this._overview?.visible);

        if (this._display && typeof this._display.connect === 'function') {
            this._tracker.connect(this._display, 'notify::focus-window', () => {
                this._handleFocusWindowChanged();
            });
            this._tracker.connect(this._display, 'window-entered-monitor', (_display, _monitor, metaWindow) => {
                if (metaWindow && metaWindow === this._focusedWindow)
                    this.sync();
            });
        }

        if (this._overview && typeof this._overview.connect === 'function') {
            this._tracker.connect(this._overview, 'showing', () => {
                this._overviewVisible = true;
                this._emit(null);
            });
            this._tracker.connect(this._overview, 'hiding', () => {
                this._overviewVisible = false;
                this.sync();
            });
            this._tracker.connect(this._overview, 'hidden', () => {
                this._overviewVisible = false;
                this.sync();
            });
        }

        if (this._workspaceManager && typeof this._workspaceManager.connect === 'function') {
            this._tracker.connect(this._workspaceManager, 'active-workspace-changed', () => {
                this.sync();
            });
        }

        if (this._layoutManager && typeof this._layoutManager.connect === 'function') {
            this._tracker.connect(this._layoutManager, 'monitors-changed', () => {
                this.sync();
            });
        }

        this._tracker.addCleanup(() => {
            this._detachWindowScope();
            this._focusedWindow = null;
            this._emit(null);
        });

        this._handleFocusWindowChanged();
    }

    _readBooleanSetting(key, fallback) {
        try {
            if (!this._settings?.settings_schema || this._settings.settings_schema.has_key(key))
                return Boolean(this._settings.get_boolean(key));
        } catch {
            // Fall through to default
        }
        return fallback;
    }

    _readIntSetting(key, fallback) {
        try {
            if (!this._settings?.settings_schema || this._settings.settings_schema.has_key(key))
                return this._settings.get_int(key);
        } catch {
            // Fall through to default
        }
        return fallback;
    }

    _readStringSetting(key, fallback) {
        try {
            if (!this._settings?.settings_schema || this._settings.settings_schema.has_key(key))
                return this._settings.get_string(key);
        } catch {
            // Fall through to default
        }
        return fallback;
    }

    _readStageScaleFactor() {
        if (this._getStageScaleFactor)
            return this._getStageScaleFactor();
        try {
            return St.ThemeContext.get_for_stage(global.stage).scale_factor;
        } catch {
            return 1;
        }
    }

    _getFocusedWindow() {
        try {
            return this._display?.get_focus_window?.() ?? this._display?.focus_window ?? null;
        } catch {
            return null;
        }
    }

    _isOnActiveWorkspace(metaWindow) {
        if (!metaWindow || isObjectDisposed(metaWindow))
            return false;

        try {
            if (typeof metaWindow.is_on_all_workspaces === 'function' && metaWindow.is_on_all_workspaces())
                return true;

            const activeWorkspace = this._workspaceManager?.get_active_workspace?.() ?? null;
            if (!activeWorkspace)
                return true;

            if (typeof metaWindow.located_on_workspace === 'function')
                return Boolean(metaWindow.located_on_workspace(activeWorkspace));

            if (typeof metaWindow.get_workspace === 'function')
                return metaWindow.get_workspace() === activeWorkspace;
        } catch {
            return false;
        }

        return false;
    }

    _readFrameRect(metaWindow) {
        try {
            const rect = metaWindow.get_frame_rect?.();
            if (!rect)
                return null;
            return {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            };
        } catch {
            return null;
        }
    }

    _getWindowScaleFactor(metaWindow) {
        let monitorIndex = -1;
        try {
            monitorIndex = typeof metaWindow.get_monitor === 'function'
                ? metaWindow.get_monitor()
                : -1;
        } catch {
            monitorIndex = -1;
        }

        return getMonitorScale(this._layoutManager, this._display, monitorIndex, {
            stageScaleFactor: this._readStageScaleFactor(),
        });
    }

    _detachWindowScope() {
        if (this._windowScope) {
            this._windowScope.dispose();
            this._windowScope = null;
        }
    }

    _attachWindowScope(metaWindow) {
        this._detachWindowScope();
        if (this._tracker.disposed || !metaWindow || isObjectDisposed(metaWindow))
            return;

        const scope = this._tracker.createScope();
        this._windowScope = scope;

        const onWindowUpdated = () => {
            if (metaWindow !== this._focusedWindow)
                return;
            this.sync();
        };

        scope.connect(metaWindow, 'position-changed', onWindowUpdated);
        scope.connect(metaWindow, 'size-changed', onWindowUpdated);
        scope.connect(metaWindow, 'notify::minimized', onWindowUpdated);
        scope.connect(metaWindow, 'notify::fullscreen', onWindowUpdated);
        scope.connect(metaWindow, 'workspace-changed', onWindowUpdated);
        scope.connect(metaWindow, 'unmanaged', () => {
            if (metaWindow === this._focusedWindow) {
                this._focusedWindow = null;
                this._detachWindowScope();
                this._emit(null);
            }
        });
    }

    _handleFocusWindowChanged() {
        if (this._tracker.disposed)
            return;

        const focused = this._getFocusedWindow();
        if (!focused || isObjectDisposed(focused)) {
            this._focusedWindow = null;
            this._detachWindowScope();
            this._emit(null);
            return;
        }

        if (focused !== this._focusedWindow) {
            this._focusedWindow = focused;
            this._attachWindowScope(focused);
        }

        this.sync();
    }

    sync() {
        if (this._tracker.disposed)
            return;

        const metaWindow = this._focusedWindow;
        if (!metaWindow || isObjectDisposed(metaWindow)) {
            this._focusedWindow = null;
            this._detachWindowScope();
            this._emit(null);
            return;
        }

        const enabled = this._readBooleanSetting('focus-border-enabled', true);
        const autoTileOnly = this._readBooleanSetting('focus-border-auto-tile-only', true);
        const autoTileEnabled = this._readBooleanSetting('auto-tile', false);
        const borderWidth = this._readIntSetting('focus-border-width', DEFAULT_FOCUS_BORDER_WIDTH);
        const borderColor = this._readStringSetting('focus-border-color', DEFAULT_FOCUS_BORDER_COLOR);
        const overviewVisible = this._overviewVisible || Boolean(this._overview?.visible);

        const baseInfo = extractEligibilityInfo(metaWindow);
        const windowInfo = {
            ...baseInfo,
            onActiveWorkspace: this._isOnActiveWorkspace(metaWindow),
        };
        const frameRect = this._readFrameRect(metaWindow);
        const scaleFactor = this._getWindowScaleFactor(metaWindow);

        const state = computeFocusBorderState(windowInfo, frameRect, {
            enabled,
            autoTileOnly,
            autoTileEnabled,
            overviewVisible,
            normalWindowType: Meta.WindowType.NORMAL,
            borderWidth,
            borderColor,
            scaleFactor,
        });

        this._emit(state);
    }

    _emit(state) {
        if (!this._onFocusBorderChange)
            return;
        this._onFocusBorderChange(state);
    }
}
