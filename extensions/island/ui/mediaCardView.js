/**
 * ui/mediaCardView.js
 *
 * Single responsibility: render the expanded media player card (player switcher,
 * cover art, track metadata, raise-window trigger, and capability-aware playback
 * controls) using a narrow injected command interface.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {
    classifyArtUrl,
    computeFallbackArtPalette,
    sanitizeCssUrl,
} from '../logic/artUrlLogic.js';
import {
    canSeekMedia,
    estimatePlaybackPosition,
    formatDuration,
    positionToRatio,
    ratioToPosition,
} from '../logic/mediaSeekLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_ACTIVE_HEIGHT = 70;
const FALLBACK_MULTI_PLAYER_HEIGHT = 96;
const FALLBACK_SEEK_ROW_HEIGHT = 24;

export class MediaCardView {
    constructor(tracker, {
        onPlayPause,
        onNext,
        onPrevious,
        onSelectPlayer,
        onCyclePlayer,
        onRaisePlayer,
        onSeek,
        artLoader = null,
        allowRemoteArt = false,
    } = {}) {
        this._tracker = tracker;
        this._hasPlayer = false;
        this._hasMultiplePlayers = false;
        this._players = [];
        this._activeBusName = null;
        this._lastArtUrl = null;
        this._pendingArtUrl = null;
        this._currentArtUrl = '';
        this._currentTitle = '';
        this._currentArtist = '';
        this._showingFallbackArt = true;
        this._fallbackKey = null;
        this._isVisible = false;
        this._artRequestScope = null;
        this._artLoader = artLoader;
        this._allowRemoteArt = Boolean(allowRemoteArt);

        this._playing = false;
        this._canSeek = false;
        this._seekable = false;
        this._rate = 1.0;
        this._position = 0;
        this._length = null;
        this._positionUpdatedAt = null;
        this._draggingSeek = false;
        this._syncingSeek = false;
        this._seekTimerId = 0;

        this._onSelectPlayer = onSelectPlayer;
        this._onCyclePlayer = onCyclePlayer;
        this._onRaisePlayer = onRaisePlayer;
        this._onSeek = onSeek;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });

        this._card = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-media-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });

        // Compact player switcher row (shown only when >1 active player)
        this._playerRow = new St.BoxLayout({
            style_class: 'nomon-island-media-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        const switchBox = new St.BoxLayout({
            style_class: 'nomon-island-player-switch-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        switchBox.add_child(new St.Icon({
            style_class: 'nomon-island-player-switch-icon',
            icon_name: 'audio-x-generic-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._playerLabel = new St.Label({
            style_class: 'nomon-island-player-switch-label',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._playerLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        switchBox.add_child(this._playerLabel);
        switchBox.add_child(new St.Icon({
            style_class: 'nomon-island-player-switch-chevron',
            icon_name: 'go-next-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._playerSwitchBtn = new St.Button({
            style_class: 'nomon-island-player-switch',
            accessible_name: 'Switch media player',
            child: switchBox,
            reactive: true,
            can_focus: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._tracker.connect(this._playerSwitchBtn, 'clicked', () => this._handleCyclePlayer());
        this._playerRow.add_child(this._playerSwitchBtn);
        this._card.add_child(this._playerRow);

        // Main row: clickable art + metadata area (raises player when supported) + playback controls
        const mainRow = new St.BoxLayout({
            style_class: 'nomon-island-media-main',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const identityRow = new St.BoxLayout({
            style_class: 'nomon-island-media-identity',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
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
        identityRow.add_child(this._artBox);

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
        identityRow.add_child(metaBox);

        this._raiseBtn = new St.Button({
            style_class: 'nomon-island-media-raise-btn',
            accessible_name: 'Open media player',
            child: identityRow,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: false,
            can_focus: false,
        });
        this._tracker.connect(this._raiseBtn, 'clicked', () => {
            if (this._raiseBtn.reactive)
                this._onRaisePlayer?.();
        });
        mainRow.add_child(this._raiseBtn);

        const controls = new St.BoxLayout({
            style_class: 'nomon-island-media-controls',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._prevBtn = this._createControlButton(
            'media-skip-backward-symbolic',
            'Previous track',
            false,
            onPrevious
        );
        controls.add_child(this._prevBtn);
        this._playPauseBtn = this._createControlButton(
            'media-playback-start-symbolic',
            'Play',
            true,
            onPlayPause
        );
        controls.add_child(this._playPauseBtn);
        this._nextBtn = this._createControlButton(
            'media-skip-forward-symbolic',
            'Next track',
            false,
            onNext
        );
        controls.add_child(this._nextBtn);
        mainRow.add_child(controls);

        this._card.add_child(mainRow);

        // Seek bar row (shown only when active player supports seeking with valid length)
        this._seekRow = new St.BoxLayout({
            style_class: 'nomon-island-media-seek-row',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._elapsedLabel = new St.Label({
            style_class: 'nomon-island-media-time nomon-island-media-time-elapsed',
            text: '00:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._seekRow.add_child(this._elapsedLabel);

        this._seekSlider = new Slider(0);
        this._seekSlider.x_expand = true;
        this._seekSlider.y_align = Clutter.ActorAlign.CENTER;
        this._seekSlider.reactive = false;
        this._seekSlider.can_focus = false;
        this._seekSlider.accessible_name = 'Seek playback position';
        this._seekSlider.add_style_class_name('nomon-island-slider');
        this._seekSlider.add_style_class_name('nomon-island-media-seek-slider');

        this._tracker.connect(this._seekSlider, 'drag-begin', () => {
            if (!this._seekable)
                return;
            this._draggingSeek = true;
        });
        this._tracker.connect(this._seekSlider, 'notify::value', () => {
            if (this._syncingSeek || !this._seekable)
                return;
            const targetUs = ratioToPosition(this._seekSlider.value, this._length);
            this._elapsedLabel.text = formatDuration(targetUs);
            if (!this._draggingSeek) {
                this._position = targetUs;
                this._positionUpdatedAt = GLib.get_monotonic_time();
                this._onSeek?.(targetUs);
            }
        });
        this._tracker.connect(this._seekSlider, 'drag-end', () => {
            if (!this._draggingSeek)
                return;
            this._draggingSeek = false;
            if (!this._seekable)
                return;
            const targetUs = ratioToPosition(this._seekSlider.value, this._length);
            this._position = targetUs;
            this._positionUpdatedAt = GLib.get_monotonic_time();
            this._elapsedLabel.text = formatDuration(targetUs);
            this._onSeek?.(targetUs);
        });
        this._seekRow.add_child(this._seekSlider);

        this._durationLabel = new St.Label({
            style_class: 'nomon-island-media-time nomon-island-media-time-total',
            text: '00:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._seekRow.add_child(this._durationLabel);
        this._card.add_child(this._seekRow);

        this._idleNote = new St.Label({
            style_class: 'nomon-island-idle-note',
            text: 'No media playing',
            x_align: Clutter.ActorAlign.START,
            visible: false,
        });

        this.actor.add_child(this._card);
    }

    _handleCyclePlayer() {
        if (this._onCyclePlayer) {
            this._onCyclePlayer();
            return;
        }
        if (this._onSelectPlayer && this._players.length > 1) {
            const idx = this._players.findIndex(p => p.busName === this._activeBusName);
            const next = this._players[(idx + 1) % this._players.length];
            if (next?.busName)
                this._onSelectPlayer(next.busName);
        }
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
        this._tracker.connect(btn, 'clicked', () => {
            if (btn.reactive)
                onClick?.();
        });
        return btn;
    }

    _setControlEnabled(btn, enabled) {
        const active = Boolean(enabled);
        btn.reactive = active;
        btn.can_focus = active;
        if (active)
            btn.remove_style_class_name('nomon-island-ctrl-btn-disabled');
        else
            btn.add_style_class_name('nomon-island-ctrl-btn-disabled');
    }

    _cancelPendingArt() {
        if (this._artRequestScope) {
            this._artRequestScope.dispose();
            this._artRequestScope = null;
        }
    }

    _clearArtDisplay() {
        this._showingFallbackArt = true;
        if (!this._hasPlayer) {
            this._fallbackKey = null;
            this._artBox.set_style(null);
            this._artFallbackIcon.set_style(null);
            this._artFallbackIcon.visible = true;
            return;
        }

        const key = `${this._currentTitle}\0${this._currentArtist}`;
        const palette = computeFallbackArtPalette(this._currentTitle, this._currentArtist);
        this._fallbackKey = key;
        this._artBox.set_style(palette.style);
        this._artFallbackIcon.set_style(`color: ${palette.iconColor};`);
        this._artFallbackIcon.visible = true;
    }

    _applyLocalArtUri(localUri) {
        const safeUrl = sanitizeCssUrl(localUri);
        if (!safeUrl) {
            this._clearArtDisplay();
            return;
        }
        this._showingFallbackArt = false;
        this._fallbackKey = null;
        this._artBox.set_style(`background-image: url('${safeUrl}');`);
        this._artFallbackIcon.visible = false;
    }

    setAllowRemoteArt(enabled) {
        const next = Boolean(enabled);
        if (this._allowRemoteArt === next)
            return;

        this._allowRemoteArt = next;
        if (!this._hasPlayer)
            return;

        this._lastArtUrl = null;
        this._pendingArtUrl = null;
        this._cancelPendingArt();
        this._updateArtwork(this._currentArtUrl);
    }

    isSeeking() {
        return this._draggingSeek;
    }

    _stopSeekTimer() {
        if (this._seekTimerId) {
            this._tracker.removeSource(this._seekTimerId);
            this._seekTimerId = 0;
        }
    }

    _syncSeekTimer() {
        const shouldRun = Boolean(
            !this._tracker.disposed &&
            this._isVisible &&
            this._hasPlayer &&
            this._playing &&
            this._seekable
        );

        if (shouldRun && !this._seekTimerId) {
            this._seekTimerId = this._tracker.timeoutSeconds(1, () => {
                if (this._tracker.disposed ||
                    !this._isVisible ||
                    !this._hasPlayer ||
                    !this._playing ||
                    !this._seekable) {
                    this._seekTimerId = 0;
                    return false;
                }
                if (!this._draggingSeek)
                    this._refreshSeekDisplay();
                return true;
            });
        } else if (!shouldRun && this._seekTimerId) {
            this._stopSeekTimer();
        }
    }

    _refreshSeekDisplay() {
        if (this._tracker.disposed || !isActorAlive(this.actor) || !this._seekable)
            return;

        const posUs = estimatePlaybackPosition({
            positionUs: this._position,
            lengthUs: this._length,
            rate: this._rate,
            playing: this._playing,
            anchorTimeUs: this._positionUpdatedAt,
            nowUs: GLib.get_monotonic_time(),
        });

        const elapsedText = formatDuration(posUs);
        const totalText = formatDuration(this._length);
        if (this._elapsedLabel.text !== elapsedText)
            this._elapsedLabel.text = elapsedText;
        if (this._durationLabel.text !== totalText)
            this._durationLabel.text = totalText;

        this._syncingSeek = true;
        this._seekSlider.value = positionToRatio(posUs, this._length);
        this._syncingSeek = false;
    }

    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this._isVisible === nextVisible)
            return;

        this._isVisible = nextVisible;
        if (!nextVisible)
            this._draggingSeek = false;

        this._syncSeekTimer();
        if (nextVisible && this._seekable)
            this._refreshSeekDisplay();

        if (nextVisible && this._pendingArtUrl !== null) {
            const pendingUrl = this._pendingArtUrl;
            this._pendingArtUrl = null;
            this._updateArtwork(pendingUrl);
        }
    }

    _updateArtwork(rawArtUrl) {
        const normalizedUrl = typeof rawArtUrl === 'string' ? rawArtUrl.trim() : '';
        this._currentArtUrl = normalizedUrl;

        // Cache hit: skip redundant set_style() and network fetches, while
        // refreshing the deterministic fallback tint if track metadata changed.
        if (normalizedUrl === this._lastArtUrl && this._pendingArtUrl === null) {
            if (this._showingFallbackArt &&
                this._fallbackKey !== `${this._currentTitle}\0${this._currentArtist}`)
                this._clearArtDisplay();
            return;
        }

        const kind = classifyArtUrl(normalizedUrl);
        if (kind === 'unsupported') {
            this._lastArtUrl = normalizedUrl;
            this._pendingArtUrl = null;
            this._cancelPendingArt();
            this._clearArtDisplay();
            return;
        }

        // Offline by default: never fetch remote artwork unless opted in
        if (kind === 'remote' && !this._allowRemoteArt) {
            this._lastArtUrl = normalizedUrl;
            this._pendingArtUrl = null;
            this._cancelPendingArt();
            this._clearArtDisplay();
            return;
        }

        // Defer artwork validation/fetches while the media card is hidden
        if (!this._isVisible) {
            if (this._pendingArtUrl === normalizedUrl)
                return;
            this._cancelPendingArt();
            this._lastArtUrl = null;
            this._pendingArtUrl = normalizedUrl;
            this._clearArtDisplay();
            return;
        }

        this._lastArtUrl = normalizedUrl;
        this._pendingArtUrl = null;
        this._cancelPendingArt();

        // Show deterministic fallback until ArtLoader validates/resolves the URI
        this._clearArtDisplay();
        if (!this._artLoader)
            return;

        const requestScope = this._tracker.createScope();
        this._artRequestScope = requestScope;
        const cancellable = requestScope.createCancellable();

        this._artLoader.resolve(normalizedUrl, cancellable)
            .then(localUri => {
                if (this._tracker.disposed || requestScope.disposed || this._lastArtUrl !== normalizedUrl)
                    return;

                if (localUri)
                    this._applyLocalArtUri(localUri);
                else
                    this._clearArtDisplay();
            })
            .catch(() => {
                if (!this._tracker.disposed && !requestScope.disposed && this._lastArtUrl === normalizedUrl)
                    this._clearArtDisplay();
            })
            .finally(() => {
                if (this._artRequestScope === requestScope)
                    this._artRequestScope = null;
                requestScope.dispose();
            });
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._hasPlayer || !this.actor.visible)
            return 0;

        const base = (this._hasMultiplePlayers
            ? FALLBACK_MULTI_PLAYER_HEIGHT
            : FALLBACK_ACTIVE_HEIGHT) +
            (this._seekable ? FALLBACK_SEEK_ROW_HEIGHT : 0);
        return measurePreferredHeight(this.actor, base, {forWidth});
    }

    updateMedia({
        hasPlayer,
        activeBusName = null,
        identity = '',
        playing = false,
        status = 'Stopped',
        title = '',
        artist = '',
        artUrl = '',
        canGoNext = true,
        canGoPrevious = true,
        canPlay = true,
        canPause = true,
        canSeek = false,
        canRaise = false,
        rate = 1.0,
        position = null,
        length = null,
        positionUpdatedAt = null,
        players = [],
    }) {
        const nextHasPlayer = Boolean(hasPlayer);
        const visibilityChanged = this._hasPlayer !== nextHasPlayer;
        const prevMultiplePlayers = this._hasMultiplePlayers;
        const prevSeekable = this._seekable;
        this._hasPlayer = nextHasPlayer;
        this._players = Array.isArray(players) ? players : [];
        this._activeBusName = activeBusName;
        this._hasMultiplePlayers = this._hasPlayer && this._players.length > 1;
        const multiPlayerChanged = prevMultiplePlayers !== this._hasMultiplePlayers;

        this.actor.visible = this._hasPlayer;
        this._card.visible = this._hasPlayer;
        this._idleNote.visible = false;

        if (!this._hasPlayer) {
            this._playerRow.visible = false;
            this._seekRow.visible = false;
            this._seekSlider.reactive = false;
            this._seekSlider.can_focus = false;
            this._playing = false;
            this._canSeek = false;
            this._seekable = false;
            this._position = 0;
            this._length = null;
            this._positionUpdatedAt = null;
            this._draggingSeek = false;
            this._stopSeekTimer();
            this._cancelPendingArt();
            this._pendingArtUrl = null;
            this._currentArtUrl = '';
            this._currentTitle = '';
            this._currentArtist = '';
            if (this._lastArtUrl !== null || this._fallbackKey !== null) {
                this._lastArtUrl = null;
                this._clearArtDisplay();
            }
            return visibilityChanged || prevSeekable;
        }

        // Player switcher row
        this._playerRow.visible = this._hasMultiplePlayers;
        if (this._hasMultiplePlayers) {
            const activeIdx = Math.max(0, this._players.findIndex(p => p.busName === activeBusName));
            const labelName = identity || this._players[activeIdx]?.identity || 'Player';
            const nextPlayerText = `${labelName} (${activeIdx + 1}/${this._players.length})`;
            if (this._playerLabel.text !== nextPlayerText)
                this._playerLabel.text = nextPlayerText;
            this._playerSwitchBtn.accessible_name = `Switch media player (${nextPlayerText})`;
        }

        // Raise player affordance on art + metadata area
        const raisable = Boolean(canRaise);
        this._raiseBtn.reactive = raisable;
        this._raiseBtn.can_focus = raisable;
        this._raiseBtn.accessible_name = identity ? `Open ${identity}` : 'Open media player';
        if (raisable)
            this._raiseBtn.add_style_class_name('nomon-island-media-raisable');
        else
            this._raiseBtn.remove_style_class_name('nomon-island-media-raisable');

        const nextTitle = title || 'Media';
        if (this._titleLabel.text !== nextTitle)
            this._titleLabel.text = nextTitle;
        const nextArtist = artist || status || '';
        if (this._artistLabel.text !== nextArtist)
            this._artistLabel.text = nextArtist;
        const nextArtistVisible = Boolean(nextArtist);
        const artistVisibleChanged = this._artistLabel.visible !== nextArtistVisible;
        this._artistLabel.visible = nextArtistVisible;

        this._currentTitle = typeof title === 'string' ? title.trim() : '';
        this._currentArtist = typeof artist === 'string' ? artist.trim() : '';

        // Capability-aware playback controls
        const canTogglePlayback = playing ? canPause !== false : canPlay !== false;
        this._playPauseBtn._icon.icon_name = playing
            ? 'media-playback-pause-symbolic'
            : 'media-playback-start-symbolic';
        this._playPauseBtn.accessible_name = playing ? 'Pause' : 'Play';
        this._setControlEnabled(this._prevBtn, canGoPrevious !== false);
        this._setControlEnabled(this._playPauseBtn, canTogglePlayback);
        this._setControlEnabled(this._nextBtn, canGoNext !== false);

        // Seek bar state & local position anchor
        this._playing = Boolean(playing);
        this._canSeek = Boolean(canSeek);
        this._rate = typeof rate === 'number' && Number.isFinite(rate) ? rate : 1.0;
        this._length = typeof length === 'number' && Number.isFinite(length) && length > 0 ? length : null;
        this._position = typeof position === 'number' && Number.isFinite(position) && position >= 0 ? position : 0;
        this._positionUpdatedAt = typeof positionUpdatedAt === 'number' && Number.isFinite(positionUpdatedAt)
            ? positionUpdatedAt
            : GLib.get_monotonic_time();

        const nextSeekable = canSeekMedia({canSeek: this._canSeek, length: this._length});
        const seekableChanged = prevSeekable !== nextSeekable;
        this._seekable = nextSeekable;
        this._seekRow.visible = nextSeekable;
        this._seekSlider.reactive = nextSeekable;
        this._seekSlider.can_focus = nextSeekable;
        this._seekSlider.accessible_name = nextSeekable
            ? `Seek ${nextTitle}`
            : 'Seek playback position';

        if (!nextSeekable)
            this._draggingSeek = false;
        else if (!this._draggingSeek)
            this._refreshSeekDisplay();

        this._syncSeekTimer();

        this._updateArtwork(artUrl);
        if (seekableChanged)
            return true;
        return visibilityChanged || multiPlayerChanged || artistVisibleChanged;
    }
}
