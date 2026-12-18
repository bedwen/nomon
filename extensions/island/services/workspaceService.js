/**
 * services/workspaceService.js
 *
 * Single responsibility: observe GNOME Shell's global.workspace_manager via
 * ResourceTracker and expose workspace state and switching helpers with safe
 * bounds clamping and timestamps.
 */

export class WorkspaceService {
    constructor(tracker, onChange, {
        workspaceManager = globalThis.global?.workspace_manager ?? null,
        getCurrentTime = () => globalThis.global?.get_current_time?.() ?? 0,
    } = {}) {
        this._tracker = tracker;
        this._scope = tracker.createScope();
        this._onChange = onChange;
        this._workspaceManager = workspaceManager;
        this._getCurrentTime = getCurrentTime;
        this._destroyed = false;
        this._lastState = null;

        if (this._workspaceManager) {
            const onUpdate = () => this._emit();
            this._scope.connect(this._workspaceManager, 'active-workspace-changed', onUpdate);
            this._scope.connect(this._workspaceManager, 'notify::n-workspaces', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspace-added', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspace-removed', onUpdate);
            this._scope.connect(this._workspaceManager, 'workspaces-reordered', onUpdate);
        }

        this._tracker.addCleanup(() => this.destroy());

        this._emit();
    }

    get activeIndex() {
        return this.getState().activeIndex;
    }

    get displayIndex() {
        return this.getState().displayIndex;
    }

    get count() {
        return this.getState().count;
    }

    getState() {
        if (this._destroyed || !this._workspaceManager) {
            return {
                activeIndex: -1,
                displayIndex: 1,
                count: 0,
            };
        }

        const rawCount = typeof this._workspaceManager.get_n_workspaces === 'function'
            ? this._workspaceManager.get_n_workspaces()
            : this._workspaceManager.n_workspaces;
        const count = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : 0;

        if (count === 0) {
            return {
                activeIndex: -1,
                displayIndex: 1,
                count: 0,
            };
        }

        const rawActive = typeof this._workspaceManager.get_active_workspace_index === 'function'
            ? this._workspaceManager.get_active_workspace_index()
            : 0;
        const activeIndex = Number.isFinite(rawActive)
            ? Math.max(0, Math.min(count - 1, Math.trunc(rawActive)))
            : 0;

        return {
            activeIndex,
            displayIndex: activeIndex + 1,
            count,
        };
    }

    _getSafeTimestamp() {
        try {
            const ts = this._getCurrentTime?.();
            return Number.isFinite(ts) && ts >= 0 ? Math.trunc(ts) : 0;
        } catch {
            return 0;
        }
    }

    activateWorkspace(index) {
        if (this._destroyed || !this._workspaceManager)
            return false;

        if (!Number.isFinite(index))
            return false;

        const target = Math.trunc(index);
        const {activeIndex, count} = this.getState();
        if (count <= 0 || target < 0 || target >= count)
            return false;

        if (target === activeIndex)
            return false;

        const workspace = this._workspaceManager.get_workspace_by_index?.(target);
        if (!workspace || typeof workspace.activate !== 'function')
            return false;

        workspace.activate(this._getSafeTimestamp());
        return true;
    }

    switchRelative(delta) {
        if (this._destroyed || !this._workspaceManager)
            return false;

        if (!Number.isFinite(delta) || delta === 0)
            return false;

        const {activeIndex, count} = this.getState();
        if (count <= 1 || activeIndex < 0)
            return false;

        const step = Math.abs(delta) < 1 ? Math.sign(delta) : Math.trunc(delta);
        const target = Math.max(0, Math.min(count - 1, activeIndex + step));
        if (target === activeIndex)
            return false;

        return this.activateWorkspace(target);
    }

    _emit() {
        if (this._destroyed)
            return;

        const state = this.getState();
        if (this._lastState &&
            this._lastState.activeIndex === state.activeIndex &&
            this._lastState.count === state.count)
            return;

        this._lastState = state;
        this._onChange?.(state);
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._scope?.dispose();
        this._scope = null;
        this._workspaceManager = null;
        this._onChange = null;
        this._lastState = null;
    }
}
