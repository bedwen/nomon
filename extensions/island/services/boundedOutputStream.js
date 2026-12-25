/**
 * extensions/island/services/boundedOutputStream.js
 *
 * Bounded Gio.OutputStream implementing Gio.PollableOutputStream so async
 * splices and writes execute on the GLib main loop and abort immediately
 * once `maxBytes` is exceeded without buffering unbounded memory.
 */

import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

export const BoundedOutputStream = GObject.registerClass({
    Implements: [Gio.PollableOutputStream],
}, class BoundedOutputStream extends Gio.OutputStream {
    _init(maxBytes, cancellable = null) {
        super._init();
        this._maxBytes = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : 0;
        this._cancellable = cancellable;
        this._chunks = [];
        this._totalBytes = 0;
        this._exceeded = false;
    }

    get exceeded() {
        return this._exceeded;
    }

    get totalBytes() {
        return this._totalBytes;
    }

    _appendChunk(buffer, cancellable) {
        if (cancellable?.is_cancelled() || this._cancellable?.is_cancelled()) {
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.CANCELLED,
                message: 'Operation was cancelled',
            });
        }

        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (this._totalBytes + bytes.length > this._maxBytes) {
            this._exceeded = true;
            this._chunks = [];
            this._totalBytes = 0;
            try {
                this._cancellable?.cancel();
            } catch {
                // Already cancelled
            }
            throw new Gio.IOErrorEnum({
                code: Gio.IOErrorEnum.NO_SPACE,
                message: `Payload exceeded maximum size of ${this._maxBytes} bytes`,
            });
        }

        if (bytes.length > 0) {
            this._chunks.push(bytes.slice());
            this._totalBytes += bytes.length;
        }
        return bytes.length;
    }

    vfunc_can_poll() {
        return true;
    }

    vfunc_is_writable() {
        return !this._exceeded;
    }

    vfunc_write_nonblocking(buffer, cancellable) {
        return this._appendChunk(buffer, cancellable);
    }

    vfunc_create_source(cancellable) {
        return Gio.pollable_source_new_full(this, null, cancellable);
    }

    vfunc_write_fn(buffer, cancellable) {
        return this._appendChunk(buffer, cancellable);
    }

    toUint8Array() {
        if (this._exceeded || this._totalBytes === 0)
            return new Uint8Array(0);
        const out = new Uint8Array(this._totalBytes);
        let offset = 0;
        for (const chunk of this._chunks) {
            out.set(chunk, offset);
            offset += chunk.length;
        }
        return out;
    }
});
