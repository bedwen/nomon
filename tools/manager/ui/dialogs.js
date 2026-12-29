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
 * @param {Gtk.Window} parentWindow
 * @param {ReturnType<import('../logic/settingsBackupModel.js').planSettingsRestore>} plan
 * @param {object} [options]
 * @param {string} [options.fileName='']
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @returns {Promise<boolean>}
 */
export function confirmSettingsImportDialog(
    parentWindow,
    plan,
    {fileName = '', tracker = null} = {}
) {
    return new Promise(resolve => {
        const scope = tracker ? tracker.createScope() : new ResourceTracker();
        const canApply = (plan?.summary?.keysToUpdate ?? 0) > 0;
        const heading = fileName ? `Import "${fileName}"?` : 'Import Nomon Settings?';
        const body = formatRestorePreviewSummary(plan);
        const extraChild = buildImportPreviewList(plan);

        let settled = false;
        const finish = confirmed => {
            if (settled)
                return;
            settled = true;
            scope.dispose();
            resolve(Boolean(confirmed));
        };

        if (Adw.AlertDialog) {
            const dialog = new Adw.AlertDialog({
                heading,
                body,
                body_use_markup: false,
                extra_child: extraChild,
            });
            if (canApply) {
                dialog.add_response('cancel', 'Cancel');
                dialog.add_response('import', 'Import Settings');
                dialog.set_response_appearance('import', Adw.ResponseAppearance.SUGGESTED);
                dialog.set_default_response('import');
                dialog.set_close_response('cancel');
            } else {
                dialog.add_response('close', 'Close');
                dialog.set_default_response('close');
                dialog.set_close_response('close');
            }
            scope.connect(dialog, 'response', (_dlg, response) => {
                finish(canApply && response === 'import');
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
            extra_child: extraChild,
        });
        if (canApply) {
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('import', 'Import Settings');
            dialog.set_response_appearance('import', Adw.ResponseAppearance.SUGGESTED);
            dialog.set_default_response('import');
            dialog.set_close_response('cancel');
        } else {
            dialog.add_response('close', 'Close');
            dialog.set_default_response('close');
            dialog.set_close_response('close');
        }
        scope.connect(dialog, 'response', (_dlg, response) => {
            finish(canApply && response === 'import');
        });
        dialog.present();
    });
}
