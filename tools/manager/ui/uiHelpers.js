/**
 * tools/manager/ui/uiHelpers.js
 *
 * Shared lightweight GTK 4 widget formatting, status/badge pill,
 * accessibility, and widget-tree helpers for Nomon Manager UI modules.
 */

import Gtk from 'gi://Gtk?version=4.0';

import {formatManagerDisplayName, shouldShowStatusPill} from '../logic/extensionModel.js';

export const PILL_TONE_CLASSES = [
    'nomon-manager-pill-error',
    'nomon-manager-pill-warning',
    'nomon-manager-pill-neutral',
];

/**
 * Resolves the display name for an extension model object.
 *
 * @param {object|null|undefined} ext
 * @returns {string}
 */
export function getExtensionDisplayName(ext) {
    if (!ext)
        return '';
    return ext.displayName || formatManagerDisplayName(ext.name) || ext.name || '';
}

/**
 * Updates a Gtk.Label only when the text actually changed to avoid redundant layout churn.
 *
 * @param {Gtk.Label|null|undefined} label
 * @param {string} nextText
 */
export function setLabelIfChanged(label, nextText) {
    if (!label)
        return;
    if (typeof label.get_label === 'function' && label.get_label() === nextText)
        return;
    label.set_label(nextText);
}

/**
 * Switches a pill widget's tone CSS class only when the target class changed.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {string} targetClass
 * @param {string|null} [currentClass]
 * @returns {string} The active tone CSS class.
 */
export function applyToneClass(widget, targetClass, currentClass = widget?._nomonToneClass ?? null) {
    if (!widget || currentClass === targetClass)
        return targetClass;

    for (const cls of PILL_TONE_CLASSES) {
        if (cls === targetClass)
            continue;
        if (typeof widget.has_css_class !== 'function' || widget.has_css_class(cls))
            widget.remove_css_class(cls);
    }
    if (typeof widget.has_css_class !== 'function' || !widget.has_css_class(targetClass))
        widget.add_css_class(targetClass);
    widget._nomonToneClass = targetClass;
    return targetClass;
}

/**
 * Applies optional badge pill text (e.g. "Beta", "Experimental") and visibility.
 *
 * @param {Gtk.Label|null|undefined} label
 * @param {string|null|undefined} badgeLabel
 */
export function applyBadgePill(label, badgeLabel) {
    if (!label)
        return;
    const text = typeof badgeLabel === 'string' ? badgeLabel.trim() : '';
    const visible = text.length > 0;
    if (label.visible !== visible)
        label.visible = visible;
    if (visible)
        setLabelIfChanged(label, text);
}

/**
 * Applies extension status pill visibility, text, and tone CSS class.
 *
 * @param {Gtk.Label|null|undefined} label
 * @param {object|null|undefined} status
 */
export function applyStatusPill(label, status) {
    if (!label)
        return;
    const visible = shouldShowStatusPill(status);
    if (label.visible !== visible)
        label.visible = visible;
    if (!visible)
        return;

    setLabelIfChanged(label, status.label);
    applyToneClass(label, `nomon-manager-pill-${status.tone}`);
}

/**
 * Sets both tooltip text and accessible label property on a GTK 4 button.
 *
 * @param {Gtk.Button|null|undefined} button
 * @param {string|null|undefined} labelText
 * @param {string|null|undefined} [tooltipText=labelText]
 */
export function setButtonAccessibleLabel(button, labelText, tooltipText = labelText) {
    if (!button || !labelText)
        return;
    if (tooltipText && typeof button.set_tooltip_text === 'function')
        button.set_tooltip_text(tooltipText);
    if (typeof button.update_property === 'function' && Gtk.AccessibleProperty?.LABEL !== undefined)
        button.update_property([Gtk.AccessibleProperty.LABEL], [labelText]);
}

/**
 * Returns true if `widget` is `ancestor` or a descendant of `ancestor`.
 *
 * @param {Gtk.Widget|null|undefined} widget
 * @param {Gtk.Widget|null|undefined} ancestor
 * @returns {boolean}
 */
export function isWidgetDescendantOf(widget, ancestor) {
    let cursor = widget;
    while (cursor) {
        if (cursor === ancestor)
            return true;
        cursor = cursor.get_parent?.() ?? null;
    }
    return false;
}
