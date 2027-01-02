export const FOCUS_SEC = 25 * 60;
export const SHORT_BREAK_SEC = 5 * 60;
export const LONG_BREAK_SEC = 15 * 60;
export const RING_CIRC = 477.52;
export const SVG_NS = 'http://www.w3.org/2000/svg';
export const ICON_PLAY = '<path d="M4.5 2.5l9 5.5-9 5.5V2.5z"/>';
export const ICON_PAUSE = '<rect x="3.5" y="2.5" width="3" height="11" rx="0.9"/><rect x="9.5" y="2.5" width="3" height="11" rx="0.9"/>';
export const ICON_VOLUME = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5"/>';
export const ICON_VOLUME_MUTED = '<path d="M2.5 6.2h2.5L8.5 3v10L5 9.8H2.5z"/><path d="M10.8 6l3.4 4M14.2 6l-3.4 4"/>';
export const ICON_MIC = '<rect x="5.5" y="2" width="5" height="8" rx="2.5"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M5.5 14h5"/>';
export const ICON_MIC_MUTED = '<rect x="5.5" y="2" width="5" height="8" rx="2.5"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M2.5 2.5l11 11"/>';
export const MEDIA_TRACKS = [
 {title: 'Still Water', artist: 'Ambient Tapes', durationSec: 246},
 {title: 'North Fog', artist: 'Field Recordings', durationSec: 218},
];
export const AUDIO_OUTPUT_DEVICES = [
 {id: 'speakers', label: 'Built-in Speakers', detail: 'Line Out'},
 {id: 'headphones', label: 'Studio Headphones', detail: 'USB Audio'},
 {id: 'monitor', label: 'Monitor Audio', detail: 'DisplayPort'},
];
export const APP_MIXER_STREAMS = [
 {id: 'music', label: 'Music', volume: 82},
 {id: 'web', label: 'Web', volume: 65},
 {id: 'calls', label: 'Calls', volume: 90},
 {id: 'video', label: 'Video', volume: 54},
];
export const POWER_PROFILES = [
 {id: 'saver', label: 'Saver'},
 {id: 'balanced', label: 'Balanced'},
 {id: 'perf', label: 'Perf'},
];
export const AGENDA_ITEMS = [
 {time: '14:00', title: 'Deep Work sprint', meta: 'Nomon Focus · 25 min'},
 {time: '15:38', title: 'Asr prayer', meta: 'Offline schedule'},
 {time: '17:00', title: 'Review design notes', meta: 'notes.md'},
];
export const DEFAULT_PILL_ITEMS = [
 {id: 'workspace', label: 'Workspace', on: true},
 {id: 'media', label: 'Media', on: true},
 {id: 'activity', label: 'Live Activity', on: true},
 {id: 'clock', label: 'Clock', on: true},
 {id: 'notifications', label: 'Notifications', on: true},
 {id: 'battery', label: 'Battery', on: true},
];
export const SCENE_HINTS = {
 focus: 'Click the timer to start, or click the bar for Calendar, BT/Wi-Fi/Power, sliders, and Live Activity.',
 workspace: 'Inset tiles windows cleanly between Nomon Island and the dock (micro-capsule paused).',
 tools: 'Hover Convert, Compress, or Archive for sub-arcs, or switch to Clip Palette.',
 clip: 'Search, filter, pin, or copy clipboard entries, or toggle incognito pause.',
 command: 'Type to filter apps, windows, math, unit conversions, or system actions.',
 shelf: 'Select a slot to stage, pin, run Drop & Transform, or preview optional TTL expiration.',
 salah: 'Preview local offline prayer times, countdown, and opt-in Silent Prayer Mode.',
 touchpad: 'Hover or click perimeter edges and center tiles to preview zone mappings and grid layouts.',
 manager: 'Explore Extensions, Integrations, Appearance, Shortcuts, Profiles & Backup, Pill Editor, and per-extension settings.',
 fullscreen: 'Inset off & fullscreen: dock hides, Focus hides, and Island rests as a micro-capsule.',
};
export const MANAGER_EXTS = [
 {id: 'clip', name: 'Clip', uuid: 'clip@nomon.local', enabled: true, desc: 'Local clipboard palette with search, category filters, pinned snippets, smart text and color transforms, optional layout-aware virtual auto-paste, multi-MIME image support, inline preview/editor, Ctrl + 1–9 quick select, and incognito pause.', preview: 'clip'},
 {id: 'command', name: 'Command', uuid: 'command@nomon.local', enabled: true, desc: 'Offline keyboard command palette and launcher for installed apps, open windows, inline recursive calculator, universal unit conversion, system actions, and optional Clip, Shelf, Focus, and File D-Bus bridges.', preview: 'command'},
 {id: 'file', name: 'File', uuid: 'file@nomon.local', enabled: true, desc: 'Cursor radial wheel for non-destructive Convert, Clean, Compress, Archive, safe two-stage Extract, chained workflows, Merge and Split PDF, 90°/180° Rotate, SHA-256 checksums, and interactive notifications.', preview: 'file'},
 {id: 'focus', name: 'Focus', uuid: 'focus@nomon.local', enabled: true, desc: 'Pomodoro timer with companion capsule or integrated Island mode, lockscreen pause/auto-resume, +5m extension, quick mute, break alerts, automatic DND, and GTK 4 app with tag heatmap and CSV/JSON export.', preview: 'focus'},
 {id: 'inset', name: 'Inset', uuid: 'inset@nomon.local', enabled: true, desc: 'Automatic BSP tiling and maximized window padding with custom gaps, Smart Gaps, saveable workspace profiles, three-column and drag-snap layouts, multi-zone overlay, four-way directional focus, and floating rules.', preview: 'inset'},
 {id: 'island', name: 'Island', uuid: 'island@nomon.local', enabled: true, desc: 'Floating top capsule with clickable calendar agenda, unified BT/Wi-Fi/Power controls, frosted sliders, scrollable per-app audio mixer, Live Activity progress bar, media seek bar, output picker, mic toggle, and Shelf thumbnails.', preview: 'island'},
 {id: 'salah', name: 'Salah', badge: 'Experimental', uuid: 'salah@nomon.local', enabled: false, desc: 'Experimental offline prayer times and Hijri calendar with 140 offline city presets, local Jean Meeus solar ephemeris, pre-prayer reminders, opt-in Silent Prayer Mode, and optional Island card.', preview: 'salah'},
 {id: 'shelf', name: 'Shelf', badge: 'Beta', uuid: 'shelf@nomon.local', enabled: true, desc: 'Offline temporary drag-and-drop staging shelf (Super + Alt + S) for local files, text snippets, links, and images with 3–8 slots, optional TTL expiration (Off by default), Drop & Transform, and Island integration.', preview: 'shelf'},
 {id: 'touchpad', name: 'Touchpad', badge: 'Beta · Experimental', uuid: 'touchpad@nomon.local', enabled: false, desc: 'Experimental hybrid touchpad control surface with perimeter edge sliders, a center action grid, per-app profiles, and custom shortcut/command actions. Runs without root in Gesture mode, or with an optional read-only (MODE="0640") nomon-touchpad udev rule.', preview: 'touchpad'},
];
export const MANAGER_HUB_TABS = [
 {id: 'extensions', label: 'Extensions'},
 {id: 'integrations', label: 'Integrations'},
 {id: 'appearance', label: 'Appearance'},
 {id: 'shortcuts', label: 'Shortcuts'},
 {id: 'profiles', label: 'Profiles & Backup'},
 {id: 'pill-editor', label: 'Pill Editor'},
];
export const SYNERGY_PRESETS = [
 {
  id: 'shelf-file',
  title: 'Drop & Transform',
  pair: 'Shelf ↔ File',
  companions: ['shelf', 'file'],
  desc: 'Transform staged Shelf items directly in Nomon File and return results to Shelf.',
  defaultEnabled: true,
 },
 {
  id: 'clip-shelf',
  title: 'Quick Stage',
  pair: 'Clip ↔ Shelf',
  companions: ['clip', 'shelf'],
  desc: 'Send text, images, or files from Nomon Clip straight to Nomon Shelf.',
  defaultEnabled: true,
 },
 {
  id: 'focus-inset',
  title: 'Focus Layout Mode',
  pair: 'Focus ↔ Inset',
  companions: ['focus', 'inset'],
  desc: 'Automatically switch to a distraction-free Inset layout during Focus sessions.',
  defaultEnabled: false,
 },
 {
  id: 'salah-focus',
  title: 'Prayer-Aware Pomodoro',
  pair: 'Salah ↔ Focus',
  companions: ['salah', 'focus'],
  desc: 'Suggest adjusted Focus session lengths when a prayer time is approaching.',
  defaultEnabled: false,
 },
];
export const SHORTCUT_OVERVIEW_ITEMS = [
 {module: 'Island', action: 'Toggle expanded panel', shortcut: 'Super + Alt + I'},
 {module: 'Island', action: 'Toggle Shelf panel', shortcut: 'Super + Alt + S'},
 {module: 'Inset', action: 'Toggle Auto-Tile', shortcut: 'Super + Alt + T'},
 {module: 'Inset', action: 'Focus adjacent tile', shortcut: 'Super + Ctrl + H / L / K / J'},
 {module: 'File', action: 'Open radial menu at pointer', shortcut: 'Super + Shift + F'},
 {module: 'Clip', action: 'Toggle clipboard palette', shortcut: 'Super + V'},
 {module: 'Command', action: 'Toggle command palette', shortcut: 'Super + Space'},
 {module: 'Focus', action: 'Start or pause timer', shortcut: 'Super + Alt + F'},
 {module: 'Shelf', action: 'Open staging shelf', shortcut: 'Super + Alt + S'},
 {module: 'Touchpad', action: 'Toggle zone overlay', shortcut: 'Super + Z'},
 {module: 'Manager', action: 'Shortcuts overview', shortcut: 'Ctrl + ? / F1'},
];
export const MANAGER_SETTINGS_DEFS = {
 island: [
  {key: 'live-activity', label: 'Live Activity progress pill', desc: 'Show local task progress inside the compact bar.', value: true},
  {key: 'show-app-volume-mixer', label: 'Per-app audio mixer', desc: 'Show scrollable per-app volume sliders in the audio drawer.', value: true},
  {key: 'show-workspace-indicator', label: 'Workspace indicator', desc: 'Display the active workspace pill in the compact bar.', value: true},
  {key: 'show-system-stats', label: 'Compact system stats', desc: 'Show live CPU and memory usage inside the compact pill.', value: false},
  {key: 'remote-art', label: 'Remote HTTPS album art', desc: 'Disabled by default to preserve offline privacy.', value: false},
 ],
 inset: [
  {key: 'auto-pad-maximize', label: 'Pad maximized windows', desc: 'Keep maximized windows clear of Island and dock.', value: true},
  {key: 'smart-gaps', label: 'Smart Gaps for single window', desc: 'Collapse outer gaps when one window is open.', value: true},
  {key: 'workspace-profiles', label: 'Saveable workspace profiles', desc: 'Switch saved BSP ratios per workspace.', value: true},
  {key: 'focus-layout', label: 'Focus Layout Mode bridge', desc: 'Opt-in distraction-free layout during Focus.', value: false},
 ],
 file: [
  {key: 'non-destructive', label: 'Non-destructive outputs', desc: 'Write converted or compressed copies beside originals.', value: true},
  {key: 'safe-extract', label: 'Two-stage safe extraction', desc: 'Audit archive paths and symlinks before extracting.', value: true},
  {key: 'chained-recipes', label: 'Chained workflow recipes', desc: 'Combine Clean, Compress, and Convert in one pass.', value: true},
  {key: 'synergy-shelf', label: 'Return Shelf job outputs', desc: 'Send transformed results back to Shelf.', value: true},
 ],
 clip: [
  {key: 'auto-paste', label: 'Layout-aware virtual auto-paste', desc: 'Optionally paste selected entries across keyboard layouts.', value: false},
  {key: 'multi-mime-images', label: 'Multi-MIME image clipboard', desc: 'Preserve PNG, JPEG, WebP, and BMP image entries locally.', value: true},
  {key: 'exclude-secrets', label: 'Password manager exclusion', desc: 'Ignore entries copied from secret vaults.', value: true},
  {key: 'quick-stage', label: 'Quick Stage to Shelf', desc: 'Allow sending entries directly to Nomon Shelf.', value: true},
 ],
 command: [
  {key: 'inline-calc', label: 'Inline recursive calculator', desc: 'Evaluate math expressions and copy results offline.', value: true},
  {key: 'unit-convert', label: 'Universal unit conversion', desc: 'Convert length, mass, temperature, and data units locally.', value: true},
  {key: 'window-switch', label: 'Open window switcher', desc: 'Jump directly to running windows across workspaces.', value: true},
  {key: 'nomon-bridges', label: 'Nomon D-Bus bridges', desc: 'Query Clip, Shelf, Focus, and File actions in one palette.', value: true},
 ],
 focus: [
  {key: 'auto-dnd', label: 'Automatic Do Not Disturb', desc: 'Silence alerts while a focus phase is running.', value: true},
  {key: 'lockscreen-pause', label: 'Pause on screen lock', desc: 'Pause timer on lock and resume on unlock.', value: true},
  {key: 'synergy-inset-focus-profile', label: 'Inset Focus layout profile', desc: 'Apply Zen, Coding, Freeform, or Edge-to-Edge during Focus.', value: true},
  {key: 'synergy-salah-buffer-minutes', label: 'Prayer buffer timing', desc: 'Reserve minutes before prayer when adjusting sprint length.', value: true},
 ],
 shelf: [
  {key: 'persist-items', label: 'Persist items across restarts', desc: 'Save staged items locally with owner-only permissions.', value: true},
  {key: 'ttl-default', label: 'Auto-expire unpinned items (TTL)', desc: 'Default is Off (0 min). Pinned items are always exempt.', value: false},
  {key: 'clear-logout', label: 'Clear unpinned on logout', desc: 'Remove unpinned items when session ends.', value: false},
  {key: 'drop-transform', label: 'Drop & Transform bridge', desc: 'Send staged items to Nomon File over local D-Bus.', value: true},
 ],
 salah: [
  {key: 'city-preset', label: '140 offline city presets', desc: 'Select from 140 built-in world cities with zero network access.', value: true},
  {key: 'local-ephemeris', label: 'Local solar ephemeris', desc: 'Zero network calls; computed locally from coordinates.', value: true},
  {key: 'reminders', label: 'Pre-prayer reminders', desc: 'Show a calm reminder 15 minutes before prayer time.', value: true},
  {key: 'silent-mode', label: 'Silent Prayer Mode (opt-in)', desc: 'Temporarily mute output audio at prayer time (default Off).', value: false},
 ],
 touchpad: [
  {key: 'gesture-mode', label: 'Root-free Gesture mode', desc: 'Runs inside the shell without extra permissions.', value: true},
  {key: 'perimeter-edges', label: 'Perimeter edge sliders', desc: 'Left Brightness, Right Volume, Top Track, Bottom Workspace.', value: true},
  {key: 'center-grid', label: '2 × 3 center action grid', desc: 'Six quick action tiles separated by a deadzone.', value: true},
  {key: 'suppress-osd', label: 'Suppress duplicate system OSD', desc: 'Use the calm overlay feedback while dragging.', value: true},
 ],
};
export const PROFILE_PRESETS = [
 {id: 'minimal', label: 'Minimal', desc: 'Island + Inset only for a distraction-free bar and tiling.'},
 {id: 'productivity', label: 'Productivity', desc: 'Core 7 extensions with Shelf ↔ File and Clip ↔ Shelf ready.'},
 {id: 'full', label: 'Full Suite', desc: 'Enable all 9 modules including Salah and Touchpad.'},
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
export const SHELF_TTL_OPTIONS = [
 {id: 'off', minutes: 0, label: 'Off'},
 {id: '1h', minutes: 60, label: '1h'},
 {id: '6h', minutes: 360, label: '6h'},
 {id: '24h', minutes: 1440, label: '24h'},
 {id: 'logout', minutes: -1, label: 'On Logout'},
];
export const INITIAL_SHELF_SLOTS = [
 {id: 1, kind: 'file', label: 'spec.pdf', detail: 'PDF · 1.2 MB', pinned: true, transformed: false},
 {id: 2, kind: 'link', label: 'gnome.org', detail: 'Link · 24 B', pinned: false, transformed: false},
 {id: 3, kind: 'image', label: 'shot.png', detail: 'PNG · 420 KB', pinned: false, transformed: false},
 {id: 4, kind: 'text', label: 'Sprint notes', detail: 'Text · 118 B', pinned: false, transformed: false},
 {id: 5, kind: 'empty', label: 'Empty slot', detail: 'Click to stage', pinned: false, transformed: false},
];
export const SALAH_SCHEDULE = [
 {id: 'fajr', name: 'Fajr', time: '05:14', active: false},
 {id: 'dhuhr', name: 'Dhuhr', time: '12:22', active: false},
 {id: 'asr', name: 'Asr', time: '15:38', active: true},
 {id: 'maghrib', name: 'Maghrib', time: '18:04', active: false},
 {id: 'isha', name: 'Isha', time: '19:28', active: false},
];
export const SALAH_CITIES = [
 {id: 'london', name: 'London', region: 'UK', times: ['05:14', '12:22', '15:38', '18:04', '19:28']},
 {id: 'new-york', name: 'New York', region: 'US', times: ['05:31', '12:58', '16:21', '19:10', '20:32']},
 {id: 'cairo', name: 'Cairo', region: 'Egypt', times: ['04:42', '12:01', '15:28', '18:11', '19:29']},
 {id: 'istanbul', name: 'Istanbul', region: 'Europe/Asia', times: ['05:24', '13:09', '16:36', '19:19', '20:41']},
 {id: 'tokyo', name: 'Tokyo', region: 'Japan', times: ['04:18', '11:46', '15:12', '17:54', '19:11']},
 {id: 'jakarta', name: 'Jakarta', region: 'Indonesia', times: ['04:39', '11:55', '15:14', '17:52', '19:02']},
 {id: 'sydney', name: 'Sydney', region: 'Australia', times: ['05:06', '12:34', '15:56', '18:22', '19:41']},
 {id: 'sao-paulo', name: 'São Paulo', region: 'Brazil', times: ['05:02', '12:12', '15:31', '18:06', '19:18']},
];
export const TOUCHPAD_EDGES = [
 {id: 'left', label: 'Left edge', action: 'Brightness'},
 {id: 'right', label: 'Right edge', action: 'Volume'},
 {id: 'top', label: 'Top edge', action: 'Media Track'},
 {id: 'bottom', label: 'Bottom edge', action: 'Workspace'},
];
export const TOUCHPAD_GRID_ACTIONS = [
 {id: 'mic-mute', label: 'Mic Mute'},
 {id: 'screenshot', label: 'Screenshot'},
 {id: 'night-light', label: 'Night Light'},
 {id: 'media-play-pause', label: 'Play / Pause'},
 {id: 'dnd-toggle', label: 'Do Not Disturb'},
 {id: 'dark-style', label: 'Dark Style'},
 {id: 'volume-mute', label: 'Volume Mute'},
 {id: 'overview', label: 'Overview'},
 {id: 'lock-screen', label: 'Lock Screen'},
];
export const COMMAND_PREVIEW_ITEMS = [
 {id: 'calc', kind: 'Calc', title: '24 * 15 + 40 = 400', meta: 'Inline calculator · Enter to copy', query: '24*15+40'},
 {id: 'unit', kind: 'Units', title: '12 km → 7.46 mi', meta: 'Unit conversion · Enter to copy', query: '12 km to mi'},
 {id: 'app', kind: 'App', title: 'Text Editor', meta: 'Launch installed application', query: 'editor'},
 {id: 'win', kind: 'Window', title: 'notes.md — Workspace 1', meta: 'Switch to open window', query: 'notes'},
 {id: 'bridge', kind: 'Bridge', title: 'Focus · Start 25m sprint', meta: 'Nomon Focus D-Bus bridge', query: 'focus'},
 {id: 'sys', kind: 'Action', title: 'Toggle Keep-Awake', meta: 'System & Island session action', query: 'awake'},
];
export const INSTALL_CLONE_PREFIX = 'git clone https://github.com/bedwen/nomon.git && cd nomon && ';
export const CORE_INSTALL_EXTS = ['island', 'inset', 'file', 'clip', 'command', 'focus', 'shelf'];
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
  micMuted: false,
  lastVolume: 72,
  audioOutId: 'speakers',
  audioOutMenuOpen: false,
  appMixerOpen: false,
  appMixerVolumes: Object.fromEntries(APP_MIXER_STREAMS.map(s => [s.id, s.volume])),
  calendarOpen: false,
  btEnabled: true,
  wifiEnabled: true,
  powerProfileIndex: 1,
  liveActivityActive: true,
  liveActivityRunning: true,
  liveActivityProgress: 64,
  liveActivityLabel: 'Archive assets.tar.zst',
  dnd: false,
  keepAwake: false,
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
  managerHubTab: 'extensions',
  managerSettingsExtId: null,
  managerSettingsState: Object.fromEntries(
   Object.entries(MANAGER_SETTINGS_DEFS).map(([extId, defs]) => [
    extId,
    Object.fromEntries(defs.map(def => [def.key, def.value])),
   ])
  ),
  synergyState: Object.fromEntries(
   SYNERGY_PRESETS.map(item => [item.id, item.defaultEnabled])
  ),
  appearanceMode: 'dark',
  appearanceSync: false,
  appearanceSurface: 'Obsidian',
  appearanceAccent: 'Nomon Monochrome',
  shelfSlots: INITIAL_SHELF_SLOTS.map(slot => ({...slot})),
  shelfSelectedId: 1,
  shelfTtlMinutes: 0,
  salahSelectedId: 'asr',
  salahCityId: 'london',
  salahCityQuery: '',
  salahSilentOptIn: false,
  salahMuted: false,
  touchpadActiveZone: 'right',
  touchpadLayout: '2x3',
  commandQuery: '',
  commandFilter: 'All',
  commandSelectedId: 'calc',
 };
}
