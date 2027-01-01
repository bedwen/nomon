/**
 * extensions/command/logic/commandRowReconciler.js
 *
 * Pure keyed row diffing, deterministic row signatures, and scroll-reset rules
 * for Nomon Command palette list reconciliation. Zero GI/Shell/UI/service imports.
 */

/**
 * Computes a deterministic visible signature for a command palette result item
 * so unchanged rows can be reused in place without destroying or mutating actors.
 *
 * @param {object|null|undefined} item
 * @returns {string}
 */
export function computeCommandRowSignature(item) {
    if (!item || typeof item !== 'object')
        return '';

    const id = typeof item.id === 'string' ? item.id : '';
    const title = typeof item.title === 'string' ? item.title : '';
    const subtitle = typeof item.subtitle === 'string' ? item.subtitle : '';
    const badge = typeof item.badge === 'string' ? item.badge : '';
    const category = typeof item.category === 'string' ? item.category : '';
    const iconName = typeof item.iconName === 'string' ? item.iconName : '';
    const appId = typeof item.appId === 'string'
        ? item.appId
        : (typeof item.app?.get_id === 'function' ? String(item.app.get_id() ?? '') : '');

    return [
        id,
        title,
        subtitle,
        badge,
        category,
        iconName,
        appId,
    ].join('\u001f');
}

/**
 * Computes a keyed (`item.id`) in-place reconciliation plan between currently
 * mounted row descriptors and the next ordered list of command results.
 *
 * @param {Array<{id: string, signature?: string}>} [prevRows=[]]
 * @param {Array<object>} [nextItems=[]]
 * @returns {{
 *   removedIds: string[],
 *   operations: Array<{
 *     id: string,
 *     index: number,
 *     action: 'create'|'reuse',
 *     changed: boolean,
 *     moved: boolean,
 *     signature: string,
 *     item: object,
 *   }>,
 * }}
 */
export function computeCommandRowReconciliationPlan(prevRows = [], nextItems = []) {
    const previousList = Array.isArray(prevRows) ? prevRows : [];
    const nextList = Array.isArray(nextItems) ? nextItems : [];

    const prevMap = new Map();
    for (let i = 0; i < previousList.length; i++) {
        const entry = previousList[i];
        if (entry && typeof entry.id === 'string' && entry.id)
            prevMap.set(entry.id, {entry, prevIndex: i});
    }

    const nextIds = new Set();
    for (const item of nextList) {
        if (item && typeof item.id === 'string' && item.id)
            nextIds.add(item.id);
    }

    const removedIds = [];
    const survivingPrevOrder = [];
    for (const entry of previousList) {
        if (!entry || typeof entry.id !== 'string' || !entry.id)
            continue;
        if (!nextIds.has(entry.id))
            removedIds.push(entry.id);
        else
            survivingPrevOrder.push(entry.id);
    }

    const survivingIndexMap = new Map();
    for (let i = 0; i < survivingPrevOrder.length; i++)
        survivingIndexMap.set(survivingPrevOrder[i], i);

    const operations = [];
    const seenNextIds = new Set();
    let reusedSeen = 0;

    for (let i = 0; i < nextList.length; i++) {
        const item = nextList[i];
        if (!item || typeof item.id !== 'string' || !item.id || seenNextIds.has(item.id))
            continue;
        seenNextIds.add(item.id);

        const targetIndex = operations.length;
        const signature = computeCommandRowSignature(item);
        const existing = prevMap.get(item.id);

        if (!existing) {
            operations.push({
                id: item.id,
                index: targetIndex,
                action: 'create',
                changed: true,
                moved: false,
                signature,
                item,
            });
            continue;
        }

        const changed = existing.entry.signature !== signature;
        const expectedSurvivingIdx = survivingIndexMap.get(item.id);
        const moved = expectedSurvivingIdx !== reusedSeen || existing.prevIndex !== targetIndex;
        reusedSeen++;

        operations.push({
            id: item.id,
            index: targetIndex,
            action: 'reuse',
            changed,
            moved,
            signature,
            item,
        });
    }

    return {removedIds, operations};
}

/**
 * Determines whether the command results scroll view should reset to top (0).
 * Resets on initial render or whenever the query text or active category changes.
 *
 * @param {{query?: string, category?: string|null}|null|undefined} prevContext
 * @param {{query?: string, category?: string|null}|null|undefined} nextContext
 * @returns {boolean}
 */
export function shouldResetCommandScroll(prevContext, nextContext) {
    if (!prevContext || typeof prevContext !== 'object')
        return true;

    const prevQuery = typeof prevContext.query === 'string' ? prevContext.query : '';
    const nextQuery = typeof nextContext?.query === 'string' ? nextContext.query : '';
    const prevCategory = typeof prevContext.category === 'string' ? prevContext.category : null;
    const nextCategory = typeof nextContext?.category === 'string' ? nextContext.category : null;

    return prevQuery !== nextQuery || prevCategory !== nextCategory;
}
