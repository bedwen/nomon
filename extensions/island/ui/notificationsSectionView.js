/**
 * ui/notificationsSectionView.js
 *
 * Single responsibility: pluggable notifications section inside ExpandedView.
 * Displays recent unread notifications using a pooled set of reusable row
 * widgets to avoid destructive child rebuilds on every update, while providing
 * one-click Clear / Activate / Dismiss / Open actions.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {measurePreferredHeight} from './viewUtils.js';

const MAX_VISIBLE_ROWS = 3;
const DEFAULT_NOTIF_ICON = 'preferences-system-notifications-symbolic';

export class NotificationsSectionView {
    constructor(tracker, {onClearAll, onOpenNotifications, onActivateNotification, onDismissNotification}) {
        this._tracker = tracker;
        this._onOpenNotifications = onOpenNotifications;
        this._onActivateNotification = onActivateNotification;
        this._onDismissNotification = onDismissNotification;
        this._visibleCount = 0;
        this._overflowCount = 0;
        this._rowPool = [];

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

        this._initRowPool();
        this._initOverflowButton();

        this._tracker.addCleanup(() => {
            for (const slot of this._rowPool)
                slot.item = null;
        });
    }

    _initRowPool() {
        for (let i = 0; i < MAX_VISIBLE_ROWS; i++) {
            const slot = {item: null};

            const container = new St.BoxLayout({
                style_class: 'nomon-island-notif-row-box',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });

            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-notif-row-box',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const icon = new St.Icon({
                style_class: 'nomon-island-notif-icon',
                icon_name: DEFAULT_NOTIF_ICON,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(icon);

            const textCol = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const titleLabel = new St.Label({
                style_class: 'nomon-island-notif-title',
                text: '',
            });
            titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textCol.add_child(titleLabel);

            const bodyLabel = new St.Label({
                style_class: 'nomon-island-notif-body',
                text: '',
                visible: false,
            });
            bodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textCol.add_child(bodyLabel);

            rowContent.add_child(textCol);

            const rowBtn = new St.Button({
                style_class: 'nomon-island-notif-row',
                accessible_name: 'Open notification',
                child: rowContent,
                x_expand: true,
                reactive: true,
                can_focus: true,
            });
            this._tracker.connect(rowBtn, 'clicked', () => {
                if (!slot.item)
                    return;
                if (this._onActivateNotification)
                    this._onActivateNotification(slot.item);
                else
                    this._onOpenNotifications?.();
            });
            container.add_child(rowBtn);

            const dismissBtn = new St.Button({
                style_class: 'nomon-island-ctrl-btn',
                accessible_name: 'Dismiss notification',
                child: new St.Icon({
                    style_class: 'nomon-island-ctrl-icon',
                    icon_name: 'window-close-symbolic',
                }),
                y_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                can_focus: true,
            });
            this._tracker.connect(dismissBtn, 'clicked', () => {
                if (!slot.item)
                    return;
                this._onDismissNotification?.(slot.item);
            });
            container.add_child(dismissBtn);

            slot.container = container;
            slot.icon = icon;
            slot.titleLabel = titleLabel;
            slot.bodyLabel = bodyLabel;
            slot.rowBtn = rowBtn;
            slot.dismissBtn = dismissBtn;

            this._rowPool.push(slot);
            this._listBox.add_child(container);
        }
    }

    _initOverflowButton() {
        this._overflowBtn = new St.Button({
            style_class: 'nomon-island-notif-clear',
            label: '',
            accessible_name: 'Open more notifications',
            x_align: Clutter.ActorAlign.CENTER,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._tracker.connect(this._overflowBtn, 'clicked', () => this._onOpenNotifications?.());
        this._listBox.add_child(this._overflowBtn);
    }

    _bindRow(slot, item) {
        const itemTitle = item.title || item.appName || 'Notification';
        const hasBody = Boolean(item.body);
        const bodyVisibleChanged = slot.bodyLabel.visible !== hasBody;

        slot.item = item;
        if (item.gicon) {
            slot.icon.gicon = item.gicon;
        } else {
            slot.icon.gicon = null;
            slot.icon.icon_name = item.iconName || DEFAULT_NOTIF_ICON;
        }

        if (slot.titleLabel.text !== itemTitle)
            slot.titleLabel.text = itemTitle;
        slot.bodyLabel.visible = hasBody;
        const nextBodyText = hasBody ? item.body : '';
        if (slot.bodyLabel.text !== nextBodyText)
            slot.bodyLabel.text = nextBodyText;
        slot.rowBtn.accessible_name = hasBody ? `${itemTitle}: ${item.body}` : itemTitle;
        slot.dismissBtn.accessible_name = `Dismiss notification: ${itemTitle}`;
        slot.container.visible = true;
        return bodyVisibleChanged;
    }

    updateNotifications({count, items}) {
        const visibleItems = (items ?? []).slice(0, MAX_VISIBLE_ROWS);
        const totalCount = Number.isFinite(count) ? Math.max(count, visibleItems.length) : visibleItems.length;
        const prevVisibleCount = this._visibleCount;
        const prevOverflowVisible = this._overflowCount > 0;

        this._visibleCount = visibleItems.length;
        this._overflowCount = Math.max(0, totalCount - visibleItems.length);
        const nextOverflowVisible = this._overflowCount > 0;
        this.actor.visible = this._visibleCount > 0;

        const nextHeading = totalCount > 0 ? `Notifications (${totalCount})` : 'Notifications';
        if (this._titleLabel.text !== nextHeading)
            this._titleLabel.text = nextHeading;

        let bodyVisibilityChanged = false;
        for (let i = 0; i < this._rowPool.length; i++) {
            const slot = this._rowPool[i];
            if (i < visibleItems.length) {
                if (this._bindRow(slot, visibleItems[i]))
                    bodyVisibilityChanged = true;
            } else {
                slot.item = null;
                slot.container.visible = false;
            }
        }

        if (nextOverflowVisible) {
            const noun = this._overflowCount === 1 ? 'notification' : 'notifications';
            const nextLabel = `+${this._overflowCount} more ${noun}`;
            if (this._overflowBtn.label !== nextLabel)
                this._overflowBtn.label = nextLabel;
            this._overflowBtn.accessible_name = `Open ${this._overflowCount} more ${noun}`;
            this._overflowBtn.visible = true;
        } else {
            this._overflowBtn.visible = false;
        }

        return (
            prevVisibleCount !== this._visibleCount ||
            prevOverflowVisible !== nextOverflowVisible ||
            bodyVisibilityChanged
        );
    }

    getPreferredHeight() {
        if (this._visibleCount === 0)
            return 0;

        const fallbackOverflow = this._overflowCount > 0 ? 28 : 0;
        const baseHeight = 34 + (this._visibleCount * 46) + fallbackOverflow;
        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.ceil(baseHeight * scaleFactor),
            {requireStage: false}
        );
    }
}
