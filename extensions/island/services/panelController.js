/**
 * services/panelController.js
 *
 * Single responsibility: safely hide and restore GNOME Shell's top panel
 * including its Mutter strut allocation without forcing zero-height Clutter
 * allocations. Guards against GNOME Shell's startup animation and Overview
 * transitions re-showing panelBox behind the Nomon Island.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class PanelController {
    constructor(tracker, settings) {
        this._tracker = tracker;
        this._settings = settings;
        this._panelBox = Main.layoutManager.panelBox;
        this._wasVisibleOnEnable = this._panelBox.visible;
        this._originalAffectsStruts = this._getTrackedAffectsStruts();
        this._hidden = null;
        this._restoring = false;

        this._tracker.connect(Main.overview, 'showing', () => this.sync(true));
        this._tracker.connect(Main.overview, 'hidden', () => this.sync(false));
        this._tracker.connect(Main.layoutManager, 'startup-complete', () => {
            if (this._hidden)
                this._applyHidden();
        });

        // Re-enforce hidden state if GNOME Shell startup or session transition calls panelBox.show()
        this._tracker.connect(this._panelBox, 'notify::visible', () => {
            if (!this._restoring && this._hidden && this._panelBox.visible)
                this._applyHidden();
        });

        this._tracker.addCleanup(() => this._restore());
    }

    _getTrackedData() {
        const index = Main.layoutManager._findActor?.(this._panelBox) ?? -1;
        if (index < 0)
            return null;
        return Main.layoutManager._trackedActors?.[index] ?? null;
    }

    _getTrackedAffectsStruts() {
        const data = this._getTrackedData();
        return data ? Boolean(data.affectsStruts) : true;
    }

    _setAffectsStruts(enabled) {
        const data = this._getTrackedData();
        if (data)
            data.affectsStruts = enabled;
    }

    isHidden() {
        return Boolean(this._hidden) || !this._panelBox.visible;
    }

    sync(inOverview = Main.overview.visible) {
        const hideTopPanel = this._settings.get_boolean('hide-top-panel');
        const showInOverview = this._settings.get_boolean('show-panel-in-overview');
        const shouldHide = hideTopPanel && !(inOverview && showInOverview);

        if (this._hidden === shouldHide && this._panelBox.visible === !shouldHide)
            return;

        if (shouldHide)
            this._applyHidden();
        else
            this._applyVisible();
    }

    _applyHidden() {
        this._hidden = true;
        this._setAffectsStruts(false);
        if (this._panelBox.visible)
            this._panelBox.hide();
        Main.layoutManager._queueUpdateRegions?.();
    }

    _applyVisible() {
        this._hidden = false;
        this._setAffectsStruts(this._originalAffectsStruts);
        if (!this._panelBox.visible)
            this._panelBox.show();
        Main.layoutManager._queueUpdateRegions?.();
    }

    _restore() {
        this._restoring = true;
        this._hidden = false;
        this._setAffectsStruts(this._originalAffectsStruts);
        if (this._wasVisibleOnEnable)
            this._panelBox.show();
        Main.layoutManager._queueUpdateRegions?.();
        this._restoring = false;
    }
}
