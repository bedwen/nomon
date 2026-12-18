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
    constructor(tracker, {onClearAll, onOpenNotifications, onActivateNotification, onDismissNotification}) {
        this._tracker = tracker;
        this._onOpenNotifications = onOpenNotifications;
        this._onActivateNotification = onActivateNotification;
        this._onDismissNotification = onDismissNotification;
        this._rowsScope = null;
        this._visibleCount = 0;
        this._overflowCount = 0;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-notif-section',
            orientation: Clutter.Orientation.VERTICAL,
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
            accessible_name: 'Clear all notifications',
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(clearBtn, 'clicked', () => onClearAll?.());
        header.add_child(clearBtn);

        this.actor.add_child(header);

        this._listBox = new St.BoxLayout({
            style_class: 'nomon-island-notif-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.actor.add_child(this._listBox);
    }

    updateNotifications({count, items}) {
        this._rowsScope?.dispose();
        this._rowsScope = this._tracker.createScope();
        this._listBox.destroy_all_children();

        const visibleItems = (items ?? []).slice(0, MAX_VISIBLE_ROWS);
        const totalCount = Number.isFinite(count) ? Math.max(count, visibleItems.length) : visibleItems.length;
        this._visibleCount = visibleItems.length;
        this._overflowCount = Math.max(0, totalCount - visibleItems.length);
        this.actor.visible = this._visibleCount > 0;

        if (!this.actor.visible)
            return;

        this._titleLabel.text = totalCount > 0 ? `Notifications (${totalCount})` : 'Notifications';

        for (const item of visibleItems) {
            const itemTitle = item.title || item.appName || 'Notification';
            const rowContainer = new St.BoxLayout({
                style_class: 'nomon-island-notif-row-box',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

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
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const title = new St.Label({
                style_class: 'nomon-island-notif-title',
                text: itemTitle,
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
                accessible_name: item.body ? `${itemTitle}: ${item.body}` : itemTitle,
                x_expand: true,
                reactive: true,
                can_focus: true,
            });
            this._rowsScope.connect(rowBtn, 'clicked', () => {
                if (this._onActivateNotification)
                    this._onActivateNotification(item);
                else
                    this._onOpenNotifications?.();
            });
            rowContainer.add_child(rowBtn);

            const dismissBtn = new St.Button({
                style_class: 'nomon-island-ctrl-btn',
                child: new St.Icon({
                    style_class: 'nomon-island-ctrl-icon',
                    icon_name: 'window-close-symbolic',
                }),
                accessible_name: `Dismiss notification: ${itemTitle}`,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                can_focus: true,
            });
            this._rowsScope.connect(dismissBtn, 'clicked', () => {
                this._onDismissNotification?.(item);
            });
            rowContainer.add_child(dismissBtn);

            this._listBox.add_child(rowContainer);
        }

        if (this._overflowCount > 0) {
            const noun = this._overflowCount === 1 ? 'notification' : 'notifications';
            const overflowBtn = new St.Button({
                style_class: 'nomon-island-notif-clear',
                label: `+${this._overflowCount} more ${noun}`,
                accessible_name: `Open ${this._overflowCount} more ${noun}`,
                x_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                can_focus: true,
            });
            this._rowsScope.connect(overflowBtn, 'clicked', () => this._onOpenNotifications?.());
            this._listBox.add_child(overflowBtn);
        }
    }

    _getScaleFactor() {
        try {
            const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
            return Number.isFinite(factor) && factor > 0 ? factor : 1;
        } catch {
            return 1;
        }
    }

    getPreferredHeight() {
        if (this._visibleCount === 0)
            return 0;

        try {
            const [, naturalHeight] = this.actor.get_preferred_height(-1);
            if (Number.isFinite(naturalHeight) && naturalHeight > 0)
                return Math.ceil(naturalHeight);
        } catch {
            // Fall back to scale-factor-aware estimate if actor is not yet realized
        }

        const scaleFactor = this._getScaleFactor();
        const fallbackOverflow = this._overflowCount > 0 ? 28 : 0;
        return Math.ceil((34 + (this._visibleCount * 46) + fallbackOverflow) * scaleFactor);
    }
}
