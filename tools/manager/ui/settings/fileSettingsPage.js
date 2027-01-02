/**
 * tools/manager/ui/settings/fileSettingsPage.js
 *
 * Embedded Nomon File settings page for Nomon Manager.
 * Pure UI layer: zero ../services/ imports, zero synchronous I/O,
 * all signals tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {
    bindComboRow,
    bindEntryRow,
    bindSpinRow,
    bindSwitchRow,
    createShortcutRecorderRow,
    createTabbedSettingsContainer,
    createUnavailableSettingsPage,
    safeGetString,
} from './settingsHelpers.js';

const TRIGGER_MODIFIER_OPTIONS = [
    {id: 'ctrl-shift', label: 'Ctrl + Shift'},
    {id: 'super', label: 'Super'},
    {id: 'alt-shift', label: 'Alt + Shift'},
    {id: 'ctrl-alt', label: 'Ctrl + Alt'},
];

const WM_PREFERENCES_SCHEMA = 'org.gnome.desktop.wm.preferences';

/**
 * Checks whether Mutter is configured to resize windows with Super + Right-Click.
 * Returns `true` when `mouse-button-modifier` is `<Super>` and
 * `resize-with-right-button` is enabled, or when the Mutter schema cannot be read.
 *
 * @param {object} [options]
 * @param {Gio.SettingsSchemaSource|null} [options.schemaSource=null]
 * @param {object|null} [options.wmSettings=null]
 * @returns {boolean}
 */
export function hasMutterSuperRightClickConflict({schemaSource = null, wmSettings = null} = {}) {
    try {
        let resolvedSettings = wmSettings;
        if (!resolvedSettings) {
            const source = schemaSource ?? Gio.SettingsSchemaSource.get_default();
            const schema = source?.lookup(WM_PREFERENCES_SCHEMA, true);
            if (!schema)
                return true;
            if (typeof schema.has_key === 'function' && (
                !schema.has_key('mouse-button-modifier') ||
                !schema.has_key('resize-with-right-button')
            ))
                return true;
            resolvedSettings = new Gio.Settings({settings_schema: schema});
        }

        const mouseButtonModifier = String(resolvedSettings.get_string('mouse-button-modifier') ?? '')
            .trim()
            .toLowerCase();
        const resizeWithRightButton = Boolean(resolvedSettings.get_boolean('resize-with-right-button'));
        return mouseButtonModifier === '<super>' && resizeWithRightButton;
    } catch {
        return true;
    }
}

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

const WORKFLOW_STEP_OPTIONS = Object.freeze([
    {id: 'strip-metadata', label: 'Strip Metadata'},
    {id: 'resize-image', label: 'Resize Image'},
    {id: 'convert-webp', label: 'Convert to WebP'},
    {id: 'convert-pdf', label: 'Convert to PDF'},
    {id: 'compress-pdf', label: 'Compress PDF'},
    {id: 'compress-video', label: 'Compress Video'},
    {id: 'create-zip', label: 'Create ZIP'},
    {id: 'copy-path', label: 'Copy Path'},
    {id: 'send-to-shelf', label: 'Send to Shelf'},
]);

const WORKFLOW_STEP_LABELS = new Map(WORKFLOW_STEP_OPTIONS.map(s => [s.id, s.label]));
const WORKFLOW_STEP_IDS = new Set(WORKFLOW_STEP_OPTIONS.map(s => s.id));

const WORKFLOW_TARGET_OPTIONS = Object.freeze([
    {id: 'image', label: 'Images', kinds: ['image']},
    {id: 'pdf', label: 'PDF Documents', kinds: ['pdf']},
    {id: 'document', label: 'Office Documents', kinds: ['document']},
    {id: 'video', label: 'Videos', kinds: ['video']},
    {id: 'all', label: 'All Common Files', kinds: ['image', 'pdf', 'document', 'media', 'video', 'audio', 'other']},
]);

const BUILTIN_RECIPE_SUMMARIES = Object.freeze([
    {name: 'Prepare for Web', steps: 'Strip Metadata → Resize Image → Convert to WebP (Images)'},
    {name: 'Safe Share PDF', steps: 'Strip Metadata → Compress PDF (PDF)'},
    {name: 'Quick Archive', steps: 'Strip Metadata → Create ZIP (Common Files)'},
]);

const MAX_WORKFLOWS = 20;
const MAX_STEPS_PER_WORKFLOW = 10;

function slugifyRecipeId(name, existingIds) {
    const base = String(name || 'recipe')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'recipe';
    let candidate = base;
    let n = 2;
    while (existingIds.has(candidate)) {
        candidate = `${base}-${n}`;
        n++;
    }
    return candidate;
}

function readCustomWorkflows(settings) {
    const raw = safeGetString(settings, 'custom-workflows-json', '[]');
    try {
        const parsed = JSON.parse(raw || '[]');
        if (!Array.isArray(parsed))
            return [];
        return parsed.filter(w =>
            w &&
            typeof w === 'object' &&
            typeof w.id === 'string' &&
            typeof w.name === 'string' &&
            Array.isArray(w.steps) &&
            w.steps.length > 0 &&
            w.steps.every(stepId => WORKFLOW_STEP_IDS.has(stepId))
        ).slice(0, MAX_WORKFLOWS);
    } catch {
        return [];
    }
}

function targetIdForFileKinds(fileKinds) {
    if (!Array.isArray(fileKinds) || fileKinds.length === 0)
        return 'all';
    if (fileKinds.length === 1) {
        const match = WORKFLOW_TARGET_OPTIONS.find(o => o.id === fileKinds[0]);
        if (match)
            return match.id;
    }
    return 'all';
}

function writeCustomWorkflows(settings, workflows) {
    if (!settings || typeof settings.set_string !== 'function')
        return;
    const sanitized = workflows.slice(0, MAX_WORKFLOWS).map(w => ({
        id: String(w.id),
        name: String(w.name).trim().slice(0, 64),
        steps: w.steps.filter(s => WORKFLOW_STEP_IDS.has(s)).slice(0, MAX_STEPS_PER_WORKFLOW),
        fileKinds: Array.isArray(w.fileKinds) && w.fileKinds.length > 0
            ? [...w.fileKinds]
            : ['image', 'pdf', 'document', 'media', 'video', 'audio', 'other'],
        enabled: w.enabled !== false,
    })).filter(w => w.name.length > 0 && w.steps.length > 0);
    settings.set_string('custom-workflows-json', JSON.stringify(sanitized));
}

function buildCustomRecipesGroup({settings, tracker}) {
    const group = new Adw.PreferencesGroup({
        title: 'Custom Recipes',
        description: 'Build safe multi-step workflows using only built-in Nomon File actions. Zero shell commands.',
    });

    for (const builtin of BUILTIN_RECIPE_SUMMARIES) {
        group.add(new Adw.ActionRow({
            title: `${builtin.name} (Built-in)`,
            subtitle: builtin.steps,
            use_markup: false,
        }));
    }

    const listBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
        margin_top: 8,
    });
    group.add(listBox);

    let listScope = null;
    let editorScope = null;
    let editorContainer = null;

    const addBtnRow = new Adw.ActionRow({
        title: 'Add Custom Recipe',
        subtitle: 'Chain built-in steps into a radial menu recipe.',
        use_markup: false,
    });
    const addBtn = new Gtk.Button({
        label: 'New Recipe',
        valign: Gtk.Align.CENTER,
        css_classes: ['suggested-action'],
    });
    addBtnRow.add_suffix(addBtn);
    group.add(addBtnRow);

    const closeEditor = () => {
        editorScope?.dispose();
        editorScope = null;
        if (editorContainer) {
            group.remove(editorContainer);
            editorContainer = null;
        }
    };

    const renderList = () => {
        listScope?.dispose();
        listScope = tracker.createScope();
        let child = listBox.get_first_child?.();
        while (child) {
            const next = child.get_next_sibling?.();
            listBox.remove(child);
            child = next;
        }

        const workflows = readCustomWorkflows(settings);
        if (workflows.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: 'No custom recipes yet',
                subtitle: 'Click New Recipe to chain built-in actions.',
                use_markup: false,
            });
            listBox.append(emptyRow);
            return;
        }

        workflows.forEach((wf, index) => {
            const stepSummary = wf.steps
                .map(id => WORKFLOW_STEP_LABELS.get(id) ?? id)
                .join(' → ');
            const row = new Adw.ActionRow({
                title: wf.name,
                subtitle: stepSummary,
                use_markup: false,
            });

            const editBtn = new Gtk.Button({
                icon_name: 'document-edit-symbolic',
                tooltip_text: 'Edit recipe',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
            });
            const deleteBtn = new Gtk.Button({
                icon_name: 'user-trash-symbolic',
                tooltip_text: 'Delete recipe',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat', 'destructive-action'],
            });

            listScope.connect(editBtn, 'clicked', () => openEditor(wf, index));
            listScope.connect(deleteBtn, 'clicked', () => {
                const next = readCustomWorkflows(settings);
                next.splice(index, 1);
                writeCustomWorkflows(settings, next);
                renderList();
            });

            row.add_suffix(editBtn);
            row.add_suffix(deleteBtn);
            listBox.append(row);
        });
    };

    const openEditor = (existing = null, existingIndex = -1) => {
        closeEditor();
        editorScope = tracker.createScope();

        const draftSteps = existing ? [...existing.steps] : ['strip-metadata'];
        const card = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 8,
            css_classes: ['card'],
        });

        const nameRow = new Adw.EntryRow({
            title: 'Recipe Name',
            text: existing?.name ?? '',
            use_markup: false,
        });
        card.append(nameRow);

        const targetRow = new Adw.ComboRow({
            title: 'Applies To',
            model: Gtk.StringList.new(WORKFLOW_TARGET_OPTIONS.map(o => o.label)),
            use_markup: false,
        });
        const initialTargetIdx = Math.max(
            0,
            WORKFLOW_TARGET_OPTIONS.findIndex(o => o.id === targetIdForFileKinds(existing?.fileKinds))
        );
        targetRow.set_selected?.(initialTargetIdx);
        card.append(targetRow);

        const stepsBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            margin_start: 12,
            margin_end: 12,
        });
        card.append(stepsBox);

        let stepsScope = null;
        const renderSteps = () => {
            stepsScope?.dispose();
            stepsScope = editorScope.createScope();
            let child = stepsBox.get_first_child?.();
            while (child) {
                const next = child.get_next_sibling?.();
                stepsBox.remove(child);
                child = next;
            }

            draftSteps.forEach((stepId, stepIdx) => {
                const stepRow = new Adw.ActionRow({
                    title: `${stepIdx + 1}. ${WORKFLOW_STEP_LABELS.get(stepId) ?? stepId}`,
                    use_markup: false,
                });

                const upBtn = new Gtk.Button({
                    icon_name: 'go-up-symbolic',
                    tooltip_text: 'Move step up',
                    valign: Gtk.Align.CENTER,
                    sensitive: stepIdx > 0,
                    css_classes: ['flat'],
                });
                const downBtn = new Gtk.Button({
                    icon_name: 'go-down-symbolic',
                    tooltip_text: 'Move step down',
                    valign: Gtk.Align.CENTER,
                    sensitive: stepIdx < draftSteps.length - 1,
                    css_classes: ['flat'],
                });
                const removeBtn = new Gtk.Button({
                    icon_name: 'list-remove-symbolic',
                    tooltip_text: 'Remove step',
                    valign: Gtk.Align.CENTER,
                    sensitive: draftSteps.length > 1,
                    css_classes: ['flat'],
                });

                stepsScope.connect(upBtn, 'clicked', () => {
                    if (stepIdx <= 0)
                        return;
                    const [moved] = draftSteps.splice(stepIdx, 1);
                    draftSteps.splice(stepIdx - 1, 0, moved);
                    renderSteps();
                });
                stepsScope.connect(downBtn, 'clicked', () => {
                    if (stepIdx >= draftSteps.length - 1)
                        return;
                    const [moved] = draftSteps.splice(stepIdx, 1);
                    draftSteps.splice(stepIdx + 1, 0, moved);
                    renderSteps();
                });
                stepsScope.connect(removeBtn, 'clicked', () => {
                    if (draftSteps.length <= 1)
                        return;
                    draftSteps.splice(stepIdx, 1);
                    renderSteps();
                });

                stepRow.add_suffix(upBtn);
                stepRow.add_suffix(downBtn);
                stepRow.add_suffix(removeBtn);
                stepsBox.append(stepRow);
            });
        };
        renderSteps();

        const addStepRow = new Adw.ActionRow({
            title: 'Add Built-In Step',
            use_markup: false,
        });
        const stepDropdown = new Gtk.DropDown({
            model: Gtk.StringList.new(WORKFLOW_STEP_OPTIONS.map(s => s.label)),
            valign: Gtk.Align.CENTER,
        });
        const appendStepBtn = new Gtk.Button({
            label: 'Add Step',
            valign: Gtk.Align.CENTER,
        });
        editorScope.connect(appendStepBtn, 'clicked', () => {
            if (draftSteps.length >= MAX_STEPS_PER_WORKFLOW)
                return;
            const selectedIdx = typeof stepDropdown.get_selected === 'function'
                ? stepDropdown.get_selected()
                : stepDropdown.selected;
            const stepDef = WORKFLOW_STEP_OPTIONS[selectedIdx];
            if (stepDef && WORKFLOW_STEP_IDS.has(stepDef.id)) {
                draftSteps.push(stepDef.id);
                renderSteps();
            }
        });
        addStepRow.add_suffix(stepDropdown);
        addStepRow.add_suffix(appendStepBtn);
        card.append(addStepRow);

        const actionsBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            halign: Gtk.Align.END,
            margin_top: 4,
            margin_bottom: 12,
            margin_end: 12,
        });
        const cancelBtn = new Gtk.Button({label: 'Cancel'});
        const saveBtn = new Gtk.Button({
            label: existing ? 'Update Recipe' : 'Save Recipe',
            css_classes: ['suggested-action'],
        });
        editorScope.connect(cancelBtn, 'clicked', () => closeEditor());
        editorScope.connect(saveBtn, 'clicked', () => {
            const name = (nameRow.get_text?.() ?? nameRow.text ?? '').trim();
            if (!name || draftSteps.length === 0)
                return;
            const targetIdx = typeof targetRow.get_selected === 'function'
                ? targetRow.get_selected()
                : targetRow.selected;
            const targetOpt = WORKFLOW_TARGET_OPTIONS[targetIdx] ?? WORKFLOW_TARGET_OPTIONS[4];
            const current = readCustomWorkflows(settings);
            const usedIds = new Set([
                'prepare-for-web',
                'safe-share-pdf',
                'quick-archive',
                ...current.map(w => w.id),
            ]);
            const nextWorkflow = {
                id: existing?.id ?? slugifyRecipeId(name, usedIds),
                name,
                steps: [...draftSteps],
                fileKinds: [...targetOpt.kinds],
                enabled: true,
            };
            if (existingIndex >= 0 && existingIndex < current.length)
                current[existingIndex] = nextWorkflow;
            else
                current.push(nextWorkflow);
            writeCustomWorkflows(settings, current);
            closeEditor();
            renderList();
        });
        actionsBox.append(cancelBtn);
        actionsBox.append(saveBtn);
        card.append(actionsBox);

        editorContainer = card;
        group.add(card);
    };

    tracker.connect(addBtn, 'clicked', () => openEditor(null, -1));
    if (typeof settings.connect === 'function') {
        tracker.connect(settings, 'changed::custom-workflows-json', () => {
            if (!tracker.disposed)
                renderList();
        });
    }
    tracker.addCleanup(() => {
        closeEditor();
        listScope?.dispose();
        listScope = null;
    });

    renderList();
    return group;
}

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
export function buildFileSettingsPage({
    extension,
    settings,
    tracker,
    callbacks = {},
    translator = null,
    t: tFn = null,
    detectMutterConflict = hasMutterSuperRightClickConflict,
} = {}) {
    const t = typeof translator?.t === 'function' ? translator.t : (typeof tFn === 'function' ? tFn : (s => s));
    if (!settings) {
        return {
            widget: createUnavailableSettingsPage(extension?.name || 'Nomon File', null, t),
            title: t(PAGE_TITLE),
        };
    }

    const {container, pages} = createTabbedSettingsContainer([
        {name: 'general', title: t('General & Output'), iconName: 'preferences-system-symbolic'},
        {name: 'recipes', title: t('Custom Recipes'), iconName: 'view-list-symbolic'},
        {name: 'limits', title: t('Limits & Integration'), iconName: 'system-file-manager-symbolic'},
    ]);
    const {
        general: generalPage,
        recipes: recipesPage,
        limits: limitsPage,
    } = pages;

    // 1. Trigger & Shortcut
    const triggerGroup = new Adw.PreferencesGroup({
        title: t('Trigger &amp; Shortcut'),
        description: t('Configure how the radial file action wheel opens.'),
    });

    const shortcutRow = createShortcutRecorderRow({
        tracker,
        title: t('Toggle Nomon File'),
        subtitle: t('Global keyboard shortcut to open or close the radial file action wheel.'),
        settings,
        key: 'toggle-file-shortcut',
        defaultBinding: '<Super><Shift>f',
        excludeSchemaId: 'org.gnome.shell.extensions.nomon-file',
    });
    triggerGroup.add(shortcutRow);

    const triggerModifierRow = new Adw.ComboRow({
        title: 'Trigger Modifier',
        subtitle: 'Modifier held with right-click to open the radial menu at the cursor.',
        use_markup: false,
    });
    const triggerConflictRow = new Adw.ActionRow({
        title: t('Conflicts with Mutter Window Resize'),
        subtitle: t('Super + Right-Click is used by Mutter to resize windows. Choose Ctrl + Shift or another modifier to keep window resizing working.'),
        use_markup: false,
        visible: false,
    });
    triggerConflictRow.add_prefix(new Gtk.Image({
        icon_name: 'dialog-warning-symbolic',
        valign: Gtk.Align.CENTER,
        css_classes: ['warning'],
    }));
    const syncTriggerConflictWarning = modifierId => {
        triggerConflictRow.visible = modifierId === 'super' && Boolean(detectMutterConflict());
    };
    bindComboRow(tracker, triggerModifierRow, settings, 'trigger-modifier', TRIGGER_MODIFIER_OPTIONS, {
        onChanged: syncTriggerConflictWarning,
    });
    triggerGroup.add(triggerModifierRow);
    triggerGroup.add(triggerConflictRow);

    const dragDropCapsuleRow = new Adw.SwitchRow({
        title: 'Show Drag-and-Drop Capsule',
        subtitle: 'Display a drop-zone capsule near the cursor during file drag operations.',
        use_markup: false,
    });
    bindSwitchRow(tracker, dragDropCapsuleRow, settings, 'enable-drag-drop-capsule');
    triggerGroup.add(dragDropCapsuleRow);

    generalPage.add(triggerGroup);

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

    generalPage.add(outputGroup);

    // 3. Limits & Updates
    const limitsGroup = new Adw.PreferencesGroup({
        title: 'Limits &amp; Updates',
        description: 'Safety limits for local file helper utilities and offline security update notices.',
    });

    const timeoutRow = new Adw.SpinRow({
        title: 'Command Timeout (Seconds)',
        subtitle: 'Stop file helper operations that run longer than this limit.',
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
        title: 'Notify on Helper Tool Security Updates',
        subtitle: 'Check your local system package cache offline for helper tool security updates.',
        use_markup: false,
    });
    bindSwitchRow(tracker, notifyUpdatesRow, settings, 'notify-tool-updates');
    limitsGroup.add(notifyUpdatesRow);

    limitsPage.add(limitsGroup);

    // 4. Files Integration
    const integrationGroup = new Adw.PreferencesGroup({
        title: 'Files Integration',
        description: 'Optional helper script to invoke Nomon File from the file manager context menu.',
    });

    const nautilusRow = new Adw.SwitchRow({
        title: 'Enable Files Context Menu Script',
        subtitle: 'Install the local file manager menu script to send selected items to Nomon File.',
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

    limitsPage.add(integrationGroup);

    // 5. Custom Recipes (Safe Chained Workflows)
    recipesPage.add(buildCustomRecipesGroup({settings, tracker}));

    return {
        widget: container,
        title: t(PAGE_TITLE),
    };
}
