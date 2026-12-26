/**
 * tools/manager/ui/dialogs.js
 *
 * Toast notifications and modal dialog helpers (uninstall confirmation and
 * quality-check failure output viewer) for Nomon Manager.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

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
 * Presents a scrollable monospace log viewer dialog for extension journal output.
 *
 * @param {Gtk.Window} parentWindow
 * @param {string} title
 * @param {string} output
 */
export function showLogsDialog(parentWindow, title, output) {
    const text = (typeof output === 'string' && output.trim())
        ? output.trim()
        : 'No recent GNOME Shell log entries found for this extension.';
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

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(new Adw.HeaderBar());
    toolbarView.set_content(scrolled);

    if (Adw.Dialog) {
        const dialog = new Adw.Dialog({
            title: title || 'Extension Logs',
            content_width: 680,
            content_height: 440,
            can_close: true,
            child: toolbarView,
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
        content: toolbarView,
    });
    dialog.present();
}
