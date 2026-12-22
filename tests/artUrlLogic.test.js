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
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    FALLBACK_ART_PALETTES,
    buildFallbackArtStyle,
    classifyArtUrl,
    computeFallbackArtPalette,
    isBlockedRemoteHost,
    isSafeRemoteArtUrl,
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
            readTextFile('extensions/island/prefs.js'),
            readTextFile('extensions/island/extension.js'),
            readTextFile('extensions/island/ui/mediaCardView.js'),
            readTextFile('docs/index.html'),
            readTextFile('scripts/check.sh'),
        ]);

        assert(
            /<key name="fetch-remote-art" type="b">[\s\S]*?<default>false<\/default>/.test(schemaSrc),
            'fetch-remote-art must default to false in nomon-island gschema.xml'
        );
        assert(prefsSrc.includes("'fetch-remote-art'"), 'prefs.js must expose fetch-remote-art toggle');
        assert(prefsSrc.includes('offline by default'), 'prefs.js must disclose offline-by-default behavior');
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
    });
});
