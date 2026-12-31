/**
 * tools/manager/ui/pillEditorDialog.js
 *
 * Native Libadwaita Compact Pill customization dialog for Nomon Manager.
 * Pure UI layer: displays a live pill preview strip, active module list with
 * up/down/remove controls, available modules to add (up to 6 slots), and a
 * reset action, dispatching changes through injected callbacks.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {
    MAX_PILL_ITEMS,
    MIN_PILL_ITEMS,
    addPillItem,
    getAvailablePillItems,
    getPillItemDefinition,
    movePillItem,
    removePillItem,
    sanitizePillItems,
} from '../logic/pillCustomizationModel.js';
import {setButtonAccessibleLabel} from './uiHelpers.js';

function clearBoxChildren(box) {
    let child = box.get_first_child?.();
    while (child) {
        const next = child.get_next_sibling?.();
        box.remove(child);
        child = next;
    }
}

function clearGroupRows(group, rows) {
    for (const row of rows)
        group.remove(row);
    rows.length = 0;
}

export function showPillEditorDialog(parentWindow, {
    tracker = null,
    items = [],
    onSaveItems,
    onResetItems,
} = {}) {
    const scope = tracker ? tracker.createScope() : new ResourceTracker();
    let currentItems = sanitizePillItems(items);
    let contentScope = null;
    const activeRows = [];
    const availableRows = [];

    const dialog = new Adw.Dialog({
        title: 'Customize Compact Pill',
        content_width: 480,
        content_height: 580,
    });

    const toolbarView = new Adw.ToolbarView();
    const headerBar = new Adw.HeaderBar();

    const resetBtn = new Gtk.Button({
        label: 'Reset',
        tooltip_text: 'Restore default compact pill modules and order',
        css_classes: ['flat'],
    });
    headerBar.pack_start(resetBtn);
    toolbarView.add_top_bar(headerBar);

    const scrolled = new Gtk.ScrolledWindow({
        vexpand: true,
        hexpand: true,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
    });
    const clamp = new Adw.Clamp({
        maximum_size: 460,
        margin_top: 16,
        margin_bottom: 20,
        margin_start: 16,
        margin_end: 16,
    });
    const contentBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 18,
    });

    // Live compact pill preview strip
    const previewContainer = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
        halign: Gtk.Align.CENTER,
    });
    const previewCaption = new Gtk.Label({
        label: 'Live Compact Pill Order',
        css_classes: ['caption', 'dim-label'],
    });
    const previewPill = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
        halign: Gtk.Align.CENTER,
        css_classes: ['card'],
        margin_top: 2,
        margin_bottom: 2,
    });
    previewPill.set_margin_start?.(8);
    previewPill.set_margin_end?.(8);
    previewContainer.append(previewCaption);
    previewContainer.append(previewPill);
    contentBox.append(previewContainer);

    const activeGroup = new Adw.PreferencesGroup({
        title: 'Active Modules',
    });
    contentBox.append(activeGroup);

    const availableGroup = new Adw.PreferencesGroup({
        title: 'Available Modules',
        description: `Add up to ${MAX_PILL_ITEMS} modules to the compact pill.`,
    });
    contentBox.append(availableGroup);

    clamp.set_child(contentBox);
    scrolled.set_child(clamp);
    toolbarView.set_content(scrolled);
    dialog.set_child(toolbarView);

    const disposeContentScope = () => {
        if (contentScope) {
            contentScope.dispose();
            contentScope = null;
        }
    };

    const commitItems = nextItems => {
        currentItems = sanitizePillItems(nextItems);
        onSaveItems?.(currentItems);
        rebuild();
    };

    const rebuild = () => {
        disposeContentScope();
        contentScope = scope.createScope();

        clearBoxChildren(previewPill);
        clearGroupRows(activeGroup, activeRows);
        clearGroupRows(availableGroup, availableRows);

        activeGroup.description = `${currentItems.length} of ${MAX_PILL_ITEMS} slots used · Reorder or remove modules below.`;

        // Rebuild live pill preview
        for (const id of currentItems) {
            const def = getPillItemDefinition(id);
            if (!def)
                continue;
            const chip = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 5,
                margin_top: 6,
                margin_bottom: 6,
                margin_start: 8,
                margin_end: 8,
            });
            chip.append(new Gtk.Image({
                icon_name: def.iconName,
                pixel_size: 14,
            }));
            chip.append(new Gtk.Label({
                label: def.shortLabel,
                css_classes: ['caption-heading'],
            }));
            previewPill.append(chip);
        }

        // Rebuild active module rows
        const canRemove = currentItems.length > MIN_PILL_ITEMS;
        currentItems.forEach((id, index) => {
            const def = getPillItemDefinition(id);
            if (!def)
                return;

            const row = new Adw.ActionRow({
                title: def.label,
                subtitle: def.description,
                use_markup: false,
            });
            row.add_prefix(new Gtk.Image({
                icon_name: def.iconName,
                pixel_size: 16,
            }));

            const controls = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 4,
                valign: Gtk.Align.CENTER,
            });

            const upBtn = new Gtk.Button({
                icon_name: 'go-up-symbolic',
                css_classes: ['flat', 'circular'],
                sensitive: index > 0,
                tooltip_text: `Move ${def.label} left`,
            });
            setButtonAccessibleLabel(upBtn, `Move ${def.label} left`);
            contentScope.connect(upBtn, 'clicked', () => {
                const res = movePillItem(currentItems, index, index - 1);
                if (res.changed)
                    commitItems(res.items);
            });
            controls.append(upBtn);

            const downBtn = new Gtk.Button({
                icon_name: 'go-down-symbolic',
                css_classes: ['flat', 'circular'],
                sensitive: index < currentItems.length - 1,
                tooltip_text: `Move ${def.label} right`,
            });
            setButtonAccessibleLabel(downBtn, `Move ${def.label} right`);
            contentScope.connect(downBtn, 'clicked', () => {
                const res = movePillItem(currentItems, index, index + 1);
                if (res.changed)
                    commitItems(res.items);
            });
            controls.append(downBtn);

            const removeBtn = new Gtk.Button({
                icon_name: 'window-close-symbolic',
                css_classes: ['flat', 'circular'],
                sensitive: canRemove,
                tooltip_text: canRemove
                    ? `Remove ${def.label}`
                    : 'At least one module must remain active',
            });
            setButtonAccessibleLabel(removeBtn, `Remove ${def.label}`);
            contentScope.connect(removeBtn, 'clicked', () => {
                const res = removePillItem(currentItems, id);
                if (res.changed)
                    commitItems(res.items);
            });
            controls.append(removeBtn);

            row.add_suffix(controls);
            activeGroup.add(row);
            activeRows.push(row);
        });

        // Rebuild available module rows
        const available = getAvailablePillItems(currentItems);
        const atLimit = currentItems.length >= MAX_PILL_ITEMS;
        availableGroup.visible = available.length > 0;
        for (const def of available) {
            const row = new Adw.ActionRow({
                title: def.label,
                subtitle: def.description,
                use_markup: false,
            });
            row.add_prefix(new Gtk.Image({
                icon_name: def.iconName,
                pixel_size: 16,
            }));

            const addBtn = new Gtk.Button({
                icon_name: 'list-add-symbolic',
                css_classes: ['flat', 'circular'],
                valign: Gtk.Align.CENTER,
                sensitive: !atLimit,
                tooltip_text: atLimit
                    ? `Maximum ${MAX_PILL_ITEMS} modules reached`
                    : `Add ${def.label}`,
            });
            setButtonAccessibleLabel(addBtn, `Add ${def.label}`);
            contentScope.connect(addBtn, 'clicked', () => {
                const res = addPillItem(currentItems, def.id);
                if (res.changed)
                    commitItems(res.items);
            });
            row.add_suffix(addBtn);
            availableGroup.add(row);
            availableRows.push(row);
        }
    };

    scope.connect(resetBtn, 'clicked', () => {
        const next = onResetItems?.();
        currentItems = sanitizePillItems(next);
        rebuild();
    });

    scope.connect(dialog, 'closed', () => {
        disposeContentScope();
        scope.dispose();
    });

    rebuild();
    dialog.present(parentWindow);

    return {
        dialog,
        update(nextItems) {
            currentItems = sanitizePillItems(nextItems);
            rebuild();
        },
        close() {
            dialog.close();
        },
    };
}
