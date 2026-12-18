/**
 * ui/workspaceSectionView.js
 *
 * Single responsibility: pluggable half-width expanded-view card rendering
 * numbers-only workspace switcher pills (1..n_workspaces) with active-state
 * highlighting, horizontal scrolling for many workspaces, keyboard
 * accessibility, and leak-free dynamic signal scoping.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

import {computeHorizontalScrollTarget} from './motionLogic.js';

const FALLBACK_ROW_HEIGHT = 40;

function getScaleFactor() {
    if (isObjectDisposed(global.stage))
        return 1;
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
        this._lastActiveIndex = 0;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-workspace-row',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            clip_to_allocation: true,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._pillsScroll = new St.ScrollView({
            style_class: 'nomon-island-workspace-scroll',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
        });

        this._pillsBox = new St.BoxLayout({
            style_class: 'nomon-island-workspace-pills',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pillsScroll.set_child(this._pillsBox);
        this.actor.add_child(this._pillsScroll);

        this._tracker.addCleanup(() => {
            this._destroyed = true;
            this._clearPills();
        });
    }

    _isAlive() {
        return !this._destroyed && !isObjectDisposed(this.actor);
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
        if (count <= 0 || !this._isAlive() || isObjectDisposed(this._pillsBox))
            return;

        this._pillScope = this._tracker.createScope();
        for (let i = 0; i < count; i++) {
            const displayIndex = i + 1;
            const btn = new St.Button({
                style_class: 'nomon-island-workspace-pill',
                label: String(displayIndex),
                accessible_name: `Switch to workspace ${displayIndex}`,
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._pillScope.connect(btn, 'clicked', () => {
                this._onSelectWorkspace?.(i);
            });
            this._pillsBox.add_child(btn);
            this._pillButtons.push(btn);
        }

        this._renderedCount = count;
    }

    _syncActiveState(activeIndex) {
        if (!this._isAlive())
            return;

        let activeButton = null;
        for (let i = 0; i < this._pillButtons.length; i++) {
            const btn = this._pillButtons[i];
            if (isObjectDisposed(btn))
                continue;

            const isActive = i === activeIndex;
            const displayIndex = i + 1;

            if (isActive) {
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
                    if (this._isAlive() && !isObjectDisposed(activeButton))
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
        if (!this._isAlive())
            return false;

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
        if (!this._isAlive() || !button || isObjectDisposed(button) || isObjectDisposed(this._pillsScroll))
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
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        if (this.actor.get_stage?.()) {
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
