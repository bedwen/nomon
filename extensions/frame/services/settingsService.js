/**
 * services/settingsService.js
 *
 * Single responsibility: read Nomon Frame GSettings safely and resolve
 * optional Nomon Island top clearance without crashing if Island is absent.
 */

import Gio from 'gi://Gio';

import {DEFAULT_ISLAND_TOP_CLEARANCE} from '../logic/frameGeometry.js';

const ISLAND_SCHEMA_ID = 'org.gnome.shell.extensions.nomon-island';

export class SettingsService {
    constructor(tracker, settings) {
        this._tracker = tracker;
        this._settings = settings;
        this._islandSettings = this._loadOptionalIslandSettings();
        this._disposed = false;

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._islandSettings = null;
            this._settings = null;
            this._tracker = null;
        });
    }

    _loadOptionalIslandSettings() {
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            const schema = source?.lookup(ISLAND_SCHEMA_ID, true);
            if (!schema)
                return null;
            return new Gio.Settings({settings_schema: schema});
        } catch {
            return null;
        }
    }

    isAutoPadMaximizedEnabled() {
        if (this._disposed || !this._settings)
            return false;
        return Boolean(this._settings.get_boolean('auto-pad-maximized'));
    }

    _resolveIslandTopClearance() {
        if (!this._islandSettings)
            return DEFAULT_ISLAND_TOP_CLEARANCE;

        try {
            const topHugging = Boolean(this._islandSettings.get_boolean('top-hugging-mode'));
            const topMargin = topHugging ? 0 : this._islandSettings.get_int('top-margin');
            const compactHeight = this._islandSettings.get_int('compact-height');
            return Math.max(0, topMargin + compactHeight);
        } catch {
            return DEFAULT_ISLAND_TOP_CLEARANCE;
        }
    }

    getGapConfig({isPrimaryMonitor = true} = {}) {
        if (this._disposed || !this._settings) {
            return {
                topGap: 12,
                bottomGap: 12,
                sideGap: 12,
                innerGap: 12,
                respectIslandTopGap: false,
                islandTopClearance: DEFAULT_ISLAND_TOP_CLEARANCE,
                isPrimaryMonitor,
            };
        }

        const respectIslandTopGap = Boolean(this._settings.get_boolean('respect-island-top-gap'));
        return {
            topGap: this._settings.get_int('top-gap'),
            bottomGap: this._settings.get_int('bottom-gap'),
            sideGap: this._settings.get_int('side-gap'),
            innerGap: this._settings.get_int('inner-gap'),
            respectIslandTopGap,
            islandTopClearance: respectIslandTopGap
                ? this._resolveIslandTopClearance()
                : 0,
            isPrimaryMonitor: Boolean(isPrimaryMonitor),
        };
    }
}
