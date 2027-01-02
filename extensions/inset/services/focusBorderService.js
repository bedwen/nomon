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

const Meta = await import('gi://Meta').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);
const Main = await import('resource:///org/gnome/shell/ui/main.js').catch(() => null);

const {isObjectDisposed} = await import('../lib/shared/lifecycle.js')
    .catch(() => import('../../../shared/lifecycle.js'));
const {watchSettings} = await import('../lib/shared/settings.js')
    .catch(() => import('../../../shared/settings.js'));
import {
    DEFAULT_FOCUS_BORDER_COLOR,
    DEFAULT_FOCUS_BORDER_WIDTH,
    computeFocusBorderState,
    resolveFocusBorderCornerRadius,
} from '../logic/focusBorderLogic.js';
import {
    extractEligibilityInfo,
    getMonitorScale,
    isWindowAnyMaximized,
} from './insetWindowUtils.js';

const CACHED_SETTING_KEYS = Object.freeze([
    'focus-border-enabled',
    'focus-border-auto-tile-only',
    'auto-tile',
    'focus-border-width',
    'focus-border-color',
]);

export class FocusBorderService {
    constructor(tracker, settings, {
        display = globalThis.global?.display ?? null,
        workspaceManager = globalThis.global?.workspace_manager ?? null,
        layoutManager = Main?.layoutManager ?? null,
        overview = Main?.overview ?? null,
        normalWindowType = Meta?.WindowType?.NORMAL ?? 0,
        themeContext = undefined,
        themeState = null,
        getStageScaleFactor = null,
        isWindowTiled = null,
        onFocusBorderChange = null,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._display = display;
        this._workspaceManager = workspaceManager;
        this._layoutManager = layoutManager;
        this._overview = overview;
        this._normalWindowType = normalWindowType;
        this._themeContext = themeContext !== undefined
            ? themeContext
            : this._resolveDefaultThemeContext();
        this._themeState = {
            dark: themeState?.dark !== false,
            highContrast: Boolean(themeState?.highContrast),
        };
        this._getStageScaleFactor = typeof getStageScaleFactor === 'function'
            ? getStageScaleFactor
            : null;
        this._isWindowTiledCallback = typeof isWindowTiled === 'function'
            ? isWindowTiled
            : null;
        this._onFocusBorderChange = typeof onFocusBorderChange === 'function'
            ? onFocusBorderChange
            : null;

        this._windowScope = null;
        this._focusedWindow = null;
        this._scheduledSyncId = 0;
        this._overviewVisible = Boolean(this._overview?.visible);
        this._settingsCache = {
            enabled: true,
            autoTileOnly: true,
            autoTileEnabled: false,
            borderWidth: DEFAULT_FOCUS_BORDER_WIDTH,
            borderColor: DEFAULT_FOCUS_BORDER_COLOR,
        };
        this._refreshSettingsCache();

        if (this._settings && typeof this._settings.connect === 'function') {
            const watchableKeys = CACHED_SETTING_KEYS.filter(key =>
                !this._settings.settings_schema || this._settings.settings_schema.has_key(key)
            );
            watchSettings(this._tracker, this._settings, watchableKeys, () => {
                this._handleSettingsChanged();
            });
        }

        if (this._display && typeof this._display.connect === 'function') {
            this._tracker.connect(this._display, 'notify::focus-window', () => {
                this._handleFocusWindowChanged();
            });
            this._tracker.connect(this._display, 'window-entered-monitor', (_display, _monitor, metaWindow) => {
                if (metaWindow && metaWindow === this._focusedWindow)
                    this.sync();
            });
            this._tracker.connect(this._display, 'restacked', () => {
                if (!this._isActive() || this._overviewVisible || !this._focusedWindow)
                    return;
                this._scheduleSync();
            });
        }

        if (this._overview && typeof this._overview.connect === 'function') {
            this._tracker.connect(this._overview, 'showing', () => {
                this._overviewVisible = true;
                this._cancelScheduledSync();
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

        if (
            this._themeContext &&
            !isObjectDisposed(this._themeContext) &&
            typeof this._themeContext.connect === 'function'
        ) {
            this._tracker.connect(this._themeContext, 'notify::scale-factor', () => {
                this.sync();
            });
        }

        this._tracker.addCleanup(() => {
            this._cancelScheduledSync();
            this._detachWindowScope();
            this._focusedWindow = null;
            this._themeContext = null;
            this._emit(null);
        });

        this._handleFocusWindowChanged();
    }

    _refreshSettingsCache() {
        this._settingsCache = {
            enabled: this._readBooleanSetting('focus-border-enabled', true),
            autoTileOnly: this._readBooleanSetting('focus-border-auto-tile-only', true),
            autoTileEnabled: this._readBooleanSetting('auto-tile', false),
            borderWidth: this._readIntSetting('focus-border-width', DEFAULT_FOCUS_BORDER_WIDTH),
            borderColor: this._readStringSetting('focus-border-color', DEFAULT_FOCUS_BORDER_COLOR),
        };
    }

    _isActive() {
        const {enabled, autoTileOnly, autoTileEnabled} = this._settingsCache;
        return Boolean(enabled && (!autoTileOnly || autoTileEnabled));
    }

    _handleSettingsChanged() {
        if (this._tracker.disposed)
            return;

        const wasActive = this._isActive();
        this._refreshSettingsCache();
        const isActive = this._isActive();

        if (!isActive) {
            this._focusedWindow = null;
            this._detachWindowScope();
            this._emit(null);
            return;
        }

        if (!wasActive || !this._focusedWindow || isObjectDisposed(this._focusedWindow)) {
            const focused = this._getFocusedWindow();
            if (!focused || isObjectDisposed(focused)) {
                this._focusedWindow = null;
                this._detachWindowScope();
                this._emit(null);
                return;
            }
            this._focusedWindow = focused;
            this._attachWindowScope(focused);
        }

        this.sync();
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

    _resolveDefaultThemeContext() {
        try {
            const stage = globalThis.global?.stage ?? null;
            if (!stage || !St?.ThemeContext?.get_for_stage)
                return null;
            return St.ThemeContext.get_for_stage(stage) ?? null;
        } catch {
            return null;
        }
    }

    setThemeState(themeState) {
        if (this._tracker.disposed)
            return;
        const nextDark = themeState?.dark !== false;
        const nextHighContrast = Boolean(themeState?.highContrast);
        if (
            this._themeState.dark === nextDark &&
            this._themeState.highContrast === nextHighContrast
        )
            return;
        this._themeState = {
            dark: nextDark,
            highContrast: nextHighContrast,
        };
        this.sync();
    }

    _readStageScaleFactor() {
        if (this._getStageScaleFactor) {
            try {
                const scale = this._getStageScaleFactor();
                return Number.isFinite(scale) && scale > 0 ? scale : 1;
            } catch {
                return 1;
            }
        }
        try {
            const ctx = (this._themeContext && !isObjectDisposed(this._themeContext))
                ? this._themeContext
                : this._resolveDefaultThemeContext();
            const scale = ctx?.scale_factor;
            return Number.isFinite(scale) && scale > 0 ? scale : 1;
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

    _getWindowScaleFactor(metaWindow, stageScaleFactor = this._readStageScaleFactor()) {
        let monitorIndex = -1;
        try {
            monitorIndex = typeof metaWindow.get_monitor === 'function'
                ? metaWindow.get_monitor()
                : -1;
        } catch {
            monitorIndex = -1;
        }

        return getMonitorScale(this._layoutManager, this._display, monitorIndex, {
            stageScaleFactor,
        });
    }

    _cancelScheduledSync() {
        if (this._scheduledSyncId) {
            this._tracker.removeSource(this._scheduledSyncId);
            this._scheduledSyncId = 0;
        }
    }

    _scheduleSync() {
        if (this._tracker.disposed || this._scheduledSyncId)
            return;
        this._scheduledSyncId = this._tracker.idle(() => {
            this._scheduledSyncId = 0;
            this.sync();
            return false;
        });
    }

    _detachWindowScope() {
        this._cancelScheduledSync();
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

        const onGeometryUpdated = () => {
            if (metaWindow !== this._focusedWindow)
                return;
            this._scheduleSync();
        };

        const onWindowUpdated = () => {
            if (metaWindow !== this._focusedWindow)
                return;
            this.sync();
        };

        scope.connect(metaWindow, 'position-changed', onGeometryUpdated);
        scope.connect(metaWindow, 'size-changed', onGeometryUpdated);
        scope.connect(metaWindow, 'notify::minimized', onWindowUpdated);
        scope.connect(metaWindow, 'notify::fullscreen', onWindowUpdated);
        scope.connect(metaWindow, 'notify::maximized-horizontally', onWindowUpdated);
        scope.connect(metaWindow, 'notify::maximized-vertically', onWindowUpdated);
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

        if (!this._isActive()) {
            this._focusedWindow = null;
            this._detachWindowScope();
            this._emit(null);
            return;
        }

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
        this._cancelScheduledSync();
        if (this._tracker.disposed)
            return;

        const overviewVisible = this._overviewVisible || Boolean(this._overview?.visible);
        if (!this._isActive() || overviewVisible) {
            if (!this._isActive()) {
                this._focusedWindow = null;
                this._detachWindowScope();
            }
            this._emit(null);
            return;
        }

        const metaWindow = this._focusedWindow;
        if (!metaWindow || isObjectDisposed(metaWindow)) {
            this._focusedWindow = null;
            this._detachWindowScope();
            this._emit(null);
            return;
        }

        const {
            enabled,
            autoTileOnly,
            autoTileEnabled,
            borderWidth,
            borderColor,
        } = this._settingsCache;

        const baseInfo = extractEligibilityInfo(metaWindow);
        const windowInfo = {
            ...baseInfo,
            onActiveWorkspace: this._isOnActiveWorkspace(metaWindow),
        };
        const frameRect = this._readFrameRect(metaWindow);
        const stageScaleFactor = this._readStageScaleFactor();
        const scaleFactor = this._getWindowScaleFactor(metaWindow, stageScaleFactor);

        const state = computeFocusBorderState(windowInfo, frameRect, {
            enabled,
            autoTileOnly,
            autoTileEnabled,
            overviewVisible,
            normalWindowType: this._normalWindowType,
            borderWidth,
            borderColor,
            scaleFactor,
            stageScaleFactor,
        });

        if (!state) {
            this._emit(null);
            return;
        }

        const windowActor = this._getWindowActor(metaWindow);
        const isMaximized = isWindowAnyMaximized(metaWindow);
        const isTiled = this._isWindowTiled(metaWindow, isMaximized);
        const cornerRadius = resolveFocusBorderCornerRadius({
            isTiled,
            isMaximized,
        });

        this._emit({
            ...state,
            windowActor,
            isTiled,
            isMaximized,
            cornerRadius,
            dark: this._themeState.dark,
            highContrast: this._themeState.highContrast,
        });
    }

    _getWindowActor(metaWindow) {
        if (!metaWindow || isObjectDisposed(metaWindow))
            return null;
        try {
            const actor = typeof metaWindow.get_compositor_private === 'function'
                ? metaWindow.get_compositor_private()
                : null;
            if (!actor || isObjectDisposed(actor))
                return null;
            return actor;
        } catch {
            return null;
        }
    }

    _isWindowTiled(metaWindow, isMaximized = false) {
        if (isMaximized)
            return true;
        if (this._isWindowTiledCallback) {
            try {
                if (this._isWindowTiledCallback(metaWindow))
                    return true;
            } catch {
                // Fall back to settings state
            }
        }
        return Boolean(this._settingsCache.autoTileEnabled && !this._isWindowTiledCallback);
    }

    _emit(state) {
        if (!this._onFocusBorderChange)
            return;
        this._onFocusBorderChange(state);
    }
}
