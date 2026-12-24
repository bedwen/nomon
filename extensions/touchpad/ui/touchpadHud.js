/**
 * extensions/touchpad/ui/touchpadHud.js
 *
 * Floating Obsidian overlay HUD showing configured touchpad edge strips,
 * center action grid tiles, live finger position, and feedback pills.
 * Strictly GPU-composited motion (opacity, scale_x, scale_y, translation).
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {getEdgeActionSpec, getGridActionSpec} from '../logic/activationLogic.js';

const SURFACE_W = 312;
const SURFACE_H = 192;
const FINGER_DOT_SIZE = 12;
const FINGER_DOT_HALF = FINGER_DOT_SIZE / 2;
const HUD_MONITOR_MARGIN = 24;
const HIDDEN_SCALE = 0.96;

const DEFAULT_TITLE = 'Touchpad';
const DEFAULT_ICON = 'input-touchpad-symbolic';
const EDGE_GESTURE_CUES = Object.freeze({
    right: '1F ↕',
    left: '2F ↕',
    bottom: '2F ↔',
    top: '3F ↔',
});

/**
 * Safely read normalized rectangle coordinates [0..1] from a layout entry.
 *
 * @param {object} entry
 * @returns {{x: number, y: number, w: number, h: number}|null}
 */
function readRect(entry) {
    const src = entry?.rect ?? entry;
    if (!src)
        return null;
    const x = Number(src.x);
    const y = Number(src.y);
    const w = Number(src.w ?? src.width);
    const h = Number(src.h ?? src.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h))
        return null;
    return {x, y, w, h};
}

/**
 * Clamp a numeric value to [min, max].
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}

/**
 * Normalize an active zone descriptor from a snapshot object.
 *
 * @param {object|null|undefined} snapshot
 * @returns {{kind: 'edge', id: string}|{kind: 'tile', id: string}|null}
 */
function resolveActiveZone(snapshot) {
    if (!snapshot)
        return null;

    if (snapshot.activeZoneKind === 'edge' && (snapshot.activeEdge || snapshot.activeZoneId))
        return {kind: 'edge', id: String(snapshot.activeEdge ?? snapshot.activeZoneId)};

    if (snapshot.activeZoneKind === 'grid') {
        if (Number.isInteger(snapshot.hoveredTileIndex) && snapshot.hoveredTileIndex >= 0)
            return {kind: 'tile', id: String(snapshot.hoveredTileIndex)};
        if (snapshot.activeZoneId)
            return {kind: 'tile', id: String(snapshot.activeZoneId)};
    }

    if (typeof snapshot.activeEdge === 'string' && snapshot.activeEdge)
        return {kind: 'edge', id: snapshot.activeEdge};

    if (Number.isInteger(snapshot.hoveredTileIndex) && snapshot.hoveredTileIndex >= 0)
        return {kind: 'tile', id: String(snapshot.hoveredTileIndex)};

    return null;
}

export class TouchpadHud {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker|null} tracker
     */
    constructor(tracker = null) {
        this._disposed = false;
        this._visible = false;
        this._visualVisible = true;
        this._layer = 1;
        this._activeKey = null;

        this._edgeActors = new Map();
        this._tileActors = new Map();
        this._edgeMeta = new Map();
        this._tileMeta = new Map();

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nomon-touchpad-hud',
            reactive: true,
            can_focus: true,
            visible: false,
            opacity: 0,
        });
        this.actor.set_pivot_point(0.5, 0.5);
        this.actor.set_scale(HIDDEN_SCALE, HIDDEN_SCALE);

        // Header row
        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'nomon-touchpad-header',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._headerIcon = new St.Icon({
            icon_name: DEFAULT_ICON,
            style_class: 'nomon-touchpad-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            text: DEFAULT_TITLE,
            style_class: 'nomon-touchpad-title',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const spacer = new St.Widget({x_expand: true});

        this._valuePill = new St.Label({
            text: '',
            style_class: 'nomon-touchpad-value-pill',
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._badgeLabel = new St.Label({
            text: 'Physical · Esc',
            style_class: 'nomon-touchpad-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });

        header.add_child(this._headerIcon);
        header.add_child(this._titleLabel);
        header.add_child(spacer);
        header.add_child(this._valuePill);
        header.add_child(this._badgeLabel);

        // Touchpad surface canvas
        this._surface = new St.Widget({
            width: SURFACE_W,
            height: SURFACE_H,
            style_class: 'nomon-touchpad-surface',
            layout_manager: new Clutter.FixedLayout(),
        });

        // Live finger tracking dot (positioned via GPU translation only)
        this._fingerDot = new St.Widget({
            width: FINGER_DOT_SIZE,
            height: FINGER_DOT_SIZE,
            style_class: 'nomon-touchpad-finger-dot',
            visible: false,
        });
        this._fingerDot.set_position(0, 0);
        this._surface.add_child(this._fingerDot);

        this.actor.add_child(header);
        this.actor.add_child(this._surface);

        Main.layoutManager.addChrome(this.actor, {
            affectsStruts: false,
            trackFullscreen: true,
        });

        if (tracker?.addCleanup)
            tracker.addCleanup(() => this.dispose());
    }

    /**
     * Rebuild edge strips and center grid tiles scaled to SURFACE_W × SURFACE_H.
     *
     * @param {{edges?: Array<object>, tiles?: Array<object>}|null|undefined} layout
     */
    rebuildLayout(layout) {
        if (this._disposed)
            return;

        this._clearZoneActors();

        const edges = Array.isArray(layout?.edges) ? layout.edges : [];
        for (const edge of edges) {
            const edgeId = String(edge.id ?? edge.edge ?? '');
            const rect = readRect(edge);
            if (!edgeId || !rect || rect.w <= 0 || rect.h <= 0)
                continue;

            const actionId = String(edge.action ?? edge.actionId ?? 'none');
            const spec = getEdgeActionSpec(actionId);

            const content = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            if (spec?.iconName && actionId !== 'none') {
                content.add_child(new St.Icon({
                    icon_name: spec.iconName,
                    style_class: 'nomon-touchpad-edge-icon',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
            } else if (spec?.shortLabel || spec?.label) {
                content.add_child(new St.Label({
                    text: actionId === 'none' ? '' : (spec.shortLabel ?? spec.label),
                    style_class: 'nomon-touchpad-edge-label',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const cueText = EDGE_GESTURE_CUES[edgeId] ?? '';
            const cueLabel = new St.Label({
                text: cueText,
                style_class: 'nomon-touchpad-edge-label',
                x_align: Clutter.ActorAlign.CENTER,
                visible: this._layer !== 1 && Boolean(cueText),
            });
            content.add_child(cueLabel);

            const bin = new St.Bin({
                style_class: 'nomon-touchpad-edge',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: content,
            });

            this._placeActor(bin, rect);
            this._surface.add_child(bin);
            this._edgeActors.set(edgeId, bin);
            this._edgeMeta.set(edgeId, {id: edgeId, actionId, spec, cueLabel, cueText});
        }

        const tiles = Array.isArray(layout?.tiles) ? layout.tiles : [];
        for (const tile of tiles) {
            const tileIndex = Number.isInteger(tile.tileIndex) ? tile.tileIndex : null;
            const tileKey = tileIndex !== null ? String(tileIndex) : String(tile.id ?? '');
            const rect = readRect(tile);
            if (!tileKey || !rect || rect.w <= 0 || rect.h <= 0)
                continue;

            const actionId = String(tile.action ?? 'none');
            const spec = getGridActionSpec(actionId);
            const labelText = actionId === 'none'
                ? '—'
                : (spec?.shortLabel ?? spec?.label ?? actionId);
            const keyText = tileIndex !== null ? String(tileIndex + 1) : '';

            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'nomon-touchpad-tile',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const inner = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            inner.add_child(new St.Label({
                text: labelText,
                style_class: 'nomon-touchpad-tile-label',
                x_align: Clutter.ActorAlign.CENTER,
            }));

            if (keyText) {
                inner.add_child(new St.Label({
                    text: keyText,
                    style_class: 'nomon-touchpad-tile-key',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
            }

            box.add_child(inner);
            this._placeActor(box, rect);
            this._surface.add_child(box);
            this._tileActors.set(tileKey, box);
            this._tileMeta.set(tileKey, {id: tileKey, tileIndex, actionId, spec});
            if (tile.id && String(tile.id) !== tileKey) {
                this._tileActors.set(String(tile.id), box);
                this._tileMeta.set(String(tile.id), {id: tileKey, tileIndex, actionId, spec});
            }
        }

        // Keep live finger dot rendered on top of all edges and tiles
        this._surface.set_child_above_sibling(this._fingerDot, null);
    }

    /**
     * Show the HUD centered horizontally near the lower-center of the active monitor.
     * Always sets `this.actor.visible = true` so Mutter modal grabs remain valid,
     * while keeping opacity at 0 when `visualVisible` is false (blind muscle-memory mode).
     *
     * @param {number} [layer=1] - 1 for physical evdev layer, 2 for virtual fallback layer.
     * @param {object} [options]
     * @param {boolean} [options.visualVisible=true]
     */
    show(layer = 1, {visualVisible = true} = {}) {
        if (this._disposed)
            return;

        this._layer = layer;
        this._visualVisible = Boolean(visualVisible);
        this._badgeLabel.set_text(layer === 1 ? 'Physical · Esc' : 'Gesture · Esc');
        for (const meta of this._edgeMeta.values()) {
            if (meta.cueLabel)
                meta.cueLabel.visible = layer !== 1 && Boolean(meta.cueText);
        }
        this.actor.remove_all_transitions();
        this._visible = true;
        this.actor.show();
        this._positionOnMonitor();

        if (!this._visualVisible) {
            this.actor.opacity = 0;
            this._fingerDot.hide();
            return;
        }

        if (this._animationsEnabled()) {
            this.actor.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: NOMON_MOTION.transitionMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
        } else {
            this.actor.opacity = 255;
            this.actor.set_scale(1, 1);
        }
    }

    /**
     * Hide the HUD with a GPU-composited fade/scale transition when animations are enabled.
     */
    hide() {
        if (this._disposed)
            return;

        this._visible = false;
        this.actor.remove_all_transitions();
        this._fingerDot.hide();

        if (this._animationsEnabled() && this.actor.visible) {
            this.actor.ease({
                opacity: 0,
                scale_x: HIDDEN_SCALE,
                scale_y: HIDDEN_SCALE,
                duration: NOMON_MOTION.microMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onComplete: () => {
                    if (!this._disposed && !this._visible)
                        this.actor.hide();
                },
            });
        } else {
            this.actor.opacity = 0;
            this.actor.set_scale(HIDDEN_SCALE, HIDDEN_SCALE);
            this.actor.hide();
        }
    }

    /**
     * Update active zone highlighting, live finger dot position, and header feedback.
     *
     * @param {object|null|undefined} snapshot
     * @param {{label?: string, valueText?: string, iconName?: string}|null} [feedback=null]
     */
    updateSnapshot(snapshot, feedback = null) {
        if (this._disposed)
            return;

        const active = resolveActiveZone(snapshot);
        const nextKey = active ? `${active.kind}:${active.id}` : null;

        if (nextKey !== this._activeKey) {
            this._setZoneActive(this._activeKey, false);
            this._setZoneActive(nextKey, true);
            this._activeKey = nextKey;
        }

        const px = Number.isFinite(snapshot?.pointerX) ? snapshot.pointerX : null;
        const py = Number.isFinite(snapshot?.pointerY) ? snapshot.pointerY : null;
        if (this._visualVisible && snapshot?.pointerVisible && px !== null && py !== null) {
            const xPx = clamp(px, 0, 1) * SURFACE_W;
            const yPx = clamp(py, 0, 1) * SURFACE_H;
            this._fingerDot.set_translation(xPx - FINGER_DOT_HALF, yPx - FINGER_DOT_HALF, 0);
            this._fingerDot.show();
        } else {
            this._fingerDot.hide();
        }

        if (feedback && typeof feedback === 'object') {
            this._headerIcon.set_icon_name(feedback.iconName || DEFAULT_ICON);
            this._titleLabel.set_text(feedback.label || DEFAULT_TITLE);
            if (typeof feedback.valueText === 'string' && feedback.valueText.length > 0) {
                this._valuePill.set_text(feedback.valueText);
                this._valuePill.show();
            } else {
                this._valuePill.set_text('');
                this._valuePill.hide();
            }
            return;
        }

        if (active) {
            const meta = active.kind === 'edge'
                ? this._edgeMeta.get(active.id)
                : this._tileMeta.get(active.id);
            const spec = meta?.spec;
            if (spec && meta.actionId !== 'none') {
                this._headerIcon.set_icon_name(spec.iconName || DEFAULT_ICON);
                this._titleLabel.set_text(spec.label || DEFAULT_TITLE);
                this._valuePill.set_text('');
                this._valuePill.hide();
                return;
            }
        }

        this._headerIcon.set_icon_name(DEFAULT_ICON);
        this._titleLabel.set_text(DEFAULT_TITLE);
        this._valuePill.set_text('');
        this._valuePill.hide();
    }

    /**
     * Cancel transitions, reset transforms, remove chrome, and destroy actor.
     */
    dispose() {
        if (this._disposed)
            return;
        this._disposed = true;
        this._visible = false;

        this._edgeActors.clear();
        this._tileActors.clear();
        this._edgeMeta.clear();
        this._tileMeta.clear();
        this._activeKey = null;

        if (this.actor) {
            this.actor.remove_all_transitions();
            this.actor.set_translation(0, 0, 0);
            this.actor.set_scale(1, 1);
            try {
                Main.layoutManager.removeChrome(this.actor);
            } catch {
                // Already detached from layout manager
            }
            this.actor.destroy();
            this.actor = null;
        }
        this._surface = null;
        this._fingerDot = null;
        this._headerIcon = null;
        this._titleLabel = null;
        this._valuePill = null;
        this._badgeLabel = null;
    }

    /** @private */
    _clearZoneActors() {
        const destroyed = new Set();
        for (const actor of this._edgeActors.values()) {
            if (!destroyed.has(actor)) {
                destroyed.add(actor);
                actor.destroy();
            }
        }
        for (const actor of this._tileActors.values()) {
            if (!destroyed.has(actor)) {
                destroyed.add(actor);
                actor.destroy();
            }
        }
        this._edgeActors.clear();
        this._tileActors.clear();
        this._edgeMeta.clear();
        this._tileMeta.clear();
        this._activeKey = null;
    }

    /** @private */
    _setZoneActive(zoneKey, active) {
        if (!zoneKey)
            return;
        const sep = zoneKey.indexOf(':');
        if (sep < 0)
            return;
        const kind = zoneKey.slice(0, sep);
        const id = zoneKey.slice(sep + 1);
        const actor = kind === 'edge'
            ? this._edgeActors.get(id)
            : this._tileActors.get(id);
        if (!actor)
            return;
        const cls = kind === 'edge' ? 'nomon-touchpad-edge-active' : 'nomon-touchpad-tile-active';
        if (active)
            actor.add_style_class_name(cls);
        else
            actor.remove_style_class_name(cls);
    }

    /** @private */
    _placeActor(actor, rect) {
        const px = Math.round(clamp(rect.x, 0, 1) * SURFACE_W);
        const py = Math.round(clamp(rect.y, 0, 1) * SURFACE_H);
        const pw = Math.max(1, Math.round(clamp(rect.w, 0, 1) * SURFACE_W));
        const ph = Math.max(1, Math.round(clamp(rect.h, 0, 1) * SURFACE_H));
        actor.set_position(px, py);
        actor.set_size(pw, ph);
    }

    /** @private */
    _positionOnMonitor() {
        const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;
        if (!monitor || !this.actor)
            return;

        const [, natW] = this.actor.get_preferred_width(-1);
        const [, natH] = this.actor.get_preferred_height(-1);
        const w = natW > 0 ? natW : SURFACE_W + 28;
        const h = natH > 0 ? natH : SURFACE_H + 64;

        const x = Math.round(monitor.x + (monitor.width - w) / 2);
        const preferredY = Math.round(monitor.y + monitor.height * 0.72 - h / 2);
        const minY = monitor.y + HUD_MONITOR_MARGIN;
        const maxY = monitor.y + monitor.height - h - HUD_MONITOR_MARGIN;
        const y = clamp(preferredY, minY, Math.max(minY, maxY));

        this.actor.set_position(x, y);
    }

    /** @private */
    _animationsEnabled() {
        try {
            return Boolean(St.Settings.get()?.enable_animations);
        } catch {
            return false;
        }
    }
}
