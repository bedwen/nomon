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

import {groupNotificationsByApp} from '../logic/notificationGroupingLogic.js';
import {measurePreferredHeight} from './viewUtils.js';

const MAX_VISIBLE_ROWS = 3;
const MAX_ACTION_BUTTONS = 3;
const DEFAULT_NOTIF_ICON = 'preferences-system-notifications-symbolic';

export class NotificationsSectionView {
    constructor(tracker, {
        onClearAll,
        onOpenNotifications,
        onActivateNotification,
        onDismissNotification,
        onActionNotification,
    }) {
        this._tracker = tracker;
        this._onOpenNotifications = onOpenNotifications;
        this._onActivateNotification = onActivateNotification;
        this._onDismissNotification = onDismissNotification;
        this._onActionNotification = onActionNotification;
        this._visibleCount = 0;
        this._overflowCount = 0;
        this._rowsWithActionsCount = 0;
        this._visible = false;
        this._pendingState = null;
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
            this._pendingState = null;
            for (const slot of this._rowPool) {
                slot.item = null;
                slot.groupItems = null;
                for (const actionSlot of slot.actionSlots)
                    actionSlot.action = null;
            }
        });
    }

    _initRowPool() {
        for (let i = 0; i < MAX_VISIBLE_ROWS; i++) {
            const slot = {item: null, groupItems: null, actionSlots: []};

            const container = new St.BoxLayout({
                style_class: 'nomon-island-notif-item',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                visible: false,
            });

            const topRow = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                x_expand: true,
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

            const titleRow = new St.BoxLayout({
                style_class: 'nomon-island-notif-title-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const titleLabel = new St.Label({
                style_class: 'nomon-island-notif-title',
                text: '',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            titleRow.add_child(titleLabel);

            const countBadge = new St.Label({
                style_class: 'nomon-island-notif-count',
                text: '',
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            titleRow.add_child(countBadge);
            textCol.add_child(titleRow);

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
                y_expand: true,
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
            topRow.add_child(rowBtn);

            const dismissBtn = new St.Button({
                style_class: 'nomon-island-ctrl-btn nomon-island-notif-dismiss',
                accessible_name: 'Dismiss notification',
                child: new St.Icon({
                    style_class: 'nomon-island-ctrl-icon',
                    icon_name: 'window-close-symbolic',
                }),
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                can_focus: true,
            });
            this._tracker.connect(dismissBtn, 'clicked', () => {
                if (!slot.item)
                    return;
                this._onDismissNotification?.(slot.item, slot.groupItems);
            });
            topRow.add_child(dismissBtn);
            container.add_child(topRow);

            const actionsRow = new St.BoxLayout({
                style_class: 'nomon-island-notif-actions',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
                visible: false,
            });
            for (let j = 0; j < MAX_ACTION_BUTTONS; j++) {
                const actionSlot = {action: null, btn: null};
                const actionBtn = new St.Button({
                    style_class: 'nomon-island-notif-action-btn',
                    label: '',
                    accessible_name: 'Notification action',
                    x_expand: true,
                    reactive: true,
                    can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER,
                    visible: false,
                });
                this._tracker.connect(actionBtn, 'clicked', () => {
                    if (!slot.item || !actionSlot.action)
                        return;
                    this._onActionNotification?.(slot.item, actionSlot.action);
                });
                actionSlot.btn = actionBtn;
                slot.actionSlots.push(actionSlot);
                actionsRow.add_child(actionBtn);
            }
            container.add_child(actionsRow);

            slot.container = container;
            slot.icon = icon;
            slot.titleLabel = titleLabel;
            slot.countBadge = countBadge;
            slot.bodyLabel = bodyLabel;
            slot.rowBtn = rowBtn;
            slot.dismissBtn = dismissBtn;
            slot.actionsRow = actionsRow;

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

    _clearRowActions(slot) {
        const wasVisible = slot.actionsRow.visible;
        slot.actionsRow.visible = false;
        for (const actionSlot of slot.actionSlots) {
            actionSlot.action = null;
            actionSlot.btn.visible = false;
        }
        return wasVisible;
    }

    _bindRow(slot, group) {
        const item = group.latest ?? group;
        const groupCount = Number.isFinite(group.count) ? group.count : 1;
        const isGrouped = groupCount > 1;
        const itemTitle = item.title || item.appName || 'Notification';
        const hasBody = Boolean(item.body);
        const bodyVisibleChanged = slot.bodyLabel.visible !== hasBody;

        slot.item = item;
        slot.groupItems = Array.isArray(group.items) ? group.items : [item];
        if (item.gicon) {
            slot.icon.gicon = item.gicon;
        } else {
            slot.icon.gicon = null;
            slot.icon.icon_name = item.iconName || DEFAULT_NOTIF_ICON;
        }

        if (slot.titleLabel.text !== itemTitle)
            slot.titleLabel.text = itemTitle;
        slot.countBadge.visible = isGrouped;
        const nextBadgeText = isGrouped ? String(groupCount) : '';
        if (slot.countBadge.text !== nextBadgeText)
            slot.countBadge.text = nextBadgeText;
        slot.bodyLabel.visible = hasBody;
        const nextBodyText = hasBody ? item.body : '';
        if (slot.bodyLabel.text !== nextBodyText)
            slot.bodyLabel.text = nextBodyText;
        const countSummary = isGrouped ? ` (${groupCount} notifications)` : '';
        slot.rowBtn.accessible_name = hasBody
            ? `${itemTitle}${countSummary}: ${item.body}`
            : `${itemTitle}${countSummary}`;
        slot.dismissBtn.accessible_name = isGrouped
            ? `Dismiss ${groupCount} notifications from ${group.appName || itemTitle}`
            : `Dismiss notification: ${itemTitle}`;

        const rawActions = Array.isArray(item.actions) ? item.actions : [];
        const validActions = [];
        for (const action of rawActions) {
            const label = String(action?.label ?? '').trim();
            if (!label)
                continue;
            validActions.push({action, label});
            if (validActions.length >= MAX_ACTION_BUTTONS)
                break;
        }

        const prevActionsVisible = slot.actionsRow.visible;
        for (let j = 0; j < slot.actionSlots.length; j++) {
            const actionSlot = slot.actionSlots[j];
            if (j < validActions.length) {
                const {action, label} = validActions[j];
                actionSlot.action = action;
                if (actionSlot.btn.label !== label)
                    actionSlot.btn.label = label;
                actionSlot.btn.accessible_name = `${label}: ${itemTitle}`;
                actionSlot.btn.visible = true;
            } else {
                actionSlot.action = null;
                actionSlot.btn.visible = false;
            }
        }
        const hasActions = validActions.length > 0;
        slot.actionsRow.visible = hasActions;
        slot.container.visible = true;

        return bodyVisibleChanged || prevActionsVisible !== hasActions;
    }

    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this._visible === nextVisible)
            return;
        this._visible = nextVisible;
        if (this._visible && this._pendingState !== null) {
            const pending = this._pendingState;
            this._pendingState = null;
            this._applyNotifications(pending);
        }
    }

    updateNotifications(state) {
        if (!this._visible) {
            this._pendingState = state ?? {count: 0, items: [], groups: null};
            return false;
        }
        this._pendingState = null;
        return this._applyNotifications(state ?? {});
    }

    _applyNotifications({count, items, groups = null}) {
        const allGroups = Array.isArray(groups) ? groups : groupNotificationsByApp(items ?? []);
        const visibleGroups = allGroups.slice(0, MAX_VISIBLE_ROWS);
        const visibleNotificationTotal = visibleGroups.reduce(
            (sum, g) => sum + (Number.isFinite(g.count) ? g.count : 1),
            0
        );
        const totalCount = Number.isFinite(count)
            ? Math.max(count, visibleNotificationTotal)
            : visibleNotificationTotal;
        const prevVisibleCount = this._visibleCount;
        const prevOverflowVisible = this._overflowCount > 0;

        this._visibleCount = visibleGroups.length;
        this._overflowCount = Math.max(0, totalCount - visibleNotificationTotal);
        const nextOverflowVisible = this._overflowCount > 0;
        this.actor.visible = this._visibleCount > 0;

        const nextHeading = totalCount > 0 ? `Notifications (${totalCount})` : 'Notifications';
        if (this._titleLabel.text !== nextHeading)
            this._titleLabel.text = nextHeading;

        let rowLayoutChanged = false;
        let rowsWithActions = 0;
        for (let i = 0; i < this._rowPool.length; i++) {
            const slot = this._rowPool[i];
            if (i < visibleGroups.length) {
                if (this._bindRow(slot, visibleGroups[i]))
                    rowLayoutChanged = true;
                if (slot.actionsRow.visible)
                    rowsWithActions += 1;
            } else {
                slot.item = null;
                slot.groupItems = null;
                slot.countBadge.visible = false;
                if (this._clearRowActions(slot))
                    rowLayoutChanged = true;
                slot.container.visible = false;
            }
        }
        this._rowsWithActionsCount = rowsWithActions;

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
            rowLayoutChanged
        );
    }

    getPreferredHeight() {
        if (this._pendingState !== null) {
            const pending = this._pendingState;
            this._pendingState = null;
            this._applyNotifications(pending);
        }
        if (this._visibleCount === 0)
            return 0;

        const fallbackOverflow = this._overflowCount > 0 ? 28 : 0;
        const fallbackActions = this._rowsWithActionsCount * 32;
        const baseHeight = 34 + (this._visibleCount * 46) + fallbackActions + fallbackOverflow;
        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.ceil(baseHeight * scaleFactor),
            {requireStage: false}
        );
    }
}
