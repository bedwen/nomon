/**
 * extensions/clip/logic/paletteFocusLogic.js
 *
 * Pure, GI-free keyboard focus-cycle transitions and synchronous search
 * debounce flush helpers for the Nomon Clip palette.
 */

export const PALETTE_FOCUS_TARGETS = Object.freeze([
    'search',
    'incognito',
    'clear',
    'tab',
    'rowActions',
]);

/**
 * Resolves the next keyboard focus target in the Nomon Clip palette cycle.
 *
 * Forward order:
 *   search -> incognito -> clear -> tab -> rowActions (when available) -> search
 * Backward order (Shift+Tab):
 *   exact reverse of the forward order.
 *
 * @param {string} currentTarget
 * @param {'forward'|'backward'} [direction='forward']
 * @param {object} [options]
 * @param {boolean} [options.hasRowActions=false]
 * @returns {'search'|'incognito'|'clear'|'tab'|'rowActions'}
 */
export function resolveNextPaletteFocusTarget(
    currentTarget,
    direction = 'forward',
    {hasRowActions = false} = {}
) {
    const isBackward = direction === 'backward';
    const includeRowActions = Boolean(hasRowActions);

    if (currentTarget === 'rowActions' && !includeRowActions)
        return isBackward ? 'tab' : 'search';

    const cycle = includeRowActions
        ? PALETTE_FOCUS_TARGETS
        : ['search', 'incognito', 'clear', 'tab'];

    const currentIndex = cycle.indexOf(currentTarget);
    if (currentIndex === -1)
        return 'search';

    const step = isBackward ? -1 : 1;
    return cycle[(currentIndex + step + cycle.length) % cycle.length];
}

/**
 * Resolves a Tab / Shift+Tab step from a focusable action button inside the
 * selected clipboard row.
 *
 * @param {number} currentActionIndex
 * @param {number} actionCount
 * @param {'forward'|'backward'} [direction='forward']
 * @returns {{target: 'rowAction'|'search'|'tab', index: number}}
 */
export function resolveRowActionFocusStep(
    currentActionIndex,
    actionCount,
    direction = 'forward'
) {
    const isBackward = direction === 'backward';
    const count = Number.isInteger(actionCount) && actionCount > 0 ? actionCount : 0;
    if (count === 0 || !Number.isInteger(currentActionIndex) ||
        currentActionIndex < 0 || currentActionIndex >= count) {
        return {target: isBackward ? 'tab' : 'search', index: -1};
    }

    if (isBackward) {
        if (currentActionIndex - 1 >= 0)
            return {target: 'rowAction', index: currentActionIndex - 1};
        return {target: 'tab', index: -1};
    }

    if (currentActionIndex + 1 < count)
        return {target: 'rowAction', index: currentActionIndex + 1};
    return {target: 'search', index: -1};
}

/**
 * Synchronously flushes a pending debounced search query before executing an
 * item-targeting keyboard shortcut.
 *
 * @param {object} params
 * @param {boolean} params.isPending
 * @param {() => void} params.cancel
 * @param {() => boolean} [params.isActive]
 * @param {() => string} [params.getQuery]
 * @param {(query: string) => void} [params.onQueryChanged]
 * @returns {boolean} True when a pending debounce was cancelled and flushed.
 */
export function flushPendingSearchQuery({
    isPending = false,
    cancel,
    isActive = () => true,
    getQuery = () => '',
    onQueryChanged,
} = {}) {
    if (!isPending)
        return false;

    if (typeof cancel === 'function')
        cancel();

    if (typeof isActive === 'function' && !isActive())
        return false;

    const query = typeof getQuery === 'function' ? (getQuery() ?? '') : '';
    if (typeof onQueryChanged === 'function')
        onQueryChanged(query);
    return true;
}
