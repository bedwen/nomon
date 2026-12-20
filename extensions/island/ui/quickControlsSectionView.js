/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls bar inside ExpandedView
 * providing instant volume slider, mute toggle, and percentage readout
 * without opening Quick Settings.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ROW_HEIGHT = 42;

export class QuickControlsSectionView {
    constructor(tracker, {onVolumeChange, onToggleMute}) {
        this._tracker = tracker;
        this._syncingFromService = false;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-quick-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._muteIcon = new St.Icon({
            style_class: 'nomon-island-quick-icon',
            icon_name: 'audio-volume-medium-symbolic',
        });
        this._muteBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn',
            accessible_name: 'Toggle mute',
            child: this._muteIcon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(this._muteBtn, 'clicked', () => onToggleMute?.());
        this.actor.add_child(this._muteBtn);

        this._slider = new Slider(0);
        this._slider.x_expand = true;
        this._slider.y_align = Clutter.ActorAlign.CENTER;
        this._slider.accessible_name = 'Volume';
        this._slider.add_style_class_name('nomon-island-slider');
        this._tracker.connect(this._slider, 'notify::value', () => {
            if (this._syncingFromService)
                return;
            onVolumeChange?.(this._slider.value);
        });
        this.actor.add_child(this._slider);

        this._pctLabel = new St.Label({
            style_class: 'nomon-island-quick-pct',
            text: '0%',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.add_child(this._pctLabel);
    }

    updateVolume({available, level, percentage, iconName}) {
        this._muteBtn.reactive = available;
        this._slider.reactive = available;
        this._muteIcon.icon_name = iconName;
        this._muteBtn.accessible_name = !available
            ? 'Toggle mute'
            : iconName === 'audio-volume-muted-symbolic'
                ? 'Unmute audio'
                : 'Mute audio';
        this._pctLabel.text = `${percentage}%`;

        this._syncingFromService = true;
        this._slider.value = level;
        this._syncingFromService = false;
    }

    setSectionEnabled(enabled) {
        if (this._destroyed || !isActorAlive(this.actor))
            return false;

        const nextVisible = Boolean(enabled);
        const changed = this.actor.visible !== nextVisible;
        this.actor.visible = nextVisible;
        return changed;
    }

    getPreferredHeight(forWidth = -1) {
        if (this._destroyed || !isActorAlive(this.actor) || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, FALLBACK_ROW_HEIGHT, {forWidth});
    }
}
