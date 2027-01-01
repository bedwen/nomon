/**
 * tools/focus/logic/focusShortcutLogic.js
 *
 * Pure keyboard shortcut and close-confirmation decision logic for the
 * standalone Nomon Focus window. Zero GI, UI, or service imports.
 */

export const SHORTCUT_ACTIONS = Object.freeze({
    NONE: 'none',
    DISMISS_DURATION_POPOVER: 'dismiss_duration_popover',
    DISMISS_TAG_POPOVER: 'dismiss_tag_popover',
    DISMISS_MAIN_MENU: 'dismiss_main_menu',
    DISMISS_DROPDOWN: 'dismiss_dropdown',
    DISMISS_SUGGESTION: 'dismiss_suggestion',
    SWITCH_TO_TIMER_TAB: 'switch_to_timer_tab',
    TOGGLE_TIMER: 'toggle_timer',
});

/**
 * Resolves the action for bare window-level keyboard shortcuts (`Escape` and
 * `Space`) in Nomon Focus without closing the window on bare `Escape` or
 * toggling the timer while on Statistics / interactive controls.
 *
 * @param {object} [context]
 * @param {string} [context.key]
 * @param {boolean} [context.hasModifiers=false]
 * @param {boolean} [context.setupDialogOpen=false]
 * @param {boolean} [context.closeConfirmOpen=false]
 * @param {boolean} [context.durationPopoverOpen=false]
 * @param {boolean} [context.tagPopoverOpen=false]
 * @param {boolean} [context.mainMenuOpen=false]
 * @param {boolean} [context.dropdownOpen=false]
 * @param {boolean} [context.suggestionVisible=false]
 * @param {string} [context.activeTab='timer']
 * @param {boolean} [context.interactiveControlFocused=false]
 * @param {string} [context.timerStatus='idle']
 * @returns {{action: string, handled: boolean}}
 */
export function resolveFocusShortcutAction({
    key = '',
    hasModifiers = false,
    setupDialogOpen = false,
    closeConfirmOpen = false,
    durationPopoverOpen = false,
    tagPopoverOpen = false,
    mainMenuOpen = false,
    dropdownOpen = false,
    suggestionVisible = false,
    activeTab = 'timer',
    interactiveControlFocused = false,
} = {}) {
    if (setupDialogOpen || closeConfirmOpen || hasModifiers)
        return {action: SHORTCUT_ACTIONS.NONE, handled: false};

    if (key === 'escape') {
        if (durationPopoverOpen)
            return {action: SHORTCUT_ACTIONS.DISMISS_DURATION_POPOVER, handled: true};
        if (tagPopoverOpen)
            return {action: SHORTCUT_ACTIONS.DISMISS_TAG_POPOVER, handled: true};
        if (mainMenuOpen)
            return {action: SHORTCUT_ACTIONS.DISMISS_MAIN_MENU, handled: true};
        if (dropdownOpen)
            return {action: SHORTCUT_ACTIONS.DISMISS_DROPDOWN, handled: true};
        if (suggestionVisible)
            return {action: SHORTCUT_ACTIONS.DISMISS_SUGGESTION, handled: true};
        if (activeTab === 'stats')
            return {action: SHORTCUT_ACTIONS.SWITCH_TO_TIMER_TAB, handled: true};
        return {action: SHORTCUT_ACTIONS.NONE, handled: false};
    }

    if (key === 'space') {
        if (durationPopoverOpen || tagPopoverOpen || mainMenuOpen || dropdownOpen)
            return {action: SHORTCUT_ACTIONS.NONE, handled: false};
        if (activeTab !== 'timer')
            return {action: SHORTCUT_ACTIONS.NONE, handled: false};
        if (interactiveControlFocused)
            return {action: SHORTCUT_ACTIONS.NONE, handled: false};
        return {action: SHORTCUT_ACTIONS.TOGGLE_TIMER, handled: true};
    }

    return {action: SHORTCUT_ACTIONS.NONE, handled: false};
}

/**
 * Returns true when closing the standalone Focus window should ask the user
 * for confirmation (active local timer not backed by the Shell D-Bus timer).
 *
 * @param {object} [params]
 * @param {boolean} [params.usingDbus=false]
 * @param {string} [params.timerStatus='idle']
 * @returns {boolean}
 */
export function shouldConfirmWindowClose({usingDbus = false, timerStatus = 'idle'} = {}) {
    if (usingDbus)
        return false;
    return timerStatus === 'running' || timerStatus === 'paused';
}
