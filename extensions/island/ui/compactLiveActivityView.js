/**
 * ui/compactLiveActivityView.js
 *
 * Single responsibility: render and update the live activity pills (active
 * screen recording badge and optional integrated Focus countdown pill) inside
 * CompactView, keeping CompactView focused on reorderable info/quick modules.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {formatTimeRemaining} from '../lib/shared/focusTimerLogic.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {isActorAlive} from './viewUtils.js';

const FOCUS_INTEGRATED_EXTRA_WIDTH = 66;

export class CompactLiveActivityView {
    constructor(tracker, {onStopRecording, onFocusToggle} = {}) {
        this._recVisible = false;
        this._recTextLength = 0;
        this._focusVisible = false;
        this._focusTextLength = 0;
        this._destroyed = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-live-activity',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        // Live screen recording pill (always kept accessible outside clickActor)
        const recBox = new St.BoxLayout({
            style_class: 'nomon-island-rec-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._recLabel = new St.Label({
            style_class: 'nomon-island-rec-label',
            text: '0:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._recLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        recBox.add_child(this._recLabel);
        recBox.add_child(new St.Icon({
            style_class: 'nomon-island-rec-icon',
            icon_name: 'screencast-stop-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._recBtn = new St.Button({
            style_class: 'nomon-island-rec-btn',
            accessible_name: 'Stop screen recording',
            child: recBox,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._recBtn, 'clicked', () => onStopRecording?.());
        this.actor.add_child(this._recBtn);

        // Optional integrated Focus countdown pill (shown only in integrated mode when active)
        const focusBox = new St.BoxLayout({
            style_class: 'nomon-island-focus-pill-content',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusDot = new St.Widget({
            style_class: 'nomon-island-focus-pill-dot',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusLabel = new St.Label({
            style_class: 'nomon-island-focus-pill-label',
            text: '25:00',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._focusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        focusBox.add_child(this._focusDot);
        focusBox.add_child(this._focusLabel);
        this._focusBtn = new St.Button({
            style_class: 'nomon-island-focus-pill-btn',
            accessible_name: 'Toggle focus timer',
            child: focusBox,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        tracker.connect(this._focusBtn, 'clicked', () => onFocusToggle?.());
        this.actor.add_child(this._focusBtn);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    get focusButton() {
        return this._focusBtn;
    }

    get recButton() {
        return this._recBtn;
    }

    getExtraWidth() {
        return this._focusVisible ? FOCUS_INTEGRATED_EXTRA_WIDTH : 0;
    }

    get hasVisibleContent() {
        return this._recVisible || this._focusVisible;
    }

    _syncContainerVisibility() {
        if (!this._isAlive())
            return;
        this.actor.visible = this.hasVisibleContent;
    }

    updateFocus({
        available = false,
        displayMode = 'companion',
        status = 'idle',
        phase = 'focus',
        remainingSec = 0,
    } = {}) {
        if (!this._isAlive() || isObjectDisposed(this._focusBtn))
            return false;

        const nextVisible = Boolean(
            available &&
            displayMode === 'integrated' &&
            (status === 'running' || status === 'paused')
        );
        const visChanged = this._focusVisible !== nextVisible;
        this._focusVisible = nextVisible;
        this._focusBtn.visible = nextVisible;
        this._syncContainerVisibility();

        if (!nextVisible)
            return visChanged;

        const text = formatTimeRemaining(remainingSec);
        const lenChanged = text.length !== this._focusTextLength;
        this._focusTextLength = text.length;
        this._focusLabel.text = text;

        if (status === 'paused')
            this._focusBtn.add_style_class_name('nomon-island-focus-pill-paused');
        else
            this._focusBtn.remove_style_class_name('nomon-island-focus-pill-paused');

        if (phase !== 'focus')
            this._focusDot.add_style_class_name('nomon-island-focus-pill-dot-break');
        else
            this._focusDot.remove_style_class_name('nomon-island-focus-pill-dot-break');

        return visChanged || lenChanged;
    }

    updateRecording({recording, elapsedText}) {
        if (!this._isAlive() || isObjectDisposed(this._recBtn))
            return false;

        const nextVisible = Boolean(recording);
        const nextText = nextVisible ? (elapsedText ?? '') : '';
        const changed =
            this._recVisible !== nextVisible ||
            this._recTextLength !== nextText.length;

        this._recVisible = nextVisible;
        this._recTextLength = nextText.length;
        this._recBtn.visible = nextVisible;
        this._syncContainerVisibility();
        if (nextVisible)
            this._recLabel.text = nextText;
        return changed;
    }
}
