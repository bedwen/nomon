/**
 * tools/manager/ui/onboardingDialog.js
 *
 * Brand-neutral 3-step First-Run Quick Setup dialog for Nomon Manager.
 * Steps:
 * 1. Choose a starter profile
 * 2. Pick theme/accent mode
 * 3. Wayland one-time re-login note & completion
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {ResourceTracker} from '../../../shared/lifecycle.js';
import {
    DEFAULT_THEME_CONFIG,
    THEME_MODES,
} from '../../../shared/themeLogic.js';
import {EXTENSION_PRESETS} from '../logic/extensionModel.js';
import {ONBOARDING_STEPS} from '../logic/onboardingLogic.js';

const MODE_CHOICES = Object.freeze([
    Object.freeze({id: THEME_MODES.SYSTEM, label: 'System Default', description: 'Follow the desktop light or dark preference automatically.'}),
    Object.freeze({id: THEME_MODES.DARK, label: 'Dark', description: 'Use the calm dark obsidian palette across Nomon.'}),
    Object.freeze({id: THEME_MODES.LIGHT, label: 'Light', description: 'Use the bright neutral palette across Nomon.'}),
]);

/**
 * Presents the 3-step First-Run Quick Setup dialog.
 *
 * @param {Gtk.Window} parentWindow
 * @param {object} options
 * @param {import('../../../shared/lifecycle.js').ResourceTracker} [options.tracker]
 * @param {Array<object>} [options.extensions=[]]
 * @param {object} [options.themeConfig=DEFAULT_THEME_CONFIG]
 * @param {boolean} [options.needsRelogin=false]
 * @param {(presetId: string) => Promise<void>|void} [options.onApplyProfile]
 * @param {(config: object) => Promise<void>|void} [options.onUpdateThemeConfig]
 * @param {(selectedProfileId: string|null) => Promise<void>|void} [options.onComplete]
 * @param {() => Promise<void>|void} [options.onDismiss]
 */
export function showOnboardingDialog(
    parentWindow,
    {
        tracker = null,
        themeConfig = DEFAULT_THEME_CONFIG,
        needsRelogin = false,
        onApplyProfile = null,
        onUpdateThemeConfig = null,
        onComplete = null,
        onDismiss = null,
    } = {}
) {
    const scope = tracker ? tracker.createScope() : new ResourceTracker();
    let currentStep = 0;
    let selectedProfileId = 'productivity';
    let selectedMode = themeConfig?.mode || THEME_MODES.SYSTEM;
    let syncGnomeTheme = Boolean(themeConfig?.syncGnomeTheme);
    let completed = false;
    let closed = false;

    const stack = new Gtk.Stack({
        transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
        hexpand: true,
        vexpand: true,
    });

    // Step 1: Starter Profile
    const profilePage = new Adw.PreferencesPage();
    const profileGroup = new Adw.PreferencesGroup({
        title: ONBOARDING_STEPS[0].title,
        description: ONBOARDING_STEPS[0].description,
    });
    let firstProfileCheck = null;
    for (const preset of EXTENSION_PRESETS) {
        const row = new Adw.ActionRow({
            title: preset.label,
            subtitle: `${preset.description} (${preset.uuids.length} extension${preset.uuids.length === 1 ? '' : 's'})`,
            use_markup: false,
            activatable: true,
        });
        const check = new Gtk.CheckButton({
            active: preset.id === selectedProfileId,
            valign: Gtk.Align.CENTER,
        });
        if (firstProfileCheck)
            check.set_group(firstProfileCheck);
        else
            firstProfileCheck = check;

        row.add_prefix(check);
        row.activatable_widget = check;
        scope.connect(check, 'toggled', () => {
            if (check.active)
                selectedProfileId = preset.id;
        });
        profileGroup.add(row);
    }
    profilePage.add(profileGroup);
    stack.add_named(profilePage, 'profile');

    // Step 2: Appearance
    const appearancePage = new Adw.PreferencesPage();
    const appearanceGroup = new Adw.PreferencesGroup({
        title: ONBOARDING_STEPS[1].title,
        description: ONBOARDING_STEPS[1].description,
    });
    let firstModeCheck = null;
    for (const choice of MODE_CHOICES) {
        const row = new Adw.ActionRow({
            title: choice.label,
            subtitle: choice.description,
            use_markup: false,
            activatable: true,
        });
        const check = new Gtk.CheckButton({
            active: choice.id === selectedMode,
            valign: Gtk.Align.CENTER,
        });
        if (firstModeCheck)
            check.set_group(firstModeCheck);
        else
            firstModeCheck = check;

        row.add_prefix(check);
        row.activatable_widget = check;
        scope.connect(check, 'toggled', () => {
            if (check.active)
                selectedMode = choice.id;
        });
        appearanceGroup.add(row);
    }
    const syncRow = new Adw.SwitchRow({
        title: 'Sync with Desktop Accent & Surface',
        subtitle: 'Match your system color scheme and accent automatically.',
        active: syncGnomeTheme,
    });
    scope.connect(syncRow, 'notify::active', () => {
        syncGnomeTheme = Boolean(syncRow.active);
    });
    appearanceGroup.add(syncRow);
    appearancePage.add(appearanceGroup);
    stack.add_named(appearancePage, 'appearance');

    // Step 3: Ready / Wayland login note
    const readyPage = new Adw.PreferencesPage();
    const readyGroup = new Adw.PreferencesGroup({
        title: ONBOARDING_STEPS[2].title,
        description: ONBOARDING_STEPS[2].description,
    });
    const reloginRow = new Adw.ActionRow({
        title: needsRelogin ? 'Log Out and Back In Once' : 'One-Time Wayland Reload Note',
        subtitle: needsRelogin
            ? 'New extensions were installed. Log out and sign back in once so the Wayland session loads them.'
            : 'When you install or update an extension on Wayland, log out and sign back in once for changes to take effect.',
        use_markup: false,
    });
    reloginRow.add_prefix(new Gtk.Image({
        icon_name: needsRelogin ? 'system-log-out-symbolic' : 'dialog-information-symbolic',
        valign: Gtk.Align.CENTER,
    }));
    readyGroup.add(reloginRow);

    const tipRow = new Adw.ActionRow({
        title: 'Everything Lives in Nomon Manager',
        subtitle: 'Use the top navigation tabs anytime to configure Extensions, Integrations, Appearance, Shortcuts, and Profiles & Backup.',
        use_markup: false,
    });
    tipRow.add_prefix(new Gtk.Image({
        icon_name: 'preferences-system-symbolic',
        valign: Gtk.Align.CENTER,
    }));
    readyGroup.add(tipRow);
    readyPage.add(readyGroup);
    stack.add_named(readyPage, 'wayland');

    const stepLabel = new Gtk.Label({
        label: 'Step 1 of 3',
        css_classes: ['caption', 'dimmed'],
        valign: Gtk.Align.CENTER,
    });

    const backBtn = new Gtk.Button({
        label: 'Back',
        sensitive: false,
        css_classes: ['flat'],
    });
    const skipBtn = new Gtk.Button({
        label: 'Skip',
        css_classes: ['flat'],
    });
    const nextBtn = new Gtk.Button({
        label: 'Next',
        css_classes: ['suggested-action'],
    });

    const footerBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        margin_top: 12,
        margin_bottom: 12,
        margin_start: 16,
        margin_end: 16,
    });
    footerBox.append(backBtn);
    footerBox.append(new Gtk.Box({hexpand: true}));
    footerBox.append(skipBtn);
    footerBox.append(nextBtn);

    const syncStepUi = () => {
        const step = ONBOARDING_STEPS[currentStep];
        stack.set_visible_child_name(step.id);
        stepLabel.label = `Step ${currentStep + 1} of ${ONBOARDING_STEPS.length}`;
        backBtn.sensitive = currentStep > 0;
        nextBtn.label = currentStep === ONBOARDING_STEPS.length - 1 ? 'Finish Setup' : 'Next';
    };

    const toolbarView = new Adw.ToolbarView();
    const header = new Adw.HeaderBar({
        title_widget: new Adw.WindowTitle({
            title: 'Quick Setup',
            subtitle: 'Nomon Manager',
        }),
    });
    header.pack_end(stepLabel);
    toolbarView.add_top_bar(header);
    toolbarView.set_content(stack);
    toolbarView.add_bottom_bar(footerBox);

    let dialog;
    if (Adw.Dialog) {
        dialog = new Adw.Dialog({
            title: 'Quick Setup',
            content_width: 560,
            content_height: 460,
            child: toolbarView,
        });
    } else {
        dialog = new Adw.Window({
            title: 'Quick Setup',
            default_width: 560,
            default_height: 460,
            modal: true,
            transient_for: parentWindow,
            content: toolbarView,
        });
    }

    const closeAndDispose = () => {
        if (closed)
            return;
        closed = true;
        scope.dispose();
        if (!completed)
            onDismiss?.();
    };

    const closeDialog = () => {
        if (typeof dialog.close === 'function')
            dialog.close();
        else if (typeof dialog.destroy === 'function')
            dialog.destroy();
    };

    scope.connect(backBtn, 'clicked', () => {
        if (currentStep > 0) {
            currentStep -= 1;
            syncStepUi();
        }
    });

    scope.connect(skipBtn, 'clicked', () => {
        completed = false;
        closeDialog();
    });

    scope.connect(nextBtn, 'clicked', async () => {
        if (currentStep < ONBOARDING_STEPS.length - 1) {
            currentStep += 1;
            syncStepUi();
            return;
        }

        completed = true;
        nextBtn.sensitive = false;
        try {
            if (typeof onUpdateThemeConfig === 'function') {
                await onUpdateThemeConfig({
                    ...(themeConfig ?? DEFAULT_THEME_CONFIG),
                    mode: selectedMode,
                    syncGnomeTheme,
                });
            }
            if (selectedProfileId && typeof onApplyProfile === 'function')
                await onApplyProfile(selectedProfileId);
            if (typeof onComplete === 'function')
                await onComplete(selectedProfileId);
        } finally {
            closeDialog();
        }
    });

    scope.connect(dialog, 'closed', closeAndDispose);
    scope.connect(dialog, 'close-request', () => {
        closeAndDispose();
        return false;
    });

    syncStepUi();

    if (typeof dialog.present === 'function') {
        if (Adw.Dialog && dialog instanceof Adw.Dialog)
            dialog.present(parentWindow);
        else
            dialog.present();
    }

    return {
        dialog,
        stack,
        getStep: () => currentStep,
        getSelectedProfileId: () => selectedProfileId,
        close: closeDialog,
    };
}
