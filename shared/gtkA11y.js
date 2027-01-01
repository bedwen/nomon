/**
 * shared/gtkA11y.js
 *
 * Shared, guarded GTK 4 accessibility helpers for Nomon Manager and Nomon Focus.
 * Caches previously applied property/state/relation values per widget in a WeakMap
 * so repeated sync calls with unchanged values never trigger redundant GTK updates.
 */

import Gtk from 'gi://Gtk?version=4.0';

const _widgetA11yCache = new WeakMap();

function _getCache(widget) {
    let entry = _widgetA11yCache.get(widget);
    if (!entry) {
        entry = {
            label: undefined,
            description: undefined,
            tooltip: undefined,
            labelledBy: undefined,
            selected: undefined,
            pressed: undefined,
        };
        _widgetA11yCache.set(widget, entry);
    }
    return entry;
}

/**
 * Sets Gtk.AccessibleProperty.LABEL on a GTK 4 widget only when the value changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {string|null|undefined} labelText
 * @returns {boolean} True if an update was applied.
 */
export function setAccessibleLabel(widget, labelText) {
    if (!widget || typeof labelText !== 'string' || !labelText)
        return false;
    const cache = _getCache(widget);
    if (cache.label === labelText)
        return false;
    cache.label = labelText;
    if (typeof widget.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined) {
        widget.update_property([Gtk.AccessibleProperty.LABEL], [labelText]);
        return true;
    }
    return false;
}

/**
 * Sets Gtk.AccessibleProperty.DESCRIPTION on a GTK 4 widget only when the value changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {string|null|undefined} descriptionText
 * @returns {boolean} True if an update was applied.
 */
export function setAccessibleDescription(widget, descriptionText) {
    if (!widget || typeof descriptionText !== 'string' || !descriptionText)
        return false;
    const cache = _getCache(widget);
    if (cache.description === descriptionText)
        return false;
    cache.description = descriptionText;
    if (typeof widget.update_property === 'function' && Gtk.AccessibleProperty?.DESCRIPTION !== undefined) {
        widget.update_property([Gtk.AccessibleProperty.DESCRIPTION], [descriptionText]);
        return true;
    }
    return false;
}

/**
 * Sets both tooltip text and Gtk.AccessibleProperty.LABEL on a GTK 4 button or control,
 * skipping redundant updates when values are unchanged.
 *
 * @param {Gtk.Widget|null|undefined} button
 * @param {string|null|undefined} labelText
 * @param {string|null|undefined} [tooltipText=labelText]
 * @returns {boolean} True if either tooltip or accessible label was updated.
 */
export function setButtonAccessibleLabel(button, labelText, tooltipText = labelText) {
    if (!button || typeof labelText !== 'string' || !labelText)
        return false;
    const cache = _getCache(button);
    let updated = false;
    if (typeof tooltipText === 'string' && tooltipText && cache.tooltip !== tooltipText) {
        cache.tooltip = tooltipText;
        if (typeof button.set_tooltip_text === 'function') {
            button.set_tooltip_text(tooltipText);
            updated = true;
        }
    }
    if (setAccessibleLabel(button, labelText))
        updated = true;
    return updated;
}

/**
 * Sets Gtk.AccessibleRelation.LABELLED_BY on a GTK 4 widget only when the target widget changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {Gtk.Widget|null|undefined} labelWidget
 * @returns {boolean} True if an update was applied.
 */
export function setAccessibleLabelledBy(widget, labelWidget) {
    if (!widget || !labelWidget)
        return false;
    const cache = _getCache(widget);
    if (cache.labelledBy === labelWidget)
        return false;
    cache.labelledBy = labelWidget;
    if (typeof widget.update_relation === 'function' && Gtk.AccessibleRelation?.LABELLED_BY !== undefined) {
        const isRealAccessible =
            (typeof Gtk.Widget === 'function' && labelWidget instanceof Gtk.Widget) ||
            (typeof Gtk.Accessible === 'function' && labelWidget instanceof Gtk.Accessible);
        let relationValue = labelWidget;
        if (isRealAccessible) {
            // Prefer new_from_list over new_from_array: GTK 4.14 has an inverted precondition
            // in gtk_accessible_list_new_from_array() that fails with Gtk-CRITICAL for non-empty arrays.
            if (typeof Gtk.AccessibleList?.new_from_list === 'function')
                relationValue = Gtk.AccessibleList.new_from_list([labelWidget]);
            else if (typeof Gtk.AccessibleList?.new_from_array === 'function')
                relationValue = Gtk.AccessibleList.new_from_array([labelWidget]);
        }
        widget.update_relation([Gtk.AccessibleRelation.LABELLED_BY], [relationValue]);
        return true;
    }
    return false;
}

/**
 * Sets Gtk.AccessibleState.SELECTED on a GTK 4 widget only when the boolean value changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {boolean} selected
 * @returns {boolean} True if an update was applied.
 */
export function setAccessibleSelected(widget, selected) {
    if (!widget)
        return false;
    const next = Boolean(selected);
    const cache = _getCache(widget);
    if (cache.selected === next)
        return false;
    cache.selected = next;
    if (typeof widget.update_state === 'function' && Gtk.AccessibleState?.SELECTED !== undefined) {
        widget.update_state([Gtk.AccessibleState.SELECTED], [next ? 1 : 0]);
        return true;
    }
    return false;
}

/**
 * Sets Gtk.AccessibleState.PRESSED on a GTK 4 widget only when the boolean value changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {boolean} pressed
 * @returns {boolean} True if an update was applied.
 */
export function setAccessiblePressed(widget, pressed) {
    if (!widget)
        return false;
    const next = Boolean(pressed);
    const cache = _getCache(widget);
    if (cache.pressed === next)
        return false;
    cache.pressed = next;
    if (typeof widget.update_state === 'function' && Gtk.AccessibleState?.PRESSED !== undefined) {
        const trueVal = Gtk.AccessibleTristate?.TRUE ?? 1;
        const falseVal = Gtk.AccessibleTristate?.FALSE ?? 0;
        widget.update_state([Gtk.AccessibleState.PRESSED], [next ? trueVal : falseVal]);
        return true;
    }
    return false;
}
