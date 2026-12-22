/**
 * logic/artUrlLogic.js
 *
 * Single responsibility: pure, GNOME/Clutter-free MPRIS artwork URL
 * classification, SSRF host/IP validation, CSS url() sanitization,
 * and deterministic local fallback artwork styling.
 */

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const WHITESPACE_RE = /\s/;
const IPV4_PART_DEC_RE = /^(?:0|[1-9][0-9]*)$/;
const IPV4_PART_OCT_RE = /^0[0-7]+$/;
const IPV4_PART_HEX_RE = /^0[xX][0-9a-fA-F]+$/;
const IPV4_NUMERIC_LIKE_RE = /^(?:0[xX][0-9a-fA-F]*|[0-9]+)$/;
const HOSTNAME_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Curated obsidian-harmonious fallback gradients rendered via native GNOME Shell
 * St CSS properties when remote album art is disabled or unavailable.
 */
export const FALLBACK_ART_PALETTES = Object.freeze([
    Object.freeze({
        start: 'rgba(66, 98, 138, 0.56)',
        end: 'rgba(28, 40, 62, 0.72)',
        border: 'rgba(120, 174, 237, 0.24)',
        iconColor: 'rgba(235, 243, 255, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(92, 74, 136, 0.56)',
        end: 'rgba(38, 30, 62, 0.72)',
        border: 'rgba(176, 152, 238, 0.24)',
        iconColor: 'rgba(243, 238, 255, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(52, 110, 108, 0.56)',
        end: 'rgba(22, 48, 52, 0.72)',
        border: 'rgba(116, 206, 198, 0.24)',
        iconColor: 'rgba(232, 250, 248, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(128, 86, 60, 0.54)',
        end: 'rgba(54, 34, 26, 0.72)',
        border: 'rgba(228, 168, 128, 0.24)',
        iconColor: 'rgba(255, 244, 236, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(118, 66, 88, 0.56)',
        end: 'rgba(48, 26, 38, 0.72)',
        border: 'rgba(222, 146, 176, 0.24)',
        iconColor: 'rgba(255, 238, 245, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(66, 108, 82, 0.54)',
        end: 'rgba(26, 48, 36, 0.72)',
        border: 'rgba(136, 206, 162, 0.24)',
        iconColor: 'rgba(236, 250, 240, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(110, 96, 56, 0.54)',
        end: 'rgba(46, 40, 24, 0.72)',
        border: 'rgba(216, 194, 124, 0.24)',
        iconColor: 'rgba(252, 248, 234, 0.90)',
    }),
    Object.freeze({
        start: 'rgba(72, 86, 114, 0.56)',
        end: 'rgba(30, 36, 50, 0.72)',
        border: 'rgba(156, 178, 214, 0.24)',
        iconColor: 'rgba(238, 242, 250, 0.90)',
    }),
]);

function parseIpv4Part(part) {
    if (IPV4_PART_HEX_RE.test(part))
        return Number.parseInt(part.slice(2), 16);
    if (IPV4_PART_OCT_RE.test(part))
        return Number.parseInt(part.slice(1), 8);
    if (IPV4_PART_DEC_RE.test(part))
        return Number.parseInt(part, 10);
    return Number.NaN;
}

/**
 * Parses canonical and non-canonical IPv4 literals (dotted-quad, shorthand 2/3-part,
 * 32-bit decimal, hex, and octal) into a 32-bit unsigned integer.
 * Returns:
 *   - number (0..0xffffffff) if valid IPv4
 *   - -1 if it looks like an IPv4 literal but is malformed / out of range
 *   - null if it is not an IPv4 literal (e.g. a regular domain name)
 */
function parseIpv4Literal(host) {
    const parts = host.split('.');
    if (parts.length === 0 || parts.length > 4)
        return null;

    if (!parts.every(part => part.length > 0 && IPV4_NUMERIC_LIKE_RE.test(part)))
        return null;

    const values = parts.map(parseIpv4Part);
    if (values.some(v => !Number.isFinite(v) || v < 0))
        return -1;

    if (values.length === 1) {
        if (values[0] > 0xffffffff)
            return -1;
        return values[0] >>> 0;
    }

    if (values.length === 2) {
        if (values[0] > 0xff || values[1] > 0xffffff)
            return -1;
        return (((values[0] << 24) >>> 0) | values[1]) >>> 0;
    }

    if (values.length === 3) {
        if (values[0] > 0xff || values[1] > 0xff || values[2] > 0xffff)
            return -1;
        return (((values[0] << 24) >>> 0) | (values[1] << 16) | values[2]) >>> 0;
    }

    if (values.some(v => v > 0xff))
        return -1;
    return (((values[0] << 24) >>> 0) | (values[1] << 16) | (values[2] << 8) | values[3]) >>> 0;
}

function isBlockedIpv4Int(ipv4) {
    const b0 = (ipv4 >>> 24) & 0xff;
    const b1 = (ipv4 >>> 16) & 0xff;

    // 0.0.0.0/8 ("this network")
    if (b0 === 0)
        return true;
    // 10.0.0.0/8 (RFC 1918 private)
    if (b0 === 10)
        return true;
    // 100.64.0.0/10 (RFC 6598 shared / CGNAT)
    if (b0 === 100 && b1 >= 64 && b1 <= 127)
        return true;
    // 127.0.0.0/8 (loopback)
    if (b0 === 127)
        return true;
    // 169.254.0.0/16 (link-local / cloud metadata)
    if (b0 === 169 && b1 === 254)
        return true;
    // 172.16.0.0/12 (RFC 1918 private)
    if (b0 === 172 && b1 >= 16 && b1 <= 31)
        return true;
    // 192.168.0.0/16 (RFC 1918 private)
    if (b0 === 192 && b1 === 168)
        return true;
    // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
    if (b0 >= 224)
        return true;

    return false;
}

/**
 * Parses an IPv6 literal (without surrounding brackets) into 8 16-bit groups,
 * supporting `::` compression and embedded trailing IPv4 addresses.
 * Returns null if malformed or if a zone identifier (%) is present.
 */
function parseIpv6Literal(rawHost) {
    if (!rawHost || rawHost.includes('%'))
        return null;

    const lower = rawHost.toLowerCase();
    const doubleColonParts = lower.split('::');
    if (doubleColonParts.length > 2)
        return null;

    const parseSegmentList = segmentStr => {
        if (!segmentStr)
            return [];

        const rawSegments = segmentStr.split(':');
        const groups = [];
        for (let i = 0; i < rawSegments.length; i++) {
            const seg = rawSegments[i];
            if (!seg)
                return null;

            if (seg.includes('.')) {
                // Embedded IPv4 is only valid as the final segment
                if (i !== rawSegments.length - 1)
                    return null;
                const ipv4 = parseIpv4Literal(seg);
                if (ipv4 === null || ipv4 < 0)
                    return null;
                groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
                continue;
            }

            if (!/^[0-9a-f]{1,4}$/.test(seg))
                return null;
            groups.push(Number.parseInt(seg, 16));
        }
        return groups;
    };

    const head = parseSegmentList(doubleColonParts[0]);
    if (head === null)
        return null;

    if (doubleColonParts.length === 1)
        return head.length === 8 ? head : null;

    const tail = parseSegmentList(doubleColonParts[1]);
    if (tail === null)
        return null;

    const missing = 8 - (head.length + tail.length);
    if (missing < 1)
        return null;

    return [...head, ...new Array(missing).fill(0), ...tail];
}

function isBlockedIpv6Groups(g) {
    const allZero = g.every(v => v === 0);
    // :: (unspecified)
    if (allZero)
        return true;

    // ::1 (loopback)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 &&
        g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1)
        return true;

    // fc00::/7 (unique local addresses)
    if ((g[0] & 0xfe00) === 0xfc00)
        return true;

    // fe80::/10 (link-local)
    if ((g[0] & 0xffc0) === 0xfe80)
        return true;

    // ff00::/8 (multicast)
    if ((g[0] & 0xff00) === 0xff00)
        return true;

    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 &&
        g[4] === 0 && g[5] === 0xffff) {
        const ipv4 = (((g[6] << 16) >>> 0) | g[7]) >>> 0;
        return isBlockedIpv4Int(ipv4);
    }

    // IPv4-compatible IPv6 (::/96, excluding :: and ::1 handled above)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 &&
        g[4] === 0 && g[5] === 0) {
        const ipv4 = (((g[6] << 16) >>> 0) | g[7]) >>> 0;
        return isBlockedIpv4Int(ipv4);
    }

    // NAT64 well-known prefix (64:ff9b::/96)
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 &&
        g[3] === 0 && g[4] === 0 && g[5] === 0) {
        const ipv4 = (((g[6] << 16) >>> 0) | g[7]) >>> 0;
        return isBlockedIpv4Int(ipv4);
    }

    return false;
}

/**
 * Extracts and validates the host from an https:// URL authority.
 * Returns `{host, isIpv6}` or null if the URL is not a valid https:// URL.
 */
function parseHttpsHost(artUrl) {
    if (typeof artUrl !== 'string')
        return null;

    const trimmed = artUrl.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed))
        return null;

    if (trimmed.slice(0, 8).toLowerCase() !== 'https://')
        return null;

    const afterScheme = trimmed.slice(8);
    if (!afterScheme)
        return null;

    let authorityEnd = afterScheme.length;
    for (let i = 0; i < afterScheme.length; i++) {
        const ch = afterScheme[i];
        if (ch === '/' || ch === '?' || ch === '#') {
            authorityEnd = i;
            break;
        }
    }

    const authority = afterScheme.slice(0, authorityEnd);
    // Reject empty authority or embedded userinfo (user:pass@host)
    if (!authority || authority.includes('@'))
        return null;

    let host = '';
    let portStr = '';
    let isIpv6 = false;

    if (authority.startsWith('[')) {
        const closeIdx = authority.indexOf(']');
        if (closeIdx <= 1)
            return null;
        host = authority.slice(1, closeIdx);
        isIpv6 = true;
        const remainder = authority.slice(closeIdx + 1);
        if (remainder) {
            if (!remainder.startsWith(':'))
                return null;
            portStr = remainder.slice(1);
        }
    } else {
        const colonIdx = authority.indexOf(':');
        if (colonIdx !== -1) {
            if (authority.indexOf(':', colonIdx + 1) !== -1)
                return null;
            host = authority.slice(0, colonIdx);
            portStr = authority.slice(colonIdx + 1);
        } else {
            host = authority;
        }
    }

    if (portStr) {
        if (!/^[0-9]{1,5}$/.test(portStr))
            return null;
        const port = Number.parseInt(portStr, 10);
        if (port < 1 || port > 65535)
            return null;
    }

    if (!host)
        return null;

    return {host, isIpv6};
}

/**
 * Returns true if the given host (IPv4, IPv6, or DNS hostname) is blocked as
 * loopback, private LAN, link-local, local mDNS/localhost, or malformed.
 */
export function isBlockedRemoteHost(rawHost, isIpv6 = false) {
    if (typeof rawHost !== 'string' || !rawHost)
        return true;

    if (isIpv6 || rawHost.includes(':')) {
        const groups = parseIpv6Literal(rawHost);
        if (!groups)
            return true;
        return isBlockedIpv6Groups(groups);
    }

    // Normalize case and strip trailing FQDN dot(s)
    const normalized = rawHost.toLowerCase().replace(/\.+$/, '');
    if (!normalized || normalized.length > 253)
        return true;

    // Block localhost, *.localhost, local, *.local
    if (normalized === 'localhost' ||
        normalized.endsWith('.localhost') ||
        normalized === 'local' ||
        normalized.endsWith('.local'))
        return true;

    const ipv4 = parseIpv4Literal(normalized);
    if (ipv4 !== null) {
        if (ipv4 < 0)
            return true;
        return isBlockedIpv4Int(ipv4);
    }

    // Public hostnames must have at least one dot and valid RFC 1123 labels
    const labels = normalized.split('.');
    if (labels.length < 2)
        return true;

    return !labels.every(label => HOSTNAME_LABEL_RE.test(label));
}

/**
 * Returns true strictly when artUrl is a valid, public https:// URL that passes
 * SSRF host/IP validation (blocking cleartext http://, loopback, private LAN,
 * link-local, localhost, and *.local).
 */
export function isSafeRemoteArtUrl(artUrl) {
    const parsed = parseHttpsHost(artUrl);
    if (!parsed)
        return false;

    return !isBlockedRemoteHost(parsed.host, parsed.isIpv6);
}

/**
 * Classifies an MPRIS artUrl into 'file', 'remote', or 'unsupported'.
 * Only valid public https:// URLs classify as 'remote'; cleartext http://
 * and private/loopback/link-local hosts classify as 'unsupported'.
 */
export function classifyArtUrl(artUrl) {
    if (typeof artUrl !== 'string')
        return 'unsupported';

    const trimmed = artUrl.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed))
        return 'unsupported';

    if (trimmed.slice(0, 7).toLowerCase() === 'file://')
        return 'file';

    if (isSafeRemoteArtUrl(trimmed))
        return 'remote';

    return 'unsupported';
}

/**
 * Sanitizes a URI for safe embedding inside CSS `url('...')`.
 * Rejects non-file/non-https URIs and any value containing ASCII control
 * characters; percent-encodes characters that could break out of url('...').
 */
export function sanitizeCssUrl(uri) {
    if (typeof uri !== 'string')
        return '';

    const trimmed = uri.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed))
        return '';

    const lower = trimmed.toLowerCase();
    if (!lower.startsWith('file://') && !lower.startsWith('https://'))
        return '';

    if (lower.startsWith('https://') && !isSafeRemoteArtUrl(trimmed))
        return '';

    return trimmed
        .replace(/\\/g, '%5C')
        .replace(/"/g, '%22')
        .replace(/'/g, '%27')
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29')
        .replace(/;/g, '%3B')
        .replace(/ /g, '%20');
}

function hashStringFnv1a(str) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/**
 * Computes a deterministic, obsidian-harmonious local fallback artwork palette
 * from track title and artist metadata.
 */
export function computeFallbackArtPalette(title = '', artist = '') {
    const normTitle = typeof title === 'string' ? title.trim().toLowerCase() : '';
    const normArtist = typeof artist === 'string' ? artist.trim().toLowerCase() : '';
    const seed = `${normTitle}\0${normArtist}`;
    const index = normTitle || normArtist
        ? hashStringFnv1a(seed) % FALLBACK_ART_PALETTES.length
        : 0;
    const palette = FALLBACK_ART_PALETTES[index];
    const style =
        `background-gradient-direction: vertical; ` +
        `background-gradient-start: ${palette.start}; ` +
        `background-gradient-end: ${palette.end}; ` +
        `border: 1px solid ${palette.border};`;

    return {
        index,
        start: palette.start,
        end: palette.end,
        border: palette.border,
        iconColor: palette.iconColor,
        style,
    };
}

/**
 * Builds the deterministic inline St CSS string for local fallback artwork.
 */
export function buildFallbackArtStyle(title = '', artist = '') {
    return computeFallbackArtPalette(title, artist).style;
}
