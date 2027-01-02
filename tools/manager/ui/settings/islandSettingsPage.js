/**
 * tools/manager/ui/settings/islandSettingsPage.js
 *
 * Embedded GTK 4 / Libadwaita settings page for Nomon Island in Nomon Manager.
 * Pure UI layer: all signals tracked via ResourceTracker, no direct service
 * imports or synchronous I/O.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    DEFAULT_PILL_ITEMS,
    MAX_PILL_ITEMS,
    addPillItem,
    formatPillItemsSummary,
    removePillItem,
    sanitizePillItems,
} from '../../logic/pillCustomizationModel.js';
import {setButtonAccessibleLabel} from '../uiHelpers.js';
import {
    bindComboRow,
    bindSpinRow,
    createBoundSwitchRow,
    createColorActionRow,
    createIntSpinRow,
    createShortcutRecorderRow,
    createTabbedSettingsContainer,
    createUnavailableSettingsPage,
    hasSchemaKey,
    safeGetBoolean,
    safeGetDouble,
    safeGetString,
    safeGetStrv,
} from './settingsHelpers.js';

const RESTING_MODE_OPTIONS = [
    {id: 'floating', label: 'Floating', topHugging: false, microPill: false},
    {id: 'top-hugging', label: 'Top-Hugging', topHugging: true, microPill: false},
    {id: 'micro-capsule', label: 'Micro-Capsule', topHugging: false, microPill: true},
];

const WORKSPACE_INDICATOR_STYLE_OPTIONS = [
    {id: 'dots', label: 'Dots'},
    {id: 'numbers', label: 'Numbers'},
];

const DEFAULT_EXPANDED_SECTIONS = [
    'workspaces',
    'volume',
    'brightness',
    'inset',
];

const EXPANDED_SECTION_OPTIONS = [
    {
        id: 'workspaces',
        title: 'Workspaces',
        subtitle: 'Quick workspace switcher pills in the expanded island.',
    },
    {
        id: 'quick-actions',
        title: 'Quick Actions',
        subtitle: 'Do Not Disturb, Night Light, Screenshot, and Screen Lock shortcuts.',
    },
    {
        id: 'volume',
        title: 'Volume',
        subtitle: 'Inline audio volume slider and mute button.',
    },
    {
        id: 'brightness',
        title: 'Brightness',
        subtitle: 'Inline screen brightness slider when supported by the display.',
    },
    {
        id: 'inset',
        title: 'Window Inset Controls',
        subtitle: 'Show Window Inset and Auto-Tile controls when available.',
    },
    {
        id: 'focus',
        title: 'Focus Timer',
        subtitle: 'Keep the Focus timer bar visible even when idle.',
    },
    {
        id: 'salah',
        title: 'Prayer Times',
        subtitle: 'Show daily prayer times and Hijri calendar when available.',
    },
];

function resolveRestingModeIndex(settings) {
    if (safeGetBoolean(settings, 'micro-pill-mode', false))
        return 2;
    if (safeGetBoolean(settings, 'top-hugging-mode', false))
        return 1;
    return 0;
}

function animationValueToDisplay(value) {
    const numeric = Number.isFinite(value) ? value : 1.0;
    return +(1 / Math.max(0.5, Math.min(2.0, numeric))).toFixed(1);
}

function animationDisplayToValue(speed) {
    const numeric = Number.isFinite(speed) ? speed : 1.0;
    return +(1 / Math.max(0.5, Math.min(2.0, numeric))).toFixed(2);
}

function syncPillItemForToggle(settings, itemId, key, enabled, insertIndex) {
    if (!hasSchemaKey(settings, 'pill-items') || typeof settings.set_strv !== 'function')
        return;

    const currentItems = sanitizePillItems(safeGetStrv(settings, 'pill-items', DEFAULT_PILL_ITEMS));
    if (enabled) {
        if (currentItems.includes(itemId))
            return;
        if (currentItems.length >= MAX_PILL_ITEMS) {
            if (typeof settings.set_boolean === 'function') {
                try {
                    settings.set_boolean(key, false);
                } catch {
                    // Read-only or invalid key
                }
            }
            return;
        }
        const nextItems = insertIndex === 0
            ? sanitizePillItems([itemId, ...currentItems])
            : addPillItem(currentItems, itemId).items;
        try {
            settings.set_strv('pill-items', nextItems);
        } catch {
            // Read-only or invalid key
        }
        return;
    }

    if (!currentItems.includes(itemId))
        return;

    const removed = removePillItem(currentItems, itemId);
    if (!removed.changed) {
        if (typeof settings.set_boolean === 'function') {
            try {
                settings.set_boolean(key, true);
            } catch {
                // Read-only or invalid key
            }
        }
        return;
    }

    try {
        settings.set_strv('pill-items', removed.items);
    } catch {
        // Read-only or invalid key
    }
}

/**
 * Builds the embedded settings page for Nomon Island (`org.gnome.shell.extensions.nomon-island`).
 *
 * @param {object} options
 * @param {object} options.extension
 * @param {object|null} options.settings
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks]
 * @returns {{widget: Gtk.Widget, title: string}}
 */
export function buildIslandSettingsPage({extension, settings, tracker, callbacks = {}, translator = null, t: tFn = null}) {
    const t = typeof translator?.t === 'function' ? translator.t : (typeof tFn === 'function' ? tFn : (s => s));
    const title = t('Nomon Island Settings');
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon Island', null, t),
            title,
        };
    }

    const {container, pages} = createTabbedSettingsContainer([
        {name: 'appearance', title: t('Appearance & Behavior'), iconName: 'preferences-desktop-appearance-symbolic'},
        {name: 'modules', title: t('Modules'), iconName: 'view-grid-symbolic'},
        {name: 'shortcuts', title: t('Shortcuts'), iconName: 'preferences-desktop-keyboard-shortcuts-symbolic'},
    ]);
    const {
        appearance: appearancePage,
        modules: modulesPage,
        shortcuts: shortcutsPage,
    } = pages;

    // 1. Appearance & Motion
    const appearanceGroup = new Adw.PreferencesGroup({
        title: t('Appearance &amp; Motion'),
        description: t('Customize resting layout, media glow color, shell menu palette, animation speed, and dimensions.'),
    });
    appearancePage.add(appearanceGroup);

    const restingModeRow = new Adw.ComboRow({
        title: t('Resting Mode'),
        subtitle: t('Choose how the compact pill rests along the top screen edge.'),
        use_markup: false,
    });
    if (typeof Gtk.StringList?.new === 'function' && typeof restingModeRow.set_model === 'function')
        restingModeRow.set_model(Gtk.StringList.new(RESTING_MODE_OPTIONS.map(opt => opt.label)));

    let syncingRestingMode = false;
    const syncRestingModeFromSettings = () => {
        if (syncingRestingMode)
            return;
        syncingRestingMode = true;
        try {
            const idx = resolveRestingModeIndex(settings);
            if (typeof restingModeRow.set_selected === 'function')
                restingModeRow.set_selected(idx);
            else
                restingModeRow.selected = idx;
        } finally {
            syncingRestingMode = false;
        }
    };
    syncRestingModeFromSettings();

    tracker.connect(restingModeRow, 'notify::selected', () => {
        if (syncingRestingMode || typeof settings.set_boolean !== 'function')
            return;
        const idx = typeof restingModeRow.get_selected === 'function'
            ? restingModeRow.get_selected()
            : restingModeRow.selected;
        const chosen = RESTING_MODE_OPTIONS[idx];
        if (!chosen)
            return;

        syncingRestingMode = true;
        try {
            if (safeGetBoolean(settings, 'top-hugging-mode', false) !== chosen.topHugging)
                settings.set_boolean('top-hugging-mode', chosen.topHugging);
            if (safeGetBoolean(settings, 'micro-pill-mode', false) !== chosen.microPill)
                settings.set_boolean('micro-pill-mode', chosen.microPill);
        } catch {
            // Read-only or invalid key
        } finally {
            syncingRestingMode = false;
        }
    });

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::top-hugging-mode', () => {
            if (!tracker.disposed)
                syncRestingModeFromSettings();
        });
        tracker.connect(settings, 'changed::micro-pill-mode', () => {
            if (!tracker.disposed)
                syncRestingModeFromSettings();
        });
    }
    appearanceGroup.add(restingModeRow);

    const mediaGlowRow = createColorActionRow({
        tracker,
        title: 'Media Glow Color',
        subtitle: 'Accent color used for the compact media badge and ambient glow.',
        settings,
        key: 'media-ambient-color',
        defaultHex: '#78aeed',
    });
    appearanceGroup.add(mediaGlowRow);

    appearanceGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'theme-shell-menus',
        title: 'Match Quick Settings & Calendar Colors',
        subtitle: 'Style Quick Settings and Calendar popups with the dark obsidian palette.',
    }));

    const animationSpeedRow = new Adw.SpinRow({
        title: 'Animation Speed',
        subtitle: 'Higher values play transitions faster (0.5x slower to 2.0x faster).',
        use_markup: false,
        digits: 1,
        adjustment: new Gtk.Adjustment({
            lower: 0.5,
            upper: 2.0,
            step_increment: 0.1,
            page_increment: 0.2,
            value: animationValueToDisplay(safeGetDouble(settings, 'animation-speed', 1.0)),
        }),
    });
    bindSpinRow(tracker, animationSpeedRow, settings, 'animation-speed', {
        isDouble: true,
        toDisplay: animationValueToDisplay,
        fromDisplay: animationDisplayToValue,
    });
    appearanceGroup.add(animationSpeedRow);

    const dimensionsExpander = new Adw.ExpanderRow({
        title: 'Dimensions',
        subtitle: 'Adjust top margin, compact pill bounds, and expanded card width.',
        use_markup: false,
        expanded: false,
    });
    appearanceGroup.add(dimensionsExpander);

    const topMarginRow = createIntSpinRow({
        tracker,
        settings,
        key: 'top-margin',
        title: 'Top Margin (px)',
        subtitle: 'Vertical distance from the top screen edge.',
        lower: 0,
        upper: 32,
        step: 1,
        pageIncrement: 4,
        defaultValue: 8,
    });
    dimensionsExpander.add_row(topMarginRow);

    const compactWidthRow = createIntSpinRow({
        tracker,
        settings,
        key: 'compact-width',
        title: 'Compact Width (px)',
        subtitle: 'Base width of the idle pill.',
        lower: 80,
        upper: 320,
        step: 4,
        pageIncrement: 16,
        defaultValue: 150,
    });
    dimensionsExpander.add_row(compactWidthRow);

    const compactHeightRow = createIntSpinRow({
        tracker,
        settings,
        key: 'compact-height',
        title: 'Compact Height (px)',
        subtitle: 'Height of the idle pill.',
        lower: 26,
        upper: 44,
        step: 1,
        pageIncrement: 4,
        defaultValue: 32,
    });
    dimensionsExpander.add_row(compactHeightRow);

    const expandedWidthRow = createIntSpinRow({
        tracker,
        settings,
        key: 'expanded-width',
        title: 'Expanded Width (px)',
        subtitle: 'Width of the expanded card.',
        lower: 300,
        upper: 540,
        step: 8,
        pageIncrement: 16,
        defaultValue: 384,
    });
    dimensionsExpander.add_row(expandedWidthRow);

    const syncTopHuggingSensitivity = () => {
        const topHugging = safeGetBoolean(settings, 'top-hugging-mode', false);
        topMarginRow.sensitive = !topHugging;
        compactHeightRow.sensitive = !topHugging;
    };
    syncTopHuggingSensitivity();
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::top-hugging-mode', () => {
            if (!tracker.disposed)
                syncTopHuggingSensitivity();
        });
    }

    // 2. Behavior & Panel
    const behaviorGroup = new Adw.PreferencesGroup({
        title: 'Behavior &amp; Panel',
        description: 'Control top panel replacement, fullscreen visibility, hover expansion, and notifications.',
    });
    appearancePage.add(behaviorGroup);

    const showPanelInOverviewRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'show-panel-in-overview',
        title: 'Show Panel in Overview',
        subtitle: 'Temporarily reveal the default top bar when Activities Overview is open.',
    });
    const hideTopPanelRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'hide-top-panel',
        title: 'Hide Top Panel',
        subtitle: 'Hide the default GNOME top bar while Nomon Island is enabled.',
        onChanged: active => {
            showPanelInOverviewRow.sensitive = Boolean(active);
        },
    });
    behaviorGroup.add(hideTopPanelRow);
    behaviorGroup.add(showPanelInOverviewRow);

    const fullscreenHoverRevealRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'fullscreen-hover-reveal',
        title: 'Reveal on Top-Edge Hover in Fullscreen',
        subtitle: 'Slide the compact pill down when moving the pointer to the top edge in fullscreen.',
    });
    const hideInFullscreenRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'hide-in-fullscreen',
        title: 'Hide in Fullscreen',
        subtitle: 'Automatically slide the island out of view when a fullscreen window is active.',
        onChanged: active => {
            fullscreenHoverRevealRow.sensitive = Boolean(active);
        },
    });
    behaviorGroup.add(hideInFullscreenRow);
    behaviorGroup.add(fullscreenHoverRevealRow);

    const expandOnHoverRow = createBoundSwitchRow({
        tracker,
        settings,
        key: 'expand-on-hover',
        title: 'Expand on Hover',
        subtitle: 'Smoothly expand the island when hovering over it with the pointer.',
    });
    behaviorGroup.add(expandOnHoverRow);

    const syncMicroPillSensitivity = () => {
        expandOnHoverRow.sensitive = !safeGetBoolean(settings, 'micro-pill-mode', false);
    };
    syncMicroPillSensitivity();
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::micro-pill-mode', () => {
            if (!tracker.disposed)
                syncMicroPillSensitivity();
        });
    }

    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'workspace-scroll-switch',
        title: 'Scroll to Switch Workspaces',
        subtitle: 'Scroll over the compact pill to switch between workspaces.',
    }));

    behaviorGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'show-notification-banners',
        title: 'Show Notification Banners',
        subtitle: 'Temporarily morph the island to preview incoming notifications.',
    }));

    // 3. Compact Pill & Expanded Sections
    const modulesGroup = new Adw.PreferencesGroup({
        title: 'Compact Pill &amp; Expanded Sections',
        description: 'Configure compact pill modules, expanded cards, workspace display, stats, and album art.',
    });
    modulesPage.add(modulesGroup);

    const pillLayoutRow = new Adw.ActionRow({
        title: 'Compact Pill Layout',
        subtitle: formatPillItemsSummary(safeGetStrv(settings, 'pill-items', [])),
        use_markup: false,
    });
    const customizePillBtn = new Gtk.Button({
        label: 'Customize…',
        valign: Gtk.Align.CENTER,
        css_classes: ['nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(
        customizePillBtn,
        'Customize Compact Pill Layout',
        'Reorder, add, or remove compact pill modules'
    );
    tracker.connect(customizePillBtn, 'clicked', () => {
        callbacks?.onOpenPillEditor?.(extension);
    });
    pillLayoutRow.add_suffix(customizePillBtn);
    pillLayoutRow.set_activatable_widget(customizePillBtn);
    modulesGroup.add(pillLayoutRow);

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::pill-items', () => {
            if (!tracker.disposed)
                pillLayoutRow.subtitle = formatPillItemsSummary(safeGetStrv(settings, 'pill-items', []));
        });
    }

    const expandedSectionsExpander = new Adw.ExpanderRow({
        title: 'Expanded Island Sections',
        subtitle: 'Choose which optional sections remain visible in the expanded view.',
        use_markup: false,
        expanded: false,
    });
    modulesGroup.add(expandedSectionsExpander);

    let syncingExpandedSections = false;
    const expandedSectionRows = new Map();

    const syncExpandedSectionsFromSettings = () => {
        if (syncingExpandedSections)
            return;
        syncingExpandedSections = true;
        try {
            const activeSet = new Set(safeGetStrv(settings, 'expanded-sections', DEFAULT_EXPANDED_SECTIONS));
            for (const {id} of EXPANDED_SECTION_OPTIONS) {
                const row = expandedSectionRows.get(id);
                const want = activeSet.has(id);
                if (row && row.active !== want)
                    row.active = want;
            }
        } finally {
            syncingExpandedSections = false;
        }
    };

    for (const def of EXPANDED_SECTION_OPTIONS) {
        const row = new Adw.SwitchRow({
            title: def.title,
            subtitle: def.subtitle,
            use_markup: false,
        });
        expandedSectionRows.set(def.id, row);
        expandedSectionsExpander.add_row(row);

        tracker.connect(row, 'notify::active', () => {
            if (syncingExpandedSections || typeof settings.set_strv !== 'function')
                return;
            syncingExpandedSections = true;
            try {
                const current = safeGetStrv(settings, 'expanded-sections', DEFAULT_EXPANDED_SECTIONS);
                const activeSet = new Set(current);
                if (row.active)
                    activeSet.add(def.id);
                else
                    activeSet.delete(def.id);
                const next = EXPANDED_SECTION_OPTIONS
                    .map(opt => opt.id)
                    .filter(sectionId => activeSet.has(sectionId));
                settings.set_strv('expanded-sections', next);
            } catch {
                // Read-only or invalid key
            } finally {
                syncingExpandedSections = false;
            }
        });
    }

    syncExpandedSectionsFromSettings();
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::expanded-sections', () => {
            if (!tracker.disposed)
                syncExpandedSectionsFromSettings();
        });
    }

    let pillToggleReady = false;
    let syncingPillToggle = false;
    const syncToggleToPillItems = (itemId, key, active, insertIndex) => {
        if (!pillToggleReady || syncingPillToggle)
            return;
        syncingPillToggle = true;
        try {
            syncPillItemForToggle(settings, itemId, key, Boolean(active), insertIndex);
        } finally {
            syncingPillToggle = false;
        }
    };

    modulesGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'show-workspace-indicator',
        title: 'Show Workspace Indicator',
        subtitle: 'Display the active workspace indicator inside the compact pill.',
        onChanged: active => {
            syncToggleToPillItems('workspace', 'show-workspace-indicator', active, 0);
        },
    }));

    const workspaceStyleRow = new Adw.ComboRow({
        title: 'Workspace Indicator Style',
        subtitle: 'Display workspaces as dots or numbered indicators.',
        use_markup: false,
    });
    bindComboRow(tracker, workspaceStyleRow, settings, 'workspace-indicator-style', WORKSPACE_INDICATOR_STYLE_OPTIONS);
    modulesGroup.add(workspaceStyleRow);

    modulesGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'show-system-stats',
        title: 'Show System Stats',
        subtitle: 'Display live CPU and memory usage inside the compact pill.',
        onChanged: active => {
            syncToggleToPillItems('stats', 'show-system-stats', active, -1);
        },
    }));
    pillToggleReady = true;

    modulesGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'stats-show-temperature',
        title: 'Show CPU Temperature',
        subtitle: 'Display CPU temperature next to system stats when a sensor is available.',
    }));

    modulesGroup.add(createIntSpinRow({
        tracker,
        settings,
        key: 'stats-update-interval',
        title: 'Stats Update Interval',
        subtitle: 'Seconds between system stats samples.',
        lower: 1,
        upper: 10,
        step: 1,
        pageIncrement: 1,
        defaultValue: 2,
    }));

    modulesGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'show-app-volume-mixer',
        title: 'Per-Application Audio Mixer',
        subtitle: 'Show a collapsible mixer button in the volume card when applications are playing audio.',
    }));

    modulesGroup.add(createBoundSwitchRow({
        tracker,
        settings,
        key: 'fetch-remote-art',
        title: 'Fetch Remote Album Art',
        subtitle: 'Allow fetching remote HTTPS album art over the network; local artwork always loads offline.',
    }));

    // 4. Shortcuts
    const shortcutsGroup = new Adw.PreferencesGroup({
        title: 'Shortcuts',
        description: 'Configure global keyboard shortcuts for Nomon Island.',
    });
    shortcutsPage.add(shortcutsGroup);

    shortcutsGroup.add(createShortcutRecorderRow({
        tracker,
        title: 'Toggle Nomon Island',
        subtitle: 'Reveal the compact pill in fullscreen or toggle the expanded island.',
        settings,
        key: 'toggle-island-shortcut',
        defaultBinding: '<Super><Alt>i',
        excludeSchemaId: 'org.gnome.shell.extensions.nomon-island',
        excludeKey: 'toggle-island-shortcut',
    }));

    shortcutsGroup.add(new Adw.ActionRow({
        title: 'Shelf Shortcut',
        subtitle: 'The Nomon Shelf toggle shortcut is managed under Nomon Shelf settings.',
        use_markup: false,
    }));

    return {
        widget: container,
        title,
    };
}
