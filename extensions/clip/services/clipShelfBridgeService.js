/**
 * extensions/clip/services/clipShelfBridgeService.js
 *
 * Opt-in local session D-Bus bridge from Nomon Clip to Nomon Shelf
 * (`shelf@nomon.local` / `org.nomon.Shelf`).
 * Zero static GNOME Shell (`resource:///`) imports so this module can be
 * directly unit-tested in standalone GJS.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const SHELF_EXTENSION_UUID = 'shelf@nomon.local';
export const SHELF_DBUS_NAME = 'org.nomon.Shelf';
export const SHELF_DBUS_PATH = '/org/nomon/Shelf';
export const SHELF_DBUS_INTERFACE = 'org.nomon.Shelf';

const MAX_FILE_URIS_PER_SEND = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function loadFileBytesAsync(filePath, cancellable = null) {
    return new Promise((resolve, reject) => {
        try {
            const file = Gio.File.new_for_path(filePath);
            file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (src, res) => {
                let stream = null;
                try {
                    stream = src.read_finish(res);
                } catch (err) {
                    reject(err);
                    return;
                }

                const chunks = [];
                let total = 0;

                const finishError = err => {
                    try {
                        stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                    } catch {
                        // Ignore close errors
                    }
                    reject(err);
                };

                const readNext = () => {
                    stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, (s, r) => {
                        let bytes = null;
                        try {
                            bytes = s.read_bytes_finish(r);
                        } catch (err) {
                            finishError(err);
                            return;
                        }
                        if (!bytes || bytes.get_size() === 0) {
                            try {
                                stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                            } catch {
                                // Ignore close errors
                            }
                            const merged = new Uint8Array(total);
                            let offset = 0;
                            for (const chunk of chunks) {
                                merged.set(chunk, offset);
                                offset += chunk.length;
                            }
                            resolve(merged);
                            return;
                        }
                        const data = bytes.get_data();
                        if (data && data.length > 0) {
                            total += data.length;
                            if (total > MAX_IMAGE_BYTES) {
                                finishError(new Error('Image exceeds maximum size for Shelf staging.'));
                                return;
                            }
                            chunks.push(new Uint8Array(data));
                        }
                        readNext();
                    });
                };

                readNext();
            });
        } catch (err) {
            reject(err);
        }
    });
}

function parseShelfReply(reply) {
    try {
        const [raw] = reply?.deepUnpack?.() ?? ['{}'];
        const parsed = JSON.parse(raw || '{}');
        return {
            ok: Boolean(parsed?.ok),
            reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
        };
    } catch {
        return {ok: false, reason: 'invalid-reply'};
    }
}

export class ClipShelfBridgeService {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {import('gi://Gio').Settings|null} settings
     * @param {object} deps
     * @param {(imageFile: string) => (string|null)} deps.resolveImagePath
     * @param {object} deps.bridge Pre-configured DbusCompanionBridge instance.
     * @param {(available: boolean) => void} [deps.onAvailabilityChanged]
     * @param {(path: string, cancellable?: import('gi://Gio').Cancellable|null) => Promise<Uint8Array>} [deps.readFileBytes]
     */
    constructor(tracker, settings, {
        resolveImagePath = null,
        bridge = null,
        onAvailabilityChanged = null,
        readFileBytes = loadFileBytesAsync,
    } = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._resolveImagePath = resolveImagePath;
        this._bridge = bridge;
        this._onAvailabilityChanged = onAvailabilityChanged;
        this._readFileBytes = readFileBytes;
        this._disposed = false;
        this._lastAvailable = false;
        this._settingEnabled = this._readEnabledSetting();

        if (this._settings && typeof this._settings.connect === 'function') {
            this._tracker.connect(this._settings, 'changed::synergy-shelf-bridge', () => {
                this._settingEnabled = this._readEnabledSetting();
                this.notifyAvailabilityChanged();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onAvailabilityChanged = null;
            this._resolveImagePath = null;
            this._bridge = null;
        });

        this._lastAvailable = this.isAvailable();
    }

    _readEnabledSetting() {
        if (!this._settings || typeof this._settings.get_boolean !== 'function')
            return true;
        if (this._settings.settings_schema &&
            typeof this._settings.settings_schema.has_key === 'function' &&
            !this._settings.settings_schema.has_key('synergy-shelf-bridge')) {
            return true;
        }
        try {
            return Boolean(this._settings.get_boolean('synergy-shelf-bridge'));
        } catch {
            return true;
        }
    }

    isEnabledBySetting() {
        return Boolean(this._settingEnabled);
    }

    isAvailable() {
        return Boolean(!this._disposed && this._settingEnabled && this._bridge?.available);
    }

    notifyAvailabilityChanged() {
        if (this._disposed)
            return;
        const next = this.isAvailable();
        if (next === this._lastAvailable)
            return;
        this._lastAvailable = next;
        this._onAvailabilityChanged?.(next);
    }

    async sendItem(item, cancellable = null) {
        if (this._disposed)
            return {ok: false, reason: 'disposed'};
        if (!this._settingEnabled)
            return {ok: false, reason: 'disabled'};
        if (!this._bridge?.available)
            return {ok: false, reason: 'shelf-unavailable'};
        if (!item || typeof item !== 'object')
            return {ok: false, reason: 'invalid-item'};

        const kind = item.kind ?? 'text';
        if (kind === 'files') {
            const uris = Array.isArray(item.uris)
                ? item.uris.filter(u => typeof u === 'string' && u.trim()).slice(0, MAX_FILE_URIS_PER_SEND)
                : [];
            if (uris.length === 0)
                return {ok: false, reason: 'no-files'};
            let staged = 0;
            let lastReason = '';
            for (const uri of uris) {
                try {
                    const reply = await this._bridge.call('AddFileUri', {
                        parameters: new GLib.Variant('(si)', [uri, -1]),
                        replyType: '(s)',
                        timeoutMs: 3000,
                        cancellable,
                    });
                    const res = parseShelfReply(reply);
                    if (res.ok)
                        staged += 1;
                    else
                        lastReason = res.reason || 'failed';
                } catch {
                    lastReason = 'shelf-unavailable';
                }
            }
            return staged > 0
                ? {ok: true, count: staged, reason: ''}
                : {ok: false, count: 0, reason: lastReason || 'failed'};
        }

        if (kind === 'image') {
            const imagePath = item.imageFile ? this._resolveImagePath?.(item.imageFile) : null;
            if (!imagePath)
                return {ok: false, reason: 'image-missing'};
            try {
                const bytes = await this._readFileBytes(imagePath, cancellable);
                if (!bytes || bytes.length === 0)
                    return {ok: false, reason: 'empty-image'};
                const base64Data = GLib.base64_encode(bytes);
                const mimeType = typeof item.mimeType === 'string' && item.mimeType
                    ? item.mimeType
                    : (imagePath.toLowerCase().endsWith('.jpg') || imagePath.toLowerCase().endsWith('.jpeg')
                        ? 'image/jpeg'
                        : 'image/png');
                const label = typeof item.preview === 'string' ? item.preview : 'Clipboard Image';
                const reply = await this._bridge.call('AddImageBase64', {
                    parameters: new GLib.Variant('(sssi)', [mimeType, base64Data, label, -1]),
                    replyType: '(s)',
                    timeoutMs: 4000,
                    cancellable,
                });
                const res = parseShelfReply(reply);
                return {...res, count: res.ok ? 1 : 0};
            } catch {
                return {ok: false, count: 0, reason: 'image-read-failed'};
            }
        }

        const text = typeof item.text === 'string'
            ? item.text
            : (typeof item.colorValue === 'string' ? item.colorValue : '');
        if (!text.trim())
            return {ok: false, count: 0, reason: 'empty-text'};

        try {
            const reply = await this._bridge.call('AddText', {
                parameters: new GLib.Variant('(si)', [text, -1]),
                replyType: '(s)',
                timeoutMs: 2500,
                cancellable,
            });
            const res = parseShelfReply(reply);
            return {...res, count: res.ok ? 1 : 0};
        } catch {
            return {ok: false, count: 0, reason: 'shelf-unavailable'};
        }
    }
}
