/**
 * extensions/touchpad/ui/touchpadHud.js
 *
 * Floating Obsidian overlay HUD showing configured touchpad edge strips
 * with GPU-scaled fill bars, center action grid tiles with symbolic icons
 * and live toggle status dots, physical-aspect-ratio HiDPI sizing, live
 * finger position, and header feedback.
 * Strictly GPU-composited motion (opacity, scale_x, scale_y, translation).
 */

import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    applyActorA11y,
    formatAccessibleParts,
    setActorAccessibleName,
} from '../lib/shared/a11yHelpers.js';
import {NOMON_MOTION} from '../lib/shared/designTokens.js';
import {getEdgeActionSpec, getGridActionSpec} from '../logic/activationLogic.js';
import {
    syncEdgeMetaState,
    syncFingerDotState,
    syncHeaderDisplayState,
    syncTileMetaState,
} from '../logic/hudSyncLogic.js';
import {
    DEFAULT_ASPECT_RATIO,
    computeHudSurfaceDimensions,
} from '../logic/touchpadProfileLogic.js';
import {readLayoutRect} from '../logic/zoneModel.js';

const DEFAULT_SURFACE_W = 312;
const DEFAULT_SURFACE_H = 192;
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
        this._contextTag = '';
        this._aspectRatio = DEFAULT_ASPECT_RATIO;
        this._surfaceW = DEFAULT_SURFACE_W;
        this._surfaceH = DEFAULT_SURFACE_H;
        this._lastLayout = null;
        this._activeKey = null;
        this._monitorsChangedId = 0;

        this._edgeActors = new Map();
        this._tileActors = new Map();
        this._edgeMeta = new Map();
        this._tileMeta = new Map();
        this._uniqueTiles = [];
        this._edgesByAction = new Map();
        this._tilesByAction = new Map();
        this._lastBadgeText = 'Physical · Esc';
        this._fingerDotCache = {
            visible: false,
            x: null,
            y: null,
        };
        this._headerCache = {
            iconName: DEFAULT_ICON,
            titleText: DEFAULT_TITLE,
            valueText: '',
            valueVisible: false,
            levelVisible: false,
            levelScale: 0,
        };

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'nomon-touchpad-hud',
            reactive: false,
            can_focus: true,
            visible: false,
            opacity: 0,
        });
        applyActorA11y(this.actor, {
            role: Atk.Role.STATUSBAR,
            name: this._buildAccessibleName(),
            canFocus: true,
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

        // Thin GPU-scaled header level progress bar (always visible with opacity 0 so its 11 px height stays reserved)
        this._levelTrack = new St.Widget({
            style_class: 'nomon-touchpad-level-track',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            visible: true,
            opacity: 0,
        });
        this._levelFill = new St.Widget({
            style_class: 'nomon-touchpad-level-fill',
            x_expand: true,
            y_expand: true,
        });
        this._levelFill.set_pivot_point(0.0, 0.5);
        this._levelFill.scale_x = 0;
        this._levelTrack.add_child(this._levelFill);

        // Lightweight fallback notice banner (hidden in normal Layer 1 and Gesture sessions)
        this._fallbackBanner = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'nomon-touchpad-fallback-banner',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            visible: false,
        });
        this._fallbackIcon = new St.Icon({
            icon_name: 'dialog-warning-symbolic',
            style_class: 'nomon-touchpad-fallback-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fallbackLabel = new St.Label({
            text: '',
            style_class: 'nomon-touchpad-fallback-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fallbackBanner.add_child(this._fallbackIcon);
        this._fallbackBanner.add_child(this._fallbackLabel);
        this._lastFallbackText = '';

        // Touchpad surface canvas (sized for active monitor HiDPI scale before first show)
        this._surface = new St.Widget({
            width: this._surfaceW,
            height: this._surfaceH,
            style_class: 'nomon-touchpad-surface',
            layout_manager: new Clutter.FixedLayout(),
        });
        this._applySurfaceDimensions();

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
        this.actor.add_child(this._levelTrack);
        this.actor.add_child(this._fallbackBanner);
        this.actor.add_child(this._surface);

        Main.layoutManager.addChrome(this.actor, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        if (Main.layoutManager && typeof Main.layoutManager.connect === 'function') {
            if (tracker?.connect) {
                tracker.connect(Main.layoutManager, 'monitors-changed', () => {
                    this._syncMonitorGeometry();
                });
            } else {
                this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
                    this._syncMonitorGeometry();
                });
            }
        }

        if (tracker?.addCleanup)
            tracker.addCleanup(() => this.dispose());
    }

    /**
     * Update the physical touchpad aspect ratio and resize the HUD surface
     * safely for the active monitor and HiDPI scale factor.
     *
     * @param {number} aspectRatio
     */
    setSurfaceAspectRatio(aspectRatio) {
        if (this._disposed || !Number.isFinite(aspectRatio) || aspectRatio <= 0)
            return;

        this._aspectRatio = aspectRatio;
        this._applySurfaceDimensions();
        this._relayoutZones();
        if (this._visible)
            this._positionOnMonitor();
    }

    /**
     * Update the optional transient context tag shown in the HUD badge
     * (e.g. 'Shift', 'Browser', or 'Shift · Browser').
     *
     * @param {string} tag
     */
    setContextTag(tag) {
        if (this._disposed)
            return;
        this._contextTag = typeof tag === 'string' ? tag.trim() : '';
        this._syncBadgeText();
        this._syncAccessibleName();
    }

    /**
     * Show or hide the lightweight fallback status banner beneath the header.
     * Hidden in normal Layer 1 and Gesture-mode sessions.
     *
     * @param {string|null|undefined} text
     */
    setFallbackNotice(text) {
        if (this._disposed || !this._fallbackBanner || !this._fallbackLabel)
            return;
        const normalized = typeof text === 'string' ? text.trim() : '';
        if (normalized === this._lastFallbackText)
            return;
        this._lastFallbackText = normalized;
        if (normalized) {
            this._fallbackLabel.set_text(normalized);
            this._fallbackBanner.show();
        } else {
            this._fallbackLabel.set_text('');
            this._fallbackBanner.hide();
        }
        if (this._visible)
            this._positionOnMonitor();
    }

    /**
     * Synchronize the active input layer (1 = Physical, 2 = Gesture) before
     * rebuilding layout or showing the HUD so it never flashes the wrong layer.
     *
     * @param {number} [layer=1]
     */
    setLayer(layer = 1) {
        if (this._disposed)
            return;
        this._layer = layer === 2 ? 2 : 1;
        this._syncBadgeText();
        this._syncLayerCues();
        this._syncAccessibleName();
    }

    /**
     * Rebuild edge strips and center grid tiles scaled to the active surface size.
     *
     * @param {{edges?: Array<object>, tiles?: Array<object>}|null|undefined} layout
     */
    rebuildLayout(layout) {
        if (this._disposed)
            return;

        this._lastLayout = layout ?? null;
        this._applySurfaceDimensions();
        this._clearZoneActors();

        const edges = Array.isArray(layout?.edges) ? layout.edges : [];
        for (const edge of edges) {
            const edgeId = String(edge.id ?? edge.edge ?? '');
            const rect = readLayoutRect(edge);
            if (!edgeId || !rect || rect.w <= 0 || rect.h <= 0)
                continue;

            const actionId = String(edge.action ?? edge.actionId ?? 'none');
            const axis = edge.axis === 'horizontal' ? 'horizontal' : 'vertical';
            const spec = getEdgeActionSpec(actionId);

            const isHorizontal = axis === 'horizontal';
            const content = new St.BoxLayout({
                orientation: isHorizontal
                    ? Clutter.Orientation.HORIZONTAL
                    : Clutter.Orientation.VERTICAL,
                style_class: isHorizontal
                    ? 'nomon-touchpad-edge-content nomon-touchpad-edge-content-horizontal'
                    : 'nomon-touchpad-edge-content nomon-touchpad-edge-content-vertical',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
            });

            if (spec?.iconName && actionId !== 'none') {
                content.add_child(new St.Icon({
                    icon_name: spec.iconName,
                    style_class: 'nomon-touchpad-edge-icon',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            } else if (spec?.shortLabel || spec?.label) {
                content.add_child(new St.Label({
                    text: actionId === 'none' ? '' : (spec.shortLabel ?? spec.label),
                    style_class: 'nomon-touchpad-edge-label',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const cueText = EDGE_GESTURE_CUES[edgeId] ?? '';
            const cueLabel = new St.Label({
                text: cueText,
                style_class: 'nomon-touchpad-edge-label',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                visible: this._layer !== 1 && Boolean(cueText),
            });
            content.add_child(cueLabel);

            const fillActor = new St.Widget({
                style_class: 'nomon-touchpad-edge-fill',
                x_expand: true,
                y_expand: true,
                visible: false,
            });
            if (axis === 'vertical') {
                fillActor.set_pivot_point(0.5, 1.0);
                fillActor.scale_y = 0;
            } else {
                fillActor.set_pivot_point(0.0, 0.5);
                fillActor.scale_x = 0;
            }

            const overlay = new St.Widget({
                style_class: 'nomon-touchpad-edge',
                layout_manager: new Clutter.BinLayout(),
                clip_to_allocation: true,
            });
            overlay.add_child(fillActor);
            overlay.add_child(content);

            this._placeActor(overlay, rect);
            this._surface.add_child(overlay);
            this._edgeActors.set(edgeId, overlay);
            const edgeMeta = {
                id: edgeId,
                axis,
                actionId,
                spec,
                cueLabel,
                cueText,
                fillActor,
                rect,
                lastVisible: false,
                lastLevel: 0,
            };
            this._edgeMeta.set(edgeId, edgeMeta);
            if (actionId && actionId !== 'none') {
                let list = this._edgesByAction.get(actionId);
                if (!list) {
                    list = [];
                    this._edgesByAction.set(actionId, list);
                }
                list.push(edgeMeta);
            }
        }

        const tiles = Array.isArray(layout?.tiles) ? layout.tiles : [];
        for (const tile of tiles) {
            const tileIndex = Number.isInteger(tile.tileIndex) ? tile.tileIndex : null;
            const tileKey = tileIndex !== null ? String(tileIndex) : String(tile.id ?? '');
            const rect = readLayoutRect(tile);
            if (!tileKey || !rect || rect.w <= 0 || rect.h <= 0)
                continue;

            const actionId = String(tile.action ?? 'none');
            const spec = getGridActionSpec(actionId);
            const labelText = actionId === 'none'
                ? '—'
                : (spec?.shortLabel ?? spec?.label ?? actionId);
            const keyText = tileIndex !== null ? String(tileIndex + 1) : '';

            const box = new St.Widget({
                style_class: 'nomon-touchpad-tile',
                layout_manager: new Clutter.BinLayout(),
            });

            const inner = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });

            let iconActor = null;
            if (spec?.iconName && actionId !== 'none') {
                iconActor = new St.Icon({
                    icon_name: spec.iconName,
                    style_class: 'nomon-touchpad-tile-icon',
                    x_align: Clutter.ActorAlign.CENTER,
                });
                inner.add_child(iconActor);
            }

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

            const statusDot = new St.Widget({
                style_class: 'nomon-touchpad-tile-status-dot',
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
                visible: false,
            });

            box.add_child(inner);
            box.add_child(statusDot);

            this._placeActor(box, rect);
            this._surface.add_child(box);

            const meta = {
                id: tileKey,
                tileIndex,
                actionId,
                spec,
                box,
                iconActor,
                statusDot,
                rect,
                lastActive: false,
                lastIconName: iconActor ? (spec?.iconName ?? null) : null,
            };
            this._uniqueTiles.push(meta);
            this._tileActors.set(tileKey, box);
            this._tileMeta.set(tileKey, meta);
            if (tile.id && String(tile.id) !== tileKey) {
                this._tileActors.set(String(tile.id), box);
                this._tileMeta.set(String(tile.id), meta);
            }
            if (actionId && actionId !== 'none') {
                let list = this._tilesByAction.get(actionId);
                if (!list) {
                    list = [];
                    this._tilesByAction.set(actionId, list);
                }
                list.push(meta);
            }
        }

        // Keep live finger dot rendered on top of all edges and tiles
        this._surface.set_child_above_sibling(this._fingerDot, null);
    }

    /**
     * Synchronize live fill bars on edge strips and active toggle indicators/icons
     * on center grid tiles from the provided action state lookup callback.
     * Short-circuits when the HUD is visually hidden and mutates St actors only
     * when values change.
     *
     * @param {(actionId: string) => {level?: number, active?: boolean, iconName?: string}|null} getActionState
     */
    syncActionStates(getActionState) {
        if (this._disposed || !this._visualVisible || typeof getActionState !== 'function')
            return;

        for (const meta of this._edgeMeta.values()) {
            if (!meta.fillActor)
                continue;
            if (!meta.actionId || meta.actionId === 'none') {
                syncEdgeMetaState(meta, null);
                continue;
            }
            let state = null;
            try {
                state = getActionState(meta.actionId);
            } catch {
                state = null;
            }
            syncEdgeMetaState(meta, state);
        }

        for (const meta of this._uniqueTiles) {
            if (!meta.box)
                continue;
            if (!meta.actionId || meta.actionId === 'none') {
                syncTileMetaState(meta, null);
                continue;
            }
            let state = null;
            try {
                state = getActionState(meta.actionId);
            } catch {
                state = null;
            }
            syncTileMetaState(meta, state);
        }
    }

    /**
     * Targeted refresh for a single action ID across matching edges and tiles,
     * avoiding a full 13-zone scan on individual triggered actions.
     *
     * @param {string} actionId
     * @param {(actionId: string) => {level?: number, active?: boolean, iconName?: string}|null} getActionState
     */
    syncActionState(actionId, getActionState) {
        if (this._disposed || !this._visualVisible || !actionId || typeof getActionState !== 'function')
            return;

        const edges = this._edgesByAction.get(actionId);
        const tiles = this._tilesByAction.get(actionId);
        if ((!edges || edges.length === 0) && (!tiles || tiles.length === 0))
            return;

        let state = null;
        try {
            state = getActionState(actionId);
        } catch {
            state = null;
        }

        if (edges) {
            for (const meta of edges)
                syncEdgeMetaState(meta, state);
        }
        if (tiles) {
            for (const meta of tiles)
                syncTileMetaState(meta, state);
        }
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

        const wasVisible = this._visible;
        const wasVisibleWithOpacity = Boolean(this.actor.visible) &&
            typeof this.actor.opacity === 'number' &&
            this.actor.opacity > 0;
        this._layer = layer === 2 ? 2 : 1;
        this._visualVisible = Boolean(visualVisible);
        this._syncBadgeText();
        this._syncLayerCues();
        this._syncAccessibleName();
        if (this._applySurfaceDimensions())
            this._relayoutZones();

        this.actor.ensure_style?.();
        this._positionOnMonitor();

        this._visible = true;
        this.actor.reactive = true;

        if (!this._visualVisible) {
            this.actor.remove_all_transitions();
            this.actor.opacity = 0;
            this._fingerDot.hide();
            this._fingerDotCache.visible = false;
            this.actor.show();
            return;
        }

        if (!wasVisibleWithOpacity) {
            this.actor.remove_all_transitions();
            this.actor.opacity = 0;
            this.actor.set_scale(HIDDEN_SCALE, HIDDEN_SCALE);
        }

        this.actor.show();

        if (wasVisible && wasVisibleWithOpacity && this.actor.opacity === 255)
            return;

        if (this._animationsEnabled()) {
            this.actor.remove_all_transitions();
            this.actor.ease({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                duration: NOMON_MOTION.transitionMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
        } else {
            this.actor.remove_all_transitions();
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
        this.actor.reactive = false;
        this.actor.remove_all_transitions();
        this._fingerDot.hide();
        this._fingerDotCache.visible = false;
        if (this._levelTrack)
            this._levelTrack.opacity = 0;
        this._headerCache.levelVisible = false;

        if (this._animationsEnabled() && this.actor.visible && this.actor.opacity > 0) {
            this.actor.ease({
                opacity: 0,
                scale_x: HIDDEN_SCALE,
                scale_y: HIDDEN_SCALE,
                duration: NOMON_MOTION.microMs,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onStopped: () => {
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
     * Update active zone highlighting, live finger dot position, header level
     * progress bar, and header feedback. Short-circuits when visually hidden
     * and mutates St actors only when values change.
     *
     * @param {object|null|undefined} snapshot
     * @param {{label?: string, valueText?: string, iconName?: string, level?: number}|null} [feedback=null]
     */
    updateSnapshot(snapshot, feedback = null) {
        if (this._disposed || !this._visualVisible)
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
        const pointerVisible = Boolean(snapshot?.pointerVisible && px !== null && py !== null);
        syncFingerDotState(this._fingerDot, this._fingerDotCache, {
            visible: pointerVisible,
            x: pointerVisible ? clamp(px, 0, 1) * this._surfaceW - FINGER_DOT_HALF : 0,
            y: pointerVisible ? clamp(py, 0, 1) * this._surfaceH - FINGER_DOT_HALF : 0,
        });

        const headerActors = {
            headerIcon: this._headerIcon,
            titleLabel: this._titleLabel,
            valuePill: this._valuePill,
            levelTrack: this._levelTrack,
            levelFill: this._levelFill,
        };

        let nextHeader = {
            iconName: DEFAULT_ICON,
            titleText: DEFAULT_TITLE,
            valueText: '',
            level: null,
        };

        if (feedback && typeof feedback === 'object') {
            nextHeader = {
                iconName: feedback.iconName || DEFAULT_ICON,
                titleText: feedback.label || DEFAULT_TITLE,
                valueText: feedback.valueText ?? '',
                level: Number.isFinite(feedback.level) ? feedback.level : null,
            };
        } else if (active) {
            const meta = active.kind === 'edge'
                ? this._edgeMeta.get(active.id)
                : this._tileMeta.get(active.id);
            const spec = meta?.spec;
            if (spec && meta.actionId !== 'none') {
                nextHeader = {
                    iconName: spec.iconName || DEFAULT_ICON,
                    titleText: spec.label || DEFAULT_TITLE,
                    valueText: '',
                    level: null,
                };
            }
        }

        syncHeaderDisplayState(headerActors, this._headerCache, nextHeader);
        this._syncAccessibleName();
    }

    /**
     * Cancel transitions, reset transforms, remove chrome, and destroy actor.
     */
    dispose() {
        if (this._disposed)
            return;
        this._disposed = true;
        this._visible = false;

        if (this._monitorsChangedId) {
            try {
                Main.layoutManager?.disconnect?.(this._monitorsChangedId);
            } catch {
                // Layout manager already disconnected
            }
            this._monitorsChangedId = 0;
        }

        this._edgeActors.clear();
        this._tileActors.clear();
        this._edgeMeta.clear();
        this._tileMeta.clear();
        this._uniqueTiles.length = 0;
        this._edgesByAction.clear();
        this._tilesByAction.clear();
        this._lastLayout = null;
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
        this._levelTrack = null;
        this._levelFill = null;
        this._fallbackBanner = null;
        this._fallbackIcon = null;
        this._fallbackLabel = null;
        this._lastFallbackText = '';
    }

    /** @private */
    _buildAccessibleName() {
        const parts = ['Nomon Touchpad HUD'];
        const title = this._headerCache?.titleText;
        if (title && title !== DEFAULT_TITLE)
            parts.push(title);
        if (this._headerCache?.valueVisible && this._headerCache?.valueText)
            parts.push(this._headerCache.valueText);
        parts.push(this._layer === 1 ? 'Physical' : 'Gesture');
        if (this._contextTag)
            parts.push(this._contextTag);
        return formatAccessibleParts(parts);
    }

    /** @private */
    _syncAccessibleName() {
        if (!this.actor)
            return;
        setActorAccessibleName(this.actor, this._buildAccessibleName());
    }

    /** @private */
    _syncBadgeText() {
        if (!this._badgeLabel)
            return;
        const base = this._layer === 1 ? 'Physical' : 'Gesture';
        const parts = [base];
        if (this._contextTag)
            parts.push(this._contextTag);
        parts.push('Esc');
        const nextText = parts.join(' · ');
        if (nextText !== this._lastBadgeText) {
            this._badgeLabel.set_text(nextText);
            this._lastBadgeText = nextText;
        }
    }

    /** @private */
    _syncLayerCues() {
        const showCues = this._layer !== 1;
        for (const meta of this._edgeMeta.values()) {
            if (meta.cueLabel)
                meta.cueLabel.visible = showCues && Boolean(meta.cueText);
        }
    }

    /** @private */
    _syncMonitorGeometry() {
        if (this._disposed)
            return;
        this._applySurfaceDimensions();
        this._relayoutZones();
        if (this._visible)
            this._positionOnMonitor();
    }

    /** @private */
    _resolveScaleFactor(monitor) {
        let stageScale = null;
        try {
            const ctx = St.ThemeContext?.get_for_stage?.(global.stage);
            if (Number.isFinite(ctx?.scale_factor) && ctx.scale_factor > 0)
                stageScale = ctx.scale_factor;
        } catch {
            // ThemeContext unavailable
        }
        const hasMonitorScale = monitor && Number.isFinite(monitor.geometry_scale) && monitor.geometry_scale > 0;
        if (hasMonitorScale && stageScale !== null)
            return Math.min(monitor.geometry_scale, stageScale);
        if (hasMonitorScale)
            return monitor.geometry_scale;
        if (stageScale !== null)
            return stageScale;
        return 1;
    }

    /** @private */
    _applySurfaceDimensions() {
        const monitor = Main.layoutManager?.currentMonitor ?? Main.layoutManager?.primaryMonitor;
        const scaleFactor = this._resolveScaleFactor(monitor);

        const dims = computeHudSurfaceDimensions({
            aspectRatio: this._aspectRatio,
            scaleFactor,
            monitorWidth: monitor?.width ?? 1920,
            monitorHeight: monitor?.height ?? 1080,
        });
        const changed = dims.width !== this._surfaceW || dims.height !== this._surfaceH;
        this._surfaceW = dims.width;
        this._surfaceH = dims.height;
        this._surface?.set_size(this._surfaceW, this._surfaceH);
        return changed;
    }

    /** @private */
    _relayoutZones() {
        for (const meta of this._edgeMeta.values()) {
            const actor = this._edgeActors.get(meta.id);
            if (actor && meta.rect)
                this._placeActor(actor, meta.rect);
        }
        for (const meta of this._uniqueTiles) {
            if (!meta.box || !meta.rect)
                continue;
            this._placeActor(meta.box, meta.rect);
        }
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
        this._uniqueTiles.length = 0;
        this._edgesByAction.clear();
        this._tilesByAction.clear();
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
        const px = Math.round(clamp(rect.x, 0, 1) * this._surfaceW);
        const py = Math.round(clamp(rect.y, 0, 1) * this._surfaceH);
        const pw = Math.max(1, Math.round(clamp(rect.w, 0, 1) * this._surfaceW));
        const ph = Math.max(1, Math.round(clamp(rect.h, 0, 1) * this._surfaceH));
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
        const w = natW > 0 ? natW : this._surfaceW + 28;
        const h = natH > 0 ? natH : this._surfaceH + 68;

        const scaleFactor = this._resolveScaleFactor(monitor);
        const margin = Math.round(HUD_MONITOR_MARGIN * scaleFactor);
        const x = Math.round(monitor.x + (monitor.width - w) / 2);
        const preferredY = Math.round(monitor.y + monitor.height * 0.72 - h / 2);
        const minY = monitor.y + margin;
        const maxY = monitor.y + monitor.height - h - margin;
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
