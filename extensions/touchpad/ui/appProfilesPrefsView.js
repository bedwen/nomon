/**
 * extensions/touchpad/ui/appProfilesPrefsView.js
 *
 * Native GTK 4 + Libadwaita preferences group and editor dialog for
 * user-configurable per-application (WM_CLASS) touchpad action profiles.
 * Imports only GTK/Adwaita and pure logic helpers (zero services/ imports).
 */

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {
    APP_PROFILE_TEMPLATES,
    MAX_APP_PROFILES,
    MAX_GRID_TILE_SLOTS,
    parseAppProfiles,
    serializeAppProfiles,
} from '../logic/touchpadProfileLogic.js';

const APP_PROFILES_KEY = 'app-profiles';
const INHERIT_OPTION_ID = '__inherit__';

const EDGE_OVERRIDE_FIELDS = Object.freeze([
    {key: 'left', title: 'Left edge'},
    {key: 'right', title: 'Right edge'},
    {key: 'top', title: 'Top edge'},
    {key: 'bottom', title: 'Bottom edge'},
]);

function formatProfileSummary(profile) {
    const tokens = Array.isArray(profile.matchClasses) ? profile.matchClasses.join(', ') : '';
    const edgeCount = Object.keys(profile.edgeOverrides ?? {}).length;
    const gridCount = Object.keys(profile.gridOverrides ?? {}).length;

    const parts = [];
    if (tokens)
        parts.push(`WM_CLASS: ${tokens}`);
    if (edgeCount > 0)
        parts.push(`${edgeCount} edge ${edgeCount === 1 ? 'override' : 'overrides'}`);
    if (gridCount > 0)
        parts.push(`${gridCount} grid ${gridCount === 1 ? 'override' : 'overrides'}`);
    if (edgeCount === 0 && gridCount === 0)
        parts.push('No overrides');

    return parts.join(' · ');
}

function generateProfileId(name, existingProfiles) {
    const slug = String(name ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'profile';

    const existingIds = new Set(existingProfiles.map(p => p.id));
    if (!existingIds.has(slug))
        return slug;

    let suffix = 2;
    while (existingIds.has(`${slug}-${suffix}`))
        suffix++;
    return `${slug}-${suffix}`;
}

function parseTokenInput(text) {
    return String(text ?? '')
        .split(',')
        .map(token => token.trim())
        .filter(token => token.length > 0);
}

/**
 * Create the **App Profiles** `Adw.PreferencesGroup` for Nomon Touchpad preferences.
 *
 * @param {object} params
 * @param {import('gi://Gio').default.Settings} params.settings
 * @param {Adw.PreferencesWindow} params.window
 * @param {number[]} params.signalIds
 * @param {Array<{id: string, label: string}>} params.edgeSpecs
 * @param {Array<{id: string, label: string}>} params.gridSpecs
 * @param {(message: string) => void} params.showToast
 * @returns {Adw.PreferencesGroup}
 */
export function createAppProfilesGroup({
    settings,
    window,
    signalIds,
    edgeSpecs,
    gridSpecs,
    showToast,
}) {
    const group = new Adw.PreferencesGroup({
        title: 'App Profiles',
        description: 'Override edge sliders and center grid actions automatically based on the focused window WM_CLASS.',
    });

    const edgeOptions = [{id: INHERIT_OPTION_ID, label: 'Inherit default'}, ...edgeSpecs];
    const gridOptions = [{id: INHERIT_OPTION_ID, label: 'Inherit default'}, ...gridSpecs];

    const readProfiles = () => parseAppProfiles(settings.get_string(APP_PROFILES_KEY));
    const saveProfiles = profiles => {
        settings.set_string(APP_PROFILES_KEY, serializeAppProfiles(profiles));
    };

    const headerActions = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    const presetPopoverBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 2,
        margin_top: 4,
        margin_bottom: 4,
        margin_start: 4,
        margin_end: 4,
    });
    const presetPopover = new Gtk.Popover({
        child: presetPopoverBox,
    });

    const presetMenuBtn = new Gtk.MenuButton({
        label: 'Add Preset',
        popover: presetPopover,
        valign: Gtk.Align.CENTER,
    });

    const addBtn = new Gtk.Button({
        label: 'Add Profile',
        valign: Gtk.Align.CENTER,
    });
    addBtn.add_css_class('suggested-action');

    headerActions.append(presetMenuBtn);
    headerActions.append(addBtn);
    group.set_header_suffix(headerActions);

    const openProfileEditor = existingProfile => {
        const isEdit = Boolean(existingProfile);
        const dialog = new Adw.Dialog({
            title: isEdit ? 'Edit App Profile' : 'New App Profile',
            content_width: 480,
            content_height: 580,
        });

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar({
            show_start_title_buttons: false,
            show_end_title_buttons: false,
        });

        const cancelBtn = new Gtk.Button({label: 'Cancel'});
        cancelBtn.connect('clicked', () => dialog.close());
        headerBar.pack_start(cancelBtn);

        const saveBtn = new Gtk.Button({label: 'Save'});
        saveBtn.add_css_class('suggested-action');
        headerBar.pack_end(saveBtn);
        toolbarView.add_top_bar(headerBar);

        const prefPage = new Adw.PreferencesPage();

        const matchGroup = new Adw.PreferencesGroup({
            title: 'Application Matching',
            description: 'Matches focused windows whose WM_CLASS contains any token below (case-insensitive).',
        });
        prefPage.add(matchGroup);

        const nameRow = new Adw.EntryRow({
            title: 'Profile name',
            text: existingProfile?.name ?? '',
        });
        nameRow.connect('changed', () => nameRow.remove_css_class('error'));
        matchGroup.add(nameRow);

        const classesRow = new Adw.EntryRow({
            title: 'WM_CLASS tokens (comma-separated)',
            text: Array.isArray(existingProfile?.matchClasses)
                ? existingProfile.matchClasses.join(', ')
                : '',
        });
        classesRow.connect('changed', () => classesRow.remove_css_class('error'));
        matchGroup.add(classesRow);

        const enabledRow = new Adw.SwitchRow({
            title: 'Profile enabled',
            active: existingProfile ? existingProfile.enabled !== false : true,
        });
        matchGroup.add(enabledRow);

        const edgeGroup = new Adw.PreferencesGroup({
            title: 'Edge Slider Overrides',
            description: 'Leave set to Inherit default to keep your global edge slider binding.',
        });
        prefPage.add(edgeGroup);

        const edgeCombos = new Map();
        for (const field of EDGE_OVERRIDE_FIELDS) {
            const model = new Gtk.StringList({strings: edgeOptions.map(opt => opt.label)});
            const row = new Adw.ComboRow({
                title: field.title,
                model,
            });
            const currentId = existingProfile?.edgeOverrides?.[field.key] ?? INHERIT_OPTION_ID;
            const selectedIdx = Math.max(0, edgeOptions.findIndex(opt => opt.id === currentId));
            row.set_selected(selectedIdx);
            edgeCombos.set(field.key, row);
            edgeGroup.add(row);
        }

        const gridGroup = new Adw.PreferencesGroup({
            title: 'Center Grid Overrides',
            description: 'Optionally override individual center grid tile slots for this application.',
        });
        prefPage.add(gridGroup);

        const hasGridOverrides = Object.keys(existingProfile?.gridOverrides ?? {}).length > 0;
        const gridExpander = new Adw.ExpanderRow({
            title: 'Tile slot overrides',
            subtitle: 'Expand to override specific center grid tiles (Tile 1–9).',
            expanded: hasGridOverrides,
        });

        const gridCombos = new Map();
        for (let i = 0; i < MAX_GRID_TILE_SLOTS; i++) {
            const slotKey = String(i);
            const model = new Gtk.StringList({strings: gridOptions.map(opt => opt.label)});
            const row = new Adw.ComboRow({
                title: `Tile ${i + 1}`,
                model,
            });
            const currentId = existingProfile?.gridOverrides?.[slotKey] ?? INHERIT_OPTION_ID;
            const selectedIdx = Math.max(0, gridOptions.findIndex(opt => opt.id === currentId));
            row.set_selected(selectedIdx);
            gridCombos.set(slotKey, row);
            gridExpander.add_row(row);
        }
        gridGroup.add(gridExpander);

        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            vexpand: true,
            child: prefPage,
        });
        toolbarView.set_content(scroller);
        dialog.set_child(toolbarView);

        saveBtn.connect('clicked', () => {
            const name = nameRow.get_text().trim();
            const matchClasses = parseTokenInput(classesRow.get_text());

            if (!name) {
                nameRow.add_css_class('error');
                showToast('Enter a profile name.');
                return;
            }
            if (matchClasses.length === 0) {
                classesRow.add_css_class('error');
                showToast('Enter at least one WM_CLASS token.');
                return;
            }

            const edgeOverrides = {};
            for (const [edgeKey, row] of edgeCombos.entries()) {
                const chosen = edgeOptions[row.get_selected()]?.id ?? INHERIT_OPTION_ID;
                if (chosen !== INHERIT_OPTION_ID)
                    edgeOverrides[edgeKey] = chosen;
            }

            const gridOverrides = {};
            for (const [slotKey, row] of gridCombos.entries()) {
                const chosen = gridOptions[row.get_selected()]?.id ?? INHERIT_OPTION_ID;
                if (chosen !== INHERIT_OPTION_ID)
                    gridOverrides[slotKey] = chosen;
            }

            const current = readProfiles();
            if (!isEdit && current.length >= MAX_APP_PROFILES) {
                showToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
                return;
            }

            const nextProfile = {
                id: isEdit ? existingProfile.id : generateProfileId(name, current),
                name,
                matchClasses,
                enabled: enabledRow.get_active(),
                edgeOverrides,
                gridOverrides,
            };

            const nextList = isEdit
                ? current.map(p => (p.id === existingProfile.id ? nextProfile : p))
                : [...current, nextProfile];

            saveProfiles(nextList);
            dialog.close();
            showToast(isEdit ? `Updated profile "${name}".` : `Added profile "${name}".`);
        });

        dialog.present(window);
    };

    for (const template of APP_PROFILE_TEMPLATES) {
        const btn = new Gtk.Button({
            label: template.name,
            halign: Gtk.Align.FILL,
        });
        btn.add_css_class('flat');
        btn.connect('clicked', () => {
            presetPopover.popdown();
            const current = readProfiles();
            if (current.length >= MAX_APP_PROFILES) {
                showToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
                return;
            }
            const nextProfile = {
                id: generateProfileId(template.name, current),
                name: template.name,
                matchClasses: [...template.matchClasses],
                enabled: true,
                edgeOverrides: {...template.edgeOverrides},
                gridOverrides: {...template.gridOverrides},
            };
            saveProfiles([...current, nextProfile]);
            showToast(`Added ${template.name} preset profile.`);
        });
        presetPopoverBox.append(btn);
    }

    addBtn.connect('clicked', () => {
        if (readProfiles().length >= MAX_APP_PROFILES) {
            showToast(`Maximum of ${MAX_APP_PROFILES} app profiles reached.`);
            return;
        }
        openProfileEditor(null);
    });

    const renderedRows = [];

    const renderProfiles = () => {
        while (renderedRows.length > 0) {
            const row = renderedRows.pop();
            group.remove(row);
        }

        const profiles = readProfiles();
        const atLimit = profiles.length >= MAX_APP_PROFILES;
        addBtn.set_sensitive(!atLimit);
        presetMenuBtn.set_sensitive(!atLimit);

        if (profiles.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No custom app profiles',
                subtitle: 'Add a profile or choose a category preset to override edges and grid tiles per application. Built-in browser top-edge switching remains active as a fallback when enabled.',
                use_markup: false,
                subtitle_lines: 3,
            });
            group.add(emptyRow);
            renderedRows.push(emptyRow);
            return;
        }

        for (const profile of profiles) {
            const row = new Adw.ActionRow({
                title: profile.name,
                subtitle: formatProfileSummary(profile),
                use_markup: false,
                subtitle_lines: 2,
            });

            const toggle = new Gtk.Switch({
                active: profile.enabled !== false,
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Enable or disable profile',
            });
            toggle.connect('notify::active', () => {
                const current = readProfiles();
                const updated = current.map(p => (
                    p.id === profile.id ? {...p, enabled: toggle.get_active()} : p
                ));
                saveProfiles(updated);
            });

            const editBtn = new Gtk.Button({
                icon_name: 'document-edit-symbolic',
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Edit profile',
            });
            editBtn.add_css_class('flat');
            editBtn.connect('clicked', () => openProfileEditor(profile));

            const deleteBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Delete profile',
            });
            deleteBtn.add_css_class('flat');
            deleteBtn.connect('clicked', () => {
                const current = readProfiles();
                const remaining = current.filter(p => p.id !== profile.id);
                saveProfiles(remaining);
                showToast(`Removed profile "${profile.name}".`);
            });

            row.add_suffix(toggle);
            row.add_suffix(editBtn);
            row.add_suffix(deleteBtn);
            group.add(row);
            renderedRows.push(row);
        }
    };

    renderProfiles();
    signalIds.push(settings.connect(`changed::${APP_PROFILES_KEY}`, renderProfiles));

    return group;
}
