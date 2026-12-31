/**
 * tools/manager/ui/shortcutsDialog.js
 *
 * Native Libadwaita Keyboard Shortcuts dialog for Nomon Manager.
 * Displays Nomon Manager built-in shortcuts (read-only) and all installed
 * @nomon.local extensions' current GSettings shortcuts with inline keybinding
 * recording, Clear and Reset-to-default controls, and live conflict resolution.
 */

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {evaluateCapturedKey} from '../logic/shortcutsModel.js';
import {ButtonLoadingController} from './buttonLoading.js';
import {setButtonAccessibleLabel} from './uiHelpers.js';

const RECORDING_PROMPT_LABEL = 'Press shortcut...';

/**
 * Escapes dynamic text for Libadwaita widgets whose properties parse Pango markup
 * (e.g. Adw.PreferencesGroup title/description).
 *
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function escapePangoMarkup(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Extracts canonical modifier names from a GDK modifier bitmask.
 *
 * @param {number} state
 * @returns {string[]}
 */
function extractModifiersFromGdkState(state) {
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

/**
 * Builds a horizontal box of static styled keycap pills for read-only shortcuts
 * (Nomon Manager built-in window shortcuts).
 *
 * @param {Array<{display: string}>} normalizedBindings
 * @param {boolean} hasConflict
 * @returns {Gtk.Box}
 */
function buildKeycapBox(normalizedBindings, hasConflict) {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    if (!Array.isArray(normalizedBindings) || normalizedBindings.length === 0) {
        box.append(new Gtk.Label({
            label: 'Unassigned',
            valign: Gtk.Align.CENTER,
            css_classes: ['dimmed', 'caption'],
        }));
        return box;
    }

    for (const binding of normalizedBindings) {
        const pill = new Gtk.Label({
            label: binding.display,
            valign: Gtk.Align.CENTER,
            css_classes: hasConflict
                ? ['nomon-manager-keycap', 'nomon-manager-keycap-conflict']
                : ['nomon-manager-keycap'],
        });
        box.append(pill);
    }

    return box;
}

/**
 * Formats the idle label for an interactive extension shortcut trigger button.
 *
 * @param {object} item
 * @returns {string}
 */
function formatRecordButtonLabel(item) {
    if (!Array.isArray(item?.normalizedBindings) || item.normalizedBindings.length === 0)
        return 'Unassigned';
    return item.normalizedBindings.map(b => b.display).join(', ');
}

/**
 * Resolves the idle CSS classes for an interactive extension shortcut trigger button.
 *
 * @param {object} item
 * @returns {string[]}
 */
function getRecordButtonIdleClasses(item) {
    const classes = ['nomon-manager-keycap', 'nomon-manager-keycap-btn'];
    if (item?.hasConflict)
        classes.push('nomon-manager-keycap-conflict');
    else if (item?.isUnassigned)
        classes.push('dimmed');
    return classes;
}

/**
 * Creates an "Open Preferences" button for an extension, tracking its signal in `scope`.
 *
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.scope
 * @param {object|null} options.ext
 * @param {string} options.ownerTitle
 * @param {boolean} options.shellConnected
 * @param {(ext: object) => void} options.onOpenPrefs
 * @param {string} [options.label='Open Preferences']
 * @param {boolean} [options.compact=false]
 * @returns {Gtk.Button}
 */
function createOpenPrefsButton({
    scope,
    ext,
    ownerTitle,
    shellConnected,
    onOpenPrefs,
    label = 'Open Preferences',
    compact = false,
}) {
    const canOpen = Boolean(shellConnected && ext?.hasPrefs && typeof onOpenPrefs === 'function');
    let tooltip;
    if (canOpen)
        tooltip = `Open preferences for ${ownerTitle}`;
    else if (!shellConnected)
        tooltip = 'Unavailable while disconnected from the shell session.';
    else
        tooltip = `${ownerTitle} does not expose a preferences window.`;

    const btn = new Gtk.Button({
        label,
        valign: Gtk.Align.CENTER,
        sensitive: canOpen,
        tooltip_text: tooltip,
        css_classes: compact ? ['flat'] : ['flat', 'nomon-manager-action-btn'],
    });
    setButtonAccessibleLabel(btn, `Open Preferences for ${ownerTitle}`, tooltip);

    if (canOpen) {
        scope.connect(btn, 'clicked', () => {
            onOpenPrefs(ext);
        });
    }

    return btn;
}

/**
 * Builds the Shortcut Conflicts preferences group when one or more conflicts exist.
 *
 * @param {object} options
 * @param {Array<object>} options.conflicts
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} options.scope
 * @param {Map<string, object>} options.extensionsByUuid
 * @param {boolean} options.shellConnected
 * @param {(ext: object) => void} options.onOpenPrefs
 * @returns {Adw.PreferencesGroup}
 */
function buildConflictsGroup({
    conflicts,
    scope,
    extensionsByUuid,
    shellConnected,
    onOpenPrefs,
}) {
    const group = new Adw.PreferencesGroup({
        title: escapePangoMarkup('Shortcut Conflicts'),
        description: escapePangoMarkup(
            'Multiple extensions share the same keybinding. Record a new shortcut below or open preferences to resolve conflicts.'
        ),
    });

    for (const conflict of conflicts) {
        const entryLabels = conflict.entries.map(e => `${e.ownerTitle}: ${e.label}`);
        const row = new Adw.ActionRow({
            title: conflict.display,
            subtitle: entryLabels.join(' · '),
            use_markup: false,
        });

        const suffixBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const seenUuids = new Set();
        for (const entry of conflict.entries) {
            if (!entry.uuid || seenUuids.has(entry.uuid))
                continue;
            seenUuids.add(entry.uuid);
            const ext = extensionsByUuid.get(entry.uuid) ?? {
                uuid: entry.uuid,
                displayName: entry.ownerTitle,
                hasPrefs: entry.hasPrefs,
            };
            suffixBox.append(createOpenPrefsButton({
                scope,
                ext,
                ownerTitle: entry.ownerTitle,
                shellConnected,
                onOpenPrefs,
                label: entry.ownerTitle,
                compact: true,
            }));
        }

        row.add_suffix(suffixBox);
        group.add(row);
    }

    return group;
}

/**
 * Presents the native Libadwaita Keyboard Shortcuts dialog with inline keybinding
 * recording, Clear/Reset controls, and live in-place conflict resolution.
 *
 * @param {Gtk.Window} parentWindow
 * @param {ReturnType<import('../logic/shortcutsModel.js').buildShortcutOverview>} overview
 * @param {object} [options]
 * @param {import('../../../shared/lifecycle.js').ResourceTracker|null} [options.tracker=null]
 * @param {(ext: object) => void} [options.onOpenPrefs=null]
 * @param {(req: {uuid: string, schemaId: string, key: string, accelerator: string|null, bindings: string[]}) => Promise<{ok: boolean, overview?: object, error?: string}>} [options.onSetShortcut=null]
 * @param {(req: {uuid: string, schemaId: string, key: string}) => Promise<{ok: boolean, overview?: object, error?: string}>} [options.onResetShortcut=null]
 * @param {() => Promise<object|null|undefined>} [options.onRefresh=null]
 * @param {() => void} [options.onClose=null]
 * @param {Array<object>} [options.extensions=[]]
 * @param {boolean} [options.shellConnected=false]
 * @returns {{dialog: Adw.Dialog|Adw.Window, update: (nextOverview: object, nextOptions?: object) => void, close: () => void}}
 */
export function showShortcutsDialog(
    parentWindow,
    overview,
    {
        tracker = null,
        onOpenPrefs = null,
        onSetShortcut = null,
        onResetShortcut = null,
        onRefresh = null,
        onClose = null,
        extensions = [],
        shellConnected = false,
    } = {}
) {
    const dialogScope = tracker ? tracker.createScope() : new ResourceTracker();
    let contentScope = null;
    let activeRecording = null;
    let mutationInFlight = false;
    let currentOverview = overview;
    let currentShellConnected = Boolean(shellConnected);
    let closed = false;

    const extensionsByUuid = new Map();
    const syncExtensionsMap = nextExtensions => {
        extensionsByUuid.clear();
        if (Array.isArray(nextExtensions)) {
            for (const ext of nextExtensions) {
                if (ext?.uuid)
                    extensionsByUuid.set(ext.uuid, ext);
            }
        }
    };
    syncExtensionsMap(extensions);

    const toolbarView = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();
    const refreshLoader = new ButtonLoadingController({
        isDisposed: () => dialogScope.disposed,
    });
    const refreshBtn = new Gtk.Button({
        icon_name: 'view-refresh-symbolic',
        valign: Gtk.Align.CENTER,
        visible: typeof onRefresh === 'function',
        css_classes: ['flat'],
    });
    setButtonAccessibleLabel(
        refreshBtn,
        'Refresh shortcuts',
        'Reload keyboard shortcuts from installed extensions'
    );
    if (typeof onRefresh === 'function') {
        dialogScope.connect(refreshBtn, 'clicked', () => {
            if (dialogScope.disposed || mutationInFlight)
                return;
            refreshLoader.withLoading(refreshBtn, async () => {
                const next = await onRefresh();
                if (!dialogScope.disposed && next)
                    renderOverview(next);
            }).catch(err => {
                console.error('[Nomon Manager] Shortcut refresh failed:', err);
            });
        });
    }
    header.pack_start(refreshBtn);
    toolbarView.add_top_bar(header);

    const conflictBanner = new Adw.Banner({
        title: '',
        revealed: false,
        css_classes: ['nomon-manager-conflict-banner'],
    });
    toolbarView.add_top_bar(conflictBanner);

    const stopRecording = () => {
        if (!activeRecording)
            return;
        const {item, recordBtn} = activeRecording;
        activeRecording = null;

        try {
            if (recordBtn) {
                recordBtn.set_label(formatRecordButtonLabel(item));
                recordBtn.set_css_classes(getRecordButtonIdleClasses(item));
                const idleTooltip = 'Click to record a new shortcut (Esc to cancel, Backspace to clear)';
                setButtonAccessibleLabel(
                    recordBtn,
                    `Record shortcut for ${item.label || item.key || 'action'}`,
                    idleTooltip
                );
            }
        } catch {
            // Widget already disposed
        }
    };

    const startRecording = (item, recordBtn) => {
        if (dialogScope.disposed || mutationInFlight)
            return;

        if (activeRecording?.item?.id === item.id) {
            stopRecording();
            return;
        }

        stopRecording();
        activeRecording = {item, recordBtn};
        recordBtn.set_label(RECORDING_PROMPT_LABEL);
        recordBtn.set_css_classes([
            'nomon-manager-keycap',
            'nomon-manager-keycap-btn',
            'nomon-manager-keycap-recording',
        ]);
        const recordingTooltip = 'Press a key combination, Esc to cancel, or Backspace to clear';
        setButtonAccessibleLabel(
            recordBtn,
            `Recording shortcut for ${item.label || item.key || 'action'}`,
            recordingTooltip
        );
        recordBtn.grab_focus?.();
    };

    const applyShortcutMutation = async mutateFn => {
        if (dialogScope.disposed || mutationInFlight || typeof mutateFn !== 'function')
            return;
        stopRecording();
        mutationInFlight = true;
        try {
            const result = await mutateFn();
            if (dialogScope.disposed)
                return;
            if (result?.ok && result.overview)
                renderOverview(result.overview);
        } catch (err) {
            console.error('[Nomon Manager] Shortcut update failed:', err);
        } finally {
            mutationInFlight = false;
        }
    };

    const buildInteractiveControls = (item, scope) => {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const itemName = item.label || item.key || 'shortcut';
        const canEdit = Boolean(item.uuid && item.schemaId && item.key && typeof onSetShortcut === 'function');
        const idleTooltip = canEdit
            ? 'Click to record a new shortcut (Esc to cancel, Backspace to clear)'
            : 'Shortcut editing is unavailable.';

        const recordBtn = new Gtk.Button({
            label: formatRecordButtonLabel(item),
            valign: Gtk.Align.CENTER,
            sensitive: canEdit,
            css_classes: getRecordButtonIdleClasses(item),
        });
        setButtonAccessibleLabel(recordBtn, `Record shortcut for ${itemName}`, idleTooltip);

        if (canEdit) {
            scope.connect(recordBtn, 'clicked', () => {
                startRecording(item, recordBtn);
            });
        }
        box.append(recordBtn);

        const canClear = Boolean(canEdit && !item.isUnassigned);
        const clearTooltip = canClear
            ? `Clear shortcut for ${itemName}`
            : `${itemName} is already unassigned`;
        const clearBtn = new Gtk.Button({
            icon_name: 'edit-clear-symbolic',
            valign: Gtk.Align.CENTER,
            sensitive: canClear,
            css_classes: ['flat', 'circular'],
        });
        setButtonAccessibleLabel(clearBtn, `Clear shortcut for ${itemName}`, clearTooltip);

        if (canClear) {
            scope.connect(clearBtn, 'clicked', () => {
                applyShortcutMutation(() => onSetShortcut({
                    uuid: item.uuid,
                    schemaId: item.schemaId,
                    key: item.key,
                    accelerator: null,
                    bindings: [],
                }));
            });
        }
        box.append(clearBtn);

        const canReset = Boolean(
            item.uuid &&
            item.schemaId &&
            item.key &&
            typeof onResetShortcut === 'function' &&
            item.isDefault !== true
        );
        const resetTooltip = item.isDefault === true
            ? `${itemName} is already using its default shortcut`
            : `Reset shortcut for ${itemName} to default`;
        const resetBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            valign: Gtk.Align.CENTER,
            sensitive: canReset,
            css_classes: ['flat', 'circular'],
        });
        setButtonAccessibleLabel(resetBtn, `Reset shortcut for ${itemName} to default`, resetTooltip);

        if (canReset) {
            scope.connect(resetBtn, 'clicked', () => {
                applyShortcutMutation(() => onResetShortcut({
                    uuid: item.uuid,
                    schemaId: item.schemaId,
                    key: item.key,
                }));
            });
        }
        box.append(resetBtn);

        return box;
    };

    const renderOverview = nextOverview => {
        if (dialogScope.disposed)
            return;

        stopRecording();
        contentScope?.dispose();
        contentScope = dialogScope.createScope();
        currentOverview = nextOverview;

        const conflicts = Array.isArray(currentOverview?.conflicts) ? currentOverview.conflicts : [];
        const conflictCount = currentOverview?.conflictCount ?? conflicts.length;

        if (conflictCount > 0) {
            const bannerTitle = conflictCount === 1
                ? '1 shortcut conflict detected across installed extensions.'
                : `${conflictCount} shortcut conflicts detected across installed extensions.`;
            conflictBanner.title = escapePangoMarkup(bannerTitle);
            conflictBanner.revealed = true;
        } else {
            conflictBanner.revealed = false;
            conflictBanner.title = '';
        }

        const prefsPage = new Adw.PreferencesPage();

        if (conflictCount > 0) {
            prefsPage.add(buildConflictsGroup({
                conflicts,
                scope: contentScope,
                extensionsByUuid,
                shellConnected: currentShellConnected,
                onOpenPrefs,
            }));
        }

        const groups = Array.isArray(currentOverview?.groups) ? currentOverview.groups : [];
        for (const groupData of groups) {
            const group = new Adw.PreferencesGroup({
                title: escapePangoMarkup(groupData.title || 'Shortcuts'),
            });

            if (!groupData.isManager && groupData.uuid) {
                const ext = extensionsByUuid.get(groupData.uuid) ?? {
                    uuid: groupData.uuid,
                    displayName: groupData.title,
                    hasPrefs: groupData.hasPrefs,
                };
                const headerPrefsBtn = createOpenPrefsButton({
                    scope: contentScope,
                    ext,
                    ownerTitle: groupData.title || groupData.uuid,
                    shellConnected: currentShellConnected,
                    onOpenPrefs,
                    label: 'Open Preferences',
                });
                group.set_header_suffix(headerPrefsBtn);
            }

            const items = Array.isArray(groupData.items) ? groupData.items : [];
            for (const item of items) {
                let subtitle = item.description || '';
                if (item.hasConflict && Array.isArray(item.conflictPeers) && item.conflictPeers.length > 0) {
                    const peerSummary = item.conflictPeers
                        .map(p => `${p.ownerTitle} (${p.label})`)
                        .join(', ');
                    subtitle = `Conflicts with ${peerSummary}`;
                }

                const row = new Adw.ActionRow({
                    title: item.label || item.key || '',
                    subtitle,
                    use_markup: false,
                });

                if (groupData.isManager)
                    row.add_suffix(buildKeycapBox(item.normalizedBindings, Boolean(item.hasConflict)));
                else
                    row.add_suffix(buildInteractiveControls(item, contentScope));

                group.add(row);
            }

            prefsPage.add(group);
        }

        if (groups.length <= 1) {
            const emptyGroup = new Adw.PreferencesGroup({
                title: escapePangoMarkup('Installed Extensions'),
            });
            emptyGroup.add(new Adw.ActionRow({
                title: 'No extension keyboard shortcuts found',
                subtitle: 'Install a Nomon extension with keyboard shortcuts to inspect bindings here.',
                use_markup: false,
            }));
            prefsPage.add(emptyGroup);
        }

        toolbarView.set_content(prefsPage);
    };

    const attachKeyCaptureController = targetWidget => {
        if (!targetWidget || typeof Gtk.EventControllerKey !== 'function')
            return;

        const keyController = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });

        dialogScope.connect(keyController, 'key-pressed', (_ctrl, keyval, _keycode, state) => {
            if (!activeRecording || dialogScope.disposed)
                return false;

            const keyName = typeof Gdk.keyval_name === 'function' ? Gdk.keyval_name(keyval) : '';
            const modifiers = extractModifiersFromGdkState(state);
            const evaluated = evaluateCapturedKey({keyName, modifiers});

            if (evaluated.status === 'ignore')
                return true;

            if (evaluated.status === 'cancel') {
                stopRecording();
                return true;
            }

            if (evaluated.status === 'clear') {
                const target = activeRecording.item;
                applyShortcutMutation(() => onSetShortcut?.({
                    uuid: target.uuid,
                    schemaId: target.schemaId,
                    key: target.key,
                    accelerator: null,
                    bindings: [],
                }));
                return true;
            }

            if (evaluated.status === 'invalid') {
                if (evaluated.message && activeRecording?.recordBtn)
                    activeRecording.recordBtn.set_tooltip_text?.(evaluated.message);
                return true;
            }

            if (evaluated.status === 'captured') {
                const target = activeRecording.item;
                applyShortcutMutation(() => onSetShortcut?.({
                    uuid: target.uuid,
                    schemaId: target.schemaId,
                    key: target.key,
                    accelerator: evaluated.accelerator,
                    bindings: evaluated.bindings,
                }));
                return true;
            }

            return true;
        });

        targetWidget.add_controller(keyController);
        dialogScope.addCleanup(() => {
            stopRecording();
            try {
                targetWidget.remove_controller(keyController);
            } catch {
                // Widget already finalized
            }
        });
    };

    const update = (nextOverview = currentOverview, nextOptions = {}) => {
        if (closed || dialogScope.disposed)
            return;
        if (nextOptions && typeof nextOptions === 'object') {
            if (nextOptions.extensions !== undefined)
                syncExtensionsMap(nextOptions.extensions);
            if (nextOptions.shellConnected !== undefined)
                currentShellConnected = Boolean(nextOptions.shellConnected);
        }
        renderOverview(nextOverview);
    };

    const handleClosed = () => {
        if (closed)
            return;
        closed = true;
        dialogScope.dispose();
        onClose?.();
    };

    renderOverview(currentOverview);

    let dialog = null;
    if (Adw.Dialog) {
        dialog = new Adw.Dialog({
            title: 'Keyboard Shortcuts',
            content_width: 680,
            content_height: 560,
            can_close: true,
            child: toolbarView,
        });
        attachKeyCaptureController(dialog);
        dialogScope.connect(dialog, 'closed', handleClosed);
        dialog.present(parentWindow);
    } else {
        dialog = new Adw.Window({
            transient_for: parentWindow,
            modal: true,
            title: 'Keyboard Shortcuts',
            default_width: 680,
            default_height: 560,
            content: toolbarView,
        });
        attachKeyCaptureController(dialog);
        dialogScope.connect(dialog, 'close-request', () => {
            handleClosed();
            return false;
        });
        dialog.present();
    }

    return {
        dialog,
        update,
        close() {
            if (closed)
                return;
            closed = true;
            dialog?.close?.();
            dialogScope.dispose();
            onClose?.();
        },
    };
}
