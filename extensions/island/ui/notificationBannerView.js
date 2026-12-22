/**
 * ui/notificationBannerView.js
 *
 * Single responsibility: render a compact macOS-style live push notification
 * banner inside the Nomon Island when a new notification arrives.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {formatNotificationBannerText} from '../logic/notificationBannerLogic.js';
import {measurePreferredHeight} from './viewUtils.js';

const FALLBACK_BANNER_HEIGHT = 66;

export class NotificationBannerView {
    constructor(tracker, {onClick, onDismiss, onAction} = {}) {
        this._tracker = tracker;
        this._onAction = onAction;
        this._currentItem = null;
        this._actionsScope = null;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-push',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            opacity: 0,
        });
        this.actor.set_pivot_point(0.5, 0.0);

        const headerRow = new St.BoxLayout({
            style_class: 'nomon-island-push-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const row = new St.BoxLayout({
            style_class: 'nomon-island-push-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._iconBin = new St.Bin({
            style_class: 'nomon-island-push-icon-box',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._icon = new St.Icon({
            style_class: 'nomon-island-push-icon',
            icon_name: 'preferences-system-notifications-symbolic',
        });
        this._iconBin.set_child(this._icon);
        row.add_child(this._iconBin);

        const textBox = new St.BoxLayout({
            style_class: 'nomon-island-push-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'nomon-island-push-title',
            text: '',
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._bodyLabel = new St.Label({
            style_class: 'nomon-island-push-body',
            text: '',
        });
        this._bodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        textBox.add_child(this._titleLabel);
        textBox.add_child(this._bodyLabel);
        row.add_child(textBox);

        this._mainBtn = new St.Button({
            style_class: 'nomon-island-push-main',
            accessible_name: 'Notification',
            child: row,
            x_expand: true,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._mainBtn, 'clicked', () => {
            const item = this._currentItem;
            if (item)
                onClick?.(item);
        });
        headerRow.add_child(this._mainBtn);

        this._dismissBtn = new St.Button({
            style_class: 'nomon-island-push-dismiss',
            accessible_name: 'Dismiss notification',
            child: new St.Icon({
                style_class: 'nomon-island-push-dismiss-icon',
                icon_name: 'window-close-symbolic',
            }),
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._dismissBtn, 'clicked', () => {
            const item = this._currentItem;
            this.clearNotification();
            onDismiss?.(item);
        });
        headerRow.add_child(this._dismissBtn);
        this.actor.add_child(headerRow);

        this._actionsRow = new St.BoxLayout({
            style_class: 'nomon-island-push-actions',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.actor.add_child(this._actionsRow);

        this._tracker.addCleanup(() => {
            this._clearActions();
            this._currentItem = null;
        });
    }

    _clearActions() {
        this._actionsScope?.dispose();
        this._actionsScope = null;
        if (!isObjectDisposed(this._actionsRow)) {
            this._actionsRow.destroy_all_children?.();
            this._actionsRow.visible = false;
        }
    }

    _renderActions(item) {
        this._clearActions();
        const actions = Array.isArray(item?.actions) ? item.actions : [];
        if (actions.length === 0 || isObjectDisposed(this._actionsRow))
            return;

        this._actionsScope = this._tracker.createScope();
        for (const action of actions) {
            const label = String(action?.label ?? '').trim();
            if (!label)
                continue;
            const btn = new St.Button({
                style_class: 'nomon-island-push-action-btn',
                label,
                accessible_name: label,
                x_expand: true,
                reactive: true,
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._actionsScope.connect(btn, 'clicked', () => {
                const current = this._currentItem;
                this.clearNotification();
                this._onAction?.(current, action);
            });
            this._actionsRow.add_child(btn);
        }
        this._actionsRow.visible = (this._actionsRow.get_n_children?.() ?? actions.length) > 0;
    }

    setNotification(item) {
        this._currentItem = item ?? null;
        if (!item) {
            this._clearActions();
            if (!isObjectDisposed(this._mainBtn))
                this._mainBtn.accessible_name = 'Notification';
            if (!isObjectDisposed(this._icon)) {
                this._icon.gicon = null;
                this._icon.icon_name = 'preferences-system-notifications-symbolic';
            }
            if (!isObjectDisposed(this._titleLabel))
                this._titleLabel.text = '';
            if (!isObjectDisposed(this._bodyLabel)) {
                this._bodyLabel.text = '';
                this._bodyLabel.visible = false;
            }
            return;
        }

        if (!isObjectDisposed(this._icon)) {
            if (item.gicon) {
                this._icon.icon_name = null;
                this._icon.gicon = item.gicon;
            } else {
                this._icon.gicon = null;
                this._icon.icon_name = item.iconName || 'preferences-system-notifications-symbolic';
            }
        }

        const {titleText, bodyText, showBody, accessibleName} = formatNotificationBannerText(item);
        if (!isObjectDisposed(this._titleLabel))
            this._titleLabel.text = titleText;
        if (!isObjectDisposed(this._bodyLabel)) {
            this._bodyLabel.text = bodyText;
            this._bodyLabel.visible = showBody;
        }
        if (!isObjectDisposed(this._mainBtn))
            this._mainBtn.accessible_name = accessibleName;

        this._renderActions(item);
    }

    clearNotification() {
        this._clearActions();
        this._currentItem = null;
        if (!isObjectDisposed(this._mainBtn))
            this._mainBtn.accessible_name = 'Notification';
    }

    getPreferredHeight() {
        return measurePreferredHeight(
            this.actor,
            scaleFactor => Math.ceil(FALLBACK_BANNER_HEIGHT * scaleFactor),
            {requireStage: false}
        );
    }
}
