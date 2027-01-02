/**
 * tools/manager/ui/settings/touchpadSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Touchpad in Nomon Manager.
 * Bound to GSettings schema `org.gnome.shell.extensions.nomon-touchpad`.
 *
 * Pure UI layer:
 * - Zero ../services/ imports, zero cross-extension imports.
 * - Zero synchronous I/O and zero helper subprocess execution inside Manager.
 * - Visual shortcut recording only (zero raw accelerator text entry fields).
 * - All signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {getNomonColors, resolveThemeState} from '../../../../shared/designTokens.js';
import {
    APP_PROFILE_TEMPLATES,
    MAX_APP_PROFILES,
    MAX_GRID_TILE_SLOTS,
    formatProfileSummary,
    generateProfileId,
    parseAppProfiles,
    parseTokenInput,
    serializeAppProfiles,
} from '../../../../shared/touchpadProfileLogic.js';
import {
    TOUCHPAD_UDEV_GROUP_NAME,
    TOUCHPAD_UDEV_INSTALL_COMMAND,
    TOUCHPAD_UDEV_RULE_PATH,
    formatTouchpadDiagnostics,
} from '../../logic/touchpadDiagnosticsLogic.js';
import {parseColorToRgba, roundedRectPath} from '../../previews/cairoHelpers.js';
import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
    safeGetDouble,
    safeGetInt,
    safeGetString,
    safeGetStrv,
} from './settingsHelpers.js';

const PAGE_TITLE = 'Nomon Touchpad Settings';
const MAX_GRID_TILES = 9;
const APP_PROFILES_KEY = 'app-profiles';
const INHERIT_OPTION_ID = '__inherit__';
const EDGE_OVERRIDE_FIELDS = Object.freeze([
    {key: 'left', title: 'Left edge'},
    {key: 'right', title: 'Right edge'},
    {key: 'top', title: 'Top edge'},
    {key: 'bottom', title: 'Bottom edge'},
]);
const UDEV_RULE_PATH = TOUCHPAD_UDEV_RULE_PATH;
const UDEV_GROUP_NAME = TOUCHPAD_UDEV_GROUP_NAME;

const INPUT_MODE_OPTIONS = [
    {id: 'gesture', label: 'Standard Gestures (No Setup Required)'},
    {id: 'auto', label: 'Auto (Physical Surface When Set Up)'},
    {id: 'physical', label: 'Physical Surface (Optional Setup)'},
];

const ACTIVATION_MODE_OPTIONS = [
    {id: 'hybrid', label: 'Hybrid (Tap or Hold)'},
    {id: 'hold', label: 'Hold Only'},
    {id: 'toggle', label: 'Toggle Only'},
];

const TWO_FINGER_ACTION_OPTIONS = [
    {id: 'media-seek', label: 'Media Seek (Horizontal Drag)'},
    {id: 'close', label: 'Close Overlay (Tap or Swipe Down)'},
    {id: 'none', label: 'Disabled'},
];

const GRID_LAYOUT_OPTIONS = [
    {id: 'none', label: 'None'},
    {id: '2x2', label: '2×2'},
    {id: '2x3', label: '2×3'},
    {id: '3x3', label: '3×3'},
];

const GRID_TRIGGER_OPTIONS = [
    {id: 'click', label: 'Physical Click'},
    {id: 'tap-or-click', label: 'Quick Tap or Click'},
];

const EDGE_ACTION_OPTIONS = [
    {id: 'none', label: 'Disabled', shortLabel: 'Off'},
    {id: 'volume', label: 'Volume', shortLabel: 'Vol'},
    {id: 'brightness', label: 'Brightness', shortLabel: 'Bright'},
    {id: 'mic-volume', label: 'Microphone Volume', shortLabel: 'Mic'},
    {id: 'workspace', label: 'Workspace Switch', shortLabel: 'Space'},
    {id: 'media-track', label: 'Media Track', shortLabel: 'Track'},
    {id: 'media-seek', label: 'Media Seek', shortLabel: 'Seek'},
    {id: 'browser-tab', label: 'Browser Tabs', shortLabel: 'Tabs'},
];

const GRID_ACTION_OPTIONS = [
    {id: 'none', label: 'Disabled', shortLabel: '—'},
    {id: 'mic-mute', label: 'Microphone Mute', shortLabel: 'Mic'},
    {id: 'volume-mute', label: 'Volume Mute', shortLabel: 'Mute'},
    {id: 'media-play-pause', label: 'Play / Pause', shortLabel: 'Play'},
    {id: 'media-next', label: 'Next Track', shortLabel: 'Next'},
    {id: 'media-prev', label: 'Previous Track', shortLabel: 'Prev'},
    {id: 'screenshot', label: 'Screenshot', shortLabel: 'Shot'},
    {id: 'night-light', label: 'Night Light', shortLabel: 'Night'},
    {id: 'dnd-toggle', label: 'Do Not Disturb', shortLabel: 'DND'},
    {id: 'dark-style', label: 'Dark Style', shortLabel: 'Dark'},
    {id: 'overview', label: 'Overview', shortLabel: 'View'},
    {id: 'lock-screen', label: 'Lock Screen', shortLabel: 'Lock'},
    {id: 'window-maximize', label: 'Maximize Window', shortLabel: 'Max'},
    {id: 'window-fullscreen', label: 'Fullscreen Window', shortLabel: 'Full'},
    {id: 'window-minimize', label: 'Minimize Window', shortLabel: 'Min'},
    {id: 'window-above', label: 'Always on Top', shortLabel: 'Top'},
    {id: 'window-close', label: 'Close Window', shortLabel: 'Close'},
    {id: 'inset-tile-left', label: 'Inset: Tile Left', shortLabel: 'Left'},
    {id: 'inset-tile-right', label: 'Inset: Tile Right', shortLabel: 'Right'},
    {id: 'inset-tile-fill', label: 'Inset: Fill Window', shortLabel: 'Fill'},
    {id: 'inset-toggle', label: 'Inset: Toggle Framing', shortLabel: 'Inset'},
    {id: 'inset-auto-tile', label: 'Inset: Auto-Tile', shortLabel: 'Tile'},
    {id: 'focus-toggle', label: 'Focus: Start / Pause', shortLabel: 'Focus'},
    {id: 'focus-skip', label: 'Focus: Skip Phase', shortLabel: 'Skip'},
    {id: 'clip-toggle', label: 'Clip: Clipboard History', shortLabel: 'Clip'},
    {id: 'island-toggle', label: 'Island: Toggle Panel', shortLabel: 'Island'},
];

const EDGE_ROWS = [
    {key: 'left-edge-action', invertKey: 'invert-left-edge', clickKey: 'left-edge-click-action', title: 'Left edge'},
    {key: 'right-edge-action', invertKey: 'invert-right-edge', clickKey: 'right-edge-click-action', title: 'Right edge'},
    {key: 'top-edge-action', invertKey: 'invert-top-edge', clickKey: 'top-edge-click-action', title: 'Top edge'},
    {key: 'bottom-edge-action', invertKey: 'invert-bottom-edge', clickKey: 'bottom-edge-click-action', title: 'Bottom edge'},
];

const LAYER2_GESTURE_ROWS = [
    {key: 'layer2-swipe-up-action', title: 'Three-finger swipe up'},
    {key: 'layer2-swipe-down-action', title: 'Three-finger swipe down'},
    {key: 'layer2-four-finger-swipe-up-action', title: 'Four-finger swipe up'},
    {key: 'layer2-four-finger-swipe-down-action', title: 'Four-finger swipe down'},
    {key: 'layer2-pinch-in-action', title: 'Pinch in'},
    {key: 'layer2-pinch-out-action', title: 'Pinch out'},
];

const EDGE_SPEC_MAP = new Map(EDGE_ACTION_OPTIONS.map(s => [s.id, s]));
const GRID_SPEC_MAP = new Map(GRID_ACTION_OPTIONS.map(s => [s.id, s]));

/**
 * Resolves Cairo RGBA color tuples for the Touchpad surface schematic from the
 * active theme state.
 *
 * @param {object|null|undefined} [themeState=null]
 * @returns {{
 *   surfaceBase: readonly [number, number, number, number],
 *   borderExpanded: readonly [number, number, number, number],
 *   surfaceCard: readonly [number, number, number, number],
 *   surfaceControl: readonly [number, number, number, number],
 *   borderCard: readonly [number, number, number, number],
 *   inkPrimary: readonly [number, number, number, number],
 *   inkSecondary: readonly [number, number, number, number],
 * }}
 */
export function resolveTouchpadPreviewColors(themeState = null) {
    const colors = getNomonColors(themeState);
    return {
        surfaceBase: parseColorToRgba(colors.surfaceBase),
        borderExpanded: parseColorToRgba(colors.borderExpanded),
        surfaceCard: parseColorToRgba(colors.surfaceCard),
        surfaceControl: parseColorToRgba(colors.surfaceControl),
        borderCard: parseColorToRgba(colors.borderCard),
        inkPrimary: parseColorToRgba(colors.inkPrimary),
        inkSecondary: parseColorToRgba(colors.inkSecondary),
    };
}

function resolveInitialTheme(themeState) {
    if (themeState !== null && themeState !== undefined)
        return resolveThemeState(themeState);
    try {
        const styleManager = Adw.StyleManager?.get_default?.();
        if (styleManager)
            return resolveThemeState(styleManager);
    } catch {
        // Fall back to default theme state in headless test environments
    }
    return resolveThemeState(null);
}

function parseGridDimensions(layoutId) {
    switch (layoutId) {
    case '2x2':
        return {rows: 2, cols: 2, count: 4};
    case '2x3':
        return {rows: 2, cols: 3, count: 6};
    case '3x3':
        return {rows: 3, cols: 3, count: 9};
    default:
        return {rows: 0, cols: 0, count: 0};
    }
}

function buildOptionsWithCurrent(baseOptions, currentId) {
    if (typeof currentId === 'string' && currentId && !baseOptions.some(o => o.id === currentId))
        return [...baseOptions, {id: currentId, label: currentId, shortLabel: currentId}];
    return baseOptions;
}

function createStrvSlotComboRow({tracker, settings, key, index, title}) {
    const getSlotValue = () => safeGetStrv(settings, key, [])[index] ?? 'none';
    let options = buildOptionsWithCurrent(GRID_ACTION_OPTIONS, getSlotValue());
    const row = new Adw.ComboRow({
        title,
        use_markup: false,
        model: Gtk.StringList.new(options.map(o => o.label)),
    });

    let syncing = false;
    const syncFromSettings = () => {
        syncing = true;
        try {
            const val = getSlotValue();
            options = buildOptionsWithCurrent(GRID_ACTION_OPTIONS, val);
            if (typeof row.set_model === 'function')
                row.set_model(Gtk.StringList.new(options.map(o => o.label)));
            const idx = Math.max(0, options.findIndex(o => o.id === val));
            if (typeof row.set_selected === 'function')
                row.set_selected(idx);
            else
                row.selected = idx;
        } finally {
            syncing = false;
        }
    };
    syncFromSettings();

    tracker.connect(row, 'notify::selected', () => {
        if (syncing || typeof settings.set_strv !== 'function')
            return;
        const idx = typeof row.get_selected === 'function' ? row.get_selected() : row.selected;
        const chosen = options[idx]?.id;
        if (!chosen || chosen === getSlotValue())
            return;
        const current = safeGetStrv(settings, key, []);
        const next = Array.from({length: MAX_GRID_TILES}, (_v, i) => current[i] ?? 'none');
        next[index] = chosen;
        settings.set_strv(key, next);
    });

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }

    return row;
}

/**
 * Builds the embedded Libadwaita preferences page for `org.gnome.shell.extensions.nomon-touchpad`.
 *
 * @param {object} options
 * @param {object|null} [options.extension]
 * @param {object|null} [options.settings]
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks={}]
 * @param {object|null} [options.themeState=null]
 * @returns {{widget: Adw.PreferencesPage|Adw.StatusPage|Gtk.Box, title: string, onThemeChange?: (nextTheme: object|null) => void}}
 */
export function buildTouchpadSettingsPage({extension, settings, tracker, callbacks = {}, themeState = null, translator = null, t: tFn = null} = {}) {
    const t = typeof translator?.t === 'function' ? translator.t : (typeof tFn === 'function' ? tFn : (s => s));
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Touchpad', null, t),
            title: t(PAGE_TITLE),
        };
    }

    let activeTheme = resolveInitialTheme(themeState);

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

    const generalPage = new Adw.PreferencesPage({
        title: 'General & Mode',
        icon_name: 'preferences-system-symbolic',
    });
    const surfacePage = new Adw.PreferencesPage({
        title: 'Surface & Grid',
        icon_name: 'input-touchpad-symbolic',
    });
    const profilesPage = new Adw.PreferencesPage({
        title: 'App Profiles',
        icon_name: 'view-list-symbolic',
    });
    const permissionsPage = new Adw.PreferencesPage({
        title: 'Permissions',
        icon_name: 'security-high-symbolic',
    });
    disableNestedScroll(generalPage);
    disableNestedScroll(surfacePage);
    disableNestedScroll(profilesPage);
    disableNestedScroll(permissionsPage);

    viewStack.add_titled_with_icon(
        generalPage,
        'general',
        'General & Mode',
        'preferences-system-symbolic'
    );
    viewStack.add_titled_with_icon(
        surfacePage,
        'surface',
        'Surface & Grid',
        'input-touchpad-symbolic'
    );
    viewStack.add_titled_with_icon(
        profilesPage,
        'profiles',
        'App Profiles',
        'view-list-symbolic'
    );
    viewStack.add_titled_with_icon(
        permissionsPage,
        'permissions',
        'Permissions',
        'security-high-symbolic'
    );

    // 1. Input Mode & Activation
    const activationGroup = new Adw.PreferencesGroup({
        title: 'Input Mode &amp; Activation',
        description: 'Choose your input mode, trigger shortcut, HUD visibility, and idle behavior.',
    });

    activationGroup.add(createShortcutRecorderRow({
        tracker,
        title: 'Toggle Touchpad Surface',
        subtitle: 'Global shortcut to activate or hold open the touchpad control surface.',
        settings,
        key: 'toggle-touchpad-shortcut',
        defaultBinding: '<Super>z',
        excludeSchemaId: 'org.gnome.shell.extensions.nomon-touchpad',
        onShortcutChanged: callbacks?.onShortcutChanged ?? null,
    }));

    const addCombo = (group, key, title, subtitle, options) => {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            use_markup: false,
        });
        bindComboRow(tracker, row, settings, key, options);
        group.add(row);
        return row;
    };

    const addSwitch = (group, key, title, subtitle) => {
        const row = new Adw.SwitchRow({
            title,
            subtitle,
            use_markup: false,
        });
        bindSwitchRow(tracker, row, settings, key);
        group.add(row);
        return row;
    };

    addCombo(
        activationGroup,
        'input-mode',
        'Input mode',
        'Choose zero-root gesture mode, auto-detect, or physical surface tracking.',
        INPUT_MODE_OPTIONS
    );
    addCombo(
        activationGroup,
        'activation-mode',
        'Activation mode',
        'Choose whether the overlay toggles on tap, stays active while held, or supports both.',
        ACTIVATION_MODE_OPTIONS
    );
    addSwitch(
        activationGroup,
        'show-hud',
        'Show visual reference HUD',
        'Display the on-screen touchpad map while active. Turn off once zones feel familiar.'
    );
    addSwitch(
        activationGroup,
        'one-shot-on-release',
        'One-shot auto-close',
        'Dismiss the overlay automatically after releasing a completed action.'
    );
    addSwitch(
        activationGroup,
        'auto-close-on-tile',
        'Auto-close on tile activation',
        'Close immediately after activating a tile while staying open during edge slider drags.'
    );

    const idleRow = new Adw.SpinRow({
        title: 'Idle auto-exit timeout (seconds)',
        subtitle: 'Automatically close a latched overlay after inactivity. Set to 0 to disable.',
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 0,
            upper: 30,
            step_increment: 1,
            page_increment: 5,
            value: safeGetInt(settings, 'idle-timeout-seconds', 5),
        }),
    });
    bindSpinRow(tracker, idleRow, settings, 'idle-timeout-seconds');
    activationGroup.add(idleRow);

    addSwitch(
        activationGroup,
        'suppress-system-osd',
        'Suppress duplicate system OSD',
        'Hide standard system popups while the touchpad HUD shows live feedback.'
    );
    addSwitch(
        activationGroup,
        'island-feedback',
        'Show blind-mode feedback on Nomon Island',
        'Forward concise feedback banners to Nomon Island while the visual HUD is disabled.'
    );
    addCombo(
        activationGroup,
        'two-finger-action',
        'Two-finger physical gesture',
        'Action mapped to two-finger gestures in physical surface mode.',
        TWO_FINGER_ACTION_OPTIONS
    );
    addSwitch(
        activationGroup,
        'context-browser-top-edge',
        'Browser tab switching on top edge',
        'Temporarily map the top edge to switch tabs whenever a web browser is focused.'
    );

    const gestureExpander = new Adw.ExpanderRow({
        title: 'Zero-Root Gesture Matrix',
        subtitle: 'Assign actions to 3/4-finger vertical swipes and pinch gestures in Gesture mode.',
        use_markup: false,
    });
    for (const gesture of LAYER2_GESTURE_ROWS) {
        const row = new Adw.ComboRow({
            title: gesture.title,
            use_markup: false,
        });
        bindComboRow(tracker, row, settings, gesture.key, GRID_ACTION_OPTIONS);
        gestureExpander.add_row(row);
    }
    activationGroup.add(gestureExpander);
    generalPage.add(activationGroup);

    // 2. Surface Zone Preview (pure Cairo geometry — zero helper subprocesses)
    const previewGroup = new Adw.PreferencesGroup({
        title: 'Surface Zone Preview',
        description: 'Live schematic of perimeter edge sliders, deadzone margin, and center action grid.',
    });
    let previewShiftLayer = false;

    const drawingArea = new Gtk.DrawingArea({
        content_height: 180,
        hexpand: true,
    });
    drawingArea.set_draw_func?.((_area, cr, width, height) => {
        const cairoColors = resolveTouchpadPreviewColors(activeTheme);
        const pad = 10;
        const maxW = Math.max(40, width - pad * 2);
        const maxH = Math.max(40, height - pad * 2);
        const aspect = 1.625;
        let sw = Math.round(maxH * aspect);
        let sh = maxH;
        if (sw > maxW) {
            sw = maxW;
            sh = Math.max(40, Math.round(sw / aspect));
        }
        const sx = Math.round((width - sw) / 2);
        const sy = Math.round((height - sh) / 2);

        roundedRectPath(cr, sx, sy, sw, sh, 16);
        cr.setSourceRGBA(...cairoColors.surfaceBase);
        cr.fillPreserve();
        cr.setSourceRGBA(...cairoColors.borderExpanded);
        cr.setLineWidth(1);
        cr.stroke();

        const innerPad = 10;
        const ix = sx + innerPad;
        const iy = sy + innerPad;
        const iw = Math.max(20, sw - innerPad * 2);
        const ih = Math.max(20, sh - innerPad * 2);

        const edgePct = Math.max(0.08, Math.min(0.25, safeGetInt(settings, 'edge-width-percent', 14) / 100));
        const dzPct = Math.max(0.01, Math.min(0.1, safeGetInt(settings, 'deadzone-percent', 3) / 100));
        const gap = 4;

        const edges = [
            {x: 0, y: edgePct, w: edgePct, h: Math.max(0.1, 1 - edgePct * 2), id: safeGetString(settings, 'left-edge-action', 'brightness')},
            {x: 1 - edgePct, y: edgePct, w: edgePct, h: Math.max(0.1, 1 - edgePct * 2), id: safeGetString(settings, 'right-edge-action', 'volume')},
            {x: edgePct, y: 0, w: Math.max(0.1, 1 - edgePct * 2), h: edgePct, id: safeGetString(settings, 'top-edge-action', 'media-track')},
            {x: edgePct, y: 1 - edgePct, w: Math.max(0.1, 1 - edgePct * 2), h: edgePct, id: safeGetString(settings, 'bottom-edge-action', 'workspace')},
        ];

        for (const edge of edges) {
            const ex = ix + edge.x * iw + gap / 2;
            const ey = iy + edge.y * ih + gap / 2;
            const ew = Math.max(4, edge.w * iw - gap);
            const eh = Math.max(4, edge.h * ih - gap);
            roundedRectPath(cr, ex, ey, ew, eh, 7);
            cr.setSourceRGBA(...cairoColors.surfaceCard);
            cr.fillPreserve();
            cr.setSourceRGBA(...cairoColors.borderCard);
            cr.setLineWidth(1);
            cr.stroke();

            const spec = EDGE_SPEC_MAP.get(edge.id);
            const text = edge.id === 'none' ? '' : (spec?.shortLabel ?? edge.id);
            if (text) {
                cr.setSourceRGBA(...cairoColors.inkSecondary);
                cr.selectFontFace('Sans', 0, 1);
                cr.setFontSize(9.5);
                const ext = cr.textExtents(text);
                const xBearing = ext.xBearing ?? ext.x_bearing ?? 0;
                cr.moveTo(ex + (ew - ext.width) / 2 - xBearing, ey + (eh + ext.height) / 2);
                cr.showText(text);
            }
        }

        const dims = parseGridDimensions(safeGetString(settings, 'grid-layout', '2x3'));
        if (dims.rows > 0 && dims.cols > 0) {
            const gx = ix + (edgePct + dzPct) * iw;
            const gy = iy + (edgePct + dzPct) * ih;
            const gw = Math.max(12, (1 - 2 * (edgePct + dzPct)) * iw);
            const gh = Math.max(12, (1 - 2 * (edgePct + dzPct)) * ih);
            const cw = gw / dims.cols;
            const ch = gh / dims.rows;
            const actions = safeGetStrv(
                settings,
                previewShiftLayer ? 'secondary-grid-actions' : 'grid-actions',
                []
            );

            for (let r = 0; r < dims.rows; r++) {
                for (let c = 0; c < dims.cols; c++) {
                    const idx = r * dims.cols + c;
                    const tx = gx + c * cw + gap / 2;
                    const ty = gy + r * ch + gap / 2;
                    const tw = Math.max(6, cw - gap);
                    const th = Math.max(6, ch - gap);
                    roundedRectPath(cr, tx, ty, tw, th, 8);
                    cr.setSourceRGBA(...cairoColors.surfaceControl);
                    cr.fillPreserve();
                    cr.setSourceRGBA(...cairoColors.borderCard);
                    cr.setLineWidth(1);
                    cr.stroke();

                    const actionId = actions[idx] ?? 'none';
                    const label = GRID_SPEC_MAP.get(actionId)?.shortLabel ?? '—';
                    cr.setSourceRGBA(...cairoColors.inkPrimary);
                    cr.selectFontFace('Sans', 0, 1);
                    cr.setFontSize(10);
                    const ext = cr.textExtents(label);
                    const xBearing = ext.xBearing ?? ext.x_bearing ?? 0;
                    cr.moveTo(tx + (tw - ext.width) / 2 - xBearing, ty + (th + ext.height) / 2);
                    cr.showText(label);
                }
            }
        }
    });

    const previewBox = new Gtk.Box({
        margin_top: 4,
        margin_bottom: 6,
        margin_start: 4,
        margin_end: 4,
    });
    previewBox.append(drawingArea);
    previewGroup.add(previewBox);

    const shiftPreviewRow = new Adw.SwitchRow({
        title: 'Preview Shift Layer',
        subtitle: 'Display the secondary Shift-held grid tiles in the schematic above.',
        use_markup: false,
    });
    tracker.connect(shiftPreviewRow, 'notify::active', () => {
        previewShiftLayer = Boolean(shiftPreviewRow.active);
        drawingArea.queue_draw?.();
    });
    previewGroup.add(shiftPreviewRow);
    surfacePage.add(previewGroup);

    // 3. Edges & Action Grid Configurator
    const zoneGroup = new Adw.PreferencesGroup({
        title: 'Edges &amp; Action Grid',
        description: 'Customize edge slider widths, deadzones, actions, and the center grid layout.',
    });

    const edgeWidthRow = new Adw.SpinRow({
        title: 'Edge strip width (%)',
        subtitle: 'Width of each sliding edge zone relative to the touchpad surface.',
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 8,
            upper: 25,
            step_increment: 1,
            page_increment: 5,
            value: safeGetInt(settings, 'edge-width-percent', 14),
        }),
    });
    bindSpinRow(tracker, edgeWidthRow, settings, 'edge-width-percent');
    zoneGroup.add(edgeWidthRow);

    const deadzoneRow = new Adw.SpinRow({
        title: 'Deadzone width (%)',
        subtitle: 'Neutral margin separating perimeter edge sliders from the center action grid.',
        use_markup: false,
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 1,
            upper: 10,
            step_increment: 1,
            page_increment: 2,
            value: safeGetInt(settings, 'deadzone-percent', 3),
        }),
    });
    bindSpinRow(tracker, deadzoneRow, settings, 'deadzone-percent');
    zoneGroup.add(deadzoneRow);

    const sensitivityRow = new Adw.SpinRow({
        title: 'Slider sensitivity',
        subtitle: 'Multiplier applied to edge drag distance when adjusting values.',
        use_markup: false,
        digits: 2,
        adjustment: new Gtk.Adjustment({
            lower: 0.3,
            upper: 3.0,
            step_increment: 0.1,
            page_increment: 0.5,
            value: safeGetDouble(settings, 'slider-sensitivity', 1.2),
        }),
    });
    bindSpinRow(tracker, sensitivityRow, settings, 'slider-sensitivity', {isDouble: true});
    zoneGroup.add(sensitivityRow);

    for (const edge of EDGE_ROWS)
        addCombo(zoneGroup, edge.key, edge.title, '', EDGE_ACTION_OPTIONS);

    addCombo(
        zoneGroup,
        'grid-layout',
        'Center grid layout',
        'Dimensions of the clickable or tappable center action grid.',
        GRID_LAYOUT_OPTIONS
    );
    addCombo(
        zoneGroup,
        'grid-trigger-mode',
        'Grid trigger',
        'Whether center tiles activate on a physical click or a quick tap.',
        GRID_TRIGGER_OPTIONS
    );

    const primaryTiles = [];
    const secondaryTiles = [];
    for (let i = 0; i < MAX_GRID_TILES; i++) {
        const row = createStrvSlotComboRow({
            tracker,
            settings,
            key: 'grid-actions',
            index: i,
            title: `Tile ${i + 1}`,
        });
        primaryTiles.push(row);
        zoneGroup.add(row);
    }

    const edgeTweaksExpander = new Adw.ExpanderRow({
        title: 'Edge Direction &amp; Click Shortcuts',
        subtitle: 'Invert individual slider directions or bind stationary click shortcuts to edges.',
        use_markup: false,
    });
    for (const edge of EDGE_ROWS) {
        const inv = new Adw.SwitchRow({
            title: `Invert ${edge.title.toLowerCase()}`,
            subtitle: 'Reverse travel direction for this edge slider.',
            use_markup: false,
        });
        bindSwitchRow(tracker, inv, settings, edge.invertKey);
        edgeTweaksExpander.add_row(inv);

        const clickRow = new Adw.ComboRow({
            title: `${edge.title} click shortcut`,
            use_markup: false,
        });
        bindComboRow(tracker, clickRow, settings, edge.clickKey, GRID_ACTION_OPTIONS);
        edgeTweaksExpander.add_row(clickRow);
    }
    zoneGroup.add(edgeTweaksExpander);

    const shiftExpander = new Adw.ExpanderRow({
        title: 'Shift Layer Tiles (Secondary Grid)',
        subtitle: 'Alternate grid actions activated while holding Shift inside the overlay.',
        use_markup: false,
    });
    for (let i = 0; i < MAX_GRID_TILES; i++) {
        const row = createStrvSlotComboRow({
            tracker,
            settings,
            key: 'secondary-grid-actions',
            index: i,
            title: `Shift Tile ${i + 1}`,
        });
        secondaryTiles.push(row);
        shiftExpander.add_row(row);
    }
    zoneGroup.add(shiftExpander);
    surfacePage.add(zoneGroup);

    const syncTileSensitivity = () => {
        const {count} = parseGridDimensions(safeGetString(settings, 'grid-layout', '2x3'));
        for (let i = 0; i < MAX_GRID_TILES; i++) {
            const active = i < count;
            primaryTiles[i].visible = active;
            primaryTiles[i].sensitive = active;
            secondaryTiles[i].visible = active;
            secondaryTiles[i].sensitive = active;
        }
        shiftExpander.visible = count > 0;
    };
    syncTileSensitivity();

    if (typeof settings.connect === 'function') {
        const redrawKeys = [
            'edge-width-percent',
            'deadzone-percent',
            'left-edge-action',
            'right-edge-action',
            'top-edge-action',
            'bottom-edge-action',
            'grid-layout',
            'grid-actions',
            'secondary-grid-actions',
        ];
        for (const key of redrawKeys) {
            tracker.connect(settings, `changed::${key}`, () => {
                if (tracker.disposed)
                    return;
                if (key === 'grid-layout')
                    syncTileSensitivity();
                drawingArea.queue_draw?.();
            });
        }
    }

    // 3b. Per-Application Profiles (WM_CLASS overrides bound to `app-profiles`)
    const profilesGroup = new Adw.PreferencesGroup({
        title: 'App Profiles',
        description: 'Override edge sliders and center grid actions automatically based on the focused window WM_CLASS.',
    });

    const showProfileToast = message => {
        callbacks?.onToast?.(message);
    };

    const readProfiles = () => parseAppProfiles(safeGetString(settings, APP_PROFILES_KEY, '[]'));
    const saveProfiles = profiles => {
        if (typeof settings.set_string === 'function')
            settings.set_string(APP_PROFILES_KEY, serializeAppProfiles(profiles));
    };

    const edgeOverrideOptions = [{id: INHERIT_OPTION_ID, label: 'Inherit default'}, ...EDGE_ACTION_OPTIONS];
    const gridOverrideBaseOptions = [{id: INHERIT_OPTION_ID, label: 'Inherit default'}, ...GRID_ACTION_OPTIONS];

    const profileHeaderActions = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    const presetPopoverBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 2,
        margin_top: 4,
        margin_bottom: 4,
        margin_start: 4,
        margin_end: 4,
    });
    const presetPopover = new Gtk.Popover({
        child: presetPopoverBox,
    });
    const presetMenuBtn = new Gtk.MenuButton({
        label: 'Add Preset',
        popover: presetPopover,
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Create an app profile from a built-in template',
    });

    const addProfileBtn = new Gtk.Button({
        label: 'Add Profile',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
        tooltip_text: 'Create a new per-application touchpad profile',
    });
    setButtonAccessibleLabel(addProfileBtn, 'Add Profile', 'Create a new per-application touchpad profile');

    profileHeaderActions.append(presetMenuBtn);
    profileHeaderActions.append(addProfileBtn);
    profilesGroup.set_header_suffix?.(profileHeaderActions);

    let activeEditorScope = null;
    let activeEditorDialog = null;

    const openProfileEditor = existingProfile => {
        if (tracker.disposed)
            return null;

        activeEditorScope?.dispose();
        activeEditorScope = null;
        if (activeEditorDialog) {
            try {
                activeEditorDialog.force_close?.();
            } catch {
                // Already closed
            }
            activeEditorDialog = null;
        }

        const isEdit = Boolean(existingProfile);
        const editorScope = tracker.createScope();
        activeEditorScope = editorScope;

        const dialog = new Adw.Dialog({
            title: isEdit ? 'Edit App Profile' : 'New App Profile',
            content_width: 480,
            content_height: 580,
        });
        activeEditorDialog = dialog;

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar({
            show_start_title_buttons: false,
            show_end_title_buttons: false,
        });

        const cancelBtn = new Gtk.Button({label: 'Cancel'});
        editorScope.connect(cancelBtn, 'clicked', () => dialog.close());
        headerBar.pack_start(cancelBtn);

        const saveBtn = new Gtk.Button({
            label: 'Save',
            css_classes: ['suggested-action'],
        });
        headerBar.pack_end(saveBtn);
        toolbarView.add_top_bar(headerBar);

        const prefPage = new Adw.PreferencesPage();

        const matchGroup = new Adw.PreferencesGroup({
            title: 'Application Matching',
            description: 'Matches focused windows whose WM_CLASS contains any token below (case-insensitive).',
        });
        prefPage.add(matchGroup);

        const nameRow = new Adw.EntryRow({
            title: 'Profile name',
            text: existingProfile?.name ?? '',
            use_markup: false,
        });
        editorScope.connect(nameRow, 'changed', () => nameRow.remove_css_class?.('error'));
        matchGroup.add(nameRow);

        const classesRow = new Adw.EntryRow({
            title: 'WM_CLASS tokens (comma-separated)',
            text: Array.isArray(existingProfile?.matchClasses)
                ? existingProfile.matchClasses.join(', ')
                : '',
            use_markup: false,
        });
        editorScope.connect(classesRow, 'changed', () => classesRow.remove_css_class?.('error'));
        matchGroup.add(classesRow);

        const enabledRow = new Adw.SwitchRow({
            title: 'Profile enabled',
            active: existingProfile ? existingProfile.enabled !== false : true,
            use_markup: false,
        });
        matchGroup.add(enabledRow);

        const edgeGroup = new Adw.PreferencesGroup({
            title: 'Edge Slider Overrides',
            description: 'Leave set to Inherit default to keep your global edge slider binding.',
        });
        prefPage.add(edgeGroup);

        const edgeCombos = new Map();
        for (const field of EDGE_OVERRIDE_FIELDS) {
            const row = new Adw.ComboRow({
                title: field.title,
                use_markup: false,
                model: Gtk.StringList.new(edgeOverrideOptions.map(opt => opt.label)),
            });
            const currentId = existingProfile?.edgeOverrides?.[field.key] ?? INHERIT_OPTION_ID;
            const selectedIdx = Math.max(0, edgeOverrideOptions.findIndex(opt => opt.id === currentId));
            row.set_selected?.(selectedIdx);
            edgeCombos.set(field.key, row);
            edgeGroup.add(row);
        }

        const gridGroup = new Adw.PreferencesGroup({
            title: 'Center Grid Overrides',
            description: 'Optionally override individual center grid tile slots for this application.',
        });
        prefPage.add(gridGroup);

        const hasGridOverrides = Object.keys(existingProfile?.gridOverrides ?? {}).length > 0;
        const gridExpander = new Adw.ExpanderRow({
            title: 'Tile slot overrides',
            subtitle: 'Expand to override specific center grid tiles (Tile 1–9).',
            expanded: hasGridOverrides,
            use_markup: false,
        });

        const gridCombos = new Map();
        for (let i = 0; i < MAX_GRID_TILE_SLOTS; i++) {
            const slotKey = String(i);
            const currentId = existingProfile?.gridOverrides?.[slotKey] ?? INHERIT_OPTION_ID;
            const slotOptions = buildOptionsWithCurrent(gridOverrideBaseOptions, currentId);
            const row = new Adw.ComboRow({
                title: `Tile ${i + 1}`,
                use_markup: false,
                model: Gtk.StringList.new(slotOptions.map(opt => opt.label)),
            });
            const selectedIdx = Math.max(0, slotOptions.findIndex(opt => opt.id === currentId));
            row.set_selected?.(selectedIdx);
            gridCombos.set(slotKey, {row, options: slotOptions});
            gridExpander.add_row(row);
        }
        gridGroup.add(gridExpander);

        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            vexpand: true,
            child: prefPage,
        });
        toolbarView.set_content(scroller);
        dialog.set_child(toolbarView);

        editorScope.connect(saveBtn, 'clicked', () => {
            const name = (typeof nameRow.get_text === 'function' ? nameRow.get_text() : String(nameRow.text ?? '')).trim();
            const rawTokens = typeof classesRow.get_text === 'function' ? classesRow.get_text() : String(classesRow.text ?? '');
            const matchClasses = parseTokenInput(rawTokens);

            if (!name) {
                nameRow.add_css_class?.('error');
                showProfileToast('Enter a profile name.');
                return;
            }
            if (matchClasses.length === 0) {
                classesRow.add_css_class?.('error');
                showProfileToast('Enter at least one WM_CLASS token.');
                return;
            }

            const edgeOverrides = {};
            for (const [edgeKey, row] of edgeCombos.entries()) {
                const idx = typeof row.get_selected === 'function' ? row.get_selected() : row.selected;
                const chosen = edgeOverrideOptions[idx]?.id ?? INHERIT_OPTION_ID;
                if (chosen !== INHERIT_OPTION_ID)
                    edgeOverrides[edgeKey] = chosen;
            }

            const gridOverrides = {};
            for (const [slotKey, entry] of gridCombos.entries()) {
                const idx = typeof entry.row.get_selected === 'function'
                    ? entry.row.get_selected()
                    : entry.row.selected;
                const chosen = entry.options[idx]?.id ?? INHERIT_OPTION_ID;
                if (chosen !== INHERIT_OPTION_ID)
                    gridOverrides[slotKey] = chosen;
            }

            const current = readProfiles();
            if (!isEdit && current.length >= MAX_APP_PROFILES) {
                showProfileToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
                return;
            }

            const nextProfile = {
                id: isEdit ? existingProfile.id : generateProfileId(name, current),
                name,
                matchClasses,
                enabled: typeof enabledRow.get_active === 'function'
                    ? Boolean(enabledRow.get_active())
                    : Boolean(enabledRow.active),
                edgeOverrides,
                gridOverrides,
            };

            const nextList = isEdit
                ? current.map(p => (p.id === existingProfile.id ? nextProfile : p))
                : [...current, nextProfile];

            saveProfiles(nextList);
            dialog.close();
            showProfileToast(isEdit ? `Updated profile "${name}".` : `Added profile "${name}".`);
        });

        editorScope.connect(dialog, 'closed', () => {
            if (activeEditorDialog === dialog)
                activeEditorDialog = null;
            if (activeEditorScope === editorScope)
                activeEditorScope = null;
            editorScope.dispose();
        });

        const parentWindow = container.get_root?.() ?? null;
        if (parentWindow && typeof dialog.present === 'function')
            dialog.present(parentWindow);

        return dialog;
    };

    for (const template of APP_PROFILE_TEMPLATES) {
        const presetBtn = new Gtk.Button({
            label: template.name,
            halign: Gtk.Align.FILL,
            css_classes: ['flat'],
        });
        tracker.connect(presetBtn, 'clicked', () => {
            presetPopover.popdown?.();
            const current = readProfiles();
            if (current.length >= MAX_APP_PROFILES) {
                showProfileToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
                return;
            }
            const nextProfile = {
                id: generateProfileId(template.name, current),
                name: template.name,
                matchClasses: [...template.matchClasses],
                enabled: true,
                edgeOverrides: {...template.edgeOverrides},
                gridOverrides: {...template.gridOverrides},
            };
            saveProfiles([...current, nextProfile]);
            showProfileToast(`Added ${template.name} preset profile.`);
        });
        presetPopoverBox.append(presetBtn);
    }

    tracker.connect(addProfileBtn, 'clicked', () => {
        if (readProfiles().length >= MAX_APP_PROFILES) {
            showProfileToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
            return;
        }
        openProfileEditor(null);
    });

    let profileRowsScope = null;
    const renderedProfileRows = [];

    const clearProfileRows = () => {
        profileRowsScope?.dispose();
        profileRowsScope = null;
        while (renderedProfileRows.length > 0) {
            const row = renderedProfileRows.pop();
            profilesGroup.remove?.(row);
        }
    };

    const renderProfiles = () => {
        clearProfileRows();
        if (tracker.disposed)
            return;

        profileRowsScope = tracker.createScope();
        const profiles = readProfiles();
        const atLimit = profiles.length >= MAX_APP_PROFILES;
        addProfileBtn.sensitive = !atLimit;
        presetMenuBtn.sensitive = !atLimit;

        if (profiles.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No custom app profiles',
                subtitle: 'Add a profile or choose a category preset to override edges and grid tiles per application. Built-in browser top-edge switching remains active as a fallback when enabled.',
                use_markup: false,
                subtitle_lines: 3,
            });
            profilesGroup.add(emptyRow);
            renderedProfileRows.push(emptyRow);
            return;
        }

        for (const profile of profiles) {
            const row = new Adw.ActionRow({
                title: profile.name,
                subtitle: formatProfileSummary(profile),
                use_markup: false,
                subtitle_lines: 2,
            });

            const toggle = new Gtk.Switch({
                active: profile.enabled !== false,
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Enable or disable profile',
            });
            profileRowsScope.connect(toggle, 'notify::active', () => {
                const current = readProfiles();
                const updated = current.map(p => (
                    p.id === profile.id ? {...p, enabled: Boolean(toggle.active)} : p
                ));
                saveProfiles(updated);
            });

            const editBtn = new Gtk.Button({
                icon_name: 'document-edit-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
                tooltip_text: 'Edit profile',
            });
            setButtonAccessibleLabel(editBtn, `Edit ${profile.name}`, `Edit app profile ${profile.name}`);
            profileRowsScope.connect(editBtn, 'clicked', () => openProfileEditor(profile));

            const deleteBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
                tooltip_text: 'Delete profile',
            });
            setButtonAccessibleLabel(deleteBtn, `Delete ${profile.name}`, `Delete app profile ${profile.name}`);
            profileRowsScope.connect(deleteBtn, 'clicked', () => {
                const current = readProfiles();
                const remaining = current.filter(p => p.id !== profile.id);
                saveProfiles(remaining);
                showProfileToast(`Removed profile "${profile.name}".`);
            });

            row.add_suffix(toggle);
            row.add_suffix(editBtn);
            row.add_suffix(deleteBtn);
            profilesGroup.add(row);
            renderedProfileRows.push(row);
        }
    };

    renderProfiles();
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, `changed::${APP_PROFILES_KEY}`, () => {
            if (!tracker.disposed)
                renderProfiles();
        });
    }
    tracker.addCleanup(() => {
        clearProfileRows();
        activeEditorScope?.dispose();
        activeEditorScope = null;
        if (activeEditorDialog) {
            try {
                activeEditorDialog.force_close?.();
            } catch {
                // Already closed
            }
            activeEditorDialog = null;
        }
    });

    profilesPage.add(profilesGroup);

    // 4. Physical Surface Setup Diagnostics (async via Manager callbacks; zero ../services/ imports)
    const diagnosticsGroup = new Adw.PreferencesGroup({
        title: 'Physical Surface Setup Diagnostics',
        description: 'Verify optional hardware permissions and touchpad access without modifying system files.',
    });

    const checkBtn = new Gtk.Button({
        label: 'Check Setup',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    const checkRow = new Adw.ActionRow({
        title: 'Verify Physical Surface Setup',
        subtitle: 'Run a read-only check for hardware permissions and touchpad access.',
        title_lines: 2,
        subtitle_lines: 4,
        use_markup: false,
    });
    checkRow.add_suffix(checkBtn);
    checkRow.activatable_widget = checkBtn;
    diagnosticsGroup.add(checkRow);

    const statusIcon = new Gtk.Image({
        icon_name: 'dialog-information-symbolic',
        valign: Gtk.Align.CENTER,
    });
    const statusRow = new Adw.ActionRow({
        title: 'Not checked yet',
        subtitle: 'Click Check Setup to inspect hardware permission status, device group access, and touchpad detection.',
        title_lines: 2,
        subtitle_lines: 6,
        use_markup: false,
    });
    statusRow.add_prefix(statusIcon);
    diagnosticsGroup.add(statusRow);

    const manualSetupExpander = new Adw.ExpanderRow({
        title: 'Manual Setup Command',
        subtitle: 'Inspect and copy the read-only permission setup command to run in a terminal. Nomon never runs sudo or pkexec.',
        use_markup: false,
    });
    const copyCmdBtn = new Gtk.Button({
        label: 'Copy Command',
        valign: Gtk.Align.CENTER,
    });
    const commandRow = new Adw.ActionRow({
        title: 'Install Read-Only Permission Rule',
        title_lines: 2,
        subtitle_lines: 8,
        use_markup: false,
    });
    commandRow.set_use_markup?.(false);
    commandRow.subtitle = TOUCHPAD_UDEV_INSTALL_COMMAND;
    commandRow.add_suffix(copyCmdBtn);
    commandRow.activatable_widget = copyCmdBtn;
    manualSetupExpander.add_row(commandRow);
    diagnosticsGroup.add(manualSetupExpander);

    let diagScope = null;
    let diagSeq = 0;

    const applyDiagnosticsView = formatted => {
        statusRow.title = formatted.title;
        statusRow.subtitle = formatted.detail;
        statusIcon.icon_name = formatted.iconName;
        if (formatted.needsSetup)
            manualSetupExpander.expanded = true;
    };

    const runDiagnostics = () => {
        if (tracker.disposed)
            return;

        diagScope?.dispose();
        diagScope = null;

        if (typeof callbacks?.onRunTouchpadDiagnostics !== 'function') {
            applyDiagnosticsView(formatTouchpadDiagnostics({
                ruleInstalled: false,
                inGroup: false,
                helperFound: true,
                probe: {
                    status: 'error',
                    accessible: false,
                    errorDetail: 'Diagnostics service is unavailable in this view.',
                },
            }));
            return;
        }

        const seq = ++diagSeq;
        const scope = tracker.createScope();
        diagScope = scope;
        const cancellable = scope.createCancellable();

        checkBtn.sensitive = false;
        checkBtn.label = 'Checking…';
        statusIcon.icon_name = 'system-search-symbolic';
        statusRow.title = 'Checking setup…';
        statusRow.subtitle = 'Verifying hardware permissions, device group access, and touchpad detection…';

        Promise.resolve(callbacks.onRunTouchpadDiagnostics(cancellable))
            .then(result => {
                if (tracker.disposed || scope.disposed || seq !== diagSeq)
                    return;
                applyDiagnosticsView(formatTouchpadDiagnostics(result));
            })
            .catch(err => {
                if (err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
                if (tracker.disposed || scope.disposed || seq !== diagSeq)
                    return;
                const detail = err?.message ? String(err.message) : String(err ?? 'Unknown error');
                applyDiagnosticsView(formatTouchpadDiagnostics({
                    ruleInstalled: false,
                    inGroup: false,
                    helperFound: true,
                    probe: {
                        status: 'error',
                        accessible: false,
                        errorDetail: detail,
                    },
                }));
            })
            .finally(() => {
                scope.dispose();
                if (diagScope === scope)
                    diagScope = null;
                if (!tracker.disposed && seq === diagSeq) {
                    checkBtn.sensitive = true;
                    checkBtn.label = 'Check Setup';
                }
            });
    };

    tracker.connect(checkBtn, 'clicked', () => runDiagnostics());
    tracker.connect(copyCmdBtn, 'clicked', () => {
        if (typeof callbacks?.onCopyText === 'function') {
            callbacks.onCopyText(TOUCHPAD_UDEV_INSTALL_COMMAND, 'Setup command copied to clipboard');
            return;
        }
        try {
            copyCmdBtn.get_display?.()?.get_clipboard?.()?.set?.(TOUCHPAD_UDEV_INSTALL_COMMAND);
        } catch {
            // Clipboard unavailable in headless tests
        }
    });
    tracker.addCleanup(() => {
        diagSeq += 1;
        diagScope?.dispose();
        diagScope = null;
    });

    permissionsPage.add(diagnosticsGroup);

    // 5. Read-Only Permissions Disclosure
    const permissionsGroup = new Adw.PreferencesGroup({
        title: 'Read-Only Permissions Disclosure',
        description: 'Nomon Touchpad works out of the box in Standard Gestures mode. Physical Surface mode uses an optional read-only permission rule.',
    });

    const disclosureItems = [
        {
            icon: 'preferences-system-details-symbolic',
            title: 'Standard Gestures mode',
            subtitle: 'Runs directly inside GNOME Shell with zero elevated setup or device rules.',
        },
        {
            icon: 'application-x-executable-symbolic',
            title: 'Isolated read-only helper',
            subtitle: 'Physical mode runs python3 -I -u -B helpers/evdev_helper.py as your normal user with zero network modules. Opens the touchpad with O_RDONLY only while the overlay is active and stops on lock screen.',
        },
        {
            icon: 'system-users-symbolic',
            title: `Dedicated group: ${UDEV_GROUP_NAME}`,
            subtitle: `Uses an unprivileged ${UDEV_GROUP_NAME} group strictly for touchpad read access — never adds your user to the input or root groups.`,
        },
        {
            icon: 'security-high-symbolic',
            title: 'Read-only rule (MODE="0640")',
            subtitle: `Optional rule at ${UDEV_RULE_PATH} grants group read-only access (crw-r-----) and excludes keyboards and touchscreens. Nomon never runs sudo or pkexec automatically.`,
        },
    ];

    for (const item of disclosureItems) {
        const row = new Adw.ActionRow({
            title: item.title,
            subtitle: item.subtitle,
            title_lines: 2,
            subtitle_lines: 6,
            use_markup: false,
        });
        row.add_prefix(new Gtk.Image({
            icon_name: item.icon,
            valign: Gtk.Align.CENTER,
        }));
        permissionsGroup.add(row);
    }
    permissionsPage.add(permissionsGroup);

    const onThemeChange = nextTheme => {
        if (tracker?.disposed)
            return;
        activeTheme = resolveThemeState(nextTheme);
        drawingArea.queue_draw?.();
    };

    return {
        widget: container,
        title: t(PAGE_TITLE),
        onThemeChange,
    };
}
