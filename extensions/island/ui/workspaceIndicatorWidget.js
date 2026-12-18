/**
 * ui/workspaceIndicatorWidget.js
 *
 * Single responsibility: reusable workspace dot-strip and optional number-label
 * indicator widget shared across CompactView and MicroCapsuleView.
 *
 * Supports both workspace indicator styles (`dots`: GNOME-style dots + active
 * dash/pill, and `numbers`: compact workspace number label) with full
 * ResourceTracker and isObjectDisposed() lifecycle safety.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    MAX_COMPACT_WORKSPACE_DOTS,
    WORKSPACE_INDICATOR_STYLES,
    computeCompactDotWindow,
    normalizeWorkspaceIndicatorStyle,
} from '../logic/workspaceLogic.js';
import {isActorAlive} from './viewUtils.js';

export class WorkspaceIndicatorWidget {
    constructor(tracker, {
        style = WORKSPACE_INDICATOR_STYLES.NUMBERS,
        allowNumbers = true,
        minCount = 0,
        dotsBoxClass = 'nomon-island-workspace-dots',
        dotClass = 'nomon-island-workspace-dot',
        activeDotClass = 'nomon-island-workspace-dot-active',
        edgeDotClass = 'nomon-island-workspace-dot-edge',
        labelClass = 'nomon-island-workspace-badge-label',
        maxDots = MAX_COMPACT_WORKSPACE_DOTS,
    } = {}) {
        this._allowNumbers = Boolean(allowNumbers);
        this._minCount = Number.isFinite(minCount) && minCount > 0 ? Math.trunc(minCount) : 0;
        this._activeDotClass = activeDotClass;
        this._edgeDotClass = edgeDotClass;
        this._maxDots = Number.isFinite(maxDots) && maxDots > 0
            ? Math.trunc(maxDots)
            : MAX_COMPACT_WORKSPACE_DOTS;
        this._style = this._allowNumbers
            ? normalizeWorkspaceIndicatorStyle(style)
            : WORKSPACE_INDICATOR_STYLES.DOTS;
        this._activeIndex = 0;
        this._workspaceCount = this._minCount;
        this._labelLength = 1;
        this._visibleDotCount = this._minCount > 0 ? 1 : 0;
        this._dotWidgets = [];
        this._destroyed = false;

        this._dotsBox = new St.BoxLayout({
            style_class: dotsBoxClass,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: this._style === WORKSPACE_INDICATOR_STYLES.DOTS,
        });
        for (let i = 0; i < this._maxDots; i++) {
            const dot = new St.Widget({
                style_class: dotClass,
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            this._dotsBox.add_child(dot);
            this._dotWidgets.push(dot);
        }

        if (this._allowNumbers) {
            this._workspaceLabel = new St.Label({
                style_class: labelClass,
                text: '1',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                visible: this._style !== WORKSPACE_INDICATOR_STYLES.DOTS,
            });
            this._workspaceLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            this.actor = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                y_align: Clutter.ActorAlign.CENTER,
            });
            this.actor.add_child(this._workspaceLabel);
            this.actor.add_child(this._dotsBox);
        } else {
            this._workspaceLabel = null;
            this.actor = this._dotsBox;
        }

        tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._syncContent();
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    get style() {
        return this._style;
    }

    get workspaceCount() {
        return this._workspaceCount;
    }

    get visibleDotCount() {
        return this._visibleDotCount;
    }

    get labelLength() {
        return this._labelLength;
    }

    /**
     * Switches between `dots` and `numbers` styles (when numbers are allowed).
     * Returns true when the active style changed.
     */
    setStyle(style) {
        if (!this._isAlive() || !this._allowNumbers)
            return false;

        const nextStyle = normalizeWorkspaceIndicatorStyle(style);
        if (this._style === nextStyle)
            return false;

        this._style = nextStyle;
        this._syncContent();
        return true;
    }

    /**
     * Updates active workspace index and total workspace count.
     * Returns a metrics object indicating whether visible width-affecting
     * attributes (dot count or number digit length) changed.
     */
    update({activeIndex, displayIndex, count} = {}) {
        if (!this._isAlive()) {
            return {
                changed: false,
                dotCountChanged: false,
                labelLengthChanged: false,
                count: this._workspaceCount,
                displayIndex: 1,
            };
        }

        const safeCount = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
        const safeDisplay = Number.isFinite(displayIndex) && displayIndex > 0
            ? Math.trunc(displayIndex)
            : 1;
        const safeActive = Number.isFinite(activeIndex)
            ? Math.max(0, Math.trunc(activeIndex))
            : Math.max(0, safeDisplay - 1);

        const prevDotCount = this._visibleDotCount;
        const prevLabelLength = this._labelLength;
        const nextLabelText = String(safeDisplay);

        this._workspaceCount = safeCount > 0 ? safeCount : this._minCount;
        this._activeIndex = safeActive;
        this._labelLength = nextLabelText.length;

        if (this._workspaceLabel && !isObjectDisposed(this._workspaceLabel))
            this._workspaceLabel.text = nextLabelText;

        this._syncContent();

        const dotCountChanged = prevDotCount !== this._visibleDotCount;
        const labelLengthChanged = prevLabelLength !== this._labelLength;
        const changed = this._style === WORKSPACE_INDICATOR_STYLES.DOTS
            ? dotCountChanged
            : labelLengthChanged;

        return {
            changed,
            dotCountChanged,
            labelLengthChanged,
            count: safeCount,
            displayIndex: safeDisplay,
        };
    }

    _syncContent() {
        if (!this._isAlive())
            return;

        const useDots = this._style === WORKSPACE_INDICATOR_STYLES.DOTS;
        if (this._workspaceLabel && !isObjectDisposed(this._workspaceLabel))
            this._workspaceLabel.visible = !useDots;
        if (!isObjectDisposed(this._dotsBox))
            this._dotsBox.visible = useDots;

        if (!useDots) {
            this._visibleDotCount = 0;
            return;
        }

        const effectiveCount = Math.max(this._minCount, this._workspaceCount);
        const effectiveActive = effectiveCount > 0
            ? Math.min(Math.max(0, this._activeIndex), effectiveCount - 1)
            : 0;
        const win = computeCompactDotWindow(
            effectiveActive,
            effectiveCount,
            this._maxDots
        );
        this._visibleDotCount = this._minCount > 0
            ? Math.max(1, win.indices.length)
            : win.indices.length;

        for (let i = 0; i < this._dotWidgets.length; i++) {
            const dot = this._dotWidgets[i];
            if (isObjectDisposed(dot))
                continue;

            if (i >= win.indices.length) {
                dot.visible = false;
                dot.remove_style_class_name(this._activeDotClass);
                dot.remove_style_class_name(this._edgeDotClass);
                continue;
            }

            const wsIndex = win.indices[i];
            const isActive = wsIndex === win.activeIndex;
            const isEdge = !isActive && (
                (i === 0 && win.hasMoreLeft) ||
                (i === win.indices.length - 1 && win.hasMoreRight)
            );

            dot.visible = true;
            if (isActive)
                dot.add_style_class_name(this._activeDotClass);
            else
                dot.remove_style_class_name(this._activeDotClass);

            if (isEdge)
                dot.add_style_class_name(this._edgeDotClass);
            else
                dot.remove_style_class_name(this._edgeDotClass);
        }
    }
}
