/**
 * extensions/shelf/services/shelfDbusService.js
 *
 * Exports `org.nomon.Shelf` at `/org/nomon/Shelf` on the Session D-Bus so
 * Nomon Island (optional) and tests can read and manipulate shelf slots
 * without any cross-extension imports.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {projectShelfDbusState, serializeStateIfChanged} from '../logic/shelfStoreLogic.js';

export const SHELF_DBUS_NAME = 'org.nomon.Shelf';
export const SHELF_DBUS_PATH = '/org/nomon/Shelf';
export const SHELF_DBUS_INTERFACE = 'org.nomon.Shelf';

const DEFAULT_MAX_CONCURRENT_MUTATIONS = 8;
const DEFAULT_MAX_MUTATIONS_PER_WINDOW = 32;
const DEFAULT_RATE_WINDOW_MS = 1000;
export const OPEN_PREFERENCES_COOLDOWN_MS = 1500;

const DBUS_INTERFACE_XML = `
<node>
  <interface name="org.nomon.Shelf">
    <method name="GetState">
      <arg name="stateJson" type="s" direction="out"/>
    </method>
    <method name="AddFileUri">
      <arg name="uri" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="AddText">
      <arg name="text" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="AddImageBase64">
      <arg name="mimeType" type="s" direction="in"/>
      <arg name="base64Data" type="s" direction="in"/>
      <arg name="label" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="AddFromClipboard">
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="RemoveItem">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="TogglePin">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="MoveItem">
      <arg name="id" type="s" direction="in"/>
      <arg name="slotIndex" type="i" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="Clear">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="ActivateItem">
      <arg name="id" type="s" direction="in"/>
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="RefreshFileStatus">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="OpenPreferences">
      <arg name="ok" type="b" direction="out"/>
    </method>
    <method name="SendItemToFile">
      <arg name="id" type="s" direction="in"/>
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="SendAllToFile">
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <method name="CopyAll">
      <arg name="resultJson" type="s" direction="out"/>
    </method>
    <signal name="StateChanged">
      <arg name="stateJson" type="s"/>
    </signal>
  </interface>
</node>
`;

export class ShelfDbusService {
    constructor(tracker, {
        getState,
        onAddFileUri,
        onAddText,
        onAddImageBase64,
        onAddFromClipboard,
        onRemoveItem,
        onTogglePin,
        onMoveItem,
        onClear,
        onActivateItem,
        onRefreshFileStatus,
        onOpenPreferences,
        onSendItemToFile,
        onSendAllToFile,
        onCopyAll,
        exported = null,
        autoExport = true,
        maxConcurrentMutations = DEFAULT_MAX_CONCURRENT_MUTATIONS,
        maxMutationsPerWindow = DEFAULT_MAX_MUTATIONS_PER_WINDOW,
        rateWindowMs = DEFAULT_RATE_WINDOW_MS,
        openPreferencesCooldownMs = OPEN_PREFERENCES_COOLDOWN_MS,
        nowMs = () => GLib.get_monotonic_time() / 1000,
        getLocalUniqueName = () => Gio.DBus.session?.get_unique_name?.() ?? null,
    } = {}) {
        this._tracker = tracker;
        this._getState = getState;
        this._onAddFileUri = onAddFileUri;
        this._onAddText = onAddText;
        this._onAddImageBase64 = onAddImageBase64;
        this._onAddFromClipboard = onAddFromClipboard;
        this._onRemoveItem = onRemoveItem;
        this._onTogglePin = onTogglePin;
        this._onMoveItem = onMoveItem;
        this._onClear = onClear;
        this._onActivateItem = onActivateItem;
        this._onRefreshFileStatus = onRefreshFileStatus;
        this._onOpenPreferences = onOpenPreferences;
        this._onSendItemToFile = onSendItemToFile;
        this._onSendAllToFile = onSendAllToFile;
        this._onCopyAll = onCopyAll;
        this._exported = exported;
        this._ownerId = 0;
        this._lastEmittedJson = null;
        this._maxConcurrentMutations = Number.isInteger(maxConcurrentMutations) && maxConcurrentMutations > 0
            ? maxConcurrentMutations
            : DEFAULT_MAX_CONCURRENT_MUTATIONS;
        this._maxMutationsPerWindow = Number.isInteger(maxMutationsPerWindow) && maxMutationsPerWindow > 0
            ? maxMutationsPerWindow
            : DEFAULT_MAX_MUTATIONS_PER_WINDOW;
        this._rateWindowMs = Number.isFinite(rateWindowMs) && rateWindowMs > 0
            ? rateWindowMs
            : DEFAULT_RATE_WINDOW_MS;
        this._openPreferencesCooldownMs = Number.isFinite(openPreferencesCooldownMs) && openPreferencesCooldownMs >= 0
            ? openPreferencesCooldownMs
            : OPEN_PREFERENCES_COOLDOWN_MS;
        this._nowMs = typeof nowMs === 'function' ? nowMs : () => GLib.get_monotonic_time() / 1000;
        this._getLocalUniqueName = typeof getLocalUniqueName === 'function'
            ? getLocalUniqueName
            : () => Gio.DBus.session?.get_unique_name?.() ?? null;
        this._lastOpenPreferencesAtMs = -Infinity;
        this._inFlightMutations = 0;
        this._mutationTimestamps = [];
        this._impl = this._createDbusImpl();
        this._disposed = false;

        if (!this._exported && autoExport)
            this._export();

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._lastEmittedJson = null;
            this._lastOpenPreferencesAtMs = -Infinity;
            this._inFlightMutations = 0;
            this._mutationTimestamps = [];
            if (this._ownerId) {
                try {
                    Gio.bus_unown_name(this._ownerId);
                } catch {
                    // Already unowned
                }
                this._ownerId = 0;
            }
            if (this._exported) {
                try {
                    this._exported.unexport?.();
                } catch {
                    // Already unexported
                }
                this._exported = null;
            }
            this._getState = null;
            this._onAddFileUri = null;
            this._onAddText = null;
            this._onAddImageBase64 = null;
            this._onAddFromClipboard = null;
            this._onRemoveItem = null;
            this._onTogglePin = null;
            this._onMoveItem = null;
            this._onClear = null;
            this._onActivateItem = null;
            this._onRefreshFileStatus = null;
            this._onOpenPreferences = null;
            this._onSendItemToFile = null;
            this._onSendAllToFile = null;
            this._onCopyAll = null;
        });
    }

    _replyJson(invocation, result) {
        try {
            invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(result ?? {ok: false})]));
        } catch {
            // Invocation already settled
        }
    }

    _replyBool(invocation, value) {
        try {
            invocation.return_value(new GLib.Variant('(b)', [Boolean(value)]));
        } catch {
            // Invocation already settled
        }
    }

    _isLocalShellSender(invocation) {
        if (this._disposed || !invocation || typeof invocation.get_sender !== 'function')
            return false;

        let localUniqueName = null;
        try {
            localUniqueName = this._getLocalUniqueName?.() ?? null;
        } catch {
            return false;
        }

        if (typeof localUniqueName !== 'string' || !localUniqueName)
            return false;

        let sender = null;
        try {
            sender = invocation.get_sender();
        } catch {
            return false;
        }

        return typeof sender === 'string' && sender.length > 0 && sender === localUniqueName;
    }

    _consumeMutationSlot() {
        if (this._disposed)
            return false;
        if (this._inFlightMutations >= this._maxConcurrentMutations)
            return false;

        const now = this._nowMs();
        const cutoff = now - this._rateWindowMs;
        while (this._mutationTimestamps.length > 0 && this._mutationTimestamps[0] <= cutoff)
            this._mutationTimestamps.shift();

        if (this._mutationTimestamps.length >= this._maxMutationsPerWindow)
            return false;

        this._mutationTimestamps.push(now);
        return true;
    }

    _runAsyncMutation(fn, onSuccess, onError, onThrottled) {
        if (!this._consumeMutationSlot()) {
            onThrottled();
            return;
        }
        this._inFlightMutations += 1;
        Promise.resolve()
            .then(fn)
            .then(onSuccess)
            .catch(onError)
            .finally(() => {
                this._inFlightMutations = Math.max(0, this._inFlightMutations - 1);
            });
    }

    _createDbusImpl() {
        return {
            GetState: () => {
                try {
                    const projected = projectShelfDbusState(this._getState?.() ?? {});
                    return JSON.stringify(projected);
                } catch {
                    return '{}';
                }
            },
            AddFileUriAsync: ([uri, slotIndex], invocation) => {
                this._runAsyncMutation(
                    () => this._onAddFileUri?.(uri, slotIndex),
                    res => this._replyJson(invocation, res),
                    () => this._replyJson(invocation, {ok: false, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, reason: 'rate-limited'})
                );
            },
            AddText: (text, slotIndex) => {
                if (!this._consumeMutationSlot())
                    return JSON.stringify({ok: false, reason: 'rate-limited'});
                try {
                    return JSON.stringify(this._onAddText?.(text, slotIndex) ?? {ok: false});
                } catch {
                    return JSON.stringify({ok: false, reason: 'error'});
                }
            },
            AddImageBase64Async: ([mimeType, base64Data, label, slotIndex], invocation) => {
                this._runAsyncMutation(
                    () => this._onAddImageBase64?.(mimeType, base64Data, label, slotIndex),
                    res => this._replyJson(invocation, res),
                    () => this._replyJson(invocation, {ok: false, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, reason: 'rate-limited'})
                );
            },
            AddFromClipboardAsync: ([slotIndex], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyJson(invocation, {ok: false, count: 0, reason: 'unauthorized'});
                    return;
                }
                this._runAsyncMutation(
                    () => this._onAddFromClipboard?.(slotIndex),
                    res => this._replyJson(invocation, res ?? {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'rate-limited'})
                );
            },
            RemoveItem: id => {
                if (!this._consumeMutationSlot())
                    return false;
                try {
                    return Boolean(this._onRemoveItem?.(id));
                } catch {
                    return false;
                }
            },
            TogglePin: id => {
                if (!this._consumeMutationSlot())
                    return false;
                try {
                    return Boolean(this._onTogglePin?.(id));
                } catch {
                    return false;
                }
            },
            MoveItem: (id, slotIndex) => {
                if (!this._consumeMutationSlot())
                    return false;
                try {
                    return Boolean(this._onMoveItem?.(id, slotIndex));
                } catch {
                    return false;
                }
            },
            Clear: () => {
                if (!this._consumeMutationSlot())
                    return false;
                try {
                    return Boolean(this._onClear?.());
                } catch {
                    return false;
                }
            },
            ActivateItemAsync: ([id], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                this._runAsyncMutation(
                    () => this._onActivateItem?.(id),
                    ok => this._replyBool(invocation, ok),
                    () => this._replyBool(invocation, false),
                    () => this._replyBool(invocation, false)
                );
            },
            RefreshFileStatusAsync: (_params, invocation) => {
                this._runAsyncMutation(
                    () => this._onRefreshFileStatus?.(),
                    ok => this._replyBool(invocation, ok),
                    () => this._replyBool(invocation, false),
                    () => this._replyBool(invocation, false)
                );
            },
            OpenPreferencesAsync: (_params, invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyBool(invocation, false);
                    return;
                }
                const now = this._nowMs();
                if (
                    this._openPreferencesCooldownMs > 0 &&
                    (now - this._lastOpenPreferencesAtMs) < this._openPreferencesCooldownMs
                ) {
                    this._replyBool(invocation, false);
                    return;
                }
                if (!this._consumeMutationSlot()) {
                    this._replyBool(invocation, false);
                    return;
                }
                this._lastOpenPreferencesAtMs = now;
                try {
                    this._onOpenPreferences?.();
                    this._replyBool(invocation, true);
                } catch {
                    this._replyBool(invocation, false);
                }
            },
            SendItemToFileAsync: ([id], invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyJson(invocation, {ok: false, count: 0, reason: 'unauthorized'});
                    return;
                }
                this._runAsyncMutation(
                    () => this._onSendItemToFile?.(id),
                    res => this._replyJson(invocation, res ?? {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'rate-limited'})
                );
            },
            SendAllToFileAsync: (_params, invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyJson(invocation, {ok: false, count: 0, reason: 'unauthorized'});
                    return;
                }
                this._runAsyncMutation(
                    () => this._onSendAllToFile?.(),
                    res => this._replyJson(invocation, res ?? {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'rate-limited'})
                );
            },
            CopyAllAsync: (_params, invocation) => {
                if (!this._isLocalShellSender(invocation)) {
                    this._replyJson(invocation, {ok: false, count: 0, reason: 'unauthorized'});
                    return;
                }
                this._runAsyncMutation(
                    () => this._onCopyAll?.(),
                    res => this._replyJson(invocation, res ?? {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'error'}),
                    () => this._replyJson(invocation, {ok: false, count: 0, reason: 'rate-limited'})
                );
            },
        };
    }

    _export() {
        try {
            this._exported = Gio.DBusExportedObject.wrapJSObject(DBUS_INTERFACE_XML, this._impl);
            this._exported.export(Gio.DBus.session, SHELF_DBUS_PATH);

            this._ownerId = Gio.bus_own_name(
                Gio.BusType.SESSION,
                SHELF_DBUS_NAME,
                Gio.BusNameOwnerFlags.REPLACE,
                null,
                null,
                null
            );
        } catch {
            // Session bus unavailable (e.g. isolated unit test)
        }
    }

    emitStateChanged(state) {
        if (this._disposed || !this._exported)
            return false;

        const projected = projectShelfDbusState(state ?? {});
        const {changed, json} = serializeStateIfChanged(this._lastEmittedJson, projected);
        if (!changed)
            return false;

        try {
            this._exported.emit_signal(
                'StateChanged',
                new GLib.Variant('(s)', [json])
            );
            this._lastEmittedJson = json;
            return true;
        } catch {
            return false;
        }
    }
}
