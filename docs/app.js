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
const SHORT_BREAK_SEC = 5 * 60;
const LONG_BREAK_SEC = 15 * 60;
const RING_CIRC = 477.52;

const MEDIA_TRACKS = [
    {title: 'Still Water', artist: 'Ambient Tapes'},
    {title: 'North Fog', artist: 'Field Recordings'},
];

const DEFAULT_PILL_ITEMS = [
    {id: 'workspace', label: 'Workspace', on: true},
    {id: 'media', label: 'Media', on: true},
    {id: 'clock', label: 'Clock', on: true},
    {id: 'notifications', label: 'Notifications', on: true},
    {id: 'battery', label: 'Battery', on: true},
];

const SCENE_HINTS = {
    focus: 'Click the timer to start, or click the bar to expand all controls.',
    workspace: 'Inset tiles windows cleanly between Nomon Island and the dock (micro-capsule paused).',
    tools: 'Hover Convert, Compress, or Archive for sub-arcs, or switch to Clip Palette.',
    clip: 'Search, filter, pin, or copy clipboard entries, or toggle incognito pause.',
    manager: 'Select any extension to preview it, toggle it on or off, or run quality checks.',
    fullscreen: 'Inset off & fullscreen: dock hides, Focus hides, and Island rests as a micro-capsule.',
};

const MANAGER_EXTS = [
    {id: 'clip', name: 'Clip', uuid: 'clip@nomon.local', enabled: true, desc: 'Local clipboard palette with search, category filters, pinned snippets, incognito pause, and color swatches.', preview: 'clip'},
    {id: 'file', name: 'File', uuid: 'file@nomon.local', enabled: true, desc: 'Cursor radial wheel for non-destructive Convert, Clean, Compress, Archive, Merge PDF, and SHA-256 checksums.', preview: 'file'},
    {id: 'focus', name: 'Focus', uuid: 'focus@nomon.local', enabled: true, desc: 'Pomodoro timer with companion capsule or integrated Island mode, automatic DND, and GTK 4 stats app.', preview: 'focus'},
    {id: 'inset', name: 'Inset', uuid: 'inset@nomon.local', enabled: true, desc: 'Automatic BSP tiling and maximized window padding with custom gaps and smart dock clearance.', preview: 'inset'},
    {id: 'island', name: 'Island', uuid: 'island@nomon.local', enabled: true, desc: 'Floating top capsule with reorderable modules, live media controls, notifications, quick toggles, micro-capsule mode, and fullscreen edge reveal.', preview: 'island'},
    {id: 'salah', name: 'Salah', badge: 'Experimental', uuid: 'salah@nomon.local', enabled: false, desc: 'Experimental offline prayer times and Hijri calendar computed locally via the Jean Meeus solar ephemeris with pre-prayer reminders and optional Island card.', preview: 'salah'},
    {id: 'shelf', name: 'Shelf', badge: 'Beta', uuid: 'shelf@nomon.local', enabled: true, desc: 'Offline temporary drag-and-drop staging shelf for local files, text snippets, links, and images with 3–8 slots and optional Island drop-shelf integration.', preview: 'shelf'},
    {id: 'touchpad', name: 'Touchpad', badge: 'Beta · Experimental', uuid: 'touchpad@nomon.local', enabled: false, desc: 'Experimental hybrid touchpad control surface turning perimeter edges into sliders and the center into a tactile action grid. Runs without root in Gesture mode, or with an optional strict read-only (MODE="0640") nomon-touchpad group rule for physical coordinates.', preview: 'touchpad'},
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
    insetEnabled: true,
    inset: false,
    workspace: 1,
    volume: 72,
    muted: false,
    lastVolume: 72,
    dnd: false,
    nightLight: false,
    mediaPlaying: true,
    trackIndex: 0,
    editPillOpen: false,
    pillItems: DEFAULT_PILL_ITEMS.map(item => ({...item})),
    notifCount: 1,
    quickTool: 'radial', // 'radial' | 'clip'
    activeRadialParent: null,
    clipFilter: 'all',
    clipQuery: '',
    clipIncognito: false,
    selectedClipId: 1,
    focusMode: 'companion', // 'companion' | 'integrated'
    focusPhase: 'focus', // 'focus' | 'short_break' | 'long_break'
    focusStatus: 'idle', // 'idle' | 'running' | 'paused'
    focusRemaining: FOCUS_SEC,
    focusTotal: FOCUS_SEC,
    focusTag: 'Deep Work',
    focusTags: ['Deep Work', 'Coding', 'Reading', 'Design'],
    focusTagMenuOpen: false,
    focusAudio: 'Brown Noise',
    focusAppOpen: false,
    focusAppTab: 'timer', // 'timer' | 'stats'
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
const compactMediaDot = document.getElementById('compactMediaDot');
const compactNotifWrap = document.getElementById('compactNotifWrap');
const compactBattery = document.getElementById('compactBattery');
const compactDndIcon = document.getElementById('compactDndIcon');
const islandClock = document.getElementById('islandClock');
const expandedDate = document.getElementById('expandedDate');
const islandInlineFocus = document.getElementById('islandInlineFocus');
const inlineFocusDot = document.getElementById('inlineFocusDot');
const inlineFocusTime = document.getElementById('inlineFocusTime');

const expOverviewBtn = document.getElementById('expOverviewBtn');
const expCalendarBtn = document.getElementById('expCalendarBtn');
const expEditPillBtn = document.getElementById('expEditPillBtn');
const expPillEditor = document.getElementById('expPillEditor');
const expPillResetBtn = document.getElementById('expPillResetBtn');
const expEditorChips = document.getElementById('expEditorChips');
const expDndBtn = document.getElementById('expDndBtn');
const expNightBtn = document.getElementById('expNightBtn');
const expQuickToolsBtn = document.getElementById('expQuickToolsBtn');
const expLockBtn = document.getElementById('expLockBtn');
const expInsetBtn = document.getElementById('expInsetBtn');
const expAutoTileBtn = document.getElementById('expAutoTileBtn');
const expFocusBar = document.getElementById('expFocusBar');
const expandedFocusToggle = document.getElementById('expandedFocusToggle');
const expandedFocusSkip = document.getElementById('expandedFocusSkip');
const expandedFocusMode = document.getElementById('expandedFocusMode');
const expandedOpenFocusAppBtn = document.getElementById('expandedOpenFocusAppBtn');
const expMuteBtn = document.getElementById('expMuteBtn');
const expVolumeRange = document.getElementById('expVolumeRange');
const expVolumeText = document.getElementById('expVolumeText');
const expNotifCard = document.getElementById('expNotifCard');
const expNotifCount = document.getElementById('expNotifCount');
const expNotifRow = document.getElementById('expNotifRow');
const expClearNotifBtn = document.getElementById('expClearNotifBtn');
const expDismissNotifBtn = document.getElementById('expDismissNotifBtn');
const expMediaPrevBtn = document.getElementById('expMediaPrevBtn');
const expMediaPlayBtn = document.getElementById('expMediaPlayBtn');
const expMediaNextBtn = document.getElementById('expMediaNextBtn');
const expMediaTitle = document.getElementById('expMediaTitle');
const expMediaArtist = document.getElementById('expMediaArtist');
const gnomeMusicTitle = document.getElementById('gnomeMusicTitle');
const gnomeMusicStatus = document.getElementById('gnomeMusicStatus');
const gnomePlayCircle = document.getElementById('gnomePlayCircle');
const paneFocusTag = document.getElementById('paneFocusTag');
const paneFocusAudio = document.getElementById('paneFocusAudio');

const focusAppOverlay = document.getElementById('focusAppOverlay');
const fappTabTimer = document.getElementById('fappTabTimer');
const fappTabStats = document.getElementById('fappTabStats');
const fappCloseBtn = document.getElementById('fappCloseBtn');
const fappTimerView = document.getElementById('fappTimerView');
const fappStatsView = document.getElementById('fappStatsView');
const fappRingArc = document.getElementById('fappRingArc');
const fappRingPhase = document.getElementById('fappRingPhase');
const fappRingTime = document.getElementById('fappRingTime');
const fappRingTag = document.getElementById('fappRingTag');
const fappResetBtn = document.getElementById('fappResetBtn');
const fappToggleBtn = document.getElementById('fappToggleBtn');
const fappSkipBtn = document.getElementById('fappSkipBtn');
const fappPhaseBtns = Array.from(document.querySelectorAll('.fapp-phase-btn'));
const fappTagDropdown = document.getElementById('fappTagDropdown');
const fappTagTrigger = document.getElementById('fappTagTrigger');
const fappTagSelected = document.getElementById('fappTagSelected');
const fappTagMenu = document.getElementById('fappTagMenu');
const fappTagList = document.getElementById('fappTagList');
const fappTagNewInput = document.getElementById('fappTagNewInput');
const fappTagAddBtn = document.getElementById('fappTagAddBtn');
const fappAudioBtns = Array.from(document.querySelectorAll('[data-faudio]'));

const managerOverlay = document.getElementById('managerOverlay');
const mgrList = document.getElementById('mgrList');
const mgrDetailTitle = document.getElementById('mgrDetailTitle');
const mgrBadgePill = document.getElementById('mgrBadgePill');
const mgrDetailId = document.getElementById('mgrDetailId');
const mgrDetailStatus = document.getElementById('mgrDetailStatus');
const mgrPreviewBox = document.getElementById('mgrPreviewBox');
const mgrDetailDesc = document.getElementById('mgrDetailDesc');
const mgrDetailSwitch = document.getElementById('mgrDetailSwitch');
const mgrRefreshBtn = document.getElementById('mgrRefreshBtn');
const mgrInstallAllBtn = document.getElementById('mgrInstallAllBtn');
const mgrCloseBtn = document.getElementById('mgrCloseBtn');
const mgrUpdateBtn = document.getElementById('mgrUpdateBtn');
const mgrUninstallBtn = document.getElementById('mgrUninstallBtn');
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
const ICON_VOLUME = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5"/>';
const ICON_VOLUME_MUTED = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M10.8 6l3.4 4M14.2 6l-3.4 4"/>';

const SVG_PARSER = new DOMParser();

function replaceWithSvgMarkup(container, svgMarkup) {
    if (!container)
        return;
    const xml = svgMarkup.includes('xmlns=')
        ? svgMarkup
        : svgMarkup.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
    const doc = SVG_PARSER.parseFromString(xml, 'image/svg+xml');
    const root = doc.documentElement;
    if (root && root.nodeName.toLowerCase() === 'svg')
        container.replaceChildren(document.importNode(root, true));
}

function replaceSvgChildren(svgEl, innerMarkup) {
    if (!svgEl)
        return;
    const doc = SVG_PARSER.parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg">${innerMarkup}</svg>`,
        'image/svg+xml'
    );
    const root = doc.documentElement;
    if (root && root.nodeName.toLowerCase() === 'svg') {
        const nodes = Array.from(root.childNodes, node => document.importNode(node, true));
        svgEl.replaceChildren(...nodes);
    }
}

function updateSvgIcon(container, iconState, innerMarkup, svgAttrs) {
    if (!container)
        return;
    let svg = container.querySelector('svg');
    if (container.dataset.iconState === iconState && svg)
        return;
    if (!svg) {
        svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        for (const [attr, value] of Object.entries(svgAttrs))
            svg.setAttribute(attr, value);
        container.textContent = '';
        container.appendChild(svg);
    }
    replaceSvgChildren(svg, innerMarkup);
    container.dataset.iconState = iconState;
}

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

function renderRadialWheel(options = {}) {
    const {focusTarget = null} = options;
    radialSvg.textContent = '';
    const count = FILE_SLICES.length;
    const step = (Math.PI * 2) / count;
    const startBase = -Math.PI / 2;
    const halfGap = 0.02;

    const triggerSliceAction = slice => {
        showToast(`${slice.label} applied to sample-image.png`);
        radialHubSub.textContent = `${slice.label} complete`;
        window.clearTimeout(radialHubTimer);
        radialHubTimer = window.setTimeout(() => {
            radialHubSub.textContent = 'Esc to cancel';
        }, 1200);
    };

    const triggerSubAction = (slice, subLabel) => {
        radialHubSub.textContent = 'Processing…';
        showToast(`${slice.label} → ${subLabel} saved as sample-image_edited`);
        window.clearTimeout(radialHubTimer);
        radialHubTimer = window.setTimeout(() => {
            radialHubSub.textContent = 'Esc to cancel';
        }, 1000);
    };

    FILE_SLICES.forEach((slice, i) => {
        const a0 = startBase + i * step + halfGap;
        const a1 = startBase + (i + 1) * step - halfGap;
        const mid = (a0 + a1) / 2;
        const isParentOpen = state.activeRadialParent === slice.id;

        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', `radial-slice${isParentOpen ? ' is-parent-open' : ''}`);
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        g.setAttribute('data-radial-id', slice.id);
        g.setAttribute('aria-label', slice.subs ? `${slice.label} options` : `${slice.label} sample-image.png`);
        if (slice.subs)
            g.setAttribute('aria-expanded', String(isParentOpen));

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
                triggerSliceAction(slice);
            }
        });
        g.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                if (slice.subs) {
                    state.activeRadialParent = isParentOpen ? null : slice.id;
                    renderRadialWheel({focusTarget: {kind: 'slice', id: slice.id}});
                } else {
                    triggerSliceAction(slice);
                }
            } else if (event.key === 'Escape' && state.activeRadialParent !== null) {
                event.preventDefault();
                event.stopPropagation();
                const parentId = state.activeRadialParent;
                state.activeRadialParent = null;
                renderRadialWheel({focusTarget: {kind: 'slice', id: parentId}});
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
                sg.setAttribute('tabindex', '0');
                sg.setAttribute('role', 'button');
                sg.setAttribute('data-radial-parent', slice.id);
                sg.setAttribute('data-radial-sub', subLabel);
                sg.setAttribute('aria-label', `${slice.label}: ${subLabel}`);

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
                    triggerSubAction(slice, subLabel);
                });
                sg.addEventListener('keydown', event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        triggerSubAction(slice, subLabel);
                    } else if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        state.activeRadialParent = null;
                        renderRadialWheel({focusTarget: {kind: 'slice', id: slice.id}});
                    }
                });
                radialSvg.appendChild(sg);
            });
        }
    });

    if (focusTarget?.kind === 'slice') {
        const targetSlice = radialSvg.querySelector(`.radial-slice[data-radial-id="${focusTarget.id}"]`);
        if (targetSlice)
            targetSlice.focus();
    }
}

/* --- Real Nomon Clip List Renderer --- */
function kindIconSvg(kind) {
    if (kind === 'link')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.5 9.5l3-3M5 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l2-2A2.5 2.5 0 0 1 6 7M11 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-2 2A2.5 2.5 0 0 1 10 9"/></svg>';
    if (kind === 'image')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.5" cy="6" r="1.1"/><path d="M2.5 11.5l3.2-3 2.8 2.4 2.2-1.8 2.8 2.4"/></svg>';
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h6.5"/></svg>';
}

function renderClipList(options = {}) {
    const {focusTarget = null} = options;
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
        const hasFilter = state.clipFilter !== 'all' || q.length > 0;
        empty.textContent = hasFilter ? 'No matching entries' : 'No clipboard entries yet';
        clipList.appendChild(empty);
        if (focusTarget)
            clipSearchInput.focus();
        return;
    }

    const activeId = filtered.some(item => item.id === state.selectedClipId)
        ? state.selectedClipId
        : filtered[0].id;

    const togglePin = (item, index, nextFocusTarget) => {
        item.pinned = !item.pinned;
        item.meta = item.pinned
            ? `Pinned · ${item.meta.replace(/^Pinned · /, '')}`
            : item.meta.replace(/^Pinned · /, '');
        let target = nextFocusTarget;
        if (target && state.clipFilter === 'pinned' && !item.pinned) {
            const adjacent = filtered[index + 1] || filtered[index - 1] || null;
            target = adjacent ? {kind: 'select', id: adjacent.id} : {kind: 'search'};
        }
        renderClipList(target ? {focusTarget: target} : {});
    };

    const removeItem = (item, index, restoreFocus) => {
        const adjacent = filtered[index + 1] || filtered[index - 1] || null;
        clipEntries = clipEntries.filter(e => e.id !== item.id);
        if (state.selectedClipId === item.id)
            state.selectedClipId = adjacent ? adjacent.id : null;
        const nextFocus = restoreFocus
            ? (adjacent ? {kind: 'select', id: adjacent.id} : {kind: 'search'})
            : null;
        renderClipList(nextFocus ? {focusTarget: nextFocus} : {});
    };

    let focusEl = null;

    filtered.forEach((item, index) => {
        const isSelected = item.id === state.selectedClipId;
        const row = document.createElement('div');
        row.className = `clip-row${isSelected ? ' is-selected' : ''}`;
        row.setAttribute('role', 'listitem');

        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.className = 'clip-row-select';
        selectBtn.setAttribute('aria-pressed', String(isSelected));
        selectBtn.setAttribute('tabindex', item.id === activeId ? '0' : '-1');
        selectBtn.dataset.clipId = String(item.id);

        if (item.kind === 'color') {
            const swatch = document.createElement('span');
            swatch.className = 'clip-swatch';
            swatch.style.backgroundColor = item.color;
            selectBtn.appendChild(swatch);
        } else if (item.kind === 'image') {
            const thumb = document.createElement('span');
            thumb.className = 'clip-thumb';
            thumb.setAttribute('aria-hidden', 'true');
            selectBtn.appendChild(thumb);
        } else {
            const icon = document.createElement('span');
            icon.className = 'clip-lead-icon';
            replaceWithSvgMarkup(icon, kindIconSvg(item.kind));
            selectBtn.appendChild(icon);
        }

        const textWrap = document.createElement('span');
        textWrap.className = 'clip-text';
        const preview = document.createElement('span');
        preview.className = 'clip-preview';
        preview.textContent = item.text;
        const meta = document.createElement('span');
        meta.className = 'clip-meta';
        meta.textContent = item.meta;
        textWrap.appendChild(preview);
        textWrap.appendChild(meta);
        selectBtn.appendChild(textWrap);

        selectBtn.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            state.selectedClipId = item.id;
            renderClipList(isKeyboard ? {focusTarget: {kind: 'select', id: item.id}} : {});
            showToast(`Copied "${item.text}"`);
        });
        selectBtn.addEventListener('keydown', event => {
            let nextIndex = -1;
            if (event.key === 'ArrowDown')
                nextIndex = (index + 1) % filtered.length;
            else if (event.key === 'ArrowUp')
                nextIndex = (index - 1 + filtered.length) % filtered.length;
            else if (event.key === 'Home')
                nextIndex = 0;
            else if (event.key === 'End')
                nextIndex = filtered.length - 1;

            if (nextIndex >= 0) {
                event.preventDefault();
                const nextItem = filtered[nextIndex];
                state.selectedClipId = nextItem.id;
                renderClipList({focusTarget: {kind: 'select', id: nextItem.id}});
                return;
            }

            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                state.selectedClipId = item.id;
                renderClipList({focusTarget: {kind: 'select', id: item.id}});
                showToast(`Copied "${item.text}"`);
                return;
            }

            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'p') {
                event.preventDefault();
                state.selectedClipId = item.id;
                togglePin(item, index, {kind: 'select', id: item.id});
                return;
            }

            if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Delete') {
                event.preventDefault();
                removeItem(item, index, true);
            }
        });
        row.appendChild(selectBtn);

        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = `clip-row-btn${item.pinned ? ' is-pinned' : ''}`;
        pinBtn.title = item.pinned ? 'Unpin' : 'Pin';
        pinBtn.setAttribute('aria-label', item.pinned ? 'Unpin entry' : 'Pin entry');
        pinBtn.setAttribute('aria-pressed', String(item.pinned));
        replaceWithSvgMarkup(pinBtn, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2.5l4 4-3 1-3 3-1 3-3-3 3-1 3-3z"/></svg>');
        pinBtn.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            togglePin(item, index, isKeyboard ? {kind: 'pin', id: item.id} : null);
        });
        row.appendChild(pinBtn);

        if (item.kind === 'image') {
            const expBtn = document.createElement('button');
            expBtn.type = 'button';
            expBtn.className = 'clip-row-btn';
            expBtn.title = 'Export image';
            expBtn.setAttribute('aria-label', 'Export image');
            replaceWithSvgMarkup(expBtn, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 2.5v7.5M5 7l3 3 3-3M2.5 12.5h11"/></svg>');
            expBtn.addEventListener('click', event => {
                event.stopPropagation();
                showToast(`Exported ${item.text}`);
            });
            row.appendChild(expBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'clip-row-btn';
        delBtn.title = 'Delete';
        delBtn.setAttribute('aria-label', 'Delete entry');
        delBtn.textContent = '×';
        delBtn.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            removeItem(item, index, isKeyboard);
        });
        row.appendChild(delBtn);

        row.addEventListener('click', event => {
            if (event.target !== row)
                return;
            state.selectedClipId = item.id;
            renderClipList();
            showToast(`Copied "${item.text}"`);
        });

        clipList.appendChild(row);

        if (focusTarget?.kind === 'select' && focusTarget.id === item.id)
            focusEl = selectBtn;
        else if (focusTarget?.kind === 'pin' && focusTarget.id === item.id)
            focusEl = pinBtn;
    });

    if (focusTarget) {
        if (focusEl)
            focusEl.focus();
        else if (focusTarget.kind === 'search')
            clipSearchInput.focus();
        else
            (clipList.querySelector('.clip-row-select[tabindex="0"]') || clipSearchInput).focus();
    }
}

/* --- Focus Timer & Scene State --- */
function renderFocusTick() {
    const timeText = formatMMSS(state.focusRemaining);
    const isBreak = state.focusPhase !== 'focus';
    const progress = state.focusTotal > 0 ? Math.max(0, Math.min(1, state.focusRemaining / state.focusTotal)) : 1;

    fappRingArc.setAttribute('stroke-dashoffset', (RING_CIRC * (1 - progress)).toFixed(2));
    fappRingTime.textContent = timeText;
    inlineFocusTime.textContent = timeText;
    capsuleFocusTime.textContent = timeText;
    paneFocusTime.textContent = timeText;
    expandedFocusToggle.textContent = `${isBreak ? 'Break' : 'Focus'} · ${timeText}`;
}

function ensureTicker() {
    if (state.focusStatus === 'running' && !tickTimer) {
        tickTimer = window.setInterval(() => {
            if (state.focusStatus !== 'running')
                return;
            state.focusRemaining -= 1;
            if (state.focusRemaining <= 0) {
                skipPhase();
                return;
            }
            renderFocusTick();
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

function getPhaseDuration(phase) {
    if (phase === 'short_break')
        return SHORT_BREAK_SEC;
    if (phase === 'long_break')
        return LONG_BREAK_SEC;
    return FOCUS_SEC;
}

function getPhaseLabelText(phase) {
    if (phase === 'short_break')
        return 'Short Break';
    if (phase === 'long_break')
        return 'Long Break';
    return 'Focus';
}

function setFocusPhase(phase) {
    state.focusPhase = phase;
    state.focusTotal = getPhaseDuration(phase);
    state.focusRemaining = state.focusTotal;
    state.focusStatus = 'idle';
    ensureTicker();
    render();
}

function resetFocus() {
    state.focusTotal = getPhaseDuration(state.focusPhase);
    state.focusRemaining = state.focusTotal;
    state.focusStatus = 'idle';
    ensureTicker();
    render();
}

function skipPhase() {
    if (state.focusPhase === 'focus')
        setFocusPhase('short_break');
    else
        setFocusPhase('focus');
}

function renderPillEditor() {
    expEditorChips.textContent = '';
    for (const item of state.pillItems) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `exp-editor-chip${item.on ? '' : ' is-off'}`;
        chip.textContent = item.label;
        chip.setAttribute('aria-pressed', String(item.on));
        chip.addEventListener('click', event => {
            event.stopPropagation();
            item.on = !item.on;
            render();
        });
        expEditorChips.appendChild(chip);
    }
}

function buildManagerPreviewSvg(kind, isActive) {
    const a = isActive ? '1' : '0.42';
    const accent = isActive ? '#78aeed' : 'rgba(245,245,247,0.45)';
    const pillStroke = isActive ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
    const base = `
        <rect width="440" height="176" rx="12" fill="#0d0f14"/>
        <rect x="0" y="0" width="440" height="176" rx="12" fill="url(#mgrBgGrad)"/>
        <defs><radialGradient id="mgrBgGrad" cx="50%" cy="105%" r="85%"><stop offset="0%" stop-color="#1b2230"/><stop offset="100%" stop-color="#0b0c10"/></radialGradient></defs>
        <rect x="166" y="152" width="108" height="14" rx="7" fill="rgba(255,255,255,0.08)"/>
        <rect x="195" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="209" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="223" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="237" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
    `;

    if (kind === 'island') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="52" y="48" width="184" height="90" rx="9" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.07)"/>
            <rect x="158" y="40" width="224" height="98" rx="10" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.12)"/>
            <rect x="148" y="10" width="144" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
            <rect x="158" y="18" width="14" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
            <circle cx="177" cy="21" r="2.2" fill="rgba(245,245,247,0.36)"/>
            <rect x="204" y="18" width="32" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
            <rect x="260" y="17" width="2.2" height="8" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <rect x="264.5" y="15" width="2.2" height="12" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <rect x="269" y="18" width="2.2" height="6" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <circle cx="280" cy="21" r="3" fill="${accent}"/>
        </svg>`;
    }
    if (kind === 'inset') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="0" y="0" width="440" height="14" fill="rgba(0,0,0,0.45)"/>
            <rect x="26" y="24" width="190" height="118" rx="9" fill="rgba(255,255,255,0.06)" stroke="${isActive ? 'rgba(120,174,237,0.55)' : 'rgba(255,255,255,0.10)'}"/>
            <rect x="226" y="24" width="188" height="54" rx="9" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.09)"/>
            <rect x="226" y="88" width="188" height="54" rx="9" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.09)"/>
        </svg>`;
    }
    if (kind === 'file') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <circle cx="220" cy="82" r="54" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="22" stroke-dasharray="60 8"/>
            <circle cx="220" cy="82" r="54" fill="none" stroke="#ffffff" stroke-width="22" stroke-dasharray="58 282" transform="rotate(-90 220 82)" opacity="${a}"/>
            <rect x="190" y="72" width="60" height="20" rx="10" fill="#0a0a0c" stroke="${pillStroke}"/>
            <rect x="204" y="80" width="32" height="4" rx="2" fill="#f5f5f7" opacity="${a}"/>
        </svg>`;
    }
    if (kind === 'clip') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="136" y="22" width="168" height="118" rx="14" fill="#0a0a0c" stroke="${pillStroke}"/>
            <rect x="148" y="34" width="144" height="18" rx="6" fill="rgba(255,255,255,0.07)"/>
            <rect x="148" y="60" width="144" height="20" rx="6" fill="#ffffff" opacity="${a}"/>
            <rect x="156" y="65" width="10" height="10" rx="2.5" fill="#0a0a0c" opacity="0.75"/>
            <rect x="172" y="68" width="84" height="4" rx="2" fill="#0a0a0c" opacity="0.8"/>
            <rect x="148" y="86" width="144" height="20" rx="6" fill="rgba(255,255,255,0.06)"/>
            <rect x="156" y="91" width="10" height="10" rx="2.5" fill="${accent}"/>
            <rect x="172" y="94" width="76" height="4" rx="2" fill="#f5f5f7" opacity="0.7"/>
            <rect x="148" y="112" width="144" height="18" rx="6" fill="rgba(255,255,255,0.06)"/>
        </svg>`;
    }
    if (kind === 'shelf') {
        const slots = [
            {label: 'spec.pdf', filled: true},
            {label: 'gnome.org', filled: true},
            {label: 'shot.png', filled: true},
            {label: 'Drop here', hover: true},
            {label: 'Slot 5', filled: false},
        ];
        const slotsSvg = slots.map((slot, i) => {
            const sx = 68 + i * 62;
            const isHover = isActive && Boolean(slot.hover);
            const bg = isHover
                ? 'rgba(120,174,237,0.22)'
                : (slot.filled ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.04)');
            const stroke = isHover ? accent : 'rgba(255,255,255,0.12)';
            const iconFill = isHover
                ? accent
                : (slot.filled ? '#f5f5f7' : 'rgba(245,245,247,0.35)');
            const iconOpacity = isActive ? (slot.filled || isHover ? '0.88' : '0.45') : '0.32';
            const labelFill = slot.filled || isHover ? '#f5f5f7' : 'rgba(245,245,247,0.48)';
            const labelOpacity = isActive ? (slot.filled || isHover ? '1' : '0.68') : '0.38';
            return `
                <rect x="${sx}" y="48" width="56" height="44" rx="8" fill="${bg}" stroke="${stroke}" stroke-width="${isHover ? '1.2' : '0.8'}" opacity="${a}"/>
                <rect x="${sx + 22}" y="58" width="12" height="10" rx="2.5" fill="${iconFill}" opacity="${iconOpacity}"/>
                <text x="${sx + 28}" y="82" text-anchor="middle" fill="${labelFill}" opacity="${labelOpacity}" font-size="6.8" font-weight="600" font-family="ui-sans-serif, sans-serif">${slot.label}</text>
            `;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="34" y="102" width="230" height="48" rx="9" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.07)"/>
            <rect x="160" y="10" width="120" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            <rect x="196" y="18" width="48" height="5" rx="2.5" fill="#ffffff" opacity="${isActive ? '0.88' : '0.42'}"/>
            <rect x="54" y="38" width="332" height="64" rx="13" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            ${slotsSvg}
        </svg>`;
    }
    if (kind === 'touchpad') {
        const tiles = [
            {x: 158, y: 66, active: false},
            {x: 200, y: 66, active: true},
            {x: 242, y: 66, active: false},
            {x: 158, y: 98, active: false},
            {x: 200, y: 98, active: false},
            {x: 242, y: 98, active: false},
        ];
        const tilesSvg = tiles.map(t => {
            const bg = isActive && t.active ? 'rgba(120,174,237,0.22)' : 'rgba(255,255,255,0.06)';
            const stroke = isActive && t.active ? accent : 'rgba(255,255,255,0.12)';
            return `<rect x="${t.x}" y="${t.y}" width="38" height="26" rx="6" fill="${bg}" stroke="${stroke}" stroke-width="${isActive && t.active ? '1.1' : '0.8'}" opacity="${a}"/>`;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="118" y="34" width="204" height="114" rx="14" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
            <rect x="130" y="54" width="18" height="74" rx="9" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="134" y="84" width="10" height="40" rx="5" fill="${accent}" opacity="${a}"/>
            <rect x="292" y="54" width="18" height="74" rx="9" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="296" y="72" width="10" height="52" rx="5" fill="#ffffff" opacity="${isActive ? '0.86' : '0.45'}"/>
            <rect x="166" y="44" width="108" height="12" rx="6" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="166" y="130" width="108" height="10" rx="5" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            ${tilesSvg}
            <circle cx="219" cy="79" r="3.5" fill="#ffffff" opacity="${isActive ? '0.95' : '0.45'}"/>
        </svg>`;
    }
    if (kind === 'salah') {
        const prayers = [
            {name: 'Fajr', time: '05:14'},
            {name: 'Dhuhr', time: '12:22'},
            {name: 'Asr', time: '15:38', active: true},
            {name: 'Maghrib', time: '18:04'},
            {name: 'Isha', time: '19:28'},
        ];
        const slotsSvg = prayers.map((slot, i) => {
            const sx = 92 + i * 52;
            const isCurrent = isActive && slot.active;
            const bg = isCurrent ? '#ffffff' : 'rgba(255,255,255,0.06)';
            const labelFill = isCurrent ? 'rgba(10,10,12,0.72)' : 'rgba(245,245,247,0.58)';
            const timeFill = isCurrent ? '#0a0a0c' : '#f5f5f7';
            return `
                <rect x="${sx}" y="70" width="46" height="32" rx="7" fill="${bg}" opacity="${isCurrent ? '0.98' : a}"/>
                <text x="${sx + 23}" y="82" text-anchor="middle" fill="${labelFill}" font-size="6.8" font-weight="600" font-family="ui-sans-serif, sans-serif">${slot.name}</text>
                <text x="${sx + 23}" y="94" text-anchor="middle" fill="${timeFill}" font-size="7.6" font-weight="700" font-family="ui-sans-serif, sans-serif" opacity="${isCurrent ? '1' : a}">${slot.time}</text>
            `;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="64" y="76" width="312" height="64" rx="10" fill="rgba(255,255,255,0.035)" stroke="rgba(255,255,255,0.06)"/>
            <rect x="66" y="10" width="308" height="114" rx="15" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            <rect x="80" y="20" width="66" height="5" rx="2.5" fill="#ffffff" opacity="${isActive ? '0.85' : '0.42'}"/>
            <circle cx="356" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <circle cx="345" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <circle cx="334" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <rect x="80" y="34" width="280" height="78" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.08)"/>
            <rect x="92" y="44" width="84" height="4.5" rx="2.25" fill="#f5f5f7" opacity="${isActive ? '0.88' : '0.45'}"/>
            <rect x="92" y="53" width="64" height="3.5" rx="1.75" fill="rgba(245,245,247,0.52)" opacity="${a}"/>
            <rect x="286" y="43" width="62" height="13" rx="6.5" fill="rgba(255,255,255,0.09)"/>
            <rect x="297" y="48" width="40" height="3.2" rx="1.6" fill="rgba(245,245,247,0.82)" opacity="${a}"/>
            ${slotsSvg}
        </svg>`;
    }
    // focus
    return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
        <rect x="92" y="44" width="256" height="94" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.10)"/>
        <circle cx="220" cy="91" r="24" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="4.5"/>
        <circle cx="220" cy="91" r="24" fill="none" stroke="${accent}" stroke-width="4.5" stroke-dasharray="106 50" transform="rotate(-90 220 91)"/>
        <rect x="116" y="10" width="112" height="22" rx="11" fill="#0a0a0c" stroke="rgba(255,255,255,0.18)"/>
        <rect x="154" y="18" width="36" height="6" rx="3" fill="#ffffff" opacity="0.82"/>
        <rect x="236" y="10" width="88" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
        <circle cx="250" cy="21" r="3" fill="#ffffff" opacity="${a}"/>
        <rect x="259" y="18" width="32" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
        <circle cx="308" cy="21" r="4" fill="rgba(255,255,255,0.28)"/>
    </svg>`;
}

function renderManager(options = {}) {
    const {focusTarget = null} = options;
    mgrList.textContent = '';

    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId) || MANAGER_EXTS[0];
    let focusEl = null;

    MANAGER_EXTS.forEach((ext, index) => {
        const isSelected = ext.id === active.id;
        const row = document.createElement('div');
        row.className = `mgr-row${isSelected ? ' is-selected' : ''}`;
        row.setAttribute('role', 'listitem');

        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.className = 'mgr-row-select';
        selectBtn.setAttribute('aria-pressed', String(isSelected));
        selectBtn.setAttribute('tabindex', isSelected ? '0' : '-1');
        selectBtn.dataset.mgrId = ext.id;

        const info = document.createElement('span');
        info.className = 'mgr-row-info';
        const name = document.createElement('span');
        name.className = 'mgr-row-name';
        name.textContent = ext.name;
        const meta = document.createElement('span');
        meta.className = 'mgr-row-meta';
        if (!ext.enabled) {
            const status = document.createElement('span');
            status.className = 'mgr-row-status';
            status.textContent = 'Disabled';
            meta.appendChild(status);
        }
        if (ext.badge) {
            const badge = document.createElement('span');
            badge.className = 'mgr-badge-pill';
            badge.textContent = ext.badge;
            meta.appendChild(badge);
        }
        const version = document.createElement('span');
        version.className = 'mgr-row-version';
        version.textContent = 'v1';
        meta.appendChild(version);
        info.appendChild(name);
        info.appendChild(meta);
        selectBtn.appendChild(info);

        selectBtn.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            state.selectedMgrId = ext.id;
            renderManager(isKeyboard ? {focusTarget: {kind: 'select', id: ext.id}} : {});
        });
        selectBtn.addEventListener('keydown', event => {
            let nextIndex = -1;
            if (event.key === 'ArrowDown')
                nextIndex = (index + 1) % MANAGER_EXTS.length;
            else if (event.key === 'ArrowUp')
                nextIndex = (index - 1 + MANAGER_EXTS.length) % MANAGER_EXTS.length;
            else if (event.key === 'Home')
                nextIndex = 0;
            else if (event.key === 'End')
                nextIndex = MANAGER_EXTS.length - 1;

            if (nextIndex >= 0) {
                event.preventDefault();
                const nextExt = MANAGER_EXTS[nextIndex];
                state.selectedMgrId = nextExt.id;
                renderManager({focusTarget: {kind: 'select', id: nextExt.id}});
                return;
            }

            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                state.selectedMgrId = ext.id;
                renderManager({focusTarget: {kind: 'select', id: ext.id}});
            }
        });
        row.appendChild(selectBtn);

        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'mgr-switch';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(ext.enabled));
        sw.setAttribute('aria-label', `Toggle ${ext.name}`);
        sw.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            ext.enabled = !ext.enabled;
            showToast(`${ext.name} ${ext.enabled ? 'enabled' : 'disabled'}`);
            renderManager(isKeyboard ? {focusTarget: {kind: 'switch', id: ext.id}} : {});
        });
        row.appendChild(sw);

        row.addEventListener('click', event => {
            if (event.target !== row)
                return;
            state.selectedMgrId = ext.id;
            renderManager();
        });
        mgrList.appendChild(row);

        if (focusTarget?.kind === 'select' && focusTarget.id === ext.id)
            focusEl = selectBtn;
        else if (focusTarget?.kind === 'switch' && focusTarget.id === ext.id)
            focusEl = sw;
    });

    mgrDetailTitle.textContent = active.name;
    mgrBadgePill.hidden = !active.badge;
    mgrBadgePill.textContent = active.badge || '';
    mgrDetailId.textContent = active.uuid;
    mgrDetailStatus.hidden = active.enabled;
    mgrDetailStatus.textContent = active.enabled ? '' : 'Disabled';
    mgrDetailDesc.textContent = active.desc;
    mgrDetailSwitch.setAttribute('aria-checked', String(active.enabled));
    replaceWithSvgMarkup(mgrPreviewBox, buildManagerPreviewSvg(active.preview, active.enabled));

    if (focusEl)
        focusEl.focus();
}

function renderFocusTagDropdown(options = {}) {
    const {focusActive = false} = options;
    fappTagSelected.textContent = state.focusTag;
    fappTagDropdown.classList.toggle('is-open', state.focusTagMenuOpen);
    fappTagTrigger.setAttribute('aria-expanded', String(state.focusTagMenuOpen));
    fappTagMenu.hidden = !state.focusTagMenuOpen;
    if (!state.focusTagMenuOpen)
        return;

    fappTagList.textContent = '';
    const activeIndex = Math.max(0, state.focusTags.indexOf(state.focusTag));
    const items = [];

    state.focusTags.forEach((tag, index) => {
        const isActive = tag === state.focusTag;
        const item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.className = `fapp-dropdown-item${isActive ? ' is-active' : ''}`;
        item.setAttribute('aria-selected', String(isActive));
        item.setAttribute('tabindex', index === activeIndex ? '0' : '-1');

        const label = document.createElement('span');
        label.textContent = tag;
        item.appendChild(label);

        if (isActive) {
            const check = document.createElement('span');
            check.className = 'fapp-dropdown-check';
            check.setAttribute('aria-hidden', 'true');
            replaceWithSvgMarkup(check, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-6.5"/></svg>');
            item.appendChild(check);
        }

        const selectTag = restoreFocus => {
            state.focusTag = tag;
            state.focusTagMenuOpen = false;
            render();
            if (restoreFocus)
                restoreFocusSafely(fappTagTrigger, fappCloseBtn);
        };

        item.addEventListener('click', event => {
            event.stopPropagation();
            selectTag(event.detail === 0);
        });
        item.addEventListener('keydown', event => {
            let nextIndex = -1;
            if (event.key === 'ArrowDown')
                nextIndex = (index + 1) % items.length;
            else if (event.key === 'ArrowUp')
                nextIndex = (index - 1 + items.length) % items.length;
            else if (event.key === 'Home')
                nextIndex = 0;
            else if (event.key === 'End')
                nextIndex = items.length - 1;

            if (nextIndex >= 0) {
                event.preventDefault();
                event.stopPropagation();
                items.forEach((el, idx) => el.setAttribute('tabindex', idx === nextIndex ? '0' : '-1'));
                items[nextIndex].focus();
                return;
            }

            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                selectTag(true);
            }
        });

        items.push(item);
        fappTagList.appendChild(item);
    });

    if (focusActive && items[activeIndex])
        items[activeIndex].focus();
}

function addCustomFocusTag() {
    const raw = fappTagNewInput.value.trim();
    if (!raw)
        return;
    const existing = state.focusTags.find(t => t.toLowerCase() === raw.toLowerCase());
    if (existing) {
        state.focusTag = existing;
    } else {
        state.focusTags.push(raw);
        state.focusTag = raw;
        showToast(`Added tag "${raw}"`);
    }
    fappTagNewInput.value = '';
    state.focusTagMenuOpen = false;
    render();
}

function applyScene(id, options = {}) {
    state.scene = id;
    state.expanded = false;
    state.editPillOpen = false;
    state.focusAppOpen = false;
    state.focusTagMenuOpen = false;
    state.micro = false;
    state.fullscreen = false;
    state.inset = false;

    if (id === 'workspace') {
        state.insetEnabled = true;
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
    const isBreak = state.focusPhase !== 'focus';
    const isPaused = state.focusStatus === 'paused';
    const isRunning = state.focusStatus === 'running';
    const isToolsScene = state.scene === 'tools';
    const radialOpen = isToolsScene && state.quickTool === 'radial';
    const clipOpen = isToolsScene && state.quickTool === 'clip';
    const autoDndOn = state.dnd || (isRunning && !isBreak);
    const isItemOn = id => state.pillItems.find(p => p.id === id)?.on !== false;
    const track = MEDIA_TRACKS[state.trackIndex] || MEDIA_TRACKS[0];

    // Island modes
    islandShell.classList.toggle('is-expanded', state.expanded);
    islandShell.classList.toggle('is-micro', state.micro && !state.expanded);
    islandCompactBtn.setAttribute('aria-expanded', String(state.expanded));

    compactWsNum.textContent = String(state.workspace);
    compactWsNum.style.display = isItemOn('workspace') ? '' : 'none';
    compactMediaDot.classList.toggle('is-visible', isItemOn('media') && state.mediaPlaying);
    islandClock.style.display = isItemOn('clock') ? '' : 'none';
    compactNotifWrap.style.display = isItemOn('notifications') ? '' : 'none';
    compactNotifWrap.classList.toggle('is-clear', state.notifCount === 0);
    compactBattery.style.display = isItemOn('battery') ? '' : 'none';
    compactDndIcon.classList.toggle('is-visible', autoDndOn);

    expEditPillBtn.setAttribute('aria-pressed', String(state.editPillOpen));
    expPillEditor.hidden = !state.editPillOpen;
    if (state.editPillOpen)
        renderPillEditor();

    for (const btn of expWsBtns) {
        const active = Number(btn.dataset.ws) === state.workspace;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    }

    expDndBtn.classList.toggle('is-active', autoDndOn);
    expDndBtn.setAttribute('aria-pressed', String(autoDndOn));
    expNightBtn.classList.toggle('is-active', state.nightLight);
    expNightBtn.setAttribute('aria-pressed', String(state.nightLight));
    expInsetBtn.classList.toggle('is-active', state.insetEnabled);
    expInsetBtn.setAttribute('aria-pressed', String(state.insetEnabled));
    const autoTileActive = state.inset;
    expAutoTileBtn.disabled = false;
    expAutoTileBtn.setAttribute('aria-disabled', 'false');
    expAutoTileBtn.classList.toggle('is-active', autoTileActive);
    expAutoTileBtn.setAttribute('aria-pressed', String(autoTileActive));

    expFocusBar.hidden = false;

    const displayVol = state.muted ? 0 : state.volume;
    expVolumeRange.value = String(displayVol);
    expVolumeText.textContent = `${displayVol}%`;
    expMuteBtn.setAttribute('aria-pressed', String(state.muted));
    expMuteBtn.setAttribute('aria-label', state.muted ? 'Unmute audio' : 'Mute audio');
    expMuteBtn.title = state.muted ? 'Unmute audio' : 'Mute audio';
    updateSvgIcon(
        expMuteBtn,
        state.muted ? 'muted' : 'unmuted',
        state.muted ? ICON_VOLUME_MUTED : ICON_VOLUME,
        {
            width: '14',
            height: '14',
            viewBox: '0 0 16 16',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.4',
            'stroke-linecap': 'round',
        }
    );

    expNotifCard.style.display = state.notifCount > 0 ? '' : 'none';
    expNotifCount.textContent = `Notifications (${state.notifCount})`;
    expNotifRow.style.display = state.notifCount > 0 ? '' : 'none';

    // Stage modes
    stage.classList.toggle('is-fullscreen', state.fullscreen);
    stage.classList.toggle('is-inset', autoTileActive && !state.fullscreen);
    stage.classList.toggle('is-inset-off', !state.insetEnabled && !state.fullscreen);
    dockFocusItem?.classList.toggle('is-running', autoTileActive || isRunning || isPaused);

    // Media play/pause + track sync across Island and GNOME Music
    const mediaIcon = state.mediaPlaying ? ICON_PAUSE : ICON_PLAY;
    const mediaState = state.mediaPlaying ? 'playing' : 'paused';
    updateSvgIcon(expMediaPlayBtn, mediaState, mediaIcon, {
        width: '12',
        height: '12',
        viewBox: '0 0 16 16',
        fill: 'currentColor',
    });
    updateSvgIcon(gnomePlayCircle, mediaState, mediaIcon, {
        width: '10',
        height: '10',
        viewBox: '0 0 16 16',
        fill: 'currentColor',
    });
    expMediaTitle.textContent = track.title;
    expMediaArtist.textContent = track.artist;
    gnomeMusicTitle.textContent = track.title;
    gnomeMusicStatus.textContent = `${track.artist} · ${state.mediaPlaying ? 'Playing' : 'Paused'}`;

    // Standalone Nomon Focus GTK app overlay sync
    focusAppOverlay.classList.toggle('is-open', state.focusAppOpen);
    setOverlayInteractivity(focusAppOverlay, state.focusAppOpen);
    fappTabTimer.classList.toggle('is-active', state.focusAppTab === 'timer');
    fappTabTimer.setAttribute('aria-selected', String(state.focusAppTab === 'timer'));
    fappTabTimer.setAttribute('tabindex', state.focusAppTab === 'timer' ? '0' : '-1');
    fappTabStats.classList.toggle('is-active', state.focusAppTab === 'stats');
    fappTabStats.setAttribute('aria-selected', String(state.focusAppTab === 'stats'));
    fappTabStats.setAttribute('tabindex', state.focusAppTab === 'stats' ? '0' : '-1');
    fappTimerView.hidden = state.focusAppTab !== 'timer';
    fappStatsView.hidden = state.focusAppTab !== 'stats';

    fappRingArc.setAttribute('stroke', isBreak ? '#78aeed' : '#ffffff');
    fappRingPhase.textContent = getPhaseLabelText(state.focusPhase).toUpperCase();
    fappRingTag.textContent = isPaused ? 'Paused' : state.focusTag;
    fappToggleBtn.textContent = isRunning ? 'Pause' : (isPaused ? 'Resume' : `Start ${getPhaseLabelText(state.focusPhase)}`);
    paneFocusTag.textContent = state.focusTag;
    paneFocusAudio.textContent = state.focusAudio === 'Off' ? 'Sound off' : state.focusAudio;

    for (const btn of fappPhaseBtns) {
        const active = btn.dataset.fphase === state.focusPhase;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    }
    renderFocusTagDropdown();
    for (const btn of fappAudioBtns) {
        const active = btn.dataset.faudio === state.focusAudio;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    }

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
    for (const btn of clipFilterBtns) {
        const active = btn.dataset.clipFilter === state.clipFilter;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
    }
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

    renderFocusTick();
    replaceSvgChildren(capsuleToggleIcon, isRunning ? ICON_PAUSE : ICON_PLAY);
    expandedFocusToggle.classList.toggle('is-active', isRunning);
    expandedFocusMode.textContent = state.focusMode === 'companion' ? 'Side' : 'Inline';

    // Scene tabs & hint
    let activeSceneTabId = '';
    for (const tab of sceneTabs) {
        const active = tab.dataset.scene === state.scene;
        tab.setAttribute('aria-selected', String(active));
        tab.setAttribute('tabindex', active ? '0' : '-1');
        if (active && tab.id)
            activeSceneTabId = tab.id;
    }
    if (activeSceneTabId)
        stage.setAttribute('aria-labelledby', activeSceneTabId);

    sceneHint.textContent = state.expanded
        ? 'Try Workspaces, Inset / Auto-Tile, Volume mute, or customize the compact pill.'
        : (clipOpen ? SCENE_HINTS.clip : (SCENE_HINTS[state.scene] || SCENE_HINTS.focus));
}

let focusAppReturnTarget = null;
let islandReturnTarget = null;

function isFocusableCandidate(el) {
    if (!el || typeof el.focus !== 'function' || !el.isConnected)
        return false;
    if (el.disabled || el.hidden)
        return false;
    if (el.closest('[inert]') || el.closest('[hidden]'))
        return false;
    if (el.closest('.island-expanded') && !state.expanded)
        return false;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0)
        return false;
    return true;
}

function restoreFocusSafely(...candidates) {
    for (const el of candidates) {
        if (isFocusableCandidate(el)) {
            el.focus();
            return el;
        }
    }
    return null;
}

function getActiveSceneTab() {
    return sceneTabsList.find(tab => tab.dataset.scene === state.scene) || sceneTabsList[0] || null;
}

function clearInitialIslandCue() {
    islandCompactBtn.classList.remove('has-initial-cue');
}

// Event bindings
islandCompactBtn.addEventListener('click', () => {
    clearInitialIslandCue();
    islandReturnTarget = islandCompactBtn;
    state.expanded = true;
    state.micro = false;
    render();
});
islandMicroBtn.addEventListener('click', () => applyScene('focus'));
islandCloseBtn.addEventListener('click', () => {
    const returnTarget = islandReturnTarget;
    islandReturnTarget = null;
    state.expanded = false;
    state.editPillOpen = false;
    showToast('Opened Quick Settings');
    render();
    restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
});
expOverviewBtn.addEventListener('click', () => {
    state.expanded = false;
    state.editPillOpen = false;
    showToast('Opened Overview');
    render();
});
expCalendarBtn.addEventListener('click', () => {
    state.expanded = false;
    state.editPillOpen = false;
    showToast('Opened Calendar');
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
expLockBtn.addEventListener('click', () => {
    state.expanded = false;
    state.editPillOpen = false;
    showToast('Screen locked');
    render();
});
expInsetBtn.addEventListener('click', () => {
    state.insetEnabled = !state.insetEnabled;
    showToast(state.insetEnabled ? 'Inset padding active' : 'Inset padding disabled');
    render();
});
expAutoTileBtn.addEventListener('click', () => {
    state.inset = !state.inset;
    state.scene = state.inset ? 'workspace' : 'focus';
    render();
});
expMuteBtn.addEventListener('click', () => {
    if (!state.muted) {
        state.lastVolume = state.volume > 0 ? state.volume : (state.lastVolume || 72);
        state.muted = true;
    } else {
        state.muted = false;
        if (state.volume === 0)
            state.volume = state.lastVolume || 72;
    }
    render();
});
expVolumeRange.addEventListener('input', () => {
    const val = Number(expVolumeRange.value);
    state.volume = val;
    if (val === 0) {
        state.muted = true;
    } else {
        state.muted = false;
        state.lastVolume = val;
    }
    render();
});
expClearNotifBtn.addEventListener('click', () => {
    state.notifCount = 0;
    render();
});
expDismissNotifBtn.addEventListener('click', () => {
    state.notifCount = 0;
    render();
});
expMediaPrevBtn.addEventListener('click', () => {
    state.trackIndex = (state.trackIndex - 1 + MEDIA_TRACKS.length) % MEDIA_TRACKS.length;
    render();
});
expMediaPlayBtn.addEventListener('click', () => {
    state.mediaPlaying = !state.mediaPlaying;
    render();
});
expMediaNextBtn.addEventListener('click', () => {
    state.trackIndex = (state.trackIndex + 1) % MEDIA_TRACKS.length;
    render();
});
expEditPillBtn.addEventListener('click', () => {
    state.editPillOpen = !state.editPillOpen;
    render();
});
expPillResetBtn.addEventListener('click', () => {
    state.pillItems = DEFAULT_PILL_ITEMS.map(item => ({...item}));
    showToast('Compact pill reset to default');
    render();
});
stage.addEventListener('click', event => {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const isInside = el => Boolean(el && (path.length ? path.includes(el) : el.contains(event.target)));
    let dirty = false;
    if (state.focusTagMenuOpen && !isInside(fappTagDropdown)) {
        state.focusTagMenuOpen = false;
        dirty = true;
    }
    if (state.expanded && !isInside(islandShell)) {
        state.expanded = false;
        state.editPillOpen = false;
        dirty = true;
    }
    if (dirty)
        render();
});
mgrDetailSwitch.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    if (!active)
        return;
    active.enabled = !active.enabled;
    showToast(`${active.name} ${active.enabled ? 'enabled' : 'disabled'}`);
    renderManager();
});
mgrRefreshBtn.addEventListener('click', () => showToast('Refreshed extensions from GNOME Shell'));
mgrInstallAllBtn.addEventListener('click', () => showToast(`All ${MANAGER_EXTS.length} extensions are up to date`));
mgrCloseBtn.addEventListener('click', () => {
    applyScene('focus');
    restoreFocusSafely(getActiveSceneTab(), islandCompactBtn);
});
mgrUpdateBtn.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    showToast(`${active?.name || 'Extension'} updated`);
});
mgrUninstallBtn.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    showToast(`Uninstall confirmation opened for ${active?.name || 'extension'}`);
});
mgrPrefsBtn.addEventListener('click', () => {
    const active = MANAGER_EXTS.find(e => e.id === state.selectedMgrId);
    showToast(`Opened ${active?.name || 'Nomon'} preferences`);
});
mgrCheckBtn.addEventListener('click', () => {
    showToast('make check passed: 0 errors, 0 warnings');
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

function openFocusApp(triggerEl = null) {
    const candidate = triggerEl instanceof HTMLElement
        ? triggerEl
        : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    focusAppReturnTarget = candidate;
    state.expanded = false;
    state.editPillOpen = false;
    state.focusAppOpen = true;
    render();
}

function closeFocusApp() {
    const returnTarget = focusAppReturnTarget;
    focusAppReturnTarget = null;
    state.focusAppOpen = false;
    state.focusTagMenuOpen = false;
    render();
    restoreFocusSafely(returnTarget, dockFocusItem, islandCompactBtn, getActiveSceneTab());
}

capsuleOpenBtn.addEventListener('click', () => openFocusApp(capsuleOpenBtn));
expandedOpenFocusAppBtn.addEventListener('click', () => openFocusApp(expandedOpenFocusAppBtn));
dockFocusItem.addEventListener('click', () => openFocusApp(dockFocusItem));
fappCloseBtn.addEventListener('click', closeFocusApp);

const fappTabsList = [
    {el: fappTabTimer, tab: 'timer'},
    {el: fappTabStats, tab: 'stats'},
];
for (const entry of fappTabsList) {
    entry.el.addEventListener('click', () => {
        state.focusAppTab = entry.tab;
        if (entry.tab === 'stats')
            state.focusTagMenuOpen = false;
        render();
    });
    entry.el.addEventListener('keydown', event => {
        const index = fappTabsList.indexOf(entry);
        let nextIndex = -1;
        if (event.key === 'ArrowRight')
            nextIndex = (index + 1) % fappTabsList.length;
        else if (event.key === 'ArrowLeft')
            nextIndex = (index - 1 + fappTabsList.length) % fappTabsList.length;
        else if (event.key === 'Home')
            nextIndex = 0;
        else if (event.key === 'End')
            nextIndex = fappTabsList.length - 1;

        if (nextIndex >= 0) {
            event.preventDefault();
            const next = fappTabsList[nextIndex];
            state.focusAppTab = next.tab;
            if (next.tab === 'stats')
                state.focusTagMenuOpen = false;
            render();
            next.el.focus();
        }
    });
}
fappToggleBtn.addEventListener('click', toggleFocus);
fappResetBtn.addEventListener('click', resetFocus);
fappSkipBtn.addEventListener('click', skipPhase);
for (const btn of fappPhaseBtns)
    btn.addEventListener('click', () => setFocusPhase(btn.dataset.fphase));
fappTagTrigger.addEventListener('click', event => {
    event.stopPropagation();
    const isKeyboard = event.detail === 0;
    state.focusTagMenuOpen = !state.focusTagMenuOpen;
    render();
    if (state.focusTagMenuOpen && isKeyboard)
        renderFocusTagDropdown({focusActive: true});
});
fappTagTrigger.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        state.focusTagMenuOpen = true;
        render();
        renderFocusTagDropdown({focusActive: true});
    }
});
fappTagMenu.addEventListener('click', event => {
    event.stopPropagation();
});
fappTagAddBtn.addEventListener('click', event => {
    event.stopPropagation();
    addCustomFocusTag();
});
fappTagNewInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        event.preventDefault();
        addCustomFocusTag();
    }
});
for (const btn of fappAudioBtns) {
    btn.addEventListener('click', () => {
        state.focusAudio = btn.dataset.faudio;
        showToast(state.focusAudio === 'Off' ? 'Ambient sound stopped' : `Playing ${state.focusAudio}`);
        render();
    });
}

capsuleToggleBtn.addEventListener('click', toggleFocus);
capsuleSkipBtn.addEventListener('click', skipPhase);
expandedFocusToggle.addEventListener('click', toggleFocus);
expandedFocusSkip.addEventListener('click', skipPhase);
expandedFocusMode.addEventListener('click', toggleFocusDisplayMode);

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
        for (const other of clipFilterBtns) {
            const active = other === btn;
            other.classList.toggle('is-active', active);
            other.setAttribute('aria-pressed', String(active));
        }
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

const sceneTabsList = Array.from(sceneTabs);
for (const tab of sceneTabsList) {
    tab.addEventListener('click', () => {
        clearInitialIslandCue();
        applyScene(tab.dataset.scene);
    });
    tab.addEventListener('keydown', event => {
        const index = sceneTabsList.indexOf(tab);
        if (index < 0)
            return;
        let nextIndex = -1;
        if (event.key === 'ArrowRight')
            nextIndex = (index + 1) % sceneTabsList.length;
        else if (event.key === 'ArrowLeft')
            nextIndex = (index - 1 + sceneTabsList.length) % sceneTabsList.length;
        else if (event.key === 'Home')
            nextIndex = 0;
        else if (event.key === 'End')
            nextIndex = sceneTabsList.length - 1;

        if (nextIndex >= 0) {
            event.preventDefault();
            clearInitialIslandCue();
            const nextTab = sceneTabsList[nextIndex];
            applyScene(nextTab.dataset.scene);
            nextTab.focus();
        }
    });
}

document.addEventListener('keydown', event => {
    if (event.key !== 'Escape')
        return;
    if (state.focusTagMenuOpen) {
        state.focusTagMenuOpen = false;
        render();
        restoreFocusSafely(fappTagTrigger, fappCloseBtn);
    } else if (state.focusAppOpen) {
        closeFocusApp();
    } else if (state.expanded) {
        const returnTarget = islandReturnTarget;
        islandReturnTarget = null;
        state.expanded = false;
        state.editPillOpen = false;
        render();
        restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
    } else if (state.scene === 'tools' || state.scene === 'manager' || state.fullscreen || state.micro) {
        applyScene('focus');
        restoreFocusSafely(getActiveSceneTab(), islandCompactBtn);
    }
});

for (const btn of document.querySelectorAll('[data-try]')) {
    btn.addEventListener('click', () => {
        clearInitialIslandCue();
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
        } else if (target === 'shelf') {
            state.selectedMgrId = 'shelf';
            applyScene('manager');
        } else if (target === 'salah') {
            state.selectedMgrId = 'salah';
            applyScene('manager');
        } else if (target === 'touchpad') {
            state.selectedMgrId = 'touchpad';
            applyScene('manager');
        } else if (target === 'fullscreen') {
            applyScene('fullscreen');
        } else if (target === 'focus') {
            applyScene('focus', {autoStart: true});
        }
        stage.scrollIntoView({behavior: 'smooth', block: 'center'});
    });
}

const INSTALL_CLONE_PREFIX = 'git clone https://github.com/bedwen/nomon.git && cd nomon && ';
const CORE_INSTALL_EXTS = ['island', 'inset', 'file', 'clip', 'focus', 'shelf'];
const EXPERIMENTAL_INSTALL_EXTS = ['salah', 'touchpad'];
const ALL_INSTALL_EXTS = [...CORE_INSTALL_EXTS, ...EXPERIMENTAL_INSTALL_EXTS];

function initInstallSelector() {
    const selector = document.getElementById('installSelector');
    const cmdEl = document.getElementById('installCmd');
    const copyBtn = document.getElementById('installCopyBtn');
    const summaryEl = document.getElementById('installSummary');
    const installLine = document.getElementById('installLine');
    const presetCoreBtn = document.getElementById('installPresetCore');
    const presetAllBtn = document.getElementById('installPresetAll');
    const presetNoneBtn = document.getElementById('installPresetNone');

    if (!selector || !cmdEl || !copyBtn || !summaryEl || !installLine)
        return;

    const checkboxes = Array.from(selector.querySelectorAll('input[name="install-ext"]'));

    const updateInstallCommand = () => {
        const selected = checkboxes.filter(cb => cb.checked).map(cb => cb.value);
        const isExactCore = selected.length === CORE_INSTALL_EXTS.length &&
            CORE_INSTALL_EXTS.every(slug => selected.includes(slug));
        const isAll = selected.length === ALL_INSTALL_EXTS.length &&
            ALL_INSTALL_EXTS.every(slug => selected.includes(slug));
        const selectedExperimental = EXPERIMENTAL_INSTALL_EXTS.filter(slug => selected.includes(slug));
        const formatExpName = slug => slug.charAt(0).toUpperCase() + slug.slice(1);
        const expListText = selectedExperimental.map(formatExpName).join(' and ');

        if (selected.length === 0) {
            cmdEl.textContent = '# Select at least one extension above to generate an install command';
            copyBtn.setAttribute('data-copy', '');
            copyBtn.disabled = true;
            installLine.classList.add('is-empty');
            summaryEl.textContent = 'No extensions selected. Choose at least one module above.';
            return;
        }

        let makeCmd;
        if (isExactCore)
            makeCmd = 'make install';
        else if (isAll)
            makeCmd = 'make install EXTS=all';
        else if (selected.length === 1)
            makeCmd = `make install EXT=${selected[0]}`;
        else
            makeCmd = `make install EXTS="${selected.join(' ')}"`;

        const fullCmd = `${INSTALL_CLONE_PREFIX}${makeCmd}`;
        cmdEl.textContent = fullCmd;
        copyBtn.setAttribute('data-copy', fullCmd);
        copyBtn.disabled = false;
        installLine.classList.remove('is-empty');

        if (isExactCore) {
            summaryEl.textContent = '6 core extensions selected (default). Experimental extensions are opt-in.';
        } else if (isAll) {
            summaryEl.textContent = `All ${ALL_INSTALL_EXTS.length} extensions selected, including experimental ${expListText}.`;
        } else {
            const noun = selected.length === 1 ? 'extension' : 'extensions';
            const expNote = selectedExperimental.length > 0 ? ` (includes experimental ${expListText})` : '';
            summaryEl.textContent = `${selected.length} ${noun} selected${expNote}.`;
        }
    };

    for (const cb of checkboxes)
        cb.addEventListener('change', updateInstallCommand);

    presetCoreBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = CORE_INSTALL_EXTS.includes(cb.value);
        updateInstallCommand();
    });

    presetAllBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = true;
        updateInstallCommand();
    });

    presetNoneBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = false;
        updateInstallCommand();
    });

    window.addEventListener('pageshow', updateInstallCommand);
    updateInstallCommand();
}

const copyResetTimers = new WeakMap();
for (const btn of document.querySelectorAll('[data-copy]')) {
    btn.dataset.originalLabel = btn.textContent;
    btn.addEventListener('click', async () => {
        if (btn.disabled)
            return;
        const text = btn.getAttribute('data-copy') || '';
        if (!text)
            return;
        const original = btn.dataset.originalLabel || 'Copy';
        const pendingTimer = copyResetTimers.get(btn);
        if (pendingTimer)
            window.clearTimeout(pendingTimer);
        try {
            await navigator.clipboard.writeText(text);
            btn.textContent = 'Copied';
            btn.classList.add('is-copied');
            const timerId = window.setTimeout(() => {
                btn.textContent = original;
                btn.classList.remove('is-copied');
                copyResetTimers.delete(btn);
            }, 1400);
            copyResetTimers.set(btn, timerId);
        } catch {
            btn.textContent = 'Failed';
            btn.classList.remove('is-copied');
            const timerId = window.setTimeout(() => {
                btn.textContent = original;
                copyResetTimers.delete(btn);
            }, 1200);
            copyResetTimers.set(btn, timerId);
        }
    });
}

const UPDATES_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatUpdateDate(isoDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
    if (!match)
        return '';
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);
    const monthName = UPDATES_MONTHS[monthIndex];
    if (!monthName || day < 1 || day > 31)
        return '';
    return `${monthName} ${day}, ${year}`;
}

function renderUpdatesMessage(container, message) {
    container.textContent = '';
    const li = document.createElement('li');
    li.className = 'updates-empty';
    li.textContent = message;
    container.appendChild(li);
}

function renderUpdatesList(container, entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        renderUpdatesMessage(container, 'No updates yet.');
        return;
    }

    container.textContent = '';
    let rendered = 0;

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object')
            continue;
        const title = typeof entry.title === 'string' ? entry.title.trim() : '';
        const description = typeof entry.description === 'string' ? entry.description.trim() : '';
        const formattedDate = formatUpdateDate(entry.date);
        if (!title || !description)
            continue;

        rendered += 1;
        const isStarred = entry.starred === true;
        const li = document.createElement('li');
        const itemClasses = ['update-item'];
        if (rendered <= 5)
            itemClasses.push(`is-recent-${rendered}`);
        if (isStarred)
            itemClasses.push('is-starred');
        li.className = itemClasses.join(' ');

        const head = document.createElement('div');
        head.className = 'update-head';

        const titleEl = document.createElement('span');
        titleEl.className = 'update-title';
        const titleText = document.createElement('span');
        titleText.className = 'update-title-text';
        titleText.textContent = title;
        titleEl.appendChild(titleText);

        if (isStarred) {
            const starSvg = document.createElementNS(SVG_NS, 'svg');
            starSvg.setAttribute('class', 'update-star');
            starSvg.setAttribute('width', '11');
            starSvg.setAttribute('height', '11');
            starSvg.setAttribute('viewBox', '0 0 16 16');
            starSvg.setAttribute('fill', 'currentColor');
            starSvg.setAttribute('role', 'img');
            starSvg.setAttribute('aria-label', 'Featured update');
            const starPath = document.createElementNS(SVG_NS, 'path');
            starPath.setAttribute('d', 'M8 1.5l1.95 4.05 4.45.62-3.23 3.12.78 4.43L8 11.6l-3.95 2.12.78-4.43L1.6 6.17l4.45-.62L8 1.5z');
            starSvg.appendChild(starPath);
            titleEl.appendChild(starSvg);
        }
        head.appendChild(titleEl);

        if (formattedDate) {
            const timeEl = document.createElement('time');
            timeEl.className = 'update-date';
            timeEl.setAttribute('datetime', String(entry.date).trim());
            timeEl.textContent = formattedDate;
            head.appendChild(timeEl);
        }

        const descEl = document.createElement('p');
        descEl.className = 'update-desc';
        descEl.textContent = description;

        li.appendChild(head);
        li.appendChild(descEl);
        container.appendChild(li);
    }

    if (rendered === 0)
        renderUpdatesMessage(container, 'No updates yet.');
}

async function loadUpdates() {
    const container = document.getElementById('updatesList');
    if (!container)
        return;

    try {
        const response = await fetch('./updates.json', {cache: 'no-cache'});
        if (!response.ok)
            throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        renderUpdatesList(container, data);
    } catch {
        renderUpdatesMessage(container, 'Updates unavailable.');
    }
}

updateClock();
window.setInterval(updateClock, 30_000);
render();
initInstallSelector();
loadUpdates();
