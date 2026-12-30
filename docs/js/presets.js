/**
 * docs/js/presets.js
 *
 * Preview constants, extension catalog presets, icon paths, and initial state
 * factory for the interactive Nomon documentation showcase.
 */

export const FOCUS_SEC = 25 * 60;
export const SHORT_BREAK_SEC = 5 * 60;
export const LONG_BREAK_SEC = 15 * 60;
export const RING_CIRC = 477.52;

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const ICON_PLAY = '<path d="M4.5 2.5l9 5.5-9 5.5V2.5z"/>';
export const ICON_PAUSE = '<rect x="3.5" y="2.5" width="3" height="11" rx="0.9"/><rect x="9.5" y="2.5" width="3" height="11" rx="0.9"/>';
export const ICON_VOLUME = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5"/>';
export const ICON_VOLUME_MUTED = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M10.8 6l3.4 4M14.2 6l-3.4 4"/>';

export const MEDIA_TRACKS = [
    {title: 'Still Water', artist: 'Ambient Tapes', durationSec: 246},
    {title: 'North Fog', artist: 'Field Recordings', durationSec: 218},
];

export const DEFAULT_PILL_ITEMS = [
    {id: 'workspace', label: 'Workspace', on: true},
    {id: 'media', label: 'Media', on: true},
    {id: 'clock', label: 'Clock', on: true},
    {id: 'notifications', label: 'Notifications', on: true},
    {id: 'battery', label: 'Battery', on: true},
];

export const SCENE_HINTS = {
    focus: 'Click the timer to start, or click the bar to expand all controls.',
    workspace: 'Inset tiles windows cleanly between Nomon Island and the dock (micro-capsule paused).',
    tools: 'Hover Convert, Compress, or Archive for sub-arcs, or switch to Clip Palette.',
    clip: 'Search, filter, pin, or copy clipboard entries, or toggle incognito pause.',
    manager: 'Select any extension to preview it, toggle it on or off, or run quality checks.',
    fullscreen: 'Inset off & fullscreen: dock hides, Focus hides, and Island rests as a micro-capsule.',
};

export const MANAGER_EXTS = [
    {id: 'clip', name: 'Clip', uuid: 'clip@nomon.local', enabled: true, desc: 'Local clipboard palette with search, category filters, pinned snippets, expandable inline preview/editor, Ctrl+1–9 quick select, incognito pause, and color swatches.', preview: 'clip'},
    {id: 'file', name: 'File', uuid: 'file@nomon.local', enabled: true, desc: 'Cursor radial wheel for non-destructive Convert, Clean, Compress, Archive, safe two-stage Extract, Merge and Split PDF, 90°/180° Rotate, SHA-256 checksums, and interactive notifications.', preview: 'file'},
    {id: 'focus', name: 'Focus', uuid: 'focus@nomon.local', enabled: true, desc: 'Pomodoro timer with companion capsule or integrated Island mode, lockscreen pause/auto-resume, +5m extension, quick mute, break alerts, setup wizard, automatic DND, and GTK 4 app with CSV/JSON export.', preview: 'focus'},
    {id: 'inset', name: 'Inset', uuid: 'inset@nomon.local', enabled: true, desc: 'Automatic BSP tiling and maximized window padding with custom gaps, Smart Gaps, three-column and drag-snap layouts, multi-zone overlay, four-way directional focus, and WM_CLASS floating rules.', preview: 'inset'},
    {id: 'island', name: 'Island', uuid: 'island@nomon.local', enabled: true, desc: 'Floating top capsule with reorderable modules, unified Workspace/Inset bar, volume and brightness sliders, media seek bar, audio switcher, Bluetooth drawer, liquid-droplet OSD, grouped notifications, and Shelf thumbnails.', preview: 'island'},
    {id: 'salah', name: 'Salah', badge: 'Experimental', uuid: 'salah@nomon.local', enabled: false, desc: 'Experimental offline prayer times and Hijri calendar computed locally via the Jean Meeus solar ephemeris with pre-prayer reminders and optional Island card.', preview: 'salah'},
    {id: 'shelf', name: 'Shelf', badge: 'Beta', uuid: 'shelf@nomon.local', enabled: true, desc: 'Offline temporary drag-and-drop staging shelf (Super+Alt+S) for local files, text snippets, links, and images with 3–8 slots, thumbnail/text previews, batch Send to File and Copy All, and Island integration.', preview: 'shelf'},
    {id: 'touchpad', name: 'Touchpad', badge: 'Beta · Experimental', uuid: 'touchpad@nomon.local', enabled: false, desc: 'Experimental hybrid touchpad control surface with perimeter edge sliders, a center action grid, per-app WM_CLASS profiles, and custom shortcut/command actions. Runs without root in Gesture mode, or with an optional read-only (MODE="0640") nomon-touchpad udev rule.', preview: 'touchpad'},
];

export const FILE_SLICES = [
    {id: 'convert', label: 'Convert', subs: ['PNG', 'JPG', 'WEBP', 'PDF']},
    {id: 'rotate', label: 'Rotate', subs: ['90° CW', '90° CCW', '180°']},
    {id: 'compress', label: 'Compress', subs: ['Web', '50%', '1920px']},
    {id: 'archive', label: 'Archive', subs: ['ZIP', 'TAR.ZST', 'Extract']},
    {id: 'split-pdf', label: 'Split PDF', subs: null},
    {id: 'clean', label: 'Clean', subs: null},
];

export const INITIAL_CLIP_ENTRIES = [
    {id: 1, kind: 'link', text: 'https://gnome.org/design', meta: 'Pinned · gnome.org · 24 B', pinned: true},
    {id: 2, kind: 'color', text: '#78aeed', color: '#78aeed', meta: 'Color · 7 B', pinned: false},
    {id: 3, kind: 'text', text: 'Saturday train departs at 09:40', meta: 'Text · 31 B', pinned: false},
    {id: 4, kind: 'image', text: 'harbor-dusk.png', meta: 'PNG · 148 KB', pinned: false},
];

export const INSTALL_CLONE_PREFIX = 'git clone https://github.com/bedwen/nomon.git && cd nomon && ';
export const CORE_INSTALL_EXTS = ['island', 'inset', 'file', 'clip', 'focus', 'shelf'];
export const EXPERIMENTAL_INSTALL_EXTS = ['salah', 'touchpad'];
export const ALL_INSTALL_EXTS = [...CORE_INSTALL_EXTS, ...EXPERIMENTAL_INSTALL_EXTS];

export function createInitialState() {
    return {
        scene: 'focus',
        expanded: false,
        micro: false,
        fullscreen: false,
        insetEnabled: true,
        inset: false,
        workspace: 1,
        volume: 72,
        brightness: 82,
        muted: false,
        lastVolume: 72,
        dnd: false,
        nightLight: false,
        mediaPlaying: true,
        mediaPosition: 42,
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
}
