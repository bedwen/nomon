/**
 * extensions/touchpad/prefs.js
 *
 * Native GTK 4 + Libadwaita preferences window for Nomon Touchpad.
 * Zero synchronous I/O; helper probe and live finger test run asynchronously
 * over bounded NDJSON streams.
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {NOMON_COLORS} from './lib/shared/designTokens.js';
import {
    ACTIVATION_MODES,
    EDGE_ACTION_SPECS,
    GRID_ACTION_SPECS,
    UDEV_GROUP_NAME,
    UDEV_INSTALL_COMMAND,
    UDEV_REMOVE_COMMAND,
    UDEV_RULE_CONTENT,
    UDEV_RULE_PATH,
    getGridActionSpec,
    validateTouchpadAccelerator,
} from './logic/activationLogic.js';
import {
    parseCommandAction,
    parseKeyAction,
} from './logic/customActionLogic.js';
import {resolveEffectiveSurfaceConfig} from './logic/touchpadProfileLogic.js';
import {
    computeSurfaceLayout,
    parseGridDimensions,
    readLayoutRect,
} from './logic/zoneModel.js';
import {EvdevSubprocessClient} from './services/evdevSubprocessClient.js';
import {createAppProfilesGroup} from './ui/appProfilesPrefsView.js';

const TOGGLE_SHORTCUT_KEY = 'toggle-touchpad-shortcut';
const DEFAULT_SHORTCUT = '<Super>z';
const MAX_GRID_TILES = 9;

const RESET_KEYS = [
    TOGGLE_SHORTCUT_KEY,
    'input-mode',
    'activation-mode',
    'show-hud',
    'one-shot-on-release',
    'auto-close-on-tile',
    'idle-timeout-seconds',
    'suppress-system-osd',
    'island-feedback',
    'two-finger-action',
    'context-browser-top-edge',
    'app-profiles',
    'layer2-swipe-up-action',
    'layer2-swipe-down-action',
    'layer2-four-finger-swipe-up-action',
    'layer2-four-finger-swipe-down-action',
    'layer2-pinch-in-action',
    'layer2-pinch-out-action',
    'edge-width-percent',
    'deadzone-percent',
    'slider-sensitivity',
    'left-edge-action',
    'right-edge-action',
    'top-edge-action',
    'bottom-edge-action',
    'invert-left-edge',
    'invert-right-edge',
    'invert-top-edge',
    'invert-bottom-edge',
    'left-edge-click-action',
    'right-edge-click-action',
    'top-edge-click-action',
    'bottom-edge-click-action',
    'grid-layout',
    'grid-trigger-mode',
    'grid-actions',
    'secondary-grid-actions',
];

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

const EDGE_ROWS = [
    {key: 'left-edge-action', invertKey: 'invert-left-edge', clickKey: 'left-edge-click-action', title: 'Left edge'},
    {key: 'right-edge-action', invertKey: 'invert-right-edge', clickKey: 'right-edge-click-action', title: 'Right edge'},
    {key: 'top-edge-action', invertKey: 'invert-top-edge', clickKey: 'top-edge-click-action', title: 'Top edge'},
    {key: 'bottom-edge-action', invertKey: 'invert-bottom-edge', clickKey: 'bottom-edge-click-action', title: 'Bottom edge'},
];

const TWO_FINGER_ACTION_OPTIONS = [
    {id: 'media-seek', label: 'Media Seek (Horizontal Drag)'},
    {id: 'close', label: 'Close Overlay (Tap or Swipe Down)'},
    {id: 'none', label: 'Disabled'},
];

const LAYER2_GESTURE_ROWS = [
    {
        key: 'layer2-swipe-up-action',
        title: 'Three-finger swipe up',
        subtitle: 'Action triggered by a three-finger upward swipe in zero-root Gesture mode.',
    },
    {
        key: 'layer2-swipe-down-action',
        title: 'Three-finger swipe down',
        subtitle: 'Action triggered by a three-finger downward swipe in zero-root Gesture mode.',
    },
    {
        key: 'layer2-four-finger-swipe-up-action',
        title: 'Four-finger swipe up',
        subtitle: 'Action triggered by a four-finger upward swipe in zero-root Gesture mode.',
    },
    {
        key: 'layer2-four-finger-swipe-down-action',
        title: 'Four-finger swipe down',
        subtitle: 'Action triggered by a four-finger downward swipe in zero-root Gesture mode.',
    },
    {
        key: 'layer2-pinch-in-action',
        title: 'Pinch in',
        subtitle: 'Action triggered by pinching fingers inward in zero-root Gesture mode.',
    },
    {
        key: 'layer2-pinch-out-action',
        title: 'Pinch out',
        subtitle: 'Action triggered by pinching fingers outward in zero-root Gesture mode.',
    },
];

/**
 * Parse a `#rrggbb` or `rgba(r, g, b, a)` token string into Cairo [r, g, b, a] floats.
 *
 * @param {string} colorStr
 * @returns {[number, number, number, number]}
 */
function parseColor(colorStr) {
    const trimmed = String(colorStr ?? '').trim();
    if (trimmed.startsWith('#') && trimmed.length === 7) {
        const r = parseInt(trimmed.slice(1, 3), 16) / 255;
        const g = parseInt(trimmed.slice(3, 5), 16) / 255;
        const b = parseInt(trimmed.slice(5, 7), 16) / 255;
        return [r, g, b, 1];
    }
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(trimmed);
    if (m) {
        return [
            Number(m[1]) / 255,
            Number(m[2]) / 255,
            Number(m[3]) / 255,
            m[4] !== undefined ? Number(m[4]) : 1,
        ];
    }
    return [1, 1, 1, 1];
}

const CAIRO_COLORS = {
    surfaceBase: parseColor(NOMON_COLORS.surfaceBase),
    borderExpanded: parseColor(NOMON_COLORS.borderExpanded),
    surfaceCard: parseColor(NOMON_COLORS.surfaceCard),
    surfaceControl: parseColor(NOMON_COLORS.surfaceControl),
    borderCard: parseColor(NOMON_COLORS.borderCard),
    inkHighlight: parseColor(NOMON_COLORS.inkHighlight),
    inkPrimary: parseColor(NOMON_COLORS.inkPrimary),
    inkSecondary: parseColor(NOMON_COLORS.inkSecondary),
    inkMuted: parseColor(NOMON_COLORS.inkMuted),
    inkOnActive: parseColor(NOMON_COLORS.inkOnActive),
    focusAccent: parseColor(NOMON_COLORS.focusAccent),
};

/**
 * Set Cairo RGBA source from a parsed color tuple.
 *
 * @param {object} cr
 * @param {[number, number, number, number]} rgba
 */
function setSourceRgba(cr, [r, g, b, a]) {
    cr.setSourceRGBA(r, g, b, a);
}

/**
 * Append a rounded rectangle path to a Cairo context.
 *
 * @param {object} cr
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
function drawRoundedRect(cr, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - radius, y + radius, radius, -Math.PI / 2, 0);
    cr.arc(x + w - radius, y + h - radius, radius, 0, Math.PI / 2);
    cr.arc(x + radius, y + h - radius, radius, Math.PI / 2, Math.PI);
    cr.arc(x + radius, y + radius, radius, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

/**
 * Normalize an exported spec collection (array or object map) into `{id, label, shortLabel}` items.
 *
 * @param {Array<object>|Record<string, object>} specs
 * @returns {Array<{id: string, label: string, shortLabel: string}>}
 */
function normalizeActionSpecs(specs) {
    if (Array.isArray(specs)) {
        return specs.map(spec => ({
            id: String(spec.id),
            label: String(spec.label ?? spec.id),
            shortLabel: String(spec.shortLabel ?? spec.label ?? spec.id),
        }));
    }
    if (specs && typeof specs === 'object') {
        return Object.entries(specs).map(([key, spec]) => ({
            id: String(spec?.id ?? key),
            label: String(spec?.label ?? key),
            shortLabel: String(spec?.shortLabel ?? spec?.label ?? key),
        }));
    }
    return [{id: 'none', label: 'None', shortLabel: '—'}];
}

/**
 * Build the activation mode list aligned with ACTIVATION_MODES when present.
 *
 * @returns {Array<{id: string, label: string}>}
 */
function buildActivationModeOptions() {
    if (Array.isArray(ACTIVATION_MODES) && ACTIVATION_MODES.length > 0) {
        return ACTIVATION_MODES.map(entry => {
            if (typeof entry === 'string') {
                const match = ACTIVATION_MODE_OPTIONS.find(opt => opt.id === entry);
                return match ?? {id: entry, label: entry};
            }
            return {
                id: String(entry.id),
                label: String(entry.label ?? entry.id),
            };
        });
    }
    return ACTIVATION_MODE_OPTIONS;
}

/**
 * Format a grid dimensions descriptor safely from `parseGridDimensions(layout)`.
 *
 * @param {string} layoutId
 * @returns {{rows: number, cols: number, count: number}}
 */
function readGridCount(layoutId) {
    const dims = parseGridDimensions(layoutId);
    if (!dims || !Number.isFinite(dims.rows) || !Number.isFinite(dims.cols))
        return {rows: 0, cols: 0, count: 0};
    const rows = Math.max(0, Math.floor(dims.rows));
    const cols = Math.max(0, Math.floor(dims.cols));
    return {rows, cols, count: Math.min(MAX_GRID_TILES, rows * cols)};
}

export default class NomonTouchpadPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];
        const helperPath = GLib.build_filenamev([this.path, 'helpers', 'evdev_helper.py']);

        const edgeSpecs = normalizeActionSpecs(EDGE_ACTION_SPECS);
        const gridSpecs = normalizeActionSpecs(GRID_ACTION_SPECS);
        const edgeSpecMap = new Map(edgeSpecs.map(s => [s.id, s]));
        const gridSpecMap = new Map(gridSpecs.map(s => [s.id, s]));
        const modeOptions = buildActivationModeOptions();

        // Live finger state and hardware aspect ratio for Cairo preview
        const pointerState = {
            visible: false,
            x: 0.5,
            y: 0.5,
        };
        let previewAspectRatio = 1.625;
        let previewShiftLayer = false;

        let probeClient = null;
        let liveClient = null;
        let closed = false;

        const stopHelpers = () => {
            if (probeClient) {
                probeClient.stop();
                probeClient = null;
            }
            if (liveClient) {
                liveClient.stop();
                liveClient = null;
            }
        };

        const cleanupAll = () => {
            if (closed)
                return;
            closed = true;
            stopHelpers();
            while (signalIds.length > 0) {
                const id = signalIds.pop();
                try {
                    settings.disconnect(id);
                } catch {
                    // Already disconnected
                }
            }
        };

        window.connect('close-request', () => {
            stopHelpers();
            return false;
        });
        window.connect('destroy', cleanupAll);

        const showToast = title => {
            window.add_toast(new Adw.Toast({
                title: String(title),
                use_markup: false,
            }));
        };

        const page = new Adw.PreferencesPage({
            title: 'Touchpad',
            icon_name: 'input-touchpad-symbolic',
        });
        window.add(page);

        // ------------------------------------------------------------------
        // 1. Activation & Behavior
        // ------------------------------------------------------------------
        const activationGroup = new Adw.PreferencesGroup({
            title: 'Activation &amp; Behavior',
            description: 'Configure the global shortcut, activation gesture, and idle behavior.',
        });
        page.add(activationGroup);

        const shortcutRow = new Adw.EntryRow({
            title: 'Toggle shortcut (GTK accelerator)',
        });
        const syncShortcut = () => {
            const current = settings.get_strv(TOGGLE_SHORTCUT_KEY)[0] ?? DEFAULT_SHORTCUT;
            if (shortcutRow.get_text() !== current)
                shortcutRow.set_text(current);
            shortcutRow.remove_css_class('error');
        };
        syncShortcut();
        signalIds.push(settings.connect(`changed::${TOGGLE_SHORTCUT_KEY}`, syncShortcut));
        shortcutRow.set_show_apply_button(true);
        shortcutRow.connect('changed', () => {
            shortcutRow.remove_css_class('error');
        });
        shortcutRow.connect('apply', () => {
            const result = validateTouchpadAccelerator(shortcutRow.get_text(), {
                parseAccelerator: accel => Gtk.accelerator_parse(accel),
            });
            if (!result.valid) {
                shortcutRow.add_css_class('error');
                showToast(result.reason ?? 'Invalid shortcut accelerator.');
                return;
            }
            shortcutRow.remove_css_class('error');
            settings.set_strv(TOGGLE_SHORTCUT_KEY, [result.normalized]);
            showToast(`Shortcut updated to ${result.normalized}`);
        });
        activationGroup.add(shortcutRow);

        const inputModeRow = this._createComboRow(
            settings,
            signalIds,
            'input-mode',
            'Input mode',
            'Choose zero-root gesture mode, auto-detect, or physical surface tracking.',
            INPUT_MODE_OPTIONS
        );
        activationGroup.add(inputModeRow);

        const modeRow = this._createComboRow(
            settings,
            signalIds,
            'activation-mode',
            'Activation mode',
            'Choose whether the overlay toggles on tap, stays active while held, or supports both.',
            modeOptions
        );
        activationGroup.add(modeRow);

        const showHudRow = new Adw.SwitchRow({
            title: 'Show visual reference HUD',
            subtitle: 'Display the on-screen touchpad map while active. Turn off once you know your physical zones by memory.',
        });
        settings.bind('show-hud', showHudRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(showHudRow);

        const oneShotRow = new Adw.SwitchRow({
            title: 'One-shot auto-close',
            subtitle: 'Dismiss the touchpad overlay automatically after releasing a completed action.',
        });
        settings.bind('one-shot-on-release', oneShotRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(oneShotRow);

        const autoCloseTileRow = new Adw.SwitchRow({
            title: 'Auto-close on tile activation',
            subtitle: 'Close immediately after clicking or tapping a tile, while staying open for edge slider drags.',
        });
        settings.bind('auto-close-on-tile', autoCloseTileRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(autoCloseTileRow);

        const idleRow = new Adw.SpinRow({
            title: 'Idle auto-exit timeout (seconds)',
            subtitle: 'Automatically close the overlay after inactivity. Set to 0 to disable.',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 30, step_increment: 1, page_increment: 5}),
        });
        settings.bind('idle-timeout-seconds', idleRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(idleRow);

        const suppressOsdRow = new Adw.SwitchRow({
            title: 'Suppress duplicate system OSD',
            subtitle: 'Hide the standard system pop-up while the touchpad HUD shows live feedback.',
        });
        settings.bind('suppress-system-osd', suppressOsdRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(suppressOsdRow);

        const islandFeedbackRow = new Adw.SwitchRow({
            title: 'Show blind-mode feedback on Nomon Island',
            subtitle: 'Display concise feedback banners on Nomon Island while the visual HUD is turned off.',
        });
        settings.bind('island-feedback', islandFeedbackRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(islandFeedbackRow);

        const twoFingerRow = this._createComboRow(
            settings,
            signalIds,
            'two-finger-action',
            'Two-finger physical gesture',
            'Choose what two-finger motion or tap does in physical surface mode.',
            TWO_FINGER_ACTION_OPTIONS
        );
        activationGroup.add(twoFingerRow);

        const browserContextRow = new Adw.SwitchRow({
            title: 'Browser tab switching on top edge',
            subtitle: 'Automatically map the top edge to switch tabs when a web browser window is focused.',
        });
        settings.bind('context-browser-top-edge', browserContextRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        activationGroup.add(browserContextRow);

        const layer2GestureExpander = new Adw.ExpanderRow({
            title: 'Zero-Root Gesture Matrix',
            subtitle: 'Assign actions to 3/4-finger vertical swipes and pinch gestures in Gesture mode.',
        });
        for (const gestureRow of LAYER2_GESTURE_ROWS) {
            const row = this._createComboRow(
                settings,
                signalIds,
                gestureRow.key,
                gestureRow.title,
                gestureRow.subtitle,
                gridSpecs
            );
            layer2GestureExpander.add_row(row);
        }
        activationGroup.add(layer2GestureExpander);

        // ------------------------------------------------------------------
        // 2. Touchpad Surface & Live Test
        // ------------------------------------------------------------------
        const previewGroup = new Adw.PreferencesGroup({
            title: 'Touchpad Surface &amp; Live Test',
            description: 'Preview configured edges and tiles or test live finger tracking.',
        });
        page.add(previewGroup);

        const drawingArea = new Gtk.DrawingArea({
            content_height: 190,
            hexpand: true,
        });

        const cachedSurfaceSettings = {
            edgeWidthPercent: settings.get_int('edge-width-percent'),
            deadzonePercent: settings.get_int('deadzone-percent'),
            gridLayout: settings.get_string('grid-layout'),
            leftEdgeAction: settings.get_string('left-edge-action'),
            rightEdgeAction: settings.get_string('right-edge-action'),
            topEdgeAction: settings.get_string('top-edge-action'),
            bottomEdgeAction: settings.get_string('bottom-edge-action'),
            gridActions: settings.get_strv('grid-actions'),
            secondaryGridActions: settings.get_strv('secondary-grid-actions'),
        };

        const syncCachedSurfaceSetting = key => {
            switch (key) {
            case 'edge-width-percent':
                cachedSurfaceSettings.edgeWidthPercent = settings.get_int('edge-width-percent');
                break;
            case 'deadzone-percent':
                cachedSurfaceSettings.deadzonePercent = settings.get_int('deadzone-percent');
                break;
            case 'grid-layout':
                cachedSurfaceSettings.gridLayout = settings.get_string('grid-layout');
                break;
            case 'left-edge-action':
                cachedSurfaceSettings.leftEdgeAction = settings.get_string('left-edge-action');
                break;
            case 'right-edge-action':
                cachedSurfaceSettings.rightEdgeAction = settings.get_string('right-edge-action');
                break;
            case 'top-edge-action':
                cachedSurfaceSettings.topEdgeAction = settings.get_string('top-edge-action');
                break;
            case 'bottom-edge-action':
                cachedSurfaceSettings.bottomEdgeAction = settings.get_string('bottom-edge-action');
                break;
            case 'grid-actions':
                cachedSurfaceSettings.gridActions = settings.get_strv('grid-actions');
                break;
            case 'secondary-grid-actions':
                cachedSurfaceSettings.secondaryGridActions = settings.get_strv('secondary-grid-actions');
                break;
            default:
                break;
            }
        };

        const getSurfaceConfig = () => resolveEffectiveSurfaceConfig(
            cachedSurfaceSettings,
            {shiftActive: previewShiftLayer}
        ).config;

        drawingArea.set_draw_func((_area, cr, width, height) => {
            const pad = 10;
            const maxW = Math.max(40, width - pad * 2);
            const maxH = Math.max(40, height - pad * 2);
            const aspect = Math.max(1.15, Math.min(2.2, previewAspectRatio));
            let sw = Math.round(maxH * aspect);
            let sh = maxH;
            if (sw > maxW) {
                sw = maxW;
                sh = Math.max(40, Math.round(sw / aspect));
            }
            const sx = Math.round((width - sw) / 2);
            const sy = Math.round((height - sh) / 2);

            // Outer Obsidian card
            drawRoundedRect(cr, sx, sy, sw, sh, 16);
            setSourceRgba(cr, CAIRO_COLORS.surfaceBase);
            cr.fillPreserve();
            setSourceRgba(cr, CAIRO_COLORS.borderExpanded);
            cr.setLineWidth(1);
            cr.stroke();

            const innerPad = 10;
            const ix = sx + innerPad;
            const iy = sy + innerPad;
            const iw = Math.max(20, sw - innerPad * 2);
            const ih = Math.max(20, sh - innerPad * 2);

            const layout = computeSurfaceLayout(getSurfaceConfig());

            // Draw edge strips
            const edges = Array.isArray(layout?.edges) ? layout.edges : [];
            for (const edge of edges) {
                const rect = readLayoutRect(edge);
                if (!rect || rect.w <= 0 || rect.h <= 0)
                    continue;
                const ex = ix + rect.x * iw;
                const ey = iy + rect.y * ih;
                const ew = rect.w * iw;
                const eh = rect.h * ih;

                const isActive = pointerState.visible &&
                    pointerState.x >= rect.x && pointerState.x <= rect.x + rect.w &&
                    pointerState.y >= rect.y && pointerState.y <= rect.y + rect.h;

                drawRoundedRect(cr, ex, ey, ew, eh, 7);
                setSourceRgba(cr, isActive ? CAIRO_COLORS.inkHighlight : CAIRO_COLORS.surfaceCard);
                cr.fillPreserve();
                setSourceRgba(cr, isActive ? CAIRO_COLORS.inkHighlight : CAIRO_COLORS.borderCard);
                cr.setLineWidth(1);
                cr.stroke();

                const actionId = String(edge.action ?? edge.actionId ?? 'none');
                if (actionId !== 'none') {
                    const spec = edgeSpecMap.get(actionId);
                    const text = spec?.shortLabel ?? actionId;
                    setSourceRgba(cr, isActive ? CAIRO_COLORS.inkOnActive : CAIRO_COLORS.inkSecondary);
                    cr.selectFontFace('Sans', 0, 1);
                    cr.setFontSize(9.5);
                    const ext = cr.textExtents(text);
                    const xBearing = ext.xBearing ?? ext.x_bearing ?? 0;
                    cr.moveTo(ex + (ew - ext.width) / 2 - xBearing, ey + (eh + ext.height) / 2);
                    cr.showText(text);
                }
            }

            // Draw center grid tiles
            const tiles = Array.isArray(layout?.tiles) ? layout.tiles : [];
            for (const tile of tiles) {
                const rect = readLayoutRect(tile);
                if (!rect || rect.w <= 0 || rect.h <= 0)
                    continue;
                const tx = ix + rect.x * iw;
                const ty = iy + rect.y * ih;
                const tw = rect.w * iw;
                const th = rect.h * ih;

                const isActive = pointerState.visible &&
                    pointerState.x >= rect.x && pointerState.x <= rect.x + rect.w &&
                    pointerState.y >= rect.y && pointerState.y <= rect.y + rect.h;

                drawRoundedRect(cr, tx, ty, tw, th, 8);
                setSourceRgba(cr, isActive ? CAIRO_COLORS.inkHighlight : CAIRO_COLORS.surfaceControl);
                cr.fillPreserve();
                setSourceRgba(cr, isActive ? CAIRO_COLORS.inkHighlight : CAIRO_COLORS.borderCard);
                cr.setLineWidth(1);
                cr.stroke();

                const actionId = String(tile.action ?? tile.actionId ?? 'none');
                const spec = getGridActionSpec(actionId);
                const label = actionId === 'none' ? '—' : (spec?.shortLabel ?? actionId);
                setSourceRgba(cr, isActive ? CAIRO_COLORS.inkOnActive : CAIRO_COLORS.inkPrimary);
                cr.selectFontFace('Sans', 0, 1);
                cr.setFontSize(10);
                const ext = cr.textExtents(label);
                const xBearing = ext.xBearing ?? ext.x_bearing ?? 0;
                cr.moveTo(tx + (tw - ext.width) / 2 - xBearing, ty + (th + ext.height) / 2);
                cr.showText(label);
            }

            // Draw live finger dot when active
            if (pointerState.visible) {
                const fx = ix + Math.max(0, Math.min(1, pointerState.x)) * iw;
                const fy = iy + Math.max(0, Math.min(1, pointerState.y)) * ih;
                cr.arc(fx, fy, 6, 0, Math.PI * 2);
                setSourceRgba(cr, CAIRO_COLORS.focusAccent);
                cr.fillPreserve();
                setSourceRgba(cr, CAIRO_COLORS.inkHighlight);
                cr.setLineWidth(2);
                cr.stroke();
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
            subtitle: 'Temporarily display the secondary Shift-held tile grid in the preview above.',
            active: false,
        });
        shiftPreviewRow.connect('notify::active', () => {
            previewShiftLayer = shiftPreviewRow.get_active();
            drawingArea.queue_draw();
        });
        previewGroup.add(shiftPreviewRow);

        const DEFAULT_LIVE_TEST_SUBTITLE = 'Disabled. Turn on to stream live pointer coordinates from the touchpad helper.';
        const liveTestRow = new Adw.SwitchRow({
            title: 'Live Finger Test',
            subtitle: DEFAULT_LIVE_TEST_SUBTITLE,
            active: false,
            use_markup: false,
        });
        previewGroup.add(liveTestRow);

        let pendingStopSubtitle = null;

        const stopLiveTest = (subtitle = null) => {
            if (liveClient) {
                liveClient.stop({graceful: true});
                liveClient = null;
            }
            pointerState.visible = false;
            drawingArea.queue_draw();
            if (liveTestRow.get_active()) {
                pendingStopSubtitle = subtitle || null;
                try {
                    liveTestRow.set_active(false);
                } finally {
                    pendingStopSubtitle = null;
                }
                return;
            }
            liveTestRow.set_subtitle(subtitle || DEFAULT_LIVE_TEST_SUBTITLE);
        };

        liveTestRow.connect('notify::active', () => {
            if (!liveTestRow.get_active()) {
                if (liveClient) {
                    liveClient.stop({graceful: true});
                    liveClient = null;
                }
                pointerState.visible = false;
                drawingArea.queue_draw();
                liveTestRow.set_subtitle(pendingStopSubtitle || DEFAULT_LIVE_TEST_SUBTITLE);
                pendingStopSubtitle = null;
                return;
            }

            liveTestRow.set_subtitle('Starting touchpad helper…');
            liveClient = new EvdevSubprocessClient({
                helperPath,
                onMessage: msg => {
                    if (closed)
                        return;
                    if (msg.type === 'frame') {
                        const active = msg.touching && !msg.palm &&
                            Number.isFinite(msg.x) && Number.isFinite(msg.y);
                        pointerState.visible = active;
                        if (active) {
                            pointerState.x = Math.max(0, Math.min(1, msg.x));
                            pointerState.y = Math.max(0, Math.min(1, msg.y));
                            liveTestRow.set_subtitle(
                                `Tracking finger at ${(pointerState.x * 100).toFixed(0)}%, ${(pointerState.y * 100).toFixed(0)}%`
                            );
                        } else if (msg.palm) {
                            liveTestRow.set_subtitle('Palm contact ignored.');
                        } else {
                            liveTestRow.set_subtitle('Ready — touch the trackpad surface to inspect live coordinates.');
                        }
                        drawingArea.queue_draw();
                    } else if (msg.type === 'status') {
                        if (Number.isFinite(msg.aspectRatio) && msg.aspectRatio > 0) {
                            previewAspectRatio = msg.aspectRatio;
                            drawingArea.queue_draw();
                        }
                        if (msg.layer === 1) {
                            const dev = msg.deviceName ? ` (${msg.deviceName})` : '';
                            liveTestRow.set_subtitle(`Connected to physical touchpad${dev} — touch to test.`);
                        } else {
                            liveTestRow.set_subtitle('Physical touchpad unavailable — virtual fallback active.');
                        }
                    } else if (msg.type === 'ready') {
                        liveTestRow.set_subtitle('Ready — touch the trackpad surface to inspect live coordinates.');
                    } else if (msg.type === 'error') {
                        stopLiveTest(msg.reason ? `Helper error: ${msg.reason}` : 'Helper reported an error.');
                    }
                },
                onError: text => {
                    if (!closed)
                        stopLiveTest(`Live test stopped: ${text}`);
                },
                onExit: () => {
                    if (!closed && liveClient)
                        stopLiveTest('Helper exited. Check hardware permissions below.');
                },
            });

            if (liveClient.start())
                liveClient.sendCommand({cmd: 'start'});
        });

        // ------------------------------------------------------------------
        // 3. Edges & Action Grid
        // ------------------------------------------------------------------
        const zoneGroup = new Adw.PreferencesGroup({
            title: 'Edges &amp; Action Grid',
            description: 'Customize edge strip sliders, deadzone margins, and the center action grid.',
        });
        page.add(zoneGroup);

        const edgeWidthRow = new Adw.SpinRow({
            title: 'Edge strip width (%)',
            subtitle: 'Width of each sliding edge zone relative to the touchpad surface.',
            adjustment: new Gtk.Adjustment({lower: 8, upper: 25, step_increment: 1, page_increment: 5}),
        });
        settings.bind('edge-width-percent', edgeWidthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        zoneGroup.add(edgeWidthRow);

        const deadzoneRow = new Adw.SpinRow({
            title: 'Deadzone width (%)',
            subtitle: 'Neutral gap separating edge sliders from the center action grid.',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 10, step_increment: 1, page_increment: 2}),
        });
        settings.bind('deadzone-percent', deadzoneRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        zoneGroup.add(deadzoneRow);

        const sensitivityRow = new Adw.SpinRow({
            title: 'Slider sensitivity',
            subtitle: 'Multiplier applied to edge drag distance when adjusting values.',
            digits: 2,
            adjustment: new Gtk.Adjustment({lower: 0.3, upper: 3.0, step_increment: 0.1, page_increment: 0.5}),
        });
        settings.bind('slider-sensitivity', sensitivityRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        zoneGroup.add(sensitivityRow);

        for (const edge of EDGE_ROWS) {
            const row = this._createComboRow(
                settings,
                signalIds,
                edge.key,
                edge.title,
                null,
                edgeSpecs
            );
            zoneGroup.add(row);
        }

        const gridLayoutRow = this._createComboRow(
            settings,
            signalIds,
            'grid-layout',
            'Center grid layout',
            'Number of clickable or tappable action tiles inside the center region.',
            GRID_LAYOUT_OPTIONS
        );
        zoneGroup.add(gridLayoutRow);

        const gridTriggerRow = this._createComboRow(
            settings,
            signalIds,
            'grid-trigger-mode',
            'Grid trigger',
            'Choose whether center tiles activate on a physical click or a quick tap.',
            GRID_TRIGGER_OPTIONS
        );
        zoneGroup.add(gridTriggerRow);

        const CUSTOM_KEY_SENTINEL = '__custom_key__';
        const CUSTOM_CMD_SENTINEL = '__custom_cmd__';
        const buildActionOptions = currentId => {
            const opts = gridSpecs.map(spec => ({id: spec.id, label: spec.label}));
            if (typeof currentId === 'string' &&
                (currentId.startsWith('key:') || currentId.startsWith('cmd:') || currentId.startsWith('app:'))) {
                const spec = getGridActionSpec(currentId);
                const prefixLabel = currentId.startsWith('key:')
                    ? 'Shortcut'
                    : (currentId.startsWith('cmd:') ? 'Command' : 'App');
                opts.push({id: currentId, label: `${prefixLabel}: ${spec.label}`});
            }
            opts.push({id: CUSTOM_KEY_SENTINEL, label: 'Custom Keyboard Shortcut…'});
            opts.push({id: CUSTOM_CMD_SENTINEL, label: 'Custom Command…'});
            return opts;
        };

        const createActionPickerRow = ({title, subtitle = null, getValue, setValue}) => {
            let currentOptions = buildActionOptions(getValue());
            const model = new Gtk.StringList({strings: currentOptions.map(o => o.label)});
            const rowProps = {title, model, use_markup: false};
            if (subtitle)
                rowProps.subtitle = subtitle;
            const row = new Adw.ComboRow(rowProps);

            let syncing = false;
            const syncFromValue = () => {
                syncing = true;
                try {
                    const value = getValue() || 'none';
                    currentOptions = buildActionOptions(value);
                    const nextModel = new Gtk.StringList({strings: currentOptions.map(o => o.label)});
                    row.set_model(nextModel);
                    const idx = Math.max(0, currentOptions.findIndex(opt => opt.id === value));
                    row.set_selected(idx);
                    if (value.startsWith('key:') || value.startsWith('cmd:') || value.startsWith('app:'))
                        row.set_subtitle(value);
                    else
                        row.set_subtitle(subtitle || '');
                } finally {
                    syncing = false;
                }
            };

            row.connect('notify::selected', () => {
                if (syncing)
                    return;
                const chosen = currentOptions[row.get_selected()]?.id;
                if (!chosen)
                    return;
                if (chosen === CUSTOM_KEY_SENTINEL) {
                    this._promptCustomActionDialog(window, 'key', getValue(), value => {
                        setValue(value);
                        syncFromValue();
                    }, () => syncFromValue());
                    return;
                }
                if (chosen === CUSTOM_CMD_SENTINEL) {
                    this._promptCustomActionDialog(window, 'cmd', getValue(), value => {
                        setValue(value);
                        syncFromValue();
                    }, () => syncFromValue());
                    return;
                }
                if (chosen !== getValue())
                    setValue(chosen);
                syncFromValue();
            });

            syncFromValue();
            return {row, syncFromValue};
        };

        const tileRowControllers = [];
        const secondaryTileRowControllers = [];

        const syncTileRows = () => {
            const {count} = readGridCount(settings.get_string('grid-layout'));
            for (let i = 0; i < MAX_GRID_TILES; i++) {
                tileRowControllers[i].row.set_sensitive(i < count);
                tileRowControllers[i].syncFromValue();
                secondaryTileRowControllers[i].row.set_sensitive(i < count);
                secondaryTileRowControllers[i].syncFromValue();
            }
        };

        for (let i = 0; i < MAX_GRID_TILES; i++) {
            const controller = createActionPickerRow({
                title: `Tile ${i + 1}`,
                getValue: () => settings.get_strv('grid-actions')[i] ?? 'none',
                setValue: chosen => {
                    const current = settings.get_strv('grid-actions');
                    const next = Array.from({length: MAX_GRID_TILES}, (_v, idx) => current[idx] ?? 'none');
                    next[i] = chosen;
                    settings.set_strv('grid-actions', next);
                },
            });
            tileRowControllers.push(controller);
            zoneGroup.add(controller.row);
        }

        const edgeTweaksExpander = new Adw.ExpanderRow({
            title: 'Edge Direction &amp; Click Shortcuts',
            subtitle: 'Invert individual slider directions or bind stationary click shortcuts to edges.',
        });
        for (const edge of EDGE_ROWS) {
            const invertRow = new Adw.SwitchRow({
                title: `Invert ${edge.title.toLowerCase()}`,
                subtitle: 'Reverse the travel direction for this edge slider.',
            });
            settings.bind(edge.invertKey, invertRow, 'active', Gio.SettingsBindFlags.DEFAULT);
            edgeTweaksExpander.add_row(invertRow);

            const clickController = createActionPickerRow({
                title: `${edge.title} click shortcut`,
                getValue: () => settings.get_string(edge.clickKey),
                setValue: chosen => settings.set_string(edge.clickKey, chosen),
            });
            signalIds.push(settings.connect(`changed::${edge.clickKey}`, () => clickController.syncFromValue()));
            edgeTweaksExpander.add_row(clickController.row);
        }
        zoneGroup.add(edgeTweaksExpander);

        const shiftLayerExpander = new Adw.ExpanderRow({
            title: 'Shift Layer Tiles (Secondary Grid)',
            subtitle: 'Alternate grid actions activated while holding Shift inside the overlay.',
        });
        for (let i = 0; i < MAX_GRID_TILES; i++) {
            const controller = createActionPickerRow({
                title: `Shift Tile ${i + 1}`,
                getValue: () => settings.get_strv('secondary-grid-actions')[i] ?? 'none',
                setValue: chosen => {
                    const current = settings.get_strv('secondary-grid-actions');
                    const next = Array.from({length: MAX_GRID_TILES}, (_v, idx) => current[idx] ?? 'none');
                    next[i] = chosen;
                    settings.set_strv('secondary-grid-actions', next);
                },
            });
            secondaryTileRowControllers.push(controller);
            shiftLayerExpander.add_row(controller.row);
        }
        zoneGroup.add(shiftLayerExpander);

        syncTileRows();
        signalIds.push(settings.connect('changed::grid-layout', () => {
            syncCachedSurfaceSetting('grid-layout');
            syncTileRows();
            drawingArea.queue_draw();
        }));
        signalIds.push(settings.connect('changed::grid-actions', () => {
            syncCachedSurfaceSetting('grid-actions');
            syncTileRows();
            drawingArea.queue_draw();
        }));
        signalIds.push(settings.connect('changed::secondary-grid-actions', () => {
            syncCachedSurfaceSetting('secondary-grid-actions');
            syncTileRows();
            drawingArea.queue_draw();
        }));

        for (const key of [
            'edge-width-percent',
            'deadzone-percent',
            'left-edge-action',
            'right-edge-action',
            'top-edge-action',
            'bottom-edge-action',
        ]) {
            signalIds.push(settings.connect(`changed::${key}`, () => {
                syncCachedSurfaceSetting(key);
                drawingArea.queue_draw();
            }));
        }

        // ------------------------------------------------------------------
        // 4. App Profiles
        // ------------------------------------------------------------------
        const appProfilesGroup = createAppProfilesGroup({
            settings,
            window,
            signalIds,
            edgeSpecs,
            gridSpecs,
            showToast,
        });
        page.add(appProfilesGroup);

        // ------------------------------------------------------------------
        // 5. Hardware & Permissions
        // ------------------------------------------------------------------
        const hwGroup = new Adw.PreferencesGroup({
            title: 'Hardware &amp; Permissions',
            description: 'Inspect physical touchpad access, review what runs, and copy optional read-only udev rule commands.',
        });
        page.add(hwGroup);

        const probeRow = new Adw.ActionRow({
            title: 'Physical touchpad access',
            subtitle: 'Checking device access…',
            use_markup: false,
        });
        const recheckBtn = new Gtk.Button({
            label: 'Re-check',
            valign: Gtk.Align.CENTER,
        });
        probeRow.add_suffix(recheckBtn);
        hwGroup.add(probeRow);

        const runProbe = () => {
            if (probeClient) {
                probeClient.stop();
                probeClient = null;
            }
            probeRow.set_subtitle('Checking device access…');

            let receivedResult = false;
            probeClient = new EvdevSubprocessClient({
                helperPath,
                onMessage: msg => {
                    if (closed)
                        return;
                    if (msg.type === 'probe') {
                        receivedResult = true;
                        if (Number.isFinite(msg.aspectRatio) && msg.aspectRatio > 0) {
                            previewAspectRatio = msg.aspectRatio;
                            drawingArea.queue_draw();
                        }
                        const statusText = this._formatProbeStatus(msg);
                        probeRow.set_subtitle(statusText);
                        if (probeClient) {
                            probeClient.stop({graceful: true});
                            probeClient = null;
                        }
                    } else if (msg.type === 'error' && !receivedResult) {
                        receivedResult = true;
                        probeRow.set_subtitle(msg.reason ? `Probe error: ${msg.reason}` : 'Unable to probe touchpad access.');
                    }
                },
                onError: text => {
                    if (!closed && !receivedResult) {
                        receivedResult = true;
                        probeRow.set_subtitle(`Probe failed: ${text}`);
                    }
                },
                onExit: () => {
                    if (!closed && !receivedResult)
                        probeRow.set_subtitle('Helper exited before reporting device status.');
                    probeClient = null;
                },
            });

            if (probeClient.start())
                probeClient.sendCommand({cmd: 'probe'});
        };

        recheckBtn.connect('clicked', runProbe);
        runProbe();

        const copyToClipboard = (text, feedback) => {
            const clipboard = Gdk.Display.get_default()?.get_clipboard();
            if (!clipboard) {
                showToast('Clipboard is unavailable.');
                return;
            }
            clipboard.set(text);
            showToast(feedback);
        };

        const commandsRow = new Adw.ActionRow({
            title: 'Optional udev rule commands',
            subtitle: 'Run manually in a terminal to enable or remove physical touchpad access.',
        });
        const copyInstallBtn = new Gtk.Button({
            label: 'Copy Install Command',
            valign: Gtk.Align.CENTER,
        });
        copyInstallBtn.connect('clicked', () => {
            copyToClipboard(UDEV_INSTALL_COMMAND, 'Install command copied to clipboard.');
        });
        const copyRemoveBtn = new Gtk.Button({
            label: 'Copy Remove Command',
            valign: Gtk.Align.CENTER,
        });
        copyRemoveBtn.connect('clicked', () => {
            copyToClipboard(UDEV_REMOVE_COMMAND, 'Remove command copied to clipboard.');
        });
        commandsRow.add_suffix(copyInstallBtn);
        commandsRow.add_suffix(copyRemoveBtn);
        hwGroup.add(commandsRow);

        const rulePathRow = new Adw.ActionRow({
            title: 'Rule file path',
            subtitle: `${UDEV_RULE_PATH} — No elevated commands (sudo or pkexec) are ever executed automatically. Log out and back in once after installing the rule so group membership takes effect.`,
            use_markup: false,
            subtitle_lines: 4,
            tooltip_text: UDEV_RULE_CONTENT,
        });
        hwGroup.add(rulePathRow);

        const disclosureItems = [
            {
                icon: 'preferences-system-details-symbolic',
                title: 'How it works',
                subtitle: 'Gesture mode runs directly inside GNOME Shell with zero root setup or device rules. Physical Surface mode uses the optional rule below to map real edge sliders and center grid tiles from normalized [0..1] touchpad coordinates.',
            },
            {
                icon: 'application-x-executable-symbolic',
                title: 'Helper process',
                subtitle: 'Runs python3 -I -u -B helpers/evdev_helper.py as your normal user (never root) with zero network modules. Opens the touchpad FD with O_RDONLY only while the overlay is active, closes it on release, exits after 30 s idle, and stops automatically on lock screen.',
            },
            {
                icon: 'system-users-symbolic',
                title: `Dedicated group: ${UDEV_GROUP_NAME}`,
                subtitle: `Creates an empty unprivileged group named ${UDEV_GROUP_NAME} strictly for touchpad read access. It never adds your user to the input or root groups, granting zero keyboard access or privilege escalation.`,
            },
            {
                icon: 'security-high-symbolic',
                title: 'Read-only permission (MODE="0640")',
                subtitle: 'Sets crw-r----- (owner read/write, group read-only, others none) so no process in the group can write or inject clicks or keystrokes. Excludes keyboards, embedded keypads, and touchscreens via udev tags and ioctl checks.',
            },
        ];
        for (const item of disclosureItems) {
            const row = new Adw.ActionRow({
                title: item.title,
                subtitle: item.subtitle,
                use_markup: false,
                title_lines: 2,
                subtitle_lines: 6,
            });
            row.add_prefix(new Gtk.Image({
                icon_name: item.icon,
                valign: Gtk.Align.CENTER,
            }));
            hwGroup.add(row);
        }

        // ------------------------------------------------------------------
        // 5. Reset
        // ------------------------------------------------------------------
        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(resetGroup);

        const resetRow = new Adw.ActionRow({
            title: 'Reset to defaults',
            subtitle: 'Restore all Nomon Touchpad shortcut, edge, grid, and behavior settings.',
        });
        const resetBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
        });
        resetBtn.add_css_class('destructive-action');
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset Nomon Touchpad settings?',
                body: 'All activation, edge slider, grid action, and shortcut settings will return to their defaults.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.choose(window, null, (_dlg, res) => {
                let response = 'cancel';
                try {
                    response = dialog.choose_finish(res);
                } catch {
                    return;
                }
                if (response !== 'reset')
                    return;
                for (const key of RESET_KEYS)
                    settings.reset(key);
                showToast('Settings reset to defaults');
            });
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);
    }

    /**
     * Open a modal dialog for entering and validating a custom `key:` shortcut
     * or `cmd:` command action.
     *
     * @private
     * @param {Adw.PreferencesWindow} window
     * @param {'key'|'cmd'} kind
     * @param {string} currentActionId
     * @param {(actionId: string) => void} onSave
     * @param {() => void} onCancel
     */
    _promptCustomActionDialog(window, kind, currentActionId, onSave, onCancel) {
        const isKey = kind === 'key';
        const dialog = new Adw.AlertDialog({
            heading: isKey ? 'Custom Keyboard Shortcut' : 'Custom Command',
            body: isKey
                ? 'Enter a shortcut such as <Ctrl+Shift+T> or <Control><Shift>t.'
                : 'Commands execute locally as direct argument arrays without a shell wrapper.',
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 4,
        });

        const initialText = (isKey && currentActionId?.startsWith('key:'))
            ? currentActionId.slice(4)
            : (!isKey && currentActionId?.startsWith('cmd:'))
                ? currentActionId.slice(4)
                : '';

        const entry = new Gtk.Entry({
            text: initialText,
            placeholder_text: isKey ? '<Ctrl+Shift+T>' : 'notify-send "Hello"',
        });
        box.append(entry);

        const statusLabel = new Gtk.Label({
            label: '',
            xalign: 0,
            wrap: true,
            use_markup: false,
        });
        statusLabel.add_css_class('dim-label');
        box.append(statusLabel);

        const validate = () => {
            const raw = entry.get_text().trim();
            const candidate = isKey ? `key:${raw}` : `cmd:${raw}`;
            const result = isKey ? parseKeyAction(candidate) : parseCommandAction(candidate);
            dialog.set_response_enabled('save', result.ok);
            if (result.ok) {
                statusLabel.set_text(isKey ? `Normalized: ${result.normalized}` : 'Valid local command.');
                statusLabel.remove_css_class('error');
            } else {
                statusLabel.set_text(raw.length === 0 ? '' : result.reason);
                if (raw.length > 0)
                    statusLabel.add_css_class('error');
                else
                    statusLabel.remove_css_class('error');
            }
            return {result, candidate};
        };

        entry.connect('changed', validate);

        dialog.set_extra_child(box);
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('save', 'Save');
        dialog.set_response_appearance('save', Adw.ResponseAppearance.SUGGESTED);
        dialog.set_default_response('save');
        dialog.set_close_response('cancel');

        validate();

        dialog.choose(window, null, (_dlg, res) => {
            let response = 'cancel';
            try {
                response = dialog.choose_finish(res);
            } catch {
                onCancel?.();
                return;
            }
            if (response !== 'save') {
                onCancel?.();
                return;
            }
            const {result, candidate} = validate();
            if (!result.ok) {
                onCancel?.();
                return;
            }
            onSave?.(isKey ? result.normalized : candidate);
        });
    }

    /**
     * Create a settings-backed `Adw.ComboRow` with clean bidirectional sync.
     *
     * @private
     * @param {Gio.Settings} settings
     * @param {number[]} signalIds
     * @param {string} key
     * @param {string} title
     * @param {string|null} subtitle
     * @param {Array<{id: string, label: string}>} options
     * @returns {Adw.ComboRow}
     */
    _createComboRow(settings, signalIds, key, title, subtitle, options) {
        const model = new Gtk.StringList({strings: options.map(opt => opt.label)});
        const rowProps = {title, model};
        if (subtitle)
            rowProps.subtitle = subtitle;
        const row = new Adw.ComboRow(rowProps);

        let syncing = false;
        const syncFromSettings = () => {
            syncing = true;
            try {
                const value = settings.get_string(key);
                const idx = Math.max(0, options.findIndex(opt => opt.id === value));
                if (row.get_selected() !== idx)
                    row.set_selected(idx);
            } finally {
                syncing = false;
            }
        };

        syncFromSettings();
        signalIds.push(settings.connect(`changed::${key}`, syncFromSettings));
        row.connect('notify::selected', () => {
            if (syncing)
                return;
            const chosen = options[row.get_selected()]?.id;
            if (chosen && settings.get_string(key) !== chosen)
                settings.set_string(key, chosen);
        });

        return row;
    }

    /**
     * Format an async helper probe response into a concise status string.
     *
     * @private
     * @param {object} msg
     * @returns {string}
     */
    _formatProbeStatus(msg) {
        if (msg.accessible === true) {
            return msg.deviceName
                ? `Physical access active (${msg.deviceName})`
                : 'Physical access active';
        }
        const reason = String(msg.reason ?? '');
        if (msg.foundNodes === 0 || reason === 'no-device' || reason === 'no_device')
            return 'No compatible touchpad found.';
        if (reason.includes('permission') || reason === 'denied' || reason === 'eacces')
            return 'Rule not installed / permission denied — virtual fallback remains available.';
        if (reason && reason !== 'ok')
            return `Unavailable (${reason}) — virtual fallback remains available.`;
        return 'Physical access unavailable — virtual fallback remains available.';
    }
}
