/**
 * ui/insetControlsView.js
 *
 * Single responsibility: sleek, labeled 2-chip companion control bar inside
 * ExpandedView for toggling Nomon Inset and BSP Auto-Tiling.
 * Hidden completely (0px height) when inset@nomon.local is not installed,
 * keeping the ExpandedView header clean and uncluttered.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {shouldShowCompanionCard} from '../logic/expandedSectionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_BAR_HEIGHT = 30;

export class InsetControlsView {
    constructor(tracker, {
        onToggleInset,
        onToggleAutoTile,
        tooltip = null,
    } = {}) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._destroyed = false;
        this._installed = false;
        this._sectionEnabled = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-inset-card',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._insetBtn = this._createChipButton(
            'window-restore-symbolic',
            'Inset',
            'Enable Inset Framing',
            onToggleInset
        );
        this.actor.add_child(this._insetBtn);

        this._autoTileBtn = this._createChipButton(
            'view-grid-symbolic',
            'Auto-Tile',
            'Enable Auto-Tiling',
            onToggleAutoTile
        );
        this.actor.add_child(this._autoTileBtn);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _createChipButton(iconName, labelText, accessibleName, onClick) {
        const content = new St.BoxLayout({
            style_class: 'nomon-island-inset-btn-content',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const icon = new St.Icon({
            style_class: 'nomon-island-inset-icon',
            icon_name: iconName,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const label = new St.Label({
            style_class: 'nomon-island-inset-label',
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        content.add_child(icon);
        content.add_child(label);

        const btn = new St.Button({
            style_class: 'nomon-island-chip nomon-island-inset-btn',
            accessible_name: accessibleName,
            child: content,
            x_expand: true,
            reactive: true,
            can_focus: true,
        });

        this._tracker.connect(btn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(btn) || !btn.reactive)
                return;
            onClick?.();
        });
        this._tooltip?.attach(btn);

        return btn;
    }

    _syncVisibility() {
        const nextVisible = shouldShowCompanionCard({
            available: this._installed,
            enabled: this._sectionEnabled,
        });
        const changed = this.actor.visible !== nextVisible;
        this.actor.visible = nextVisible;
        return changed;
    }

    setSectionEnabled(enabled) {
        if (!this._isAlive())
            return false;

        this._sectionEnabled = Boolean(enabled);
        return this._syncVisibility();
    }

    updateState({installed = false, enabled = false, insetEnabled = undefined, autoTile = false} = {}) {
        if (!this._isAlive())
            return false;

        const isInstalled = Boolean(installed);
        const isInsetEnabled = isInstalled && Boolean(insetEnabled ?? enabled);
        const isAutoTile = isInstalled && Boolean(autoTile);
        this._installed = isInstalled;
        const visibilityChanged = this._syncVisibility();

        if (!isObjectDisposed(this._insetBtn)) {
            this._insetBtn.accessible_name = isInsetEnabled
                ? 'Disable Inset Framing'
                : 'Enable Inset Framing';
            if (isInsetEnabled)
                this._insetBtn.add_style_class_name('nomon-island-inset-btn-active');
            else
                this._insetBtn.remove_style_class_name('nomon-island-inset-btn-active');
        }

        if (!isObjectDisposed(this._autoTileBtn)) {
            this._autoTileBtn.reactive = isInstalled;
            this._autoTileBtn.can_focus = isInstalled;
            this._autoTileBtn.accessible_name = isAutoTile
                ? 'Disable Auto-Tiling'
                : 'Enable Auto-Tiling';

            if (isAutoTile)
                this._autoTileBtn.add_style_class_name('nomon-island-inset-btn-active');
            else
                this._autoTileBtn.remove_style_class_name('nomon-island-inset-btn-active');

            this._autoTileBtn.remove_style_class_name('nomon-island-inset-btn-disabled');
        }

        return visibilityChanged;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, FALLBACK_BAR_HEIGHT, {forWidth});
    }
}
