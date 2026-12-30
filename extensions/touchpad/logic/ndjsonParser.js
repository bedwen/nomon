/**
 * Bounded NDJSON chunk framer and strict protocol validator for the helper subprocess.
 * No platform or UI imports allowed.
 */

export const MAX_NDJSON_LINE_BYTES = 4096;

/**
 * Clamp a numeric value to the normalized [0, 1] interval.
 * @param {number} value
 * @returns {number}
 */
function clamp01(value) {
    if (value < 0)
        return 0;
    if (value > 1)
        return 1;
    return value;
}

/**
 * Frames raw byte chunks into newline-delimited UTF-8 lines with a strict byte ceiling.
 */
export class NdjsonChunkFramer {
    /**
     * @param {number} [maxLineBytes=MAX_NDJSON_LINE_BYTES]
     */
    constructor(maxLineBytes = MAX_NDJSON_LINE_BYTES) {
        this._maxLineBytes = Number.isInteger(maxLineBytes) && maxLineBytes > 0
            ? maxLineBytes
            : MAX_NDJSON_LINE_BYTES;
        this._decoder = new TextDecoder('utf-8');
        this._pending = new Uint8Array(this._maxLineBytes);
        this._pendingLen = 0;
    }

    /**
     * Push an arbitrary byte chunk and return any completed lines or overflow notification.
     * @param {Uint8Array|ArrayLike<number>} bytes
     * @returns {{lines: string[], overflow: boolean}}
     */
    push(bytes) {
        if (!bytes || typeof bytes.length !== 'number')
            return {lines: [], overflow: false};

        const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const len = view.length;
        if (len === 0)
            return {lines: [], overflow: false};

        const lines = [];
        let start = 0;

        while (start < len) {
            const nlIndex = view.indexOf(0x0a, start);
            if (nlIndex === -1) {
                const remaining = len - start;
                if (this._pendingLen + remaining > this._maxLineBytes) {
                    this._pendingLen = 0;
                    return {lines: [], overflow: true};
                }
                this._pending.set(view.subarray(start, len), this._pendingLen);
                this._pendingLen += remaining;
                break;
            }

            const segmentLen = nlIndex - start;
            const totalLen = this._pendingLen + segmentLen;
            if (totalLen > this._maxLineBytes) {
                this._pendingLen = 0;
                return {lines: [], overflow: true};
            }

            if (this._pendingLen === 0) {
                let end = nlIndex;
                if (end > start && view[end - 1] === 0x0d)
                    end--;
                lines.push(this._decoder.decode(view.subarray(start, end)));
            } else {
                if (segmentLen > 0) {
                    this._pending.set(view.subarray(start, nlIndex), this._pendingLen);
                    this._pendingLen = totalLen;
                }
                let lineLen = this._pendingLen;
                if (lineLen > 0 && this._pending[lineLen - 1] === 0x0d)
                    lineLen--;
                lines.push(this._decoder.decode(this._pending.subarray(0, lineLen)));
                this._pendingLen = 0;
            }

            start = nlIndex + 1;
        }

        return {lines, overflow: false};
    }

    /**
     * Clear any partially buffered line bytes.
     */
    reset() {
        this._pendingLen = 0;
    }
}

/**
 * Parse and strictly validate one NDJSON message line from the helper process.
 * Returns null if oversized, malformed, or failing schema checks.
 *
 * @param {string} line
 * @returns {object|null}
 */
export function parseHelperMessage(line) {
    if (typeof line !== 'string' || line.length === 0 || line.length > MAX_NDJSON_LINE_BYTES)
        return null;

    let msg;
    try {
        msg = JSON.parse(line);
    } catch (_err) {
        return null;
    }

    if (!msg || typeof msg !== 'object' || Array.isArray(msg))
        return null;

    switch (msg.type) {
    case 'ready': {
        const result = {type: 'ready'};
        if (typeof msg.version === 'number' && Number.isFinite(msg.version))
            result.version = msg.version;
        return result;
    }

    case 'probe': {
        if (typeof msg.foundNodes !== 'number' || !Number.isFinite(msg.foundNodes) || msg.foundNodes < 0)
            return null;
        if (typeof msg.accessible !== 'boolean')
            return null;
        if (msg.deviceName !== null && typeof msg.deviceName !== 'string')
            return null;
        if (typeof msg.reason !== 'string')
            return null;
        if (msg.aspectRatio !== undefined && msg.aspectRatio !== null) {
            if (typeof msg.aspectRatio !== 'number' || !Number.isFinite(msg.aspectRatio) ||
                msg.aspectRatio < 0.5 || msg.aspectRatio > 4.0)
                return null;
        }
        const result = {
            type: 'probe',
            foundNodes: Math.floor(msg.foundNodes),
            accessible: msg.accessible,
            deviceName: msg.deviceName,
            reason: msg.reason,
        };
        if (msg.aspectRatio !== undefined && msg.aspectRatio !== null)
            result.aspectRatio = msg.aspectRatio;
        return result;
    }

    case 'status': {
        if (msg.layer !== 1 && msg.layer !== 2)
            return null;
        if (msg.deviceName !== undefined && msg.deviceName !== null && typeof msg.deviceName !== 'string')
            return null;
        if (msg.reason !== undefined && typeof msg.reason !== 'string')
            return null;
        if (msg.aspectRatio !== undefined && msg.aspectRatio !== null) {
            if (typeof msg.aspectRatio !== 'number' || !Number.isFinite(msg.aspectRatio) ||
                msg.aspectRatio < 0.5 || msg.aspectRatio > 4.0)
                return null;
        }
        const result = {
            type: 'status',
            layer: msg.layer,
        };
        if (msg.deviceName !== undefined)
            result.deviceName = msg.deviceName;
        if (msg.reason !== undefined)
            result.reason = msg.reason;
        if (msg.aspectRatio !== undefined && msg.aspectRatio !== null)
            result.aspectRatio = msg.aspectRatio;
        return result;
    }

    case 'reset':
        return {type: 'reset'};

    case 'error': {
        if (typeof msg.reason !== 'string')
            return null;
        return {
            type: 'error',
            reason: msg.reason,
        };
    }

    case 'frame': {
        if (typeof msg.touching !== 'boolean' ||
            typeof msg.clicked !== 'boolean' ||
            typeof msg.palm !== 'boolean')
            return null;
        if (typeof msg.fingers !== 'number' || !Number.isFinite(msg.fingers))
            return null;
        if (typeof msg.x !== 'number' || !Number.isFinite(msg.x) ||
            typeof msg.y !== 'number' || !Number.isFinite(msg.y) ||
            typeof msg.major !== 'number' || !Number.isFinite(msg.major))
            return null;

        return {
            type: 'frame',
            touching: msg.touching,
            fingers: Math.max(0, Math.floor(msg.fingers)),
            clicked: msg.clicked,
            palm: msg.palm,
            x: clamp01(msg.x),
            y: clamp01(msg.y),
            major: clamp01(msg.major),
        };
    }

    default:
        return null;
    }
}
