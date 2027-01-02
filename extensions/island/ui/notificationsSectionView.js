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

import {
    MAX_EXPANDED_GROUP_CHILDREN,
    MAX_VISIBLE_NOTIFICATION_ROWS,
    computeNotificationOverflow,
    groupNotificationsByApp,
    resolveExpandedGroupKey,
} from '../logic/notificationGroupingLogic.js';
import {measurePreferredHeight} from './viewUtils.js';

const MAX_VISIBLE_ROWS = MAX_VISIBLE_NOTIFICATION_ROWS;
const MAX_ACTION_BUTTONS = 3;
const DEFAULT_NOTIF_ICON = 'preferences-system-notifications-symbolic';

export class NotificationsSectionView {
    constructor(tracker, {
        tooltip = null,
        translator = null,
        onClearAll,
        onOpenNotifications,
        onActivateNotification,
        onDismissNotification,
        onDismissGroup,
        onActionNotification,
        onLayoutChanged,
    }) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._t = typeof translator === 'function'
            ? translator
            : (typeof translator?.t === 'function' ? translator.t : s => s);
        this._onOpenNotifications = onOpenNotifications;
        this._onActivateNotification = onActivateNotification;
        this._onDismissNotification = onDismissNotification;
        this._onDismissGroup = onDismissGroup;
        this._onActionNotification = onActionNotification;
        this._onLayoutChanged = onLayoutChanged;
        this._visibleCount = 0;
        this._overflowCount = 0;
        this._rowsWithActionsCount = 0;
        this._expandedGroupKey = null;
        this._expandedChildCount = 0;
        this._visible = false;
        this._pendingState = null;
        this._lastState = {count: 0, items: [], groups: null};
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
            text: this._t('Notifications'),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._titleLabel);

        const clearBtn = new St.Button({
            style_class: 'nomon-island-notif-clear',
            label: this._t('Clear'),
            accessible_name: this._t('Clear all notifications'),
            reactive: true,
            can_focus: true,
        });
        this._tracker.connect(clearBtn, 'clicked', () => onClearAll?.());
        this._tooltip?.attach(clearBtn);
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
            this._lastState = {count: 0, items: [], groups: null};
            this._expandedGroupKey = null;
            this._expandedChildCount = 0;
            for (const slot of this._rowPool) {
                slot.item = null;
                slot.groupKey = null;
                slot.groupItems = null;
                for (const actionSlot of slot.actionSlots)
                    actionSlot.action = null;
                for (const childSlot of slot.childSlots)
                    childSlot.item = null;
            }
        });
    }

    _initRowPool() {
        for (let i = 0; i < MAX_VISIBLE_ROWS; i++) {
            const slot = {
                item: null,
                groupKey: null,
                groupItems: null,
                actionSlots: [],
                childSlots: [],
            };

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

            const controlsBox = new St.BoxLayout({
                style_class: 'nomon-island-notif-row-controls',
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const countBadge = new St.Button({
                style_class: 'nomon-island-notif-count',
                label: '',
                accessible_name: 'Expand notification group',
                y_align: Clutter.ActorAlign.CENTER,
                reactive: true,
                can_focus: true,
                visible: false,
            });
            this._tracker.connect(countBadge, 'clicked', () => {
                if (!slot.groupKey || !Array.isArray(slot.groupItems) || slot.groupItems.length <= 1)
                    return;
                this._toggleGroupExpanded(slot.groupKey);
            });
            this._tooltip?.attach(countBadge);
            controlsBox.add_child(countBadge);

            const dismissBtn = new St.Button({
                style_class: 'nomon-island-ctrl-btn nomon-island-notif-dismiss',
                accessible_name: 'Dismiss this notification',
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
            this._tooltip?.attach(dismissBtn);
            controlsBox.add_child(dismissBtn);

            topRow.add_child(controlsBox);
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

            const groupDrawer = new St.BoxLayout({
                style_class: 'nomon-island-notif-group-drawer',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                visible: false,
            });

            for (let k = 0; k < MAX_EXPANDED_GROUP_CHILDREN; k++) {
                const childSlot = {item: null};

                const childContainer = new St.Widget({
                    style_class: 'nomon-island-notif-child-item',
                    layout_manager: new Clutter.BinLayout(),
                    x_expand: true,
                    visible: false,
                });

                const childTextCol = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });

                const childTitleLabel = new St.Label({
                    style_class: 'nomon-island-notif-child-title',
                    text: '',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                childTitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                childTextCol.add_child(childTitleLabel);

                const childBodyLabel = new St.Label({
                    style_class: 'nomon-island-notif-child-body',
                    text: '',
                    x_expand: true,
                    visible: false,
                });
                childBodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                childTextCol.add_child(childBodyLabel);

                const childRowBtn = new St.Button({
                    style_class: 'nomon-island-notif-child-row',
                    accessible_name: 'Open notification',
                    child: childTextCol,
                    x_expand: true,
                    y_expand: true,
                    reactive: true,
                    can_focus: true,
                });
                this._tracker.connect(childRowBtn, 'clicked', () => {
                    if (!childSlot.item)
                        return;
                    if (this._onActivateNotification)
                        this._onActivateNotification(childSlot.item);
                    else
                        this._onOpenNotifications?.();
                });
                childContainer.add_child(childRowBtn);

                const childDismissBtn = new St.Button({
                    style_class: 'nomon-island-ctrl-btn nomon-island-notif-child-dismiss',
                    accessible_name: 'Dismiss this notification',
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
                this._tracker.connect(childDismissBtn, 'clicked', () => {
                    if (!childSlot.item)
                        return;
                    this._onDismissNotification?.(childSlot.item);
                });
                this._tooltip?.attach(childDismissBtn);
                childContainer.add_child(childDismissBtn);

                childSlot.container = childContainer;
                childSlot.rowBtn = childRowBtn;
                childSlot.titleLabel = childTitleLabel;
                childSlot.bodyLabel = childBodyLabel;
                childSlot.dismissBtn = childDismissBtn;

                slot.childSlots.push(childSlot);
                groupDrawer.add_child(childContainer);
            }

            const groupFooter = new St.BoxLayout({
                style_class: 'nomon-island-notif-group-footer',
                x_expand: true,
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const clearGroupBtn = new St.Button({
                style_class: 'nomon-island-notif-clear-group',
                label: 'Clear group',
                accessible_name: 'Clear all notifications in this group',
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._tracker.connect(clearGroupBtn, 'clicked', () => {
                if (!Array.isArray(slot.groupItems) || slot.groupItems.length === 0)
                    return;
                this._onDismissGroup?.(slot.groupItems);
            });
            this._tooltip?.attach(clearGroupBtn);
            groupFooter.add_child(clearGroupBtn);
            groupDrawer.add_child(groupFooter);

            container.add_child(groupDrawer);

            slot.container = container;
            slot.icon = icon;
            slot.titleLabel = titleLabel;
            slot.countBadge = countBadge;
            slot.bodyLabel = bodyLabel;
            slot.rowBtn = rowBtn;
            slot.dismissBtn = dismissBtn;
            slot.actionsRow = actionsRow;
            slot.groupDrawer = groupDrawer;
            slot.clearGroupBtn = clearGroupBtn;

            this._rowPool.push(slot);
            this._listBox.add_child(container);
        }
    }

    _toggleGroupExpanded(groupKey) {
        if (!groupKey)
            return;
        this._expandedGroupKey = this._expandedGroupKey === groupKey ? null : groupKey;
        const changed = this._applyNotifications(this._lastState ?? {});
        if (changed)
            this._onLayoutChanged?.();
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

    _clearGroupDrawer(slot) {
        const wasVisible = slot.groupDrawer.visible;
        slot.groupDrawer.visible = false;
        for (const childSlot of slot.childSlots) {
            childSlot.item = null;
            childSlot.container.visible = false;
        }
        return wasVisible;
    }

    _bindGroupChildren(slot, group, isExpanded) {
        if (!isExpanded)
            return this._clearGroupDrawer(slot);

        const olderItems = (Array.isArray(group.items) ? group.items.slice(1) : [])
            .slice(0, slot.childSlots.length);
        if (olderItems.length === 0)
            return this._clearGroupDrawer(slot);

        let changed = !slot.groupDrawer.visible;
        for (let k = 0; k < slot.childSlots.length; k++) {
            const childSlot = slot.childSlots[k];
            if (k < olderItems.length) {
                const childItem = olderItems[k];
                const childTitle = childItem.title || childItem.appName || 'Notification';
                const hasChildBody = Boolean(childItem.body);
                if (!childSlot.container.visible || childSlot.bodyLabel.visible !== hasChildBody)
                    changed = true;

                childSlot.item = childItem;
                if (childSlot.titleLabel.text !== childTitle)
                    childSlot.titleLabel.text = childTitle;
                childSlot.bodyLabel.visible = hasChildBody;
                const nextChildBody = hasChildBody ? childItem.body : '';
                if (childSlot.bodyLabel.text !== nextChildBody)
                    childSlot.bodyLabel.text = nextChildBody;
                childSlot.rowBtn.accessible_name = hasChildBody
                    ? `${childTitle}: ${childItem.body}`
                    : childTitle;
                childSlot.dismissBtn.accessible_name = `Dismiss this notification: ${childTitle}`;
                childSlot.container.visible = true;
            } else {
                if (childSlot.container.visible)
                    changed = true;
                childSlot.item = null;
                childSlot.container.visible = false;
            }
        }

        const appLabel = group.appName || slot.item?.title || 'this app';
        const groupCount = Number.isFinite(group.count) ? group.count : (slot.groupItems?.length ?? 0);
        slot.clearGroupBtn.accessible_name = `Clear all ${groupCount} notifications from ${appLabel}`;
        slot.groupDrawer.visible = true;
        return changed;
    }

    _bindRow(slot, group, isExpanded) {
        const item = group.latest ?? group;
        const groupCount = Number.isFinite(group.count) ? group.count : 1;
        const isGrouped = groupCount > 1;
        const appLabel = group.appName || item.appName || item.title || 'this app';
        const itemTitle = item.title || item.appName || 'Notification';
        const hasBody = Boolean(item.body);
        const bodyVisibleChanged = slot.bodyLabel.visible !== hasBody;

        slot.item = item;
        slot.groupKey = typeof group.key === 'string' ? group.key : null;
        slot.groupItems = Array.isArray(group.items) ? group.items : [item];
        if (item.gicon) {
            slot.icon.gicon = item.gicon;
        } else {
            slot.icon.gicon = null;
            slot.icon.icon_name = item.iconName || DEFAULT_NOTIF_ICON;
        }

        if (slot.titleLabel.text !== itemTitle)
            slot.titleLabel.text = itemTitle;

        if (isGrouped)
            slot.rowBtn.add_style_class_name('nomon-island-notif-row-grouped');
        else
            slot.rowBtn.remove_style_class_name('nomon-island-notif-row-grouped');

        slot.countBadge.visible = isGrouped;
        const nextBadgeLabel = isGrouped
            ? `${groupCount} ${isExpanded ? '\u25b4' : '\u25be'}`
            : '';
        if (slot.countBadge.label !== nextBadgeLabel)
            slot.countBadge.label = nextBadgeLabel;
        if (isExpanded)
            slot.countBadge.add_style_class_name('nomon-island-notif-count-expanded');
        else
            slot.countBadge.remove_style_class_name('nomon-island-notif-count-expanded');

        const hiddenInGroup = Math.max(0, groupCount - 1);
        const hiddenNoun = hiddenInGroup === 1 ? 'notification' : 'notifications';
        slot.countBadge.accessible_name = isExpanded
            ? `Collapse ${groupCount} notifications from ${appLabel}`
            : `Show ${hiddenInGroup} older ${hiddenNoun} from ${appLabel}`;

        slot.bodyLabel.visible = hasBody;
        const nextBodyText = hasBody ? item.body : '';
        if (slot.bodyLabel.text !== nextBodyText)
            slot.bodyLabel.text = nextBodyText;
        const countSummary = isGrouped ? ` (${groupCount} notifications)` : '';
        slot.rowBtn.accessible_name = hasBody
            ? `${itemTitle}${countSummary}: ${item.body}`
            : `${itemTitle}${countSummary}`;
        slot.dismissBtn.accessible_name = isGrouped
            ? `Dismiss this notification: ${itemTitle}`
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

        const drawerChanged = this._bindGroupChildren(slot, group, isGrouped && isExpanded);
        slot.container.visible = true;

        return bodyVisibleChanged || prevActionsVisible !== hasActions || drawerChanged;
    }

    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this._visible === nextVisible)
            return;
        this._visible = nextVisible;
        if (!this._visible && this._expandedGroupKey !== null) {
            this._expandedGroupKey = null;
            this._pendingState = this._lastState;
        }
        if (this._visible && this._pendingState !== null) {
            const pending = this._pendingState;
            this._pendingState = null;
            this._applyNotifications(pending);
        }
    }

    updateNotifications(state) {
        this._lastState = state ?? {count: 0, items: [], groups: null};
        if (!this._visible) {
            this._pendingState = state ?? {count: 0, items: [], groups: null};
            return false;
        }
        this._pendingState = null;
        return this._applyNotifications(this._lastState);
    }

    _applyNotifications({count, items, groups = null}) {
        const allGroups = Array.isArray(groups) ? groups : groupNotificationsByApp(items ?? []);
        const visibleGroups = allGroups.slice(0, MAX_VISIBLE_ROWS);
        const prevVisibleCount = this._visibleCount;
        const prevOverflowVisible = this._overflowCount > 0;
        const prevExpandedGroupKey = this._expandedGroupKey;
        const prevExpandedChildCount = this._expandedChildCount;

        this._expandedGroupKey = resolveExpandedGroupKey(visibleGroups, this._expandedGroupKey);
        const {expandedChildCount, overflowCount} = computeNotificationOverflow({
            totalCount: count,
            visibleGroups,
            expandedGroupKey: this._expandedGroupKey,
            maxExpandedChildren: MAX_EXPANDED_GROUP_CHILDREN,
        });

        this._visibleCount = visibleGroups.length;
        this._expandedChildCount = expandedChildCount;
        this._overflowCount = overflowCount;
        const nextOverflowVisible = this._overflowCount > 0;
        this.actor.visible = this._visibleCount > 0;

        if (this._titleLabel.text !== 'Notifications')
            this._titleLabel.text = 'Notifications';

        let rowLayoutChanged = false;
        let rowsWithActions = 0;
        for (let i = 0; i < this._rowPool.length; i++) {
            const slot = this._rowPool[i];
            if (i < visibleGroups.length) {
                const group = visibleGroups[i];
                const isExpanded = Boolean(this._expandedGroupKey && group.key === this._expandedGroupKey);
                if (this._bindRow(slot, group, isExpanded))
                    rowLayoutChanged = true;
                if (slot.actionsRow.visible)
                    rowsWithActions += 1;
            } else {
                slot.item = null;
                slot.groupKey = null;
                slot.groupItems = null;
                slot.countBadge.visible = false;
                slot.rowBtn.remove_style_class_name('nomon-island-notif-row-grouped');
                if (this._clearRowActions(slot))
                    rowLayoutChanged = true;
                if (this._clearGroupDrawer(slot))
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
            prevExpandedGroupKey !== this._expandedGroupKey ||
            prevExpandedChildCount !== this._expandedChildCount ||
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
        const fallbackExpanded = this._expandedChildCount > 0
            ? (this._expandedChildCount * 40) + 30
            : 0;
        const baseHeight = 34 + (this._visibleCount * 46) + fallbackActions + fallbackExpanded + fallbackOverflow;
        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.ceil(baseHeight * scaleFactor),
            {requireStage: false}
        );
    }
}
