/**
 * tests/docsA11y.test.js
 *
 * Automated static and contract tests for keyboard accessibility and ARIA
 * semantics of the interactive preview components (#mgrList, #clipList,
 * and #radialSvg) on the Nomon documentation website.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {assert, describe, test} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

function readRepoFile(...segments) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, ...segments]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function extractFunctionBody(source, fnName) {
    const start = source.indexOf(`function ${fnName}(`);
    assert(start >= 0, `Expected function ${fnName} in docs/app.js`);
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

        const renderManagerBody = extractFunctionBody(appJs, 'renderManager');
        const renderClipListBody = extractFunctionBody(appJs, 'renderClipList');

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
        const body = extractFunctionBody(appJs, 'renderManager');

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
        const body = extractFunctionBody(appJs, 'renderClipList');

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
        const body = extractFunctionBody(appJs, 'renderRadialWheel');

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
                match[1].includes('Eight GNOME Shell extensions'),
                `${label} must advertise Eight GNOME Shell extensions`
            );
            assert(
                /touchpad/i.test(match[1]),
                `${label} must mention touchpad controls`
            );
        }

        const managerExtsMatch = appJs.match(/const MANAGER_EXTS = \[([\s\S]*?)\];/);
        assert(Boolean(managerExtsMatch), 'Expected MANAGER_EXTS in docs/app.js');
        const managerExtsBlock = managerExtsMatch[1];
        assert(
            !/name:\s*'[^']*\(Experimental\)'/.test(managerExtsBlock),
            'docs/app.js MANAGER_EXTS names must not duplicate (Experimental) suffix'
        );
        assert(
            /id:\s*'salah',\s*name:\s*'Salah',\s*badge:\s*'Experimental'/.test(managerExtsBlock),
            'docs/app.js MANAGER_EXTS must render Salah with an Experimental badge'
        );
        assert(
            /id:\s*'touchpad',\s*name:\s*'Touchpad',\s*badge:\s*'Beta · Experimental'/.test(managerExtsBlock),
            'docs/app.js MANAGER_EXTS must render Touchpad with a Beta · Experimental badge'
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
        const candidateBody = extractFunctionBody(appJs, 'isFocusableCandidate');
        const restoreBody = extractFunctionBody(appJs, 'restoreFocusSafely');
        const openFocusBody = extractFunctionBody(appJs, 'openFocusApp');
        const closeFocusBody = extractFunctionBody(appJs, 'closeFocusApp');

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
            appJs.includes('fappCloseBtn.addEventListener(\'click\', closeFocusApp)'),
            '#fappCloseBtn must restore focus via closeFocusApp'
        );
        assert(
            /mgrCloseBtn\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?applyScene\('focus'\);[\s\S]*?restoreFocusSafely\(getActiveSceneTab\(\),\s*islandCompactBtn\);/.test(appJs),
            '#mgrCloseBtn must restore focus to the active .scene-tab after closing Manager'
        );
        assert(
            /islandCloseBtn\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?render\(\);[\s\S]*?restoreFocusSafely\(returnTarget,\s*islandCompactBtn,\s*getActiveSceneTab\(\)\);/.test(appJs),
            '#islandCloseBtn must restore focus to #islandCompactBtn after closing expanded Island'
        );
        assert(
            /document\.addEventListener\('keydown'[\s\S]*?event\.key !== 'Escape'[\s\S]*?restoreFocusSafely\(fappTagTrigger,\s*fappCloseBtn\)[\s\S]*?closeFocusApp\(\)[\s\S]*?restoreFocusSafely\(returnTarget,\s*islandCompactBtn,\s*getActiveSceneTab\(\)\)[\s\S]*?restoreFocusSafely\(getActiveSceneTab\(\),\s*islandCompactBtn\)/.test(appJs),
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

        const renderBody = extractFunctionBody(appJs, 'render');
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
            /fappTabsList[\s\S]*?ArrowRight[\s\S]*?ArrowLeft[\s\S]*?Home[\s\S]*?End/.test(appJs),
            'fapp-switcher must handle ArrowLeft, ArrowRight, Home, and End keyboard navigation'
        );
    });

    test('#fappTagList supports ArrowUp/ArrowDown/Home/End keyboard navigation and aria-pressed groups stay synchronized', () => {
        const dropdownBody = extractFunctionBody(appJs, 'renderFocusTagDropdown');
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

        const renderBody = extractFunctionBody(appJs, 'render');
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
            appJs.includes('clip: \'Search, filter, pin, or copy clipboard entries') &&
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
});
