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
    TOUCHPAD_UDEV_GROUP_NAME,
    TOUCHPAD_UDEV_INSTALL_COMMAND,
    TOUCHPAD_UDEV_RULE_PATH,
    formatTouchpadDiagnostics,
} from '../../logic/touchpadDiagnosticsLogic.js';
import {parseColorToRgba, roundedRectPath} from '../../previews/cairoHelpers.js';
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
const UDEV_RULE_PATH = TOUCHPAD_UDEV_RULE_PATH;
const UDEV_GROUP_NAME = TOUCHPAD_UDEV_GROUP_NAME;

const INPUT_MODE_OPTIONS = [
    {id: 'gesture', label: 'Zero-Root Gestures (Pure GJS)'},
    {id: 'auto', label: 'Auto (Physical if udev active)'},
    {id: 'physical', label: 'Physical Surface (udev)'},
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
export function buildTouchpadSettingsPage({extension, settings, tracker, callbacks = {}, themeState = null} = {}) {
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Touchpad'),
            title: PAGE_TITLE,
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
    const permissionsPage = new Adw.PreferencesPage({
        title: 'Permissions',
        icon_name: 'security-high-symbolic',
    });
    disableNestedScroll(generalPage);
    disableNestedScroll(surfacePage);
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

    // 4. Physical Surface Setup Diagnostics (async via Manager callbacks; zero ../services/ imports)
    const diagnosticsGroup = new Adw.PreferencesGroup({
        title: 'Physical Surface Setup Diagnostics',
        description: 'Verify the optional read-only udev rule, group membership, and one-shot hardware probe without modifying system files.',
    });

    const checkBtn = new Gtk.Button({
        label: 'Check Setup',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    const checkRow = new Adw.ActionRow({
        title: 'Verify Physical Surface Setup',
        subtitle: 'Run a read-only async check for udev permissions and touchpad access.',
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
        subtitle: 'Click Check Setup to inspect udev rule status, nomon-touchpad group membership, and touchpad probe output.',
        title_lines: 2,
        subtitle_lines: 6,
        use_markup: false,
    });
    statusRow.add_prefix(statusIcon);
    diagnosticsGroup.add(statusRow);

    const manualSetupExpander = new Adw.ExpanderRow({
        title: 'Manual Setup Command',
        subtitle: 'Inspect and copy the read-only udev setup command to run in a terminal. Nomon never runs sudo or pkexec.',
        use_markup: false,
    });
    const copyCmdBtn = new Gtk.Button({
        label: 'Copy Command',
        valign: Gtk.Align.CENTER,
    });
    const commandRow = new Adw.ActionRow({
        title: 'Install Read-Only udev Rule',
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
        statusRow.subtitle = 'Verifying udev rule, nomon-touchpad group membership, and one-shot hardware probe…';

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
        description: 'Nomon Touchpad works zero-root in Gesture mode. Physical Surface mode uses an optional read-only udev rule.',
    });

    const disclosureItems = [
        {
            icon: 'preferences-system-details-symbolic',
            title: 'Zero-root Gesture mode',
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
        title: PAGE_TITLE,
        onThemeChange,
    };
}
