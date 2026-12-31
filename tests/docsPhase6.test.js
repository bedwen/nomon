/**
 * tests/docsPhase6.test.js
 *
 * Contract tests for Phase 6 docs/ website overhaul: strict 'self' CSP,
 * zero external dependencies, zero third-party brand names, safe DOM APIs,
 * Island live controls & Live Activity, Manager Hub & Synergy defaults,
 * interactive Shelf/Salah/Touchpad stage previews, Quick Start guide, and
 * human-readable shortcut notation.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {assert, assertEqual, describe, test} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function readRepoFile(...segments) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function listDocsJsFiles() {
    const results = ['app.js'];
    const jsDir = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs', 'js']));
    const enumerator = jsDir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        if (name.endsWith('.js'))
            results.push(`js/${name}`);
    }
    return results.sort();
}

describe('Docs Phase 6 — UX, Interactive Previews, Brand Neutrality & CSP', () => {
    const indexHtml = readRepoFile('docs', 'index.html');
    const stylesCss = readRepoFile('docs', 'styles.css');
    const presetsJs = readRepoFile('docs', 'js', 'presets.js');
    const stagePreviewJs = readRepoFile('docs', 'js', 'stagePreview.js');
    const managerPreviewJs = readRepoFile('docs', 'js', 'managerPreview.js');
    const extensionPreviewsJs = readRepoFile('docs', 'js', 'extensionPreviews.js');
    const jsFiles = listDocsJsFiles();

    test('enforces strict self CSP, zero inline scripts/styles, and zero external URLs/CDNs', () => {
        const cspMatch = indexHtml.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
        assert(Boolean(cspMatch), 'docs/index.html must define Content-Security-Policy meta tag');
        const csp = cspMatch[1];
        assert(csp.includes("default-src 'self'"), 'CSP must lock default-src to self');
        assert(csp.includes("script-src 'self'"), 'CSP must lock script-src to self');
        assert(csp.includes("style-src 'self'"), 'CSP must lock style-src to self');
        assert(csp.includes("font-src 'self'"), 'CSP must lock font-src to self');
        assert(!/'unsafe-inline'|'unsafe-eval'|\*/.test(csp), 'CSP must not permit unsafe-inline, unsafe-eval, or wildcards');

        // Zero inline <script> bodies
        const inlineScripts = indexHtml.match(/<script\b(?![^>]*\bsrc=)[^>]*>/gi) || [];
        assertEqual(inlineScripts.length, 0, 'docs/index.html must not contain inline <script> tags');

        // Zero inline style="..." attributes
        assert(!/\sstyle\s*=\s*["']/i.test(indexHtml), 'docs/index.html must not contain inline style attributes');

        // Zero external stylesheet/script/font/image imports
        assert(!/<link\b[^>]*https?:\/\//i.test(indexHtml), 'docs/index.html must not link external HTTP(S) resources');
        assert(!/<script\b[^>]*https?:\/\//i.test(indexHtml), 'docs/index.html must not load external HTTP(S) scripts');
        assert(!/@import\s+(?:url\()?\s*["']?https?:/i.test(stylesCss), 'docs/styles.css must not import external stylesheets');
    });

    test('uses safe DOM APIs with zero unsafe HTML injection sinks across docs/ JS modules', () => {
        const bannedSinks = [
            /\binnerHTML\b/,
            /\bouterHTML\b/,
            /\binsertAdjacentHTML\b/,
            /\bdocument\.write\s*\(/,
            /\beval\s*\(/,
            /\bnew\s+Function\b/,
            /\bsrcdoc\b/,
            /\bcreateContextualFragment\b/,
        ];
        for (const rel of jsFiles) {
            const src = readRepoFile('docs', ...rel.split('/'));
            for (const pattern of bannedSinks)
                assert(!pattern.test(src), `Unsafe sink ${pattern} detected in docs/${rel}`);
        }
    });

    test('contains zero third-party competitor brand names across docs/ HTML, CSS, and JS', () => {
        const bannedBrands = [
            /\bapple\b/i,
            /\bmacos\b/i,
            /\bmac\s+os\b/i,
            /\biphone\b/i,
            /\bdynamic\s+island\b/i,
            /\bmicrosoft\b/i,
            /\bandroid\b/i,
            /\bspotify\b/i,
            /\bgoogle\b/i,
            /\bchrome\b/i,
            /\braycast\b/i,
            /\balfred\b/i,
            /\bslack\b/i,
            /\bdiscord\b/i,
            /\bnotion\b/i,
            /\bfigma\b/i,
            /\badobe\b/i,
            /\bfedora\b/i,
            /\bubuntu\b/i,
            /\bdebian\b/i,
            /\barch\s+linux\b/i,
            /\bhomebrew\b/i,
            /\bflatpak\b/i,
            /\bsegoe\s+ui\b/i,
            /\broboto\b/i,
            /\bsfmono-regular\b/i,
        ];
        const scanTargets = [
            ['docs/index.html', indexHtml],
            ['docs/styles.css', stylesCss],
            ...jsFiles.map(rel => [`docs/${rel}`, readRepoFile('docs', ...rel.split('/'))]),
        ];
        for (const [label, content] of scanTargets) {
            for (const re of bannedBrands)
                assert(!re.test(content), `Third-party brand name matching ${re} found in ${label}`);
        }
    });

    test('updates Island live stage preview with calendar header, BT/Wi-Fi/Power capsule, frosted sliders, and Live Activity', () => {
        for (const id of [
            'expandedDate',
            'expCalendarCard',
            'expAgendaList',
            'expStatusCapsule',
            'expBtBtn',
            'expWifiBtn',
            'expPowerBtn',
            'islandCloseBtn',
            'expVolumeCard',
            'expAudioOutBtn',
            'expAudioOutMenu',
            'expMicBtn',
            'expBrightnessCard',
            'expNightBtn',
            'compactLiveActivity',
            'compactLiveFill',
            'expLiveActivityCard',
            'expLiveFill',
            'expLiveToggleBtn',
        ]) {
            assert(indexHtml.includes(`id="${id}"`), `Missing Island preview element #${id}`);
        }

        assert(/<button[^>]*id="expandedDate"[^>]*aria-controls="expCalendarCard"/.test(indexHtml), '#expandedDate must be a clickable button controlling #expCalendarCard');
        assert(stagePreviewJs.includes("scaleX("), 'Live Activity progress bars must animate with GPU-composited scaleX()');
        assert(stylesCss.includes('transform: scaleX('), 'docs/styles.css must style Live Activity fill with transform: scaleX()');
    });

    test('updates Manager Hub with top-level nav, exact Synergy defaults, and embedded settings for all 8 extensions', () => {
        for (const label of ['Extensions', 'Integrations', 'Appearance', 'Shortcuts', 'Profiles & Backup', 'Pill Editor']) {
            assert(presetsJs.includes(`label: '${label}'`), `MANAGER_HUB_TABS must include "${label}"`);
        }

        // Exact Synergy defaults matching tools/manager/logic/synergyModel.js
        assert(/id:\s*'shelf-file'[\s\S]{0,220}defaultEnabled:\s*true/.test(presetsJs), 'Shelf ↔ File Synergy must default ON');
        assert(/id:\s*'clip-shelf'[\s\S]{0,220}defaultEnabled:\s*true/.test(presetsJs), 'Clip ↔ Shelf Synergy must default ON');
        assert(/id:\s*'focus-inset'[\s\S]{0,220}defaultEnabled:\s*false/.test(presetsJs), 'Focus ↔ Inset Synergy must default OFF');
        assert(/id:\s*'salah-focus'[\s\S]{0,220}defaultEnabled:\s*false/.test(presetsJs), 'Salah ↔ Focus Synergy must default OFF');

        // Embedded settings definitions for all 8 extensions
        for (const slug of ['island', 'inset', 'file', 'clip', 'focus', 'shelf', 'salah', 'touchpad']) {
            assert(new RegExp(`\\b${slug}:\\s*\\[`).test(presetsJs), `MANAGER_SETTINGS_DEFS must define embedded settings for ${slug}`);
        }
        assert(managerPreviewJs.includes('renderEmbeddedSettingsPage'), 'managerPreview.js must render embedded per-extension settings pages');
    });

    test('replaces static SVG fallbacks for Shelf, Salah, and Touchpad with interactive stage previews', () => {
        for (const id of ['shelfOverlay', 'shelfStageHost', 'salahOverlay', 'salahStageHost', 'touchpadOverlay', 'touchpadStageHost']) {
            assert(indexHtml.includes(`id="${id}"`), `Missing interactive stage preview container #${id}`);
        }
        for (const scene of ['shelf', 'salah', 'touchpad']) {
            assert(indexHtml.includes(`data-scene="${scene}"`), `Scene tabs must include interactive ${scene} preview tab`);
        }

        // Static SVG branches removed from buildManagerPreviewSvg
        assert(!managerPreviewJs.includes("if (kind === 'shelf')"), 'buildManagerPreviewSvg must not return static SVG for shelf');
        assert(!managerPreviewJs.includes("if (kind === 'salah')"), 'buildManagerPreviewSvg must not return static SVG for salah');
        assert(!managerPreviewJs.includes("if (kind === 'touchpad')"), 'buildManagerPreviewSvg must not return static SVG for touchpad');

        // Manager delegates to interactive DOM builders
        assert(managerPreviewJs.includes('renderShelfInteractive'), 'Manager must render interactive Shelf preview');
        assert(managerPreviewJs.includes('renderSalahInteractive'), 'Manager must render interactive Salah preview');
        assert(managerPreviewJs.includes('renderTouchpadInteractive'), 'Manager must render interactive Touchpad preview');

        // Shelf controls
        assert(extensionPreviewsJs.includes('Drop & Transform'), 'Shelf preview must include Drop & Transform button');
        assert(extensionPreviewsJs.includes('Pin item'), 'Shelf preview must include pin toggle');
        assert(presetsJs.includes("shelfTtlMinutes: 0"), 'Shelf TTL default must be Off (0)');

        // Salah controls
        assert(extensionPreviewsJs.includes('Silent Prayer Mode'), 'Salah preview must include Silent Prayer Mode toggle');
        assert(extensionPreviewsJs.includes('Unmute Now'), 'Salah preview must include Unmute Now control');
        assert(extensionPreviewsJs.includes("'Muted'"), 'Salah preview must include Muted badge');

        // Touchpad controls
        assert(extensionPreviewsJs.includes('tp-edge'), 'Touchpad preview must render interactive perimeter edges');
        assert(extensionPreviewsJs.includes('tp-center-grid'), 'Touchpad preview must render interactive center grid');
    });

    test('adds brand-neutral Quick Start (First 2 Minutes) section with prerequisites, Wayland note, Synergy, and File CLI table', () => {
        assert(indexHtml.includes('id="quick-start"'), 'docs/index.html must include #quick-start section');
        assert(indexHtml.includes('Quick Start (First 2 Minutes)'), 'Quick Start heading must be present');

        for (const prereq of ['<code>gjs</code>', '<code>libadwaita</code>', '<code>make</code>', '<code>python3</code>']) {
            assert(indexHtml.includes(prereq), `Quick Start must list prerequisite ${prereq}`);
        }
        assert(/log out and log back in once/i.test(indexHtml), 'Quick Start must note one-time Wayland re-login');
        assert(indexHtml.includes('Nomon Manager'), 'Quick Start must reference Nomon Manager');
        assert(indexHtml.includes('Shelf ↔ File'), 'Quick Start must list Shelf ↔ File synergy');
        assert(indexHtml.includes('Clip ↔ Shelf'), 'Quick Start must list Clip ↔ Shelf synergy');
        assert(indexHtml.includes('Optional local CLI tools for Nomon File'), 'Quick Start must include optional CLI tools table for Nomon File');
        for (const tool of ['libreoffice', 'magick', 'ffmpeg', 'mat2', 'exiftool', 'qpdf', 'gs', 'zip / unzip', 'tar / zstd']) {
            assert(indexHtml.includes(tool), `Quick Start CLI table must include ${tool}`);
        }
    });

    test('uses human-readable shortcut notation everywhere with zero raw GTK accelerator strings', () => {
        const rawGtkPattern = /(?:&lt;|<)(?:Super|Alt|Shift|Control|Ctrl)(?:&gt;|>)/i;
        assert(!rawGtkPattern.test(indexHtml), 'docs/index.html must not contain raw GTK accelerator strings');
        for (const rel of jsFiles) {
            const src = readRepoFile('docs', ...rel.split('/'));
            assert(!rawGtkPattern.test(src), `docs/${rel} must not contain raw GTK accelerator strings`);
        }

        for (const readable of ['Super + Alt + I', 'Super + Alt + T', 'Super + Shift + F', 'Super + V', 'Super + Alt + F', 'Super + Alt + S', 'Super + Z']) {
            assert(indexHtml.includes(readable), `docs/index.html must display human-readable shortcut "${readable}"`);
        }
    });
});
