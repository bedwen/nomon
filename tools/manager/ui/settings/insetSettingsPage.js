/**
 * tools/manager/ui/settings/insetSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Inset in Nomon Manager.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O, zero raw
 * accelerator text entry fields, all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    createBoundSwitchRow,
    createColorActionRow,
    createIntSpinRow,
    createShortcutGroupController,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetBoolean,
    safeGetInt,
    safeGetString,
    safeGetStrv,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Inset Settings';

const AUTO_PAD_ACTIVE_SUBTITLE =
    'Automatically inset newly maximized normal windows within the monitor work area.';
const AUTO_PAD_PAUSED_SUBTITLE =
    'Paused while Auto-tile windows is enabled (auto-tiling manages all normal windows).';
const AUTO_PAD_INSET_OFF_SUBTITLE =
    'Paused while Inset framing is disabled.';
const RESPECT_DOCK_ACTIVE_SUBTITLE =
    'Keep padded and tiled windows clear of an active auto-hiding or intellihide dock.';
const RESPECT_DOCK_PINNED_SUBTITLE =
    'Unavailable while Disable dock auto-hide is enabled (a fixed dock already reserves screen edge area).';
const DOCK_CLEARANCE_ACTIVE_SUBTITLE =
    'Override clearance along an active floating dock edge (0 = auto-detect; ignored for fixed or disabled docks).';
const DOCK_CLEARANCE_PINNED_SUBTITLE =
    'Unavailable while Disable dock auto-hide is enabled (a fixed dock already reserves screen edge area).';

const SNAP_LAYOUT_PRESET_OPTIONS = Object.freeze([
    Object.freeze({id: '2x2', label: '2×2 Grid'}),
    Object.freeze({id: 'thirds', label: 'Thirds'}),
    Object.freeze({id: 'priority-center', label: 'Priority Center'}),
]);

const SNAP_OVERLAY_MODIFIER_OPTIONS = Object.freeze([
    Object.freeze({id: 'shift', label: 'Shift'}),
    Object.freeze({id: 'ctrl', label: 'Ctrl'}),
    Object.freeze({id: 'alt', label: 'Alt'}),
    Object.freeze({id: 'super', label: 'Super'}),
]);

const AUTO_TILE_SHORTCUTS = Object.freeze([
    Object.freeze({key: 'toggle-auto-tile', label: 'Toggle Auto-Tiling', defaultBinding: '<Super><Alt>t'}),
    Object.freeze({key: 'toggle-floating', label: 'Toggle Window Floating', defaultBinding: '<Super><Alt>g'}),
    Object.freeze({key: 'toggle-floating-app', label: 'Toggle App Floating Rule', defaultBinding: '<Super><Shift>c'}),
    Object.freeze({key: 'rotate-split', label: 'Rotate Split Orientation', defaultBinding: '<Super><Alt>r'}),
    Object.freeze({key: 'swap-left', label: 'Swap Window Left', defaultBinding: '<Super><Control><Shift>Left'}),
    Object.freeze({key: 'swap-right', label: 'Swap Window Right', defaultBinding: '<Super><Control><Shift>Right'}),
    Object.freeze({key: 'swap-up', label: 'Swap Window Up', defaultBinding: '<Super><Control><Shift>Up'}),
    Object.freeze({key: 'swap-down', label: 'Swap Window Down', defaultBinding: '<Super><Control><Shift>Down'}),
    Object.freeze({key: 'focus-left', label: 'Focus Window Left', defaultBinding: '<Super><Control>h'}),
    Object.freeze({key: 'focus-right', label: 'Focus Window Right', defaultBinding: '<Super><Control>l'}),
    Object.freeze({key: 'focus-up', label: 'Focus Window Up', defaultBinding: '<Super><Control>k'}),
    Object.freeze({key: 'focus-down', label: 'Focus Window Down', defaultBinding: '<Super><Control>j'}),
    Object.freeze({key: 'resize-grow-width', label: 'Grow Tiled Window Width', defaultBinding: '<Super><Control><Alt>Right'}),
    Object.freeze({key: 'resize-shrink-width', label: 'Shrink Tiled Window Width', defaultBinding: '<Super><Control><Alt>Left'}),
    Object.freeze({key: 'resize-grow-height', label: 'Grow Tiled Window Height', defaultBinding: '<Super><Control><Alt>Down'}),
    Object.freeze({key: 'resize-shrink-height', label: 'Shrink Tiled Window Height', defaultBinding: '<Super><Control><Alt>Up'}),
    Object.freeze({key: 'equalize-splits', label: 'Equalize Split Ratios', defaultBinding: '<Super><Alt>e'}),
    Object.freeze({key: 'toggle-zoom', label: 'Toggle Zoom (Monocle)', defaultBinding: '<Super><Alt>z'}),
    Object.freeze({key: 'promote-primary', label: 'Promote Window to Primary', defaultBinding: '<Super><Alt>p'}),
]);

const MANUAL_TILE_SHORTCUTS = Object.freeze([
    Object.freeze({key: 'tile-fill', label: 'Fill with Gaps', defaultBinding: '<Super><Alt>Return'}),
    Object.freeze({key: 'tile-left', label: 'Left Half', defaultBinding: '<Super><Control>Left'}),
    Object.freeze({key: 'tile-right', label: 'Right Half', defaultBinding: '<Super><Control>Right'}),
    Object.freeze({key: 'tile-top', label: 'Top Half', defaultBinding: '<Super><Control>Up'}),
    Object.freeze({key: 'tile-bottom', label: 'Bottom Half', defaultBinding: '<Super><Control>Down'}),
    Object.freeze({key: 'tile-top-left', label: 'Top-Left Quarter', defaultBinding: '<Super><Alt>u'}),
    Object.freeze({key: 'tile-top-right', label: 'Top-Right Quarter', defaultBinding: '<Super><Alt>o'}),
    Object.freeze({key: 'tile-bottom-left', label: 'Bottom-Left Quarter', defaultBinding: '<Super><Alt>j'}),
    Object.freeze({key: 'tile-bottom-right', label: 'Bottom-Right Quarter', defaultBinding: '<Super><Alt>k'}),
    Object.freeze({key: 'tile-left-third', label: 'Left Third', defaultBinding: '<Super><Alt>1'}),
    Object.freeze({key: 'tile-center-third', label: 'Center Third', defaultBinding: '<Super><Alt>2'}),
    Object.freeze({key: 'tile-right-third', label: 'Right Third', defaultBinding: '<Super><Alt>3'}),
    Object.freeze({key: 'tile-left-two-thirds', label: 'Left Two-Thirds', defaultBinding: '<Super><Alt>4'}),
    Object.freeze({key: 'tile-right-two-thirds', label: 'Right Two-Thirds', defaultBinding: '<Super><Alt>5'}),
]);

const PROFILE_SHORTCUTS = Object.freeze([
    Object.freeze({key: 'cycle-workspace-profile', label: 'Cycle Workspace Profile', defaultBinding: '<Super><Alt>bracketright'}),
    Object.freeze({key: 'apply-profile-1', label: 'Apply Profile 1', defaultBinding: ''}),
    Object.freeze({key: 'apply-profile-2', label: 'Apply Profile 2', defaultBinding: ''}),
    Object.freeze({key: 'apply-profile-3', label: 'Apply Profile 3', defaultBinding: ''}),
    Object.freeze({key: 'apply-profile-4', label: 'Apply Profile 4', defaultBinding: ''}),
]);

const BUILT_IN_PROFILES = Object.freeze([
    Object.freeze({
        id: 'coding-65-35',
        name: 'Coding 65/35',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.65,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'equal-50-50',
        name: 'Equal 50/50',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.5,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'zen-focus',
        name: 'Zen Focus',
        builtIn: true,
        autoTile: true,
        insetEnabled: true,
        smartGaps: true,
        primaryRatio: 0.62,
        gapsOverride: Object.freeze({topGap: 16, bottomGap: 16, sideGap: 16, innerGap: 12}),
        pinnedWorkspaces: Object.freeze([]),
    }),
    Object.freeze({
        id: 'freeform',
        name: 'Freeform',
        builtIn: true,
        autoTile: false,
        insetEnabled: true,
        smartGaps: false,
        primaryRatio: 0.5,
        gapsOverride: null,
        pinnedWorkspaces: Object.freeze([]),
    }),
]);

const BUILT_IN_PROFILE_IDS = new Set(BUILT_IN_PROFILES.map(p => p.id));
const MAX_CUSTOM_PROFILES = 16;
const PROFILE_ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function slugifyProfileId(name) {
    const base = String(name ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28);
    if (!base)
        return 'custom-profile';
    return /^[a-z0-9]/.test(base) ? base : `p-${base}`.slice(0, 32);
}

function parseCustomProfiles(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return [];
    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }
    if (!Array.isArray(parsed))
        return [];
    const out = [];
    const seen = new Set(BUILT_IN_PROFILE_IDS);
    for (const entry of parsed) {
        if (out.length >= MAX_CUSTOM_PROFILES || !entry || typeof entry !== 'object')
            continue;
        const id = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : '';
        if (!id || !PROFILE_ID_REGEX.test(id) || seen.has(id))
            continue;
        const name = String(entry.name || id).trim().slice(0, 40);
        if (!name)
            continue;
        const ratio = Number(entry.primaryRatio);
        seen.add(id);
        out.push({
            id,
            name,
            builtIn: false,
            autoTile: Boolean(entry.autoTile),
            insetEnabled: entry.insetEnabled === undefined ? true : Boolean(entry.insetEnabled),
            smartGaps: Boolean(entry.smartGaps),
            primaryRatio: Number.isFinite(ratio)
                ? Math.max(0.15, Math.min(0.85, Math.round(ratio * 100) / 100))
                : 0.5,
            gapsOverride: entry.gapsOverride && typeof entry.gapsOverride === 'object'
                ? {...entry.gapsOverride}
                : null,
            pinnedWorkspaces: Array.isArray(entry.pinnedWorkspaces) ? [...entry.pinnedWorkspaces] : [],
        });
    }
    return out;
}

function parseProfileBindings(rawJson) {
    if (typeof rawJson !== 'string' || !rawJson.trim())
        return {};
    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
        if (!/^\d+$/.test(k) || typeof v !== 'string')
            continue;
        const id = v.trim().toLowerCase();
        if (PROFILE_ID_REGEX.test(id))
            out[k] = id;
    }
    return out;
}

function formatProfileSummary(profile) {
    const mode = profile.autoTile
        ? `Auto-tile · ${Math.round((profile.primaryRatio ?? 0.5) * 100)}% primary`
        : 'Freeform';
    const extras = [];
    if (profile.smartGaps)
        extras.push('Smart gaps');
    if (profile.gapsOverride) {
        const g = profile.gapsOverride;
        const parts = [];
        if (Number.isFinite(g.topGap))
            parts.push(`${g.topGap}px outer`);
        if (Number.isFinite(g.innerGap))
            parts.push(`${g.innerGap}px inner`);
        if (parts.length > 0)
            extras.push(parts.join(' / '));
    }
    return extras.length > 0 ? `${mode} · ${extras.join(' · ')}` : mode;
}

function normalizeFloatingClasses(classes) {
    if (!Array.isArray(classes))
        return [];
    const normalized = [];
    const seen = new Set();
    for (const entry of classes) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim();
        if (!trimmed)
            continue;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower))
            continue;
        seen.add(lower);
        normalized.push(trimmed);
    }
    return normalized;
}

function addFloatingClass(classes, className) {
    const normalized = normalizeFloatingClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, added: false, value: ''};

    const lower = trimmed.toLowerCase();
    const existing = normalized.find(entry => entry.toLowerCase() === lower);
    if (existing)
        return {classes: normalized, added: false, value: existing};

    return {
        classes: [...normalized, trimmed],
        added: true,
        value: trimmed,
    };
}

function removeFloatingClass(classes, className) {
    const normalized = normalizeFloatingClasses(classes);
    const trimmed = typeof className === 'string' ? className.trim() : '';
    if (!trimmed)
        return {classes: normalized, removed: false};

    const lower = trimmed.toLowerCase();
    const next = normalized.filter(entry => entry.toLowerCase() !== lower);
    return {
        classes: next,
        removed: next.length !== normalized.length,
    };
}

function loadAvailableApps() {
    let allApps = [];
    try {
        if (typeof Gio?.AppInfo?.get_all === 'function')
            allApps = Gio.AppInfo.get_all() ?? [];
    } catch {
        allApps = [];
    }

    const entries = [];
    const seen = new Set();
    for (const info of allApps) {
        try {
            if (typeof info?.should_show === 'function' && !info.should_show())
                continue;
            const rawId = typeof info?.get_id === 'function' ? info.get_id() : '';
            const classId = typeof rawId === 'string'
                ? rawId.trim().replace(/\.desktop$/i, '')
                : '';
            if (!classId)
                continue;
            const lower = classId.toLowerCase();
            if (seen.has(lower))
                continue;
            seen.add(lower);

            const displayName = (typeof info?.get_display_name === 'function'
                ? info.get_display_name()
                : '') || (typeof info?.get_name === 'function' ? info.get_name() : '') || classId;
            entries.push({
                id: classId,
                displayName,
                label: displayName !== classId ? `${displayName} (${classId})` : classId,
                sortKey: displayName.toLowerCase(),
            });
        } catch {
            // Skip unreadable desktop entry
        }
    }

    entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    return entries;
}

/**
 * Builds the embedded settings page for Nomon Inset.
 *
 * @param {object} [params]
 * @param {object|null} [params.extension]
 * @param {object|null} [params.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} [params.tracker]
 * @param {object} [params.callbacks]
 * @returns {{widget: Gtk.Widget, title: string}}
 */
export function buildInsetSettingsPage({extension, settings, tracker, callbacks = {}, translator = null, t: tFn = null} = {}) {
    const t = typeof translator?.t === 'function' ? translator.t : (typeof tFn === 'function' ? tFn : (s => s));
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Inset', null, t),
            title: t(PAGE_TITLE),
        };
    }

    const disableNestedScroll = prefPage => {
        const innerScroll = prefPage.get_first_child?.();
        if (innerScroll && typeof innerScroll.set_policy === 'function') {
            innerScroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.NEVER);
            innerScroll.set_propagate_natural_height?.(true);
        }
    };

    const container = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        hexpand: true,
    });

    const viewStack = new Adw.ViewStack({
        hexpand: true,
        vhomogeneous: false,
    });

    if (Adw.ViewSwitcher) {
        const switcher = new Adw.ViewSwitcher({
            stack: viewStack,
            policy: Adw.ViewSwitcherPolicy?.AUTO ?? 0,
            halign: Gtk.Align.CENTER,
            margin_bottom: 4,
        });
        container.append(switcher);
    }
    container.append(viewStack);

    const layoutPage = new Adw.PreferencesPage({
        title: 'Layout & Gaps',
        icon_name: 'view-grid-symbolic',
    });
    const profilesPage = new Adw.PreferencesPage({
        title: 'Profiles & Floating Apps',
        icon_name: 'view-list-symbolic',
    });
    const shortcutsPage = new Adw.PreferencesPage({
        title: 'Shortcuts',
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
    });
    disableNestedScroll(layoutPage);
    disableNestedScroll(profilesPage);
    disableNestedScroll(shortcutsPage);

    viewStack.add_titled_with_icon(
        layoutPage,
        'layout',
        'Layout & Gaps',
        'view-grid-symbolic'
    );
    viewStack.add_titled_with_icon(
        profilesPage,
        'profiles',
        'Profiles & Floating Apps',
        'view-list-symbolic'
    );
    viewStack.add_titled_with_icon(
        shortcutsPage,
        'shortcuts',
        'Shortcuts',
        'preferences-desktop-keyboard-shortcuts-symbolic'
    );

    let initialized = false;
    let syncSensitivity = () => {};

    // 1. Behavior & Clearances
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Behavior &amp; Clearances',
        description: 'Configure Inset framing, edge-to-edge tiling, and screen-edge clearances without shrinking the usable desktop area.',
    });
    layoutPage.add(behaviorGroup);

    const insetEnabledRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'inset-enabled',
        title: 'Enable Inset framing',
        subtitle: 'Apply outer margins and clearances around windows. Turn off for edge-to-edge tiling.',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(insetEnabledRow);

    const autoPadRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-pad-maximize',
        title: 'Auto-pad maximized windows',
        subtitle: AUTO_PAD_ACTIVE_SUBTITLE,
    });
    behaviorGroup.add(autoPadRow);

    const autoTileRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'auto-tile',
        title: 'Auto-tile windows',
        subtitle: 'Automatically split and arrange open windows on each workspace (edge-to-edge when Inset framing is off).',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(autoTileRow);

    const respectIslandRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'respect-island-top-gap',
        title: 'Respect Nomon Island top gap',
        subtitle: 'Keep padded and tiled windows below Nomon Island on the primary monitor when Nomon Island is active.',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(respectIslandRow);

    const islandClearanceRow = createIntSpinRow({
        tracker,
        settings,
        key: 'island-top-clearance',
        title: 'Island top clearance (px)',
        subtitle: 'Override top clearance on the primary monitor when Nomon Island is active (0 = auto-detect).',
        lower: 0,
        upper: 128,
        step: 2,
        pageIncrement: 8,
        defaultValue: 0,
    });
    behaviorGroup.add(islandClearanceRow);

    const disableDockAutoHideRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'disable-dock-autohide',
        title: 'Disable dock auto-hide',
        subtitle: 'Pin an auto-hiding dock in fixed mode while Inset framing is enabled, restoring your dock setting when turned off.',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(disableDockAutoHideRow);

    const respectDockRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'respect-dock-gap',
        title: 'Respect floating dock gap',
        subtitle: RESPECT_DOCK_ACTIVE_SUBTITLE,
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    behaviorGroup.add(respectDockRow);

    const dockClearanceRow = createIntSpinRow({
        tracker,
        settings,
        key: 'dock-clearance',
        title: 'Dock clearance (px)',
        subtitle: DOCK_CLEARANCE_ACTIVE_SUBTITLE,
        lower: 0,
        upper: 160,
        step: 2,
        pageIncrement: 8,
        defaultValue: 0,
    });
    behaviorGroup.add(dockClearanceRow);

    // 2. Gaps
    const gapsGroup = new Adw.PreferencesGroup({
        title: 'Gaps',
        description: 'Adjust outer work-area insets and spacing between adjacent tiled windows.',
    });
    layoutPage.add(gapsGroup);

    const topGapRow = createIntSpinRow({
        tracker,
        settings,
        key: 'top-gap',
        title: 'Top gap (px)',
        subtitle: 'Outer margin along the top edge of the work area.',
        lower: 0,
        upper: 128,
        step: 2,
        pageIncrement: 8,
        defaultValue: 8,
    });
    gapsGroup.add(topGapRow);

    const bottomGapRow = createIntSpinRow({
        tracker,
        settings,
        key: 'bottom-gap',
        title: 'Bottom gap (px)',
        subtitle: 'Outer margin along the bottom edge of the work area.',
        lower: 0,
        upper: 128,
        step: 2,
        pageIncrement: 8,
        defaultValue: 8,
    });
    gapsGroup.add(bottomGapRow);

    const sideGapRow = createIntSpinRow({
        tracker,
        settings,
        key: 'side-gap',
        title: 'Side gap (px)',
        subtitle: 'Outer margin along the left and right edges of the work area.',
        lower: 0,
        upper: 128,
        step: 2,
        pageIncrement: 8,
        defaultValue: 8,
    });
    gapsGroup.add(sideGapRow);

    const innerGapRow = createIntSpinRow({
        tracker,
        settings,
        key: 'inner-gap',
        title: 'Inner gap (px)',
        subtitle: 'Spacing between adjacent tiled windows (applies both with and without Inset framing).',
        lower: 0,
        upper: 128,
        step: 2,
        pageIncrement: 8,
        defaultValue: 10,
    });
    gapsGroup.add(innerGapRow);

    const smartGapsRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'smart-gaps',
        title: 'Smart outer gaps',
        subtitle: 'Hide outer monitor gaps when only a single tiled window is open on that monitor during auto-tiling.',
    });
    gapsGroup.add(smartGapsRow);

    // 3. Drag & Snap
    const dragSnapGroup = new Adw.PreferencesGroup({
        title: 'Drag &amp; Snap',
        description: 'Configure live edge and corner snap previews, modifier-triggered multi-zone overlays, and smart drag-to-tile.',
    });
    layoutPage.add(dragSnapGroup);

    const dragSnapEnabledRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'drag-snap-enabled',
        title: 'Enable smart drag-to-snap',
        subtitle: 'Show live snap previews near monitor edges and corners, enable the multi-zone overlay, and split or swap tiled windows on drop.',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    dragSnapGroup.add(dragSnapEnabledRow);

    const presetRow = new Adw.ComboRow({
        title: 'Multi-zone layout preset',
        subtitle: 'Zone template shown when holding the overlay modifier.',
        use_markup: false,
    });
    bindComboRow(tracker, presetRow, settings, 'snap-layout-preset', SNAP_LAYOUT_PRESET_OPTIONS);
    dragSnapGroup.add(presetRow);

    const modifierRow = new Adw.ComboRow({
        title: 'Multi-zone overlay modifier',
        subtitle: 'Key held while dragging to show the multi-zone overlay.',
        use_markup: false,
    });
    bindComboRow(tracker, modifierRow, settings, 'snap-overlay-modifier', SNAP_OVERLAY_MODIFIER_OPTIONS);
    dragSnapGroup.add(modifierRow);

    // 4. Focus Border
    const focusBorderGroup = new Adw.PreferencesGroup({
        title: 'Focus Border',
        description: 'Highlight the active focused window with a lightweight non-interactive border overlay.',
    });
    layoutPage.add(focusBorderGroup);

    const focusBorderEnabledRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'focus-border-enabled',
        title: 'Show active window focus border',
        subtitle: 'Draw a border around the currently focused window without shrinking the usable desktop area.',
        onChanged: () => {
            if (initialized)
                syncSensitivity();
        },
    });
    focusBorderGroup.add(focusBorderEnabledRow);

    const focusBorderAutoTileOnlyRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'focus-border-auto-tile-only',
        title: 'Only show when auto-tiling is active',
        subtitle: 'Display the focus border only while automatic window tiling is enabled.',
    });
    focusBorderGroup.add(focusBorderAutoTileOnlyRow);

    const focusBorderWidthRow = createIntSpinRow({
        tracker,
        settings,
        key: 'focus-border-width',
        title: 'Border width (px)',
        subtitle: 'Thickness of the active window focus border (1 to 8 px).',
        lower: 1,
        upper: 8,
        step: 1,
        pageIncrement: 2,
        defaultValue: 2,
    });
    focusBorderGroup.add(focusBorderWidthRow);

    const focusBorderColorRow = createColorActionRow({
        tracker,
        title: 'Border color',
        subtitle: 'Accent color used for the active window focus border.',
        settings,
        key: 'focus-border-color',
        defaultHex: '#78aeed',
    });
    focusBorderGroup.add(focusBorderColorRow);

    syncSensitivity = () => {
        const insetEnabled = safeGetBoolean(settings, 'inset-enabled', true);
        const autoTileActive = safeGetBoolean(settings, 'auto-tile', false);
        const respectIsland = safeGetBoolean(settings, 'respect-island-top-gap', true);
        const disableDockAutoHide = safeGetBoolean(settings, 'disable-dock-autohide', false);
        const respectDock = safeGetBoolean(settings, 'respect-dock-gap', true);
        const dragSnapEnabled = safeGetBoolean(settings, 'drag-snap-enabled', true);
        const focusBorderEnabled = safeGetBoolean(settings, 'focus-border-enabled', true);

        autoPadRow.sensitive = insetEnabled && !autoTileActive;
        if (autoTileActive)
            autoPadRow.subtitle = AUTO_PAD_PAUSED_SUBTITLE;
        else if (!insetEnabled)
            autoPadRow.subtitle = AUTO_PAD_INSET_OFF_SUBTITLE;
        else
            autoPadRow.subtitle = AUTO_PAD_ACTIVE_SUBTITLE;

        respectIslandRow.sensitive = insetEnabled;
        islandClearanceRow.sensitive = insetEnabled && respectIsland;
        disableDockAutoHideRow.sensitive = insetEnabled;
        const floatingDockControlsActive = insetEnabled && !disableDockAutoHide;
        respectDockRow.sensitive = floatingDockControlsActive;
        dockClearanceRow.sensitive = floatingDockControlsActive && respectDock;
        if (disableDockAutoHide) {
            respectDockRow.subtitle = RESPECT_DOCK_PINNED_SUBTITLE;
            dockClearanceRow.subtitle = DOCK_CLEARANCE_PINNED_SUBTITLE;
        } else {
            respectDockRow.subtitle = RESPECT_DOCK_ACTIVE_SUBTITLE;
            dockClearanceRow.subtitle = DOCK_CLEARANCE_ACTIVE_SUBTITLE;
        }

        topGapRow.sensitive = insetEnabled;
        bottomGapRow.sensitive = insetEnabled;
        sideGapRow.sensitive = insetEnabled;
        smartGapsRow.sensitive = insetEnabled && autoTileActive;

        presetRow.sensitive = dragSnapEnabled && !autoTileActive;
        modifierRow.sensitive = dragSnapEnabled && !autoTileActive;

        focusBorderAutoTileOnlyRow.sensitive = focusBorderEnabled;
        focusBorderWidthRow.sensitive = focusBorderEnabled;
        focusBorderColorRow.sensitive = focusBorderEnabled;
    };

    initialized = true;
    syncSensitivity();

    // 4b. Workspace Profiles
    const profilesGroup = new Adw.PreferencesGroup({
        title: 'Workspace Profiles',
        description: 'Save reusable window layout templates, apply them instantly, or bind them to workspaces.',
    });
    profilesPage.add(profilesGroup);

    const profilesListBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
    });
    profilesGroup.add(profilesListBox);

    const saveExpander = new Adw.ExpanderRow({
        title: 'Save Current Layout as Profile',
        subtitle: 'Snapshot current gaps, tiling, and smart-gap settings into a reusable template.',
        use_markup: false,
        expanded: false,
    });
    const profileNameRow = new Adw.EntryRow({
        title: 'Profile Name',
        show_apply_button: false,
    });
    const profileRatioRow = new Adw.SpinRow({
        title: 'Primary split ratio (%)',
        subtitle: 'Width share for the primary tiled pane when auto-tiling is enabled.',
        use_markup: false,
        adjustment: new Gtk.Adjustment({
            lower: 15,
            upper: 85,
            step_increment: 5,
            page_increment: 10,
            value: 65,
        }),
    });
    const saveProfileBtn = new Gtk.Button({
        label: 'Save Profile',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
        sensitive: false,
    });
    setButtonAccessibleLabel(saveProfileBtn, 'Save Profile', 'Save current layout settings as a workspace profile');
    profileNameRow.add_suffix(saveProfileBtn);
    saveExpander.add_row(profileNameRow);
    saveExpander.add_row(profileRatioRow);
    profilesGroup.add(saveExpander);

    const bindingsExpander = new Adw.ExpanderRow({
        title: 'Workspace Bindings',
        subtitle: 'Automatically switch to a profile when moving to a workspace.',
        use_markup: false,
        expanded: false,
    });
    profilesGroup.add(bindingsExpander);

    const readAllProfiles = () => [
        ...BUILT_IN_PROFILES,
        ...parseCustomProfiles(safeGetString(settings, 'workspace-profiles-json', '[]')),
    ];

    const writeCustomProfiles = nextCustom => {
        if (typeof settings.set_string !== 'function')
            return;
        try {
            settings.set_string('workspace-profiles-json', JSON.stringify(nextCustom));
        } catch {
            // Read-only key
        }
    };

    const writeBindings = nextBindings => {
        if (typeof settings.set_string !== 'function')
            return;
        try {
            settings.set_string('workspace-profile-bindings', JSON.stringify(nextBindings));
        } catch {
            // Read-only key
        }
    };

    const bindingRows = [];
    let syncingBindings = false;
    for (let wsIdx = 0; wsIdx < 4; wsIdx++) {
        const wsRow = new Adw.ComboRow({
            title: `Workspace ${wsIdx + 1}`,
            subtitle: 'Profile applied automatically when switching to this workspace.',
            use_markup: false,
        });
        bindingsExpander.add_row(wsRow);
        bindingRows.push({wsIdx, row: wsRow, optionIds: ['']});

        tracker.connect(wsRow, 'notify::selected', () => {
            if (syncingBindings)
                return;
            const entry = bindingRows[wsIdx];
            const selectedIdx = typeof wsRow.get_selected === 'function'
                ? wsRow.get_selected()
                : wsRow.selected;
            const chosenId = entry.optionIds[selectedIdx] ?? '';
            const current = parseProfileBindings(safeGetString(settings, 'workspace-profile-bindings', '{}'));
            if (chosenId)
                current[String(wsIdx)] = chosenId;
            else
                delete current[String(wsIdx)];
            writeBindings(current);
        });
    }

    let renderedProfileRows = [];
    const syncProfilesUi = () => {
        for (const row of renderedProfileRows)
            profilesListBox.remove(row);
        renderedProfileRows = [];

        const allProfiles = readAllProfiles();
        const activeId = safeGetString(settings, 'active-workspace-profile', '');
        const bindings = parseProfileBindings(safeGetString(settings, 'workspace-profile-bindings', '{}'));

        for (const profile of allProfiles) {
            const isActive = activeId === profile.id;
            const boundWorkspaces = Object.entries(bindings)
                .filter(([, pid]) => pid === profile.id)
                .map(([ws]) => `WS ${Number(ws) + 1}`);
            const subtitleParts = [formatProfileSummary(profile)];
            if (profile.builtIn)
                subtitleParts.push('Built-in');
            if (boundWorkspaces.length > 0)
                subtitleParts.push(`Bound: ${boundWorkspaces.join(', ')}`);
            if (isActive)
                subtitleParts.push('Active');

            const row = new Adw.ActionRow({
                title: profile.name,
                subtitle: subtitleParts.join(' · '),
                use_markup: false,
            });

            const applyBtn = new Gtk.Button({
                label: isActive ? 'Active' : 'Apply',
                valign: Gtk.Align.CENTER,
                css_classes: isActive ? ['flat'] : [],
                sensitive: !isActive,
            });
            setButtonAccessibleLabel(applyBtn, `Apply ${profile.name}`, `Apply workspace profile ${profile.name}`);
            tracker.connect(applyBtn, 'clicked', () => {
                if (typeof settings.set_string === 'function')
                    settings.set_string('active-workspace-profile', profile.id);
            });
            row.add_suffix(applyBtn);

            if (!profile.builtIn) {
                const delBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                setButtonAccessibleLabel(delBtn, `Delete ${profile.name}`, `Delete custom profile ${profile.name}`);
                tracker.connect(delBtn, 'clicked', () => {
                    const custom = parseCustomProfiles(safeGetString(settings, 'workspace-profiles-json', '[]'));
                    writeCustomProfiles(custom.filter(p => p.id !== profile.id));
                    const nextBindings = {...bindings};
                    let bindingsChanged = false;
                    for (const [k, v] of Object.entries(nextBindings)) {
                        if (v === profile.id) {
                            delete nextBindings[k];
                            bindingsChanged = true;
                        }
                    }
                    if (bindingsChanged)
                        writeBindings(nextBindings);
                    if (activeId === profile.id && typeof settings.set_string === 'function')
                        settings.set_string('active-workspace-profile', '');
                });
                row.add_suffix(delBtn);
            }

            profilesListBox.append(row);
            renderedProfileRows.push(row);
        }

        // Refresh workspace binding dropdowns
        syncingBindings = true;
        try {
            const labels = ['Default (No binding)', ...allProfiles.map(p => p.name)];
            const ids = ['', ...allProfiles.map(p => p.id)];
            for (const entry of bindingRows) {
                entry.optionIds = ids;
                if (typeof Gtk.StringList?.new === 'function' && typeof entry.row.set_model === 'function')
                    entry.row.set_model(Gtk.StringList.new(labels));
                const boundId = bindings[String(entry.wsIdx)] ?? '';
                const selIdx = Math.max(0, ids.indexOf(boundId));
                if (typeof entry.row.set_selected === 'function')
                    entry.row.set_selected(selIdx);
                else
                    entry.row.selected = selIdx;
            }
        } finally {
            syncingBindings = false;
        }
    };

    const submitSaveProfile = () => {
        const rawName = typeof profileNameRow.get_text === 'function'
            ? profileNameRow.get_text()
            : String(profileNameRow.text ?? '');
        const name = rawName.trim().slice(0, 40);
        if (!name)
            return;

        const custom = parseCustomProfiles(safeGetString(settings, 'workspace-profiles-json', '[]'));
        let id = slugifyProfileId(name);
        if (BUILT_IN_PROFILE_IDS.has(id))
            id = `custom-${id}`.slice(0, 32);
        const existingIds = new Set(custom.map(p => p.id));
        if (existingIds.has(id)) {
            let suffix = 2;
            while (existingIds.has(`${id.slice(0, 28)}-${suffix}`))
                suffix += 1;
            id = `${id.slice(0, 28)}-${suffix}`;
        }

        const ratioPct = typeof profileRatioRow.get_value === 'function'
            ? profileRatioRow.get_value()
            : (profileRatioRow.adjustment?.value ?? 65);
        const nextProfile = {
            id,
            name,
            autoTile: safeGetBoolean(settings, 'auto-tile', false),
            insetEnabled: safeGetBoolean(settings, 'inset-enabled', true),
            smartGaps: safeGetBoolean(settings, 'smart-gaps', false),
            primaryRatio: Math.max(0.15, Math.min(0.85, Math.round(ratioPct) / 100)),
            gapsOverride: {
                topGap: safeGetInt(settings, 'top-gap', 8),
                bottomGap: safeGetInt(settings, 'bottom-gap', 8),
                sideGap: safeGetInt(settings, 'side-gap', 8),
                innerGap: safeGetInt(settings, 'inner-gap', 10),
            },
            pinnedWorkspaces: [],
        };

        writeCustomProfiles([...custom, nextProfile].slice(0, MAX_CUSTOM_PROFILES));
        if (typeof profileNameRow.set_text === 'function')
            profileNameRow.set_text('');
        else
            profileNameRow.text = '';
    };

    tracker.connect(profileNameRow, 'changed', () => {
        const text = typeof profileNameRow.get_text === 'function'
            ? profileNameRow.get_text()
            : String(profileNameRow.text ?? '');
        saveProfileBtn.sensitive = text.trim().length > 0;
    });
    tracker.connect(profileNameRow, 'entry-activated', submitSaveProfile);
    tracker.connect(saveProfileBtn, 'clicked', submitSaveProfile);

    if (typeof settings.connect === 'function') {
        for (const key of ['workspace-profiles-json', 'workspace-profile-bindings', 'active-workspace-profile']) {
            tracker.connect(settings, `changed::${key}`, () => {
                if (!tracker.disposed)
                    syncProfilesUi();
            });
        }
    }
    syncProfilesUi();

    // 5. Floating Applications
    const floatingAppsGroup = new Adw.PreferencesGroup({
        title: 'Floating Applications',
        description: 'Exclude specific applications from automatic window tiling. Changes apply immediately.',
    });
    profilesPage.add(floatingAppsGroup);

    const availableApps = loadAvailableApps();
    const appPickerRow = new Adw.ComboRow({
        title: 'Installed Application',
        subtitle: availableApps.length > 0
            ? 'Choose an application to keep floating during auto-tiling.'
            : 'No launchable applications found in this environment.',
        use_markup: false,
        sensitive: availableApps.length > 0,
    });
    if (typeof Gtk.StringList?.new === 'function' && typeof appPickerRow.set_model === 'function') {
        const labels = availableApps.length > 0
            ? availableApps.map(app => app.label)
            : ['No applications available'];
        appPickerRow.set_model(Gtk.StringList.new(labels));
        if (typeof appPickerRow.set_selected === 'function')
            appPickerRow.set_selected(0);
        else
            appPickerRow.selected = 0;
    }

    const addAppBtn = new Gtk.Button({
        label: 'Add App',
        valign: Gtk.Align.CENTER,
        sensitive: availableApps.length > 0,
    });
    setButtonAccessibleLabel(addAppBtn, 'Add App', 'Add selected application to floating list');
    appPickerRow.add_suffix(addAppBtn);
    floatingAppsGroup.add(appPickerRow);

    const advancedExpanderRow = new Adw.ExpanderRow({
        title: 'Advanced: Custom Window Class',
        subtitle: 'Add an unlisted window class identifier manually.',
        use_markup: false,
        expanded: false,
    });
    const customClassRow = new Adw.EntryRow({
        title: 'Window Class ID',
        show_apply_button: false,
    });
    const addCustomBtn = new Gtk.Button({
        label: 'Add',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
        sensitive: false,
    });
    setButtonAccessibleLabel(addCustomBtn, 'Add custom window class', 'Add custom window class ID to floating applications');
    customClassRow.add_suffix(addCustomBtn);
    advancedExpanderRow.add_row(customClassRow);
    floatingAppsGroup.add(advancedExpanderRow);

    const floatingListBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
        margin_top: 12,
    });
    floatingAppsGroup.add(floatingListBox);

    let renderedFloatingRows = [];

    const writeFloatingClasses = nextClasses => {
        if (typeof settings.set_strv !== 'function')
            return;
        try {
            settings.set_strv('floating-app-classes', nextClasses);
        } catch {
            // Read-only key
        }
    };

    const syncAddAppButtonSensitivity = () => {
        if (availableApps.length === 0) {
            addAppBtn.sensitive = false;
            return;
        }
        const idx = typeof appPickerRow.get_selected === 'function'
            ? appPickerRow.get_selected()
            : appPickerRow.selected;
        const selectedApp = availableApps[idx];
        if (!selectedApp) {
            addAppBtn.sensitive = false;
            return;
        }
        const current = normalizeFloatingClasses(safeGetStrv(settings, 'floating-app-classes', []));
        const alreadyAdded = current.some(entry => entry.toLowerCase() === selectedApp.id.toLowerCase());
        addAppBtn.sensitive = !alreadyAdded;
    };

    const syncFloatingAppRows = () => {
        for (const row of renderedFloatingRows)
            floatingListBox.remove(row);
        renderedFloatingRows = [];

        const classes = normalizeFloatingClasses(safeGetStrv(settings, 'floating-app-classes', []));
        if (classes.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No floating applications configured',
                subtitle: 'Choose an application above or expand Advanced to add a custom window class.',
                use_markup: false,
                sensitive: false,
            });
            floatingListBox.append(emptyRow);
            renderedFloatingRows.push(emptyRow);
            syncAddAppButtonSensitivity();
            return;
        }

        const appNameByLowerId = new Map(
            availableApps.map(app => [app.id.toLowerCase(), app.displayName])
        );

        for (const className of classes) {
            const knownName = appNameByLowerId.get(className.toLowerCase()) ?? '';
            const row = new Adw.ActionRow({
                subtitle: knownName && knownName !== className ? knownName : '',
                use_markup: false,
            });
            row.set_title(className);

            const removeBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            setButtonAccessibleLabel(
                removeBtn,
                `Remove ${className}`,
                `Remove ${className} from floating applications`
            );

            tracker.connect(removeBtn, 'clicked', () => {
                const current = safeGetStrv(settings, 'floating-app-classes', []);
                const result = removeFloatingClass(current, className);
                if (result.removed)
                    writeFloatingClasses(result.classes);
            });

            row.add_suffix(removeBtn);
            floatingListBox.append(row);
            renderedFloatingRows.push(row);
        }

        syncAddAppButtonSensitivity();
    };

    tracker.connect(appPickerRow, 'notify::selected', syncAddAppButtonSensitivity);

    tracker.connect(addAppBtn, 'clicked', () => {
        const idx = typeof appPickerRow.get_selected === 'function'
            ? appPickerRow.get_selected()
            : appPickerRow.selected;
        const selectedApp = availableApps[idx];
        if (!selectedApp)
            return;
        const current = safeGetStrv(settings, 'floating-app-classes', []);
        const result = addFloatingClass(current, selectedApp.id);
        if (result.added)
            writeFloatingClasses(result.classes);
    });

    const submitCustomClass = () => {
        const raw = typeof customClassRow.get_text === 'function'
            ? customClassRow.get_text()
            : String(customClassRow.text ?? '');
        const current = safeGetStrv(settings, 'floating-app-classes', []);
        const result = addFloatingClass(current, raw);
        if (!result.value)
            return;
        if (result.added)
            writeFloatingClasses(result.classes);
        if (typeof customClassRow.set_text === 'function')
            customClassRow.set_text('');
        else
            customClassRow.text = '';
    };

    tracker.connect(customClassRow, 'changed', () => {
        const text = typeof customClassRow.get_text === 'function'
            ? customClassRow.get_text()
            : String(customClassRow.text ?? '');
        addCustomBtn.sensitive = text.trim().length > 0;
    });
    tracker.connect(customClassRow, 'entry-activated', submitCustomClass);
    tracker.connect(addCustomBtn, 'clicked', submitCustomClass);

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::floating-app-classes', () => {
            if (!tracker.disposed)
                syncFloatingAppRows();
        });
    }

    syncFloatingAppRows();

    // 6. Keyboard Shortcuts
    const shortcutsGroup = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcuts',
        description: 'Use Set, Reset, or Clear to manage tiling shortcuts with live conflict checks.',
    });
    shortcutsPage.add(shortcutsGroup);

    const onShortcutChanged = typeof callbacks?.onShortcutChanged === 'function'
        ? callbacks.onShortcutChanged
        : null;

    const shortcutEntries = [];
    let shortcutController = null;
    const refreshInsetConflicts = () => shortcutController?.refreshConflicts();

    const autoTileExpander = new Adw.ExpanderRow({
        title: 'Auto-Tiling Shortcuts',
        subtitle: `${AUTO_TILE_SHORTCUTS.length} shortcuts for automatic tiling, focus, resizing, and floating rules`,
        use_markup: false,
    });
    for (const spec of AUTO_TILE_SHORTCUTS) {
        autoTileExpander.add_row(createShortcutRecorderRow({
            tracker,
            title: spec.label,
            settings,
            key: spec.key,
            defaultBinding: spec.defaultBinding,
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-inset',
            groupEntries: shortcutEntries,
            onGroupChange: refreshInsetConflicts,
            onShortcutChanged,
        }));
    }
    shortcutsGroup.add(autoTileExpander);

    const manualTileExpander = new Adw.ExpanderRow({
        title: 'Manual Tiling Shortcuts',
        subtitle: `${MANUAL_TILE_SHORTCUTS.length} shortcuts for fill, half, quarter, third, and two-thirds tiling`,
        use_markup: false,
    });
    for (const spec of MANUAL_TILE_SHORTCUTS) {
        manualTileExpander.add_row(createShortcutRecorderRow({
            tracker,
            title: spec.label,
            settings,
            key: spec.key,
            defaultBinding: spec.defaultBinding,
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-inset',
            groupEntries: shortcutEntries,
            onGroupChange: refreshInsetConflicts,
            onShortcutChanged,
        }));
    }
    shortcutsGroup.add(manualTileExpander);

    const profileShortcutsExpander = new Adw.ExpanderRow({
        title: 'Workspace Profile Shortcuts',
        subtitle: `${PROFILE_SHORTCUTS.length} shortcuts for cycling and quickly applying saved workspace profiles`,
        use_markup: false,
    });
    for (const spec of PROFILE_SHORTCUTS) {
        profileShortcutsExpander.add_row(createShortcutRecorderRow({
            tracker,
            title: spec.label,
            settings,
            key: spec.key,
            defaultBinding: spec.defaultBinding,
            excludeSchemaId: 'org.gnome.shell.extensions.nomon-inset',
            groupEntries: shortcutEntries,
            onGroupChange: refreshInsetConflicts,
            onShortcutChanged,
        }));
    }
    shortcutsGroup.add(profileShortcutsExpander);

    shortcutController = createShortcutGroupController({
        entries: shortcutEntries,
        excludeSchemaId: 'org.gnome.shell.extensions.nomon-inset',
    });

    return {
        widget: container,
        title: t(PAGE_TITLE),
    };
}
