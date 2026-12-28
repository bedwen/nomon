/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls bar inside ExpandedView
 * providing instant volume and screen brightness sliders in a single compact
 * row. Supports showing both side-by-side, either one full-width, or hiding
 * the entire row when disabled (with brightness auto-hiding if unsupported).
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {computeQuickControlsLayout} from '../logic/expandedSectionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ROW_HEIGHT = 42;
const DEFAULT_BRIGHTNESS_ICON = 'display-brightness-symbolic';

export class QuickControlsSectionView {
    constructor(tracker, {onVolumeChange, onToggleMute, onBrightnessChange}) {
        this._tracker = tracker;
        this._syncingVolume = false;
        this._syncingBrightness = false;
        this._volumeEnabled = true;
        this._brightnessEnabled = false;
        this._brightnessAvailable = false;
        this._splitMode = false;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-quick-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        // Volume group
        this._volumeGroup = new St.BoxLayout({
            style_class: 'nomon-island-quick-group',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._muteIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon',
            icon_name: 'audio-volume-medium-symbolic',
        });
        this._muteBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-btn',
            accessible_name: 'Toggle mute',
            child: this._muteIcon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._muteBtn, 'clicked', () => onToggleMute?.());
        this._volumeGroup.add_child(this._muteBtn);

        this._slider = new Slider(0);
        this._slider.x_expand = true;
        this._slider.y_align = Clutter.ActorAlign.CENTER;
        this._slider.accessible_name = 'Volume';
        this._slider.add_style_class_name('nomon-island-slider');
        this._tracker.connect(this._slider, 'notify::value', () => {
            if (this._syncingVolume)
                return;
            onVolumeChange?.(this._slider.value);
        });
        this._volumeGroup.add_child(this._slider);

        this._pctLabel = new St.Label({
            style_class: 'nomon-island-quick-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._volumeGroup.add_child(this._pctLabel);
        this.actor.add_child(this._volumeGroup);

        // Divider shown only when both Volume and Brightness are visible
        this._divider = new St.Widget({
            style_class: 'nomon-island-quick-divider',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this.actor.add_child(this._divider);

        // Brightness group
        this._brightnessGroup = new St.BoxLayout({
            style_class: 'nomon-island-quick-group',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._brightnessIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-quick-brightness-icon',
            icon_name: DEFAULT_BRIGHTNESS_ICON,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessIconBin = new St.Bin({
            style_class: 'nomon-island-quick-icon-bin',
            child: this._brightnessIcon,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessGroup.add_child(this._brightnessIconBin);

        this._brightnessSlider = new Slider(0);
        this._brightnessSlider.x_expand = true;
        this._brightnessSlider.y_align = Clutter.ActorAlign.CENTER;
        this._brightnessSlider.accessible_name = 'Brightness';
        this._brightnessSlider.add_style_class_name('nomon-island-slider');
        this._tracker.connect(this._brightnessSlider, 'notify::value', () => {
            if (this._syncingBrightness)
                return;
            onBrightnessChange?.(this._brightnessSlider.value);
        });
        this._brightnessGroup.add_child(this._brightnessSlider);

        this._brightnessPctLabel = new St.Label({
            style_class: 'nomon-island-quick-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._brightnessGroup.add_child(this._brightnessPctLabel);
        this.actor.add_child(this._brightnessGroup);

        this._syncLayout();
    }

    _syncLayout() {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const layout = computeQuickControlsLayout({
            volumeEnabled: this._volumeEnabled,
            brightnessEnabled: this._brightnessEnabled,
            brightnessAvailable: this._brightnessAvailable,
        });

        const changed =
            this.actor.visible !== layout.visible ||
            this._volumeGroup.visible !== layout.showVolume ||
            this._brightnessGroup.visible !== layout.showBrightness ||
            this._splitMode !== layout.split;

        this._volumeGroup.visible = layout.showVolume;
        this._brightnessGroup.visible = layout.showBrightness;
        this._divider.visible = layout.split;
        this.actor.visible = layout.visible;
        this._splitMode = layout.split;

        if (layout.split)
            this.actor.add_style_class_name('nomon-island-quick-row-split');
        else
            this.actor.remove_style_class_name('nomon-island-quick-row-split');

        return changed;
    }

    updateVolume({available, level, percentage, iconName}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return;

        this._muteBtn.reactive = available;
        this._slider.reactive = available;
        this._muteIcon.icon_name = iconName;
        this._muteBtn.accessible_name = !available
            ? 'Toggle mute'
            : iconName === 'audio-volume-muted-symbolic'
                ? 'Unmute audio'
                : 'Mute audio';
        this._pctLabel.text = `${percentage}%`;

        this._syncingVolume = true;
        this._slider.value = level;
        this._syncingVolume = false;
    }

    updateBrightness({available, level = 0, percentage = 0, iconName = DEFAULT_BRIGHTNESS_ICON} = {}) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const isAvailable = Boolean(available);
        this._brightnessAvailable = isAvailable;
        this._brightnessSlider.reactive = isAvailable;
        this._brightnessIcon.icon_name = iconName || DEFAULT_BRIGHTNESS_ICON;
        this._brightnessPctLabel.text = `${percentage}%`;

        this._syncingBrightness = true;
        this._brightnessSlider.value = level;
        this._syncingBrightness = false;

        return this._syncLayout();
    }

    setControlsEnabled({volume, brightness} = {}) {
        if (volume !== undefined)
            this._volumeEnabled = Boolean(volume);
        if (brightness !== undefined)
            this._brightnessEnabled = Boolean(brightness);
        return this._syncLayout();
    }

    setSectionEnabled(enabled) {
        this._volumeEnabled = Boolean(enabled);
        return this._syncLayout();
    }

    getPreferredHeight(forWidth = -1) {
        if (this._destroyed || !isActorAlive(this.actor) || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, FALLBACK_ROW_HEIGHT, {forWidth});
    }
}
