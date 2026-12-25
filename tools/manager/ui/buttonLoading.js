/**
 * tools/manager/ui/buttonLoading.js
 *
 * Unified button loading/busy/spinner/disabled state controller for Nomon Manager.
 * Consolidates scoped ref-counted loading (toolbar & legacy action buttons) and
 * declarative per-extension busy states into a single WeakMap-backed state machine
 * with safe error rollback so buttons never get stuck disabled or lose labels/icons.
 */

import Gtk from 'gi://Gtk?version=4.0';

/**
 * Returns true when a GTK widget is still attached to a live parent and root.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {object} [options]
 * @param {boolean} [options.disposed=false]
 * @returns {boolean}
 */
export function isWidgetAttached(widget, {disposed = false} = {}) {
    if (!widget || disposed)
        return false;

    try {
        if (typeof widget.get_parent === 'function' && !widget.get_parent())
            return false;
        if (typeof widget.get_root === 'function' && !widget.get_root())
            return false;
        return true;
    } catch {
        return false;
    }
}

/**
 * Creates a spinner (optionally paired with a label) for an in-flight button state.
 *
 * @param {string|null} [loadingLabel=null]
 * @returns {Gtk.Widget}
 */
export function createLoadingChild(loadingLabel = null) {
    const spinner = new Gtk.Spinner({spinning: true});
    if (!loadingLabel)
        return spinner;

    const box = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        halign: Gtk.Align.CENTER,
    });
    box.append(spinner);
    box.append(new Gtk.Label({label: loadingLabel}));
    return box;
}

/**
 * Manages loading/busy state for GTK 4 buttons across both:
 * 1. Scoped ref-counted loading (`setLoading` / `withLoading`) for global toolbar
 *    actions and legacy non-UUID `withActionLoading` callers.
 * 2. Declarative busy state (`syncState`) for per-extension action buttons and
 *    dependency refresh buttons.
 */
export class ButtonLoadingController {
    /**
     * @param {object} [options]
     * @param {() => boolean} [options.isDisposed]
     * @param {(loadingLabel: string|null) => Gtk.Widget} [options.createChild]
     * @param {(widget: Gtk.Widget) => boolean} [options.isAttached]
     */
    constructor({
        isDisposed = () => false,
        createChild = createLoadingChild,
        isAttached = null,
    } = {}) {
        this._states = new WeakMap();
        this._isDisposed = isDisposed;
        this._createChild = createChild;
        this._isAttached = isAttached ?? (widget => isWidgetAttached(widget, {disposed: this._isDisposed()}));
    }

    /**
     * Returns true if a button currently has any active loading/busy state tracked.
     *
     * @param {Gtk.Button|null|undefined} button
     * @returns {boolean}
     */
    isLoading(button) {
        return Boolean(button && this._states.has(button));
    }

    /**
     * Runs an async function while holding a scoped ref-counted loading state on `button`.
     * Always restores button state on both resolution and rejection.
     *
     * @template T
     * @param {Gtk.Button|null|undefined} button
     * @param {() => Promise<T>|T} fn
     * @param {object} [options]
     * @param {string|null} [options.loadingLabel=null]
     * @param {(() => string|null|undefined)|null} [options.resolveLabel=null]
     * @returns {Promise<T>}
     */
    async withLoading(button, fn, {loadingLabel = null, resolveLabel = null} = {}) {
        if (!button)
            return fn();

        this.setLoading(button, true, {loadingLabel});
        try {
            return await fn();
        } finally {
            this.setLoading(button, false, {resolveLabel});
        }
    }

    /**
     * Begins or ends a scoped ref-counted loading state on `button`.
     *
     * @param {Gtk.Button|null|undefined} button
     * @param {boolean} loading
     * @param {object} [options]
     * @param {string|null} [options.loadingLabel=null]
     * @param {(() => string|null|undefined)|null} [options.resolveLabel=null]
     */
    setLoading(button, loading, {loadingLabel = null, resolveLabel = null} = {}) {
        if (!button)
            return;

        if (!loading) {
            this._endScopedLoading(button, {resolveLabel});
            return;
        }

        if (!this._isAttached(button))
            return;

        const existing = this._states.get(button);
        if (existing?.mode === 'scoped') {
            let loadingChild;
            try {
                loadingChild = this._createChild(loadingLabel);
                button.set_child(loadingChild);
                existing.count += 1;
                existing.loadingLabel = loadingLabel;
                existing.loadingChild = loadingChild;
                button.sensitive = false;
            } catch (err) {
                console.warn('[Nomon Manager] Failed to update nested button loading state:', err);
            }
            return;
        }

        const prevSensitive = button.sensitive;
        const {restoreWidthRequest, widthModified} = this._preserveWidth(button, existing);

        let loadingChild;
        try {
            loadingChild = this._createChild(loadingLabel);
            const savedLabel = existing ? existing.label : button.label;
            const savedIconName = existing ? existing.iconName : button.icon_name;
            const savedSensitive = existing ? existing.sensitive : prevSensitive;

            button.set_child(loadingChild);
            this._states.set(button, {
                mode: 'scoped',
                count: 1,
                loadingLabel,
                loadingChild,
                restoreWidthRequest,
                label: savedLabel,
                iconName: savedIconName,
                sensitive: savedSensitive,
            });
            button.sensitive = false;
        } catch (err) {
            this._rollbackFailedEnter(button, existing, {restoreWidthRequest, widthModified, prevSensitive});
            console.warn('[Nomon Manager] Failed to set button loading state:', err);
        }
    }

    /**
     * Synchronizes a button's declarative busy/idle state (used by per-extension actions
     * and dependency refresh buttons). Safely defers visual mutation if a scoped
     * `setLoading` lock is currently active on the same button.
     *
     * @param {Gtk.Button|null|undefined} button
     * @param {object} options
     * @param {boolean} options.busy
     * @param {string|null} [options.loadingLabel=null]
     * @param {string|null} [options.label=null]
     * @param {string|null} [options.iconName=null]
     * @param {boolean} [options.sensitive=true]
     */
    syncState(button, {busy, loadingLabel = null, label = null, iconName = null, sensitive = true}) {
        if (!button)
            return;

        const current = this._states.get(button);

        // Preserve active scoped ref-counted loading lock; record latest target label/sensitivity
        if (current?.mode === 'scoped') {
            if (iconName !== null) {
                current.iconName = iconName;
                current.label = null;
            } else if (label !== null) {
                current.label = label;
            }
            current.sensitive = sensitive;
            return;
        }

        if (busy) {
            if (current && current.loadingLabel === loadingLabel) {
                if (button.sensitive !== false)
                    button.sensitive = false;
                return;
            }
            if (!this._isAttached(button))
                return;

            const prevSensitive = button.sensitive;
            const {restoreWidthRequest, widthModified} = this._preserveWidth(button, current);

            try {
                const loadingChild = this._createChild(loadingLabel);
                button.set_child(loadingChild);
                this._states.set(button, {
                    mode: 'busy',
                    count: 1,
                    loadingLabel,
                    loadingChild,
                    restoreWidthRequest,
                    label: label ?? current?.label ?? button.label,
                    iconName: iconName ?? current?.iconName ?? button.icon_name,
                    sensitive,
                });
                button.sensitive = false;
            } catch (err) {
                this._rollbackFailedEnter(button, current, {restoreWidthRequest, widthModified, prevSensitive});
                console.warn('[Nomon Manager] Failed to set per-extension button busy state:', err);
            }
            return;
        }

        if (current) {
            this._states.delete(button);
            this._restoreButtonContent(button, current, {
                label: label ?? current.label,
                iconName: iconName ?? current.iconName,
                sensitive,
            });
            return;
        }

        if (iconName) {
            if (button.icon_name !== iconName)
                button.set_icon_name(iconName);
        } else if (label !== null && button.label !== label) {
            button.set_label(label);
        }

        if (button.sensitive !== sensitive)
            button.sensitive = sensitive;
    }

    _endScopedLoading(button, {resolveLabel = null} = {}) {
        const saved = this._states.get(button);
        if (saved?.mode === 'scoped' && saved.count > 1) {
            saved.count -= 1;
            return;
        }

        this._states.delete(button);

        if (!this._isAttached(button))
            return;

        if (!saved) {
            try {
                button.sensitive = true;
            } catch (err) {
                console.warn('[Nomon Manager] Skipping button restore for detached widget:', err);
            }
            return;
        }

        let nextLabel = saved.label;
        if (!saved.iconName && typeof resolveLabel === 'function') {
            const resolved = resolveLabel();
            if (resolved !== null && resolved !== undefined)
                nextLabel = resolved;
        }

        this._restoreButtonContent(button, saved, {
            label: nextLabel,
            iconName: saved.iconName,
            sensitive: saved.sensitive ?? true,
        });
    }

    _preserveWidth(button, existing) {
        if (existing)
            return {restoreWidthRequest: existing.restoreWidthRequest, widthModified: false};

        const currentWidth = button.get_width?.() ?? 0;
        const prevWidthRequest = typeof button.width_request === 'number'
            ? button.width_request
            : -1;
        if (currentWidth > 0 && prevWidthRequest < currentWidth) {
            button.width_request = currentWidth;
            return {restoreWidthRequest: prevWidthRequest, widthModified: true};
        }
        return {restoreWidthRequest: undefined, widthModified: false};
    }

    _rollbackFailedEnter(button, existing, {restoreWidthRequest, widthModified, prevSensitive}) {
        if (!existing)
            this._states.delete(button);
        try {
            if (widthModified && restoreWidthRequest !== undefined)
                button.width_request = restoreWidthRequest;
            if (!existing && button.sensitive !== prevSensitive)
                button.sensitive = prevSensitive;
        } catch {
            // Widget already detached or disposed
        }
    }

    _restoreButtonContent(button, saved, {label = null, iconName = null, sensitive = true}) {
        if (!this._isAttached(button))
            return;

        try {
            if (saved.restoreWidthRequest !== undefined)
                button.width_request = saved.restoreWidthRequest;

            if (button.get_child?.() === saved.loadingChild) {
                if (iconName)
                    button.set_icon_name(iconName);
                else if (label !== null && label !== undefined)
                    button.set_label(label);
            }
        } catch (err) {
            console.warn('[Nomon Manager] Failed to restore button content:', err);
        } finally {
            try {
                if (button.sensitive !== sensitive)
                    button.sensitive = sensitive;
            } catch (err) {
                console.warn('[Nomon Manager] Skipping button sensitivity restore for detached widget:', err);
            }
        }
    }
}
