/**
 * shared/shortcutPrefs.js
 *
 * Shared GTK 4 / Libadwaita interactive shortcut capture dialog, shortcut row
 * builder (Set, Reset, Clear), GNOME + sibling Nomon binding collector, and
 * multi-shortcut sibling conflict controller.
 *
 * Architectural & lifecycle invariants:
 * - Zero synchronous file/subprocess/D-Bus I/O.
 * - Uses `use_markup: false` on all dynamic labels and rows.
 * - Tracks all GTK signals through ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from './lifecycle.js';
import {
    acceleratorsEqual,
    findShortcutConflicts,
    formatAcceleratorLabel,
    formatShortcutConflictSummary,
    isValidAcceleratorString,
} from './shortcutConflictLogic.js';

export const SYSTEM_SHORTCUT_SCHEMAS = Object.freeze([
    Object.freeze({schemaId: 'org.gnome.desktop.wm.keybindings', source: 'GNOME Window Manager'}),
    Object.freeze({schemaId: 'org.gnome.shell.keybindings', source: 'GNOME Shell'}),
    Object.freeze({schemaId: 'org.gnome.settings-daemon.plugins.media-keys', source: 'GNOME Media Keys'}),
    Object.freeze({schemaId: 'org.gnome.mutter.keybindings', source: 'GNOME Mutter'}),
]);

export const NOMON_EXTENSION_SHORTCUT_SCHEMAS = Object.freeze([
    Object.freeze({
        uuid: 'island@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-island',
        source: 'Nomon Island',
        keys: ['toggle-island-shortcut', 'toggle-shelf-shortcut'],
    }),
    Object.freeze({
        uuid: 'inset@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-inset',
        source: 'Nomon Inset',
        keys: [
            'toggle-auto-tile',
            'toggle-floating',
            'toggle-floating-app',
            'rotate-split',
            'swap-left',
            'swap-right',
            'swap-up',
            'swap-down',
            'focus-left',
            'focus-right',
            'focus-up',
            'focus-down',
            'resize-grow-width',
            'resize-shrink-width',
            'resize-grow-height',
            'resize-shrink-height',
            'equalize-splits',
            'toggle-zoom',
            'promote-primary',
            'tile-fill',
            'tile-left',
            'tile-right',
            'tile-top',
            'tile-bottom',
            'tile-top-left',
            'tile-top-right',
            'tile-bottom-left',
            'tile-bottom-right',
            'tile-left-third',
            'tile-center-third',
            'tile-right-third',
            'tile-left-two-thirds',
            'tile-right-two-thirds',
            'cycle-workspace-profile',
            'apply-profile-1',
            'apply-profile-2',
            'apply-profile-3',
            'apply-profile-4',
        ],
    }),
    Object.freeze({
        uuid: 'clip@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-clip',
        source: 'Nomon Clip',
        keys: ['toggle-clip-shortcut'],
    }),
    Object.freeze({
        uuid: 'file@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-file',
        source: 'Nomon File',
        keys: ['toggle-file-shortcut'],
    }),
    Object.freeze({
        uuid: 'focus@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-focus',
        source: 'Nomon Focus',
        keys: ['toggle-focus-shortcut'],
    }),
    Object.freeze({
        uuid: 'touchpad@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-touchpad',
        source: 'Nomon Touchpad',
        keys: ['toggle-touchpad-shortcut'],
    }),
    Object.freeze({
        uuid: 'command@nomon.local',
        schemaId: 'org.gnome.shell.extensions.nomon-command',
        source: 'Nomon Command',
        keys: ['toggle-command-shortcut'],
    }),
]);

const MODIFIER_ONLY_KEYVALS = new Set([
    Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
    Gdk.KEY_Control_L, Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
    Gdk.KEY_Super_L, Gdk.KEY_Super_R,
    Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
    Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Caps_Lock,
    Gdk.KEY_Num_Lock,
]);

/**
 * Safely reads a GSettings string-array key without throwing on missing keys.
 *
 * @param {Gio.Settings} settings
 * @param {string} key
 * @returns {string[]}
 */
function safeReadStrv(settings, key) {
    try {
        const value = settings.get_strv(key);
        return Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()) : [];
    } catch {
        return [];
    }
}

/**
 * Returns the default GNOME Shell user extensions installation directory.
 *
 * @returns {string}
 */
function getDefaultInstallBase() {
    return GLib.build_filenamev([
        GLib.get_user_data_dir(),
        'gnome-shell',
        'extensions',
    ]);
}

/**
 * Extracts the extension directory slug from an extension schema entry.
 *
 * @param {{uuid?: string, slug?: string}} entry
 * @returns {string}
 */
function getExtensionSlug(entry) {
    if (typeof entry?.slug === 'string' && entry.slug.trim())
        return entry.slug.trim();
    if (typeof entry?.uuid === 'string' && entry.uuid.includes('@'))
        return entry.uuid.split('@')[0].trim();
    return '';
}

/**
 * Loads a compiled GSettings schema from a local extension `schemas/` directory.
 *
 * @param {string} schemaId
 * @param {string} schemaDir
 * @param {Gio.SettingsSchemaSource|null} [parentSource=null]
 * @returns {Gio.SettingsSchema|null}
 */
function loadLocalExtensionSchemaFromDir(schemaId, schemaDir, parentSource = null) {
    if (typeof schemaId !== 'string' || !schemaId.trim() ||
        typeof schemaDir !== 'string' || !schemaDir.trim())
        return null;

    try {
        const safeParent = parentSource instanceof Gio.SettingsSchemaSource
            ? parentSource
            : null;
        const dirSource = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir,
            safeParent,
            false
        );
        return dirSource?.lookup(schemaId.trim(), false) ?? null;
    } catch {
        return null;
    }
}

/**
 * Resolves a sibling Nomon extension schema from the primary schema source,
 * falling back to the installed extension directory and optional repository
 * extensions directory.
 *
 * @param {{uuid?: string, slug?: string, schemaId: string}} entry
 * @param {object} options
 * @returns {Gio.SettingsSchema|null}
 */
function resolveExtensionSchema(entry, {
    source,
    hasSourceLookup,
    parentSource,
    installBase,
    repoExtensionsDir,
    loadSchemaFromDir,
}) {
    if (hasSourceLookup) {
        try {
            const schema = source.lookup(entry.schemaId, true);
            if (schema)
                return schema;
        } catch {
            // Fall through to per-extension schema directories
        }
    }

    if (typeof loadSchemaFromDir !== 'function')
        return null;

    const candidateDirs = [];
    if (typeof installBase === 'string' && installBase.trim() &&
        typeof entry.uuid === 'string' && entry.uuid.trim()) {
        candidateDirs.push(GLib.build_filenamev([installBase.trim(), entry.uuid.trim(), 'schemas']));
    }

    const slug = getExtensionSlug(entry);
    if (typeof repoExtensionsDir === 'string' && repoExtensionsDir.trim() && slug) {
        candidateDirs.push(GLib.build_filenamev([repoExtensionsDir.trim(), slug, 'schemas']));
    }

    for (const schemaDir of candidateDirs) {
        try {
            const schema = loadSchemaFromDir(entry.schemaId, schemaDir, parentSource);
            if (schema)
                return schema;
        } catch {
            // Skip missing or uncompiled extension schema directories
        }
    }

    return null;
}

/**
 * Collects external shortcut bindings from installed GNOME system schemas and
 * sibling Nomon extension schemas (including `nomon-touchpad`).
 *
 * @param {object} [options]
 * @param {string|null} [options.excludeSchemaId=null]
 * @param {string|null} [options.excludeKey=null]
 * @param {Gio.SettingsSchemaSource|null} [options.schemaSource=null]
 * @param {(schema: Gio.SettingsSchema) => Gio.Settings} [options.createSettings]
 * @param {string|null} [options.installBase]
 * @param {string|null} [options.repoExtensionsDir=null]
 * @param {(schemaId: string, schemaDir: string, parentSource: Gio.SettingsSchemaSource|null) => Gio.SettingsSchema|null} [options.loadSchemaFromDir]
 * @returns {Array<{source: string, label: string, accelerators: string[]}>}
 */
export function collectExternalShortcutBindings({
    excludeSchemaId = null,
    excludeKey = null,
    schemaSource = null,
    createSettings = schema => new Gio.Settings({settings_schema: schema}),
    installBase = getDefaultInstallBase(),
    repoExtensionsDir = null,
    loadSchemaFromDir = loadLocalExtensionSchemaFromDir,
} = {}) {
    const source = schemaSource || Gio.SettingsSchemaSource.get_default?.() || null;
    const hasSourceLookup = Boolean(source && typeof source.lookup === 'function');
    const parentSource = source instanceof Gio.SettingsSchemaSource ? source : null;

    const collected = [];

    if (hasSourceLookup) {
        for (const entry of SYSTEM_SHORTCUT_SCHEMAS) {
            if (entry.schemaId === excludeSchemaId && !excludeKey)
                continue;
            let schema;
            try {
                schema = source.lookup(entry.schemaId, true);
            } catch {
                schema = null;
            }
            if (!schema)
                continue;

            let settings;
            try {
                settings = createSettings(schema);
            } catch {
                continue;
            }

            const keys = typeof schema.list_keys === 'function' ? schema.list_keys() : [];
            for (const key of keys) {
                if (entry.schemaId === excludeSchemaId && key === excludeKey)
                    continue;
                try {
                    const schemaKey = schema.get_key?.(key);
                    const typeStr = schemaKey?.get_value_type?.()?.dup_string?.();
                    if (typeStr && typeStr !== 'as')
                        continue;
                } catch {
                    // Fall back to safeReadStrv
                }
                const accels = safeReadStrv(settings, key);
                if (accels.length > 0)
                    collected.push({source: entry.source, label: key, accelerators: accels});
            }
        }
    }

    for (const entry of NOMON_EXTENSION_SHORTCUT_SCHEMAS) {
        if (entry.schemaId === excludeSchemaId && !excludeKey)
            continue;
        const schema = resolveExtensionSchema(entry, {
            source,
            hasSourceLookup,
            parentSource,
            installBase,
            repoExtensionsDir,
            loadSchemaFromDir,
        });
        if (!schema)
            continue;

        let settings;
        try {
            settings = createSettings(schema);
        } catch {
            continue;
        }

        for (const key of entry.keys) {
            if (entry.schemaId === excludeSchemaId && key === excludeKey)
                continue;
            if (typeof schema.has_key === 'function' && !schema.has_key(key))
                continue;
            const accels = safeReadStrv(settings, key);
            if (accels.length > 0)
                collected.push({source: entry.source, label: key, accelerators: accels});
        }
    }

    return collected;
}

/**
 * Opens an interactive GTK 4 key-capture dialog so users press a shortcut
 * directly instead of typing raw accelerator strings.
 *
 * @param {object} options
 * @param {Gtk.Window|null} [options.parent=null]
 * @param {string} [options.title='Set Shortcut']
 * @param {string[]} [options.currentAccelerators=[]]
 * @param {(accelerators: string[]) => void} options.onCapture
 */
export function openShortcutCaptureDialog({
    parent = null,
    title = null,
    currentAccelerators = [],
    onCapture,
    t = null,
}) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));
    const dialogTracker = new ResourceTracker();

    const dialog = new Gtk.Window({
        title: title || translate('Set Shortcut'),
        modal: true,
        resizable: false,
        default_width: 380,
        transient_for: parent || null,
    });

    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        margin_top: 20,
        margin_bottom: 20,
        margin_start: 20,
        margin_end: 20,
    });

    const promptLabel = new Gtk.Label({
        label: translate('Press the new key combination, Backspace to clear, or Esc to cancel.'),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        use_markup: false,
    });
    box.append(promptLabel);

    const previewLabel = new Gtk.Label({
        label: currentAccelerators.length > 0
            ? formatAcceleratorLabel(currentAccelerators[0])
            : translate('Disabled'),
        css_classes: ['title-3'],
        use_markup: false,
    });
    box.append(previewLabel);

    const hintLabel = new Gtk.Label({
        label: translate('Include a modifier key (Super, Ctrl, or Alt) or use a function key (F1–F35).'),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        css_classes: ['dimmed', 'caption'],
        use_markup: false,
    });
    box.append(hintLabel);

    const cancelBtn = new Gtk.Button({
        label: translate('Cancel'),
        halign: Gtk.Align.CENTER,
    });
    box.append(cancelBtn);

    dialog.set_child(box);

    const keyController = new Gtk.EventControllerKey();
    dialog.add_controller(keyController);

    const closeDialog = () => {
        dialogTracker.dispose();
        dialog.close();
    };

    dialogTracker.connect(cancelBtn, 'clicked', closeDialog);
    dialogTracker.connect(dialog, 'destroy', () => {
        dialogTracker.dispose();
    });

    dialogTracker.connect(keyController, 'key-pressed', (_ctrl, keyval, _keycode, state) => {
        if (MODIFIER_ONLY_KEYVALS.has(keyval))
            return true;

        const mask = typeof Gtk.accelerator_get_default_mod_mask === 'function'
            ? Gtk.accelerator_get_default_mod_mask()
            : 0;
        const mods = state & mask;

        if (keyval === Gdk.KEY_Escape && mods === 0) {
            closeDialog();
            return true;
        }

        if ((keyval === Gdk.KEY_BackSpace || keyval === Gdk.KEY_Delete) && mods === 0) {
            onCapture?.([]);
            closeDialog();
            return true;
        }

        const accel = Gtk.accelerator_name(keyval, mods);
        if (!isValidAcceleratorString(accel)) {
            hintLabel.label = translate('Add a modifier key (Super, Ctrl, or Alt) or choose a function key.');
            return true;
        }

        onCapture?.([accel]);
        closeDialog();
        return true;
    });

    dialog.present();
}

/**
 * Creates a Libadwaita shortcut row with readable accelerator display,
 * interactive Set capture button, Reset button, Clear button, and conflict
 * warning subtitle support.
 *
 * @param {object} options
 * @param {Gio.Settings} options.settings
 * @param {string} options.key
 * @param {string} options.title
 * @param {string} [options.subtitle='']
 * @param {ResourceTracker} options.tracker
 * @param {Gtk.Window|null} [options.parentWindow=null]
 * @param {() => void} [options.onChanged]
 * @returns {{row: Adw.ActionRow, key: string, label: string, getAccelerators: () => string[], setConflicts: (conflicts: Array<object>) => void, refresh: () => void}}
 */
export function createShortcutRow({
    settings,
    key,
    title,
    subtitle = '',
    tracker,
    parentWindow = null,
    defaultBinding = null,
    onChanged = null,
    row: existingRow = null,
    t = null,
}) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));
    const row = existingRow || new Adw.ActionRow({use_markup: false});
    row.set_title(title);
    row.set_subtitle(subtitle);

    const badgeLabel = new Gtk.Label({
        css_classes: ['dimmed', 'caption'],
        use_markup: false,
        valign: Gtk.Align.CENTER,
    });

    const setBtn = new Gtk.Button({
        label: translate('Set'),
        valign: Gtk.Align.CENTER,
    });
    setBtn.set_tooltip_text?.(translate('Capture a new shortcut for {title}').replace('{title}', title));

    const resetBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    const resetLabel = translate('Reset {title} to default').replace('{title}', title);
    resetBtn.set_tooltip_text?.(resetLabel);
    resetBtn.update_property?.([Gtk.AccessibleProperty.LABEL], [resetLabel]);

    const clearBtn = new Gtk.Button({
        icon_name: 'edit-clear-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
    });
    const disableLabel = translate('Disable {title}').replace('{title}', title);
    clearBtn.set_tooltip_text?.(disableLabel);
    clearBtn.update_property?.([Gtk.AccessibleProperty.LABEL], [disableLabel]);

    const controlsBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });
    controlsBox.append(badgeLabel);
    controlsBox.append(setBtn);
    controlsBox.append(resetBtn);
    controlsBox.append(clearBtn);
    row.add_suffix(controlsBox);

    let activeConflicts = [];

    const getAccelerators = () => safeReadStrv(settings, key);

    const updateVisuals = () => {
        const current = getAccelerators();
        badgeLabel.label = current.length > 0 ? formatAcceleratorLabel(current[0]) : translate('Disabled');
        clearBtn.sensitive = current.length > 0;

        if (activeConflicts.length > 0) {
            const warning = formatShortcutConflictSummary(activeConflicts, translate);
            row.set_subtitle(subtitle ? `${subtitle} — ${warning}` : warning);
            row.add_css_class?.('warning');
        } else {
            row.set_subtitle(subtitle);
            row.remove_css_class?.('warning');
        }
    };

    const applyAccelerators = next => {
        const current = getAccelerators();
        if (acceleratorsEqual(current, next))
            return;
        try {
            settings.set_strv(key, next);
        } catch {
            // Ignore read-only GSettings key
        }
        updateVisuals();
        onChanged?.(getAccelerators());
    };

    tracker.connect(setBtn, 'clicked', () => {
        openShortcutCaptureDialog({
            parent: parentWindow || row.get_root?.() || null,
            title,
            currentAccelerators: getAccelerators(),
            onCapture: next => applyAccelerators(next),
            t: translate,
        });
    });

    tracker.connect(resetBtn, 'clicked', () => {
        try {
            if (typeof settings.reset === 'function')
                settings.reset(key);
            else if (defaultBinding && typeof settings.set_strv === 'function')
                settings.set_strv(key, [defaultBinding]);
        } catch {
            // Ignore reset failure
        }
        updateVisuals();
        onChanged?.(getAccelerators());
    });

    tracker.connect(clearBtn, 'clicked', () => {
        applyAccelerators([]);
    });

    if (typeof settings.connect === 'function') {
        tracker.connect(settings, `changed::${key}`, () => {
            if (tracker.disposed)
                return;
            updateVisuals();
            onChanged?.(getAccelerators());
        });
    }

    updateVisuals();

    return {
        row,
        key,
        label: title,
        getAccelerators,
        setConflicts(conflicts) {
            activeConflicts = Array.isArray(conflicts) ? conflicts : [];
            updateVisuals();
        },
        refresh: updateVisuals,
    };
}

/**
 * Manages a group of one or more shortcut rows within an extension,
 * automatically cross-checking all sibling shortcuts against each other AND
 * external GNOME/Nomon bindings whenever any shortcut changes.
 *
 * @param {object} options
 * @param {Array<{key: string, label: string, getAccelerators: () => string[], setConflicts: (c: Array<object>) => void}>} options.entries
 * @param {Array<{source: string, label: string, accelerators: string[]}>|null} [options.externalBindings=null]
 * @param {string|null} [options.excludeSchemaId=null]
 * @returns {{refreshConflicts: () => Map<string, Array<object>>}}
 */
export function createShortcutGroupController({
    entries = [],
    externalBindings = null,
    excludeSchemaId = null,
    excludeKey = null,
}) {
    const getExternal = () => (
        Array.isArray(externalBindings)
            ? externalBindings
            : collectExternalShortcutBindings({excludeSchemaId, excludeKey})
    );

    const refreshConflicts = () => {
        const localBindings = entries.map(entry => ({
            key: entry.key,
            label: entry.label,
            accelerators: entry.getAccelerators(),
        }));
        const conflicts = findShortcutConflicts(localBindings, getExternal());
        for (const entry of entries)
            entry.setConflicts(conflicts.get(entry.key) ?? []);
        return conflicts;
    };

    refreshConflicts();
    return {refreshConflicts};
}
