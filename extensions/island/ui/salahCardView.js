/**
 * extensions/island/ui/salahCardView.js
 *
 * Single responsibility: fixed Obsidian Minimalism card inside ExpandedView
 * displaying today's Hijri date and the 5 daily prayer times with the next
 * upcoming prayer highlighted.
 *
 * Hidden completely (0px height) when salah@nomon.local / org.nomon.Salah is
 * unavailable, mirroring FocusControlsView and InsetControlsView.
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {shouldShowCompanionCard} from '../logic/expandedSectionsLogic.js';
import {getScaleFactor, isActorAlive, measurePreferredHeight} from './viewUtils.js';

const GRID_COLUMN_SPACING = 6;
const DEFAULT_SALAH_SLOTS = Object.freeze([
    {id: 'fajr', label: 'Fajr', time: '--:--', active: false},
    {id: 'dhuhr', label: 'Dhuhr', time: '--:--', active: false},
    {id: 'asr', label: 'Asr', time: '--:--', active: false},
    {id: 'maghrib', label: 'Maghrib', time: '--:--', active: false},
    {id: 'isha', label: 'Isha', time: '--:--', active: false},
]);
const FALLBACK_CARD_HEIGHT = 72;

export class SalahCardView {
    constructor(tracker, {onOpenPreferences} = {}) {
        this._tracker = tracker;
        this._onOpenPreferences = onOpenPreferences;
        this._destroyed = false;
        this._available = false;
        this._configured = false;
        this._sectionEnabled = false;

        this.actor = new St.BoxLayout({
            style_class: 'nomon-island-card nomon-island-salah-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._tracker.connect(this.actor, 'destroy', () => {
            this._destroyed = true;
        });

        // Header row: Hijri date (left) + Qibla badge + countdown (right)
        this._header = new St.BoxLayout({
            style_class: 'nomon-island-salah-header',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._hijriLabel = new St.Label({
            style_class: 'nomon-island-salah-hijri',
            text: '',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._header.add_child(this._hijriLabel);

        this._qiblaLabel = new St.Label({
            style_class: 'nomon-island-salah-countdown nomon-island-salah-qibla',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._header.add_child(this._qiblaLabel);

        this._countdownLabel = new St.Label({
            style_class: 'nomon-island-salah-countdown',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._header.add_child(this._countdownLabel);
        this.actor.add_child(this._header);

        // 5-column homogeneous grid for Fajr, Dhuhr, Asr, Maghrib, Isha
        this._gridLayout = new Clutter.GridLayout({
            column_homogeneous: true,
            row_homogeneous: true,
            column_spacing: Math.round(GRID_COLUMN_SPACING * getScaleFactor(this.actor)),
        });
        this._grid = new St.Widget({
            style_class: 'nomon-island-salah-grid',
            layout_manager: this._gridLayout,
            x_expand: true,
            visible: false,
        });

        this._slotWidgets = new Map();
        DEFAULT_SALAH_SLOTS.forEach((slot, index) => {
            const box = new St.BoxLayout({
                style_class: 'nomon-island-salah-slot',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const nameLabel = new St.Label({
                style_class: 'nomon-island-salah-name',
                text: slot.label,
                x_align: Clutter.ActorAlign.CENTER,
            });
            const timeLabel = new St.Label({
                style_class: 'nomon-island-salah-time',
                text: slot.time,
                x_align: Clutter.ActorAlign.CENTER,
            });
            box.add_child(nameLabel);
            box.add_child(timeLabel);
            this._gridLayout.attach(box, index, 0, 1, 1);
            this._slotWidgets.set(slot.id, {box, nameLabel, timeLabel});
        });
        this.actor.add_child(this._grid);

        // Unconfigured setup CTA
        this._setupBtn = new St.Button({
            style_class: 'nomon-island-salah-setup-btn',
            accessible_name: 'Configure location in Nomon Salah',
            label: 'Configure location in Nomon Salah',
            x_expand: true,
            reactive: true,
            can_focus: true,
            visible: false,
        });
        this._tracker.connect(this._setupBtn, 'clicked', () => {
            if (!this._isAlive() || isObjectDisposed(this._setupBtn))
                return;
            this._onOpenPreferences?.();
        });
        this.actor.add_child(this._setupBtn);

        const syncGridSpacing = () => {
            if (this._isAlive() && this._gridLayout)
                this._gridLayout.column_spacing = Math.round(GRID_COLUMN_SPACING * getScaleFactor(this.actor));
        };

        const themeContext = !isObjectDisposed(global.stage)
            ? St.ThemeContext.get_for_stage(global.stage)
            : null;
        if (themeContext)
            this._tracker.connect(themeContext, 'notify::scale-factor', syncGridSpacing);
        if (Main.layoutManager)
            this._tracker.connect(Main.layoutManager, 'monitors-changed', syncGridSpacing);
    }

    _isAlive() {
        return !this._destroyed && isActorAlive(this.actor);
    }

    _syncVisibility() {
        const nextVisible = shouldShowCompanionCard({
            available: this._available,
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

    updateState(state = {}) {
        if (!this._isAlive())
            return false;

        const isAvailable = Boolean(state.available);
        const isConfigured = isAvailable && Boolean(state.configured);
        const configChanged = this._configured !== isConfigured;

        this._available = isAvailable;
        this._configured = isConfigured;
        const visibilityChanged = this._syncVisibility();
        const layoutChanged = visibilityChanged || (this.actor.visible && configChanged);

        if (!isAvailable)
            return layoutChanged;

        if (!isObjectDisposed(this._hijriLabel))
            this._hijriLabel.text = state.hijriDate ?? '';

        if (!isObjectDisposed(this._grid))
            this._grid.visible = isConfigured;
        if (!isObjectDisposed(this._setupBtn))
            this._setupBtn.visible = !isConfigured;

        const hasQiblaBearing = isConfigured &&
            typeof state.qiblaBearingDeg === 'number' &&
            Number.isFinite(state.qiblaBearingDeg);
        const qiblaCardinal = typeof state.qiblaCardinal === 'string'
            ? state.qiblaCardinal.trim()
            : '';
        const roundedQiblaDeg = hasQiblaBearing
            ? (((Math.round(state.qiblaBearingDeg) % 360) + 360) % 360)
            : null;
        const qiblaText = hasQiblaBearing
            ? (qiblaCardinal ? `${roundedQiblaDeg}° ${qiblaCardinal}` : `${roundedQiblaDeg}°`)
            : (isConfigured ? qiblaCardinal : '');
        if (!isObjectDisposed(this._qiblaLabel)) {
            this._qiblaLabel.visible = Boolean(qiblaText);
            if (qiblaText)
                this._qiblaLabel.text = qiblaText;
        }

        const hasCountdown = isConfigured && Boolean(state.nextPrayerLabel && state.nextPrayerIn);
        if (!isObjectDisposed(this._countdownLabel)) {
            this._countdownLabel.visible = hasCountdown;
            if (hasCountdown)
                this._countdownLabel.text = `${state.nextPrayerLabel} · ${state.nextPrayerIn}`;
        }

        if (isConfigured) {
            const list = Array.isArray(state.prayers) && state.prayers.length > 0
                ? state.prayers
                : DEFAULT_SALAH_SLOTS;
            for (const entry of list) {
                const widgets = this._slotWidgets.get(entry.id);
                if (!widgets || isObjectDisposed(widgets.box))
                    continue;
                if (!isObjectDisposed(widgets.nameLabel))
                    widgets.nameLabel.text = entry.label ?? entry.id;
                if (!isObjectDisposed(widgets.timeLabel))
                    widgets.timeLabel.text = entry.time ?? '--:--';
                if (entry.active)
                    widgets.box.add_style_class_name('nomon-island-salah-slot-active');
                else
                    widgets.box.remove_style_class_name('nomon-island-salah-slot-active');
            }
        }

        return layoutChanged;
    }

    getPreferredHeight(forWidth = -1) {
        if (!this._isAlive() || !this.actor.visible)
            return 0;

        return measurePreferredHeight(this.actor, () => FALLBACK_CARD_HEIGHT, {forWidth});
    }
}
