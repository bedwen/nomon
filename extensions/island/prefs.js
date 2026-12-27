/**
 * prefs.js
 *
 * GTK 4 + Libadwaita 3-tab preferences window for Nomon Island:
 * - Appearance: Unified Resting Mode, theme, animation speed, and collapsible Dimensions
 * - Behavior: Panel replacement, fullscreen visibility, hover/scroll, notifications, shortcut, reset
 * - Modules: Unified Compact Pill items, Expanded Island sections, and module display options
 */

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    getAllExpandedSectionDefinitions,
    sanitizeExpandedSections,
    toggleExpandedSection,
} from './logic/expandedSectionsLogic.js';
import {
    DEFAULT_MEDIA_ACCENT_COLOR,
    normalizeHexColor,
    rgbToHex,
} from './logic/mediaAccentLogic.js';
import {
    MAX_PILL_ITEMS,
    addPillItem,
    applyLegacyToggleToPillItems,
    arePillItemListsEqual,
    canAddPillItem,
    canRemovePillItem,
    getAllPillItemDefinitions,
    getPillItemDefinition,
    removePillItem,
    sanitizePillItems,
} from './logic/pillCustomizationLogic.js';
import {
    RESTING_MODE_OPTIONS,
    indexToRestingMode,
    resolveRestingMode,
    restingModeToBooleans,
    restingModeToIndex,
} from './logic/restingModeLogic.js';
import {
    acceleratorsEqual,
    findShortcutConflicts,
    isValidAcceleratorString,
} from './logic/shortcutConflictLogic.js';

const TOGGLE_SHORTCUT_KEY = 'toggle-island-shortcut';
const TOGGLE_SHORTCUT_DEFAULT_SUBTITLE =
    'Reveal the pill in fullscreen or toggle the expanded island.';
const TOGGLE_SHELF_SHORTCUT_KEY = 'toggle-shelf-shortcut';
const TOGGLE_SHELF_SHORTCUT_DEFAULT_SUBTITLE =
    'Open or close the floating Nomon Shelf slot drawer beneath the pill.';
const EXTERNAL_KEYBINDING_SCHEMAS = [
    {schemaId: 'org.gnome.desktop.wm.keybindings', source: 'GNOME WM'},
    {schemaId: 'org.gnome.shell.keybindings', source: 'GNOME Shell'},
    {schemaId: 'org.gnome.mutter.keybindings', source: 'GNOME Mutter'},
    {schemaId: 'org.gnome.shell.extensions.nomon-inset', source: 'Nomon Inset', uuid: 'inset@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-clip', source: 'Nomon Clip', uuid: 'clip@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-focus', source: 'Nomon Focus', uuid: 'focus@nomon.local'},
    {schemaId: 'org.gnome.shell.extensions.nomon-file', source: 'Nomon File', uuid: 'file@nomon.local'},
];
const ANIMATION_SPEED_KEY = 'animation-speed';
const WORKSPACE_INDICATOR_STYLE_KEY = 'workspace-indicator-style';
const PILL_ITEMS_KEY = 'pill-items';
const EXPANDED_SECTIONS_KEY = 'expanded-sections';
const SHOW_WORKSPACE_KEY = 'show-workspace-indicator';
const SHOW_STATS_KEY = 'show-system-stats';
const TOP_HUGGING_KEY = 'top-hugging-mode';
const MICRO_PILL_KEY = 'micro-pill-mode';
const MEDIA_AMBIENT_COLOR_KEY = 'media-ambient-color';
const WORKSPACE_STYLE_LABELS = ['GNOME Dots', 'Numbers'];
const WORKSPACE_STYLE_VALUES = ['dots', 'numbers'];
const MIN_SPEED_FACTOR = 0.5;
const MAX_SPEED_FACTOR = 2.0;

const MODIFIER_KEYVALS = new Set([
    Gdk.KEY_Shift_L,
    Gdk.KEY_Shift_R,
    Gdk.KEY_Control_L,
    Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L,
    Gdk.KEY_Alt_R,
    Gdk.KEY_Meta_L,
    Gdk.KEY_Meta_R,
    Gdk.KEY_Super_L,
    Gdk.KEY_Super_R,
    Gdk.KEY_Hyper_L,
    Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_ISO_Level5_Shift,
    Gdk.KEY_Caps_Lock,
    Gdk.KEY_Num_Lock,
    Gdk.KEY_Scroll_Lock,
]);

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function durationScaleToSpeed(durationScale) {
    const safeScale = Number.isFinite(durationScale) && durationScale > 0 ? durationScale : 1.0;
    return clamp(Math.round((1.0 / safeScale) * 10) / 10, MIN_SPEED_FACTOR, MAX_SPEED_FACTOR);
}

function speedToDurationScale(speed) {
    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1.0;
    return clamp(Math.round((1.0 / safeSpeed) * 100) / 100, MIN_SPEED_FACTOR, MAX_SPEED_FACTOR);
}

function isFunctionKey(keyval) {
    return keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;
}

function validateShortcutAccelerator(accelerator) {
    if (!isValidAcceleratorString(accelerator))
        return false;

    try {
        const [ok, keyval, mods] = Gtk.accelerator_parse(accelerator);
        return Boolean(ok && keyval && Gtk.accelerator_valid(keyval, mods));
    } catch {
        return false;
    }
}

function formatShortcutLabel(accelerator) {
    if (!validateShortcutAccelerator(accelerator))
        return '';
    try {
        const [ok, keyval, mods] = Gtk.accelerator_parse(accelerator);
        if (!ok || !keyval)
            return '';
        return Gtk.accelerator_get_label(keyval, mods) || '';
    } catch {
        return '';
    }
}

function lookupExternalSchema(defaultSource, schemaId, uuid) {
    let schema = defaultSource?.lookup(schemaId, true) ?? null;
    if (schema || !uuid)
        return schema;

    try {
        const schemaDir = GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'gnome-shell',
            'extensions',
            uuid,
            'schemas',
        ]);
        const extSource = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir,
            defaultSource,
            false
        );
        schema = extSource?.lookup(schemaId, false) ?? null;
    } catch {
        // Sibling extension schema is not installed
    }
    return schema;
}

function readExternalKeybindings() {
    const bindings = [];
    const defaultSource = Gio.SettingsSchemaSource.get_default();
    if (!defaultSource)
        return bindings;

    for (const {schemaId, source, uuid} of EXTERNAL_KEYBINDING_SCHEMAS) {
        try {
            const schema = lookupExternalSchema(defaultSource, schemaId, uuid);
            if (!schema)
                continue;

            const extSettings = new Gio.Settings({settings_schema: schema});
            for (const key of schema.list_keys()) {
                try {
                    const keyObj = schema.get_key(key);
                    if (keyObj.get_value_type().dup_string() !== 'as')
                        continue;
                    const accelerators = extSettings.get_strv(key).filter(isValidAcceleratorString);
                    if (accelerators.length > 0)
                        bindings.push({source, label: key, accelerators});
                } catch {
                    // Skip unreadable key
                }
            }
        } catch {
            // Schema unavailable on this system
        }
    }

    return bindings;
}

export default class DynamicIslandPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        const cleanupSignals = () => {
            while (signalIds.length > 0) {
                const id = signalIds.pop();
                try {
                    settings.disconnect(id);
                } catch {
                    // Settings or handler already disconnected
                }
            }
        };
        window.connect('destroy', cleanupSignals);

        this._buildAppearancePage(window, settings, signalIds);
        this._buildBehaviorPage(window, settings, signalIds);
        this._buildModulesPage(window, settings, signalIds);
    }

    _buildAppearancePage(window, settings, signalIds) {
        const page = new Adw.PreferencesPage({
            name: 'appearance',
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });
        window.add(page);

        const styleGroup = new Adw.PreferencesGroup({
            title: 'Style &amp; Motion',
            description: 'Choose the resting appearance, shell menu theming, and animation responsiveness.',
        });
        page.add(styleGroup);

        this._addRestingModeRow(styleGroup, settings, signalIds);
        this._addMediaColorRow(styleGroup, settings, signalIds);
        this._addSwitch(
            styleGroup,
            settings,
            'theme-shell-menus',
            'Match Quick Settings &amp; Calendar colors',
            'Style Quick Settings and Calendar popups with the Nomon Island obsidian palette.'
        );
        this._addAnimationSpeedRow(styleGroup, settings, signalIds);

        const dimensionsGroup = new Adw.PreferencesGroup({
            title: 'Geometry',
        });
        page.add(dimensionsGroup);

        const dimensionsExpander = new Adw.ExpanderRow({
            title: 'Dimensions &amp; Fine-Tuning',
            subtitle: 'Adjust top margin, compact pill bounds, and expanded card width.',
            expanded: false,
        });
        dimensionsGroup.add(dimensionsExpander);

        const topMarginRow = this._addIntSpin(
            dimensionsExpander,
            settings,
            'top-margin',
            'Top margin (px)',
            'Distance from the top edge of the screen.',
            0,
            32,
            1
        );
        settings.bind(
            TOP_HUGGING_KEY,
            topMarginRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );

        this._addIntSpin(
            dimensionsExpander,
            settings,
            'compact-width',
            'Compact width (px)',
            'Base width of the idle pill.',
            80,
            320,
            4
        );

        const compactHeightRow = this._addIntSpin(
            dimensionsExpander,
            settings,
            'compact-height',
            'Compact height (px)',
            'Height of the idle pill.',
            26,
            44,
            1,
            4
        );
        settings.bind(
            'top-hugging-mode',
            compactHeightRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );

        this._addIntSpin(
            dimensionsExpander,
            settings,
            'expanded-width',
            'Expanded width (px)',
            'Width of the expanded card.',
            300,
            540,
            8
        );
    }

    _buildBehaviorPage(window, settings, signalIds) {
        const page = new Adw.PreferencesPage({
            name: 'behavior',
            title: 'Behavior',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const panelGroup = new Adw.PreferencesGroup({
            title: 'Panel &amp; Fullscreen',
            description: 'Control top bar replacement and fullscreen visibility.',
        });
        page.add(panelGroup);

        this._addSwitch(
            panelGroup,
            settings,
            'hide-top-panel',
            'Hide GNOME top panel',
            'Replaces the default top bar with Nomon Island.'
        );
        const showPanelInOverviewRow = this._addSwitch(
            panelGroup,
            settings,
            'show-panel-in-overview',
            'Show top panel in Overview',
            'Temporarily reveal the default top bar inside Activities Overview.'
        );
        settings.bind('hide-top-panel', showPanelInOverviewRow, 'sensitive', Gio.SettingsBindFlags.GET);

        this._addSwitch(
            panelGroup,
            settings,
            'hide-in-fullscreen',
            'Auto-hide in fullscreen',
            'Slide the island away in fullscreen. Disable to keep it always visible above fullscreen windows without reserving workspace space.'
        );
        const fullscreenHoverRevealRow = this._addSwitch(
            panelGroup,
            settings,
            'fullscreen-hover-reveal',
            'Reveal on top-edge hover in fullscreen',
            'Move the pointer to the top screen edge to slide the island down during fullscreen.'
        );
        settings.bind('hide-in-fullscreen', fullscreenHoverRevealRow, 'sensitive', Gio.SettingsBindFlags.GET);

        const interactionGroup = new Adw.PreferencesGroup({
            title: 'Interaction &amp; Notifications',
            description: 'Configure hover expansion, scroll behavior, and live notification banners.',
        });
        page.add(interactionGroup);

        const expandOnHoverRow = this._addSwitch(
            interactionGroup,
            settings,
            'expand-on-hover',
            'Expand on hover',
            'Smoothly expand the island when hovering over it. Inactive while Micro-Capsule resting mode is enabled.'
        );
        settings.bind(
            'micro-pill-mode',
            expandOnHoverRow,
            'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN
        );

        this._addSwitch(
            interactionGroup,
            settings,
            'workspace-scroll-switch',
            'Scroll on pill to switch workspaces',
            'Use the mouse scroll wheel over the compact pill to step between workspaces. When disabled, scrolling adjusts system volume.'
        );

        this._addSwitch(
            interactionGroup,
            settings,
            'show-notification-banners',
            'Live push notifications',
            'Smoothly preview incoming notifications directly inside the island.'
        );

        const shortcutsGroup = new Adw.PreferencesGroup({
            title: 'Shortcuts',
            description: 'Configure global keyboard shortcuts for toggling the island.',
        });
        page.add(shortcutsGroup);
        this._addShortcutRow(shortcutsGroup, window, settings, signalIds, {
            key: TOGGLE_SHORTCUT_KEY,
            title: 'Toggle Nomon Island',
            subtitle: TOGGLE_SHORTCUT_DEFAULT_SUBTITLE,
        });
        this._addShortcutRow(shortcutsGroup, window, settings, signalIds, {
            key: TOGGLE_SHELF_SHORTCUT_KEY,
            title: 'Toggle Nomon Shelf',
            subtitle: TOGGLE_SHELF_SHORTCUT_DEFAULT_SUBTITLE,
        });

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
        });
        page.add(resetGroup);
        this._addResetRow(resetGroup, window, settings);
    }

    _buildModulesPage(window, settings, signalIds) {
        const page = new Adw.PreferencesPage({
            name: 'modules',
            title: 'Modules',
            icon_name: 'application-x-addon-symbolic',
        });
        window.add(page);

        // Compact pill items (unified list without duplicate legacy switches)
        const pillGroup = new Adw.PreferencesGroup({
            title: 'Compact Pill',
            description: 'Choose which items appear in the compact pill (up to 6). Use the Edit button in the expanded island to drag-reorder them.',
        });
        page.add(pillGroup);

        this._addPillLayoutRow(pillGroup, window, settings, signalIds);
        const pillItemRows = this._addPillItemsExpander(pillGroup, settings);
        this._bindPillToggleConstraints(settings, pillItemRows, signalIds);

        // Expanded island sections
        const expandedGroup = new Adw.PreferencesGroup({
            title: 'Expanded Island Sections',
            description: 'Choose which optional cards stay visible in the expanded island. Active media, unread notifications, and active Focus timers appear automatically.',
        });
        page.add(expandedGroup);
        this._addExpandedSectionRows(expandedGroup, settings, signalIds);

        // Module display options
        const optionsGroup = new Adw.PreferencesGroup({
            title: 'Module Options',
            description: 'Customize workspace indicator appearance and System Stats sampling.',
        });
        page.add(optionsGroup);

        this._addWorkspaceStyleRow(optionsGroup, settings, signalIds);

        const statsTempRow = this._addSwitch(
            optionsGroup,
            settings,
            'stats-show-temperature',
            'Show CPU temperature',
            'Adds the temperature next to System Stats when a supported hardware sensor is found.'
        );
        const statsIntervalRow = this._addIntSpin(
            optionsGroup,
            settings,
            'stats-update-interval',
            'Stats update interval (seconds)',
            'Higher values use less CPU.',
            1,
            10,
            1
        );
        settings.bind(SHOW_STATS_KEY, statsTempRow, 'sensitive', Gio.SettingsBindFlags.GET);
        settings.bind(SHOW_STATS_KEY, statsIntervalRow, 'sensitive', Gio.SettingsBindFlags.GET);

        // Media artwork privacy / offline-by-default toggle
        const mediaGroup = new Adw.PreferencesGroup({
            title: 'Media Artwork',
            description: 'Nomon runs offline by default. Local file:// album art always loads offline.',
        });
        page.add(mediaGroup);
        this._addSwitch(
            mediaGroup,
            settings,
            'fetch-remote-art',
            'Fetch remote album art',
            'Allow Nomon Island to fetch remote HTTPS MPRIS album art over the network. Disabled by default.'
        );
    }

    _addContainerRow(container, row) {
        if (typeof container.add_row === 'function')
            container.add_row(row);
        else
            container.add(row);
    }

    _addSwitch(container, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        this._addContainerRow(container, row);
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _addIntSpin(container, settings, key, title, subtitle, min, max, step, pageIncrement = step) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                page_increment: pageIncrement,
                value: settings.get_int(key),
            }),
        });
        this._addContainerRow(container, row);
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _addRestingModeRow(group, settings, signalIds) {
        let syncing = false;

        const readCurrentIndex = () => restingModeToIndex(resolveRestingMode({
            topHuggingMode: settings.get_boolean(TOP_HUGGING_KEY),
            microPillMode: settings.get_boolean(MICRO_PILL_KEY),
        }));

        const row = new Adw.ComboRow({
            title: 'Resting mode',
            subtitle: 'Select how the idle pill sits at the top of the screen.',
            model: Gtk.StringList.new(RESTING_MODE_OPTIONS.map(opt => opt.label)),
            selected: readCurrentIndex(),
        });
        group.add(row);

        const syncFromSettings = () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const nextIndex = readCurrentIndex();
                if (row.selected !== nextIndex)
                    row.selected = nextIndex;
            } finally {
                syncing = false;
            }
        };

        row.connect('notify::selected', () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const mode = indexToRestingMode(row.selected);
                const {topHuggingMode, microPillMode} = restingModeToBooleans(mode);
                if (settings.get_boolean(TOP_HUGGING_KEY) !== topHuggingMode)
                    settings.set_boolean(TOP_HUGGING_KEY, topHuggingMode);
                if (settings.get_boolean(MICRO_PILL_KEY) !== microPillMode)
                    settings.set_boolean(MICRO_PILL_KEY, microPillMode);
            } finally {
                syncing = false;
            }
        });

        signalIds.push(settings.connect(`changed::${TOP_HUGGING_KEY}`, syncFromSettings));
        signalIds.push(settings.connect(`changed::${MICRO_PILL_KEY}`, syncFromSettings));
        return row;
    }

    _addMediaColorRow(group, settings, signalIds) {
        let syncing = false;
        const row = new Adw.ActionRow({
            title: 'Media glow color',
            subtitle: 'Accent color for the compact media badge and ambient fade.',
        });

        const dialog = new Gtk.ColorDialog({
            with_alpha: false,
            title: 'Choose Media Glow Color',
        });
        const colorBtn = new Gtk.ColorDialogButton({
            dialog,
            valign: Gtk.Align.CENTER,
        });
        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Reset color to default',
        });

        const syncFromSettings = () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const hex = normalizeHexColor(settings.get_string(MEDIA_AMBIENT_COLOR_KEY));
                const rgba = new Gdk.RGBA();
                rgba.parse(hex);
                colorBtn.rgba = rgba;
                resetBtn.sensitive = hex !== DEFAULT_MEDIA_ACCENT_COLOR;
            } finally {
                syncing = false;
            }
        };

        colorBtn.connect('notify::rgba', () => {
            if (syncing)
                return;
            syncing = true;
            try {
                const rgba = colorBtn.rgba;
                const hex = rgbToHex(
                    Math.round(rgba.red * 255),
                    Math.round(rgba.green * 255),
                    Math.round(rgba.blue * 255)
                );
                if (settings.get_string(MEDIA_AMBIENT_COLOR_KEY).toLowerCase() !== hex)
                    settings.set_string(MEDIA_AMBIENT_COLOR_KEY, hex);
                resetBtn.sensitive = hex !== DEFAULT_MEDIA_ACCENT_COLOR;
            } finally {
                syncing = false;
            }
        });

        resetBtn.connect('clicked', () => {
            settings.reset(MEDIA_AMBIENT_COLOR_KEY);
        });

        row.add_suffix(colorBtn);
        row.add_suffix(resetBtn);
        row.set_activatable_widget(colorBtn);
        group.add(row);

        signalIds.push(settings.connect(`changed::${MEDIA_AMBIENT_COLOR_KEY}`, syncFromSettings));
        syncFromSettings();
        return row;
    }

    _addAnimationSpeedRow(group, settings, signalIds) {
        let syncing = false;

        const row = new Adw.SpinRow({
            title: 'Animation speed',
            subtitle: 'Higher values play transitions faster (0.5x slower – 2.0x faster).',
            digits: 1,
            adjustment: new Gtk.Adjustment({
                lower: MIN_SPEED_FACTOR,
                upper: MAX_SPEED_FACTOR,
                step_increment: 0.1,
                value: durationScaleToSpeed(settings.get_double(ANIMATION_SPEED_KEY)),
            }),
        });
        group.add(row);

        row.connect('notify::value', () => {
            if (syncing)
                return;

            syncing = true;
            try {
                const nextScale = speedToDurationScale(row.value);
                if (Math.abs(settings.get_double(ANIMATION_SPEED_KEY) - nextScale) > 0.001)
                    settings.set_double(ANIMATION_SPEED_KEY, nextScale);
            } finally {
                syncing = false;
            }
        });

        const changedId = settings.connect(`changed::${ANIMATION_SPEED_KEY}`, () => {
            if (syncing)
                return;

            syncing = true;
            try {
                row.value = durationScaleToSpeed(settings.get_double(ANIMATION_SPEED_KEY));
            } finally {
                syncing = false;
            }
        });
        signalIds.push(changedId);

        return row;
    }

    _addWorkspaceStyleRow(group, settings, signalIds) {
        let syncing = false;
        const styleToIndex = value => {
            const idx = WORKSPACE_STYLE_VALUES.indexOf(value);
            return idx >= 0 ? idx : WORKSPACE_STYLE_VALUES.indexOf('numbers');
        };

        const row = new Adw.ComboRow({
            title: 'Workspace indicator style',
            subtitle: 'Choose between GNOME-style dots with an active dash or numbered pills.',
            model: Gtk.StringList.new(WORKSPACE_STYLE_LABELS),
            selected: styleToIndex(settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY)),
        });
        group.add(row);

        row.connect('notify::selected', () => {
            if (syncing)
                return;

            const nextValue = WORKSPACE_STYLE_VALUES[row.selected] ?? 'numbers';
            syncing = true;
            try {
                if (settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY) !== nextValue)
                    settings.set_string(WORKSPACE_INDICATOR_STYLE_KEY, nextValue);
            } finally {
                syncing = false;
            }
        });

        const changedId = settings.connect(`changed::${WORKSPACE_INDICATOR_STYLE_KEY}`, () => {
            if (syncing)
                return;

            syncing = true;
            try {
                row.selected = styleToIndex(settings.get_string(WORKSPACE_INDICATOR_STYLE_KEY));
            } finally {
                syncing = false;
            }
        });
        signalIds.push(changedId);

        return row;
    }

    _addShortcutRow(group, window, settings, signalIds, {
        key = TOGGLE_SHORTCUT_KEY,
        title = 'Toggle Nomon Island',
        subtitle = TOGGLE_SHORTCUT_DEFAULT_SUBTITLE,
    } = {}) {
        const externalBindings = readExternalKeybindings();

        const row = new Adw.ActionRow({
            title,
            subtitle,
            activatable: true,
        });

        const conflictIcon = new Gtk.Image({
            icon_name: 'dialog-warning-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['warning'],
            visible: false,
        });

        const shortcutLabel = new Gtk.Label({
            label: 'Disabled',
            valign: Gtk.Align.CENTER,
            css_classes: ['dimmed'],
        });

        const editBtn = new Gtk.Button({
            label: 'Set',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Capture a new keyboard shortcut',
        });

        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Reset shortcut to default',
        });

        const clearBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            tooltip_text: 'Disable shortcut',
        });

        const readDefaultShortcuts = () => {
            try {
                const defaultVariant = settings.get_default_value(key);
                return defaultVariant ? defaultVariant.deep_unpack() : [];
            } catch {
                return [];
            }
        };

        const syncShortcutUi = () => {
            const shortcuts = settings.get_strv(key);
            const nonEmpty = shortcuts.filter(entry => typeof entry === 'string' && entry.trim().length > 0);
            const activeAccel = nonEmpty.find(validateShortcutAccelerator) ?? '';
            const displayLabel = activeAccel ? formatShortcutLabel(activeAccel) : '';
            const isActive = activeAccel.length > 0 && displayLabel.length > 0;
            if (isActive) {
                shortcutLabel.label = displayLabel;
                shortcutLabel.remove_css_class('dimmed');
                shortcutLabel.add_css_class('caption');
            } else {
                shortcutLabel.label = nonEmpty.length > 0 ? 'Invalid' : 'Disabled';
                shortcutLabel.remove_css_class('caption');
                shortcutLabel.add_css_class('dimmed');
            }
            clearBtn.sensitive = nonEmpty.length > 0;
            resetBtn.sensitive = !acceleratorsEqual(shortcuts, readDefaultShortcuts());

            const hasInvalidShortcut = nonEmpty.some(accel => !validateShortcutAccelerator(accel));
            const conflicts = findShortcutConflicts(
                [{key, label: title, accelerators: shortcuts}],
                externalBindings
            );
            const keyConflicts = conflicts.get(key) ?? [];
            const warnings = [];
            if (hasInvalidShortcut)
                warnings.push('Invalid shortcut format');
            if (keyConflicts.length > 0) {
                const summary = keyConflicts
                    .map(item => (item.type === 'system'
                        ? `${item.source} (${item.label})`
                        : item.label))
                    .join(', ');
                warnings.push(`Conflicts with ${summary}`);
            }

            if (warnings.length > 0) {
                const message = warnings.join(' · ');
                row.subtitle = GLib.markup_escape_text(message, -1);
                conflictIcon.tooltip_text = message;
                conflictIcon.visible = true;
            } else {
                row.subtitle = subtitle;
                conflictIcon.tooltip_text = '';
                conflictIcon.visible = false;
            }
        };

        const openCaptureDialog = () => {
            this._openShortcutCaptureDialog(window, settings, key, title);
        };

        row.add_suffix(conflictIcon);
        row.add_suffix(shortcutLabel);
        row.add_suffix(editBtn);
        row.add_suffix(resetBtn);
        row.add_suffix(clearBtn);
        row.set_activatable_widget(editBtn);

        editBtn.connect('clicked', openCaptureDialog);
        resetBtn.connect('clicked', () => {
            settings.reset(key);
        });
        clearBtn.connect('clicked', () => {
            settings.set_strv(key, []);
        });

        const changedId = settings.connect(`changed::${key}`, syncShortcutUi);
        signalIds.push(changedId);

        syncShortcutUi();
        group.add(row);
        return row;
    }

    _openShortcutCaptureDialog(parentWindow, settings, settingKey = TOGGLE_SHORTCUT_KEY, title = 'Set Shortcut') {
        const dialog = new Adw.Dialog({
            title: title ? `Set ${title}` : 'Set Shortcut',
            content_width: 380,
            content_height: 220,
            can_close: true,
        });

        const toolbarView = new Adw.ToolbarView();
        toolbarView.add_top_bar(new Adw.HeaderBar());

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            valign: Gtk.Align.CENTER,
            halign: Gtk.Align.CENTER,
        });

        const promptLabel = new Gtk.Label({
            label: 'Press a new shortcut combination',
            css_classes: ['title-3'],
        });
        const hintLabel = new Gtk.Label({
            label: 'Press Escape to cancel, or Backspace to disable.',
            css_classes: ['dimmed'],
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });
        const errorLabel = new Gtk.Label({
            label: '',
            css_classes: ['error'],
            visible: false,
            wrap: true,
            justify: Gtk.Justification.CENTER,
        });

        box.append(promptLabel);
        box.append(hintLabel);
        box.append(errorLabel);
        toolbarView.set_content(box);
        dialog.set_child(toolbarView);

        // Inhibit compositor system shortcuts on Wayland (e.g. Super+key)
        // while the capture dialog is open and restore deterministically on close.
        let inhibitedToplevel = null;
        const inhibitSystemShortcuts = () => {
            if (inhibitedToplevel)
                return;
            const root = dialog.get_root?.() ?? parentWindow;
            const toplevel = root?.get_surface?.() ?? null;
            if (toplevel && typeof toplevel.inhibit_system_shortcuts === 'function') {
                try {
                    toplevel.inhibit_system_shortcuts(null);
                    inhibitedToplevel = toplevel;
                } catch {
                    // Wayland system shortcut inhibition unavailable
                }
            }
        };
        const restoreSystemShortcuts = () => {
            if (!inhibitedToplevel)
                return;
            const toplevel = inhibitedToplevel;
            inhibitedToplevel = null;
            if (typeof toplevel.restore_system_shortcuts === 'function') {
                try {
                    toplevel.restore_system_shortcuts();
                } catch {
                    // Toplevel surface already destroyed
                }
            }
        };

        dialog.connect('map', inhibitSystemShortcuts);
        dialog.connect('closed', restoreSystemShortcuts);
        dialog.connect('destroy', restoreSystemShortcuts);

        const keyController = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        keyController.connect('key-pressed', (_controller, keyval, _keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mods === 0) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (keyval === Gdk.KEY_BackSpace && mods === 0) {
                settings.set_strv(settingKey, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (MODIFIER_KEYVALS.has(keyval))
                return Gdk.EVENT_STOP;

            const nonShiftMask =
                Gdk.ModifierType.CONTROL_MASK |
                Gdk.ModifierType.ALT_MASK |
                Gdk.ModifierType.SUPER_MASK |
                Gdk.ModifierType.META_MASK |
                Gdk.ModifierType.HYPER_MASK;

            const hasPrimaryModifier = (mods & nonShiftMask) !== 0;
            if ((!hasPrimaryModifier && !isFunctionKey(keyval)) || !Gtk.accelerator_valid(keyval, mods)) {
                errorLabel.label = 'Include Ctrl, Alt, or Super with a key, or press a function key.';
                errorLabel.visible = true;
                return Gdk.EVENT_STOP;
            }

            const accelerator = Gtk.accelerator_name(keyval, mods);
            if (!accelerator)
                return Gdk.EVENT_STOP;

            settings.set_strv(settingKey, [accelerator]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(keyController);
        dialog.present(parentWindow);
        inhibitSystemShortcuts();
    }

    _addPillLayoutRow(group, window, settings, signalIds) {
        const formatSummary = () => {
            const raw = settings.get_strv(PILL_ITEMS_KEY);
            const names = raw
                .map(id => getPillItemDefinition(id)?.label)
                .filter(Boolean);
            return names.length > 0 ? names.join(' · ') : 'Default layout';
        };

        const row = new Adw.ActionRow({
            title: 'Active pill items',
            subtitle: formatSummary(),
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset Pill Layout',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Restore default compact pill modules and order',
        });

        resetBtn.connect('clicked', () => {
            settings.reset(PILL_ITEMS_KEY);
            settings.reset(SHOW_WORKSPACE_KEY);
            settings.reset(SHOW_STATS_KEY);
            if (typeof window.add_toast === 'function')
                window.add_toast(new Adw.Toast({title: 'Compact pill layout reset to defaults'}));
        });

        const changedId = settings.connect(`changed::${PILL_ITEMS_KEY}`, () => {
            row.subtitle = formatSummary();
        });
        signalIds.push(changedId);

        row.add_suffix(resetBtn);
        group.add(row);
        return row;
    }

    _addPillItemsExpander(group, settings) {
        const expander = new Adw.ExpanderRow({
            title: 'Configure pill items',
            subtitle: 'Enable or disable individual compact pill modules and quick icons.',
            expanded: false,
        });
        group.add(expander);

        const activeSet = new Set(sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY)));
        const rows = new Map();

        for (const def of getAllPillItemDefinitions()) {
            const row = new Adw.SwitchRow({
                title: def.label,
                subtitle: def.description,
                active: activeSet.has(def.id),
            });
            expander.add_row(row);
            rows.set(def.id, {row, def});
        }

        return rows;
    }

    _bindPillToggleConstraints(settings, pillItemRows, signalIds) {
        let syncing = false;

        const syncFlagsFromItems = items => {
            const wantWorkspace = items.includes('workspace');
            if (settings.get_boolean(SHOW_WORKSPACE_KEY) !== wantWorkspace)
                settings.set_boolean(SHOW_WORKSPACE_KEY, wantWorkspace);

            const wantStats = items.includes('stats');
            if (settings.get_boolean(SHOW_STATS_KEY) !== wantStats)
                settings.set_boolean(SHOW_STATS_KEY, wantStats);
        };

        const refreshUi = () => {
            const items = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
            const prevSyncing = syncing;
            syncing = true;
            try {
                for (const [itemId, {row, def}] of pillItemRows.entries()) {
                    const active = items.includes(itemId);
                    if (row.active !== active)
                        row.active = active;

                    if (active) {
                        const removable = canRemovePillItem(items, itemId);
                        row.sensitive = removable.allowed;
                        row.subtitle = removable.allowed
                            ? def.description
                            : 'At least 1 compact pill item must remain active.';
                    } else {
                        const addable = canAddPillItem(items, itemId);
                        row.sensitive = addable.allowed;
                        row.subtitle = addable.allowed
                            ? def.description
                            : `Compact pill is full (${MAX_PILL_ITEMS} items max). Disable another item to enable.`;
                    }
                }
            } finally {
                syncing = prevSyncing;
            }
        };

        for (const [itemId, {row}] of pillItemRows.entries()) {
            row.connect('notify::active', () => {
                if (syncing)
                    return;

                syncing = true;
                try {
                    const currentItems = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
                    const insertIndex = itemId === 'workspace' ? 0 : -1;
                    const next = row.active
                        ? addPillItem(currentItems, itemId, insertIndex)
                        : removePillItem(currentItems, itemId);
                    if (next.changed && !arePillItemListsEqual(settings.get_strv(PILL_ITEMS_KEY), next.items))
                        settings.set_strv(PILL_ITEMS_KEY, next.items);
                    syncFlagsFromItems(next.items);
                } finally {
                    syncing = false;
                }
                refreshUi();
            });
        }

        const handleLegacyToggle = (itemId, key, insertIndex) => {
            if (syncing)
                return;

            syncing = true;
            try {
                const enabled = settings.get_boolean(key);
                const currentItems = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
                const next = applyLegacyToggleToPillItems(currentItems, itemId, enabled, insertIndex);
                if (next.changed && !arePillItemListsEqual(settings.get_strv(PILL_ITEMS_KEY), next.items))
                    settings.set_strv(PILL_ITEMS_KEY, next.items);
                syncFlagsFromItems(next.items);
            } finally {
                syncing = false;
            }
            refreshUi();
        };

        signalIds.push(settings.connect(`changed::${PILL_ITEMS_KEY}`, () => {
            if (!syncing) {
                syncing = true;
                try {
                    const items = sanitizePillItems(settings.get_strv(PILL_ITEMS_KEY));
                    syncFlagsFromItems(items);
                } finally {
                    syncing = false;
                }
            }
            refreshUi();
        }));

        signalIds.push(settings.connect(`changed::${SHOW_WORKSPACE_KEY}`, () => {
            handleLegacyToggle('workspace', SHOW_WORKSPACE_KEY, 0);
        }));

        signalIds.push(settings.connect(`changed::${SHOW_STATS_KEY}`, () => {
            handleLegacyToggle('stats', SHOW_STATS_KEY, -1);
        }));

        refreshUi();
    }

    _addExpandedSectionRows(group, settings, signalIds) {
        let syncing = false;
        const rows = new Map();
        const initialSet = new Set(sanitizeExpandedSections(settings.get_strv(EXPANDED_SECTIONS_KEY)));

        for (const def of getAllExpandedSectionDefinitions()) {
            const row = new Adw.SwitchRow({
                title: def.label,
                subtitle: def.description,
                active: initialSet.has(def.id),
            });
            group.add(row);
            rows.set(def.id, row);

            row.connect('notify::active', () => {
                if (syncing)
                    return;

                syncing = true;
                try {
                    const current = settings.get_strv(EXPANDED_SECTIONS_KEY);
                    const next = toggleExpandedSection(current, def.id, row.active);
                    if (next.changed)
                        settings.set_strv(EXPANDED_SECTIONS_KEY, next.sections);
                } finally {
                    syncing = false;
                }
            });
        }

        const changedId = settings.connect(`changed::${EXPANDED_SECTIONS_KEY}`, () => {
            if (syncing)
                return;

            syncing = true;
            try {
                const activeSet = new Set(sanitizeExpandedSections(settings.get_strv(EXPANDED_SECTIONS_KEY)));
                for (const [id, row] of rows.entries()) {
                    const want = activeSet.has(id);
                    if (row.active !== want)
                        row.active = want;
                }
            } finally {
                syncing = false;
            }
        });
        signalIds.push(changedId);
    }

    _addResetRow(group, window, settings) {
        const row = new Adw.ActionRow({
            title: 'Reset all settings',
            subtitle: 'Restore every Nomon Island preference and shortcut to its default value.',
        });

        const resetBtn = new Gtk.Button({
            label: 'Reset to Defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });

        resetBtn.connect('clicked', () => {
            const confirmDialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'This will restore all Nomon Island preferences and keybindings to their default values.',
            });
            confirmDialog.add_response('cancel', 'Cancel');
            confirmDialog.add_response('reset', 'Reset');
            confirmDialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            confirmDialog.set_default_response('cancel');
            confirmDialog.set_close_response('cancel');

            confirmDialog.connect('response', (_dialog, response) => {
                if (response !== 'reset')
                    return;

                for (const key of settings.settings_schema.list_keys())
                    settings.reset(key);

                if (typeof window.add_toast === 'function')
                    window.add_toast(new Adw.Toast({title: 'Settings reset to defaults'}));
            });

            confirmDialog.present(window);
        });

        row.add_suffix(resetBtn);
        group.add(row);
        return row;
    }
}
