/**
 * ui/notificationBannerView.js
 *
 * Single responsibility: render a compact macOS-style live push notification
 * banner inside the Nomon Island when a new notification arrives.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

export class NotificationBannerView {
    constructor(tracker, {onClick}) {
        this._tracker = tracker;
        this._currentItem = null;

        this.actor = new St.Button({
            style_class: 'nomon-island-push',
            accessible_name: 'Notification',
            x_expand: true,
            y_expand: false,
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
        });
        this.actor.set_pivot_point(0.5, 0.0);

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

        this.actor.set_child(row);

        this._tracker.connect(this.actor, 'clicked', () => {
            onClick?.(this._currentItem);
        });
    }

    setNotification(item) {
        this._currentItem = item;
        if (!item) {
            this.actor.accessible_name = 'Notification';
            return;
        }

        if (item.gicon)
            this._icon.gicon = item.gicon;
        else
            this._icon.icon_name = item.iconName || 'preferences-system-notifications-symbolic';

        const titleText = item.title || item.appName || 'Notification';
        const bodyText = item.body || item.appName || '';
        this._titleLabel.text = titleText;
        this._bodyLabel.text = bodyText;
        this._bodyLabel.visible = Boolean(bodyText);
        this.actor.accessible_name = bodyText ? `${titleText}: ${bodyText}` : titleText;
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
        try {
            const [, naturalHeight] = this.actor.get_preferred_height(-1);
            if (Number.isFinite(naturalHeight) && naturalHeight > 0)
                return Math.ceil(naturalHeight);
        } catch {
            // Fall back to scale-factor-aware estimate if actor is not yet realized
        }

        return Math.ceil(66 * this._getScaleFactor());
    }
}
