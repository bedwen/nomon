/**
 * tests/docsA11y.test.js
 *
 * Automated static and contract tests for keyboard accessibility and ARIA
 * semantics of the interactive preview components (#mgrList, #clipList,
 * and #radialSvg) on the Nomon documentation website.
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

function writeTmpFile(filePath, content) {
    const file = Gio.File.new_for_path(filePath);
    const parent = file.get_parent();
    if (parent && !parent.query_exists(null))
        parent.make_directory_with_parents(null);
    const bytes = new TextEncoder().encode(content);
    file.replace_contents(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

function removeDirRecursive(dirPath) {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return;
    const enumerator = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const childPath = GLib.build_filenamev([dirPath, info.get_name()]);
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            removeDirRecursive(childPath);
        else
            Gio.File.new_for_path(childPath).delete(null);
    }
    dir.delete(null);
}

function execCommand(argv) {
    return new Promise((resolve, reject) => {
        const proc = new Gio.Subprocess({
            argv,
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        });
        proc.init(null);
        proc.communicate_utf8_async(null, null, (source, result) => {
            try {
                const [, stdout, stderr] = source.communicate_utf8_finish(result);
                resolve({
                    ok: source.get_successful(),
                    stdout: stdout || '',
                    stderr: stderr || '',
                });
            } catch (err) {
                reject(err);
            }
        });
    });
}

function extractFunctionBody(source, fnName, sourceLabel = 'docs/app.js') {
    const start = source.indexOf(`function ${fnName}(`);
    assert(start >= 0, `Expected function ${fnName} in ${sourceLabel}`);
    const paramClose = source.indexOf(')', start);
    assert(paramClose >= 0, `Expected closing parenthesis for ${fnName}`);
    const braceStart = source.indexOf('{', paramClose);
    assert(braceStart >= 0, `Expected opening brace for ${fnName}`);

    let depth = 0;
    for (let i = braceStart; i < source.length; i++) {
        const ch = source[i];
        if (ch === '{')
            depth += 1;
        else if (ch === '}')
            depth -= 1;
        if (depth === 0)
            return source.slice(start, i + 1);
    }
    throw new Error(`Unclosed function body for ${fnName}`);
}

describe('Docs Interactive Preview Keyboard Accessibility & ARIA', () => {
    const indexHtml = readRepoFile('docs', 'index.html');
    const appJs = readRepoFile('docs', 'app.js');
    const presetsJs = readRepoFile('docs', 'js', 'presets.js');
    const domHelpersJs = readRepoFile('docs', 'js', 'domHelpers.js');
    const radialWheelJs = readRepoFile('docs', 'js', 'radialWheel.js');
    const clipPaletteJs = readRepoFile('docs', 'js', 'clipPalette.js');
    const managerPreviewJs = readRepoFile('docs', 'js', 'managerPreview.js');
    const focusPreviewJs = readRepoFile('docs', 'js', 'focusPreview.js');
    const stagePreviewJs = readRepoFile('docs', 'js', 'stagePreview.js');
    const updatesPanelJs = readRepoFile('docs', 'js', 'updatesPanel.js');
    const stylesCss = readRepoFile('docs', 'styles.css');

    test('docs/index.html uses role="list" for #mgrList and #clipList and bumps cache-busting params', () => {
        assert(
            /<div[^>]*id="mgrList"[^>]*role="list"[^>]*aria-label="Nomon extensions"/.test(indexHtml),
            '#mgrList must use role="list" and preserve aria-label="Nomon extensions"'
        );
        assert(
            !/<div[^>]*id="mgrList"[^>]*role="listbox"/.test(indexHtml),
            '#mgrList must not use role="listbox"'
        );
        assert(
            /<div[^>]*id="clipList"[^>]*role="list"[^>]*aria-label="Clipboard entries"/.test(indexHtml),
            '#clipList must use role="list" and preserve aria-label="Clipboard entries"'
        );
        assert(
            !/<div[^>]*id="clipList"[^>]*role="listbox"/.test(indexHtml),
            '#clipList must not use role="listbox"'
        );
        assert(
            /\.\/styles\.css\?v=\d+/.test(indexHtml),
            'docs/index.html must include a versioned ./styles.css?v=<n> cache-busting query param'
        );
        assert(
            /\.\/app\.js\?v=\d+/.test(indexHtml),
            'docs/index.html must include a versioned ./app.js?v=<n> cache-busting query param'
        );
    });

    test('docs/index.html and docs/app.js do not nest interactive <button> elements inside role="option"', () => {
        assert(
            !/role="option"[\s\S]{0,400}<button\b/i.test(indexHtml),
            'docs/index.html must not nest <button> inside role="option"'
        );

        const renderManagerBody = extractFunctionBody(managerPreviewJs, 'renderManager', 'docs/js/managerPreview.js');
        const renderClipListBody = extractFunctionBody(clipPaletteJs, 'renderClipList', 'docs/js/clipPalette.js');

        assert(
            !renderManagerBody.includes("'option'") && !renderManagerBody.includes('"option"'),
            'renderManager must not assign role="option" to rows containing sibling buttons'
        );
        assert(
            !renderClipListBody.includes("'option'") && !renderClipListBody.includes('"option"'),
            'renderClipList must not assign role="option" to rows containing sibling buttons'
        );
    });

    test('renderManager uses role="listitem", sibling .mgr-row-select button, roving tabindex, and keyboard navigation', () => {
        const body = extractFunctionBody(managerPreviewJs, 'renderManager', 'docs/js/managerPreview.js');

        assert(body.includes("row.setAttribute('role', 'listitem')"), 'renderManager rows must have role="listitem"');
        assert(body.includes("selectBtn.className = 'mgr-row-select'"), 'renderManager must create .mgr-row-select button');
        assert(body.includes("selectBtn.setAttribute('aria-pressed'"), '.mgr-row-select must set aria-pressed');
        assert(body.includes("selectBtn.setAttribute('tabindex'"), '.mgr-row-select must manage roving tabindex');
        assert(body.includes('row.appendChild(selectBtn)'), '.mgr-row-select must be appended to .mgr-row');
        assert(body.includes('row.appendChild(sw)'), '.mgr-switch must remain a sibling of .mgr-row-select');

        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', "' '"]) {
            assert(
                body.includes(key),
                `renderManager must handle ${key} keyboard navigation/activation`
            );
        }

        assert(
            body.includes('focusTarget') && body.includes('event.detail === 0'),
            'renderManager must restore focus only during keyboard interaction'
        );
    });

    test('renderClipList uses role="listitem", sibling .clip-row-select button, roving tabindex, and footer shortcuts', () => {
        const body = extractFunctionBody(clipPaletteJs, 'renderClipList', 'docs/js/clipPalette.js');

        assert(body.includes("row.setAttribute('role', 'listitem')"), 'renderClipList rows must have role="listitem"');
        assert(body.includes("selectBtn.className = 'clip-row-select'"), 'renderClipList must create .clip-row-select button');
        assert(body.includes("selectBtn.setAttribute('aria-pressed'"), '.clip-row-select must set aria-pressed');
        assert(body.includes("selectBtn.setAttribute('tabindex'"), '.clip-row-select must manage roving tabindex');
        assert(body.includes('row.appendChild(selectBtn)'), '.clip-row-select must be appended to .clip-row');
        assert(body.includes('row.appendChild(pinBtn)'), 'pinBtn must remain a sibling of .clip-row-select');
        assert(body.includes('row.appendChild(expBtn)'), 'expBtn must remain a sibling of .clip-row-select');
        assert(body.includes('row.appendChild(delBtn)'), 'delBtn must remain a sibling of .clip-row-select');

        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', "' '", "'p'", "'Delete'"]) {
            assert(
                body.includes(key),
                `renderClipList must handle ${key} keyboard navigation/shortcut`
            );
        }

        assert(
            body.includes('event.preventDefault()') && body.includes('ctrlKey'),
            'renderClipList must prevent default browser behavior on Ctrl+P and Ctrl+Delete'
        );
        assert(
            body.includes('clipSearchInput.focus()'),
            'renderClipList must move focus to #clipSearchInput when keyboard deletion empties the list'
        );
    });

    test('renderRadialWheel adds keyboard focusability, ARIA attributes, activation, and Escape sub-ring handling', () => {
        const body = extractFunctionBody(radialWheelJs, 'renderRadialWheel', 'docs/js/radialWheel.js');

        assert(body.includes("g.setAttribute('tabindex', '0')"), 'Primary radial slices must have tabindex="0"');
        assert(body.includes("g.setAttribute('role', 'button')"), 'Primary radial slices must have role="button"');
        assert(body.includes("g.setAttribute('aria-label'"), 'Primary radial slices must have descriptive aria-label');
        assert(body.includes("g.setAttribute('aria-expanded'"), 'Primary radial slices with sub-slices must set aria-expanded');

        assert(body.includes("sg.setAttribute('tabindex', '0')"), 'Radial sub-slices must have tabindex="0"');
        assert(body.includes("sg.setAttribute('role', 'button')"), 'Radial sub-slices must have role="button"');
        assert(body.includes("sg.setAttribute('aria-label'"), 'Radial sub-slices must have descriptive aria-label');

        assert(
            body.includes("event.key === 'Enter' || event.key === ' '") && body.includes('event.preventDefault()'),
            'Radial slices and sub-slices must handle Enter and Space with preventDefault()'
        );
        assert(
            body.includes("event.key === 'Escape'") && body.includes('event.stopPropagation()'),
            'Radial slices must handle Escape when a sub-ring is open and stop propagation'
        );
        assert(
            body.includes('state.activeRadialParent !== null'),
            'Primary slice Escape handler must allow propagation to the global handler when no sub-ring is open'
        );
    });

    test('docs/styles.css defines focus-visible highlights and button reset rules for preview controls', () => {
        assert(
            stylesCss.includes('.radial-slice:focus-visible path'),
            'docs/styles.css must define .radial-slice:focus-visible path'
        );
        assert(
            stylesCss.includes('.radial-sub:focus-visible path'),
            'docs/styles.css must define .radial-sub:focus-visible path'
        );
        assert(
            stylesCss.includes('.mgr-row-select {') && stylesCss.includes('.mgr-row-select:focus-visible'),
            'docs/styles.css must define .mgr-row-select reset and :focus-visible rules'
        );
        assert(
            stylesCss.includes('.clip-row-select {') && stylesCss.includes('.clip-row-select:focus-visible'),
            'docs/styles.css must define .clip-row-select reset and :focus-visible rules'
        );
    });

    test('docs/index.html, docs/app.js, and extension metadata.json stay consistent on extension count, names, and badges', () => {
        assert(
            !indexHtml.includes('Seven GNOME Shell extensions'),
            'docs/index.html must not contain stale "Seven GNOME Shell extensions" copy'
        );

        const descMeta = indexHtml.match(/<meta\s+name="description"\s+content="([^"]+)"/i);
        const ogDescMeta = indexHtml.match(/<meta\s+property="og:description"\s+content="([^"]+)"/i);
        const twitterDescMeta = indexHtml.match(/<meta\s+name="twitter:description"\s+content="([^"]+)"/i);
        const heroParagraph = indexHtml.match(/<div class="hero-copy">[\s\S]*?<p>([^<]+)<\/p>/i);

        for (const [label, match] of [
            ['meta description', descMeta],
            ['og:description', ogDescMeta],
            ['twitter:description', twitterDescMeta],
            ['hero paragraph', heroParagraph],
        ]) {
            assert(Boolean(match && match[1]), `Expected ${label} in docs/index.html`);
            assert(
                match[1].includes('Nine GNOME Shell extensions'),
                `${label} must advertise Nine GNOME Shell extensions`
            );
            assert(
                /command palette/i.test(match[1]),
                `${label} must mention command palette`
            );
            assert(
                /touchpad/i.test(match[1]),
                `${label} must mention touchpad controls`
            );
        }

        const managerExtsMatch = presetsJs.match(/const MANAGER_EXTS = \[([\s\S]*?)\];/);
        assert(Boolean(managerExtsMatch), 'Expected MANAGER_EXTS in docs/js/presets.js');
        const managerExtsBlock = managerExtsMatch[1];
        assert(
            !/name:\s*'[^']*\(Experimental\)'/.test(managerExtsBlock),
            'docs/js/presets.js MANAGER_EXTS names must not duplicate (Experimental) suffix'
        );
        assert(
            /id:\s*'salah',\s*name:\s*'Salah',\s*badge:\s*'Experimental'/.test(managerExtsBlock),
            'docs/js/presets.js MANAGER_EXTS must render Salah with an Experimental badge'
        );
        assert(
            /id:\s*'touchpad',\s*name:\s*'Touchpad',\s*badge:\s*'Beta · Experimental'/.test(managerExtsBlock),
            'docs/js/presets.js MANAGER_EXTS must render Touchpad with a Beta · Experimental badge'
        );

        const shelfMeta = JSON.parse(readRepoFile('extensions', 'shelf', 'metadata.json'));
        const salahMeta = JSON.parse(readRepoFile('extensions', 'salah', 'metadata.json'));
        const touchpadMeta = JSON.parse(readRepoFile('extensions', 'touchpad', 'metadata.json'));
        assert(shelfMeta.beta === true, 'extensions/shelf/metadata.json must remain beta: true');
        assert(
            indexHtml.includes('<tr><td>Shelf (Beta)</td><td>shelf@nomon.local</td>'),
            'docs/index.html technical reference table must label Shelf as "Shelf (Beta)"'
        );
        assert(salahMeta.name === 'Nomon Salah', 'extensions/salah/metadata.json name must be "Nomon Salah"');
        assert(salahMeta.experimental === true, 'extensions/salah/metadata.json must remain experimental: true');
        assert(touchpadMeta.name === 'Nomon Touchpad', 'extensions/touchpad/metadata.json name must be "Nomon Touchpad"');
        assert(
            touchpadMeta.beta === true && touchpadMeta.experimental === true,
            'extensions/touchpad/metadata.json must remain beta: true and experimental: true'
        );
    });

    test('overlays restore keyboard focus safely on Escape and close-button clicks after inert is applied', () => {
        const candidateBody = extractFunctionBody(domHelpersJs, 'isFocusableCandidate', 'docs/js/domHelpers.js');
        const restoreBody = extractFunctionBody(domHelpersJs, 'restoreFocusSafely', 'docs/js/domHelpers.js');
        const openFocusBody = extractFunctionBody(focusPreviewJs, 'openFocusApp', 'docs/js/focusPreview.js');
        const closeFocusBody = extractFunctionBody(focusPreviewJs, 'closeFocusApp', 'docs/js/focusPreview.js');

        assert(
            candidateBody.includes("el.closest('[inert]')"),
            'isFocusableCandidate must reject elements inside [inert] containers'
        );
        assert(
            restoreBody.includes('el.focus()'),
            'restoreFocusSafely must focus the first valid focusable candidate'
        );
        assert(
            openFocusBody.includes('focusAppReturnTarget'),
            'openFocusApp must record focusAppReturnTarget'
        );
        assert(
            closeFocusBody.includes('render()') &&
            closeFocusBody.includes('restoreFocusSafely(returnTarget, dockFocusItem, islandCompactBtn, getActiveSceneTab())') &&
            closeFocusBody.indexOf('render()') < closeFocusBody.indexOf('restoreFocusSafely('),
            'closeFocusApp must restore focus after render() applies inert, with safe fallbacks'
        );
        assert(
            focusPreviewJs.includes('fappCloseBtn.addEventListener(\'click\', closeFocusApp)'),
            '#fappCloseBtn must restore focus via closeFocusApp'
        );
        assert(
            /mgrCloseBtn\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?applyScene\('focus'\);[\s\S]*?restoreFocusSafely\(getActiveSceneTab\(\),\s*islandCompactBtn\);/.test(managerPreviewJs),
            '#mgrCloseBtn must restore focus to the active .scene-tab after closing Manager'
        );
        assert(
            /islandCloseBtn\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?render\(\);[\s\S]*?restoreFocusSafely\(returnTarget,\s*islandCompactBtn,\s*getActiveSceneTab\(\)\);/.test(stagePreviewJs),
            '#islandCloseBtn must restore focus to #islandCompactBtn after closing expanded Island'
        );
        assert(
            /document\.addEventListener\('keydown'[\s\S]*?event\.key !== 'Escape'[\s\S]*?restoreFocusSafely\(fappTagTrigger,\s*fappCloseBtn\)[\s\S]*?closeFocusApp\(\)[\s\S]*?restoreFocusSafely\(returnTarget,\s*islandCompactBtn,\s*getActiveSceneTab\(\)\)[\s\S]*?restoreFocusSafely\(getActiveSceneTab\(\),\s*islandCompactBtn\)/.test(stagePreviewJs),
            'document Escape handler must restore focus for #fappTagMenu, #focusAppOverlay, #islandExpanded, and scene overlays'
        );
    });

    test('fapp-switcher and scene-tabs implement WAI-ARIA tablist/tabpanel, roving tabindex, and arrow navigation', () => {
        assert(
            /<button[^>]*id="fappTabTimer"[^>]*aria-selected="true"[^>]*aria-controls="fappTimerView"[^>]*tabindex="0"/.test(indexHtml),
            '#fappTabTimer must define aria-controls="fappTimerView" and tabindex="0"'
        );
        assert(
            /<button[^>]*id="fappTabStats"[^>]*aria-selected="false"[^>]*aria-controls="fappStatsView"[^>]*tabindex="-1"/.test(indexHtml),
            '#fappTabStats must define aria-controls="fappStatsView" and tabindex="-1"'
        );
        assert(
            /<div[^>]*id="fappTimerView"[^>]*role="tabpanel"[^>]*aria-labelledby="fappTabTimer"/.test(indexHtml),
            '#fappTimerView must define role="tabpanel" and aria-labelledby="fappTabTimer"'
        );
        assert(
            /<div[^>]*id="fappStatsView"[^>]*role="tabpanel"[^>]*aria-labelledby="fappTabStats"/.test(indexHtml),
            '#fappStatsView must define role="tabpanel" and aria-labelledby="fappTabStats"'
        );
        assert(
            /<div[^>]*id="stage"[^>]*role="tabpanel"[^>]*aria-labelledby="sceneTabFocus"/.test(indexHtml),
            '#stage must define role="tabpanel" and initial aria-labelledby="sceneTabFocus"'
        );
        for (const [id, scene, tabIdx] of [
            ['sceneTabFocus', 'focus', '0'],
            ['sceneTabWorkspace', 'workspace', '-1'],
            ['sceneTabTools', 'tools', '-1'],
            ['sceneTabManager', 'manager', '-1'],
            ['sceneTabFullscreen', 'fullscreen', '-1'],
        ]) {
            const re = new RegExp(`<button[^>]*id="${id}"[^>]*role="tab"[^>]*aria-controls="stage"[^>]*tabindex="${tabIdx}"[^>]*data-scene="${scene}"`);
            assert(re.test(indexHtml), `.scene-tab #${id} must define aria-controls="stage" and roving tabindex="${tabIdx}"`);
        }

        const renderBody = extractFunctionBody(stagePreviewJs, 'render', 'docs/js/stagePreview.js');
        assert(
            renderBody.includes("fappTabTimer.setAttribute('tabindex'") &&
            renderBody.includes("fappTabStats.setAttribute('tabindex'"),
            'render() must update roving tabindex on fapp-switcher tabs'
        );
        assert(
            renderBody.includes("tab.setAttribute('tabindex'") &&
            renderBody.includes("stage.setAttribute('aria-labelledby', activeSceneTabId)"),
            'render() must update roving tabindex on scene-tabs and dynamic aria-labelledby on #stage'
        );
        assert(
            /fappTabsList[\s\S]*?ArrowRight[\s\S]*?ArrowLeft[\s\S]*?Home[\s\S]*?End/.test(focusPreviewJs),
            'fapp-switcher must handle ArrowLeft, ArrowRight, Home, and End keyboard navigation'
        );
    });

    test('#fappTagList supports ArrowUp/ArrowDown/Home/End keyboard navigation and aria-pressed groups stay synchronized', () => {
        const dropdownBody = extractFunctionBody(focusPreviewJs, 'renderFocusTagDropdown', 'docs/js/focusPreview.js');
        for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', "' '"]) {
            assert(
                dropdownBody.includes(key),
                `renderFocusTagDropdown must handle ${key} keyboard navigation on #fappTagList options`
            );
        }
        assert(
            dropdownBody.includes("item.setAttribute('tabindex'"),
            'renderFocusTagDropdown must manage roving tabindex on #fappTagList options'
        );

        assert(
            /<button[^>]*class="clip-filter is-active"[^>]*data-clip-filter="all"[^>]*aria-pressed="true"/.test(indexHtml) &&
            /<button[^>]*class="clip-filter"[^>]*data-clip-filter="pinned"[^>]*aria-pressed="false"/.test(indexHtml),
            '.clip-filter buttons must declare initial aria-pressed attributes'
        );
        assert(
            /<button[^>]*class="fapp-phase-btn is-active"[^>]*data-fphase="focus"[^>]*aria-pressed="true"/.test(indexHtml) &&
            /<button[^>]*class="fapp-phase-btn"[^>]*data-fphase="short_break"[^>]*aria-pressed="false"/.test(indexHtml),
            '.fapp-phase-btn buttons must declare initial aria-pressed attributes'
        );
        assert(
            /<button[^>]*class="fapp-chip is-active"[^>]*data-faudio="Brown Noise"[^>]*aria-pressed="true"/.test(indexHtml) &&
            /<button[^>]*class="fapp-chip"[^>]*data-faudio="Off"[^>]*aria-pressed="false"/.test(indexHtml),
            '.fapp-chip[data-faudio] buttons must declare initial aria-pressed attributes'
        );

        const renderBody = extractFunctionBody(stagePreviewJs, 'render', 'docs/js/stagePreview.js');
        assert(
            /for \(const btn of fappPhaseBtns\)[\s\S]{0,200}aria-pressed/.test(renderBody),
            'render() must synchronize aria-pressed on .fapp-phase-btn'
        );
        assert(
            /for \(const btn of fappAudioBtns\)[\s\S]{0,200}aria-pressed/.test(renderBody),
            'render() must synchronize aria-pressed on .fapp-chip[data-faudio]'
        );
        assert(
            /for \(const btn of clipFilterBtns\)[\s\S]{0,200}aria-pressed/.test(renderBody),
            'render() must synchronize aria-pressed on .clip-filter'
        );
        assert(
            presetsJs.includes('clip: \'Search, filter, pin, or copy clipboard entries') &&
            renderBody.includes('clipOpen ? SCENE_HINTS.clip'),
            'render() must display the Clip Palette hint in #sceneHint when Clip Palette is active'
        );
    });

    test('docs/styles.css enforces single-line quick-switcher, responsive radial-hub, and visible expanded Island scrollbar', () => {
        assert(
            /\.quick-switcher\s*\{[\s\S]*?width:\s*max-content;[\s\S]*?max-width:/.test(stylesCss) &&
            /\.quick-switcher button\s*\{[\s\S]*?white-space:\s*nowrap;/.test(stylesCss),
            '.quick-switcher must use width: max-content, max-width, and white-space: nowrap on buttons'
        );
        assert(
            /\.radial-hub\s*\{[\s\S]*?max-width:\s*clamp\([\s\S]*?overflow:\s*hidden;/.test(stylesCss) &&
            /\.radial-hub strong\s*\{[\s\S]*?text-overflow:\s*ellipsis;/.test(stylesCss),
            '.radial-hub must use responsive clamp() sizing and ellipsis overflow'
        );
        assert(
            /\.island-shell\.is-expanded\s*\{[\s\S]*?scrollbar-width:\s*thin;/.test(stylesCss) &&
            !/\.island-shell\.is-expanded\s*\{[^}]*scrollbar-width:\s*none;/.test(stylesCss),
            '.island-shell.is-expanded must show a subtle scrollbar instead of hiding it'
        );
    });

    test('docs/app.js is a thin native ES module entrypoint composing docs/js/ modules with matching ?v= cache-busting', () => {
        const lineCount = appJs.trim().split('\n').length;
        assert(lineCount <= 150, `Expected thin docs/app.js entrypoint (<= 150 lines), got ${lineCount}`);
        const entryVersionMatch = indexHtml.match(/<script\s+type="module"\s+src="\.\/app\.js\?v=(\d+)"/);
        assert(Boolean(entryVersionMatch), 'docs/index.html must load ./app.js?v=<N> as a module');
        const version = entryVersionMatch[1];
        for (const modPath of [
            './js/presets.js',
            './js/domElements.js',
            './js/domHelpers.js',
            './js/radialWheel.js',
            './js/clipPalette.js',
            './js/managerPreview.js',
            './js/focusPreview.js',
            './js/stagePreview.js',
            './js/installSelector.js',
            './js/updatesPanel.js',
        ]) {
            assert(
                appJs.includes(`from '${modPath}?v=${version}'`),
                `docs/app.js must import ${modPath}?v=${version}`
            );
        }
    });

    test('scripts/check-docs.mjs validates split docs/js/ modules for DOM IDs, sinks, missing imports, and ?v= parity', async () => {
        const checkDocsPath = GLib.build_filenamev([ROOT_DIR, 'scripts', 'check-docs.mjs']);
        const baseHtml = [
            '<!doctype html>',
            '<html lang="en">',
            '<head>',
            '  <meta charset="utf-8">',
            '  <meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'">',
            '  <meta name="referrer" content="no-referrer">',
            '  <link rel="stylesheet" href="./styles.css">',
            '</head>',
            '<body>',
            '  <div id="root"></div>',
            '  <script type="module" src="./app.js?v=1"></script>',
            '</body>',
            '</html>',
            '',
        ].join('\n');

        async function runSplitFixture(subModuleJs, appImportSpec = './js/sub.js?v=1') {
            const tmpRoot = GLib.dir_make_tmp('nomon-docs-split-XXXXXX');
            try {
                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'index.html']), baseHtml);
                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'styles.css']), 'body { color: #fff; }\n');
                writeTmpFile(
                    GLib.build_filenamev([tmpRoot, 'docs', 'app.js']),
                    `import {run} from '${appImportSpec}';\nrun();\n`
                );
                writeTmpFile(GLib.build_filenamev([tmpRoot, 'docs', 'js', 'sub.js']), subModuleJs);
                return await execCommand(['node', checkDocsPath, tmpRoot]);
            } finally {
                removeDirRecursive(tmpRoot);
            }
        }

        const cleanRes = await runSplitFixture("export function run() { return document.getElementById('root'); }\n");
        assertEqual(cleanRes.ok, true, `Expected valid split docs fixture to pass: ${cleanRes.stderr}`);

        const missingVersionRes = await runSplitFixture(
            "export function run() { return document.getElementById('root'); }\n",
            './js/sub.js'
        );
        assertEqual(missingVersionRes.ok, false, 'check-docs.mjs must reject local imports missing ?v=');
        assert(missingVersionRes.stderr.includes('?v=1'), missingVersionRes.stderr);

        const mismatchedVersionRes = await runSplitFixture(
            "export function run() { return document.getElementById('root'); }\n",
            './js/sub.js?v=2'
        );
        assertEqual(mismatchedVersionRes.ok, false, 'check-docs.mjs must reject local imports with mismatched ?v=');
        assert(mismatchedVersionRes.stderr.includes('?v=1'), mismatchedVersionRes.stderr);

        const badDomRes = await runSplitFixture("export function run() { return document.getElementById('missingId'); }\n");
        assertEqual(badDomRes.ok, false, 'check-docs.mjs must catch broken DOM ID inside docs/js/*.js');
        assert(badDomRes.stderr.includes('docs/js/sub.js') && badDomRes.stderr.includes('missingId'), badDomRes.stderr);

        const badSinkRes = await runSplitFixture("export function run() { document.getElementById('root').innerHTML = 'x'; }\n");
        assertEqual(badSinkRes.ok, false, 'check-docs.mjs must catch dangerous innerHTML sink inside docs/js/*.js');
        assert(badSinkRes.stderr.includes('docs/js/sub.js') && badSinkRes.stderr.includes('innerHTML'), badSinkRes.stderr);

        const badImportRes = await runSplitFixture("import {nope} from './doesNotExist.js?v=1';\nexport function run() { return nope; }\n");
        assertEqual(badImportRes.ok, false, 'check-docs.mjs must catch missing local ES module imports inside docs/js/*.js');
        assert(badImportRes.stderr.includes('doesNotExist.js'), badImportRes.stderr);
    });

    test('mobile radial layout, updates panel focus/ARIA, and #expMediaPlayBtn ARIA stay compliant', () => {
        const mobileBlockMatch = stylesCss.match(/@media\s*\(max-width:\s*560px\)\s*\{([\s\S]*?)\n\}/);
        assert(Boolean(mobileBlockMatch), 'Expected @media (max-width: 560px) block in docs/styles.css');
        const mobileBlock = mobileBlockMatch[1];
        assert(
            /\.overlay-radial\s*\{[\s\S]*?padding:/.test(mobileBlock),
            '@media (max-width: 560px) must constrain .overlay-radial vertical padding'
        );
        assert(
            /\.radial-wrap\s*\{[\s\S]*?width:\s*min\(/.test(mobileBlock) &&
            /\.radial-wrap\s*\{[\s\S]*?max-height:\s*100%;/.test(mobileBlock),
            '@media (max-width: 560px) must cap .radial-wrap width and max-height'
        );
        assert(
            stylesCss.includes('.sr-only {'),
            'docs/styles.css must define .sr-only utility class'
        );

        assert(
            !/<ol[^>]*id="updatesList"[^>]*aria-live="polite"/.test(indexHtml),
            '#updatesList must not set aria-live="polite" on the entire list container'
        );
        assert(
            /<p[^>]*class="sr-only"[^>]*id="updatesStatus"[^>]*role="status"[^>]*aria-live="polite"/.test(indexHtml),
            'docs/index.html must include #updatesStatus sr-only live status region'
        );

        const renderUpdatesBody = extractFunctionBody(updatesPanelJs, 'renderUpdatesList', 'docs/js/updatesPanel.js');
        assert(
            renderUpdatesBody.includes("firstNewItem.setAttribute('tabindex', '-1')") &&
            renderUpdatesBody.includes('firstNewItem.focus()') &&
            renderUpdatesBody.indexOf('firstNewItem.focus()') < renderUpdatesBody.indexOf('moreRow.remove()'),
            'updatesPanel.js must focus the first newly appended .update-item before removing moreRow on final batch'
        );
        assert(
            renderUpdatesBody.includes('moveFocusOnFinal: false') &&
            renderUpdatesBody.includes('#updatesStatus'),
            'updatesPanel.js must avoid stealing focus on scroll and announce subsequent batch counts via #updatesStatus'
        );

        assert(
            /<button[^>]*id="expMediaPlayBtn"[^>]*aria-pressed="true"[^>]*aria-label="Pause media"/.test(indexHtml),
            '#expMediaPlayBtn must declare initial aria-pressed="true" and aria-label="Pause media"'
        );
        const renderStageBody = extractFunctionBody(stagePreviewJs, 'render', 'docs/js/stagePreview.js');
        assert(
            renderStageBody.includes("expMediaPlayBtn.setAttribute('aria-pressed'") &&
            renderStageBody.includes("expMediaPlayBtn.setAttribute('aria-label'") &&
            renderStageBody.includes("'Pause media'") &&
            renderStageBody.includes("'Play media'"),
            'stagePreview.js render() must synchronize aria-pressed, aria-label, and title on #expMediaPlayBtn'
        );
    });
});
