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

    test('updates Manager Hub with top-level nav, exact Synergy defaults, and embedded settings for all 9 extensions', () => {
        for (const label of ['Extensions', 'Integrations', 'Appearance', 'Shortcuts', 'Profiles & Backup', 'Pill Editor']) {
            assert(presetsJs.includes(`label: '${label}'`), `MANAGER_HUB_TABS must include "${label}"`);
        }

        // Exact Synergy defaults matching tools/manager/logic/synergyModel.js
        assert(/id:\s*'shelf-file'[\s\S]{0,220}defaultEnabled:\s*true/.test(presetsJs), 'Shelf ↔ File Synergy must default ON');
        assert(/id:\s*'clip-shelf'[\s\S]{0,220}defaultEnabled:\s*true/.test(presetsJs), 'Clip ↔ Shelf Synergy must default ON');
        assert(/id:\s*'focus-inset'[\s\S]{0,220}defaultEnabled:\s*false/.test(presetsJs), 'Focus ↔ Inset Synergy must default OFF');
        assert(/id:\s*'salah-focus'[\s\S]{0,220}defaultEnabled:\s*false/.test(presetsJs), 'Salah ↔ Focus Synergy must default OFF');

        // Embedded settings definitions for all 9 extensions
        for (const slug of ['island', 'inset', 'file', 'clip', 'command', 'focus', 'shelf', 'salah', 'touchpad']) {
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

        for (const readable of ['Super + Alt + I', 'Super + Alt + T', 'Super + Shift + F', 'Super + V', 'Super + Space', 'Super + Alt + F', 'Super + Alt + S', 'Super + Z']) {
            assert(indexHtml.includes(readable), `docs/index.html must display human-readable shortcut "${readable}"`);
        }
    });

    test('includes Command showcase, interactive preview, dedicated Manager SVG, shortcut overview, and Island Keep-Awake', () => {
        assert(indexHtml.includes('<h3>Command</h3>'), 'The suite must include a Command showcase card');
        assert(indexHtml.includes('data-try="command"'), 'Command showcase card must trigger command preview');
        assert(indexHtml.includes('id="commandOverlay"') && indexHtml.includes('id="commandStageHost"'), 'Missing interactive Command stage preview containers');
        assert(indexHtml.includes('data-scene="command"'), 'Scene tabs must include Command tab');
        assert(extensionPreviewsJs.includes('renderCommandInteractive'), 'extensionPreviews.js must export renderCommandInteractive');
        assert(managerPreviewJs.includes("if (kind === 'command')"), 'buildManagerPreviewSvg must render a dedicated Command SVG');
        assert(/id:\s*'command'[\s\S]{0,360}preview:\s*'command'/.test(presetsJs), 'MANAGER_EXTS command entry must use dedicated command preview');
        assert(/module:\s*'Command'[\s\S]{0,80}Super \+ Space/.test(presetsJs), 'SHORTCUT_OVERVIEW_ITEMS must include Command Super + Space');

        // Island Keep-Awake showcase copy and interactive preview controls
        assert(/Keep-Awake/.test(indexHtml), 'Island showcase card must mention Keep-Awake');
        assert(indexHtml.includes('id="expKeepAwakeBtn"'), 'Expanded Island preview must include #expKeepAwakeBtn');
        assert(indexHtml.includes('id="compactKeepAwakeIcon"'), 'Compact Island bar must include #compactKeepAwakeIcon');
        assert(stagePreviewJs.includes('state.keepAwake'), 'stagePreview.js must toggle and render state.keepAwake');
    });

    test('keeps 7 core / 9 total counts, scripts/install.sh CORE_SLUGS, and standalone install command in parity', () => {
        const installSelectorJs = readRepoFile('docs', 'js', 'installSelector.js');
        const installSh = readRepoFile('scripts', 'install.sh');

        assert(installSelectorJs.includes('${CORE_INSTALL_EXTS.length} core extensions selected'), 'installSelector.js must compute core count from CORE_INSTALL_EXTS.length');
        assert(indexHtml.includes('all 9 extensions'), 'Manager showcase card must advertise all 9 extensions');
        assert(indexHtml.includes('core 7 extensions'), 'Quick Start must advertise core 7 extensions');
        assert(indexHtml.includes('7 core extensions selected (default)'), 'Initial installSummary must advertise 7 core extensions');
        assert(indexHtml.includes('the seven core extensions'), 'Install steps must advertise the seven core extensions');
        assert(presetsJs.includes('Core 7 extensions') && presetsJs.includes('all 9 modules'), 'PROFILE_PRESETS must advertise 7 core / 9 total');

        // scripts/install.sh CORE_SLUGS parity
        const coreSlugsMatch = installSh.match(/\bCORE_SLUGS=\(([^)]+)\)/);
        assert(Boolean(coreSlugsMatch), 'scripts/install.sh must define CORE_SLUGS');
        const shSlugs = coreSlugsMatch[1].trim().split(/\s+/).sort();
        const presetsCoreMatch = presetsJs.match(/CORE_INSTALL_EXTS\s*=\s*\[([^\]]+)\]/);
        assert(Boolean(presetsCoreMatch), 'docs/js/presets.js must define CORE_INSTALL_EXTS');
        const jsSlugs = Array.from(presetsCoreMatch[1].matchAll(/'([^']+)'/g), m => m[1]).sort();
        assertEqual(shSlugs.join(','), jsSlugs.join(','), 'scripts/install.sh CORE_SLUGS must match CORE_INSTALL_EXTS');
        assert(installSh.includes('7 core extensions'), 'scripts/install.sh --help must advertise 7 core extensions');

        // Standalone install command must not depend on a local ./scripts/install.sh path
        assert(!/\.\/scripts\/install\.sh\b/.test(indexHtml), 'docs/index.html standalone install block must not rely on local ./scripts/install.sh');
        assert(indexHtml.includes('https://raw.githubusercontent.com/bedwen/nomon/main/scripts/install.sh'), 'Standalone install block must download install.sh from GitHub');
    });

    test('guards Live Activity timer on reduced-motion and hidden tabs and listens for preference/visibility changes', () => {
        const timerMatch = stagePreviewJs.match(/function ensureLiveActivityTimer\(\)\s*\{[\s\S]*?\n \}/);
        assert(Boolean(timerMatch), 'stagePreview.js must define ensureLiveActivityTimer()');
        const timerBody = timerMatch[0];

        assert(
            /const\s+shouldRun\s*=[\s\S]*state\.liveActivityActive[\s\S]*state\.liveActivityRunning[\s\S]*!prefersReducedMotion\(\)[\s\S]*!document\.hidden/.test(timerBody),
            'ensureLiveActivityTimer() must gate shouldRun on liveActivityActive, liveActivityRunning, !prefersReducedMotion(), and !document.hidden'
        );
        assert(
            /!shouldRun\s*&&\s*liveTimer[\s\S]*window\.clearInterval\(liveTimer\)[\s\S]*liveTimer\s*=\s*0/.test(timerBody),
            'ensureLiveActivityTimer() must clear liveTimer and reset it to 0 when !shouldRun'
        );
        assert(
            /setInterval\(\(\)\s*=>\s*\{[\s\S]*if\s*\([^)]*prefersReducedMotion\(\)[^)]*document\.hidden[^)]*\)\s*return;/.test(timerBody),
            'ensureLiveActivityTimer() interval callback must re-check prefersReducedMotion() and document.hidden'
        );

        const bindMatch = stagePreviewJs.match(/function bindEvents\(\)\s*\{[\s\S]*?\n \}/);
        assert(Boolean(bindMatch), 'stagePreview.js must define bindEvents()');
        const bindBody = bindMatch[0];

        assert(
            bindBody.includes("document.addEventListener('visibilitychange', ensureLiveActivityTimer)"),
            'bindEvents() must listen for document visibilitychange to update the Live Activity timer'
        );
        assert(
            bindBody.includes("window.matchMedia('(prefers-reduced-motion: reduce)')"),
            'bindEvents() must query prefers-reduced-motion media query'
        );
        assert(
            bindBody.includes("addEventListener('change', ensureLiveActivityTimer)"),
            'bindEvents() must register change listener on reduced-motion MediaQueryList'
        );
        assert(
            bindBody.includes('addListener(ensureLiveActivityTimer)'),
            'bindEvents() must provide addListener fallback for older browsers'
        );
    });

    test('separates read and write phases in runWindowFlip() to avoid interleaved layout thrash', () => {
        const flipMatch = stagePreviewJs.match(/function runWindowFlip\(applyLayoutClasses\)\s*\{[\s\S]*?\n \}/);
        assert(Boolean(flipMatch), 'stagePreview.js must define runWindowFlip()');
        const flipBody = flipMatch[0];

        const applyIdx = flipBody.lastIndexOf('applyLayoutClasses();');
        assert(applyIdx >= 0, 'runWindowFlip() must invoke applyLayoutClasses()');
        const postApply = flipBody.slice(applyIdx);

        const pendingIdx = postApply.indexOf('const pending = [];');
        const readIdx = postApply.indexOf('el.getBoundingClientRect()');
        const pushPendingIdx = postApply.indexOf('pending.push(');
        const writeOriginIdx = postApply.indexOf("el.style.transformOrigin = 'top left'");
        const writeTransitionIdx = postApply.indexOf("el.style.transition = 'none'");
        const writeTransformIdx = postApply.indexOf('el.style.transform = `translate3d(');
        const stageReflowIdx = postApply.indexOf('stage.getBoundingClientRect();');
        const rafIdx = postApply.indexOf('window.requestAnimationFrame(');

        assert(pendingIdx >= 0, 'runWindowFlip() must collect measured items into a pending array');
        assert(readIdx > pendingIdx, 'runWindowFlip() must read el.getBoundingClientRect() during the read phase');
        assert(pushPendingIdx > readIdx, 'runWindowFlip() must push measured deltas into pending');
        assert(writeOriginIdx > pushPendingIdx, 'runWindowFlip() must apply el.style.transformOrigin after completing the read loop');
        assert(postApply.indexOf('el.getBoundingClientRect()', writeOriginIdx) === -1, 'runWindowFlip() must not call el.getBoundingClientRect() after style writes begin');
        assert(writeTransitionIdx > writeOriginIdx, 'runWindowFlip() must apply el.style.transition in the write loop');
        assert(writeTransformIdx > writeTransitionIdx, 'runWindowFlip() must apply el.style.transform in the write loop');
        assert(stageReflowIdx > writeTransformIdx, 'runWindowFlip() must preserve stage.getBoundingClientRect() after the write loop');
        assert(rafIdx > stageReflowIdx, 'runWindowFlip() must preserve requestAnimationFrame transition flow');
    });

    test('maintains showcase feature parity with PR #203–#220 across Island mixer, File radial nav, Salah city picker, Suite cards, Manager settings, and 350 KiB budget', () => {
        const radialWheelJs = readRepoFile('docs', 'js', 'radialWheel.js');
        const domElementsJs = readRepoFile('docs', 'js', 'domElements.js');

        // 1. Island per-app audio mixer preview
        assert(
            /<button[^>]*id="expAppMixerBtn"[^>]*aria-expanded="false"[^>]*aria-controls="expAppMixerDrawer"[^>]*aria-label="Toggle per-app audio mixer"/.test(indexHtml),
            'docs/index.html must define #expAppMixerBtn with valid ARIA attributes'
        );
        assert(
            /<div[^>]*id="expAppMixerDrawer"[^>]*role="group"[^>]*aria-label="Per-app audio mixer"/.test(indexHtml),
            'docs/index.html must define #expAppMixerDrawer scrollable drawer container'
        );
        assert(
            domElementsJs.includes("expAppMixerBtn: document.getElementById('expAppMixerBtn')") &&
            domElementsJs.includes("expAppMixerDrawer: document.getElementById('expAppMixerDrawer')"),
            'domElements.js must query #expAppMixerBtn and #expAppMixerDrawer'
        );
        assert(
            presetsJs.includes('export const APP_MIXER_STREAMS') &&
            stagePreviewJs.includes('function renderAppMixerDrawer()') &&
            stagePreviewJs.includes("expAppMixerBtn.setAttribute('aria-expanded'"),
            'presets.js and stagePreview.js must render and synchronize the per-app audio mixer drawer'
        );
        assert(
            stylesCss.includes('.exp-app-mixer-drawer{') && stylesCss.includes('overflow-y:auto'),
            'docs/styles.css must style .exp-app-mixer-drawer as a scrollable drawer'
        );

        // 2. Nomon File radial wheel keyboard navigation & contextual hints
        assert(!indexHtml.includes('>Esc to cancel<'), 'docs/index.html #radialHubSub must replace static "Esc to cancel" with contextual keyboard hints');
        assert(!radialWheelJs.includes("'Esc to cancel'"), 'docs/js/radialWheel.js must replace static "Esc to cancel" with contextual keyboard hints');
        assert(radialWheelJs.includes('function getRadialHint('), 'docs/js/radialWheel.js must compute dynamic contextual keyboard hints');
        for (const key of ['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Backspace']) {
            assert(radialWheelJs.includes(`'${key}'`), `docs/js/radialWheel.js must support ${key} keyboard navigation`);
        }

        // 3. Nomon Salah interactive offline city picker (140 offline city presets, globally balanced)
        assert(presetsJs.includes('export const SALAH_CITIES'), 'docs/js/presets.js must export globally balanced SALAH_CITIES');
        for (const city of ['London', 'New York', 'Cairo', 'Istanbul', 'Tokyo', 'Jakarta', 'Sydney', 'São Paulo']) {
            assert(presetsJs.includes(`name: '${city}'`), `SALAH_CITIES must include globally balanced city ${city}`);
        }
        assert(
            extensionPreviewsJs.includes('140 offline city presets') &&
            extensionPreviewsJs.includes('salah-city-input') &&
            extensionPreviewsJs.includes('salah-city-chip'),
            'renderSalahInteractive must render a searchable 140 offline city presets picker'
        );

        // 4. Suite descriptions & Manager settings definitions parity
        assert(/per-app audio mixer/i.test(indexHtml), 'Island Suite card must mention per-app audio mixer');
        assert(/layout-aware virtual auto-paste/i.test(indexHtml), 'Clip Suite card must mention layout-aware virtual auto-paste');
        assert(/multi-MIME image/i.test(indexHtml), 'Clip Suite card must mention multi-MIME image clipboard support');
        assert(/140 offline city presets/i.test(indexHtml), 'Salah Suite card must mention 140 offline city presets');

        for (const key of [
            'show-app-volume-mixer',
            'show-workspace-indicator',
            'show-system-stats',
            'auto-paste',
            'multi-mime-images',
            'synergy-inset-focus-profile',
            'synergy-salah-buffer-minutes',
            'city-preset',
        ]) {
            assert(presetsJs.includes(`key: '${key}'`), `MANAGER_SETTINGS_DEFS must include ${key}`);
        }

        // 5. Uncompressed docs/ size budget <= 350 KiB (358400 bytes)
        let totalDocsBytes = 0;
        const measureDir = dirFile => {
            const enumerator = dirFile.enumerate_children('standard::name,standard::type,standard::size', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                if (info.get_file_type() === Gio.FileType.DIRECTORY)
                    measureDir(dirFile.get_child(info.get_name()));
                else
                    totalDocsBytes += info.get_size();
            }
        };
        measureDir(Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, 'docs'])));
        assert(
            totalDocsBytes <= 358400,
            `docs/ uncompressed size must remain <= 350 KiB (358400 bytes), got ${totalDocsBytes} bytes`
        );
    });
});
