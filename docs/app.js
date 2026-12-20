/**
 * docs/app.js
 *
 * Faithful, zero-dependency interactive controller replicating the real Nomon
 * extensions: Island, Inset (BSP), File (5-slice annular SVG radial wheel with
 * outer sub-arcs), Clip (searchable/filterable clipboard palette with incognito
 * mode & pin), and Focus (companion capsule, integrated pill, auto-DND, and
 * strict fullscreen / micro-capsule hiding).
 */

const FOCUS_SEC = 25 * 60;
const BREAK_SEC = 5 * 60;

const SCENE_HINTS = {
    focus: 'Click the timer to start, or click the bar to expand all controls.',
    workspace: 'Inset tiles windows cleanly between Nomon Island and the dock (micro-capsule paused).',
    tools: 'Hover Convert, Compress, or Archive for sub-arcs — or switch to Clip Palette.',
    manager: 'Select any extension to preview it, toggle it on or off, or run quality checks.',
    fullscreen: 'Inset off & fullscreen: dock hides, Focus hides, and Island rests as a micro-capsule.',
};

const MANAGER_EXTS = [
    {id: 'island', name: 'Island', uuid: 'island@nomon.local', enabled: true, desc: 'Floating obsidian top bar with workspaces, media, notifications, quick controls, and micro-capsule mode.', preview: 'island'},
    {id: 'inset', name: 'Inset', uuid: 'inset@nomon.local', enabled: true, desc: 'Automatic BSP tiling and maximized window padding with custom gaps and smart dock clearance.', preview: 'inset'},
    {id: 'file', name: 'File', uuid: 'file@nomon.local', enabled: true, desc: 'Cursor radial wheel for non-destructive Convert, Clean, Compress, Archive, and SHA-256 checksums.', preview: 'file'},
    {id: 'clip', name: 'Clip', uuid: 'clip@nomon.local', enabled: true, desc: 'Local clipboard palette with search, filters, pinned snippets, incognito mode, and color swatches.', preview: 'clip'},
    {id: 'focus', name: 'Focus', uuid: 'focus@nomon.local', enabled: true, desc: 'Pomodoro timer with companion capsule or integrated Island mode, auto DND, and GTK 4 stats app.', preview: 'focus'},
];

const FILE_SLICES = [
    {id: 'convert', label: 'Convert', subs: ['PNG', 'JPG', 'WEBP', 'PDF']},
    {id: 'clean', label: 'Clean', subs: null},
    {id: 'compress', label: 'Compress', subs: ['Web', '50%', '1920px']},
    {id: 'archive', label: 'Archive', subs: ['ZIP', 'TAR.ZST']},
    {id: 'sha256', label: 'SHA-256', subs: null},
];

let clipEntries = [
    {id: 1, kind: 'link', text: 'https://gnome.org/design', meta: 'Pinned · gnome.org · 24 B', pinned: true},
    {id: 2, kind: 'color', text: '#78aeed', color: '#78aeed', meta: 'Color · 7 B', pinned: false},
    {id: 3, kind: 'text', text: 'Saturday train departs at 09:40', meta: 'Text · 31 B', pinned: false},
    {id: 4, kind: 'image', text: 'harbor-dusk.png', meta: 'PNG · 148 KB', pinned: false},
];

const state = {
    scene: 'focus',
    expanded: false,
    micro: false,
    fullscreen: false,
    inset: false,
    workspace: 1,
    dnd: false,
    nightLight: false,
    mediaPlaying: true,
    notifCount: 1,
    quickTool: 'radial', // 'radial' | 'clip'
    activeRadialParent: null,
    clipFilter: 'all',
    clipQuery: '',
    clipIncognito: false,
    selectedClipId: 1,
    focusMode: 'companion', // 'companion' | 'integrated'
    focusPhase: 'focus', // 'focus' | 'break'
    focusStatus: 'idle', // 'idle' | 'running' | 'paused'
    focusRemaining: FOCUS_SEC,
    selectedMgrId: 'island',
};

let tickTimer = 0;
let toastTimer = 0;
let radialHubTimer = 0;

const stage = document.getElementById('stage');
const stageToast = document.getElementById('stageToast');
const sceneHint = document.getElementById('sceneHint');
const islandShell = document.getElementById('islandShell');
const islandCompactBtn = document.getElementById('islandCompactBtn');
const islandMicroBtn = document.getElementById('islandMicroBtn');
const islandCloseBtn = document.getElementById('islandCloseBtn');
const compactWsNum = document.getElementById('compactWsNum');
const compactNotifWrap = document.getElementById('compactNotifWrap');
const compactDndIcon = document.getElementById('compactDndIcon');
const islandClock = document.getElementById('islandClock');
const expandedDate = document.getElementById('expandedDate');
const islandInlineFocus = document.getElementById('islandInlineFocus');
const inlineFocusDot = document.getElementById('inlineFocusDot');
const inlineFocusTime = document.getElementById('inlineFocusTime');

const expDndBtn = document.getElementById('expDndBtn');
const expNightBtn = document.getElementById('expNightBtn');
const expQuickToolsBtn = document.getElementById('expQuickToolsBtn');
const expInsetBtn = document.getElementById('expInsetBtn');
const expAutoTileBtn = document.getElementById('expAutoTileBtn');
const expandedFocusToggle = document.getElementById('expandedFocusToggle');
const expandedFocusSkip = document.getElementById('expandedFocusSkip');
const expandedFocusMode = document.getElementById('expandedFocusMode');
const modeToggleIconBtn = document.getElementById('modeToggleIconBtn');
const expVolumeRange = document.getElementById('expVolumeRange');
const expVolumeText = document.getElementById('expVolumeText');
const expNotifCard = document.getElementById('expNotifCard');
const expNotifCount = document.getElementById('expNotifCount');
const expNotifRow = document.getElementById('expNotifRow');
const expClearNotifBtn = document.getElementById('expClearNotifBtn');
const expDismissNotifBtn = document.getElementById('expDismissNotifBtn');
const expMediaPlayBtn = document.getElementById('expMediaPlayBtn');
const gnomeMusicStatus = document.getElementById('gnomeMusicStatus');
const gnomePlayCircle = document.getElementById('gnomePlayCircle');

const managerOverlay = document.getElementById('managerOverlay');
const mgrList = document.getElementById('mgrList');
const mgrDetailTitle = document.getElementById('mgrDetailTitle');
const mgrDetailId = document.getElementById('mgrDetailId');
const mgrDetailStatus = document.getElementById('mgrDetailStatus');
const mgrPreviewBox = document.getElementById('mgrPreviewBox');
const mgrDetailDesc = document.getElementById('mgrDetailDesc');
const mgrToggleBtn = document.getElementById('mgrToggleBtn');
const mgrPrefsBtn = document.getElementById('mgrPrefsBtn');
const mgrCheckBtn = document.getElementById('mgrCheckBtn');

const focusCapsule = document.getElementById('focusCapsule');
const capsuleOpenBtn = document.getElementById('capsuleOpenBtn');
const capsuleFocusDot = document.getElementById('capsuleFocusDot');
const capsuleFocusTime = document.getElementById('capsuleFocusTime');
const capsuleToggleBtn = document.getElementById('capsuleToggleBtn');
const capsuleToggleIcon = document.getElementById('capsuleToggleIcon');
const capsuleSkipBtn = document.getElementById('capsuleSkipBtn');
const paneFocusTime = document.getElementById('paneFocusTime');
const dockFocusItem = document.getElementById('dockFocusItem');

const radialOverlay = document.getElementById('radialOverlay');
const radialSvg = document.getElementById('radialSvg');
const radialHubSub = document.getElementById('radialHubSub');

const clipOverlay = document.getElementById('clipOverlay');
const clipSearchInput = document.getElementById('clipSearchInput');
const clipIncognitoBtn = document.getElementById('clipIncognitoBtn');
const clipIncognitoBanner = document.getElementById('clipIncognitoBanner');
const clipClearBtn = document.getElementById('clipClearBtn');
const clipList = document.getElementById('clipList');
const clipFilterBtns = Array.from(document.querySelectorAll('.clip-filter'));

const quickSwitcher = document.getElementById('quickSwitcher');
const quickRadialBtn = document.getElementById('quickRadialBtn');
const quickClipBtn = document.getElementById('quickClipBtn');
const sceneTabs = Array.from(document.querySelectorAll('.scene-tab'));
const expWsBtns = Array.from(document.querySelectorAll('.exp-ws-btn'));

const ICON_PLAY = '<path d="M4.5 2.5l9 5.5-9 5.5V2.5z"/>';
const ICON_PAUSE = '<rect x="3.5" y="2.5" width="3" height="11" rx="0.9"/><rect x="9.5" y="2.5" width="3" height="11" rx="0.9"/>';

function formatMMSS(totalSec) {
    const safe = Math.max(0, Math.round(totalSec));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function showToast(message) {
    stageToast.textContent = message;
    stageToast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        stageToast.classList.remove('is-visible');
    }, 1800);
}

function updateClock() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    islandClock.textContent = `${hh}:${mm}`;
    const datePart = now.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
    });
    expandedDate.textContent = `${datePart} · ${hh}:${mm}`;
}

/* --- Real SVG Annular Radial Wheel Builder (matches extensions/file/ 456×456 geometry) --- */
const SVG_NS = 'http://www.w3.org/2000/svg';
const CX = 228;
const CY = 228;

function polar(r, angle) {
    return [CX + r * Math.cos(angle), CY + r * Math.sin(angle)];
}

function wedgePath(rIn, rOut, a0, a1) {
    const [x0, y0] = polar(rOut, a0);
    const [x1, y1] = polar(rOut, a1);
    const [x2, y2] = polar(rIn, a1);
    const [x3, y3] = polar(rIn, a0);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rOut} ${rOut} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rIn} ${rIn} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

function renderRadialWheel() {
    radialSvg.textContent = '';
    const count = FILE_SLICES.length;
    const step = (Math.PI * 2) / count;
    const startBase = -Math.PI / 2;
    const halfGap = 0.02;

    FILE_SLICES.forEach((slice, i) => {
        const a0 = startBase + i * step + halfGap;
        const a1 = startBase + (i + 1) * step - halfGap;
        const mid = (a0 + a1) / 2;
        const isParentOpen = state.activeRadialParent === slice.id;

        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', `radial-slice${isParentOpen ? ' is-parent-open' : ''}`);
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', wedgePath(38, 129, a0, a1));
        g.appendChild(path);

        const [tx, ty] = polar(88, mid);
        const text = document.createElementNS(SVG_NS, 'text');
        text.setAttribute('x', tx.toFixed(1));
        text.setAttribute('y', ty.toFixed(1));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'central');
        text.textContent = slice.label;
        g.appendChild(text);

        if (slice.subs) {
            const [dx, dy] = polar(120, mid);
            const dot = document.createElementNS(SVG_NS, 'circle');
            dot.setAttribute('class', 'radial-subdot');
            dot.setAttribute('cx', dx.toFixed(1));
            dot.setAttribute('cy', dy.toFixed(1));
            dot.setAttribute('r', '2.2');
            g.appendChild(dot);
        }

        g.addEventListener('mouseenter', () => {
            if (slice.subs && state.activeRadialParent !== slice.id) {
                state.activeRadialParent = slice.id;
                renderRadialWheel();
            }
        });
        g.addEventListener('click', event => {
            event.stopPropagation();
            if (slice.subs) {
                state.activeRadialParent = isParentOpen ? null : slice.id;
                renderRadialWheel();
            } else {
                showToast(`${slice.label} applied to sample-image.png`);
                radialHubSub.textContent = `${slice.label} complete`;
                window.clearTimeout(radialHubTimer);
                radialHubTimer = window.setTimeout(() => {
                    radialHubSub.textContent = 'Esc to cancel';
                }, 1200);
            }
        });
        radialSvg.appendChild(g);

        // Outer sub-arc ring (r=140–204)
        if (slice.subs && isParentOpen) {
            const subSpan = Math.min(Math.PI / 5.4, (Math.PI * 0.92) / slice.subs.length);
            const subGap = 0.032;
            const totalSpan = slice.subs.length * subSpan;
            const subStart = mid - totalSpan / 2;

            slice.subs.forEach((subLabel, j) => {
                const sa0 = subStart + j * subSpan + subGap / 2;
                const sa1 = subStart + (j + 1) * subSpan - subGap / 2;
                const smid = (sa0 + sa1) / 2;

                const sg = document.createElementNS(SVG_NS, 'g');
                sg.setAttribute('class', 'radial-sub');
                const sp = document.createElementNS(SVG_NS, 'path');
                sp.setAttribute('d', wedgePath(140, 204, sa0, sa1));
                sg.appendChild(sp);

                const [stx, sty] = polar(172, smid);
                const st = document.createElementNS(SVG_NS, 'text');
                st.setAttribute('x', stx.toFixed(1));
                st.setAttribute('y', sty.toFixed(1));
                st.setAttribute('text-anchor', 'middle');
                st.setAttribute('dominant-baseline', 'central');
                st.textContent = subLabel;
                sg.appendChild(st);

                sg.addEventListener('click', event => {
                    event.stopPropagation();
                    showToast(`${slice.label} → ${subLabel} saved as sample-image_edited`);
                });
                radialSvg.appendChild(sg);
            });
        }
    });
}

/* --- Real Nomon Clip List Renderer --- */
function kindIconSvg(kind) {
    if (kind === 'link')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.5 9.5l3-3M5 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l2-2A2.5 2.5 0 0 1 6 7M11 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-2 2A2.5 2.5 0 0 1 10 9"/></svg>';
    if (kind === 'image')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.5" cy="6" r="1.1"/><path d="M2.5 11.5l3.2-3 2.8 2.4 2.2-1.8 2.8 2.4"/></svg>';
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h6.5"/></svg>';
}

function renderClipList() {
    const q = state.clipQuery.trim().toLowerCase();
    const filtered = clipEntries.filter(item => {
        if (state.clipFilter === 'pinned' && !item.pinned)
            return false;
        if (state.clipFilter !== 'all' && state.clipFilter !== 'pinned' && item.kind !== state.clipFilter)
            return false;
        if (q && !item.text.toLowerCase().includes(q) && !item.meta.toLowerCase().includes(q))
            return false;
        return true;
    });

    clipList.textContent = '';
    if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'clip-empty';
        empty.textContent = 'No clipboard entries match.';
        clipList.appendChild(empty);
        return;
    }

    for (const item of filtered) {
        const row = document.createElement('div');
        row.className = `clip-row${item.id === state.selectedClipId ? ' is-selected' : ''}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(item.id === state.selectedClipId));

        if (item.kind === 'color') {
            const swatch = document.createElement('span');
            swatch.className = 'clip-swatch';
            swatch.style.backgroundColor = item.color;
            row.appendChild(swatch);
        } else {
            const icon = document.createElement('span');
            icon.className = 'clip-lead-icon';
            icon.innerHTML = kindIconSvg(item.kind);
            row.appendChild(icon);
        }

        const textWrap = document.createElement('div');
        textWrap.className = 'clip-text';
        const preview = document.createElement('div');
        preview.className = 'clip-preview';
        preview.textContent = item.text;
        const meta = document.createElement('div');
        meta.className = 'clip-meta';
        meta.textContent = item.meta;
        textWrap.appendChild(preview);
        textWrap.appendChild(meta);
        row.appendChild(textWrap);

        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = `clip-row-btn${item.pinned ? ' is-pinned' : ''}`;
        pinBtn.title = item.pinned ? 'Unpin' : 'Pin';
        pinBtn.setAttribute('aria-label', item.pinned ? 'Unpin entry' : 'Pin entry');
        pinBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2.5l4 4-3 1-3 3-1 3-3-3 3-1 3-3z"/></svg>';
        pinBtn.addEventListener('click', event => {
            event.stopPropagation();
            item.pinned = !item.pinned;
            item.meta = item.pinned
                ? `Pinned · ${item.meta.replace(/^Pinned · /, '')}`
                : item.meta.replace(/^Pinned · /, '');
            renderClipList();
        });
        row.appendChild(pinBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'clip-row-btn';
        delBtn.title = 'Delete';
        delBtn.setAttribute('aria-label', 'Delete entry');
        delBtn.textContent = '×';
        delBtn.addEventListener('click', event => {
            event.stopPropagation();
            clipEntries = clipEntries.filter(e => e.id !== item.id);
            renderClipList();
        });
        row.appendChild(delBtn);

        row.addEventListener('click', () => {
            state.selectedClipId = item.id;
            renderClipList();
            showToast(`Copied "${item.text}"`);
        });

        clipList.appendChild(row);
    }
}

/* --- Focus Timer & Scene State --- */
function ensureTicker() {
    if (state.focusStatus === 'running' && !tickTimer) {
        tickTimer = window.setInterval(() => {
            if (state.focusStatus !== 'running')
                return;
            state.focusRemaining -= 1;
            if (state.focusRemaining <= 0)
                skipPhase();
            render();
        }, 1000);
    } else if (state.focusStatus !== 'running' && tickTimer) {
        window.clearInterval(tickTimer);
        tickTimer = 0;
    }
}

function toggleFocus() {
    state.focusStatus = state.focusStatus === 'running' ? 'paused' : 'running';
    ensureTicker();
    render();
}

function skipPhase() {
    if (state.focusPhase === 'focus') {
        state.focusPhase = 'break';
        state.focusRemaining = BREAK_SEC;
    } else {
        state.focusPhase = 'focus';
        state.focusRemaining = FOCUS_SEC;
    }
    state.focusStatus = 'paused';
    ensureTicker();
    render();
}

function renderManager() {
    mgrList.textContent = '';
    for (const ext of MANAGER_EXTS) {
        const row = document.createElement('div');
        row.className = `mgr-row${ext.id === state.selectedMgrId ? ' is-selected' : ''}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(ext.id === state.selectedMgrId));

        const name = document.createElement('span');
        name.className = 'mgr-row-name';
        name.textContent = ext.name;
        row.appendChild(name);

        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'mgr-switch';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(ext.enabled));
        sw.setAttribute('aria-label', `Toggle ${ext.name}`);
        sw.addEventListener('click', event => {
            event.stopPropagation();
            ext.enabled = !ext.enabled;
            showToast(`${ext.name} ${ext.enabled ? 'enabled' : 'disabled'}`);
            renderManager();
        });
        row.appendChild(sw);

        row.addEventListener('click', () => {
            state.selectedMgrId = ext.id;
            renderManager();
        });
        mgrList.appendChild(row);
    }

    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId) || MANAGER_EXTS[0];
    mgrDetailTitle.textContent = active.name;
    mgrDetailId.textContent = active.uuid;
    mgrDetailStatus.textContent = active.enabled ? 'Active' : 'Disabled';
    mgrDetailStatus.classList.toggle('is-off', !active.enabled);
    mgrDetailDesc.textContent = active.desc;
    mgrToggleBtn.textContent = active.enabled ? 'Disable' : 'Enable';

    mgrPreviewBox.textContent = '';
    if (active.preview === 'island' || active.preview === 'focus') {
        const pill = document.createElement('div');
        pill.className = 'mgr-mini-pill';
        const dot = document.createElement('span');
        dot.className = 'mgr-mini-dot';
        pill.appendChild(dot);
        pill.appendChild(document.createTextNode(active.preview === 'focus' ? '18:52  |  25:00' : '1 · 18:52 · 100%'));
        mgrPreviewBox.appendChild(pill);
    } else if (active.preview === 'inset') {
        const tiles = document.createElement('div');
        tiles.className = 'mgr-mini-tiles';
        tiles.appendChild(document.createElement('span'));
        tiles.appendChild(document.createElement('span'));
        mgrPreviewBox.appendChild(tiles);
    } else {
        const card = document.createElement('div');
        card.className = 'mgr-mini-card';
        card.textContent = active.preview === 'file'
            ? 'Convert · Clean · Compress · Archive · SHA-256'
            : 'Search clipboard & snippets…';
        mgrPreviewBox.appendChild(card);
    }
}

function applyScene(id, options = {}) {
    state.scene = id;
    state.expanded = false;
    state.micro = false;
    state.fullscreen = false;
    state.inset = false;

    if (id === 'workspace') {
        state.inset = true;
    } else if (id === 'tools') {
        state.quickTool = options.tool === 'clip' ? 'clip' : 'radial';
        if (state.quickTool === 'radial')
            state.activeRadialParent = 'convert';
    } else if (id === 'fullscreen') {
        state.fullscreen = true;
        state.micro = true;
    } else if (id === 'focus' && options.autoStart) {
        state.focusMode = 'companion';
        state.focusStatus = 'running';
        ensureTicker();
    }

    render();
}

function setOverlayInteractivity(el, open) {
    el.setAttribute('aria-hidden', String(!open));
    if (open)
        el.removeAttribute('inert');
    else
        el.setAttribute('inert', '');
}

function render() {
    const timeText = formatMMSS(state.focusRemaining);
    const isBreak = state.focusPhase === 'break';
    const isPaused = state.focusStatus === 'paused';
    const isRunning = state.focusStatus === 'running';
    const isToolsScene = state.scene === 'tools';
    const radialOpen = isToolsScene && state.quickTool === 'radial';
    const clipOpen = isToolsScene && state.quickTool === 'clip';
    const autoDndOn = state.dnd || (isRunning && !isBreak);

    // Island modes
    islandShell.classList.toggle('is-expanded', state.expanded);
    islandShell.classList.toggle('is-micro', state.micro && !state.expanded);
    islandCompactBtn.setAttribute('aria-expanded', String(state.expanded));

    compactWsNum.textContent = String(state.workspace);
    compactNotifWrap.classList.toggle('is-clear', state.notifCount === 0);
    compactDndIcon.classList.toggle('is-visible', autoDndOn);

    for (const btn of expWsBtns) {
        const active = Number(btn.dataset.ws) === state.workspace;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    }

    expDndBtn.classList.toggle('is-active', autoDndOn);
    expDndBtn.setAttribute('aria-pressed', String(autoDndOn));
    expNightBtn.classList.toggle('is-active', state.nightLight);
    expNightBtn.setAttribute('aria-pressed', String(state.nightLight));
    expAutoTileBtn.classList.toggle('is-active', state.inset);
    expAutoTileBtn.setAttribute('aria-pressed', String(state.inset));

    expNotifCard.style.display = state.notifCount > 0 ? '' : 'none';
    expNotifCount.textContent = `Notifications (${state.notifCount})`;
    expNotifRow.style.display = state.notifCount > 0 ? '' : 'none';

    // Stage modes
    stage.classList.toggle('is-fullscreen', state.fullscreen);
    stage.classList.toggle('is-inset', state.inset && !state.fullscreen);
    dockFocusItem?.classList.toggle('is-running', state.inset || isRunning || isPaused);

    // Media play/pause sync across Island and GNOME Music
    const mediaIcon = state.mediaPlaying ? ICON_PAUSE : ICON_PLAY;
    expMediaPlayBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">${mediaIcon}</svg>`;
    gnomePlayCircle.innerHTML = `<svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">${mediaIcon}</svg>`;
    gnomeMusicStatus.textContent = `Ambient Tapes · ${state.mediaPlaying ? 'Playing' : 'Paused'}`;

    // Overlays
    const managerOpen = state.scene === 'manager';
    managerOverlay.classList.toggle('is-open', managerOpen);
    setOverlayInteractivity(managerOverlay, managerOpen);
    if (managerOpen)
        renderManager();

    radialOverlay.classList.toggle('is-open', radialOpen);
    setOverlayInteractivity(radialOverlay, radialOpen);
    if (radialOpen)
        renderRadialWheel();

    clipOverlay.classList.toggle('is-open', clipOpen);
    clipOverlay.classList.toggle('has-incognito', state.clipIncognito);
    setOverlayInteractivity(clipOverlay, clipOpen);
    clipIncognitoBtn.classList.toggle('is-active', state.clipIncognito);
    clipIncognitoBtn.setAttribute('aria-pressed', String(state.clipIncognito));
    clipIncognitoBanner.classList.toggle('is-visible', state.clipIncognito);
    if (clipOpen)
        renderClipList();

    quickSwitcher.classList.toggle('is-visible', isToolsScene);
    if (isToolsScene)
        quickSwitcher.removeAttribute('inert');
    else
        quickSwitcher.setAttribute('inert', '');

    quickRadialBtn.classList.toggle('is-active', state.quickTool === 'radial');
    quickRadialBtn.setAttribute('aria-pressed', String(state.quickTool === 'radial'));
    quickClipBtn.classList.toggle('is-active', state.quickTool === 'clip');
    quickClipBtn.setAttribute('aria-pressed', String(state.quickTool === 'clip'));

    // Companion Focus capsule strictly hidden in fullscreen, micro-capsule, or integrated mode
    const showCompanionCapsule =
        state.focusMode === 'companion' &&
        !state.fullscreen &&
        !state.micro;
    focusCapsule.classList.toggle('is-hidden', !showCompanionCapsule);
    focusCapsule.classList.toggle('is-paused', isPaused);
    setOverlayInteractivity(focusCapsule, showCompanionCapsule);

    // Inline Focus inside Island (integrated mode)
    const showInlineFocus = state.focusMode === 'integrated' && (isRunning || isPaused);
    islandInlineFocus.classList.toggle('is-visible', showInlineFocus);

    for (const dot of [inlineFocusDot, capsuleFocusDot]) {
        dot.classList.toggle('is-break', isBreak);
        dot.classList.toggle('is-paused', isPaused);
    }

    inlineFocusTime.textContent = timeText;
    capsuleFocusTime.textContent = timeText;
    paneFocusTime.textContent = timeText;
    capsuleToggleIcon.innerHTML = isRunning ? ICON_PAUSE : ICON_PLAY;
    expandedFocusToggle.textContent = `${isBreak ? 'Break' : 'Focus'} · ${timeText}`;
    expandedFocusToggle.classList.toggle('is-active', isRunning);
    expandedFocusMode.textContent = state.focusMode === 'companion' ? 'Side' : 'Inline';

    // Scene tabs & hint
    for (const tab of sceneTabs)
        tab.setAttribute('aria-selected', String(tab.dataset.scene === state.scene));

    sceneHint.textContent = state.expanded
        ? 'Try Auto-Tile, Do Not Disturb, or switch Focus between Side and Inline.'
        : (SCENE_HINTS[state.scene] || SCENE_HINTS.focus);
}

// Event bindings
islandCompactBtn.addEventListener('click', () => {
    state.expanded = true;
    state.micro = false;
    render();
});
islandMicroBtn.addEventListener('click', () => applyScene('focus'));
islandCloseBtn.addEventListener('click', () => {
    state.expanded = false;
    render();
});

for (const btn of expWsBtns) {
    btn.addEventListener('click', () => {
        state.workspace = Number(btn.dataset.ws);
        render();
    });
}
expDndBtn.addEventListener('click', () => {
    state.dnd = !state.dnd;
    render();
});
expNightBtn.addEventListener('click', () => {
    state.nightLight = !state.nightLight;
    render();
});
expQuickToolsBtn.addEventListener('click', () => applyScene('tools', {tool: 'radial'}));
expInsetBtn.addEventListener('click', () => {
    state.inset = false;
    showToast('Maximized padding active');
    render();
});
expAutoTileBtn.addEventListener('click', () => {
    state.inset = !state.inset;
    state.scene = state.inset ? 'workspace' : 'focus';
    render();
});
expVolumeRange.addEventListener('input', () => {
    expVolumeText.textContent = `${expVolumeRange.value}%`;
});
expClearNotifBtn.addEventListener('click', () => {
    state.notifCount = 0;
    render();
});
expDismissNotifBtn.addEventListener('click', () => {
    state.notifCount = 0;
    render();
});
expMediaPlayBtn.addEventListener('click', () => {
    state.mediaPlaying = !state.mediaPlaying;
    render();
});
mgrToggleBtn.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    if (!active)
        return;
    active.enabled = !active.enabled;
    showToast(`${active.name} ${active.enabled ? 'enabled' : 'disabled'}`);
    renderManager();
});
mgrPrefsBtn.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    showToast(`Opened ${active?.name || 'Nomon'} preferences`);
});
mgrCheckBtn.addEventListener('click', () => {
    showToast('make check passed — 0 errors, 0 warnings');
});

function toggleFocusDisplayMode() {
    state.focusMode = state.focusMode === 'companion' ? 'integrated' : 'companion';
    if (state.focusMode === 'integrated' && state.focusStatus === 'idle') {
        state.focusStatus = 'running';
        ensureTicker();
    }
    showToast(`Focus display: ${state.focusMode === 'companion' ? 'Companion capsule' : 'Integrated in Island'}`);
    render();
}

capsuleOpenBtn.addEventListener('click', toggleFocus);
capsuleToggleBtn.addEventListener('click', toggleFocus);
capsuleSkipBtn.addEventListener('click', skipPhase);
expandedFocusToggle.addEventListener('click', toggleFocus);
expandedFocusSkip.addEventListener('click', skipPhase);
expandedFocusMode.addEventListener('click', toggleFocusDisplayMode);
modeToggleIconBtn.addEventListener('click', toggleFocusDisplayMode);

// Clip controls
clipSearchInput.addEventListener('input', () => {
    state.clipQuery = clipSearchInput.value;
    renderClipList();
});
clipIncognitoBtn.addEventListener('click', () => {
    state.clipIncognito = !state.clipIncognito;
    render();
});
clipClearBtn.addEventListener('click', () => {
    clipEntries = clipEntries.filter(e => e.pinned);
    renderClipList();
    showToast('Cleared unpinned entries');
});
for (const btn of clipFilterBtns) {
    btn.addEventListener('click', () => {
        state.clipFilter = btn.dataset.clipFilter;
        for (const other of clipFilterBtns)
            other.classList.toggle('is-active', other === btn);
        renderClipList();
    });
}

// Quick Tools switcher
quickRadialBtn.addEventListener('click', () => {
    state.quickTool = 'radial';
    state.activeRadialParent = 'convert';
    render();
});
quickClipBtn.addEventListener('click', () => {
    state.quickTool = 'clip';
    render();
});

radialOverlay.addEventListener('click', event => {
    if (event.target === radialOverlay)
        applyScene('focus');
});

for (const tab of sceneTabs)
    tab.addEventListener('click', () => applyScene(tab.dataset.scene));

document.addEventListener('keydown', event => {
    if (event.key !== 'Escape')
        return;
    if (state.expanded) {
        state.expanded = false;
        render();
    } else if (state.scene === 'tools' || state.scene === 'manager' || state.fullscreen || state.micro) {
        applyScene('focus');
    }
});

for (const btn of document.querySelectorAll('[data-try]')) {
    btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-try');
        if (target === 'island') {
            applyScene('focus');
            state.expanded = true;
            render();
        } else if (target === 'workspace') {
            applyScene('workspace');
        } else if (target === 'file' || target === 'tools') {
            applyScene('tools', {tool: 'radial'});
        } else if (target === 'clip') {
            applyScene('tools', {tool: 'clip'});
        } else if (target === 'manager') {
            applyScene('manager');
        } else if (target === 'fullscreen') {
            applyScene('fullscreen');
        } else if (target === 'focus') {
            applyScene('focus', {autoStart: true});
        }
        window.scrollTo({top: 0, behavior: 'smooth'});
    });
}

for (const btn of document.querySelectorAll('[data-copy]')) {
    btn.addEventListener('click', async () => {
        const text = btn.getAttribute('data-copy') || '';
        const original = btn.textContent;
        try {
            await navigator.clipboard.writeText(text);
            btn.textContent = 'Copied';
            btn.classList.add('is-copied');
            window.setTimeout(() => {
                btn.textContent = original;
                btn.classList.remove('is-copied');
            }, 1400);
        } catch {
            btn.textContent = 'Failed';
            window.setTimeout(() => {
                btn.textContent = original;
            }, 1200);
        }
    });
}

updateClock();
window.setInterval(updateClock, 30_000);
render();
