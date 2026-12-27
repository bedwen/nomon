/**
 * services/notificationService.js
 *
 * Single responsibility: observe GNOME's Main.messageTray for incoming push
 * notifications and active notification sources, suppress overlapping native
 * GNOME Shell notification banners via InjectionManager while preserving tray
 * history, and deliver live push notifications (in both normal and fullscreen
 * modes) while respecting Do Not Disturb (DND) and show-notification-banners.
 */

import Gio from 'gi://Gio';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {shouldDeliverPushNotification} from '../logic/fullscreenPolicy.js';
import {extractNotificationActions} from '../logic/notificationBannerLogic.js';
import {groupNotificationsByApp} from '../logic/notificationGroupingLogic.js';

const MAX_RECENT_ITEMS = 4;
const DESKTOP_NOTIFICATIONS_SCHEMA = 'org.gnome.desktop.notifications';
const DESKTOP_SHOW_BANNERS_KEY = 'show-banners';

export class NotificationService {
    constructor(tracker, settings, {onListChanged, onPush}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onListChanged = onListChanged;
        this._onPush = onPush;
        this._sources = new Map();
        this._notifications = new Map();
        this._arrivalSeq = 0;
        this._items = [];
        this._suppressRebuild = false;
        this._rebuildIdleId = 0;
        this._rebuildCount = 0;
        this._injectionManager = new InjectionManager();
        this._desktopNotificationsSettings = this._loadDesktopNotificationsSettings();

        this._init();
    }

    _loadDesktopNotificationsSettings() {
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup(DESKTOP_NOTIFICATIONS_SCHEMA, true);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch {
            // Desktop notifications schema unavailable in this environment
        }
        return null;
    }

    _init() {
        const tray = Main.messageTray;
        if (!tray)
            return;

        this._suppressNativeBanners(tray);

        this._tracker.connect(tray, 'source-added', (_tray, source) => {
            this._trackSource(source, true);
        });

        this._suppressRebuild = true;
        try {
            for (const source of tray.getSources())
                this._trackSource(source, false);
        } finally {
            this._suppressRebuild = false;
        }

        this._tracker.addCleanup(() => this._dispose());
        this._rebuildList();
    }

    _shouldSuppressNativeBanners() {
        return this._settings.get_boolean('show-notification-banners');
    }

    _suppressNativeBanners(tray) {
        const trayProto = Object.getPrototypeOf(tray);
        if (typeof trayProto?._showNotification === 'function') {
            const service = this;
            this._injectionManager.overrideMethod(
                trayProto,
                '_showNotification',
                originalMethod => {
                    return function (...args) {
                        if (service._shouldSuppressNativeBanners()) {
                            service._drainNativeQueue(this);
                            return;
                        }
                        return originalMethod.apply(this, args);
                    };
                }
            );
        }

        // Dismiss any native banner that was already visible at startup/enable
        if (this._shouldSuppressNativeBanners()) {
            this._drainNativeQueue(tray);
            if (tray._notification && typeof tray._hideNotification === 'function') {
                try {
                    tray._hideNotification(false);
                } catch {
                    // Ignore transient banner dismissal errors
                }
            }
        }
    }

    _isEphemeral(notification) {
        return Boolean(notification?.isTransient || notification?.forFeedback);
    }

    _drainNativeQueue(tray) {
        if (!Array.isArray(tray?._notificationQueue))
            return;

        const expiredReason = MessageTray.NotificationDestroyedReason?.EXPIRED ?? 1;
        while (tray._notificationQueue.length > 0) {
            const queued = tray._notificationQueue.shift();
            if (!queued)
                continue;
            queued.acknowledged = true;
            if (this._isEphemeral(queued) && typeof queued.destroy === 'function') {
                try {
                    queued.destroy(expiredReason);
                } catch {
                    // Transient notification already destroyed
                }
            }
        }
    }

    _isDoNotDisturbEnabled() {
        if (!this._desktopNotificationsSettings)
            return false;
        return !this._desktopNotificationsSettings.get_boolean(DESKTOP_SHOW_BANNERS_KEY);
    }

    _isCritical(notification) {
        const criticalUrgency = MessageTray.Urgency?.CRITICAL ?? 3;
        return notification?.urgency === criticalUrgency;
    }

    _canDeliverPush(notification) {
        return shouldDeliverPushNotification({
            showNotificationBanners: this._settings.get_boolean('show-notification-banners'),
            doNotDisturb: this._isDoNotDisturbEnabled(),
            isCritical: this._isCritical(notification),
        });
    }

    _trackSource(source, emitPushForExisting) {
        if (!source || this._sources.has(source))
            return;

        const scope = this._tracker.createScope();
        this._sources.set(source, scope);

        scope.connect(source, 'notification-added', (_src, notification) => {
            this._onNotificationAdded(source, notification, true);
        });
        scope.connect(source, 'destroy', () => {
            this._untrackSource(source);
            this._scheduleRebuild();
        });

        const existingNotifications = source.notifications ?? [];
        const prevSuppress = this._suppressRebuild;
        this._suppressRebuild = true;
        try {
            for (const notification of existingNotifications)
                this._onNotificationAdded(source, notification, emitPushForExisting);
        } finally {
            this._suppressRebuild = prevSuppress;
        }

        if (existingNotifications.length > 0)
            this._scheduleRebuild();
    }

    _untrackSource(source) {
        const scope = this._sources.get(source);
        if (!scope)
            return;

        this._sources.delete(source);
        try {
            for (const notification of source.notifications ?? [])
                this._untrackNotification(notification);
        } catch {
            // Source notifications unavailable during finalization
        }
        scope.dispose();
    }

    _trackNotification(notification, {bumpArrival = false} = {}) {
        if (!notification)
            return;

        const existing = this._notifications.get(notification);
        if (existing) {
            if (bumpArrival)
                existing.arrivalSeq = ++this._arrivalSeq;
            return;
        }

        const scope = this._tracker.createScope();
        const arrivalSeq = ++this._arrivalSeq;
        this._notifications.set(notification, {scope, arrivalSeq});

        scope.connect(notification, 'destroy', () => {
            this._untrackNotification(notification);
            this._scheduleRebuild();
        });
    }

    _untrackNotification(notification) {
        const entry = this._notifications.get(notification);
        if (!entry)
            return;

        this._notifications.delete(notification);
        entry.scope.dispose();
    }

    _cancelScheduledRebuild() {
        if (this._rebuildIdleId) {
            this._tracker.removeSource(this._rebuildIdleId);
            this._rebuildIdleId = 0;
        }
    }

    _scheduleRebuild() {
        if (this._suppressRebuild || this._rebuildIdleId)
            return;

        this._rebuildIdleId = this._tracker.idle(() => {
            this._rebuildIdleId = 0;
            this._rebuildList();
            return false;
        });
    }

    _onNotificationAdded(source, notification, isLivePush) {
        if (!notification)
            return;

        this._trackNotification(notification, {bumpArrival: Boolean(isLivePush)});
        this._scheduleRebuild();

        if (!isLivePush || !this._canDeliverPush(notification))
            return;

        const item = this._serialize(source, notification);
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
            actions: extractNotificationActions(notification),
            notification,
            source,
        };
    }

    _rebuildList() {
        if (this._suppressRebuild)
            return;

        this._cancelScheduledRebuild();
        this._rebuildCount += 1;

        const entries = [];
        for (const source of this._sources.keys()) {
            for (const notification of source.notifications ?? []) {
                if (this._isEphemeral(notification))
                    continue;
                if (!this._notifications.has(notification))
                    this._trackNotification(notification);
                const arrivalSeq = this._notifications.get(notification)?.arrivalSeq ?? 0;
                entries.push({
                    arrivalSeq,
                    item: this._serialize(source, notification),
                });
            }
        }

        // Most recent first by monotonic arrival order
        entries.sort((a, b) => b.arrivalSeq - a.arrivalSeq);
        const all = entries.map(entry => entry.item);
        const groups = groupNotificationsByApp(all);
        this._items = all;
        this._onListChanged?.({
            count: all.length,
            items: all.slice(0, MAX_RECENT_ITEMS),
            groups,
        });
    }

    activate(item) {
        if (!item || item.isSummary)
            return false;

        const notification = item.notification;
        const source = item.source ?? notification?.source ?? null;

        if (notification) {
            if (typeof notification.activate === 'function') {
                try {
                    notification.activate();
                    return true;
                } catch {
                    // Fall through to source/app activation
                }
            }
        }

        if (source) {
            if (typeof source.open === 'function') {
                try {
                    source.open();
                    return true;
                } catch {
                    // Fall through to app activation
                }
            }
            if (typeof source.app?.activate === 'function') {
                try {
                    source.app.activate();
                    return true;
                } catch {
                    // Activation unavailable
                }
            }
        }

        return false;
    }

    invokeAction(item, action) {
        if (!item || !action)
            return false;

        let invoked = false;
        if (typeof action.callback === 'function') {
            try {
                action.callback();
                invoked = true;
            } catch {
                // Action callback failed
            }
        } else if (action.id && typeof item.notification?.invokeAction === 'function') {
            try {
                item.notification.invokeAction(action.id);
                invoked = true;
            } catch {
                // Action invocation unavailable
            }
        }

        if (invoked && item.notification && !item.notification.resident)
            this.dismiss(item);

        return invoked;
    }

    dismiss(item) {
        const notification = item?.notification;
        if (!notification)
            return false;

        const beforeCount = this._rebuildCount;
        const dismissedReason = MessageTray.NotificationDestroyedReason?.DISMISSED ?? 2;
        try {
            if (typeof notification.destroy === 'function')
                notification.destroy(dismissedReason);
        } catch {
            // Notification already destroyed
        }

        if (this._rebuildCount === beforeCount) {
            this._untrackNotification(notification);
            this._rebuildList();
        }
        return true;
    }

    dismissGroup(groupItems) {
        const list = Array.isArray(groupItems) ? groupItems : [];
        if (list.length === 0)
            return false;
        if (list.length === 1)
            return this.dismiss(list[0]);

        const dismissedReason = MessageTray.NotificationDestroyedReason?.DISMISSED ?? 2;
        let dismissedAny = false;
        this._suppressRebuild = true;
        try {
            for (const item of list) {
                const notification = item?.notification;
                if (!notification)
                    continue;
                dismissedAny = true;
                try {
                    if (typeof notification.destroy === 'function')
                        notification.destroy(dismissedReason);
                } catch {
                    // Notification already destroyed
                }
                this._untrackNotification(notification);
            }
        } finally {
            this._suppressRebuild = false;
        }
        if (dismissedAny)
            this._rebuildList();
        return dismissedAny;
    }

    clearAll() {
        this._suppressRebuild = true;
        try {
            for (const source of Array.from(this._sources.keys())) {
                try {
                    source.destroy();
                } catch {
                    // Ignore transient source errors
                }
            }
        } finally {
            this._suppressRebuild = false;
        }
        this._rebuildList();
    }

    _dispose() {
        this._cancelScheduledRebuild();
        this._injectionManager.clear();

        for (const notification of Array.from(this._notifications.keys()))
            this._untrackNotification(notification);
        this._notifications.clear();

        for (const source of Array.from(this._sources.keys()))
            this._untrackSource(source);
        this._sources.clear();

        this._desktopNotificationsSettings = null;
        this._arrivalSeq = 0;
        this._items = [];
    }
}
