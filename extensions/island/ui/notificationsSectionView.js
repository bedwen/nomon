/**
 * ui/notificationsSectionView.js
 *
 * Single responsibility: pluggable notifications section inside ExpandedView.
 * Displays recent unread notifications and provides one-click Clear / Open actions.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

const MAX_VISIBLE_ROWS = 3;

export class NotificationsSectionView {
    constructor(tracker, {onClearAll, onOpenNotifications}) {
        this._tracker = tracker;
        this._onOpenNotifications = onOpenNotifications;
        this._visibleCount = 0;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-notif-section',
            vertical: true,
            x_expand: true,
            visible: false,
        });

        const header = new St.BoxLayout({
            style_class: 'nomon-island-notif-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'nomon-island-notif-heading',
            text: 'Notifications',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._titleLabel);

        const clearBtn = new St.Button({
            style_class: 'nomon-island-notif-clear',
            label: 'Clear',
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(clearBtn, 'clicked', () => onClearAll?.());
        header.add_child(clearBtn);

        this.actor.add_child(header);

        this._listBox = new St.BoxLayout({
            style_class: 'nomon-island-notif-list',
            vertical: true,
            x_expand: true,
        });
        this.actor.add_child(this._listBox);
    }

    updateNotifications({count, items}) {
        this._listBox.destroy_all_children();

        const visibleItems = (items ?? []).slice(0, MAX_VISIBLE_ROWS);
        this._visibleCount = visibleItems.length;
        this.actor.visible = this._visibleCount > 0;

        if (!this.actor.visible)
            return;

        this._titleLabel.text = count > 0 ? `Notifications (${count})` : 'Notifications';

        for (const item of visibleItems) {
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-notif-row-box',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const icon = new St.Icon({
                style_class: 'nomon-island-notif-icon',
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (item.gicon)
                icon.gicon = item.gicon;
            else
                icon.icon_name = item.iconName || 'preferences-system-notifications-symbolic';
            rowContent.add_child(icon);

            const textCol = new St.BoxLayout({
                vertical: true,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const title = new St.Label({
                style_class: 'nomon-island-notif-title',
                text: item.title || 'Notification',
            });
            title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textCol.add_child(title);

            if (item.body) {
                const body = new St.Label({
                    style_class: 'nomon-island-notif-body',
                    text: item.body,
                });
                body.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                textCol.add_child(body);
            }

            rowContent.add_child(textCol);

            const rowBtn = new St.Button({
                style_class: 'nomon-island-notif-row',
                child: rowContent,
                x_expand: true,
                reactive: true,
                can_focus: true,
            });
            rowBtn.connect('clicked', () => this._onOpenNotifications?.());
            this._listBox.add_child(rowBtn);
        }
    }

    getPreferredHeight() {
        if (this._visibleCount === 0)
            return 0;
        return 34 + (this._visibleCount * 42);
    }
}
