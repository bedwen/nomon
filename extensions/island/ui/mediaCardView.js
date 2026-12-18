/**
 * ui/mediaCardView.js
 *
 * Single responsibility: render the expanded media player card (cover art,
 * track metadata, and playback controls) using a narrow injected command interface.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

const FALLBACK_ACTIVE_HEIGHT = 70;
const FALLBACK_IDLE_HEIGHT = 28;

function getScaleFactor() {
    const factor = St.ThemeContext.get_for_stage(global.stage)?.scale_factor;
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export class MediaCardView {
    constructor(tracker, {onPlayPause, onNext, onPrevious}) {
        this._tracker = tracker;
        this._hasPlayer = false;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._card = new St.BoxLayout({
            style_class: 'nomon-island-media-card',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._artBox = new St.Bin({
            style_class: 'nomon-island-art',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._artFallbackIcon = new St.Icon({
            style_class: 'nomon-island-art-icon',
            icon_name: 'audio-x-generic-symbolic',
        });
        this._artBox.set_child(this._artFallbackIcon);
        this._card.add_child(this._artBox);

        const metaBox = new St.BoxLayout({
            style_class: 'nomon-island-media-meta',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLabel = new St.Label({
            style_class: 'nomon-island-media-title',
            text: '',
        });
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._artistLabel = new St.Label({
            style_class: 'nomon-island-media-artist',
            text: '',
        });
        this._artistLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        metaBox.add_child(this._titleLabel);
        metaBox.add_child(this._artistLabel);
        this._card.add_child(metaBox);

        const controls = new St.BoxLayout({
            style_class: 'nomon-island-media-controls',
            y_align: Clutter.ActorAlign.CENTER,
        });
        controls.add_child(this._createControlButton(
            'media-skip-backward-symbolic',
            'Previous track',
            false,
            onPrevious
        ));
        this._playPauseBtn = this._createControlButton(
            'media-playback-start-symbolic',
            'Play',
            true,
            onPlayPause
        );
        controls.add_child(this._playPauseBtn);
        controls.add_child(this._createControlButton(
            'media-skip-forward-symbolic',
            'Next track',
            false,
            onNext
        ));
        this._card.add_child(controls);

        this._idleNote = new St.Label({
            style_class: 'nomon-island-idle-note',
            text: 'No media playing',
            x_align: Clutter.ActorAlign.START,
        });

        this.actor.add_child(this._card);
        this.actor.add_child(this._idleNote);
    }

    _createControlButton(iconName, accessibleName, primary, onClick) {
        const icon = new St.Icon({
            style_class: 'nomon-island-ctrl-icon',
            icon_name: iconName,
        });
        const btn = new St.Button({
            style_class: primary
                ? 'nomon-island-ctrl-btn nomon-island-ctrl-btn-primary'
                : 'nomon-island-ctrl-btn',
            accessible_name: accessibleName,
            child: icon,
            reactive: true,
            can_focus: true,
        });
        btn._icon = icon;
        this._tracker.connect(btn, 'clicked', () => onClick?.());
        return btn;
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

        const base = this._hasPlayer ? FALLBACK_ACTIVE_HEIGHT : FALLBACK_IDLE_HEIGHT;
        return Math.round(base * getScaleFactor());
    }

    updateMedia({hasPlayer, playing, status, title, artist, artUrl}) {
        this._hasPlayer = Boolean(hasPlayer);
        this._card.visible = this._hasPlayer;
        this._idleNote.visible = !this._hasPlayer;

        if (!this._hasPlayer)
            return;

        this._titleLabel.text = title || 'Media';
        this._artistLabel.text = artist || status || '';
        this._artistLabel.visible = Boolean(this._artistLabel.text);
        this._playPauseBtn._icon.icon_name = playing
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._playPauseBtn.accessible_name = playing ? 'Pause' : 'Play';

        if (artUrl && artUrl.startsWith('file://')) {
            const safeUrl = artUrl.replace(/'/g, '%27');
            this._artBox.set_style(`background-image: url('${safeUrl}');`);
            this._artFallbackIcon.visible = false;
        } else {
            this._artBox.set_style(null);
            this._artFallbackIcon.visible = true;
        }
    }
}
