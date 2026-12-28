/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls bar inside ExpandedView
 * providing instant volume and screen brightness sliders in a single compact
 * row. Supports showing both side-by-side, either one full-width, or hiding
 * the entire row when disabled (with brightness auto-hiding if unsupported).
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {DEFAULT_OUTPUT_ICON} from '../logic/audioOutputLogic.js';
import {computeQuickControlsLayout} from '../logic/expandedSectionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ROW_HEIGHT = 42;
const FALLBACK_DRAWER_HEADER_GAP = 10;
const FALLBACK_DRAWER_ITEM_HEIGHT = 32;
const DEFAULT_BRIGHTNESS_ICON = 'display-brightness-symbolic';

export class QuickControlsSectionView {
    constructor(tracker, {
        onVolumeChange,
        onToggleMute,
        onBrightnessChange,
        onSelectOutput,
        onOutputDrawerChanged,
    }) {
        this._tracker = tracker;
        this._onSelectOutput = onSelectOutput;
        this._onOutputDrawerChanged = onOutputDrawerChanged;
        this._syncingVolume = false;
        this._syncingBrightness = false;
        this._volumeEnabled = true;
        this._brightnessEnabled = false;
        this._brightnessAvailable = false;
        this._splitMode = false;
        this._destroyed = false;

        this._outputs = [];
        this._activeOutputId = null;
        this._activeOutputName = '';
        this._activeOutputIcon = DEFAULT_OUTPUT_ICON;
        this._outputDrawerExpanded = false;
        this._drawerItemsScope = null;
        this._lastOutputsKey = '';

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-quick-row',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
            this._disposeDrawerItems();
        });

        this._controlsRow = new St.BoxLayout({
            style_class: 'nomon-island-quick-controls-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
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

        this._outputToggleIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon nomon-island-output-toggle-icon',
            icon_name: DEFAULT_OUTPUT_ICON,
        });
        this._outputToggleBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn nomon-island-quick-btn nomon-island-output-toggle-btn',
            accessible_name: 'Switch audio output device',
            child: this._outputToggleIcon,
            reactive: false,
            can_focus: false,
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._outputToggleBtn, 'clicked', () => this._toggleOutputDrawer());
        this._volumeGroup.add_child(this._outputToggleBtn);
        this._controlsRow.add_child(this._volumeGroup);

        // Divider shown only when both Volume and Brightness are visible
        this._divider = new St.Widget({
            style_class: 'nomon-island-quick-divider',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._controlsRow.add_child(this._divider);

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
        this._controlsRow.add_child(this._brightnessGroup);

        this.actor.add_child(this._controlsRow);

        // Collapsible inline audio output device list drawer directly beneath the volume row
        this._outputDrawer = new St.BoxLayout({
            style_class: 'nomon-island-audio-drawer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this.actor.add_child(this._outputDrawer);

        this._syncLayout();
    }

    _disposeDrawerItems() {
        if (this._drawerItemsScope) {
            this._drawerItemsScope.dispose();
            this._drawerItemsScope = null;
        }
        if (isActorAlive(this._outputDrawer))
            this._outputDrawer.destroy_all_children();
    }

    _syncOutputToggleAccessibleName() {
        if (!isActorAlive(this._outputToggleBtn))
            return;
        const devicePart = this._activeOutputName ? `: ${this._activeOutputName}` : '';
        this._outputToggleBtn.accessible_name = this._outputDrawerExpanded
            ? `Hide audio output devices (current${devicePart})`
            : `Show audio output devices (current${devicePart})`;
    }

    _toggleOutputDrawer() {
        if (this._destroyed || !isActorAlive(this.actor))
            return;
        if (!this._volumeEnabled || this._outputs.length < 2)
            return;

        this._outputDrawerExpanded = !this._outputDrawerExpanded;
        this._outputDrawer.visible = this._outputDrawerExpanded;
        if (this._outputDrawerExpanded)
            this._outputToggleBtn.add_style_class_name('nomon-island-output-toggle-btn-active');
        else
            this._outputToggleBtn.remove_style_class_name('nomon-island-output-toggle-btn-active');

        this._syncOutputToggleAccessibleName();
        this._onOutputDrawerChanged?.(this._outputDrawerExpanded);
    }

    collapseOutputDrawer({notify = false} = {}) {
        if (!this._outputDrawerExpanded)
            return false;

        this._outputDrawerExpanded = false;
        if (!this._destroyed && isActorAlive(this._outputDrawer))
            this._outputDrawer.visible = false;
        if (!this._destroyed && isActorAlive(this._outputToggleBtn)) {
            this._outputToggleBtn.remove_style_class_name('nomon-island-output-toggle-btn-active');
            this._syncOutputToggleAccessibleName();
        }
        if (notify)
            this._onOutputDrawerChanged?.(false);
        return true;
    }

    setVisible(visible) {
        if (!visible)
            this.collapseOutputDrawer({notify: false});
    }

    _rebuildOutputDrawer() {
        if (this._destroyed || !isActorAlive(this._outputDrawer))
            return;

        this._disposeDrawerItems();
        if (this._outputs.length < 2)
            return;

        this._drawerItemsScope = this._tracker.createScope();
        for (const device of this._outputs) {
            const isActive = Boolean(device.active);
            const rowContent = new St.BoxLayout({
                style_class: 'nomon-island-audio-device-row',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-icon',
                icon_name: device.iconName || DEFAULT_OUTPUT_ICON,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nameLabel = new St.Label({
                style_class: 'nomon-island-audio-device-label',
                text: device.name,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            rowContent.add_child(nameLabel);
            rowContent.add_child(new St.Icon({
                style_class: 'nomon-island-audio-device-check',
                icon_name: 'object-select-symbolic',
                y_align: Clutter.ActorAlign.CENTER,
                visible: isActive,
            }));

            const btn = new St.Button({
                style_class: isActive
                    ? 'nomon-island-audio-device-btn nomon-island-audio-device-btn-active'
                    : 'nomon-island-audio-device-btn',
                accessible_name: isActive
                    ? `${device.name} (active audio output)`
                    : `Switch audio output to ${device.name}`,
                child: rowContent,
                reactive: true,
                can_focus: true,
                x_expand: true,
            });
            this._drawerItemsScope.connect(btn, 'clicked', () => {
                this._onSelectOutput?.(device.id);
                this.collapseOutputDrawer({notify: true});
            });
            this._outputDrawer.add_child(btn);
        }
    }

    _syncLayout() {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const layout = computeQuickControlsLayout({
            volumeEnabled: this._volumeEnabled,
            brightnessEnabled: this._brightnessEnabled,
            brightnessAvailable: this._brightnessAvailable,
        });

        let drawerCollapsed = false;
        if (!layout.showVolume && this._outputDrawerExpanded)
            drawerCollapsed = this.collapseOutputDrawer({notify: false});

        const changed =
            this.actor.visible !== layout.visible ||
            this._volumeGroup.visible !== layout.showVolume ||
            this._brightnessGroup.visible !== layout.showBrightness ||
            this._splitMode !== layout.split ||
            drawerCollapsed;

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

    updateVolume({
        available,
        level,
        percentage,
        iconName,
        activeOutputId = null,
        activeOutputName = '',
        activeOutputIcon = DEFAULT_OUTPUT_ICON,
        outputs = [],
    }) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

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

        const prevOutputCount = this._outputs.length;
        const nextOutputs = Array.isArray(outputs) ? outputs : [];
        const hasMultiple = Boolean(available) && nextOutputs.length >= 2;
        this._outputs = nextOutputs;
        this._activeOutputId = activeOutputId;
        this._activeOutputName = activeOutputName || '';
        this._activeOutputIcon = activeOutputIcon || DEFAULT_OUTPUT_ICON;

        this._outputToggleIcon.icon_name = this._activeOutputIcon;
        this._outputToggleBtn.visible = hasMultiple;
        this._outputToggleBtn.reactive = hasMultiple;
        this._outputToggleBtn.can_focus = hasMultiple;
        this._syncOutputToggleAccessibleName();

        let layoutChanged = false;
        if (!hasMultiple && this._outputDrawerExpanded)
            layoutChanged = this.collapseOutputDrawer({notify: false});

        const outputsKey = nextOutputs
            .map(d => `${d.id}:${d.name}:${d.iconName}:${d.active ? 1 : 0}`)
            .join('|');
        if (outputsKey !== this._lastOutputsKey) {
            this._lastOutputsKey = outputsKey;
            this._rebuildOutputDrawer();
            if (this._outputDrawerExpanded && prevOutputCount !== nextOutputs.length)
                layoutChanged = true;
        }

        return layoutChanged;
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

        const fallback = this._outputDrawerExpanded && this._outputDrawer.visible
            ? FALLBACK_ROW_HEIGHT + FALLBACK_DRAWER_HEADER_GAP +
                this._outputs.length * FALLBACK_DRAWER_ITEM_HEIGHT
            : FALLBACK_ROW_HEIGHT;
        return measurePreferredHeight(this.actor, fallback, {forWidth});
    }
}
