/**
 * ui/miniQuickActionsView.js
 *
 * Single responsibility: symmetric half-width Mini Quick Actions card placed
 * beside the Workspaces card in ExpandedView, providing compact one-click icon
 * buttons for Do Not Disturb, Night Light, Screenshot, and Screen Lock with
 * active-state visual feedback and full accessibility.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    resolveDndActionPresentation,
    resolveKeepAwakeActionPresentation,
    resolveLockScreenActionPresentation,
    resolveNightLightActionPresentation,
    resolveScreenshotActionPresentation,
} from './miniQuickActionsLogic.js';
import {isActorAlive, measurePreferredHeight} from './viewUtils.js';

const FALLBACK_CARD_HEIGHT = 40;

export class MiniQuickActionsView {
    constructor(tracker, {
        onToggleDnd,
        onToggleNightLight,
        onToggleKeepAwake,
        onScreenshot,
        onLockScreen,
        tooltip = null,
    } = {}) {
        this._tracker = tracker;
        this._tooltip = tooltip;
        this._destroyed = false;
        this._sectionEnabled = true;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-mini-actions-card',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            clip_to_allocation: true,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        this._buttonsBox = new St.BoxLayout({
            style_class: 'nomon-island-mini-actions-box',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.add_child(this._buttonsBox);

        const initialDnd = resolveDndActionPresentation({available: false, enabled: false});
        this._dndIcon = new St.Icon({
            style_class: 'nomon-island-mini-action-icon',
            icon_name: initialDnd.iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dndBtn = this._createButton(this._dndIcon, initialDnd.accessibleName, onToggleDnd);
        this._buttonsBox.add_child(this._dndBtn);

        const initialNightLight = resolveNightLightActionPresentation({available: false, enabled: false});
        this._nightLightIcon = new St.Icon({
            style_class: 'nomon-island-mini-action-icon',
            icon_name: initialNightLight.iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._nightLightBtn = this._createButton(
            this._nightLightIcon,
            initialNightLight.accessibleName,
            onToggleNightLight
        );
        this._buttonsBox.add_child(this._nightLightBtn);

        const initialKeepAwake = resolveKeepAwakeActionPresentation({available: false, enabled: false});
        this._keepAwakeIcon = new St.Icon({
            style_class: 'nomon-island-mini-action-icon',
            icon_name: initialKeepAwake.iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._keepAwakeBtn = this._createButton(
            this._keepAwakeIcon,
            initialKeepAwake.accessibleName,
            onToggleKeepAwake
        );
        this._buttonsBox.add_child(this._keepAwakeBtn);

        const screenshotSpec = resolveScreenshotActionPresentation();
        this._screenshotIcon = new St.Icon({
            style_class: 'nomon-island-mini-action-icon',
            icon_name: screenshotSpec.iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._screenshotBtn = this._createButton(
            this._screenshotIcon,
            screenshotSpec.accessibleName,
            onScreenshot
        );
        this._buttonsBox.add_child(this._screenshotBtn);

        const lockScreenSpec = resolveLockScreenActionPresentation();
        this._lockScreenIcon = new St.Icon({
            style_class: 'nomon-island-mini-action-icon',
            icon_name: lockScreenSpec.iconName,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._lockScreenBtn = this._createButton(
            this._lockScreenIcon,
            lockScreenSpec.accessibleName,
            onLockScreen
        );
        this._buttonsBox.add_child(this._lockScreenBtn);

        this._applyButtonState(this._dndBtn, this._dndIcon, initialDnd);
        this._applyButtonState(this._nightLightBtn, this._nightLightIcon, initialNightLight);
        this._applyButtonState(this._keepAwakeBtn, this._keepAwakeIcon, initialKeepAwake);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _createButton(icon, accessibleName, onClick) {
        const btn = new St.Button({
            style_class: 'nomon-island-mini-action-btn',
            accessible_name: accessibleName,
            child: icon,
            reactive: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._tracker.connect(btn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(btn) || !btn.reactive)
                return;
            onClick?.();
        });
        this._tooltip?.attach(btn);
        return btn;
    }

    _applyButtonState(btn, icon, presentation) {
        if (!this._isAlive() || isObjectDisposed(btn) || isObjectDisposed(icon))
            return;

        icon.icon_name = presentation.iconName;
        btn.accessible_name = presentation.accessibleName;
        btn.reactive = presentation.reactive;
        btn.can_focus = presentation.reactive;
        btn.checked = Boolean(presentation.active);

        if (presentation.active)
            btn.add_style_class_name('nomon-island-mini-action-btn-active');
        else
            btn.remove_style_class_name('nomon-island-mini-action-btn-active');

        if (!presentation.reactive)
            btn.add_style_class_name('nomon-island-mini-action-btn-unavailable');
        else
            btn.remove_style_class_name('nomon-island-mini-action-btn-unavailable');
    }

    updateDnd(state) {
        this._applyButtonState(
            this._dndBtn,
            this._dndIcon,
            resolveDndActionPresentation(state)
        );
    }

    updateNightLight(state) {
        this._applyButtonState(
            this._nightLightBtn,
            this._nightLightIcon,
            resolveNightLightActionPresentation(state)
        );
    }

    updateKeepAwake(state) {
        this._applyButtonState(
            this._keepAwakeBtn,
            this._keepAwakeIcon,
            resolveKeepAwakeActionPresentation(state)
        );
    }

    setSectionEnabled(enabled) {
        if (!this._isAlive())
            return false;

        const nextVisible = Boolean(enabled);
        this._sectionEnabled = nextVisible;
        const changed = this.actor.visible !== nextVisible;
        this.actor.visible = nextVisible;
        return changed;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, FALLBACK_CARD_HEIGHT, {forWidth});
    }
}
