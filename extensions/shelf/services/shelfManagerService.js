/**
 * extensions/shelf/services/shelfManagerService.js
 *
 * Orchestrates Nomon Shelf items, GSettings options, async owner-only storage,
 * bounded image caching, missing-file verification, and item activation.
 * Zero static GNOME Shell imports so it can be unit-tested in standalone GJS.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    DEFAULT_MAX_IMAGE_BYTES,
    ITEM_KINDS,
    MAX_SLOTS,
    MAX_TEXT_BYTES,
    MAX_TOTAL_IMAGE_CACHE_BYTES,
    OVERFLOW_POLICIES,
    createShelfItem,
    validateBase64ImageInput,
    validateFileUri,
    validateImagePayload,
    verifyImageMagicBytes,
} from '../logic/shelfItemLogic.js';
import {
    MAX_BATCH_FILE_URIS,
    addItemToShelf,
    attachRemainingTtlMetadata,
    buildBatchCopyPlan,
    buildSessionToken,
    clampSlotCount,
    clearShelfItems,
    collectBatchFileUris,
    computeNextExpiryDelaySeconds,
    formatDropRejectionMessage,
    markMissingFiles,
    moveItemToSlot,
    normalizeOverflowPolicy,
    pruneExpiredShelfItems,
    removeItemById,
    resizeShelfCapacity,
    resolveClearOnLogoutItems,
    shouldClearOnLogoutHydrate,
    togglePinItem,
} from '../logic/shelfStoreLogic.js';
import {ensureAsyncHelpers} from './sharedAsyncLoader.js';

let settingsHelpers = null;
let settingsHelpersPromise = null;

function ensureSettingsHelpers() {
    if (settingsHelpers)
        return Promise.resolve(settingsHelpers);
    if (!settingsHelpersPromise) {
        settingsHelpersPromise = import('../lib/shared/settings.js')
            .catch(() => import('../../../shared/settings.js'))
            .then(mod => {
                settingsHelpers = mod;
                return settingsHelpers;
            });
    }
    return settingsHelpersPromise;
}

const FILE_CHECK_CONCURRENCY = 4;

const WATCHED_KEYS = [
    'slot-count',
    'overflow-policy',
    'remove-on-drag-out',
    'max-image-size-mb',
    'persist-items',
    'auto-expire-minutes',
    'clear-on-logout',
    'synergy-file-bridge',
    'synergy-file-auto-stage-output',
];

const MAX_AUTO_EXPIRE_MINUTES = 1440;
const MS_PER_MINUTE = 60 * 1000;

const DEFAULT_REJECTION_NOTIFY_COOLDOWN_MS = 1500;

function readDefaultSessionEnv() {
    return {
        XDG_SESSION_ID: GLib.getenv('XDG_SESSION_ID'),
        DBUS_SESSION_BUS_ADDRESS: GLib.getenv('DBUS_SESSION_BUS_ADDRESS'),
        WAYLAND_DISPLAY: GLib.getenv('WAYLAND_DISPLAY'),
        DISPLAY: GLib.getenv('DISPLAY'),
        XDG_RUNTIME_DIR: GLib.getenv('XDG_RUNTIME_DIR'),
        USER: GLib.getenv('USER'),
        LOGNAME: GLib.getenv('LOGNAME'),
    };
}

export class ShelfManagerService {
    constructor(tracker, settings, storage, {
        onStateChanged = null,
        onDropRejected = null,
        setClipboardText = null,
        setClipboardFiles = null,
        setClipboardImage = null,
        readClipboardPayload = null,
        openLocalUri = null,
        openInNomonFile = null,
        nowMs = () => GLib.get_monotonic_time() / 1000,
        wallClockMs = () => Date.now(),
        getSessionToken = null,
        rejectionNotifyCooldownMs = DEFAULT_REJECTION_NOTIFY_COOLDOWN_MS,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._storage = storage;
        this._onStateChanged = onStateChanged;
        this._onDropRejected = onDropRejected;
        this._setClipboardText = setClipboardText;
        this._setClipboardFiles = setClipboardFiles;
        this._setClipboardImage = setClipboardImage;
        this._readClipboardPayload = readClipboardPayload;
        this._openLocalUri = openLocalUri;
        this._openInNomonFile = openInNomonFile;
        this._nowMs = typeof nowMs === 'function' ? nowMs : () => GLib.get_monotonic_time() / 1000;
        this._wallClockMs = typeof wallClockMs === 'function' ? wallClockMs : () => Date.now();
        this._getSessionToken = typeof getSessionToken === 'function'
            ? getSessionToken
            : () => buildSessionToken(readDefaultSessionEnv());
        this._rejectionNotifyCooldownMs =
            Number.isFinite(rejectionNotifyCooldownMs) && rejectionNotifyCooldownMs >= 0
                ? rejectionNotifyCooldownMs
                : DEFAULT_REJECTION_NOTIFY_COOLDOWN_MS;
        this._lastRejectionReason = null;
        this._lastRejectionNotifyAtMs = -Infinity;

        this._items = [];
        this._slotCount = clampSlotCount(settings?.get_int?.('slot-count'));
        this._overflowPolicy = normalizeOverflowPolicy(settings?.get_string?.('overflow-policy'));
        this._removeOnDragOut = Boolean(settings?.get_boolean?.('remove-on-drag-out') ?? true);
        this._maxImageBytes = this._readMaxImageBytes();
        this._persistItems = Boolean(settings?.get_boolean?.('persist-items') ?? true);
        this._autoExpireMinutes = this._readAutoExpireMinutes();
        this._clearOnLogout = this._readBoolSetting('clear-on-logout', false);
        this._synergyFileBridge = this._readBoolSetting('synergy-file-bridge', true);
        this._synergyFileAutoStageOutput = this._readBoolSetting('synergy-file-auto-stage-output', true);
        this._expiryTimerId = 0;
        this._disposed = false;
        this._seq = 0;
        this._lastTimestamp = 0;
        this._mutationEpoch = 0;
        this._persistInFlight = false;
        this._persistDirty = false;
        this._persistPromise = Promise.resolve();

        if (this._settings && typeof this._settings.connect === 'function') {
            ensureSettingsHelpers().then(({watchSettings}) => {
                if (this._disposed || !this._settings)
                    return;
                watchSettings(this._tracker, this._settings, WATCHED_KEYS, key => {
                    this._handleSettingChanged(key);
                }, {immediate: false});
            }).catch(() => {});
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._cancelExpiryTimer();
            this._onStateChanged = null;
            this._onDropRejected = null;
            this._setClipboardText = null;
            this._setClipboardFiles = null;
            this._setClipboardImage = null;
            this._readClipboardPayload = null;
            this._openLocalUri = null;
            this._openInNomonFile = null;
        });

        this._hydrateAsync().catch(() => {});
    }

    _readMaxImageBytes() {
        const mb = this._settings?.get_int?.('max-image-size-mb');
        if (typeof mb !== 'number' || !Number.isFinite(mb) || mb < 1)
            return DEFAULT_MAX_IMAGE_BYTES;
        return Math.min(25, Math.max(1, Math.round(mb))) * 1024 * 1024;
    }

    _readBoolSetting(key, fallback) {
        if (!this._settings || typeof this._settings.get_boolean !== 'function')
            return fallback;
        if (this._settings.settings_schema && typeof this._settings.settings_schema.has_key === 'function' &&
            !this._settings.settings_schema.has_key(key)) {
            return fallback;
        }
        try {
            return Boolean(this._settings.get_boolean(key));
        } catch {
            return fallback;
        }
    }

    _readAutoExpireMinutes() {
        const minutes = this._settings?.get_int?.('auto-expire-minutes');
        if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0)
            return 0;
        return Math.min(MAX_AUTO_EXPIRE_MINUTES, Math.round(minutes));
    }

    _autoExpireTtlMs() {
        return this._autoExpireMinutes > 0 ? this._autoExpireMinutes * MS_PER_MINUTE : 0;
    }

    _cancelExpiryTimer() {
        if (this._expiryTimerId) {
            this._tracker?.removeSource(this._expiryTimerId);
            this._expiryTimerId = 0;
        }
    }

    _rescheduleExpiryTimer() {
        this._cancelExpiryTimer();
        if (this._disposed)
            return;

        const ttlMs = this._autoExpireTtlMs();
        if (ttlMs <= 0)
            return;

        const delaySeconds = computeNextExpiryDelaySeconds(this._items, {
            nowMs: this._wallClockMs(),
            ttlMs,
        });
        if (delaySeconds === null)
            return;

        this._expiryTimerId = this._tracker.timeoutSeconds(delaySeconds, () => {
            this._expiryTimerId = 0;
            if (this._disposed)
                return false;
            this._pruneExpiredItems();
            return false;
        });
    }

    _pruneExpiredItems({emit = true, persist = true, reschedule = true} = {}) {
        if (this._disposed)
            return [];

        const ttlMs = this._autoExpireTtlMs();
        if (ttlMs <= 0) {
            if (reschedule)
                this._cancelExpiryTimer();
            return [];
        }

        const {items, expired} = pruneExpiredShelfItems(this._items, {
            nowMs: this._wallClockMs(),
            ttlMs,
        });

        if (expired.length > 0) {
            this._mutationEpoch += 1;
            this._items = items;
            this._deleteImagesForItems(expired);
            if (persist)
                this._persistAsync();
            if (emit)
                this._emit();
        }

        if (reschedule)
            this._rescheduleExpiryTimer();

        return expired;
    }

    _nextId(prefix = 'item') {
        this._seq += 1;
        return `${prefix}-${Date.now()}-${this._seq}`;
    }

    _nextTimestamp() {
        const now = this._wallClockMs();
        this._lastTimestamp = now > this._lastTimestamp ? now : this._lastTimestamp + 1;
        return this._lastTimestamp;
    }

    _notifyDropRejected(reason, {suppress = false} = {}) {
        if (this._disposed || suppress || typeof this._onDropRejected !== 'function')
            return;
        const message = formatDropRejectionMessage(reason, {
            slotCount: this._slotCount,
            maxImageBytes: this._maxImageBytes,
        });
        if (!message)
            return;

        const now = this._nowMs();
        if (
            this._rejectionNotifyCooldownMs > 0 &&
            this._lastRejectionReason === reason &&
            (now - this._lastRejectionNotifyAtMs) < this._rejectionNotifyCooldownMs
        ) {
            return;
        }

        this._lastRejectionReason = reason;
        this._lastRejectionNotifyAtMs = now;
        try {
            this._onDropRejected({
                reason,
                title: 'Nomon Shelf',
                message,
            });
        } catch {
            // Ignore notification callback errors
        }
    }

    getState() {
        const itemsWithTtl = attachRemainingTtlMetadata(this._items, {
            nowMs: this._wallClockMs(),
            ttlMs: this._autoExpireTtlMs(),
            clearOnLogout: this._clearOnLogout,
        });
        return {
            available: true,
            slotCount: this._slotCount,
            overflowPolicy: this._overflowPolicy,
            removeOnDragOut: this._removeOnDragOut,
            autoExpireMinutes: this._autoExpireMinutes,
            clearOnLogout: this._clearOnLogout,
            synergyFileBridge: this._synergyFileBridge,
            synergyFileAutoStageOutput: this._synergyFileAutoStageOutput,
            items: itemsWithTtl,
        };
    }

    async _writeSessionMarkerAsync(cancellable = null) {
        if (this._disposed || !this._storage || typeof this._storage.writeSessionMarker !== 'function')
            return;
        try {
            const token = this._getSessionToken();
            if (token)
                await this._storage.writeSessionMarker(token, cancellable);
        } catch {
            // Best-effort session marker persistence
        }
    }

    async _deleteSessionMarkerAsync(cancellable = null) {
        if (!this._storage || typeof this._storage.deleteSessionMarker !== 'function')
            return;
        try {
            await this._storage.deleteSessionMarker(cancellable);
        } catch {
            // Best-effort session marker cleanup
        }
    }

    /**
     * Clears unpinned items on session shutdown/logout when `clear-on-logout`
     * is enabled. Pinned items are always preserved. Runs async storage writes
     * directly without a cancellable tied to `ResourceTracker` so teardown
     * completes cleanly.
     *
     * @returns {Promise<Array<object>>} Removed unpinned items.
     */
    async clearUnpinnedOnLogout() {
        if (!this._clearOnLogout)
            return [];

        const {items, removed} = resolveClearOnLogoutItems(this._items, {
            clearOnLogout: true,
        });
        if (removed.length === 0) {
            await this._deleteSessionMarkerAsync(null);
            return [];
        }

        this._mutationEpoch += 1;
        this._items = items;

        if (this._storage) {
            const filenames = removed
                .filter(item => item?.kind === ITEM_KINDS.IMAGE && item.imageFile)
                .map(item => item.imageFile);
            if (filenames.length > 0 && typeof this._storage.deleteImages === 'function')
                await this._storage.deleteImages(filenames, null).catch(() => {});
            if (this._persistItems && typeof this._storage.saveItems === 'function')
                await this._storage.saveItems(items.map(item => ({...item})), null).catch(() => {});
            await this._deleteSessionMarkerAsync(null);
        }

        if (!this._disposed)
            this._emit();
        return removed;
    }

    _totalImageCacheBytes(items = this._items) {
        let total = 0;
        for (const entry of items) {
            if (entry?.kind === ITEM_KINDS.IMAGE && Number.isFinite(entry.byteLength) && entry.byteLength > 0)
                total += entry.byteLength;
        }
        return total;
    }

    _emit() {
        if (this._disposed)
            return;
        this._onStateChanged?.(this.getState());
    }

    async _hydrateAsync() {
        if (this._disposed || !this._storage)
            return;
        const startEpoch = this._mutationEpoch;
        const cancellable = this._tracker.createCancellable();
        try {
            let shouldClearForNewSession = false;
            let currentSessionToken = null;
            if (this._clearOnLogout) {
                currentSessionToken = this._getSessionToken();
                const storedSessionToken = typeof this._storage.readSessionMarker === 'function'
                    ? await this._storage.readSessionMarker(cancellable).catch(() => null)
                    : null;
                if (this._disposed)
                    return;
                shouldClearForNewSession = shouldClearOnLogoutHydrate({
                    clearOnLogout: true,
                    storedSessionToken,
                    currentSessionToken,
                });
                if (this._mutationEpoch !== startEpoch) {
                    if (currentSessionToken && typeof this._storage.writeSessionMarker === 'function')
                        await this._storage.writeSessionMarker(currentSessionToken, cancellable).catch(() => {});
                    return;
                }
            }

            if (this._persistItems) {
                const loaded = await this._storage.loadItems({
                    slotCount: this._slotCount,
                    maxImageBytes: this._maxImageBytes,
                    cancellable,
                });
                if (this._disposed)
                    return;
                if (this._mutationEpoch !== startEpoch) {
                    if (this._clearOnLogout && currentSessionToken && typeof this._storage.writeSessionMarker === 'function')
                        await this._storage.writeSessionMarker(currentSessionToken, cancellable).catch(() => {});
                    return;
                }
                const ttlMs = this._autoExpireTtlMs();
                let nextItems = loaded;
                let removedItems = [];
                if (shouldClearForNewSession) {
                    const logoutRes = resolveClearOnLogoutItems(nextItems, {clearOnLogout: true});
                    nextItems = logoutRes.items;
                    removedItems.push(...logoutRes.removed);
                }
                if (ttlMs > 0) {
                    const pruned = pruneExpiredShelfItems(nextItems, {
                        nowMs: this._wallClockMs(),
                        ttlMs,
                    });
                    nextItems = pruned.items;
                    removedItems.push(...pruned.expired);
                }
                this._items = nextItems;
                if (removedItems.length > 0) {
                    this._deleteImagesForItems(removedItems);
                    this._persistAsync();
                }
            }
            if (this._disposed)
                return;
            if (this._clearOnLogout && currentSessionToken && typeof this._storage.writeSessionMarker === 'function')
                await this._storage.writeSessionMarker(currentSessionToken, cancellable).catch(() => {});
            if (this._disposed || this._mutationEpoch !== startEpoch)
                return;
            this._rescheduleExpiryTimer();
            await this._storage.cleanupOrphanImages(this._items, cancellable);
            if (this._disposed || this._mutationEpoch !== startEpoch)
                return;
            await this.refreshFileStatus();
            if (!this._disposed)
                this._emit();
        } catch {
            if (!this._disposed)
                this._emit();
        } finally {
            this._tracker.releaseCancellable(cancellable);
        }
    }

    _persistAsync() {
        if (this._disposed || !this._storage)
            return;
        this._persistDirty = true;
        if (this._persistInFlight)
            return;

        this._persistInFlight = true;
        this._persistPromise = this._persistPromise.then(async () => {
            try {
                while (this._persistDirty && !this._disposed && this._storage) {
                    this._persistDirty = false;
                    const snapshot = this._items.map(item => ({...item}));
                    const shouldPersist = this._persistItems;
                    const cancellable = this._tracker.createCancellable();
                    try {
                        if (shouldPersist)
                            await this._storage.saveItems(snapshot, cancellable);
                        else
                            await this._storage.deleteStateFile(cancellable);
                    } catch {
                        // Best-effort persistence
                    } finally {
                        this._tracker.releaseCancellable(cancellable);
                    }
                }
            } finally {
                this._persistInFlight = false;
            }
        });
    }

    _deleteImagesForItems(removedItems = []) {
        if (this._disposed || !this._storage)
            return;
        const filenames = removedItems
            .filter(item => item?.kind === ITEM_KINDS.IMAGE && item.imageFile)
            .map(item => item.imageFile);
        if (filenames.length === 0)
            return;
        const cancellable = this._tracker.createCancellable();
        this._storage.deleteImages(filenames, cancellable)
            .catch(() => {})
            .finally(() => this._tracker.releaseCancellable(cancellable));
    }

    _handleSettingChanged(key) {
        if (this._disposed || !this._settings)
            return;

        if (key === 'slot-count') {
            this._mutationEpoch += 1;
            this._slotCount = clampSlotCount(this._settings.get_int('slot-count'));
            const resized = resizeShelfCapacity(this._items, this._slotCount);
            this._items = resized.items;
            this._deleteImagesForItems(resized.evicted);
            this._rescheduleExpiryTimer();
            this._persistAsync();
            this._emit();
            return;
        }

        if (key === 'overflow-policy') {
            this._overflowPolicy = normalizeOverflowPolicy(this._settings.get_string('overflow-policy'));
            this._emit();
            return;
        }

        if (key === 'remove-on-drag-out') {
            this._removeOnDragOut = Boolean(this._settings.get_boolean('remove-on-drag-out'));
            this._emit();
            return;
        }

        if (key === 'max-image-size-mb') {
            this._maxImageBytes = this._readMaxImageBytes();
            return;
        }

        if (key === 'persist-items') {
            this._persistItems = Boolean(this._settings.get_boolean('persist-items'));
            this._persistAsync();
            return;
        }

        if (key === 'auto-expire-minutes') {
            this._autoExpireMinutes = this._readAutoExpireMinutes();
            this._pruneExpiredItems();
            return;
        }

        if (key === 'clear-on-logout') {
            this._clearOnLogout = this._readBoolSetting('clear-on-logout', false);
            const cancellable = this._tracker.createCancellable();
            const markerOp = this._clearOnLogout
                ? this._writeSessionMarkerAsync(cancellable)
                : this._deleteSessionMarkerAsync(cancellable);
            markerOp.finally(() => this._tracker.releaseCancellable(cancellable));
            this._emit();
            return;
        }

        if (key === 'synergy-file-bridge') {
            this._synergyFileBridge = this._readBoolSetting('synergy-file-bridge', true);
            this._emit();
            return;
        }

        if (key === 'synergy-file-auto-stage-output') {
            this._synergyFileAutoStageOutput = this._readBoolSetting('synergy-file-auto-stage-output', true);
        }
    }

    async addFileUri(rawUri, slotIndex = -1, {suppressNotification = false} = {}) {
        if (this._disposed)
            return {ok: false, reason: 'disposed'};

        const validated = validateFileUri(rawUri);
        if (!validated.valid) {
            this._notifyDropRejected(validated.reason, {suppress: suppressNotification});
            return {ok: false, reason: validated.reason};
        }

        const cancellable = this._tracker.createCancellable();
        let exists = true;
        let isDirectory = false;
        try {
            if (this._storage?.checkFileExistsAsync) {
                const probe = await this._storage.checkFileExistsAsync(validated.path, cancellable);
                exists = probe.exists;
                isDirectory = probe.isDirectory;
            }
        } catch {
            if (this._disposed)
                return {ok: false, reason: 'disposed'};
            exists = false;
        } finally {
            this._tracker.releaseCancellable(cancellable);
        }

        if (this._disposed)
            return {ok: false, reason: 'disposed'};

        const created = createShelfItem({
            kind: ITEM_KINDS.FILE,
            uri: validated.uri,
            isDirectory,
            missing: !exists,
        }, {id: this._nextId('file'), now: this._nextTimestamp()});

        if (!created.ok) {
            this._notifyDropRejected(created.reason, {suppress: suppressNotification});
            return created;
        }

        const added = addItemToShelf(this._items, created.item, {
            slotCount: this._slotCount,
            overflowPolicy: this._overflowPolicy,
            targetSlotIndex: slotIndex,
        });
        if (!added.ok) {
            this._notifyDropRejected(added.reason, {suppress: suppressNotification});
            return {ok: false, reason: added.reason};
        }

        this._mutationEpoch += 1;
        this._items = added.items;
        this._deleteImagesForItems(added.evicted);
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return {ok: true, item: added.item};
    }

    async addFileUris(rawUris, slotIndex = -1) {
        if (this._disposed)
            return {ok: false, reason: 'disposed', items: [], rejected: []};
        if (!Array.isArray(rawUris) || rawUris.length === 0)
            return {ok: false, reason: 'empty', items: [], rejected: []};

        const validatedEntries = [];
        const validProbeTargets = [];
        for (let i = 0; i < rawUris.length; i++) {
            const rawUri = rawUris[i];
            const validated = validateFileUri(rawUri);
            let probeIndex = -1;
            if (validated.valid) {
                probeIndex = validProbeTargets.length;
                validProbeTargets.push(validated.path);
            }
            validatedEntries.push({rawUri, validated, probeIndex});
        }

        let probeResults = null;
        if (validProbeTargets.length > 0 && this._storage?.checkFileExistsAsync) {
            const {mapWithConcurrency} = await ensureAsyncHelpers();
            if (this._disposed)
                return {ok: false, reason: 'disposed', items: [], rejected: []};

            const cancellable = this._tracker.createCancellable();
            try {
                probeResults = await mapWithConcurrency(
                    validProbeTargets,
                    FILE_CHECK_CONCURRENCY,
                    async (filePath, _idx, workerCancellable) => {
                        try {
                            const probe = await this._storage.checkFileExistsAsync(filePath, workerCancellable);
                            return {
                                exists: Boolean(probe?.exists),
                                isDirectory: Boolean(probe?.isDirectory),
                            };
                        } catch (err) {
                            if (
                                err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) ||
                                workerCancellable.is_cancelled()
                            ) {
                                throw err;
                            }
                            return {exists: false, isDirectory: false};
                        }
                    },
                    {cancellable, failFast: false}
                );
            } catch {
                if (this._disposed)
                    return {ok: false, reason: 'disposed', items: [], rejected: []};
                return {ok: false, reason: 'cancelled', items: [], rejected: []};
            } finally {
                this._tracker.releaseCancellable(cancellable);
            }
        }

        if (this._disposed)
            return {ok: false, reason: 'disposed', items: [], rejected: []};

        let nextItems = this._items;
        const allEvicted = [];
        const addedItems = [];
        const rejected = [];

        for (let i = 0; i < validatedEntries.length; i++) {
            const {rawUri, validated, probeIndex} = validatedEntries[i];
            if (!validated.valid) {
                rejected.push({uri: rawUri, reason: validated.reason});
                continue;
            }

            const probe = probeResults ? probeResults[probeIndex] : {exists: true, isDirectory: false};
            const created = createShelfItem({
                kind: ITEM_KINDS.FILE,
                uri: validated.uri,
                isDirectory: probe.isDirectory,
                missing: !probe.exists,
            }, {id: this._nextId('file'), now: this._nextTimestamp()});

            if (!created.ok) {
                rejected.push({uri: rawUri, reason: created.reason});
                continue;
            }

            const targetSlot = i === 0 ? slotIndex : -1;
            const added = addItemToShelf(nextItems, created.item, {
                slotCount: this._slotCount,
                overflowPolicy: this._overflowPolicy,
                targetSlotIndex: targetSlot,
            });
            if (!added.ok) {
                rejected.push({uri: rawUri, reason: added.reason});
                continue;
            }

            nextItems = added.items;
            if (Array.isArray(added.evicted) && added.evicted.length > 0)
                allEvicted.push(...added.evicted);
            addedItems.push(added.item);
        }

        if (addedItems.length > 0) {
            this._mutationEpoch += 1;
            this._items = nextItems;
            this._deleteImagesForItems(allEvicted);
            this._rescheduleExpiryTimer();
            this._persistAsync();
            this._emit();
        }

        if (rejected.length > 0)
            this._notifyDropRejected(rejected[0].reason);

        return {
            ok: addedItems.length > 0,
            items: addedItems,
            rejected,
        };
    }

    addText(text, slotIndex = -1) {
        if (this._disposed)
            return {ok: false, reason: 'disposed'};

        const created = createShelfItem({
            kind: ITEM_KINDS.TEXT,
            text,
        }, {id: this._nextId('text'), now: this._nextTimestamp()});
        if (!created.ok) {
            this._notifyDropRejected(created.reason);
            return created;
        }

        const added = addItemToShelf(this._items, created.item, {
            slotCount: this._slotCount,
            overflowPolicy: this._overflowPolicy,
            targetSlotIndex: slotIndex,
        });
        if (!added.ok) {
            this._notifyDropRejected(added.reason);
            return {ok: false, reason: added.reason};
        }

        this._mutationEpoch += 1;
        this._items = added.items;
        this._deleteImagesForItems(added.evicted);
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return {ok: true, item: added.item};
    }

    async addImageBase64(mimeType, base64Data, label = '', slotIndex = -1) {
        if (this._disposed)
            return {ok: false, reason: 'disposed'};

        const precheck = validateBase64ImageInput(mimeType, base64Data, this._maxImageBytes);
        if (!precheck.valid) {
            this._notifyDropRejected(precheck.reason);
            return {ok: false, reason: precheck.reason};
        }

        if (this._overflowPolicy === OVERFLOW_POLICIES.REJECT && this._items.length >= this._slotCount) {
            this._notifyDropRejected('full');
            return {ok: false, reason: 'full'};
        }

        let bytes;
        try {
            bytes = GLib.base64_decode(precheck.trimmed);
        } catch {
            return {ok: false, reason: 'invalid-base64'};
        }

        return this._addImageBytes(precheck.mimeType, bytes, label, slotIndex);
    }

    async _addImageBytes(mimeType, rawBytes, label = '', slotIndex = -1) {
        if (this._disposed)
            return {ok: false, reason: 'disposed'};

        if (this._overflowPolicy === OVERFLOW_POLICIES.REJECT && this._items.length >= this._slotCount) {
            this._notifyDropRejected('full');
            return {ok: false, reason: 'full'};
        }

        const bytes = rawBytes instanceof Uint8Array
            ? rawBytes
            : (rawBytes?.get_data?.() ?? null);

        const validation = validateImagePayload({
            mimeType,
            byteLength: bytes?.length ?? 0,
            maxBytes: this._maxImageBytes,
        });
        if (!validation.valid) {
            this._notifyDropRejected(validation.reason);
            return {ok: false, reason: validation.reason};
        }

        if (!verifyImageMagicBytes(validation.mimeType, bytes)) {
            this._notifyDropRejected('invalid-image-signature');
            return {ok: false, reason: 'invalid-image-signature'};
        }

        const itemId = this._nextId('img');
        const filename = `${itemId}.${validation.extension}`;
        const created = createShelfItem({
            kind: ITEM_KINDS.IMAGE,
            mimeType: validation.mimeType,
            imageFile: filename,
            byteLength: bytes.length,
            label,
        }, {id: itemId, now: this._nextTimestamp(), maxImageBytes: this._maxImageBytes});
        if (!created.ok) {
            this._notifyDropRejected(created.reason);
            return created;
        }

        const projected = addItemToShelf(this._items, created.item, {
            slotCount: this._slotCount,
            overflowPolicy: this._overflowPolicy,
            targetSlotIndex: slotIndex,
        });
        if (!projected.ok) {
            this._notifyDropRejected(projected.reason);
            return {ok: false, reason: projected.reason};
        }
        if (this._totalImageCacheBytes(projected.items) > MAX_TOTAL_IMAGE_CACHE_BYTES) {
            this._notifyDropRejected('cache-limit-exceeded');
            return {ok: false, reason: 'cache-limit-exceeded'};
        }

        const cancellable = this._tracker.createCancellable();
        try {
            if (this._storage?.saveImageBytes)
                await this._storage.saveImageBytes(filename, bytes, cancellable);
        } catch {
            return {ok: false, reason: 'storage-error'};
        } finally {
            this._tracker.releaseCancellable(cancellable);
        }

        if (this._disposed) {
            if (this._storage?.deleteImages)
                await this._storage.deleteImages([filename]).catch(() => {});
            return {ok: false, reason: 'disposed'};
        }

        const added = addItemToShelf(this._items, created.item, {
            slotCount: this._slotCount,
            overflowPolicy: this._overflowPolicy,
            targetSlotIndex: slotIndex,
        });
        if (!added.ok) {
            this._deleteImagesForItems([created.item]);
            this._notifyDropRejected(added.reason);
            return {ok: false, reason: added.reason};
        }
        if (this._totalImageCacheBytes(added.items) > MAX_TOTAL_IMAGE_CACHE_BYTES) {
            this._deleteImagesForItems([created.item]);
            this._notifyDropRejected('cache-limit-exceeded');
            return {ok: false, reason: 'cache-limit-exceeded'};
        }

        this._mutationEpoch += 1;
        this._items = added.items;
        this._deleteImagesForItems(added.evicted);
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return {ok: true, item: added.item};
    }

    async stageFromClipboard(slotIndex = -1, externalCancellable = null) {
        if (this._disposed)
            return {ok: false, count: 0, reason: 'disposed'};
        if (typeof this._readClipboardPayload !== 'function')
            return {ok: false, count: 0, reason: 'clipboard-unavailable'};

        const ownsCancellable = !externalCancellable;
        const cancellable = externalCancellable ?? this._tracker.createCancellable();
        try {
            const payload = await this._readClipboardPayload(cancellable, {
                maxImageBytes: this._maxImageBytes,
                maxTextBytes: MAX_TEXT_BYTES,
            });
            if (this._disposed || cancellable?.is_cancelled?.())
                return {ok: false, count: 0, reason: 'cancelled'};
            if (!payload || typeof payload !== 'object' || payload.kind === 'empty')
                return {ok: false, count: 0, reason: 'empty'};

            if (payload.kind === 'files') {
                const rawUris = Array.isArray(payload.uris) ? payload.uris : [];
                const seen = new Set();
                const boundedUris = [];
                for (const uri of rawUris) {
                    if (boundedUris.length >= MAX_SLOTS)
                        break;
                    if (typeof uri !== 'string' || !uri || seen.has(uri))
                        continue;
                    seen.add(uri);
                    boundedUris.push(uri);
                }
                if (boundedUris.length === 0)
                    return {ok: false, count: 0, reason: 'empty'};
                const res = await this.addFileUris(boundedUris, slotIndex);
                return {
                    ok: Boolean(res.ok),
                    count: Array.isArray(res.items) ? res.items.length : 0,
                    reason: res.ok ? '' : (res.rejected?.[0]?.reason || res.reason || 'empty'),
                };
            }

            if (payload.kind === 'image-too-large') {
                this._notifyDropRejected('image-too-large');
                return {ok: false, count: 0, reason: 'image-too-large'};
            }

            if (payload.kind === 'image') {
                const res = await this._addImageBytes(
                    payload.mimeType || 'image/png',
                    payload.bytes,
                    payload.label || '',
                    slotIndex
                );
                return {
                    ok: Boolean(res.ok),
                    count: res.ok ? 1 : 0,
                    reason: res.ok ? '' : (res.reason || 'empty-image'),
                };
            }

            if (payload.kind === 'text-too-large') {
                this._notifyDropRejected('text-too-large');
                return {ok: false, count: 0, reason: 'text-too-large'};
            }

            if (payload.kind === 'text') {
                const res = this.addText(payload.text, slotIndex);
                return {
                    ok: Boolean(res.ok),
                    count: res.ok ? 1 : 0,
                    reason: res.ok ? '' : (res.reason || 'empty-text'),
                };
            }

            return {ok: false, count: 0, reason: 'unsupported'};
        } catch {
            return {ok: false, count: 0, reason: 'error'};
        } finally {
            if (ownsCancellable)
                this._tracker.releaseCancellable(cancellable);
        }
    }

    removeItem(id) {
        if (this._disposed)
            return false;
        const res = removeItemById(this._items, id);
        if (!res.removed)
            return false;
        this._mutationEpoch += 1;
        this._items = res.items;
        this._deleteImagesForItems([res.removed]);
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return true;
    }

    togglePin(id) {
        if (this._disposed)
            return false;
        const res = togglePinItem(this._items, id);
        if (!res.item)
            return false;
        this._mutationEpoch += 1;
        this._items = res.items;
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return true;
    }

    moveItem(id, slotIndex = -1) {
        if (this._disposed || typeof id !== 'string' || !id)
            return false;
        const res = moveItemToSlot(this._items, id, slotIndex, {
            slotCount: this._slotCount,
        });
        if (!res.ok)
            return false;
        if (res.changed) {
            this._mutationEpoch += 1;
            this._items = res.items;
            this._persistAsync();
            this._emit();
        }
        return true;
    }

    clear({keepPinned = true} = {}) {
        if (this._disposed)
            return false;
        const res = clearShelfItems(this._items, {keepPinned: Boolean(keepPinned)});
        if (res.removed.length === 0)
            return true;
        this._mutationEpoch += 1;
        this._items = res.items;
        this._deleteImagesForItems(res.removed);
        this._rescheduleExpiryTimer();
        this._persistAsync();
        this._emit();
        return true;
    }

    async activateItem(id) {
        if (this._disposed)
            return false;
        const item = this._items.find(entry => entry.id === id);
        if (!item)
            return false;

        if (item.kind === ITEM_KINDS.TEXT) {
            this._setClipboardText?.(item.text);
            return true;
        }

        if (item.kind === ITEM_KINDS.IMAGE) {
            if (!this._storage?.loadImageBytes || !item.imageFile)
                return false;
            const cancellable = this._tracker.createCancellable();
            try {
                const bytes = await this._storage.loadImageBytes(
                    item.imageFile,
                    this._maxImageBytes,
                    cancellable
                );
                if (this._disposed || !bytes)
                    return false;
                this._setClipboardImage?.(item.mimeType, bytes);
                return true;
            } catch {
                return false;
            } finally {
                this._tracker.releaseCancellable(cancellable);
            }
        }

        if (item.kind === ITEM_KINDS.FILE) {
            const cancellable = this._tracker.createCancellable();
            let exists = !item.missing;
            try {
                if (this._storage?.checkFileExistsAsync && item.path) {
                    const probe = await this._storage.checkFileExistsAsync(item.path, cancellable);
                    exists = probe.exists;
                }
            } catch {
                exists = false;
            } finally {
                this._tracker.releaseCancellable(cancellable);
            }

            if (this._disposed)
                return false;

            if (!exists) {
                const missingSet = new Set(
                    this._items
                        .filter(entry => entry.kind === ITEM_KINDS.FILE && entry.missing)
                        .map(entry => entry.id)
                );
                missingSet.add(item.id);
                const updated = markMissingFiles(this._items, missingSet);
                if (updated.changed) {
                    this._items = updated.items;
                    this._persistAsync();
                    this._emit();
                }
                this._setClipboardText?.(item.path || item.uri);
                return false;
            }

            let copiedNative = false;
            if (typeof this._setClipboardFiles === 'function' && item.uri)
                copiedNative = this._setClipboardFiles([item.uri]) !== false;
            if (!copiedNative)
                this._setClipboardText?.(item.path || item.uri);
            this._openLocalUri?.(item.uri);
            return true;
        }

        return false;
    }

    async refreshFileStatus() {
        if (this._disposed || !this._storage?.checkFileExistsAsync)
            return false;

        const cancellable = this._tracker.createCancellable();
        try {
            return await this._refreshFileStatusWithCancellable(cancellable);
        } finally {
            this._tracker.releaseCancellable(cancellable);
        }
    }

    async sendItemToNomonFile(id, externalCancellable = null) {
        if (this._disposed)
            return {ok: false, count: 0, reason: 'disposed'};
        if (!this._synergyFileBridge)
            return {ok: false, count: 0, reason: 'disabled'};
        if (typeof id !== 'string' || !id)
            return {ok: false, count: 0, reason: 'not-found'};

        const target = this._items.find(item => item.id === id);
        if (!target)
            return {ok: false, count: 0, reason: 'not-found'};

        const ownsCancellable = !externalCancellable;
        const cancellable = externalCancellable ?? this._tracker.createCancellable();
        try {
            if (target.kind === ITEM_KINDS.FILE && target.path && this._storage?.checkFileExistsAsync) {
                const probe = await this._storage.checkFileExistsAsync(target.path, cancellable);
                if (this._disposed || cancellable?.is_cancelled?.())
                    return {ok: false, count: 0, reason: 'cancelled'};
                if (!probe.exists) {
                    const updated = markMissingFiles(this._items, new Set([target.id]));
                    if (updated.changed) {
                        this._items = updated.items;
                        this._persistAsync();
                        this._emit();
                    }
                    return {ok: false, count: 0, reason: 'missing'};
                }
            }

            const resolveImagePath = imageFile => this._storage?.getImagePath?.(imageFile) ?? null;
            const uris = collectBatchFileUris([target], resolveImagePath, {maxUris: 1});
            if (uris.length === 0)
                return {ok: false, count: 0, reason: 'unsupported'};

            if (typeof this._openInNomonFile !== 'function')
                return {ok: false, count: 0, reason: 'file-unavailable'};

            const res = await this._openInNomonFile(uris, cancellable, {
                stageBackToShelf: Boolean(this._synergyFileAutoStageOutput),
            });
            if (res && typeof res === 'object' && res.ok === false)
                return {ok: false, count: 0, reason: res.reason || 'file-unavailable'};
            if (res === false)
                return {ok: false, count: 0, reason: 'file-unavailable'};

            return {ok: true, count: uris.length, reason: ''};
        } catch {
            return {ok: false, count: 0, reason: 'file-unavailable'};
        } finally {
            if (ownsCancellable)
                this._tracker.releaseCancellable(cancellable);
        }
    }

    async sendAllToNomonFile(externalCancellable = null) {
        if (this._disposed)
            return {ok: false, count: 0, skippedCount: 0, reason: 'disposed'};
        if (!this._synergyFileBridge)
            return {ok: false, count: 0, skippedCount: 0, reason: 'disabled'};

        const ownsCancellable = !externalCancellable;
        const cancellable = externalCancellable ?? this._tracker.createCancellable();
        try {
            const refreshed = await this._refreshFileStatusWithCancellable(cancellable);
            if (this._disposed || cancellable?.is_cancelled?.())
                return {ok: false, count: 0, skippedCount: 0, reason: 'cancelled'};
            if (!refreshed && this._items.length === 0)
                return {ok: false, count: 0, skippedCount: 0, reason: 'empty'};

            const skippedCount = this._items.filter(
                item => item && item.kind === ITEM_KINDS.FILE && item.missing
            ).length;
            const resolveImagePath = imageFile => this._storage?.getImagePath?.(imageFile) ?? null;
            const uris = collectBatchFileUris(this._items, resolveImagePath, {maxUris: MAX_BATCH_FILE_URIS});
            if (uris.length === 0)
                return {ok: false, count: 0, skippedCount, reason: 'no-files'};

            if (typeof this._openInNomonFile !== 'function')
                return {ok: false, count: 0, skippedCount, reason: 'file-unavailable'};

            const res = await this._openInNomonFile(uris, cancellable, {
                stageBackToShelf: Boolean(this._synergyFileAutoStageOutput),
            });
            if (res && typeof res === 'object' && res.ok === false)
                return {ok: false, count: 0, skippedCount, reason: res.reason || 'file-unavailable'};
            if (res === false)
                return {ok: false, count: 0, skippedCount, reason: 'file-unavailable'};

            return {ok: true, count: uris.length, skippedCount, reason: ''};
        } catch {
            return {ok: false, count: 0, skippedCount: 0, reason: 'file-unavailable'};
        } finally {
            if (ownsCancellable)
                this._tracker.releaseCancellable(cancellable);
        }
    }

    async copyAll(externalCancellable = null) {
        if (this._disposed)
            return {ok: false, count: 0, skippedCount: 0, reason: 'disposed'};

        const ownsCancellable = !externalCancellable;
        const cancellable = externalCancellable ?? this._tracker.createCancellable();
        try {
            await this._refreshFileStatusWithCancellable(cancellable);
            if (this._disposed || cancellable?.is_cancelled?.())
                return {ok: false, count: 0, skippedCount: 0, reason: 'cancelled'};

            const skippedCount = this._items.filter(item => item && item.missing).length;
            const resolveImagePath = imageFile => this._storage?.getImagePath?.(imageFile) ?? null;
            const plan = buildBatchCopyPlan(this._items, resolveImagePath);
            if (plan.mode === 'empty')
                return {ok: false, count: 0, skippedCount, reason: 'empty'};

            if (plan.mode === 'files') {
                let copiedNative = false;
                if (typeof this._setClipboardFiles === 'function')
                    copiedNative = this._setClipboardFiles(plan.uris) !== false;
                if (copiedNative)
                    return {ok: true, count: plan.uris.length, skippedCount, reason: ''};
                if (typeof this._setClipboardText !== 'function')
                    return {ok: false, count: 0, skippedCount, reason: 'clipboard-unavailable'};
                this._setClipboardText(plan.text);
                return {ok: true, count: plan.uris.length, skippedCount, reason: ''};
            }

            if (typeof this._setClipboardText !== 'function')
                return {ok: false, count: 0, skippedCount, reason: 'clipboard-unavailable'};

            this._setClipboardText(plan.text);
            const count = this._items.filter(item => {
                if (!item || item.missing)
                    return false;
                if (item.kind === ITEM_KINDS.TEXT)
                    return Boolean(item.text);
                if (item.kind === ITEM_KINDS.FILE)
                    return Boolean(item.path || item.uri);
                if (item.kind === ITEM_KINDS.IMAGE)
                    return Boolean(item.imageFile && resolveImagePath(item.imageFile));
                return false;
            }).length;

            return {ok: true, count, skippedCount, reason: ''};
        } catch {
            return {ok: false, count: 0, skippedCount: 0, reason: 'error'};
        } finally {
            if (ownsCancellable)
                this._tracker.releaseCancellable(cancellable);
        }
    }

    async _refreshFileStatusWithCancellable(cancellable) {
        if (this._disposed || !this._storage?.checkFileExistsAsync)
            return true;

        const fileItems = this._items.filter(item => item.kind === ITEM_KINDS.FILE && item.path);
        if (fileItems.length === 0)
            return true;

        const {mapWithConcurrency} = await ensureAsyncHelpers();
        if (this._disposed || cancellable?.is_cancelled?.())
            return false;

        let probes;
        try {
            probes = await mapWithConcurrency(
                fileItems,
                FILE_CHECK_CONCURRENCY,
                async (item, _idx, workerCancellable) => {
                    if (this._disposed || workerCancellable.is_cancelled()) {
                        throw new Gio.IOErrorEnum({
                            code: Gio.IOErrorEnum.CANCELLED,
                            message: 'Refresh cancelled',
                        });
                    }
                    const probe = await this._storage.checkFileExistsAsync(item.path, workerCancellable);
                    return {id: item.id, exists: Boolean(probe?.exists)};
                },
                {cancellable, failFast: true}
            );
        } catch {
            return false;
        }

        if (this._disposed || cancellable?.is_cancelled?.())
            return false;

        const missingIds = new Set();
        for (const probe of probes) {
            if (!probe.exists)
                missingIds.add(probe.id);
        }

        const updated = markMissingFiles(this._items, missingIds);
        if (updated.changed) {
            this._items = updated.items;
            this._persistAsync();
            this._emit();
        }
        return true;
    }
}
