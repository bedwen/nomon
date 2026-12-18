/**
 * ui/expandedView.js
 *
 * Single responsibility: compose the expanded Nomon Island card header
 * (date + Activities / Calendar / Quick Settings triggers) and host pluggable
 * content sections (OCP).
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

const HEADER_BASE_HEIGHT = 64;
const SECTION_SPACING = 10;

function getScaleFactor() {
    const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export class ExpandedView {
    constructor(tracker, {onToggleOverview, onOpenCalendar, onOpenQuickSettings, sections = []}) {
        this._tracker = tracker;
        this._sections = [];

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-expanded',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
            visible: false,
            opacity: 0,
        });
        this.actor.set_pivot_point(0.5, 0.0);

        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._dateLabel = new St.Label({
            style_class: 'nomon-island-header-date',
            text: '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dateLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        headerRow.add_child(this._dateLabel);

        const actionsBox = new St.BoxLayout({
            style_class: 'nomon-island-header-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._firstFocusActor = this._createIconActionButton(
            'view-grid-symbolic',
            'Toggle Activities Overview',
            onToggleOverview
        );
        actionsBox.add_child(this._firstFocusActor);
        actionsBox.add_child(this._createActionButton(
            'x-office-calendar-symbolic',
            'Calendar',
            'Open Calendar and Notifications',
            onOpenCalendar
        ));
        actionsBox.add_child(this._createActionButton(
            'emblem-system-symbolic',
            'System',
            'Open Quick Settings',
            onOpenQuickSettings
        ));
        headerRow.add_child(actionsBox);

        this.actor.add_child(headerRow);

        for (const section of sections)
            this.addSection(section);
    }

    _createIconActionButton(iconName, accessibleName, onClick) {
        const btn = new St.Button({
            style_class: 'nomon-island-icon-btn',
            accessible_name: accessibleName,
            child: new St.Icon({
                style_class: 'nomon-island-action-icon',
                icon_name: iconName,
                y_align: Clutter.ActorAlign.CENTER,
            }),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(btn, 'clicked', () => onClick?.());
        return btn;
    }

    _createActionButton(iconName, labelText, accessibleName, onClick) {
        const box = new St.BoxLayout({
            style_class: 'nomon-island-action-btn-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(new St.Icon({
            style_class: 'nomon-island-action-icon',
            icon_name: iconName,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        box.add_child(new St.Label({
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const btn = new St.Button({
            style_class: 'nomon-island-action-btn',
            accessible_name: accessibleName,
            child: box,
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(btn, 'clicked', () => onClick?.());
        return btn;
    }

    addSection(section) {
        this._sections.push(section);
        this.actor.add_child(section.actor);
    }

    updateClock({dateText, timeText}) {
        this._dateLabel.text = dateText || timeText;
    }

    focusDefault() {
        if (this._firstFocusActor?.can_focus && this._firstFocusActor.visible) {
            this._firstFocusActor.grab_key_focus();
            return true;
        }
        if (typeof this.actor?.navigate_focus === 'function')
            return Boolean(this.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false));
        return false;
    }

    getPreferredHeight(forWidth = -1) {
        if (this.actor?.get_stage?.()) {
            try {
                const [, natHeight] = this.actor.get_preferred_height(forWidth);
                if (Number.isFinite(natHeight) && natHeight > 0)
                    return Math.ceil(natHeight);
            } catch {
                // Fall back to scale-aware estimate below
            }
        }

        const scaleFactor = getScaleFactor();
        let total = Math.round(HEADER_BASE_HEIGHT * scaleFactor);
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
}
