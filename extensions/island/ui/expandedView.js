/**
 * ui/expandedView.js
 *
 * Single responsibility: compose the expanded Nomon Island card header
 * (clickable date opening Calendar + unified system capsule + Quick Settings
 * trigger) and host pluggable content sections (OCP).
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

const HEADER_BASE_HEIGHT = 64;
const SECTION_SPACING = 10;
const SPLIT_ROW_SPACING = 8;
const UNIFIED_LEFT_MAX_WIDTH_PX = 156;

/**
 * Composes two equal half-width cards side by side in a symmetric 50/50
 * horizontal row using a homogeneous Clutter.GridLayout so neither card
 * stretches past 50% regardless of child content width.
 */
export class ExpandedSplitRow {
    constructor(tracker, leftSection, rightSection) {
        this._tracker = tracker;
        this._leftSection = leftSection;
        this._rightSection = rightSection;
        this._destroyed = false;

        this._layout = new Clutter.GridLayout({
            column_homogeneous: true,
            row_homogeneous: true,
            column_spacing: Math.round(SPLIT_ROW_SPACING * getScaleFactor()),
        });

        this.actor = new St.Widget({
            style_class: 'nomon-island-split-row',
            layout_manager: this._layout,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        if (this._leftSection?.actor)
            this._layout.attach(this._leftSection.actor, 0, 0, 1, 1);
        if (this._rightSection?.actor)
            this._layout.attach(this._rightSection.actor, 1, 0, 1, 1);

        const syncSpacing = () => {
            if (this._isAlive() && this._layout)
                this.syncVisibility();
        };

        const themeContext = !isObjectDisposed(global.stage)
            ? St.ThemeContext.get_for_stage(global.stage)
            : null;
        if (themeContext)
            this._tracker.connect(themeContext, 'notify::scale-factor', syncSpacing);
        if (Main.layoutManager)
            this._tracker.connect(Main.layoutManager, 'monitors-changed', syncSpacing);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    syncVisibility() {
        if (!this._isAlive())
            return false;

        const leftVisible = Boolean(this._leftSection?.actor && isActorAlive(this._leftSection.actor) && this._leftSection.actor.visible);
        const rightVisible = Boolean(this._rightSection?.actor && isActorAlive(this._rightSection.actor) && this._rightSection.actor.visible);
        const anyVisible = leftVisible || rightVisible;
        const bothVisible = leftVisible && rightVisible;

        if (this._layout) {
            this._layout.column_homogeneous = bothVisible;
            this._layout.column_spacing = bothVisible
                ? Math.round(SPLIT_ROW_SPACING * getScaleFactor(this.actor))
                : 0;
        }

        const changed = this.actor.visible !== anyVisible;
        this.actor.visible = anyVisible;
        return changed;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(
            this.actor,
            scaleFactor => {
                const leftVisible = Boolean(this._leftSection?.actor?.visible);
                const rightVisible = Boolean(this._rightSection?.actor?.visible);
                const bothVisible = leftVisible && rightVisible;
                const spacing = bothVisible ? Math.round(SPLIT_ROW_SPACING * scaleFactor) : 0;
                const childWidth = bothVisible
                    ? (forWidth > spacing ? Math.floor((forWidth - spacing) / 2) : -1)
                    : forWidth;
                const leftHeight = leftVisible ? (this._leftSection?.getPreferredHeight?.(childWidth) ?? 0) : 0;
                const rightHeight = rightVisible ? (this._rightSection?.getPreferredHeight?.(childWidth) ?? 0) : 0;
                return Math.max(
                    Number.isFinite(leftHeight) ? leftHeight : 0,
                    Number.isFinite(rightHeight) ? rightHeight : 0
                );
            },
            {forWidth}
        );
    }
}

/**
 * Composes two compact control sections inside a single sleek obsidian pill
 * capsule separated by a subtle vertical divider when both are visible.
 * The left section takes only the space its content needs; the right section
 * expands smoothly to fill the remaining width with zero dead space.
 */
export class ExpandedUnifiedBar {
    constructor(tracker, leftSection, rightSection) {
        this._tracker = tracker;
        this._leftSection = leftSection;
        this._rightSection = rightSection;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-unified-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._divider = new St.Widget({
            style_class: 'nomon-island-unified-divider',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        if (this._leftSection?.actor) {
            this._leftSection.actor.x_expand = false;
            this._leftSection.actor.y_align = Clutter.ActorAlign.CENTER;
            this.actor.add_child(this._leftSection.actor);
        }
        this.actor.add_child(this._divider);
        if (this._rightSection?.actor) {
            this._rightSection.actor.x_expand = true;
            this._rightSection.actor.y_align = Clutter.ActorAlign.CENTER;
            this.actor.add_child(this._rightSection.actor);
        }

        const syncScale = () => {
            if (this._isAlive())
                this.syncVisibility();
        };
        const themeContext = !isObjectDisposed(global.stage)
            ? St.ThemeContext.get_for_stage(global.stage)
            : null;
        if (themeContext)
            this._tracker.connect(themeContext, 'notify::scale-factor', syncScale);
        if (Main.layoutManager)
            this._tracker.connect(Main.layoutManager, 'monitors-changed', syncScale);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    syncVisibility() {
        if (!this._isAlive())
            return false;

        const leftVisible = Boolean(
            this._leftSection?.actor &&
            isActorAlive(this._leftSection.actor) &&
            this._leftSection.actor.visible
        );
        const rightVisible = Boolean(
            this._rightSection?.actor &&
            isActorAlive(this._rightSection.actor) &&
            this._rightSection.actor.visible
        );
        const anyVisible = leftVisible || rightVisible;
        const bothVisible = leftVisible && rightVisible;

        if (!isObjectDisposed(this._divider))
            this._divider.visible = bothVisible;

        if (this._leftSection?.actor && isActorAlive(this._leftSection.actor)) {
            this._leftSection.actor.x_expand = leftVisible && !rightVisible;
            if (bothVisible) {
                const maxWidthPx = Math.round(UNIFIED_LEFT_MAX_WIDTH_PX * getScaleFactor(this.actor));
                this._leftSection.actor.set_style(`max-width: ${maxWidthPx}px;`);
            } else {
                this._leftSection.actor.set_style(null);
            }
        }

        const changed = this.actor.visible !== anyVisible;
        this.actor.visible = anyVisible;
        return changed;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.ceil(32 * scaleFactor),
            {requireStage: false, forWidth}
        );
    }
}

export class ExpandedView {
    constructor(tracker, {
        onOpenCalendar,
        onToggleEditMode,
        onOpenQuickSettings,
        headerExtraButtons = [],
        sections = [],
        editorSection = null,
        tooltip = null,
        animator = null,
    }) {
        this._tracker = tracker;
        this._sections = [];
        this._editorSection = editorSection;
        this._tooltip = tooltip;
        this._animator = animator;
        this._editMode = false;
        this._visible = false;
        this._destroyed = false;
        this._headerExtraButtons = Array.isArray(headerExtraButtons)
            ? headerExtraButtons.filter(Boolean)
            : [];

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-expanded',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            visible: false,
            opacity: 0,
        });
        this.actor.set_pivot_point(0.5, 0.0);
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._headerRow = headerRow;

        this._dateLabel = new St.Label({
            style_class: 'nomon-island-header-date',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dateLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._dateBtn = new St.Button({
            style_class: 'nomon-island-header-date-btn',
            accessible_name: 'Open Calendar and Notifications',
            child: this._dateLabel,
            reactive: true,
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._dateBtn, 'clicked', () => onOpenCalendar?.());
        this._tooltip?.attach(this._dateBtn);
        headerRow.add_child(this._dateBtn);

        const actionsBox = new St.BoxLayout({
            style_class: 'nomon-island-header-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._headerCapsule = new St.BoxLayout({
            style_class: 'nomon-island-header-capsule',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        const syncHeaderCapsule = () => {
            if (!this._isAlive() || isObjectDisposed(this._headerCapsule))
                return;
            this._headerCapsule.visible = this._headerExtraButtons.some(
                btn => isActorAlive(btn) && btn.visible
            );
        };
        for (const extraBtn of this._headerExtraButtons) {
            this._tooltip?.attach(extraBtn);
            this._tracker.connect(extraBtn, 'notify::visible', syncHeaderCapsule);
            this._headerCapsule.add_child(extraBtn);
        }
        actionsBox.add_child(this._headerCapsule);
        syncHeaderCapsule();

        this._editIcon = new St.Icon({
            style_class: 'nomon-island-action-icon',
            icon_name: 'document-edit-symbolic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._editBtn = new St.Button({
            style_class: 'nomon-island-icon-btn nomon-island-edit-btn',
            accessible_name: 'Customize compact pill',
            child: this._editIcon,
            reactive: Boolean(this._editorSection?.actor),
            can_focus: Boolean(this._editorSection?.actor),
            visible: Boolean(this._editorSection?.actor),
        });
        this._tracker.connect(this._editBtn, 'clicked', () => onToggleEditMode?.());
        this._tooltip?.attach(this._editBtn);
        actionsBox.add_child(this._editBtn);

        this._settingsBtn = this._createIconActionButton(
            'emblem-system-symbolic',
            'Open Quick Settings',
            onOpenQuickSettings
        );
        this._firstFocusActor = this._settingsBtn;
        actionsBox.add_child(this._settingsBtn);
        headerRow.add_child(actionsBox);

        this.actor.add_child(headerRow);

        this._bodyStack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(this._bodyStack);

        this._normalSectionsBox = new St.BoxLayout({
            style_class: 'nomon-island-sections',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        this._normalSectionsBox.set_pivot_point(0.5, 0.0);
        this._bodyStack.add_child(this._normalSectionsBox);

        for (const section of sections)
            this.addSection(section);

        if (this._editorSection?.actor) {
            this._editorSection.actor.set_pivot_point?.(0.5, 0.0);
            this._editorSection.actor.y_align = Clutter.ActorAlign.START;
            this._editorSection.actor.visible = false;
            this._editorSection.actor.opacity = 0;
            this._bodyStack.add_child(this._editorSection.actor);
        }
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _createIconActionButton(iconName, accessibleName, onClick) {
        const btn = new St.Button({
            style_class: 'nomon-island-icon-btn',
            accessible_name: accessibleName,
            child: new St.Icon({
                style_class: 'nomon-island-action-icon',
                icon_name: iconName,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(btn, 'clicked', () => onClick?.());
        this._tooltip?.attach(btn);
        return btn;
    }

    addSection(section) {
        this._sections.push(section);
        this._normalSectionsBox.add_child(section.actor);
    }

    isEditMode() {
        return this._editMode;
    }

    cancelDrag() {
        this._editorSection?.cancelDrag?.();
    }

    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this._visible === nextVisible)
            return;
        this._visible = nextVisible;
        this._syncSectionVisibility();
    }

    _syncSectionVisibility() {
        const sectionsVisible = Boolean(this._visible && !this._editMode);
        for (const section of this._sections)
            section.setVisible?.(sectionsVisible);
    }

    _snapBodyView(actor, visible) {
        if (!isActorAlive(actor))
            return;
        actor.remove_all_transitions?.();
        actor.visible = visible;
        actor.opacity = visible ? 255 : 0;
        actor.translation_y = 0;
        actor.scale_x = 1.0;
        actor.scale_y = 1.0;
    }

    setEditMode(enabled, {animate = true} = {}) {
        const nextMode = Boolean(enabled && this._editorSection?.actor);
        if (this._editMode === nextMode)
            return false;

        let restoreFocusToEditBtn = false;
        if (!nextMode && this._isAlive() && isActorAlive(this._editorSection?.actor)) {
            const stage = globalThis.global?.stage ?? null;
            const currentFocus = stage && !isObjectDisposed(stage)
                ? (stage.get_key_focus?.() ?? null)
                : null;
            if (isActorAlive(currentFocus) &&
                (currentFocus === this._editorSection.actor ||
                    this._editorSection.actor.contains?.(currentFocus)))
                restoreFocusToEditBtn = true;
        }

        this._editMode = nextMode;
        if (!nextMode)
            this._editorSection?.cancelDrag?.();

        if (!this._isAlive()) {
            this._syncSectionVisibility();
            return true;
        }

        if (!isObjectDisposed(this._editIcon)) {
            this._editIcon.icon_name = nextMode
                ? 'object-select-symbolic'
                : 'document-edit-symbolic';
        }
        if (!isObjectDisposed(this._editBtn)) {
            this._editBtn.accessible_name = nextMode
                ? 'Finish customizing compact pill'
                : 'Customize compact pill';
            if (nextMode)
                this._editBtn.add_style_class_name('nomon-island-icon-btn-active');
            else
                this._editBtn.remove_style_class_name('nomon-island-icon-btn-active');
        }

        const normalActor = this._normalSectionsBox;
        const editorActor = this._editorSection?.actor ?? null;
        if (animate && this._visible && this._animator &&
            isActorAlive(normalActor) && isActorAlive(editorActor)) {
            this._animator.crossfadeViews(
                normalActor,
                editorActor,
                nextMode,
                () => this._isAlive() && this._editMode === nextMode
            );
        } else {
            this._snapBodyView(normalActor, !nextMode);
            this._snapBodyView(editorActor, nextMode);
        }

        this._syncSectionVisibility();

        if (restoreFocusToEditBtn && isActorAlive(this._editBtn) && this._editBtn.can_focus)
            this._editBtn.grab_key_focus();

        return true;
    }

    updateClock({dateText, timeText}) {
        if (!this._isAlive() || isObjectDisposed(this._dateLabel))
            return;
        this._dateLabel.text = dateText || timeText;
    }

    focusDefault() {
        if (!this._isAlive())
            return false;
        if (this._firstFocusActor?.can_focus && this._firstFocusActor.visible) {
            this._firstFocusActor.grab_key_focus();
            return true;
        }
        if (typeof this.actor?.navigate_focus === 'function')
            return Boolean(this.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false));
        return false;
    }

    _computeFallbackSectionsHeight(scaleFactor, forWidth) {
        let total = 0;
        let visibleSections = 0;
        for (const section of this._sections) {
            const h = section.getPreferredHeight?.(forWidth) ?? 0;
            if (Number.isFinite(h) && h > 0) {
                total += h;
                visibleSections += 1;
            }
        }
        if (visibleSections > 1)
            total += (visibleSections - 1) * Math.round(SECTION_SPACING * scaleFactor);
        return total;
    }

    getMinHeaderWidth() {
        if (!this._isAlive() || !isActorAlive(this._headerRow) || !this._headerRow.get_stage?.())
            return 0;

        let natHeaderWidth = 0;
        try {
            const [, natWidth] = this._headerRow.get_preferred_width(-1);
            if (Number.isFinite(natWidth) && natWidth > 0)
                natHeaderWidth = natWidth;
        } catch {
            return 0;
        }
        if (natHeaderWidth <= 0)
            return 0;

        let horizontalChrome = 0;
        try {
            const themeNode = this.actor.get_theme_node?.();
            if (themeNode) {
                horizontalChrome =
                    themeNode.get_horizontal_padding() +
                    themeNode.get_border_width(St.Side.LEFT) +
                    themeNode.get_border_width(St.Side.RIGHT);
            }
        } catch {
            horizontalChrome = 0;
        }

        return Math.ceil(natHeaderWidth + (Number.isFinite(horizontalChrome) ? horizontalChrome : 0));
    }

    _measureStructuredHeight(forWidth = -1) {
        const scaleFactor = getScaleFactor(this.actor);
        let verticalChrome = 0;
        let horizontalChrome = 0;
        let spacing = Math.round(SECTION_SPACING * scaleFactor);
        try {
            const themeNode = this.actor.get_theme_node?.();
            if (themeNode) {
                verticalChrome = Math.ceil(
                    themeNode.get_vertical_padding() +
                    themeNode.get_border_width(St.Side.TOP) +
                    themeNode.get_border_width(St.Side.BOTTOM)
                );
                horizontalChrome = Math.ceil(
                    themeNode.get_horizontal_padding() +
                    themeNode.get_border_width(St.Side.LEFT) +
                    themeNode.get_border_width(St.Side.RIGHT)
                );
                const cssSpacing = themeNode.get_length?.('spacing');
                if (Number.isFinite(cssSpacing) && cssSpacing >= 0)
                    spacing = Math.ceil(cssSpacing);
            }
        } catch {
            verticalChrome = 0;
            horizontalChrome = 0;
        }

        const innerWidth = forWidth > horizontalChrome
            ? Math.max(1, forWidth - horizontalChrome)
            : forWidth;
        const headerHeight = measurePreferredHeight(
            this._headerRow,
            sf => Math.round(HEADER_BASE_HEIGHT * sf),
            {forWidth: innerWidth}
        );

        let targetBodyHeight = 0;
        if (this._editMode && this._editorSection) {
            const editorHeight = this._editorSection.getPreferredHeight?.(innerWidth) ?? 0;
            targetBodyHeight = Number.isFinite(editorHeight) && editorHeight > 0 ? editorHeight : 0;
        } else {
            const sectionsBoxHeight = measurePreferredHeight(
                this._normalSectionsBox,
                sf => this._computeFallbackSectionsHeight(sf, innerWidth),
                {forWidth: innerWidth}
            );
            const fallbackSectionsHeight = this._computeFallbackSectionsHeight(scaleFactor, innerWidth);
            targetBodyHeight = Math.max(
                Number.isFinite(sectionsBoxHeight) && sectionsBoxHeight > 0 ? sectionsBoxHeight : 0,
                Number.isFinite(fallbackSectionsHeight) && fallbackSectionsHeight > 0 ? fallbackSectionsHeight : 0
            );
        }

        return Math.ceil(
            verticalChrome +
            headerHeight +
            (targetBodyHeight > 0 ? spacing + targetBodyHeight : 0)
        );
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive())
            return 0;

        const isCrossfading = Boolean(
            isActorAlive(this._normalSectionsBox) &&
            isActorAlive(this._editorSection?.actor) &&
            this._normalSectionsBox.visible &&
            this._editorSection.actor.visible
        );

        if (isCrossfading)
            return this._measureStructuredHeight(forWidth);

        const directHeight = measurePreferredHeight(
            this.actor,
            scaleFactor => {
                let total = Math.round(HEADER_BASE_HEIGHT * scaleFactor);

                if (this._editMode && this._editorSection) {
                    const editorHeight = this._editorSection.getPreferredHeight?.(forWidth) ?? 0;
                    if (Number.isFinite(editorHeight) && editorHeight > 0)
                        total += editorHeight;
                    return total;
                }

                return total + this._computeFallbackSectionsHeight(scaleFactor, forWidth);
            },
            {forWidth}
        );

        if (this.actor.get_stage?.())
            return Math.max(directHeight, this._measureStructuredHeight(forWidth));

        return directHeight;
    }
}
