/**
 * ui/quickControlsSectionView.js
 *
 * Single responsibility: pluggable quick controls bar inside ExpandedView
 * providing instant volume slider, mute toggle, percentage readout, and
 * one-click screenshot access without opening Quick Settings.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

const FALLBACK_ROW_HEIGHT = 42;

function getScaleFactor() {
    const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export class QuickControlsSectionView {
    constructor(tracker, {onVolumeChange, onToggleMute, onScreenshot}) {
        this._tracker = tracker;
        this._syncingFromService = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-quick-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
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

        const screenshotBtn = new St.Button({
            style_class: 'nomon-island-ctrl-btn',
            accessible_name: 'Take screenshot',
            child: new St.Icon({
                style_class: 'nomon-island-quick-icon',
                icon_name: 'camera-photo-symbolic',
            }),
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(screenshotBtn, 'clicked', () => onScreenshot?.());
        this.actor.add_child(screenshotBtn);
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

    getPreferredHeight(forWidth = -1) {
        if (this.actor?.get_stage?.()) {
            try {
                const [, natHeight] = this.actor.get_preferred_height(forWidth);
                if (Number.isFinite(natHeight) && natHeight > 0)
                    return Math.ceil(natHeight);
            } catch {
                // Fall back to scale-aware estimate below
            }
        }

        return Math.round(FALLBACK_ROW_HEIGHT * getScaleFactor());
    }
}
