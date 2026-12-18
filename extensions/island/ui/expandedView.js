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

export class ExpandedView {
    constructor(tracker, {onToggleOverview, onOpenCalendar, onOpenQuickSettings, sections = []}) {
        this._tracker = tracker;
        this._sections = [];

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-expanded',
            vertical: true,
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
        actionsBox.add_child(this._createIconActionButton('view-grid-symbolic', onToggleOverview));
        actionsBox.add_child(this._createActionButton('x-office-calendar-symbolic', 'Calendar', onOpenCalendar));
        actionsBox.add_child(this._createActionButton('emblem-system-symbolic', 'System', onOpenQuickSettings));
        headerRow.add_child(actionsBox);

        this.actor.add_child(headerRow);

        for (const section of sections)
            this.addSection(section);
    }

    _createIconActionButton(iconName, onClick) {
        const btn = new St.Button({
            style_class: 'nomon-island-icon-btn',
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

    _createActionButton(iconName, labelText, onClick) {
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

    getPreferredHeight() {
        let total = HEADER_BASE_HEIGHT;
        let visibleSections = 0;
        for (const section of this._sections) {
            const h = section.getPreferredHeight?.() ?? 0;
            if (h > 0) {
                total += h;
                visibleSections += 1;
            }
        }
        if (visibleSections > 1)
            total += (visibleSections - 1) * SECTION_SPACING;
        return total;
    }
}
