/**
 * tools/manager/ui/hubPages.js
 *
 * Modular embedded top-level hub pages for Nomon Manager:
 * - Appearance Hub (mode, desktop sync, surface preset, accent controls)
 * - Shortcuts Hub (conflict summary, manager/extension bindings, recorder trigger)
 * - Profiles & Backup Hub (starter profiles with live change previews, backup/restore, quick setup)
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    DEFAULT_THEME_CONFIG,
    SURFACE_PRESET_SPECS,
    THEME_ACCENT_MODES,
    THEME_MODES,
    THEME_SURFACE_PRESETS,
    normalizeThemeConfig,
} from '../../../shared/themeLogic.js';
import {
    EXTENSION_PRESETS,
    computePresetChangePlan,
} from '../logic/extensionModel.js';
import {ButtonLoadingController} from './buttonLoading.js';
import {escapePangoMarkup} from './shortcutsDialog.js';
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
    Object.freeze({id: THEME_ACCENT_MODES.GNOME, label: 'System Accent'}),
    Object.freeze({id: THEME_ACCENT_MODES.PRESET, label: 'Color Preset'}),
    Object.freeze({id: THEME_ACCENT_MODES.CUSTOM, label: 'Custom'}),
]);

function indexOfOption(options, id) {
    const idx = options.findIndex(opt => opt.id === id);
    return idx >= 0 ? idx : 0;
}

function makeStringList(labels) {
    return typeof Gtk.StringList?.new === 'function' ? Gtk.StringList.new(labels) : null;
}

/**
 * Creates the embedded Appearance top-level hub page.
 */
export function createAppearanceHubPage({tracker, callbacks = {}} = {}) {
    const page = new Adw.PreferencesPage({
        title: 'Appearance',
        icon_name: 'preferences-desktop-appearance-symbolic',
        css_classes: ['nomon-manager-hub-page'],
    });

    const themeGroup = new Adw.PreferencesGroup({
        title: escapePangoMarkup('Theme & Colors'),
        description: 'Customize how Nomon Manager and extensions look across your desktop.',
    });
    const syncRow = new Adw.SwitchRow({
        title: 'Sync with Desktop Theme',
        subtitle: 'Follow your system color scheme, surface tint, and accent color.',
    });
    const modeRow = new Adw.ComboRow({
        title: 'Color Mode',
        subtitle: 'Choose System, Dark, or Light mode.',
        model: makeStringList(MODE_OPTIONS.map(o => o.label)),
    });
    const surfaceRow = new Adw.ComboRow({
        title: 'Surface Palette',
        subtitle: 'Base surface tone for panels and windows.',
        model: makeStringList(SURFACE_OPTIONS.map(o => o.label)),
    });
    const accentRow = new Adw.ComboRow({
        title: 'Accent Mode',
        subtitle: 'Highlight tone for active controls and focus states.',
        model: makeStringList(ACCENT_MODE_OPTIONS.map(o => o.label)),
    });
    themeGroup.add(syncRow);
    themeGroup.add(modeRow);
    themeGroup.add(surfaceRow);
    themeGroup.add(accentRow);
    page.add(themeGroup);

    const advancedGroup = new Adw.PreferencesGroup({
        title: 'Fine-Tuning',
    });
    const openDialogRow = new Adw.ActionRow({
        title: 'Open Full Color Picker',
        subtitle: 'Edit custom hex values, swatches, and preview changes side-by-side.',
        use_markup: false,
    });
    const openDialogBtn = new Gtk.Button({
        label: 'Customize…',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    tracker.connect(openDialogBtn, 'clicked', () => callbacks?.onShowAppearance?.());
    openDialogRow.add_suffix(openDialogBtn);

    const resetRow = new Adw.ActionRow({
        title: 'Reset Appearance',
        subtitle: 'Restore the default Nomon obsidian palette.',
        use_markup: false,
    });
    const resetBtn = new Gtk.Button({
        label: 'Reset',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat', 'destructive-action'],
    });
    tracker.connect(resetBtn, 'clicked', () => callbacks?.onResetThemeConfig?.());
    resetRow.add_suffix(resetBtn);

    advancedGroup.add(openDialogRow);
    advancedGroup.add(resetRow);
    page.add(advancedGroup);

    let currentConfig = normalizeThemeConfig(DEFAULT_THEME_CONFIG);
    let syncing = false;

    const emitUpdate = patch => {
        if (syncing)
            return;
        const next = normalizeThemeConfig({...currentConfig, ...patch});
        currentConfig = next;
        callbacks?.onUpdateThemeConfig?.(next);
    };

    tracker.connect(syncRow, 'notify::active', () => emitUpdate({syncGnomeTheme: Boolean(syncRow.active)}));
    tracker.connect(modeRow, 'notify::selected', () => {
        const opt = MODE_OPTIONS[modeRow.selected];
        if (opt)
            emitUpdate({mode: opt.id});
    });
    tracker.connect(surfaceRow, 'notify::selected', () => {
        const opt = SURFACE_OPTIONS[surfaceRow.selected];
        if (opt)
            emitUpdate({surfacePreset: opt.id});
    });
    tracker.connect(accentRow, 'notify::selected', () => {
        const opt = ACCENT_MODE_OPTIONS[accentRow.selected];
        if (opt)
            emitUpdate({accentMode: opt.id});
    });

    const update = (config = DEFAULT_THEME_CONFIG) => {
        currentConfig = normalizeThemeConfig(config);
        syncing = true;
        try {
            syncRow.active = Boolean(currentConfig.syncGnomeTheme);
            modeRow.selected = indexOfOption(MODE_OPTIONS, currentConfig.mode);
            surfaceRow.selected = indexOfOption(SURFACE_OPTIONS, currentConfig.surfacePreset);
            accentRow.selected = indexOfOption(ACCENT_MODE_OPTIONS, currentConfig.accentMode);
            const manualSensitive = !currentConfig.syncGnomeTheme;
            modeRow.sensitive = manualSensitive;
            surfaceRow.sensitive = manualSensitive;
            accentRow.sensitive = manualSensitive;
        } finally {
            syncing = false;
        }
    };

    update(DEFAULT_THEME_CONFIG);
    return {widget: page, update};
}

/**
 * Creates the embedded Shortcuts top-level hub page.
 */
export function createShortcutsHubPage({tracker, callbacks = {}} = {}) {
    const page = new Adw.PreferencesPage({
        title: 'Shortcuts',
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        css_classes: ['nomon-manager-hub-page'],
    });

    const summaryGroup = new Adw.PreferencesGroup({
        title: 'Keyboard Shortcuts Overview',
        description: 'Inspect shortcuts across Nomon Manager and installed extensions, detect conflicts, and record new keybindings visually.',
    });
    const refreshLoader = new ButtonLoadingController({
        isDisposed: () => Boolean(tracker?.disposed),
    });
    const refreshBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat', 'circular'],
    });
    setButtonAccessibleLabel(
        refreshBtn,
        'Refresh shortcuts',
        'Reload keyboard shortcuts from installed extensions'
    );
    tracker.connect(refreshBtn, 'clicked', () => {
        if (typeof callbacks?.onRefreshShortcuts !== 'function')
            return;
        refreshLoader.withLoading(refreshBtn, async () => {
            await callbacks.onRefreshShortcuts();
        }).catch(err => {
            console.error('[Nomon Manager] Shortcuts hub refresh failed:', err);
        });
    });
    summaryGroup.set_header_suffix(refreshBtn);

    const summaryRow = new Adw.ActionRow({
        title: 'Shortcut Summary',
        subtitle: 'Open this tab after extensions load to scan for keybindings.',
        use_markup: false,
    });
    const recorderBtn = new Gtk.Button({
        label: 'Edit Shortcuts…',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    setButtonAccessibleLabel(recorderBtn, 'Edit Shortcuts', 'Open interactive shortcut recorder dialog');
    tracker.connect(recorderBtn, 'clicked', () => callbacks?.onShowShortcuts?.());
    summaryRow.add_suffix(recorderBtn);
    summaryGroup.add(summaryRow);
    page.add(summaryGroup);

    const groupsContainer = [];

    const clearDynamicGroups = () => {
        for (const grp of groupsContainer) {
            try {
                page.remove(grp);
            } catch {
                // Ignore if already removed
            }
        }
        groupsContainer.length = 0;
    };

    const update = (overview = null) => {
        clearDynamicGroups();
        if (!overview) {
            summaryRow.subtitle = 'Click "Edit Shortcuts…" to inspect and record shortcuts across installed extensions.';
            return;
        }

        const total = overview.totalShortcuts ?? 0;
        const conflicts = overview.conflictCount ?? 0;
        summaryRow.subtitle = conflicts > 0
            ? `${total} shortcuts found · ${conflicts} conflict${conflicts === 1 ? '' : 's'} detected.`
            : `${total} shortcuts found · No conflicts detected.`;

        const groups = Array.isArray(overview.groups) ? overview.groups : [];
        for (const groupSpec of groups) {
            const group = new Adw.PreferencesGroup({
                title: escapePangoMarkup(groupSpec.title || 'Shortcuts'),
            });
            const items = Array.isArray(groupSpec.items)
                ? groupSpec.items
                : (Array.isArray(groupSpec.shortcuts) ? groupSpec.shortcuts : []);
            for (const item of items) {
                const display = Array.isArray(item.normalizedBindings) && item.normalizedBindings.length > 0
                    ? item.normalizedBindings.map(b => b.display).join(', ')
                    : 'Unassigned';
                const row = new Adw.ActionRow({
                    title: item.label || item.key || 'Shortcut',
                    subtitle: item.hasConflict ? 'Conflict detected with another shortcut.' : '',
                    use_markup: false,
                });
                const pill = new Gtk.Label({
                    label: display,
                    valign: Gtk.Align.CENTER,
                    css_classes: item.hasConflict
                        ? ['nomon-manager-keycap', 'nomon-manager-keycap-conflict']
                        : ['nomon-manager-keycap'],
                });
                row.add_suffix(pill);
                group.add(row);
            }
            page.add(group);
            groupsContainer.push(group);
        }
    };

    update(null);
    return {widget: page, update};
}

/**
 * Formats a concise one-line preview of changes for a starter profile preset.
 */
function formatPresetPreviewSubtitle(preset, plan) {
    const parts = [preset.description];
    if (!plan)
        return parts.join(' ');

    const changes = [];
    if (plan.toEnable.length > 0)
        changes.push(`enable ${plan.toEnable.length}`);
    if (plan.toDisable.length > 0)
        changes.push(`disable ${plan.toDisable.length}`);
    if (plan.missingToInstall.length > 0)
        changes.push(`${plan.missingToInstall.length} not installed`);

    if (changes.length === 0)
        parts.push('Currently matches your active extensions.');
    else
        parts.push(`Changes: ${changes.join(', ')}.`);
    return parts.join(' ');
}

/**
 * Creates the embedded Profiles & Backup top-level hub page.
 */
export function createProfilesBackupHubPage({tracker, callbacks = {}} = {}) {
    const page = new Adw.PreferencesPage({
        title: 'Profiles & Backup',
        icon_name: 'document-save-symbolic',
        css_classes: ['nomon-manager-hub-page'],
    });

    const profilesGroup = new Adw.PreferencesGroup({
        title: 'Extension Profiles',
        description: 'Switch between curated sets of extensions. You will always be asked to confirm before active extensions are disabled.',
    });
    const presetEntries = new Map();
    for (const preset of EXTENSION_PRESETS) {
        const row = new Adw.ActionRow({
            title: preset.label,
            subtitle: preset.description,
            use_markup: false,
        });
        const applyBtn = new Gtk.Button({
            label: 'Apply',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        setButtonAccessibleLabel(applyBtn, `Apply ${preset.label} profile`, preset.description);
        tracker.connect(applyBtn, 'clicked', () => callbacks?.onApplyPreset?.(preset.id));
        row.add_suffix(applyBtn);
        profilesGroup.add(row);
        presetEntries.set(preset.id, {preset, row, applyBtn});
    }
    page.add(profilesGroup);

    const backupGroup = new Adw.PreferencesGroup({
        title: escapePangoMarkup('Settings Backup & Restore'),
        description: 'Export or restore extension settings, appearance theme configuration, and active extension states offline as JSON.',
    });
    const exportRow = new Adw.ActionRow({
        title: 'Export Backup…',
        subtitle: 'Save settings, theme config, and enabled extensions to a local JSON file.',
        use_markup: false,
    });
    const exportBtn = new Gtk.Button({
        label: 'Export…',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    tracker.connect(exportBtn, 'clicked', () => callbacks?.onExportSettings?.());
    exportRow.add_suffix(exportBtn);

    const importRow = new Adw.ActionRow({
        title: 'Import Backup…',
        subtitle: 'Preview and restore settings, theme config, and extension states from JSON.',
        use_markup: false,
    });
    const importBtn = new Gtk.Button({
        label: 'Import…',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    tracker.connect(importBtn, 'clicked', () => callbacks?.onImportSettings?.());
    importRow.add_suffix(importBtn);

    backupGroup.add(exportRow);
    backupGroup.add(importRow);
    page.add(backupGroup);

    const setupGroup = new Adw.PreferencesGroup({
        title: escapePangoMarkup('Setup & Diagnostics'),
    });
    const onboardingRow = new Adw.ActionRow({
        title: 'First-Run Quick Setup',
        subtitle: 'Re-open the 3-step guided setup wizard anytime.',
        use_markup: false,
    });
    const onboardingBtn = new Gtk.Button({
        label: 'Open Guide',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    tracker.connect(onboardingBtn, 'clicked', () => callbacks?.onOpenOnboarding?.());
    onboardingRow.add_suffix(onboardingBtn);

    const diagnosticsRow = new Adw.ActionRow({
        title: 'System Diagnostics',
        subtitle: 'Copy a redacted report of system and extension status to the clipboard.',
        use_markup: false,
    });
    const diagnosticsBtn = new Gtk.Button({
        label: 'Copy Report',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    tracker.connect(diagnosticsBtn, 'clicked', () => callbacks?.onCopySystemDiagnostics?.());
    diagnosticsRow.add_suffix(diagnosticsBtn);

    setupGroup.add(onboardingRow);
    setupGroup.add(diagnosticsRow);
    page.add(setupGroup);

    const update = (extensions = []) => {
        for (const [id, entry] of presetEntries.entries()) {
            const plan = computePresetChangePlan(id, extensions);
            entry.row.subtitle = formatPresetPreviewSubtitle(entry.preset, plan);
            entry.applyBtn.label = plan && !plan.hasChanges ? 'Active' : 'Apply';
            entry.applyBtn.sensitive = Boolean(plan && (plan.toEnable.length > 0 || plan.toDisable.length > 0));
        }
    };

    update([]);
    return {widget: page, update};
}
