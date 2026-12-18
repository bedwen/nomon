/**
 * ui/workspaceSectionView.js
 *
 * Single responsibility: pluggable expanded-view section rendering numbered
 * workspace switcher pills (1..n_workspaces) with active-state highlighting,
 * keyboard accessibility, and leak-free dynamic signal scoping.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

import {
    WORKSPACE_INDICATOR_STYLES,
    normalizeWorkspaceIndicatorStyle,
} from '../services/workspaceService.js';
import {computeHorizontalScrollTarget} from './motionLogic.js';

const FALLBACK_ROW_HEIGHT = 40;

function getScaleFactor() {
    const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export class WorkspaceSectionView {
    constructor(tracker, {onSelectWorkspace} = {}) {
        this._tracker = tracker;
        this._onSelectWorkspace = onSelectWorkspace;
        this._pillScope = null;
        this._pillButtons = [];
        this._renderedCount = 0;
        this._indicatorStyle = WORKSPACE_INDICATOR_STYLES.NUMBERS;
        this._lastActiveIndex = 0;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-workspace-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._headingLabel = new St.Label({
            style_class: 'nomon-island-workspace-heading',
            text: 'Workspaces',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.add_child(this._headingLabel);

        this._pillsScroll = new St.ScrollView({
            style_class: 'nomon-island-workspace-scroll',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
        });

        this._pillsBox = new St.BoxLayout({
            style_class: 'nomon-island-workspace-pills',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pillsScroll.set_child(this._pillsBox);
        this.actor.add_child(this._pillsScroll);

        this._tracker.addCleanup(() => this._clearPills());
    }

    setIndicatorStyle(style) {
        const nextStyle = normalizeWorkspaceIndicatorStyle(style);
        if (this._indicatorStyle === nextStyle)
            return false;

        this._indicatorStyle = nextStyle;
        if (this._renderedCount > 0) {
            this._rebuildPills(this._renderedCount);
            this._syncActiveState(this._lastActiveIndex);
        }
        return Boolean(this.actor.visible);
    }

    _clearPills() {
        if (this._pillScope) {
            this._pillScope.dispose();
            this._pillScope = null;
        }

        for (const btn of this._pillButtons) {
            if (isObjectDisposed(btn))
                continue;
            try {
                btn.destroy();
            } catch {
                // Button already destroyed
            }
        }
        this._pillButtons = [];
        this._renderedCount = 0;
    }

    _rebuildPills(count) {
        this._clearPills();
        if (count <= 0)
            return;

        const useDots = this._indicatorStyle === WORKSPACE_INDICATOR_STYLES.DOTS;
        this._pillScope = this._tracker.createScope();
        for (let i = 0; i < count; i++) {
            const displayIndex = i + 1;
            let btn;
            if (useDots) {
                const indicator = new St.Widget({
                    style_class: 'nomon-island-workspace-dot-indicator',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                btn = new St.Button({
                    style_class: 'nomon-island-workspace-dot-btn',
                    child: indicator,
                    accessible_name: `Switch to workspace ${displayIndex}`,
                    reactive: true,
                    can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            } else {
                btn = new St.Button({
                    style_class: 'nomon-island-workspace-pill',
                    label: String(displayIndex),
                    accessible_name: `Switch to workspace ${displayIndex}`,
                    reactive: true,
                    can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            }
            this._pillScope.connect(btn, 'clicked', () => {
                this._onSelectWorkspace?.(i);
            });
            this._pillsBox.add_child(btn);
            this._pillButtons.push(btn);
        }

        this._renderedCount = count;
    }

    _syncActiveState(activeIndex) {
        const useDots = this._indicatorStyle === WORKSPACE_INDICATOR_STYLES.DOTS;
        let activeButton = null;
        for (let i = 0; i < this._pillButtons.length; i++) {
            const btn = this._pillButtons[i];
            const isActive = i === activeIndex;
            const displayIndex = i + 1;

            if (useDots) {
                const indicator = btn.get_child?.() ?? btn.child;
                if (isActive) {
                    indicator?.add_style_class_name?.('nomon-island-workspace-dot-active');
                    activeButton = btn;
                } else {
                    indicator?.remove_style_class_name?.('nomon-island-workspace-dot-active');
                }
            } else if (isActive) {
                btn.add_style_class_name('nomon-island-workspace-pill-active');
                activeButton = btn;
            } else {
                btn.remove_style_class_name('nomon-island-workspace-pill-active');
            }

            btn.accessible_name = isActive
                ? `Workspace ${displayIndex} (active)`
                : `Switch to workspace ${displayIndex}`;
        }

        if (activeButton) {
            if (!this._ensurePillVisible(activeButton)) {
                this._pillScope?.idle(() => {
                    this._ensurePillVisible(activeButton);
                    return false;
                });
            }
        }
    }

    /**
     * Updates the workspace pills. Returns true when workspace count or
     * section visibility changed so the host shell can relayout.
     */
    updateWorkspace({activeIndex, count}) {
        const previousCount = this._renderedCount;
        const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
        const nextVisible = safeCount > 0;
        const visibilityChanged = this.actor.visible !== nextVisible;

        this._lastActiveIndex = Number.isFinite(activeIndex) ? Math.trunc(activeIndex) : 0;
        this.actor.visible = nextVisible;

        if (safeCount !== this._renderedCount)
            this._rebuildPills(safeCount);

        this._syncActiveState(this._lastActiveIndex);

        return visibilityChanged || safeCount !== previousCount;
    }

    _ensurePillVisible(button) {
        if (!button || !this._pillsScroll)
            return false;

        try {
            if (typeof button.has_allocation === 'function' && !button.has_allocation())
                return false;

            const adjustment = this._pillsScroll.hadjustment ?? this._pillsScroll.get_hadjustment?.();
            if (!adjustment)
                return false;

            const box = button.get_allocation_box?.();
            if (!box)
                return false;

            const target = computeHorizontalScrollTarget({
                current: adjustment.value,
                lower: adjustment.lower ?? 0,
                upper: adjustment.upper,
                pageSize: adjustment.page_size,
                actorLeft: box.x1,
                actorRight: box.x2,
            });
            if (target !== null)
                adjustment.value = target;

            return Number.isFinite(adjustment.page_size) && adjustment.page_size > 0;
        } catch {
            // Safe no-op in headless or unallocated states
            return false;
        }
    }

    getPreferredHeight(forWidth = -1) {
        if (!this.actor?.visible)
            return 0;

        if (this.actor?.get_stage?.()) {
            try {
                const [, natHeight] = this.actor.get_preferred_height(forWidth);
                if (Number.isFinite(natHeight) && natHeight > 0)
                    return Math.ceil(natHeight);
            } catch {
                // Fall back to scale-aware estimate below
            }
        }

        return Math.round(FALLBACK_ROW_HEIGHT * getScaleFactor());
    }
}
