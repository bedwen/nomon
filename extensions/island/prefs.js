/**
 * prefs.js
 *
 * GTK 4 + Libadwaita preferences window for Nomon Island.
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class DynamicIslandPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        // Behavior group
        const behaviorGroup = new Adw.PreferencesGroup({
            title: 'Behavior',
            description: 'Configure panel replacement, hover expansion, and fullscreen visibility.',
        });
        page.add(behaviorGroup);

        this._addSwitch(
            behaviorGroup,
            settings,
            'hide-top-panel',
            'Hide GNOME top panel',
            'Replaces the default top bar with the Nomon Island.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'show-panel-in-overview',
            'Show top panel in Overview',
            'Temporarily reveal the default top bar inside Activities Overview.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'hide-in-fullscreen',
            'Auto-hide in fullscreen',
            'Slide the island away while watching videos or running fullscreen apps.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'fullscreen-hover-reveal',
            'Reveal on top-edge hover in fullscreen',
            'Move the pointer to the top-center screen edge to slide the island down during fullscreen.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'expand-on-hover',
            'Expand on hover',
            'Smoothly expand the island when hovering over it.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'show-notification-banners',
            'Live push notifications',
            'Smoothly preview incoming notifications directly inside the island.'
        );
        this._addSwitch(
            behaviorGroup,
            settings,
            'theme-shell-menus',
            'Match Quick Settings & Calendar colors',
            'Style Quick Settings and Calendar popups with the Nomon Island obsidian palette.'
        );

        // System stats group
        const statsGroup = new Adw.PreferencesGroup({
            title: 'System Stats',
            description: 'Show lightweight live system information inside the compact pill.',
        });
        page.add(statsGroup);

        this._addSwitch(
            statsGroup,
            settings,
            'show-system-stats',
            'Show CPU and memory usage',
            'Reads /proc asynchronously. Sampling pauses while the island is hidden.'
        );
        this._addSwitch(
            statsGroup,
            settings,
            'stats-show-temperature',
            'Show CPU temperature',
            'Adds the temperature when a supported hardware sensor is found.'
        );
        this._addIntSpin(
            statsGroup,
            settings,
            'stats-update-interval',
            'Update interval (seconds)',
            'Higher values use less CPU.',
            1,
            10,
            1
        );

        // Layout & Animation group
        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Layout & Motion',
            description: 'Fine-tune dimensions, spacing, and spring animation timing.',
        });
        page.add(layoutGroup);

        this._addIntSpin(
            layoutGroup,
            settings,
            'top-margin',
            'Top margin (px)',
            'Distance from the top edge of the screen.',
            0,
            32,
            1
        );
        this._addIntSpin(
            layoutGroup,
            settings,
            'compact-width',
            'Compact width (px)',
            'Base width of the idle pill.',
            100,
            320,
            4
        );
        this._addIntSpin(
            layoutGroup,
            settings,
            'expanded-width',
            'Expanded width (px)',
            'Width of the expanded card.',
            300,
            540,
            8
        );
        this._addDoubleSpin(
            layoutGroup,
            settings,
            'animation-speed',
            'Animation duration multiplier',
            'Lower values feel snappier (0.5x – 2.0x).',
            0.5,
            2.0,
            0.1
        );
    }

    _addSwitch(group, settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({title, subtitle});
        group.add(row);
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    }

    _addIntSpin(group, settings, key, title, subtitle, min, max, step) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                value: settings.get_int(key),
            }),
        });
        group.add(row);
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    }

    _addDoubleSpin(group, settings, key, title, subtitle, min, max, step) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            digits: 1,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: step,
                value: settings.get_double(key),
            }),
        });
        group.add(row);
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    }
}
