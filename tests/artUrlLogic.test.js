/**
 * tests/artUrlLogic.test.js
 *
 * Comprehensive unit and contract tests for:
 * - Offline-by-default MPRIS album art handling (fetch-remote-art default false)
 * - HTTPS-only enforcement (blocking cleartext http://)
 * - SSRF / loopback / private LAN / link-local / mDNS host & IP rejection
 * - Hardened sanitizeCssUrl() CSS url('...') injection prevention
 * - Deterministic local fallback artwork palette styling
 * - Schema, prefs.js, extension.js, docs/index.html, and scripts/check.sh contracts
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertEqual,
    describe,
    sleep,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    FALLBACK_ART_PALETTES,
    buildFallbackArtStyle,
    classifyArtUrl,
    computeFallbackArtPalette,
    hasValidRasterMagicBytes,
    isBlockedRemoteHost,
    isLocalFileArtUrl,
    isSafeRemoteArtUrl,
    resolveRedirectUrl,
    sanitizeCssUrl,
} from '../extensions/island/logic/artUrlLogic.js';
import {ArtLoader} from '../extensions/island/services/artLoader.js';

function createMemoryRemoteFile(bytes, onFactoryOrRead = null) {
    return {
        read_async(_priority, cancellable, callback) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                onFactoryOrRead?.();
                callback(this, {cancellable});
                return GLib.SOURCE_REMOVE;
            });
        },
        read_finish(res) {
            if (res.cancellable?.is_cancelled())
                throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
            return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytes));
        },
    };
}

describe('logic/artUrlLogic.js - Offline-Default, SSRF Hardening & CSS Sanitization', () => {
    test('allows file:// URLs and public https:// URLs while blocking cleartext http://', () => {
        assertEqual(classifyArtUrl('file:///home/user/Music/cover.jpg'), 'file');
        assertEqual(classifyArtUrl('FILE:///tmp/cover.png'), 'file');

        assertEqual(classifyArtUrl('https://cdn.example.com/art/cover.jpg'), 'remote');
        assertEqual(classifyArtUrl('https://i.scdn.co/image/ab67616d0000b273'), 'remote');
        assertEqual(classifyArtUrl('https://cdn.example.com:8443/cover.png?size=large'), 'remote');
        assertEqual(classifyArtUrl('https://93.184.216.34/cover.png'), 'remote');
        assertEqual(classifyArtUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/cover.png'), 'remote');

        // Cleartext HTTP is always blocked
        assertEqual(classifyArtUrl('http://cdn.example.com/cover.jpg'), 'unsupported');
        assertEqual(isSafeRemoteArtUrl('http://cdn.example.com/cover.jpg'), false);
        assertEqual(isSafeRemoteArtUrl('HTTP://93.184.216.34/cover.jpg'), false);
    });

    test('rejects SSRF loopback, private LAN, link-local, non-canonical IPv4, IPv6, and local hostnames', () => {
        const blockedUrls = [
            // Loopback & localhost
            'https://localhost/cover.png',
            'https://LOCALHOST./cover.png',
            'https://sub.localhost/cover.png',
            'https://127.0.0.1/cover.png',
            'https://127.255.255.254:8443/cover.png',
            'https://127.1/cover.png',
            'https://2130706433/cover.png', // 127.0.0.1 decimal
            'https://0x7f000001/cover.png', // 127.0.0.1 hex
            'https://0x7f.0.0.1/cover.png', // mixed hex
            'https://0177.0.0.1/cover.png', // octal loopback
            'https://0177.0000.0000.0001/cover.png',

            // Private RFC 1918 & link-local & 0.0.0.0/8
            'https://10.0.0.1/cover.png',
            'https://10.255.255.255/cover.png',
            'https://167772161/cover.png', // 10.0.0.1 decimal
            'https://172.16.0.1/cover.png',
            'https://172.31.255.254/cover.png',
            'https://192.168.0.1/cover.png',
            'https://192.168.1.100:443/cover.png',
            'https://169.254.169.254/latest/meta-data/',
            'https://2852039166/latest/meta-data/', // 169.254.169.254 decimal
            'https://0.0.0.0/cover.png',
            'https://0.1.2.3/cover.png',
            'https://0/cover.png',

            // Local mDNS / single-label hosts
            'https://printer.local/cover.png',
            'https://my-nas.local./cover.png',
            'https://intranet/cover.png',

            // IPv6 loopback, unspecified, ULA, link-local, scoped, IPv4-mapped
            'https://[::1]/cover.png',
            'https://[0:0:0:0:0:0:0:1]/cover.png',
            'https://[::]/cover.png',
            'https://[fc00::1]/cover.png',
            'https://[fd12:3456:789a::1]/cover.png',
            'https://[fe80::1]/cover.png',
            'https://[febf::1]/cover.png',
            'https://[fe80::1%25eth0]/cover.png',
            'https://[::ffff:127.0.0.1]/cover.png',
            'https://[::ffff:7f00:1]/cover.png',
            'https://[0:0:0:0:0:ffff:10.0.0.1]/cover.png',
            'https://[::ffff:192.168.1.1]/cover.png',
            'https://[::ffff:169.254.169.254]/cover.png',
            'https://[::ffff:a9fe:a9fe]/cover.png',
            'https://[::127.0.0.1]/cover.png',

            // Userinfo / malformed authority tricks
            'https://cdn.example.com@127.0.0.1/cover.png',
            'https://user:pass@cdn.example.com/cover.png',
            'https://999.0.0.1/cover.png',
            'https://08.0.0.1/cover.png',
            'https://cdn.example.com:99999/cover.png',
            'https://cdn.example.com:0/cover.png',
            'https:///cover.png',
        ];

        for (const url of blockedUrls) {
            assertEqual(isSafeRemoteArtUrl(url), false, `Expected SSRF/unsafe URL to be blocked: ${url}`);
            assertEqual(classifyArtUrl(url), 'unsupported', `Expected classifyArtUrl to reject: ${url}`);
        }

        // Public boundary IPs right outside RFC 1918 / link-local remain allowed
        assertEqual(isBlockedRemoteHost('172.15.255.255'), false);
        assertEqual(isBlockedRemoteHost('172.32.0.1'), false);
        assertEqual(isBlockedRemoteHost('192.167.1.1'), false);
        assertEqual(isBlockedRemoteHost('192.169.1.1'), false);
        assertEqual(isBlockedRemoteHost('8.8.8.8'), false);
        assertEqual(isBlockedRemoteHost('2606:4700:4700::1111', true), false);
    });

    test('sanitizeCssUrl() blocks/escapes quotes, parens, backslashes, semicolons, control chars, and unsafe schemes', () => {
        assertEqual(
            sanitizeCssUrl("file:///tmp/o'reilly(1)\\\"test;x.png"),
            'file:///tmp/o%27reilly%281%29%5C%22test%3Bx.png'
        );

        const injection = sanitizeCssUrl("file:///tmp/a'); background: url('evil'); --x:(\"\\");
        assert(injection.startsWith('file:///tmp/a'), 'Valid file:// prefix should be retained');
        assert(!/[\\"'();]/.test(injection), 'Sanitized CSS URL must not contain raw breakout characters');

        // Reject newlines, tabs, NUL, and other ASCII control characters
        assertEqual(sanitizeCssUrl('file:///tmp/bad\nline.png'), '');
        assertEqual(sanitizeCssUrl('file:///tmp/bad\rline.png'), '');
        assertEqual(sanitizeCssUrl('file:///tmp/bad\tline.png'), '');
        assertEqual(sanitizeCssUrl('file:///tmp/bad\x00line.png'), '');
        assertEqual(sanitizeCssUrl('file:///tmp/bad\x1fline.png'), '');
        assertEqual(sanitizeCssUrl('file:///tmp/bad\x7fline.png'), '');

        // Reject unsafe or non-file/https schemes and SSRF https hosts
        assertEqual(sanitizeCssUrl('http://example.com/cover.png'), '');
        assertEqual(sanitizeCssUrl('https://127.0.0.1/cover.png'), '');
        assertEqual(sanitizeCssUrl('javascript:alert(1)'), '');
        assertEqual(sanitizeCssUrl('data:image/png;base64,AAAA'), '');
        assertEqual(sanitizeCssUrl('not-a-uri'), '');
        assertEqual(sanitizeCssUrl(''), '');
        assertEqual(sanitizeCssUrl(null), '');
    });

    test('deterministic local fallback styling produces stable, valid St CSS for track metadata', () => {
        const p1 = computeFallbackArtPalette('Still Water', 'Ambient Tapes');
        const p2 = computeFallbackArtPalette('  still water ', 'AMBIENT TAPES');
        assertEqual(p1.index, p2.index, 'Fallback palette should be deterministic and case/whitespace-insensitive');
        assertEqual(p1.style, p2.style);
        assert(p1.index >= 0 && p1.index < FALLBACK_ART_PALETTES.length, 'Palette index should be in range');
        assert(p1.style.includes('background-gradient-direction: vertical;'), 'Style should use St vertical gradient');
        assert(p1.style.includes('background-gradient-start: rgba('), 'Style should include gradient start');
        assert(p1.style.includes('background-gradient-end: rgba('), 'Style should include gradient end');
        assert(p1.style.includes('border: 1px solid rgba('), 'Style should include subtle border');

        // Empty metadata falls back deterministically to palette 0
        const emptyPalette = computeFallbackArtPalette('', '');
        assertEqual(emptyPalette.index, 0);
        assertEqual(buildFallbackArtStyle('', ''), emptyPalette.style);

        // Adversarial track metadata cannot inject CSS into fallback style
        const hostile = buildFallbackArtStyle("'); background: red; /*", "*/ url('evil')");
        assert(!hostile.includes('red') && !hostile.includes('evil') && !hostile.includes('url('),
            'Fallback style must come exclusively from the static palette');

        // Different tracks spread across multiple palettes
        const distinctIndices = new Set([
            computeFallbackArtPalette('Track Alpha', 'Artist One').index,
            computeFallbackArtPalette('Midnight City', 'M83').index,
            computeFallbackArtPalette('Symphony No. 5', 'Beethoven').index,
            computeFallbackArtPalette('Clair de Lune', 'Debussy').index,
            computeFallbackArtPalette('Time', 'Hans Zimmer').index,
            computeFallbackArtPalette('Nuvole Bianche', 'Ludovico Einaudi').index,
        ]);
        assert(distinctIndices.size >= 3, 'Fallback palettes should distribute across distinct tints');
    });

    test('ArtLoader blocks remote URLs when fetch-remote-art is false, blocks SSRF/http when true, and supports live toggle', async () => {
        const tracker = new ResourceTracker();
        const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
        let factoryCalls = 0;

        const loader = new ArtLoader(tracker, {
            fileFactory: () => {
                factoryCalls += 1;
                return createMemoryRemoteFile(payload);
            },
        });

        // Default OFF: remote HTTPS blocked, file:// allowed
        assertEqual(loader.allowRemote, false);
        assertEqual(await loader.resolve('file:///tmp/local-cover.png'), 'file:///tmp/local-cover.png');
        assertEqual(await loader.resolve('https://cdn.example.com/public.png'), null);
        assertEqual(await loader.resolve('http://cdn.example.com/public.png'), null);
        assertEqual(factoryCalls, 0);

        // Opt IN: cleartext HTTP and SSRF hosts remain blocked without touching fileFactory
        loader.setAllowRemote(true);
        assertEqual(loader.allowRemote, true);
        assertEqual(await loader.resolve('http://cdn.example.com/public.png'), null);
        assertEqual(await loader.resolve('https://127.0.0.1/secret.png'), null);
        assertEqual(await loader.resolve('https://localhost/secret.png'), null);
        assertEqual(await loader.resolve('https://192.168.1.1/secret.png'), null);
        assertEqual(await loader.resolve('https://169.254.169.254/latest/meta-data/'), null);
        assertEqual(await loader.resolve('https://[::1]/secret.png'), null);
        assertEqual(await loader.resolve('https://[::ffff:127.0.0.1]/secret.png'), null);
        assertEqual(await loader.resolve('https://printer.local/secret.png'), null);
        assertEqual(factoryCalls, 0);

        // Valid public HTTPS URL succeeds when opted in
        const uri = await loader.resolve('https://cdn.example.com/public.png');
        assert(uri !== null && uri.startsWith('file://'), 'Public HTTPS art should resolve when opted in');
        assertEqual(factoryCalls, 1);

        // Opting back OUT blocks subsequent remote fetches immediately
        loader.setAllowRemote(false);
        assertEqual(await loader.resolve('https://cdn.example.com/public.png'), null);
        assertEqual(factoryCalls, 1);

        tracker.dispose();
    });

    test('schema, prefs.js, extension.js, docs/index.html, and scripts/check.sh satisfy offline-by-default contracts', async () => {
        const [schemaSrc, prefsSrc, extSrc, mediaSrc, docsSrc, checkSh] = await Promise.all([
            readTextFile('extensions/island/schemas/org.gnome.shell.extensions.nomon-island.gschema.xml'),
            readTextFile('tools/manager/ui/settings/islandSettingsPage.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('docs/index.html'),
            readTextFile('scripts/check.sh'),
        ]);

        assert(
            /<key name="fetch-remote-art" type="b">[\s\S]*?<default>false<\/default>/.test(schemaSrc),
            'fetch-remote-art must default to false in nomon-island gschema.xml'
        );
        assert(prefsSrc.includes("'fetch-remote-art'"), 'islandSettingsPage.js must expose fetch-remote-art toggle');
        assert(prefsSrc.includes('offline'), 'islandSettingsPage.js must disclose offline-by-default behavior');
        assert(extSrc.includes("'fetch-remote-art'"), 'extension.js must watch fetch-remote-art');
        assert(extSrc.includes('artLoader.setAllowRemote('), 'extension.js must update ArtLoader live on setting change');
        assert(extSrc.includes('mediaCardView.setAllowRemoteArt('), 'extension.js must update MediaCardView live on setting change');
        assert(mediaSrc.includes('computeFallbackArtPalette('), 'MediaCardView must render deterministic fallback palette');
        assert(docsSrc.includes('Offline by default'), 'docs/index.html must transparently state offline-by-default');
        assert(docsSrc.includes('disabled by default'), 'docs/index.html must note remote album art is disabled by default');
        assert(checkSh.includes('gi://Soup') && checkSh.includes('Gio\\.NetworkMonitor') && checkSh.includes('Gio\\.SocketClient'),
            'scripts/check.sh must enforce the static offline guard');
        assert(checkSh.includes('extensions/island/services/artLoader.js') && checkSh.includes('fetch-remote-art'),
            'scripts/check.sh must document the opt-in artLoader exception');
        const artLoaderSrc = await readTextFile('extensions/island/services/artLoader.js');
        assert(artLoaderSrc.includes("import('gi://Soup?version=3.0')"),
            'artLoader.js must use plain import(\'gi://Soup?version=3.0\') without obfuscated specifiers');
        assert(!mediaSrc.includes("if (kind === 'file')"),
            'MediaCardView must route file:// art through ArtLoader instead of bypassing directly to _applyLocalArtUri()');
    });

    test('restricts file:// URLs to local authorities and blocks expanded IPv4/IPv6 SSRF ranges', () => {
        // Local file:// authorities allowed
        assertEqual(isLocalFileArtUrl('file:///home/user/cover.png'), true);
        assertEqual(isLocalFileArtUrl('FILE:///tmp/cover.jpg'), true);
        assertEqual(isLocalFileArtUrl('file://localhost/home/user/cover.png'), true);
        assertEqual(isLocalFileArtUrl('FILE://LOCALHOST/tmp/cover.webp'), true);
        assertEqual(classifyArtUrl('file://localhost/home/user/cover.png'), 'file');

        // Remote / non-local file:// authorities rejected
        const badFileUris = [
            'file://attacker/share/cover.png',
            'file://127.0.0.1/tmp/cover.png',
            'file://[::1]/tmp/cover.png',
            'file://evil.example.com/share.png',
            'file://',
        ];
        for (const uri of badFileUris) {
            assertEqual(isLocalFileArtUrl(uri), false, `Expected non-local file URI to be rejected: ${uri}`);
            assertEqual(classifyArtUrl(uri), 'unsupported', `Expected classifyArtUrl to reject: ${uri}`);
            assertEqual(sanitizeCssUrl(uri), '', `Expected sanitizeCssUrl to reject: ${uri}`);
        }

        // Expanded IPv4 and IPv6 special/private/tunnel ranges
        const expandedBlocked = [
            'https://198.18.0.1/cover.png',
            'https://198.19.255.254/cover.png',
            'https://[2002:7f00:1::1]/cover.png',
            'https://[2001::1]/cover.png',
            'https://[fec0::1]/cover.png',
            'https://[::ffff:0:127.0.0.1]/cover.png',
            'https://[::ffff:0:93.184.216.34]/cover.png',
            'https://[64:ff9b:1::1]/cover.png',
            'https://[64:ff9b:1:2::3]/cover.png',
        ];
        for (const url of expandedBlocked) {
            assertEqual(isSafeRemoteArtUrl(url), false, `Expected expanded CIDR URL to be blocked: ${url}`);
            assertEqual(classifyArtUrl(url), 'unsupported', `Expected classifyArtUrl to reject: ${url}`);
        }

        // Adjacent public boundaries remain allowed
        assertEqual(isBlockedRemoteHost('198.17.255.255'), false);
        assertEqual(isBlockedRemoteHost('198.20.0.1'), false);
        assertEqual(isBlockedRemoteHost('2001:4860:4860::8888', true), false);
    });

    test('hasValidRasterMagicBytes() accepts PNG, JPEG, WebP, GIF and rejects SVG, HTML, text, and truncated buffers', () => {
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
        const gif87 = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00]);
        const gif89 = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
        const webp = new Uint8Array([
            0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00,
            0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
        ]);

        assertEqual(hasValidRasterMagicBytes(png), true);
        assertEqual(hasValidRasterMagicBytes(jpeg), true);
        assertEqual(hasValidRasterMagicBytes(gif87), true);
        assertEqual(hasValidRasterMagicBytes(gif89), true);
        assertEqual(hasValidRasterMagicBytes(webp), true);

        const encoder = new TextEncoder();
        assertEqual(hasValidRasterMagicBytes(encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), false);
        assertEqual(hasValidRasterMagicBytes(encoder.encode('<!DOCTYPE html><html></html>')), false);
        assertEqual(hasValidRasterMagicBytes(encoder.encode('plain text payload')), false);
        assertEqual(hasValidRasterMagicBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false);
        assertEqual(hasValidRasterMagicBytes(new Uint8Array(0)), false);
        assertEqual(hasValidRasterMagicBytes(null), false);
    });

    test('resolveRedirectUrl() allows safe https:// relative/absolute targets and blocks http:// or SSRF redirects', () => {
        const base = 'https://cdn.example.com/art/album/cover.png';
        assertEqual(
            resolveRedirectUrl(base, 'https://img.example.org/final.jpg'),
            'https://img.example.org/final.jpg'
        );
        assertEqual(
            resolveRedirectUrl(base, '/v2/cover.webp'),
            'https://cdn.example.com/v2/cover.webp'
        );
        assertEqual(
            resolveRedirectUrl(base, 'thumb.png'),
            'https://cdn.example.com/art/album/thumb.png'
        );
        assertEqual(
            resolveRedirectUrl(base, '//media.example.net/cover.png'),
            'https://media.example.net/cover.png'
        );

        // Downgrades, non-https schemes, and internal IPs are rejected
        assertEqual(resolveRedirectUrl(base, 'http://cdn.example.com/cover.png'), null);
        assertEqual(resolveRedirectUrl(base, 'https://127.0.0.1/secret.png'), null);
        assertEqual(resolveRedirectUrl(base, 'https://169.254.169.254/latest/meta-data/'), null);
        assertEqual(resolveRedirectUrl(base, 'https://[::1]/secret.png'), null);
        assertEqual(resolveRedirectUrl(base, 'file:///etc/passwd'), null);
        assertEqual(resolveRedirectUrl(base, '//192.168.1.1/cover.png'), null);
    });

    test('ArtLoader validates local file:// regular files, rejects special/directory/oversized/non-raster files', async () => {
        const tracker = new ResourceTracker();
        const tmpRoot = GLib.build_filenamev([
            GLib.get_tmp_dir(),
            `nomon-art-local-test-${GLib.get_monotonic_time()}`,
        ]);
        GLib.mkdir_with_parents(tmpRoot, 0o700);

        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const textBytes = new TextEncoder().encode('<svg>not-raster</svg>');
        const oversizedPng = new Uint8Array(2048);
        oversizedPng.set(pngBytes, 0);

        const validPath = GLib.build_filenamev([tmpRoot, 'valid.png']);
        const svgPath = GLib.build_filenamev([tmpRoot, 'vector.svg']);
        const bigPath = GLib.build_filenamev([tmpRoot, 'big.png']);
        const emptyPath = GLib.build_filenamev([tmpRoot, 'empty.png']);

        GLib.file_set_contents(validPath, pngBytes);
        GLib.file_set_contents(svgPath, textBytes);
        GLib.file_set_contents(bigPath, oversizedPng);
        GLib.file_set_contents(emptyPath, new Uint8Array(0));

        const loader = new ArtLoader(tracker, {
            maxBytes: 1024,
            cacheDir: GLib.build_filenamev([tmpRoot, 'cache']),
        });

        const validUri = Gio.File.new_for_path(validPath).get_uri();
        const svgUri = Gio.File.new_for_path(svgPath).get_uri();
        const bigUri = Gio.File.new_for_path(bigPath).get_uri();
        const emptyUri = Gio.File.new_for_path(emptyPath).get_uri();
        const dirUri = Gio.File.new_for_path(tmpRoot).get_uri();

        assertEqual(await loader.resolve(validUri), validUri);
        assertEqual(await loader.resolve(svgUri), null, 'Non-raster local file must be rejected');
        assertEqual(await loader.resolve(bigUri), null, 'Oversized local file must be rejected');
        assertEqual(await loader.resolve(emptyUri), null, 'Empty local file must be rejected');
        assertEqual(await loader.resolve(dirUri), null, 'Directory URI must be rejected');
        assertEqual(await loader.resolve('file:///dev/zero'), null, 'Special device /dev/zero must be rejected');
        assertEqual(await loader.resolve('file:///nonexistent-nomon-art-file.png'), null);
        assertEqual(await loader.resolve('file://attacker/share/cover.png'), null);

        tracker.dispose();
        for (const p of [validPath, svgPath, bigPath, emptyPath])
            GLib.unlink(p);
        GLib.rmdir(tmpRoot);
    });

    test('ArtLoader blocks DNS rebinding to private IPs, blocks unsafe redirects, validates magic bytes, and uses 0700 cache dir with stale cleanup', async () => {
        const tracker = new ResourceTracker();
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

        const cacheDir = GLib.build_filenamev([
            GLib.get_tmp_dir(),
            `nomon-art-cache-test-${GLib.get_monotonic_time()}`,
        ]);
        GLib.mkdir_with_parents(cacheDir, 0o755);
        const stalePath = GLib.build_filenamev([cacheDir, 'nomon-island-art-1-1.img']);
        GLib.file_set_contents(stalePath, pngBytes);

        const dnsMap = new Map([
            ['rebind.example.com', ['93.184.216.34', '127.0.0.1']],
            ['internal.example.com', ['10.0.0.5']],
            ['cdn.example.com', ['93.184.216.34']],
            ['media.example.org', ['93.184.216.35']],
        ]);

        const mockResolver = {
            lookup_by_name_async(host, _cancellable, cb) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    cb(this, {host});
                    return GLib.SOURCE_REMOVE;
                });
            },
            lookup_by_name_finish(res) {
                const ips = dnsMap.get(res.host);
                if (!ips)
                    throw new Error(`NXDOMAIN: ${res.host}`);
                return ips.map(ip => ({to_string: () => ip}));
            },
        };

        const requestedUrls = [];
        const mockTransport = async url => {
            requestedUrls.push(url);
            if (url === 'https://cdn.example.com/redir-internal') {
                return {status: 302, location: 'https://169.254.169.254/latest/meta-data/'};
            }
            if (url === 'https://cdn.example.com/redir-http') {
                return {status: 301, location: 'http://cdn.example.com/cover.png'};
            }
            if (url === 'https://cdn.example.com/redir-dns-private') {
                return {status: 307, location: 'https://internal.example.com/cover.png'};
            }
            if (url === 'https://cdn.example.com/redir-ok') {
                return {status: 302, location: 'https://media.example.org/final.png'};
            }
            if (url === 'https://cdn.example.com/svg') {
                return {status: 200, stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(svgBytes))};
            }
            if (url === 'https://media.example.org/final.png') {
                return {status: 200, stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(pngBytes))};
            }
            return {status: 404};
        };

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            cacheDir,
            resolver: mockResolver,
            httpTransport: mockTransport,
        });

        // Allow async startup stale cleanup to finish
        await sleep(50);
        assertEqual(GLib.file_test(stalePath, GLib.FileTest.EXISTS), false,
            'Stale nomon-island-art-*.img from previous session should be cleaned asynchronously');

        // DNS returning any private/loopback IP must block before opening HTTP transport
        assertEqual(await loader.resolve('https://rebind.example.com/cover.png'), null);
        assertEqual(await loader.resolve('https://internal.example.com/cover.png'), null);
        assertEqual(requestedUrls.length, 0, 'HTTP transport must not be called when DNS resolves to blocked IP');

        // Unsafe redirects (to internal IP, cleartext http://, or domain resolving to private IP) blocked
        assertEqual(await loader.resolve('https://cdn.example.com/redir-internal'), null);
        assertEqual(await loader.resolve('https://cdn.example.com/redir-http'), null);
        assertEqual(await loader.resolve('https://cdn.example.com/redir-dns-private'), null);

        // Non-raster SVG response rejected without writing to cache
        assertEqual(await loader.resolve('https://cdn.example.com/svg'), null);

        // Safe redirect to public host with valid PNG succeeds and enforces 0700 cacheDir
        const resolvedUri = await loader.resolve('https://cdn.example.com/redir-ok');
        assert(resolvedUri !== null && resolvedUri.startsWith('file://'),
            'Validated public HTTPS redirect returning valid PNG should succeed');

        const cacheDirFile = Gio.File.new_for_path(cacheDir);
        const dirInfo = cacheDirFile.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
        assertEqual(dirInfo.get_attribute_uint32('unix::mode') & 0o777, 0o700,
            'Remote artwork cache directory must enforce 0700 permissions');

        const downloadedPath = Gio.File.new_for_uri(resolvedUri).get_path();
        assert(GLib.file_test(downloadedPath, GLib.FileTest.EXISTS), 'Downloaded PNG should exist in cacheDir');

        tracker.dispose();
        await sleep(40);
        assertEqual(GLib.file_test(downloadedPath, GLib.FileTest.EXISTS), false);
        GLib.rmdir(cacheDir);
    });

    test('ArtLoader aborts 2-stage DNS rebinding via Soup network-event peer IP verification and sets Connection: close', async () => {
        const tracker = new ResourceTracker();
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        const cacheDir = GLib.build_filenamev([
            GLib.get_tmp_dir(),
            `nomon-art-rebind-test-${GLib.get_monotonic_time()}`,
        ]);
        GLib.mkdir_with_parents(cacheDir, 0o700);

        const mockResolver = {
            lookup_by_name_async(host, _cancellable, cb) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    cb(this, {host});
                    return GLib.SOURCE_REMOVE;
                });
            },
            lookup_by_name_finish() {
                return [{to_string: () => '93.184.216.34'}];
            },
        };

        let nextScenario = null;
        const observedHeaders = [];
        const observedCancelled = [];

        const makePeerConn = (ip, wrappedTls = false) => {
            const addr = {
                get_address: () => ({to_string: () => ip}),
            };
            if (wrappedTls) {
                return {
                    get_base_io_stream: () => ({
                        get_remote_address: () => addr,
                    }),
                };
            }
            return {
                get_remote_address: () => addr,
            };
        };

        const mockSoup = {
            MessageFlags: {NO_REDIRECT: 1},
            Session: class MockSoupSession {
                constructor() {}
                abort() {}
                send_async(msg, _priority, cancellable, callback) {
                    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        const scenario = nextScenario;
                        if (scenario?.event !== undefined)
                            msg._emitNetworkEvent(scenario.event, scenario.conn);
                        observedCancelled.push(Boolean(cancellable?.is_cancelled()));
                        callback(this, {msg, cancellable});
                        return GLib.SOURCE_REMOVE;
                    });
                }
                send_finish(res) {
                    if (res.cancellable?.is_cancelled())
                        throw new Gio.IOErrorEnum({code: Gio.IOErrorEnum.CANCELLED, message: 'Cancelled'});
                    return Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(pngBytes));
                }
            },
            Message: {
                new(_method, _url) {
                    const headers = new Map();
                    const handlers = new Map();
                    let nextHandlerId = 1;
                    return {
                        set_flags() {},
                        get_request_headers() {
                            return {
                                replace(k, v) {
                                    headers.set(k.toLowerCase(), v);
                                    observedHeaders.push([k.toLowerCase(), v]);
                                },
                                get_one(k) {
                                    return headers.get(k.toLowerCase()) ?? null;
                                },
                            };
                        },
                        get_response_headers() {
                            return {get_one: () => null};
                        },
                        get_status() {
                            return 200;
                        },
                        connect(signal, fn) {
                            const id = nextHandlerId++;
                            handlers.set(id, {signal, fn});
                            return id;
                        },
                        disconnect(id) {
                            handlers.delete(id);
                        },
                        _emitNetworkEvent(event, conn) {
                            for (const h of handlers.values()) {
                                if (h.signal === 'network-event')
                                    h.fn(this, event, conn);
                            }
                        },
                    };
                },
            },
        };

        const loader = new ArtLoader(tracker, {
            allowRemote: true,
            cacheDir,
            resolver: mockResolver,
            soupLoader: async () => mockSoup,
        });

        try {
            // 1. Rebound peer IP on CONNECTED (127.0.0.1 != resolved 93.184.216.34) is aborted fail-closed
            nextScenario = {event: 3, conn: makePeerConn('127.0.0.1', false)};
            assertEqual(await loader.resolve('https://rebind2.example.com/a.png'), null);
            assertEqual(observedCancelled[observedCancelled.length - 1], true,
                'CONNECTED peer IP mismatch must cancel the per-request cancellable immediately');

            // 2. Rebound peer IP on TLS_HANDSHAKING via wrapped TLS stream (10.0.0.1) is aborted fail-closed
            nextScenario = {event: 6, conn: makePeerConn('10.0.0.1', true)};
            assertEqual(await loader.resolve('https://rebind2.example.com/b.png'), null);
            assertEqual(observedCancelled[observedCancelled.length - 1], true,
                'TLS_HANDSHAKING peer IP mismatch must cancel the per-request cancellable immediately');

            // 3. Missing/uninspectable peer address is aborted fail-closed
            nextScenario = {event: 3, conn: {}};
            assertEqual(await loader.resolve('https://rebind2.example.com/c.png'), null);
            assertEqual(observedCancelled[observedCancelled.length - 1], true,
                'Uninspectable peer connection must fail closed');

            // Verify Connection: close was set on every request
            assert(
                observedHeaders.some(([k, v]) => k === 'connection' && v === 'close'),
                'ArtLoader must set Connection: close to prevent pooled-socket reuse across rebinding'
            );

            // 4. Matching validated public peer IP succeeds
            nextScenario = {event: 6, conn: makePeerConn('93.184.216.34', true)};
            const okUri = await loader.resolve('https://rebind2.example.com/ok.png');
            assert(okUri !== null && okUri.startsWith('file://'),
                'Matching validated public peer IP should succeed');
            assertEqual(observedCancelled[observedCancelled.length - 1], false);
        } finally {
            tracker.dispose();
            await sleep(40);
            try {
                const dir = Gio.File.new_for_path(cacheDir);
                const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                let child;
                while ((child = enumerator.next_file(null)) !== null)
                    GLib.unlink(GLib.build_filenamev([cacheDir, child.get_name()]));
                enumerator.close(null);
            } catch {
                // Ignore
            }
            GLib.rmdir(cacheDir);
        }
    });
});
