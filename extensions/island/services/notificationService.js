/**
 * services/notificationService.js
 *
 * Single responsibility: observe GNOME's Main.messageTray for incoming push
 * notifications and active notification sources, suppress overlapping native
 * GNOME Shell notification banners via InjectionManager while preserving tray
 * history, and queue notifications arriving during fullscreen while respecting
 * Do Not Disturb (DND).
 */

import Gio from 'gi://Gio';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const MAX_RECENT_ITEMS = 4;
const MAX_FULLSCREEN_QUEUE = 50;
const FULLSCREEN_FLUSH_DELAY_MS = 350;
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
        this._items = [];
        this._fullscreenQueue = [];
        this._isFullscreen = false;
        this._fullscreenFlushTimer = 0;
        this._suppressRebuild = false;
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

    _drainNativeQueue(tray) {
        if (!Array.isArray(tray?._notificationQueue))
            return;

        while (tray._notificationQueue.length > 0) {
            const queued = tray._notificationQueue.shift();
            if (queued)
                queued.acknowledged = true;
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
        if (!this._settings.get_boolean('show-notification-banners'))
            return false;
        if (this._isDoNotDisturbEnabled() && !this._isCritical(notification))
            return false;
        return true;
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
            this._rebuildList();
        });

        for (const notification of source.notifications ?? [])
            this._onNotificationAdded(source, notification, emitPushForExisting);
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

    _trackNotification(notification) {
        if (!notification || this._notifications.has(notification))
            return;

        const scope = this._tracker.createScope();
        this._notifications.set(notification, scope);

        scope.connect(notification, 'destroy', () => {
            this._untrackNotification(notification);
            this._removeQueuedNotification(notification);
            this._rebuildList();
        });
    }

    _untrackNotification(notification) {
        const scope = this._notifications.get(notification);
        if (!scope)
            return;

        this._notifications.delete(notification);
        scope.dispose();
    }

    _onNotificationAdded(source, notification, isLivePush) {
        if (!notification)
            return;

        this._trackNotification(notification);

        const item = this._serialize(source, notification);
        this._rebuildList();

        if (!isLivePush || !this._canDeliverPush(notification))
            return;

        if (this._isFullscreen) {
            this._enqueueFullscreenNotification(item);
            return;
        }

        this._onPush?.(item);
    }

    _enqueueFullscreenNotification(item) {
        if (this._fullscreenQueue.some(entry => entry.notification === item.notification))
            return;

        this._fullscreenQueue.push(item);
        if (this._fullscreenQueue.length > MAX_FULLSCREEN_QUEUE)
            this._fullscreenQueue.shift();
    }

    _removeQueuedNotification(notification) {
        if (this._fullscreenQueue.length === 0)
            return;

        this._fullscreenQueue = this._fullscreenQueue.filter(
            entry => entry.notification !== notification
        );
    }

    _cancelFullscreenFlush() {
        if (this._fullscreenFlushTimer) {
            this._tracker.removeSource(this._fullscreenFlushTimer);
            this._fullscreenFlushTimer = 0;
        }
    }

    setFullscreen(inFullscreen) {
        const nextFullscreen = Boolean(inFullscreen);
        if (this._isFullscreen === nextFullscreen)
            return;

        this._isFullscreen = nextFullscreen;

        if (this._isFullscreen) {
            this._cancelFullscreenFlush();
            return;
        }

        if (this._fullscreenQueue.length > 0) {
            this._cancelFullscreenFlush();
            this._fullscreenFlushTimer = this._tracker.timeout(FULLSCREEN_FLUSH_DELAY_MS, () => {
                this._fullscreenFlushTimer = 0;
                this._flushFullscreenQueue();
                return false;
            });
        }
    }

    _flushFullscreenQueue() {
        if (this._isFullscreen || this._fullscreenQueue.length === 0)
            return;

        const queued = this._fullscreenQueue.splice(0, this._fullscreenQueue.length);
        const deliverable = queued.filter(entry => this._canDeliverPush(entry.notification));

        if (deliverable.length === 0)
            return;

        if (deliverable.length === 1) {
            this._onPush?.(deliverable[0]);
            return;
        }

        const latest = deliverable[deliverable.length - 1];
        this._onPush?.({
            title: `${deliverable.length} missed notifications`,
            body: latest.body ? `${latest.title}: ${latest.body}` : latest.title,
            appName: latest.appName,
            gicon: latest.gicon,
            iconName: latest.iconName || 'preferences-system-notifications-symbolic',
            notification: latest.notification,
            source: latest.source,
            isSummary: true,
        });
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
            source,
        };
    }

    _rebuildList() {
        if (this._suppressRebuild)
            return;

        this._rebuildCount += 1;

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

    activate(item) {
        if (!item || item.isSummary)
            return false;

        const notification = item.notification;
        const source = item.source ?? notification?.source ?? null;

        if (notification) {
            this._removeQueuedNotification(notification);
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

    dismiss(item) {
        const notification = item?.notification;
        if (!notification)
            return false;

        this._removeQueuedNotification(notification);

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

    clearAll() {
        this._cancelFullscreenFlush();
        this._fullscreenQueue.length = 0;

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
        this._cancelFullscreenFlush();
        this._fullscreenQueue.length = 0;

        this._injectionManager.clear();

        for (const notification of Array.from(this._notifications.keys()))
            this._untrackNotification(notification);
        this._notifications.clear();

        for (const source of Array.from(this._sources.keys()))
            this._untrackSource(source);
        this._sources.clear();

        this._desktopNotificationsSettings = null;
        this._items = [];
    }
}
