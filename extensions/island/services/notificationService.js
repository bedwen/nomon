/**
 * services/notificationService.js
 *
 * Single responsibility: observe GNOME's Main.messageTray for incoming push
 * notifications and active notification sources. When Nomon Island push
 * banners are enabled, marks incoming notifications as acknowledged so
 * MessageTray._updateState() skips creating/animating a duplicate native
 * banner altogether while preserving the notification in the tray history.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MAX_RECENT_ITEMS = 4;

export class NotificationService {
    constructor(tracker, settings, {onListChanged, onPush}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onListChanged = onListChanged;
        this._onPush = onPush;
        this._sources = new Map();
        this._items = [];

        this._init();
    }

    _init() {
        const tray = Main.messageTray;
        if (!tray)
            return;

        this._tracker.connect(tray, 'source-added', (_tray, source) => {
            this._trackSource(source, true);
        });

        for (const source of tray.getSources())
            this._trackSource(source, false);

        this._tracker.addCleanup(() => this._disposeSources());
        this._rebuildList();
    }

    _trackSource(source, emitPushForExisting) {
        if (!source || this._sources.has(source))
            return;

        const addedId = source.connect('notification-added', (_src, notification) => {
            this._onNotificationAdded(source, notification, true);
        });
        const destroyId = source.connect('destroy', () => {
            this._untrackSource(source);
            this._rebuildList();
        });

        this._sources.set(source, {addedId, destroyId});

        for (const notification of source.notifications ?? [])
            this._onNotificationAdded(source, notification, emitPushForExisting);
    }

    _untrackSource(source) {
        const ids = this._sources.get(source);
        if (!ids)
            return;

        this._sources.delete(source);
        try {
            source.disconnect(ids.addedId);
            source.disconnect(ids.destroyId);
        } catch {
            // Source already finalized
        }
    }

    _onNotificationAdded(source, notification, isLivePush) {
        if (!notification)
            return;

        // Prevent GNOME's native banner from ever being created/animated when handled by Nomon Island
        if (isLivePush && this._settings.get_boolean('show-notification-banners'))
            notification.acknowledged = true;

        const item = this._serialize(source, notification);

        this._tracker.connect(notification, 'destroy', () => {
            this._rebuildList();
        });

        this._rebuildList();

        if (isLivePush)
            this._onPush?.(item);
    }

    _serialize(source, notification) {
        const title = String(notification.title || source.title || 'Notification').trim();
        const body = String(notification.body || notification.bannerBody || '').trim();
        const appName = String(source.title || '').trim();
        const gicon = notification.gicon || source.icon || null;
        const iconName = source.iconName || 'preferences-system-notifications-symbolic';

        return {
            title,
            body,
            appName,
            gicon,
            iconName,
            notification,
        };
    }

    _rebuildList() {
        const all = [];
        for (const source of this._sources.keys()) {
            for (const notification of source.notifications ?? [])
                all.push(this._serialize(source, notification));
        }

        // Most recent first
        all.reverse();
        this._items = all;
        this._onListChanged?.({
            count: all.length,
            items: all.slice(0, MAX_RECENT_ITEMS),
        });
    }

    clearAll() {
        for (const source of Array.from(this._sources.keys())) {
            try {
                source.destroy();
            } catch {
                // Ignore transient source errors
            }
        }
        this._rebuildList();
    }

    _disposeSources() {
        for (const source of Array.from(this._sources.keys()))
            this._untrackSource(source);
        this._items = [];
    }
}
