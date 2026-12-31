/**
 * tools/manager/ui/dialogs.js
 *
 * Toast notifications and modal dialog helpers (uninstall confirmation and
 * quality-check failure output viewer) for Nomon Manager.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {redactHomePaths} from '../logic/diagnosticsLogic.js';
import {formatRestorePreviewSummary} from '../logic/settingsBackupModel.js';
import {setButtonAccessibleLabel} from './uiHelpers.js';

/**
 * Copies plain text to the default GDK display clipboard safely.
 *
 * @param {string} text
 * @returns {boolean} True when text was handed to the clipboard.
 */
export function copyTextToClipboard(text) {
    if (typeof text !== 'string')
        return false;

    try {
        const display = Gdk.Display.get_default();
        const clipboard = display?.get_clipboard?.();
        if (!clipboard || typeof clipboard.set !== 'function')
            return false;
        clipboard.set(text);
        return true;
    } catch {
        return false;
    }
}

/**
 * Displays a Pango-safe plain-text toast in the given Adw.ToastOverlay.
 *
 * @param {Adw.ToastOverlay|null|undefined} toastOverlay
 * @param {string} message
 * @param {object} [options]
 * @param {number} [options.timeout=3]
 * @param {boolean} [options.disposed=false]
 */
export function showToast(toastOverlay, message, {timeout = 3, disposed = false} = {}) {
    if (!toastOverlay || disposed)
        return;
    toastOverlay.add_toast(new Adw.Toast({title: message, timeout, use_markup: false}));
}

/**
 * Presents a destructive confirmation dialog before uninstalling an extension.
 * Supports both Adw.AlertDialog (Libadwaita 1.5+) and Adw.MessageDialog fallback.
 *
 * @param {Gtk.Window} parentWindow
 * @param {string} displayName
 * @param {string} uuid
 * @param {object} [options]
 * @param {boolean} [options.inRepo=true]
 * @returns {Promise<boolean>}
 */
export function confirmUninstallDialog(parentWindow, displayName, uuid, {inRepo = true} = {}) {
    return new Promise(resolve => {
        const heading = `Uninstall "${displayName}"?`;
        const body = inRepo
            ? `This will remove ${uuid} from your local GNOME Shell extensions directory. ` +
              'Source files in this repository will not be deleted.'
            : `This will remove ${uuid} from your local GNOME Shell extensions directory. ` +
              'This extension is not in the current repository and cannot be reinstalled from here.';

        if (Adw.AlertDialog) {
            const dialog = new Adw.AlertDialog({heading, body});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('uninstall', 'Uninstall');
            dialog.set_response_appearance('uninstall', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_dlg, response) => {
                resolve(response === 'uninstall');
            });
            dialog.present(parentWindow);
            return;
        }

        const dialog = new Adw.MessageDialog({
            transient_for: parentWindow,
            modal: true,
            heading,
            body,
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('uninstall', 'Uninstall');
        dialog.set_response_appearance('uninstall', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_default_response('cancel');
        dialog.set_close_response('cancel');
        dialog.connect('response', (_dlg, response) => {
            resolve(response === 'uninstall');
        });
        dialog.present();
    });
}

/**
 * Presents a destructive confirmation dialog before resetting an extension's
 * local GSettings schema keys back to their defaults.
 * Supports both Adw.AlertDialog (Libadwaita 1.5+) and Adw.MessageDialog fallback,
 * cleaning up all signals via ResourceTracker.
 *
 * @param {Gtk.Window} parentWindow
 * @param {string} displayName
 * @param {string} uuid
 * @param {object} [options]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @returns {Promise<boolean>}
 */
export function confirmResetExtensionSettingsDialog(parentWindow, displayName, uuid, {tracker = null} = {}) {
    return new Promise(resolve => {
        const scope = tracker ? tracker.createScope() : new ResourceTracker();
        const heading = `Reset "${displayName}" Settings?`;
        const body =
            `This will restore all local settings for ${uuid} back to their default values. ` +
            'Custom preferences and shortcuts for this extension will be cleared.';

        let settled = false;
        const finish = confirmed => {
            if (settled)
                return;
            settled = true;
            scope.dispose();
            resolve(Boolean(confirmed));
        };
        scope.addCleanup(() => {
            if (!settled) {
                settled = true;
                resolve(false);
            }
        });

        if (Adw.AlertDialog) {
            const dialog = new Adw.AlertDialog({
                heading,
                body,
                body_use_markup: false,
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            scope.connect(dialog, 'response', (_dlg, response) => {
                finish(response === 'reset');
            });
            dialog.present(parentWindow);
            return;
        }

        const dialog = new Adw.MessageDialog({
            transient_for: parentWindow,
            modal: true,
            heading,
            body,
            body_use_markup: false,
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('reset', 'Reset');
        dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_default_response('cancel');
        dialog.set_close_response('cancel');
        scope.connect(dialog, 'response', (_dlg, response) => {
            finish(response === 'reset');
        });
        dialog.present();
    });
}

/**
 * Presents a scrollable monospace output dialog when `scripts/check.sh` fails.
 *
 * @param {Gtk.Window} parentWindow
 * @param {string} output
 */
export function showCheckFailureDialog(parentWindow, output) {
    const text = output.trim() || 'Quality checks exited with a non-zero status.';
    const buffer = new Gtk.TextBuffer();
    buffer.set_text(text, -1);

    const textView = new Gtk.TextView({
        buffer,
        editable: false,
        cursor_visible: false,
        monospace: true,
        wrap_mode: Gtk.WrapMode.WORD_CHAR,
        top_margin: 8,
        bottom_margin: 8,
        left_margin: 8,
        right_margin: 8,
    });

    const scrolled = new Gtk.ScrolledWindow({
        min_content_width: 560,
        min_content_height: 260,
        hexpand: true,
        vexpand: true,
        has_frame: true,
        child: textView,
    });

    if (Adw.AlertDialog) {
        const dialog = new Adw.AlertDialog({
            heading: 'Quality Checks Failed',
            body: 'Review the output from scripts/check.sh below:',
            extra_child: scrolled,
        });
        dialog.add_response('close', 'Close');
        dialog.set_default_response('close');
        dialog.set_close_response('close');
        dialog.present(parentWindow);
        return;
    }

    const dialog = new Adw.MessageDialog({
        transient_for: parentWindow,
        modal: true,
        heading: 'Quality Checks Failed',
        body: 'Review the output from scripts/check.sh below:',
        extra_child: scrolled,
    });
    dialog.add_response('close', 'Close');
    dialog.set_default_response('close');
    dialog.set_close_response('close');
    dialog.present();
}

/**
 * Presents a scrollable monospace log viewer dialog for extension journal output,
 * with one-click Copy and optional Copy with System Info actions in the header bar.
 *
 * @param {Gtk.Window} parentWindow
 * @param {string} title
 * @param {string} output
 * @param {object} [options]
 * @param {((logText: string) => Promise<string|null>|string|null)|null} [options.onCopyWithSystemInfo=null]
 * @param {string|null} [options.homeDir=null]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 */
export function showLogsDialog(parentWindow, title, output, options = {}) {
    const {
        onCopyWithSystemInfo = null,
        homeDir = null,
        tracker = null,
    } = options ?? {};

    const scope = tracker ? tracker.createScope() : new ResourceTracker();
    const text = (typeof output === 'string' && output.trim())
        ? output.trim()
        : 'No recent GNOME Shell log entries found for this extension.';
    const safeCopyText = redactHomePaths(text, homeDir);
    const buffer = new Gtk.TextBuffer();
    buffer.set_text(text, -1);

    const textView = new Gtk.TextView({
        buffer,
        editable: false,
        cursor_visible: false,
        monospace: true,
        wrap_mode: Gtk.WrapMode.WORD_CHAR,
        top_margin: 10,
        bottom_margin: 10,
        left_margin: 10,
        right_margin: 10,
    });

    const scrolled = new Gtk.ScrolledWindow({
        hscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        hexpand: true,
        vexpand: true,
        child: textView,
    });

    const headerBar = new Adw.HeaderBar();
    const toastOverlay = new Adw.ToastOverlay();

    let copyResetTimerId = 0;
    const copyBtn = new Gtk.Button({
        label: 'Copy',
        tooltip_text: 'Copy logs to clipboard',
        css_classes: ['nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(copyBtn, 'Copy Logs', 'Copy logs to clipboard');
    scope.connect(copyBtn, 'clicked', () => {
        const copied = copyTextToClipboard(safeCopyText);
        if (copied) {
            showToast(toastOverlay, 'Logs copied to clipboard', {
                timeout: 2,
                disposed: scope.disposed,
            });
            copyBtn.set_label('Copied');
            if (copyResetTimerId) {
                scope.removeSource(copyResetTimerId);
                copyResetTimerId = 0;
            }
            copyResetTimerId = scope.timeout(1500, () => {
                copyResetTimerId = 0;
                if (!scope.disposed)
                    copyBtn.set_label('Copy');
                return false;
            });
        } else {
            showToast(toastOverlay, 'Clipboard is unavailable', {
                timeout: 3,
                disposed: scope.disposed,
            });
        }
    });
    headerBar.pack_end(copyBtn);

    if (typeof onCopyWithSystemInfo === 'function') {
        const copySystemBtn = new Gtk.Button({
            label: 'Copy with System Info',
            tooltip_text: 'Copy logs together with an OPSEC-safe system diagnostics report',
            css_classes: ['nomon-manager-action-btn'],
        });
        setButtonAccessibleLabel(
            copySystemBtn,
            'Copy with System Info',
            'Copy logs together with system diagnostics'
        );
        let copyBusy = false;
        scope.connect(copySystemBtn, 'clicked', () => {
            if (copyBusy || scope.disposed)
                return;
            copyBusy = true;
            copySystemBtn.sensitive = false;
            Promise.resolve()
                .then(() => onCopyWithSystemInfo(text))
                .then(report => {
                    if (scope.disposed)
                        return;
                    if (typeof report !== 'string' || !report.trim()) {
                        showToast(toastOverlay, 'Failed to build diagnostics report', {
                            timeout: 3,
                            disposed: scope.disposed,
                        });
                        return;
                    }
                    const copied = copyTextToClipboard(report);
                    showToast(
                        toastOverlay,
                        copied ? 'Diagnostics report copied to clipboard' : 'Clipboard is unavailable',
                        {timeout: 3, disposed: scope.disposed}
                    );
                })
                .catch(err => {
                    if (scope.disposed)
                        return;
                    const message = err?.message || String(err);
                    showToast(toastOverlay, `Failed to copy diagnostics: ${message}`, {
                        timeout: 4,
                        disposed: scope.disposed,
                    });
                })
                .finally(() => {
                    copyBusy = false;
                    if (!scope.disposed)
                        copySystemBtn.sensitive = true;
                });
        });
        headerBar.pack_end(copySystemBtn);
    }

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(headerBar);
    toolbarView.set_content(scrolled);
    toastOverlay.set_child(toolbarView);

    if (Adw.Dialog) {
        const dialog = new Adw.Dialog({
            title: title || 'Extension Logs',
            content_width: 680,
            content_height: 440,
            can_close: true,
            child: toastOverlay,
        });
        scope.connect(dialog, 'closed', () => {
            scope.dispose();
        });
        dialog.present(parentWindow);
        return;
    }

    const dialog = new Adw.Window({
        transient_for: parentWindow,
        modal: true,
        title: title || 'Extension Logs',
        default_width: 680,
        default_height: 440,
        content: toastOverlay,
    });
    scope.connect(dialog, 'destroy', () => {
        scope.dispose();
    });
    dialog.present();
}

/**
 * Builds a Gio.ListStore containing a JSON Gtk.FileFilter for native Gtk.FileDialog.
 *
 * @returns {{filters: Gio.ListStore|null, defaultFilter: Gtk.FileFilter|null}}
 */
function createJsonFileFilters() {
    if (typeof Gtk.FileFilter !== 'function' || typeof Gio.ListStore !== 'function')
        return {filters: null, defaultFilter: null};

    const jsonFilter = new Gtk.FileFilter();
    jsonFilter.set_name('JSON Files (*.json)');
    jsonFilter.add_pattern('*.json');
    if (typeof jsonFilter.add_mime_type === 'function')
        jsonFilter.add_mime_type('application/json');

    const filters = Gio.ListStore.new(Gtk.FileFilter.$gtype);
    filters.append(jsonFilter);
    return {filters, defaultFilter: jsonFilter};
}

/**
 * Returns true if a Gtk.FileDialog error represents user dismissal or cancellation.
 *
 * @param {any} err
 * @returns {boolean}
 */
function isFileDialogCancelled(err) {
    if (!err)
        return false;
    if (err.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
        return true;
    if (Gtk.DialogError && err.matches?.(Gtk.DialogError, Gtk.DialogError.CANCELLED))
        return true;
    return false;
}

/**
 * Opens a native Gtk.FileDialog save picker for exporting settings as JSON.
 * Resolves to the chosen file path string, or `null` if the user cancels.
 *
 * @param {Gtk.Window} parentWindow
 * @param {object} [options]
 * @param {string} [options.suggestedName='nomon-settings-backup.json']
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @returns {Promise<string|null>}
 */
export function pickExportSettingsFile(
    parentWindow,
    {suggestedName = 'nomon-settings-backup.json', cancellable = null} = {}
) {
    if (typeof Gtk.FileDialog !== 'function')
        return Promise.reject(new Error('Native Gtk.FileDialog is unavailable in this GTK version.'));

    const {filters, defaultFilter} = createJsonFileFilters();
    const fileDialog = new Gtk.FileDialog({
        title: 'Export Nomon Settings',
        initial_name: suggestedName,
        modal: true,
    });
    if (filters)
        fileDialog.set_filters(filters);
    if (defaultFilter)
        fileDialog.set_default_filter(defaultFilter);

    return new Promise((resolve, reject) => {
        fileDialog.save(parentWindow, cancellable, (dlg, res) => {
            try {
                const file = dlg.save_finish(res);
                resolve(file?.get_path?.() ?? null);
            } catch (err) {
                if (isFileDialogCancelled(err)) {
                    resolve(null);
                    return;
                }
                reject(err);
            }
        });
    });
}

/**
 * Opens a native Gtk.FileDialog open picker for importing settings from JSON.
 * Resolves to the chosen file path string, or `null` if the user cancels.
 *
 * @param {Gtk.Window} parentWindow
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @returns {Promise<string|null>}
 */
export function pickImportSettingsFile(parentWindow, {cancellable = null} = {}) {
    if (typeof Gtk.FileDialog !== 'function')
        return Promise.reject(new Error('Native Gtk.FileDialog is unavailable in this GTK version.'));

    const {filters, defaultFilter} = createJsonFileFilters();
    const fileDialog = new Gtk.FileDialog({
        title: 'Import Nomon Settings',
        modal: true,
    });
    if (filters)
        fileDialog.set_filters(filters);
    if (defaultFilter)
        fileDialog.set_default_filter(defaultFilter);

    return new Promise((resolve, reject) => {
        fileDialog.open(parentWindow, cancellable, (dlg, res) => {
            try {
                const file = dlg.open_finish(res);
                resolve(file?.get_path?.() ?? null);
            } catch (err) {
                if (isFileDialogCancelled(err)) {
                    resolve(null);
                    return;
                }
                reject(err);
            }
        });
    });
}

/**
 * Builds a plain-text warning and review section for detected `cmd:` custom commands,
 * with Pango markup strictly disabled (`use_markup: false`) and an explicit opt-in
 * switch (off by default).
 *
 * @param {Array<{uuid: string, key: string, location: string, command: string, rawValue: string}>} detectedCommands
 * @param {object} [options]
 * @param {boolean} [options.includeCustomCommands=false]
 * @param {((enabled: boolean) => void)|null} [options.onToggle=null]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.scope=null]
 * @returns {Gtk.Box|null}
 */
function buildDetectedCommandsSection(
    detectedCommands,
    {includeCustomCommands = false, onToggle = null, scope = null} = {}
) {
    if (!Array.isArray(detectedCommands) || detectedCommands.length === 0)
        return null;

    const section = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
    });

    const warningLabel = new Gtk.Label({
        label:
            'Custom shell commands (cmd:) were found in this backup and are excluded by default. ' +
            'Review each command below before enabling them:',
        use_markup: false,
        wrap: true,
        xalign: 0,
        css_classes: ['warning'],
    });
    section.append(warningLabel);

    const commandList = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
    });

    for (const entry of detectedCommands) {
        const displayCommand = typeof entry?.rawValue === 'string' && entry.rawValue
            ? entry.rawValue
            : `cmd:${entry?.command ?? ''}`;
        const locationText = [entry?.uuid, entry?.location || entry?.key]
            .filter(Boolean)
            .join(' · ');

        commandList.append(new Adw.ActionRow({
            title: displayCommand,
            subtitle: locationText,
            use_markup: false,
            title_lines: 0,
            subtitle_lines: 0,
        }));
    }

    section.append(new Gtk.ScrolledWindow({
        min_content_width: 380,
        max_content_height: 160,
        propagate_natural_height: true,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        child: commandList,
    }));

    const toggleList = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
    });

    let toggleRow;
    let toggleTarget;
    if (typeof Adw.SwitchRow === 'function') {
        toggleRow = new Adw.SwitchRow({
            title: 'Include custom commands',
            subtitle: 'Allow importing the detected cmd: actions listed above',
            use_markup: false,
            active: includeCustomCommands === true,
        });
        toggleTarget = toggleRow;
    } else {
        const toggleSwitch = new Gtk.Switch({
            active: includeCustomCommands === true,
            valign: Gtk.Align.CENTER,
        });
        toggleRow = new Adw.ActionRow({
            title: 'Include custom commands',
            subtitle: 'Allow importing the detected cmd: actions listed above',
            use_markup: false,
            activatable_widget: toggleSwitch,
        });
        toggleRow.add_suffix(toggleSwitch);
        toggleTarget = toggleSwitch;
    }

    if (typeof onToggle === 'function') {
        const handleToggle = () => onToggle(Boolean(toggleTarget.active));
        if (scope)
            scope.connect(toggleTarget, 'notify::active', handleToggle);
        else
            toggleTarget.connect('notify::active', handleToggle);
    }

    toggleList.append(toggleRow);
    section.append(toggleList);
    return section;
}

/**
 * Builds a plain-text scrollable breakdown widget for the settings import preview dialog.
 *
 * @param {ReturnType<import('../logic/settingsBackupModel.js').planSettingsRestore>} plan
 * @returns {Gtk.ScrolledWindow|null}
 */
function buildImportPreviewList(plan) {
    const applicable = Array.isArray(plan?.applicableExtensions) ? plan.applicableExtensions : [];
    const skipped = Array.isArray(plan?.skippedExtensions) ? plan.skippedExtensions : [];
    if (applicable.length === 0 && skipped.length === 0)
        return null;

    const listBox = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
    });

    for (const ext of applicable) {
        const parts = [];
        if (ext.changedCount > 0)
            parts.push(`${ext.changedCount} to update`);
        if (ext.unchangedCount > 0)
            parts.push(`${ext.unchangedCount} unchanged`);
        if (ext.skippedKeys?.length > 0)
            parts.push(`${ext.skippedKeys.length} skipped`);

        listBox.append(new Adw.ActionRow({
            title: ext.displayName || ext.uuid,
            subtitle: parts.join(' · ') || 'No changes',
            use_markup: false,
        }));
    }

    for (const skip of skipped) {
        listBox.append(new Adw.ActionRow({
            title: skip.uuid,
            subtitle: `Skipped: ${skip.reason}`,
            use_markup: false,
        }));
    }

    return new Gtk.ScrolledWindow({
        min_content_width: 380,
        max_content_height: 220,
        propagate_natural_height: true,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        child: listBox,
    });
}

/**
 * Presents a Pango-safe confirmation/preview dialog summarizing a validated settings
 * import plan before applying values to installed @nomon.local schemas.
 *
 * When custom shell commands (`cmd:`) are detected, they are listed as plain text
 * (`use_markup: false`) and excluded by default unless the user explicitly toggles
 * opt-in inclusion.
 *
 * @param {Gtk.Window} parentWindow
 * @param {ReturnType<import('../logic/settingsBackupModel.js').planSettingsRestore>} plan
 * @param {object} [options]
 * @param {string} [options.fileName='']
 * @param {((includeCustomCommands: boolean) => ReturnType<import('../logic/settingsBackupModel.js').planSettingsRestore>)|null} [options.replan=null]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @returns {Promise<{confirmed: boolean, includeCustomCommands: boolean, plan: ReturnType<import('../logic/settingsBackupModel.js').planSettingsRestore>}>}
 */
export function confirmSettingsImportDialog(
    parentWindow,
    plan,
    {fileName = '', replan = null, tracker = null} = {}
) {
    return new Promise(resolve => {
        const scope = tracker ? tracker.createScope() : new ResourceTracker();
        let currentPlan = plan;
        let includeCustomCommands = currentPlan?.includeCustomCommands === true;
        const detectedCommands = Array.isArray(currentPlan?.detectedCommands)
            ? currentPlan.detectedCommands
            : [];
        const hasDetectedCommands = detectedCommands.length > 0;
        let canApply =
            (currentPlan?.summary?.keysToUpdate ?? 0) > 0 ||
            Boolean(currentPlan?.themeUpdate?.changed) ||
            Boolean(currentPlan?.enabledExtensionsPlan?.changed);

        const heading = fileName ? `Import "${fileName}"?` : 'Import Nomon Settings?';
        const initialBody = formatRestorePreviewSummary(currentPlan);

        let dialog = null;
        let previewSlot = null;
        let previewWidget = buildImportPreviewList(currentPlan);

        const refreshPreviewList = nextPlan => {
            if (!previewSlot)
                return;
            if (previewWidget) {
                previewSlot.remove(previewWidget);
                previewWidget = null;
            }
            previewWidget = buildImportPreviewList(nextPlan);
            if (previewWidget)
                previewSlot.append(previewWidget);
        };

        const syncDialogState = () => {
            canApply =
                (currentPlan?.summary?.keysToUpdate ?? 0) > 0 ||
                Boolean(currentPlan?.themeUpdate?.changed) ||
                Boolean(currentPlan?.enabledExtensionsPlan?.changed);
            if (!dialog)
                return;
            dialog.body = formatRestorePreviewSummary(currentPlan);
            if (hasDetectedCommands && typeof dialog.set_response_enabled === 'function') {
                dialog.set_response_enabled('import', canApply);
                dialog.set_response_appearance(
                    'import',
                    includeCustomCommands
                        ? Adw.ResponseAppearance.DESTRUCTIVE
                        : Adw.ResponseAppearance.SUGGESTED
                );
                dialog.set_default_response(canApply && !includeCustomCommands ? 'import' : 'cancel');
            }
        };

        const handleToggleCustomCommands = enabled => {
            includeCustomCommands = Boolean(enabled);
            if (typeof replan === 'function') {
                const nextPlan = replan(includeCustomCommands);
                if (nextPlan)
                    currentPlan = nextPlan;
            }
            refreshPreviewList(currentPlan);
            syncDialogState();
        };

        let extraChild = previewWidget;
        if (hasDetectedCommands) {
            const container = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 12,
            });
            const commandsSection = buildDetectedCommandsSection(detectedCommands, {
                includeCustomCommands,
                onToggle: handleToggleCustomCommands,
                scope,
            });
            if (commandsSection)
                container.append(commandsSection);

            previewSlot = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 0,
            });
            if (previewWidget)
                previewSlot.append(previewWidget);
            container.append(previewSlot);
            extraChild = container;
        }

        let settled = false;
        const finish = confirmed => {
            if (settled)
                return;
            settled = true;
            scope.dispose();
            resolve({
                confirmed: Boolean(confirmed),
                includeCustomCommands,
                plan: currentPlan,
            });
        };

        const configureResponses = dlg => {
            if (canApply || hasDetectedCommands) {
                dlg.add_response('cancel', 'Cancel');
                dlg.add_response('import', 'Import Settings');
                dlg.set_response_appearance(
                    'import',
                    includeCustomCommands
                        ? Adw.ResponseAppearance.DESTRUCTIVE
                        : Adw.ResponseAppearance.SUGGESTED
                );
                if (typeof dlg.set_response_enabled === 'function')
                    dlg.set_response_enabled('import', canApply);
                dlg.set_default_response(canApply ? 'import' : 'cancel');
                dlg.set_close_response('cancel');
            } else {
                dlg.add_response('close', 'Close');
                dlg.set_default_response('close');
                dlg.set_close_response('close');
            }
        };

        if (Adw.AlertDialog) {
            dialog = new Adw.AlertDialog({
                heading,
                body: initialBody,
                body_use_markup: false,
                extra_child: extraChild,
            });
            configureResponses(dialog);
            scope.connect(dialog, 'response', (_dlg, response) => {
                finish(canApply && response === 'import');
            });
            dialog.present(parentWindow);
            return;
        }

        dialog = new Adw.MessageDialog({
            transient_for: parentWindow,
            modal: true,
            heading,
            body: initialBody,
            body_use_markup: false,
            extra_child: extraChild,
        });
        configureResponses(dialog);
        scope.connect(dialog, 'response', (_dlg, response) => {
            finish(canApply && response === 'import');
        });
        dialog.present();
    });
}

/**
 * Presents a confirmation dialog previewing what changes when applying a starter
 * extension profile preset (extensions to enable, disable, or still missing).
 *
 * @param {Gtk.Window} parentWindow
 * @param {ReturnType<import('../logic/extensionModel.js').computePresetChangePlan>} plan
 * @param {{tracker?: import('../../../shared/lifecycle.js').ResourceTracker|null}} [options={}]
 * @returns {Promise<boolean>}
 */
export function confirmPresetApplyDialog(parentWindow, plan, {tracker = null} = {}) {
    if (!plan)
        return Promise.resolve(false);

    return new Promise(resolve => {
        const scope = tracker ? tracker.createScope() : new ResourceTracker();
        const lines = [];
        if (plan.toEnable.length > 0)
            lines.push(`Enable (${plan.toEnable.length}): ${plan.toEnable.map(e => e.name).join(', ')}`);
        if (plan.toDisable.length > 0)
            lines.push(`Disable (${plan.toDisable.length}): ${plan.toDisable.map(e => e.name).join(', ')}`);
        if (plan.missingToInstall.length > 0)
            lines.push(`Not installed (${plan.missingToInstall.length}): ${plan.missingToInstall.map(e => e.name).join(', ')}`);
        if (lines.length === 0)
            lines.push('Your active extensions already match this profile.');

        const heading = `Apply "${plan.preset.label}" Profile?`;
        const body = `${plan.preset.description}\n\n${lines.join('\n')}`;

        let settled = false;
        const finish = confirmed => {
            if (settled)
                return;
            settled = true;
            scope.dispose();
            resolve(Boolean(confirmed));
        };

        const hasDisables = plan.toDisable.length > 0;
        if (Adw.AlertDialog) {
            const dialog = new Adw.AlertDialog({
                heading,
                body,
                body_use_markup: false,
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('apply', hasDisables ? 'Apply & Disable' : 'Apply Profile');
            dialog.set_response_appearance(
                'apply',
                hasDisables ? Adw.ResponseAppearance.DESTRUCTIVE : Adw.ResponseAppearance.SUGGESTED
            );
            dialog.set_default_response(hasDisables ? 'cancel' : 'apply');
            dialog.set_close_response('cancel');
            scope.connect(dialog, 'response', (_dlg, response) => finish(response === 'apply'));
            dialog.present(parentWindow);
            return;
        }

        const dialog = new Adw.MessageDialog({
            transient_for: parentWindow,
            modal: true,
            heading,
            body,
            body_use_markup: false,
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('apply', hasDisables ? 'Apply & Disable' : 'Apply Profile');
        dialog.set_response_appearance(
            'apply',
            hasDisables ? Adw.ResponseAppearance.DESTRUCTIVE : Adw.ResponseAppearance.SUGGESTED
        );
        dialog.set_default_response(hasDisables ? 'cancel' : 'apply');
        dialog.set_close_response('cancel');
        scope.connect(dialog, 'response', (_dlg, response) => finish(response === 'apply'));
        dialog.present();
    });
}
