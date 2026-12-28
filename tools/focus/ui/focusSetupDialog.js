/**
 * tools/focus/ui/focusSetupDialog.js
 *
 * Native Libadwaita first-run setup wizard dialog for Nomon Focus.
 * Lets users configure timer durations, completion sound, lockscreen behavior,
 * break alert style, and Island display mode on first launch or on demand.
 */

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {
    SETUP_BREAK_ALERT_OPTIONS,
    SETUP_DISPLAY_MODE_OPTIONS,
    normalizeSetupValues,
} from '../logic/focusSetupLogic.js';

export class FocusSetupDialog {
    constructor({
        tracker,
        initialValues = {},
        onComplete = null,
        onSkip = null,
        onClosed = null,
    }) {
        this._scope = tracker ? tracker.createScope() : null;
        this._values = normalizeSetupValues(initialValues);
        this._onComplete = onComplete;
        this._onSkip = onSkip;
        this._onClosed = onClosed;
        this._handled = false;
        this._open = false;

        this._dialog = new Adw.Dialog({
            title: 'Welcome to Nomon Focus',
            content_width: 480,
            content_height: 620,
            follows_content_size: false,
            can_close: true,
        });

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar({
            show_start_title_buttons: false,
            show_end_title_buttons: false,
        });

        const skipBtn = new Gtk.Button({
            label: 'Skip',
            tooltip_text: 'Skip setup and keep current settings',
        });
        skipBtn.update_property([Gtk.AccessibleProperty.LABEL], ['Skip setup wizard']);
        this._connect(skipBtn, 'clicked', () => {
            this._finishWithSkip();
            this._dialog.force_close();
        });
        headerBar.pack_start(skipBtn);

        headerBar.set_title_widget(new Adw.WindowTitle({
            title: 'Welcome to Nomon Focus',
            subtitle: 'Set up your focus rhythm',
        }));

        const doneBtn = new Gtk.Button({
            label: 'Done',
            tooltip_text: 'Save settings and finish setup',
            css_classes: ['suggested-action'],
        });
        doneBtn.update_property([Gtk.AccessibleProperty.LABEL], ['Save settings and finish setup']);
        this._connect(doneBtn, 'clicked', () => {
            this._finishWithComplete();
            this._dialog.force_close();
        });
        headerBar.pack_end(doneBtn);
        toolbarView.add_top_bar(headerBar);

        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vexpand: true,
        });
        const clamp = new Adw.Clamp({maximum_size: 440});
        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 18,
            margin_top: 16,
            margin_bottom: 24,
            margin_start: 16,
            margin_end: 16,
        });

        // 1. Timer Durations
        const durationsGroup = new Adw.PreferencesGroup({
            title: 'Timer Durations',
            description: 'Customize your default focus and break intervals.',
        });

        this._focusSpin = new Adw.SpinRow({
            title: 'Focus Duration',
            subtitle: 'Minutes per focus session.',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 120,
                step_increment: 1,
                page_increment: 5,
                value: this._values.focusDurationMin,
            }),
        });
        durationsGroup.add(this._focusSpin);

        this._shortBreakSpin = new Adw.SpinRow({
            title: 'Short Break',
            subtitle: 'Minutes per short break.',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 60,
                step_increment: 1,
                page_increment: 5,
                value: this._values.shortBreakMin,
            }),
        });
        durationsGroup.add(this._shortBreakSpin);

        this._longBreakSpin = new Adw.SpinRow({
            title: 'Long Break',
            subtitle: 'Minutes per long break.',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 60,
                step_increment: 1,
                page_increment: 5,
                value: this._values.longBreakMin,
            }),
        });
        durationsGroup.add(this._longBreakSpin);
        content.append(durationsGroup);

        // 2. Alerts & Sound
        const alertsGroup = new Adw.PreferencesGroup({
            title: 'Alerts &amp; Sound',
            description: 'Control completion sound and break alert presentation.',
        });

        this._soundSwitch = new Adw.SwitchRow({
            title: 'Completion Sound',
            subtitle: 'Play a gentle sound when a focus or break phase finishes.',
            active: this._values.soundEnabled,
        });
        alertsGroup.add(this._soundSwitch);

        this._breakAlertRow = new Adw.ComboRow({
            title: 'Break Alert Style',
            subtitle: 'Choose a full-screen overlay, a compact banner, or turn break alerts off.',
            model: Gtk.StringList.new(SETUP_BREAK_ALERT_OPTIONS.map(opt => opt.label)),
            selected: Math.max(
                0,
                SETUP_BREAK_ALERT_OPTIONS.findIndex(opt => opt.id === this._values.breakAlertMode)
            ),
        });
        alertsGroup.add(this._breakAlertRow);
        content.append(alertsGroup);

        // 3. Lockscreen Behavior
        const lockscreenGroup = new Adw.PreferencesGroup({
            title: 'Lockscreen Behavior',
            description: 'By default, timers keep running in the background while visual overlays stay hidden.',
        });

        this._pauseLockSwitch = new Adw.SwitchRow({
            title: 'Pause Timer on Lockscreen',
            subtitle: 'Pause a running timer automatically when locking the screen.',
            active: this._values.pauseOnLockscreen,
        });
        lockscreenGroup.add(this._pauseLockSwitch);

        this._autoResumeSwitch = new Adw.SwitchRow({
            title: 'Auto-resume After Unlock',
            subtitle: 'Resume after unlocking only if the timer was paused by the lockscreen.',
            active: this._values.autoResumeAfterUnlock,
            sensitive: this._values.pauseOnLockscreen,
        });
        this._connect(this._pauseLockSwitch, 'notify::active', () => {
            const active = Boolean(this._pauseLockSwitch.get_active());
            this._autoResumeSwitch.set_sensitive(active);
            if (!active)
                this._autoResumeSwitch.set_active(false);
        });
        lockscreenGroup.add(this._autoResumeSwitch);
        content.append(lockscreenGroup);

        // 4. Shell Integration
        const shellGroup = new Adw.PreferencesGroup({
            title: 'Shell Integration',
            description: 'Choose how Focus appears alongside Nomon Island.',
        });

        this._displayModeRow = new Adw.ComboRow({
            title: 'Island Display Mode',
            subtitle: 'Use a separate companion capsule or integrate inline inside Nomon Island.',
            model: Gtk.StringList.new(SETUP_DISPLAY_MODE_OPTIONS.map(opt => opt.label)),
            selected: Math.max(
                0,
                SETUP_DISPLAY_MODE_OPTIONS.findIndex(opt => opt.id === this._values.displayMode)
            ),
        });
        shellGroup.add(this._displayModeRow);
        content.append(shellGroup);

        clamp.set_child(content);
        scroller.set_child(clamp);
        toolbarView.set_content(scroller);
        this._dialog.set_child(toolbarView);

        this._connect(this._dialog, 'closed', () => {
            this._open = false;
            if (!this._handled)
                this._finishWithSkip();
            this._onClosed?.();
            this.dispose();
        });
    }

    _connect(obj, signal, cb) {
        if (this._scope)
            return this._scope.connect(obj, signal, cb);
        return obj.connect(signal, cb);
    }

    get dialog() {
        return this._dialog;
    }

    get isOpen() {
        return this._open;
    }

    collectValues() {
        const breakChoice = SETUP_BREAK_ALERT_OPTIONS[this._breakAlertRow.get_selected()];
        const displayChoice = SETUP_DISPLAY_MODE_OPTIONS[this._displayModeRow.get_selected()];
        return normalizeSetupValues({
            focusDurationMin: this._focusSpin.get_value(),
            shortBreakMin: this._shortBreakSpin.get_value(),
            longBreakMin: this._longBreakSpin.get_value(),
            soundEnabled: this._soundSwitch.get_active(),
            pauseOnLockscreen: this._pauseLockSwitch.get_active(),
            autoResumeAfterUnlock: this._autoResumeSwitch.get_active(),
            breakAlertMode: breakChoice?.id,
            displayMode: displayChoice?.id,
        });
    }

    _finishWithComplete() {
        if (this._handled)
            return;
        this._handled = true;
        this._onComplete?.(this.collectValues());
    }

    _finishWithSkip() {
        if (this._handled)
            return;
        this._handled = true;
        this._onSkip?.();
    }

    present(parent) {
        this._open = true;
        this._dialog.present(parent);
    }

    dispose() {
        this._open = false;
        this._scope?.dispose();
        this._scope = null;
        this._onComplete = null;
        this._onSkip = null;
        this._onClosed = null;
    }
}
