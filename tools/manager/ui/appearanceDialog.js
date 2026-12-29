/**
 * tools/manager/ui/appearanceDialog.js
 *
 * Native Libadwaita Appearance & Theme customization dialog for Nomon Manager.
 * Pure UI layer: displays live preview, GNOME Theme Sync toggle, mode/surface
 * presets, accent color swatches, custom hex/color pickers, and reset action,
 * dispatching changes through injected callbacks.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {
    ACCENT_PRESETS,
    SURFACE_PRESET_SPECS,
    THEME_ACCENT_MODES,
    THEME_MODES,
    THEME_SURFACE_PRESETS,
    normalizeHexColor,
    normalizeThemeConfig,
} from '../../../shared/themeLogic.js';
import {setButtonAccessibleLabel} from './uiHelpers.js';

const MODE_OPTIONS = Object.freeze([
    Object.freeze({id: THEME_MODES.SYSTEM, label: 'System'}),
    Object.freeze({id: THEME_MODES.DARK, label: 'Dark'}),
    Object.freeze({id: THEME_MODES.LIGHT, label: 'Light'}),
]);

const SURFACE_OPTIONS = Object.freeze([
    THEME_SURFACE_PRESETS.OBSIDIAN,
    THEME_SURFACE_PRESETS.GNOME,
    THEME_SURFACE_PRESETS.GRAPHITE,
    THEME_SURFACE_PRESETS.MIDNIGHT,
    THEME_SURFACE_PRESETS.CUSTOM,
].map(id => Object.freeze({id, label: SURFACE_PRESET_SPECS[id].label})));

const ACCENT_MODE_OPTIONS = Object.freeze([
    Object.freeze({id: THEME_ACCENT_MODES.NOMON, label: 'Nomon Monochrome'}),
    Object.freeze({id: THEME_ACCENT_MODES.GNOME, label: 'GNOME System Accent'}),
    Object.freeze({id: THEME_ACCENT_MODES.PRESET, label: 'Color Preset'}),
    Object.freeze({id: THEME_ACCENT_MODES.CUSTOM, label: 'Custom'}),
]);

function formatGnomeSummary(gnomeTheme) {
    const modeLabel = gnomeTheme?.dark === false ? 'Light' : 'Dark';
    const rawAccent = typeof gnomeTheme?.accentName === 'string' && gnomeTheme.accentName.trim()
        ? gnomeTheme.accentName.trim()
        : 'Blue';
    const accentLabel = rawAccent.charAt(0).toUpperCase() + rawAccent.slice(1);
    const hcSuffix = gnomeTheme?.highContrast ? ' · High Contrast' : '';
    return `Follows GNOME mode, neutral surface, and accent color (Currently: ${modeLabel} · ${accentLabel}${hcSuffix}).`;
}

function makeStringList(labels) {
    if (typeof Gtk.StringList?.new === 'function')
        return Gtk.StringList.new(labels);
    return null;
}

function indexOfOption(options, id) {
    const idx = options.findIndex(opt => opt.id === id);
    return idx >= 0 ? idx : 0;
}

function parseGdkRgba(hex) {
    if (typeof Gdk?.RGBA !== 'function')
        return null;
    try {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(hex))
            return rgba;
    } catch {
        // Invalid color string or stubbed Gdk
    }
    return null;
}

function gdkRgbaToHex(rgba) {
    if (!rgba)
        return null;
    const toByte = v => Math.min(255, Math.max(0, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${toByte(rgba.red)}${toByte(rgba.green)}${toByte(rgba.blue)}`;
}

function createColorPickerControl({scope, initialHex, title, onColorPicked}) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });

    const entry = new Gtk.Entry({
        text: initialHex,
        max_length: 7,
        width_chars: 9,
        valign: Gtk.Align.CENTER,
        tooltip_text: 'Hex color (e.g. #0a0a0c)',
        css_classes: ['nomon-manager-hex-entry'],
    });

    let colorBtn = null;
    if (typeof Gtk.ColorDialog === 'function' && typeof Gtk.ColorDialogButton === 'function') {
        try {
            const dialog = new Gtk.ColorDialog({
                title,
                with_alpha: false,
            });
            colorBtn = new Gtk.ColorDialogButton({
                dialog,
                valign: Gtk.Align.CENTER,
            });
            const rgba = parseGdkRgba(initialHex);
            if (rgba)
                colorBtn.set_rgba(rgba);
            scope.connect(colorBtn, 'notify::rgba', () => {
                const picked = gdkRgbaToHex(colorBtn.get_rgba());
                if (picked)
                    onColorPicked(picked);
            });
            box.append(colorBtn);
        } catch {
            colorBtn = null;
        }
    }

    const commitEntry = () => {
        const normalized = normalizeHexColor(entry.get_text(), null);
        if (normalized) {
            entry.remove_css_class('error');
            onColorPicked(normalized);
        } else {
            entry.add_css_class('error');
        }
    };

    scope.connect(entry, 'activate', commitEntry);
    scope.connect(entry, 'changed', () => {
        const raw = entry.get_text().trim();
        const normalized = normalizeHexColor(raw, null);
        if (normalized && (raw.length === 7 || (raw.length === 6 && !raw.startsWith('#')))) {
            entry.remove_css_class('error');
            onColorPicked(normalized);
        }
    });

    box.append(entry);

    return {
        widget: box,
        setHex(hex) {
            const clean = normalizeHexColor(hex, '#0a0a0c');
            if (entry.get_text().toLowerCase() !== clean)
                entry.set_text(clean);
            entry.remove_css_class('error');
            if (colorBtn) {
                const rgba = parseGdkRgba(clean);
                if (rgba)
                    colorBtn.set_rgba(rgba);
            }
        },
        setSensitive(sensitive) {
            entry.sensitive = sensitive;
            if (colorBtn)
                colorBtn.sensitive = sensitive;
        },
    };
}

function buildLivePreviewCard() {
    const outer = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        css_classes: ['nomon-manager-appearance-preview'],
    });

    const headerRow = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });
    const dot = new Gtk.Box({
        width_request: 10,
        height_request: 10,
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-preview-accent-dot'],
    });
    const titleLabel = new Gtk.Label({
        label: 'Live Preview',
        xalign: 0,
        hexpand: true,
        css_classes: ['nomon-manager-preview-title'],
    });
    const modeBadge = new Gtk.Label({
        label: 'Dark',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-version-pill'],
    });
    headerRow.append(dot);
    headerRow.append(titleLabel);
    headerRow.append(modeBadge);
    outer.append(headerRow);

    const pillRow = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-preview-surface-pill'],
    });
    const activeChip = new Gtk.Label({
        label: 'Active Pill',
        css_classes: ['nomon-manager-preview-active-chip'],
    });
    const idleChip = new Gtk.Label({
        label: 'Control',
        css_classes: ['nomon-manager-preview-idle-chip'],
    });
    const captionLabel = new Gtk.Label({
        label: 'Surface · Accent',
        xalign: 1,
        hexpand: true,
        css_classes: ['nomon-manager-preview-muted'],
    });
    pillRow.append(activeChip);
    pillRow.append(idleChip);
    pillRow.append(captionLabel);
    outer.append(pillRow);

    return {
        widget: outer,
        update(resolvedTheme) {
            const modeText = resolvedTheme?.highContrast
                ? (resolvedTheme.dark ? 'HC Dark' : 'HC Light')
                : (resolvedTheme?.dark ? 'Dark' : 'Light');
            modeBadge.set_label(modeText);
            const surfaceHex = resolvedTheme?.surfaceHex ?? '#0a0a0c';
            const accentHex = resolvedTheme?.accentHex ?? '#78aeed';
            captionLabel.set_label(`${surfaceHex} · ${accentHex}`);
        },
    };
}

/**
 * Presents the Nomon Manager Appearance & Theme customization dialog and
 * returns a controller handle for live updates when GNOME settings change.
 *
 * @param {Gtk.Window} parentWindow
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} options.config
 * @param {object} options.resolvedTheme
 * @param {object} options.gnomeTheme
 * @param {(patch: object) => void} options.onUpdateConfig
 * @param {() => void} options.onResetConfig
 * @returns {{update: Function, close: Function}}
 */
export function showAppearanceDialog(parentWindow, {
    tracker,
    config,
    resolvedTheme,
    gnomeTheme,
    onUpdateConfig,
    onResetConfig,
}) {
    const dialogScope = tracker ? tracker.createScope() : new ResourceTracker();
    let currentConfig = normalizeThemeConfig(config);
    let suppressSignals = false;
    let closed = false;

    const emitPatch = patch => {
        if (suppressSignals || closed)
            return;
        currentConfig = normalizeThemeConfig({...currentConfig, ...patch});
        onUpdateConfig?.(currentConfig);
    };

    const toolbarView = new Adw.ToolbarView();
    const headerBar = new Adw.HeaderBar();
    toolbarView.add_top_bar(headerBar);

    const prefsPage = new Adw.PreferencesPage();

    // 1. Live preview group
    const previewGroup = new Adw.PreferencesGroup();
    const previewCard = buildLivePreviewCard();
    previewGroup.add(previewCard.widget);
    prefsPage.add(previewGroup);

    // 2. GNOME Theme Sync group
    const syncGroup = new Adw.PreferencesGroup({
        title: 'GNOME Integration',
    });
    const syncRow = new Adw.SwitchRow({
        title: 'Sync with GNOME theme',
        subtitle: formatGnomeSummary(gnomeTheme),
        active: currentConfig.syncGnomeTheme,
    });
    dialogScope.connect(syncRow, 'notify::active', () => {
        emitPatch({syncGnomeTheme: Boolean(syncRow.active)});
    });
    syncGroup.add(syncRow);
    prefsPage.add(syncGroup);

    // 3. Mode & Surface group
    const surfaceGroup = new Adw.PreferencesGroup({
        title: 'Mode &amp; Surface',
        description: 'Customize dark/light polarity and primary container background color.',
    });

    const modeRow = new Adw.ComboRow({
        title: 'Color Mode',
        subtitle: 'Choose System to follow GNOME light or dark appearance.',
        model: makeStringList(MODE_OPTIONS.map(o => o.label)),
        selected: indexOfOption(MODE_OPTIONS, currentConfig.mode),
    });
    dialogScope.connect(modeRow, 'notify::selected', () => {
        const chosen = MODE_OPTIONS[modeRow.selected];
        if (chosen)
            emitPatch({mode: chosen.id});
    });
    surfaceGroup.add(modeRow);

    const surfacePresetRow = new Adw.ComboRow({
        title: 'Surface Palette',
        subtitle: 'Applies to Nomon Manager, Focus, Island, and extension overlays.',
        model: makeStringList(SURFACE_OPTIONS.map(o => o.label)),
        selected: indexOfOption(SURFACE_OPTIONS, currentConfig.surfacePreset),
    });
    dialogScope.connect(surfacePresetRow, 'notify::selected', () => {
        const chosen = SURFACE_OPTIONS[surfacePresetRow.selected];
        if (chosen)
            emitPatch({surfacePreset: chosen.id});
    });
    surfaceGroup.add(surfacePresetRow);

    const customSurfaceRow = new Adw.ActionRow({
        title: 'Custom Surface Color',
        subtitle: 'Pick a color or enter a hex value (text contrast adjusts automatically).',
    });
    const surfacePicker = createColorPickerControl({
        scope: dialogScope,
        initialHex: currentConfig.customSurfaceHex,
        title: 'Choose Custom Surface Color',
        onColorPicked: hex => emitPatch({customSurfaceHex: hex}),
    });
    customSurfaceRow.add_suffix(surfacePicker.widget);
    surfaceGroup.add(customSurfaceRow);
    prefsPage.add(surfaceGroup);

    // 4. Accent Color group
    const accentGroup = new Adw.PreferencesGroup({
        title: 'Accent Color',
        description: 'Highlight focus rings, indicators, and optionally active pills and buttons.',
    });

    const accentModeRow = new Adw.ComboRow({
        title: 'Accent Source',
        model: makeStringList(ACCENT_MODE_OPTIONS.map(o => o.label)),
        selected: indexOfOption(ACCENT_MODE_OPTIONS, currentConfig.accentMode),
    });
    dialogScope.connect(accentModeRow, 'notify::selected', () => {
        const chosen = ACCENT_MODE_OPTIONS[accentModeRow.selected];
        if (chosen)
            emitPatch({accentMode: chosen.id});
    });
    accentGroup.add(accentModeRow);

    const swatchRow = new Adw.ActionRow({
        title: 'Preset Swatch',
        subtitle: 'Select a curated accent color calibrated for light and dark surfaces.',
    });
    const swatchBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });
    const swatchButtons = new Map();
    const swatchCssProviders = [];
    const display = Gdk.Display?.get_default?.() ?? null;

    for (const preset of ACCENT_PRESETS) {
        const btn = new Gtk.Button({
            width_request: 22,
            height_request: 22,
            valign: Gtk.Align.CENTER,
            tooltip_text: preset.label,
            css_classes: ['nomon-manager-swatch-btn'],
        });
        setButtonAccessibleLabel(btn, preset.label, `Select ${preset.label} accent color`);

        if (display && typeof Gtk.CssProvider === 'function') {
            try {
                const provider = new Gtk.CssProvider();
                const cls = `nomon-manager-swatch-${preset.id}`;
                btn.add_css_class(cls);
                provider.load_from_string(`button.${cls} { background-color: ${preset.dark}; }`);
                Gtk.StyleContext.add_provider_for_display(
                    display,
                    provider,
                    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
                );
                swatchCssProviders.push(provider);
            } catch {
                // Headless or stubbed display
            }
        }

        dialogScope.connect(btn, 'clicked', () => {
            emitPatch({
                accentMode: THEME_ACCENT_MODES.PRESET,
                accentPreset: preset.id,
            });
        });
        swatchBox.append(btn);
        swatchButtons.set(preset.id, btn);
    }

    dialogScope.addCleanup(() => {
        if (!display)
            return;
        for (const provider of swatchCssProviders) {
            try {
                Gtk.StyleContext.remove_provider_for_display(display, provider);
            } catch {
                // Display already closed
            }
        }
    });

    swatchRow.add_suffix(swatchBox);
    accentGroup.add(swatchRow);

    const customAccentRow = new Adw.ActionRow({
        title: 'Custom Accent Color',
        subtitle: 'Pick a color or enter a hex value (for example #78aeed).',
    });
    const accentPicker = createColorPickerControl({
        scope: dialogScope,
        initialHex: currentConfig.customAccentHex,
        title: 'Choose Custom Accent Color',
        onColorPicked: hex => emitPatch({customAccentHex: hex}),
    });
    customAccentRow.add_suffix(accentPicker.widget);
    accentGroup.add(customAccentRow);

    const tintControlsRow = new Adw.SwitchRow({
        title: 'Tint Active Controls',
        subtitle: 'Apply accent color to active pills, toggles, and primary buttons.',
        active: currentConfig.accentActiveControls,
    });
    dialogScope.connect(tintControlsRow, 'notify::active', () => {
        emitPatch({accentActiveControls: Boolean(tintControlsRow.active)});
    });
    accentGroup.add(tintControlsRow);
    prefsPage.add(accentGroup);

    // 5. Reset group
    const resetGroup = new Adw.PreferencesGroup();
    const resetRow = new Adw.ActionRow({
        title: 'Reset Appearance',
        subtitle: 'Restore Obsidian default colors and follow system dark/light mode.',
    });
    const resetBtn = new Gtk.Button({
        label: 'Reset to Defaults',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-action-btn'],
    });
    dialogScope.connect(resetBtn, 'clicked', () => {
        if (!closed)
            onResetConfig?.();
    });
    resetRow.add_suffix(resetBtn);
    resetGroup.add(resetRow);
    prefsPage.add(resetGroup);

    toolbarView.set_content(prefsPage);

    const syncControls = (nextConfig, nextResolved, nextGnome) => {
        if (closed)
            return;
        suppressSignals = true;
        try {
            currentConfig = normalizeThemeConfig(nextConfig);
            const syncing = currentConfig.syncGnomeTheme;

            syncRow.active = syncing;
            syncRow.subtitle = formatGnomeSummary(nextGnome);

            surfaceGroup.sensitive = !syncing;
            accentGroup.sensitive = !syncing;

            modeRow.selected = indexOfOption(MODE_OPTIONS, currentConfig.mode);
            surfacePresetRow.selected = indexOfOption(SURFACE_OPTIONS, currentConfig.surfacePreset);
            const isCustomSurface = !syncing && currentConfig.surfacePreset === THEME_SURFACE_PRESETS.CUSTOM;
            customSurfaceRow.sensitive = isCustomSurface;
            surfacePicker.setSensitive(isCustomSurface);
            surfacePicker.setHex(currentConfig.customSurfaceHex);

            accentModeRow.selected = indexOfOption(ACCENT_MODE_OPTIONS, currentConfig.accentMode);
            const isPresetAccent = !syncing && currentConfig.accentMode === THEME_ACCENT_MODES.PRESET;
            swatchRow.sensitive = isPresetAccent;
            for (const [id, btn] of swatchButtons.entries()) {
                btn.sensitive = isPresetAccent;
                if (id === currentConfig.accentPreset)
                    btn.add_css_class('nomon-manager-swatch-btn-active');
                else
                    btn.remove_css_class('nomon-manager-swatch-btn-active');
            }

            const isCustomAccent = !syncing && currentConfig.accentMode === THEME_ACCENT_MODES.CUSTOM;
            customAccentRow.sensitive = isCustomAccent;
            accentPicker.setSensitive(isCustomAccent);
            accentPicker.setHex(currentConfig.customAccentHex);

            tintControlsRow.active = currentConfig.accentActiveControls;
            tintControlsRow.sensitive = !syncing && currentConfig.accentMode !== THEME_ACCENT_MODES.NOMON;

            previewCard.update(nextResolved);
        } finally {
            suppressSignals = false;
        }
    };

    syncControls(currentConfig, resolvedTheme, gnomeTheme);

    let dialog = null;
    if (Adw.Dialog) {
        dialog = new Adw.Dialog({
            title: 'Appearance',
            content_width: 520,
            content_height: 600,
            can_close: true,
            child: toolbarView,
        });
        dialogScope.connect(dialog, 'closed', () => {
            closed = true;
            dialogScope.dispose();
        });
        dialog.present(parentWindow);
    } else {
        dialog = new Adw.Window({
            transient_for: parentWindow,
            modal: true,
            title: 'Appearance',
            default_width: 520,
            default_height: 600,
            content: toolbarView,
        });
        dialogScope.connect(dialog, 'close-request', () => {
            closed = true;
            dialogScope.dispose();
            return false;
        });
        dialog.present();
    }

    return {
        dialog,
        update: syncControls,
        close() {
            if (closed)
                return;
            closed = true;
            dialog?.close?.();
            dialogScope.dispose();
        },
    };
}
