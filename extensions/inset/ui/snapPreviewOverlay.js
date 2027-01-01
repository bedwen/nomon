/**
 * ui/snapPreviewOverlay.js
 *
 * Lightweight translucent St.Widget preview overlay for Nomon Inset edge/corner
 * drag-snap and smart BSP split/swap drop targets.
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

export class SnapPreviewOverlay {
    constructor(tracker, {
        uiGroup = null,
        animationsEnabled = null,
        createActor = null,
    } = {}) {
        this._tracker = tracker;
        this._uiGroupOverride = uiGroup;
        this._animationsEnabledOverride = typeof animationsEnabled === 'function'
            ? animationsEnabled
            : null;
        this._createActorOverride = typeof createActor === 'function'
            ? createActor
            : null;
        this._actor = null;
        this._label = null;
        this._visible = false;
        this._currentVariant = 'default';
        this._lastRect = null;
        this._lastLabelText = '';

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

    _ensureActor() {
        if (this._actor && !isObjectDisposed(this._actor))
            return this._actor;

        const uiGroup = this._getUiGroup();
        if (!uiGroup || isObjectDisposed(uiGroup))
            return null;

        if (this._createActorOverride) {
            const created = this._createActorOverride();
            this._actor = created?.actor ?? created;
            this._label = created?.label ?? null;
        } else {
            this._label = new St.Label({
                style_class: 'nomon-inset-snap-label',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
                reactive: false,
                can_focus: false,
                visible: false,
            });

            this._actor = new St.Bin({
                style_class: 'nomon-inset-snap-preview',
                child: this._label,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
                can_focus: false,
                track_hover: false,
                visible: false,
                opacity: 0,
            });
        }

        // Attach to uiGroup without reserving struts (affectsStruts: false).
        this._currentVariant = 'default';
        this._lastRect = null;
        this._lastLabelText = '';
        uiGroup.add_child(this._actor);
        return this._actor;
    }

    show(rect, {label = '', variant = 'default'} = {}) {
        if (this._tracker.disposed)
            return;
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            this.hide();
            return;
        }

        const actor = this._ensureActor();
        if (!actor || isObjectDisposed(actor))
            return;

        const nextVariant = variant === 'swap' ? 'swap' : 'default';
        if (nextVariant !== this._currentVariant) {
            this._currentVariant = nextVariant;
            actor.style_class = nextVariant === 'swap'
                ? 'nomon-inset-snap-preview-swap'
                : 'nomon-inset-snap-preview';
        }

        const nextRect = {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
        };

        if (
            !this._lastRect ||
            this._lastRect.x !== nextRect.x ||
            this._lastRect.y !== nextRect.y ||
            this._lastRect.width !== nextRect.width ||
            this._lastRect.height !== nextRect.height
        ) {
            actor.set_position(nextRect.x, nextRect.y);
            actor.set_size(nextRect.width, nextRect.height);
            this._lastRect = nextRect;
        }

        if (this._label && !isObjectDisposed(this._label)) {
            const text = typeof label === 'string' ? label.trim() : '';
            if (text !== this._lastLabelText) {
                this._lastLabelText = text;
                this._label.text = text;
                this._label.visible = text.length > 0;
            }
        }

        const uiGroup = this._getUiGroup();
        if (
            uiGroup &&
            !isObjectDisposed(uiGroup) &&
            typeof uiGroup.set_child_above_sibling === 'function' &&
            (!this._visible || uiGroup.get_last_child?.() !== actor)
        )
            uiGroup.set_child_above_sibling(actor, null);

        if (!this._visible) {
            const wasVisibleWithOpacity = Boolean(actor.visible) &&
                typeof actor.opacity === 'number' &&
                actor.opacity > 0;
            this._visible = true;
            actor.remove_all_transitions?.();
            actor.visible = true;
            if (this._animationsEnabled() && typeof actor.ease === 'function') {
                if (!wasVisibleWithOpacity)
                    actor.opacity = 0;
                actor.ease({
                    opacity: 255,
                    duration: FADE_IN_MS,
                    mode: Clutter?.AnimationMode?.EASE_OUT_QUAD ?? DEFAULT_EASE_OUT_QUAD,
                });
            } else {
                actor.opacity = 255;
            }
        }
    }

    hide() {
        this._lastRect = null;
        if (!this._visible)
            return;

        this._visible = false;
        const actor = this._actor;
        if (!actor || isObjectDisposed(actor))
            return;

        actor.remove_all_transitions?.();
        if (this._animationsEnabled() && typeof actor.ease === 'function') {
            actor.ease({
                opacity: 0,
                duration: FADE_OUT_MS,
                mode: Clutter?.AnimationMode?.EASE_OUT_QUAD ?? DEFAULT_EASE_OUT_QUAD,
                onStopped: () => {
                    if (!this._visible && actor && !isObjectDisposed(actor))
                        actor.visible = false;
                },
            });
        } else {
            actor.opacity = 0;
            actor.visible = false;
        }
    }

    destroy() {
        this._visible = false;
        this._lastRect = null;
        this._lastLabelText = '';
        const actor = this._actor;
        this._actor = null;
        this._label = null;
        if (!actor || isObjectDisposed(actor))
            return;

        try {
            actor.remove_all_transitions?.();
            const parent = actor.get_parent?.();
            if (parent && !isObjectDisposed(parent))
                parent.remove_child(actor);
            actor.destroy();
        } catch {
            // Actor already destroyed during shell teardown
        }
    }
}
