/**
 * services/panelController.js
 *
 * Single responsibility: safely hide and restore GNOME Shell's top panel
 * including its Mutter strut allocation without forcing zero-height Clutter
 * allocations.
 *
 * Note on GNOME Shell 50 (layout.js _updateRegions): LayoutManager computes
 * struts for every tracked actor with affectsStruts === true regardless of
 * actor.visible. Toggling affectsStruts on the tracked entry and queueing
 * _queueUpdateRegions() is therefore required so maximized windows reclaim
 * the top work area cleanly.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';

export class PanelController {
    constructor(tracker, settings) {
        this._tracker = tracker;
        this._settings = settings;
        this._panelBox = Main.layoutManager.panelBox;
        this._wasVisibleOnEnable = Boolean(this._panelBox?.visible);
        this._originalAffectsStruts = this._getTrackedAffectsStruts();
        this._hidden = null;
        this._applying = false;
        this._restoring = false;

        this._tracker.connect(Main.overview, 'showing', () => this.sync(true));
        this._tracker.connect(Main.overview, 'hidden', () => this.sync(false));
        this._tracker.connect(Main.layoutManager, 'startup-complete', () => {
            if (this._hidden)
                this._applyHidden();
        });
        this._tracker.connect(Main.layoutManager, 'monitors-changed', () => {
            if (this._hidden)
                this._applyHidden();
        });

        // Re-enforce hidden state if GNOME Shell startup or session transition calls panelBox.show()
        if (this._panelBox) {
            this._tracker.connect(this._panelBox, 'notify::visible', () => {
                if (!this._restoring && !this._applying && this._hidden && this._panelBox?.visible)
                    this._applyHidden();
            });
        }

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
        if (isObjectDisposed(this._panelBox))
            return Boolean(this._hidden);
        return Boolean(this._hidden) || !this._panelBox.visible;
    }

    sync(inOverview = Main.overview?.visible ?? false) {
        if (isObjectDisposed(this._panelBox) || !this._settings || this._restoring)
            return;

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
        if (isObjectDisposed(this._panelBox) || this._applying)
            return;

        this._applying = true;
        try {
            this._hidden = true;
            this._setAffectsStruts(false);
            if (this._panelBox.visible)
                this._panelBox.hide();
            Main.layoutManager._queueUpdateRegions?.();
        } finally {
            this._applying = false;
        }
    }

    _applyVisible() {
        if (isObjectDisposed(this._panelBox) || this._applying)
            return;

        this._applying = true;
        try {
            this._hidden = false;
            this._setAffectsStruts(this._originalAffectsStruts);
            if (!this._panelBox.visible)
                this._panelBox.show();
            Main.layoutManager._queueUpdateRegions?.();
        } finally {
            this._applying = false;
        }
    }

    _restore() {
        this._restoring = true;
        this._hidden = false;
        try {
            this._setAffectsStruts(this._originalAffectsStruts);
            if (!isObjectDisposed(this._panelBox)) {
                if (this._wasVisibleOnEnable) {
                    if (!this._panelBox.visible)
                        this._panelBox.show();
                } else if (this._panelBox.visible) {
                    this._panelBox.hide();
                }
            }
            Main.layoutManager._queueUpdateRegions?.();
        } finally {
            this._restoring = false;
            this._panelBox = null;
            this._settings = null;
            this._tracker = null;
        }
    }
}
