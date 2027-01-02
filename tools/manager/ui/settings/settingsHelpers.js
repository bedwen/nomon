/**
 * tools/manager/ui/settings/settingsHelpers.js
 *
 * Shared GTK 4 / Libadwaita helpers for embedded per-extension settings pages
 * in Nomon Manager. Pure UI layer: zero ../services/ imports, zero raw
 * accelerator text entry fields, all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    createShortcutGroupController,
    createShortcutRow,
} from '../../../../shared/shortcutPrefs.js';
import {
    evaluateCapturedKey,
    normalizeAccelerator,
} from '../../logic/shortcutsModel.js';
import {setButtonAccessibleLabel} from '../uiHelpers.js';

export {createShortcutGroupController};

export function hasSchemaKey(settings, key) {
    if (!settings)
        return false;
    try {
        if (settings.settings_schema && typeof settings.settings_schema.has_key === 'function')
            return Boolean(settings.settings_schema.has_key(key));
    } catch {
        // Ignore schema inspection errors on minimal mocks
    }
    return true;
}

/**
 * Extracts canonical modifier names from a GDK modifier bitmask.
 *
 * @param {number} state
 * @returns {string[]}
 */
export function extractModifiersFromGdkState(state) {
    const defaultMask = typeof Gtk.accelerator_get_default_mod_mask === 'function'
        ? Gtk.accelerator_get_default_mod_mask()
        : (
            (Gdk.ModifierType?.SUPER_MASK ?? 0) |
            (Gdk.ModifierType?.CONTROL_MASK ?? 0) |
            (Gdk.ModifierType?.ALT_MASK ?? 0) |
            (Gdk.ModifierType?.SHIFT_MASK ?? 0) |
            (Gdk.ModifierType?.META_MASK ?? 0) |
            (Gdk.ModifierType?.HYPER_MASK ?? 0)
        );
    const masked = (Number(state) || 0) & defaultMask;
    const modifiers = [];

    if (Gdk.ModifierType?.SUPER_MASK && (masked & Gdk.ModifierType.SUPER_MASK))
        modifiers.push('Super');
    if (Gdk.ModifierType?.CONTROL_MASK && (masked & Gdk.ModifierType.CONTROL_MASK))
        modifiers.push('Control');
    if (Gdk.ModifierType?.ALT_MASK && (masked & Gdk.ModifierType.ALT_MASK))
        modifiers.push('Alt');
    if (Gdk.ModifierType?.SHIFT_MASK && (masked & Gdk.ModifierType.SHIFT_MASK))
        modifiers.push('Shift');
    if (Gdk.ModifierType?.META_MASK && (masked & Gdk.ModifierType.META_MASK))
        modifiers.push('Meta');
    if (Gdk.ModifierType?.HYPER_MASK && (masked & Gdk.ModifierType.HYPER_MASK))
        modifiers.push('Hyper');

    return modifiers;
}

export function safeGetBoolean(settings, key, fallback = false) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_boolean !== 'function')
        return Boolean(fallback);
    try {
        return Boolean(settings.get_boolean(key));
    } catch {
        return Boolean(fallback);
    }
}

export function safeGetInt(settings, key, fallback = 0) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_int !== 'function')
        return Number(fallback);
    try {
        return Number(settings.get_int(key));
    } catch {
        return Number(fallback);
    }
}

export function safeGetDouble(settings, key, fallback = 0) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_double !== 'function')
        return Number(fallback);
    try {
        return Number(settings.get_double(key));
    } catch {
        return Number(fallback);
    }
}

export function safeGetString(settings, key, fallback = '') {
    if (!hasSchemaKey(settings, key) || typeof settings.get_string !== 'function')
        return String(fallback);
    try {
        return String(settings.get_string(key) ?? fallback);
    } catch {
        return String(fallback);
    }
}

export function safeGetStrv(settings, key, fallback = []) {
    if (!hasSchemaKey(settings, key) || typeof settings.get_strv !== 'function')
        return Array.isArray(fallback) ? [...fallback] : [];
    try {
        const value = settings.get_strv(key);
        return Array.isArray(value) ? [...value] : [];
    } catch {
        return Array.isArray(fallback) ? [...fallback] : [];
    }
}

export function safeSetStrv(settings, key, value) {
    if (!hasSchemaKey(settings, key) || typeof settings.set_strv !== 'function')
        return;
    try {
        settings.set_strv(key, value);
    } catch {
        // Read-only or invalid GSettings key
    }
}

export function parseHexToGdkRgba(hex) {
    if (typeof Gdk?.RGBA !== 'function')
        return null;
    try {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(hex))
            return rgba;
    } catch {
        // Ignore invalid hex or headless stub
    }
    return null;
}

export function gdkRgbaToHex(rgba) {
    if (!rgba)
        return null;
    const toByte = v => Math.min(255, Math.max(0, Math.round(v * 255))).toString(16).padStart(2, '0');
    return `#${toByte(rgba.red)}${toByte(rgba.green)}${toByte(rgba.blue)}`;
}

export function makeStringList(labels) {
    return typeof Gtk.StringList?.new === 'function' ? Gtk.StringList.new(labels) : null;
}

export function indexOfOption(options, id) {
    const idx = options.findIndex(opt => opt.id === id);
    return idx >= 0 ? idx : 0;
}

/**
 * Binds an `Adw.SwitchRow` bidirectionally to a boolean GSettings key.
 */
export function bindSwitchRow(tracker, row, settings, key, {onChanged = null} = {}) {
    let syncing = false;
    const syncFromSettings = () => {
        syncing = true;
        try {
            const val = safeGetBoolean(settings, key, false);
            if (row.active !== val)
                row.active = val;
        } finally {
            syncing = false;
        }
        onChanged?.(row.active);
    };

    syncFromSettings();

    tracker.connect(row, 'notify::active', () => {
        if (syncing || !hasSchemaKey(settings, key) || typeof settings.set_boolean !== 'function')
            return;
        const val = Boolean(row.active);
        try {
            settings.set_boolean(key, val);
        } catch {
            // Read-only or invalid key
        }
        onChanged?.(val);
    });

    if (typeof settings?.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }
}

/**
 * Binds an `Adw.SpinRow` bidirectionally to an integer or double GSettings key.
 */
export function bindSpinRow(
    tracker,
    row,
    settings,
    key,
    {
        isDouble = false,
        toDisplay = value => value,
        fromDisplay = value => value,
        onChanged = null,
    } = {}
) {
    let syncing = false;
    const readRaw = () => (isDouble ? safeGetDouble(settings, key, 0) : safeGetInt(settings, key, 0));
    const writeRaw = raw => {
        if (!hasSchemaKey(settings, key))
            return;
        try {
            if (isDouble && typeof settings.set_double === 'function')
                settings.set_double(key, Number(raw));
            else if (!isDouble && typeof settings.set_int === 'function')
                settings.set_int(key, Math.round(Number(raw)));
        } catch {
            // Read-only or out-of-range key
        }
    };

    const syncFromSettings = () => {
        syncing = true;
        try {
            const displayVal = Number(toDisplay(readRaw()));
            if (Number.isFinite(displayVal) && typeof row.set_value === 'function')
                row.set_value(displayVal);
            else if (Number.isFinite(displayVal))
                row.value = displayVal;
        } finally {
            syncing = false;
        }
        onChanged?.(readRaw());
    };

    syncFromSettings();

    tracker.connect(row, 'notify::value', () => {
        if (syncing)
            return;
        const displayVal = typeof row.get_value === 'function' ? row.get_value() : row.value;
        const raw = fromDisplay(Number(displayVal));
        if (!Number.isFinite(raw))
            return;
        writeRaw(raw);
        onChanged?.(raw);
    });

    if (typeof settings?.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }
}

/**
 * Creates an `Adw.SwitchRow` with `use_markup: false` and binds it
 * bidirectionally to a boolean GSettings key.
 */
export function createBoundSwitchRow({
    tracker,
    settings,
    key,
    title,
    subtitle = '',
    onChanged = null,
}) {
    const row = new Adw.SwitchRow({
        use_markup: false,
    });
    row.title = title;
    row.subtitle = subtitle;
    bindSwitchRow(tracker, row, settings, key, {onChanged});
    return row;
}

/**
 * Creates an integer `Adw.SpinRow` with `use_markup: false` and binds it
 * bidirectionally to an integer GSettings key.
 */
export function createIntSpinRow({
    tracker,
    settings,
    key,
    title,
    subtitle = '',
    lower,
    upper,
    step = 1,
    pageIncrement = step,
    defaultValue = lower,
    digits = 0,
    onChanged = null,
}) {
    const row = new Adw.SpinRow({
        use_markup: false,
        digits,
        adjustment: new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: pageIncrement,
            value: safeGetInt(settings, key, defaultValue),
        }),
    });
    row.title = title;
    row.subtitle = subtitle;
    bindSpinRow(tracker, row, settings, key, {isDouble: false, onChanged});
    return row;
}

/**
 * Binds an `Adw.ComboRow` bidirectionally to a string GSettings key.
 *
 * @param {import('../../../../shared/lifecycle.js').ResourceTracker} tracker
 * @param {Adw.ComboRow} row
 * @param {object} settings
 * @param {string} key
 * @param {Array<{id: string, label: string}>} options
 * @param {{onChanged?: (id: string) => void}} [opts]
 */
export function bindComboRow(tracker, row, settings, key, options, {onChanged = null} = {}) {
    if (typeof Gtk.StringList?.new === 'function' && typeof row.set_model === 'function')
        row.set_model(Gtk.StringList.new(options.map(opt => opt.label)));

    let syncing = false;
    const syncFromSettings = () => {
        syncing = true;
        const currentId = safeGetString(settings, key, options[0]?.id ?? '');
        const idx = options.findIndex(opt => opt.id === currentId);
        const safeIdx = idx >= 0 ? idx : 0;
        try {
            if (typeof row.set_selected === 'function')
                row.set_selected(safeIdx);
            else
                row.selected = safeIdx;
        } finally {
            syncing = false;
        }
        onChanged?.(options[safeIdx]?.id ?? currentId);
    };

    syncFromSettings();

    tracker.connect(row, 'notify::selected', () => {
        if (syncing || !hasSchemaKey(settings, key) || typeof settings.set_string !== 'function')
            return;
        const idx = typeof row.get_selected === 'function' ? row.get_selected() : row.selected;
        const chosen = options[idx];
        if (!chosen)
            return;
        try {
            settings.set_string(key, chosen.id);
        } catch {
            // Read-only or invalid choice
        }
        onChanged?.(chosen.id);
    });

    if (typeof settings?.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }
}

/**
 * Binds a plain-text `Adw.EntryRow` (never for keyboard shortcuts) to a string key.
 */
export function bindEntryRow(tracker, row, settings, key, {validate = null, onChanged = null} = {}) {
    let syncing = false;
    const syncFromSettings = () => {
        syncing = true;
        const current = safeGetString(settings, key, '');
        try {
            if (typeof row.set_text === 'function')
                row.set_text(current);
            else
                row.text = current;
        } finally {
            syncing = false;
        }
        onChanged?.(current);
    };

    syncFromSettings();

    const commit = () => {
        if (syncing || !hasSchemaKey(settings, key) || typeof settings.set_string !== 'function')
            return;
        const value = typeof row.get_text === 'function' ? row.get_text() : String(row.text ?? '');
        if (typeof validate === 'function' && !validate(value)) {
            row.add_css_class?.('error');
            return;
        }
        row.remove_css_class?.('error');
        try {
            settings.set_string(key, value);
        } catch {
            // Read-only or invalid value
        }
        onChanged?.(value);
    };

    tracker.connect(row, 'apply', commit);
    tracker.connect(row, 'changed', () => {
        if (!syncing && typeof validate === 'function') {
            const value = typeof row.get_text === 'function' ? row.get_text() : String(row.text ?? '');
            if (validate(value))
                row.remove_css_class?.('error');
        }
    });

    if (typeof settings?.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }
}

/**
 * Creates a color picker `Adw.ActionRow` bound to a hex color string GSettings key.
 */
export function createColorActionRow({
    tracker,
    title,
    subtitle = '',
    settings,
    key,
    defaultHex = '#78aeed',
}) {
    const row = new Adw.ActionRow({
        title,
        subtitle,
        use_markup: false,
    });

    const suffixBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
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
            const rgba = parseHexToGdkRgba(safeGetString(settings, key, defaultHex));
            if (rgba)
                colorBtn.set_rgba(rgba);
            suffixBox.append(colorBtn);
        } catch {
            colorBtn = null;
        }
    }

    const hexLabel = new Gtk.Label({
        label: safeGetString(settings, key, defaultHex),
        valign: Gtk.Align.CENTER,
        css_classes: ['dimmed', 'caption'],
    });
    if (!colorBtn)
        suffixBox.append(hexLabel);

    const resetBtn = new Gtk.Button({
        icon_name: 'edit-undo-symbolic',
        valign: Gtk.Align.CENTER,
        tooltip_text: `Reset ${title} to default`,
        css_classes: ['flat'],
    });
    setButtonAccessibleLabel(resetBtn, `Reset ${title}`, `Reset ${title} to ${defaultHex}`);
    suffixBox.append(resetBtn);

    let syncing = false;
    const syncFromSettings = () => {
        const current = safeGetString(settings, key, defaultHex) || defaultHex;
        syncing = true;
        try {
            hexLabel.label = current;
            if (colorBtn) {
                const rgba = parseHexToGdkRgba(current);
                if (rgba)
                    colorBtn.set_rgba(rgba);
            }
        } finally {
            syncing = false;
        }
    };

    if (colorBtn) {
        tracker.connect(colorBtn, 'notify::rgba', () => {
            if (syncing || !hasSchemaKey(settings, key) || typeof settings.set_string !== 'function')
                return;
            const hex = gdkRgbaToHex(colorBtn.get_rgba());
            if (!hex)
                return;
            hexLabel.label = hex;
            try {
                settings.set_string(key, hex);
            } catch {
                // Read-only key
            }
        });
    }

    tracker.connect(resetBtn, 'clicked', () => {
        if (!hasSchemaKey(settings, key))
            return;
        try {
            if (typeof settings.reset === 'function')
                settings.reset(key);
            else if (typeof settings.set_string === 'function')
                settings.set_string(key, defaultHex);
        } catch {
            // Read-only key
        }
        syncFromSettings();
    });

    if (typeof settings?.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (!tracker.disposed)
                syncFromSettings();
        });
    }

    row.add_suffix(suffixBox);
    return row;
}

function formatBindingsDisplay(bindings) {
    if (!Array.isArray(bindings) || bindings.length === 0)
        return 'Unassigned';
    const labels = bindings
        .map(raw => normalizeAccelerator(raw)?.display || String(raw || '').trim())
        .filter(Boolean);
    return labels.length > 0 ? labels.join(', ') : 'Unassigned';
}

/**
 * Attaches a CAPTURE-phase `Gtk.EventControllerKey` to `target` using
 * `evaluateCapturedKey` for inline shortcut recording.
 *
 * @param {object} options
 * @param {Gtk.Widget} options.target
 * @param {() => void} [options.onCancel]
 * @param {() => void} [options.onClear]
 * @param {(accelerator: string) => void} [options.onCapture]
 * @returns {() => void}
 */
export function attachShortcutKeyCapture({
    target,
    onCancel = null,
    onClear = null,
    onCapture = null,
}) {
    if (!target || typeof Gtk.EventControllerKey !== 'function')
        return () => {};

    const controller = new Gtk.EventControllerKey();
    if (Gtk.PropagationPhase?.CAPTURE !== undefined && typeof controller.set_propagation_phase === 'function')
        controller.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);

    const signalId = controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
        const keyName = typeof Gdk.keyval_name === 'function' ? Gdk.keyval_name(keyval) : '';
        const modifiers = extractModifiersFromGdkState(state);
        const result = evaluateCapturedKey({keyName, modifiers});

        if (result.status === 'ignore')
            return true;
        if (result.status === 'cancel') {
            onCancel?.();
            return true;
        }
        if (result.status === 'clear') {
            onClear?.();
            return true;
        }
        if (result.status === 'captured' && result.accelerator) {
            onCapture?.(result.accelerator);
            return true;
        }
        return true;
    });

    target.add_controller?.(controller);
    return () => {
        try {
            if (signalId)
                controller.disconnect(signalId);
        } catch {
            // Already disconnected
        }
        try {
            target.remove_controller?.(controller);
        } catch {
            // Target already destroyed
        }
    };
}

/**
 * Creates a visual keyboard shortcut `Adw.ActionRow` backed by
 * `shared/shortcutPrefs.js` (`createShortcutRow` + `createShortcutGroupController`)
 * with interactive Set capture, Reset, Clear, and live sibling + GNOME/Nomon
 * conflict detection. Never renders a raw text entry.
 */
export function createShortcutRecorderRow({
    tracker,
    title,
    subtitle = '',
    settings,
    key,
    defaultBinding = null,
    excludeSchemaId = null,
    excludeKey = null,
    groupEntries = null,
    onGroupChange = null,
    onShortcutChanged = null,
}) {
    const row = new Adw.ActionRow({
        use_markup: false,
    });

    let controller = null;
    const resolvedSchemaId = excludeSchemaId
        ?? settings?.schema_id
        ?? settings?.settings_schema?.get_id?.()
        ?? null;

    const entry = createShortcutRow({
        row,
        settings,
        key,
        title,
        subtitle,
        tracker,
        defaultBinding,
        onChanged: nextBindings => {
            if (Array.isArray(groupEntries))
                onGroupChange?.();
            else
                controller?.refreshConflicts();
            onShortcutChanged?.(nextBindings);
        },
    });

    if (Array.isArray(groupEntries)) {
        groupEntries.push(entry);
    } else {
        controller = createShortcutGroupController({
            entries: [entry],
            excludeSchemaId: resolvedSchemaId,
            excludeKey,
        });
    }

    return entry.row;
}

export {formatBindingsDisplay};

/**
 * Disables nested vertical/horizontal scrollbars inside an `Adw.PreferencesPage`
 * when embedded inside an outer scrollable container such as Nomon Manager.
 *
 * @param {Adw.PreferencesPage} prefPage
 */
export function disableNestedPreferencesScroll(prefPage) {
    const innerScroll = prefPage?.get_first_child?.();
    if (innerScroll && typeof innerScroll.set_policy === 'function') {
        innerScroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.NEVER);
        innerScroll.set_propagate_natural_height?.(true);
    }
}

/**
 * Creates a tabbed settings container with an `Adw.ViewSwitcher` and
 * `Adw.ViewStack`, adding one `Adw.PreferencesPage` per tab with nested
 * scrolling disabled so the outer Manager scroll view remains the sole scroller.
 *
 * @param {Array<{name: string, title: string, iconName: string}>} tabs
 * @returns {{container: Gtk.Box, viewStack: Adw.ViewStack, pages: Record<string, Adw.PreferencesPage>}}
 */
export function createTabbedSettingsContainer(tabs) {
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

    const pages = {};
    for (const tab of tabs) {
        const prefPage = new Adw.PreferencesPage({
            title: tab.title,
            icon_name: tab.iconName,
        });
        disableNestedPreferencesScroll(prefPage);
        viewStack.add_titled_with_icon(
            prefPage,
            tab.name,
            tab.title,
            tab.iconName
        );
        pages[tab.name] = prefPage;
    }

    return {container, viewStack, pages};
}

/**
 * Fallback status page shown when an extension's GSettings schema is not
 * currently installed or readable.
 */
export function createUnavailableSettingsPage(displayName, reason = null, translator = null) {
    const translate = typeof translator === 'function'
        ? translator
        : (typeof translator?.t === 'function' ? translator.t : (s => s));
    return new Adw.StatusPage({
        icon_name: 'preferences-system-symbolic',
        title: translate('{name} Settings Unavailable').replace('{name}', displayName),
        description: reason || translate('Install this extension to edit its settings directly in Nomon Manager.'),
    });
}
