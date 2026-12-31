/**
 * tools/manager/ui/settings/fileSettingsPage.js
 *
 * Embedded Nomon File settings page for Nomon Manager.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O,
 * all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    bindComboRow,
    bindEntryRow,
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createUnavailableSettingsPage,
} from './settingsHelpers.js';

const TRIGGER_MODIFIER_OPTIONS = [
    {id: 'super', label: 'Super'},
    {id: 'ctrl-shift', label: 'Ctrl + Shift'},
    {id: 'alt-shift', label: 'Alt + Shift'},
    {id: 'ctrl-alt', label: 'Ctrl + Alt'},
];

const IMAGE_PRESET_OPTIONS = [
    {id: 'web', label: 'Web Optimized'},
    {id: 'half', label: 'Half Resolution'},
    {id: '1920', label: '1920 px Max'},
];

const PDF_PRESET_OPTIONS = [
    {id: 'ebook', label: 'Balanced (eBook)'},
    {id: 'screen', label: 'Compact (Screen)'},
    {id: 'printer', label: 'High Quality (Print)'},
];

const VIDEO_PRESET_OPTIONS = [
    {id: '1080p', label: '1080p'},
    {id: '720p', label: '720p'},
    {id: 'small', label: 'Small File'},
];

const PAGE_TITLE = 'Nomon File Settings';

/**
 * Builds the embedded Libadwaita preferences page for `org.gnome.shell.extensions.nomon-file`.
 *
 * @param {object} options
 * @param {object|null|undefined} options.extension
 * @param {object|null|undefined} options.settings
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} options.tracker
 * @param {object} [options.callbacks]
 * @returns {{widget: Gtk.Widget, title: string}}
 */
export function buildFileSettingsPage({extension, settings, tracker, callbacks = {}} = {}) {
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon File'),
            title: PAGE_TITLE,
        };
    }

    const page = new Adw.PreferencesPage();

    // 1. Trigger & Shortcut
    const triggerGroup = new Adw.PreferencesGroup({
        title: 'Trigger &amp; Shortcut',
        description: 'Configure how the radial file action wheel opens.',
    });

    const shortcutRow = createShortcutRecorderRow({
        tracker,
        title: 'Toggle Nomon File',
        subtitle: 'Global keyboard shortcut to open or close the radial file action wheel.',
        settings,
        key: 'toggle-file-shortcut',
        defaultBinding: '<Super><Shift>f',
    });
    triggerGroup.add(shortcutRow);

    const triggerModifierRow = new Adw.ComboRow({
        title: 'Trigger Modifier',
        subtitle: 'Modifier held with right-click to open the radial menu at the cursor.',
        use_markup: false,
    });
    bindComboRow(tracker, triggerModifierRow, settings, 'trigger-modifier', TRIGGER_MODIFIER_OPTIONS);
    triggerGroup.add(triggerModifierRow);

    const dragDropCapsuleRow = new Adw.SwitchRow({
        title: 'Show Drag-and-Drop Capsule',
        subtitle: 'Display a drop-zone capsule near the cursor during file drag operations.',
        use_markup: false,
    });
    bindSwitchRow(tracker, dragDropCapsuleRow, settings, 'enable-drag-drop-capsule');
    triggerGroup.add(dragDropCapsuleRow);

    page.add(triggerGroup);

    // 2. Output & Presets
    const outputGroup = new Adw.PreferencesGroup({
        title: 'Output &amp; Presets',
        description: 'Non-destructive output naming and default compression presets.',
    });

    const outputSuffixRow = new Adw.EntryRow({
        title: 'Output Filename Suffix',
        show_apply_button: true,
        use_markup: false,
    });
    bindEntryRow(tracker, outputSuffixRow, settings, 'output-suffix', {
        validate: v => typeof v === 'string' && v.trim().length > 0 && !v.includes('/') && !v.includes('\0'),
    });
    outputGroup.add(outputSuffixRow);

    const directConversionRow = new Adw.SwitchRow({
        title: 'Prefer Clean Filename for Conversions',
        subtitle: 'Use the original filename with the new extension when no collision exists.',
        use_markup: false,
    });
    bindSwitchRow(tracker, directConversionRow, settings, 'prefer-direct-conversion-name');
    outputGroup.add(directConversionRow);

    const imagePresetRow = new Adw.ComboRow({
        title: 'Image Compress Preset',
        subtitle: 'Default quality and dimension preset for quick image compression.',
        use_markup: false,
    });
    bindComboRow(tracker, imagePresetRow, settings, 'image-resize-preset', IMAGE_PRESET_OPTIONS);
    outputGroup.add(imagePresetRow);

    const pdfPresetRow = new Adw.ComboRow({
        title: 'PDF Compress Preset',
        subtitle: 'Default quality preset used when compressing PDF documents.',
        use_markup: false,
    });
    bindComboRow(tracker, pdfPresetRow, settings, 'pdf-compress-preset', PDF_PRESET_OPTIONS);
    outputGroup.add(pdfPresetRow);

    const videoPresetRow = new Adw.ComboRow({
        title: 'Video Compress Preset',
        subtitle: 'Default preset used when compressing video files.',
        use_markup: false,
    });
    bindComboRow(tracker, videoPresetRow, settings, 'video-compress-preset', VIDEO_PRESET_OPTIONS);
    outputGroup.add(videoPresetRow);

    page.add(outputGroup);

    // 3. Limits & Updates
    const limitsGroup = new Adw.PreferencesGroup({
        title: 'Limits &amp; Updates',
        description: 'Safety limits for local CLI tools and offline security update notices.',
    });

    const timeoutRow = new Adw.SpinRow({
        title: 'Command Timeout (Seconds)',
        subtitle: 'Terminate local CLI operations that run longer than this limit.',
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 10,
            upper: 600,
            step_increment: 10,
            page_increment: 30,
            value: 120,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, timeoutRow, settings, 'command-timeout-seconds');
    limitsGroup.add(timeoutRow);

    const maxFileSizeRow = new Adw.SpinRow({
        title: 'Maximum File Size (MB)',
        subtitle: 'Safety cap preventing oversized files from exhausting memory or disk space.',
        digits: 0,
        adjustment: new Gtk.Adjustment({
            lower: 10,
            upper: 4096,
            step_increment: 64,
            page_increment: 256,
            value: 512,
        }),
        use_markup: false,
    });
    bindSpinRow(tracker, maxFileSizeRow, settings, 'max-file-size-mb');
    limitsGroup.add(maxFileSizeRow);

    const notifyUpdatesRow = new Adw.SwitchRow({
        title: 'Notify on CLI Tool Security Updates',
        subtitle: 'Check the local system package cache offline for CLI tool security updates.',
        use_markup: false,
    });
    bindSwitchRow(tracker, notifyUpdatesRow, settings, 'notify-tool-updates');
    limitsGroup.add(notifyUpdatesRow);

    page.add(limitsGroup);

    // 4. Files Integration
    const integrationGroup = new Adw.PreferencesGroup({
        title: 'Files Integration',
        description: 'Optional helper script to invoke Nomon File from the file manager context menu.',
    });

    const nautilusRow = new Adw.SwitchRow({
        title: 'Enable Files Context Menu Script',
        subtitle: 'Install the local Files script to send selected items over D-Bus.',
        use_markup: false,
    });
    let initialized = false;
    let lastNautilusEnabled = null;
    bindSwitchRow(tracker, nautilusRow, settings, 'nautilus-integration-enabled', {
        onChanged: enabled => {
            const next = Boolean(enabled);
            if (!initialized) {
                lastNautilusEnabled = next;
                return;
            }
            if (next === lastNautilusEnabled)
                return;
            lastNautilusEnabled = next;
            callbacks?.onSyncNautilusIntegration?.(next);
        },
    });
    initialized = true;
    integrationGroup.add(nautilusRow);

    page.add(integrationGroup);

    return {
        widget: page,
        title: PAGE_TITLE,
    };
}
