/**
 * ui/snapZoneOverlay.js
 *
 * Lightweight multi-zone St.Widget overlay for Nomon Inset layout presets
 * (`2x2`, `thirds`, `priority-center`), shown when holding the configured
 * overlay modifier during a window drag.
 *
 * Architectural contract:
 * - Zero imports from ../services/.
 * - Never reserves workspace struts (affectsStruts: false; attached directly to
 *   Main.layoutManager.uiGroup with reactive: false).
 * - Animates GPU-composited opacity only (never x/y/width/height via .ease()).
 * - Full deterministic cleanup via ResourceTracker.
 */

const Clutter = await import('gi://Clutter').then(m => m.default).catch(() => null);
const St = await import('gi://St').then(m => m.default).catch(() => null);
const Main = await import('resource:///org/gnome/shell/ui/main.js').catch(() => null);

const {isObjectDisposed} = await import('../lib/shared/lifecycle.js')
    .catch(() => import('../../../shared/lifecycle.js'));
const {areAnimationsEnabled} = await import('../lib/shared/popupModal.js')
    .catch(() => import('../../../shared/popupModal.js'));

const FADE_IN_MS = 110;
const FADE_OUT_MS = 90;
const DEFAULT_EASE_OUT_QUAD = 11;

export class SnapZoneOverlay {
    constructor(tracker, {
        uiGroup = null,
        animationsEnabled = null,
        createContainer = null,
        createTile = null,
    } = {}) {
        this._tracker = tracker;
        this._uiGroupOverride = uiGroup;
        this._animationsEnabledOverride = typeof animationsEnabled === 'function'
            ? animationsEnabled
            : null;
        this._createContainerOverride = typeof createContainer === 'function'
            ? createContainer
            : null;
        this._createTileOverride = typeof createTile === 'function'
            ? createTile
            : null;
        this._container = null;
        this._tileMap = new Map(); // zone.id -> {actor, label}
        this._layoutKey = '';
        this._activeZoneId = null;
        this._visible = false;

        this._tracker.addCleanup(() => {
            this.destroy();
        });
    }

    _animationsEnabled() {
        if (this._animationsEnabledOverride)
            return Boolean(this._animationsEnabledOverride());
        return areAnimationsEnabled(St);
    }

    _getUiGroup() {
        if (this._uiGroupOverride)
            return this._uiGroupOverride;
        return Main.layoutManager?.uiGroup ?? null;
    }

    _ensureContainer() {
        if (this._container && !isObjectDisposed(this._container))
            return this._container;

        const uiGroup = this._getUiGroup();
        if (!uiGroup || isObjectDisposed(uiGroup))
            return null;

        this._container = this._createContainerOverride
            ? this._createContainerOverride()
            : new St.Widget({
                style_class: 'nomon-inset-zone-overlay',
                layout_manager: new Clutter.FixedLayout(),
                reactive: false,
                can_focus: false,
                track_hover: false,
                visible: false,
                opacity: 0,
            });

        // Attach to uiGroup without reserving struts (affectsStruts: false).
        uiGroup.add_child(this._container);
        return this._container;
    }

    _clearTiles() {
        for (const entry of this._tileMap.values()) {
            const actor = entry?.actor;
            if (!actor || isObjectDisposed(actor))
                continue;
            try {
                const parent = actor.get_parent?.();
                if (parent && !isObjectDisposed(parent))
                    parent.remove_child(actor);
                actor.destroy();
            } catch {
                // Already destroyed
            }
        }
        this._tileMap.clear();
        this._layoutKey = '';
        this._activeZoneId = null;
    }

    _computeLayoutKey(zones) {
        return zones
            .map(z => `${z.id}:${Math.round(z.rect.x)},${Math.round(z.rect.y)},${Math.round(z.rect.width)},${Math.round(z.rect.height)}`)
            .join('|');
    }

    _rebuildTiles(container, zones) {
        this._clearTiles();

        for (const zone of zones) {
            if (!zone?.rect || zone.rect.width <= 0 || zone.rect.height <= 0)
                continue;

            let label;
            let tile;
            if (this._createTileOverride) {
                const created = this._createTileOverride(zone);
                tile = created?.actor ?? created;
                label = created?.label ?? null;
            } else {
                label = new St.Label({
                    style_class: 'nomon-inset-zone-label',
                    text: zone.label ?? '',
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: false,
                    can_focus: false,
                });

                tile = new St.Bin({
                    style_class: 'nomon-inset-zone-tile',
                    child: label,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                    reactive: false,
                    can_focus: false,
                    track_hover: false,
                });
            }

            tile.set_position(Math.round(zone.rect.x), Math.round(zone.rect.y));
            tile.set_size(Math.round(zone.rect.width), Math.round(zone.rect.height));
            container.add_child(tile);
            this._tileMap.set(zone.id, {actor: tile, label});
        }
    }

    show(zones, activeZoneId = null) {
        if (this._tracker.disposed)
            return;
        if (!Array.isArray(zones) || zones.length === 0) {
            this.hide();
            return;
        }

        const container = this._ensureContainer();
        if (!container || isObjectDisposed(container))
            return;

        const nextKey = this._computeLayoutKey(zones);
        if (nextKey !== this._layoutKey) {
            this._rebuildTiles(container, zones);
            this._layoutKey = nextKey;
        }

        if (activeZoneId !== this._activeZoneId) {
            this._activeZoneId = activeZoneId;
            for (const [id, entry] of this._tileMap.entries()) {
                if (!entry?.actor || isObjectDisposed(entry.actor))
                    continue;
                entry.actor.style_class = id === activeZoneId
                    ? 'nomon-inset-zone-tile-active'
                    : 'nomon-inset-zone-tile';
            }
        }

        const uiGroup = this._getUiGroup();
        if (
            uiGroup &&
            !isObjectDisposed(uiGroup) &&
            typeof uiGroup.set_child_above_sibling === 'function' &&
            (!this._visible || uiGroup.get_last_child?.() !== container)
        )
            uiGroup.set_child_above_sibling(container, null);

        if (!this._visible) {
            const wasVisibleWithOpacity = Boolean(container.visible) &&
                typeof container.opacity === 'number' &&
                container.opacity > 0;
            this._visible = true;
            container.remove_all_transitions?.();
            container.visible = true;
            if (this._animationsEnabled() && typeof container.ease === 'function') {
                if (!wasVisibleWithOpacity)
                    container.opacity = 0;
                container.ease({
                    opacity: 255,
                    duration: FADE_IN_MS,
                    mode: Clutter?.AnimationMode?.EASE_OUT_QUAD ?? DEFAULT_EASE_OUT_QUAD,
                });
            } else {
                container.opacity = 255;
            }
        }
    }

    hide() {
        if (!this._visible)
            return;

        this._visible = false;
        this._activeZoneId = null;
        const container = this._container;
        if (!container || isObjectDisposed(container))
            return;

        container.remove_all_transitions?.();
        if (this._animationsEnabled() && typeof container.ease === 'function') {
            container.ease({
                opacity: 0,
                duration: FADE_OUT_MS,
                mode: Clutter?.AnimationMode?.EASE_OUT_QUAD ?? DEFAULT_EASE_OUT_QUAD,
                onStopped: () => {
                    if (!this._visible && container && !isObjectDisposed(container))
                        container.visible = false;
                },
            });
        } else {
            container.opacity = 0;
            container.visible = false;
        }
    }

    destroy() {
        this._visible = false;
        this._clearTiles();
        const container = this._container;
        this._container = null;
        if (!container || isObjectDisposed(container))
            return;

        try {
            container.remove_all_transitions?.();
            const parent = container.get_parent?.();
            if (parent && !isObjectDisposed(parent))
                parent.remove_child(container);
            container.destroy();
        } catch {
            // Container already destroyed during shell teardown
        }
    }
}
