/**
 * extensions/clip/logic/rowReconciler.js
 *
 * Pure keyed row diffing, state fingerprinting, and scroll-reset rules for
 * Nomon Clip palette list reconciliation. Zero GI/Shell/UI/service imports.
 */

/**
 * Computes a deterministic row-visible signature for a clipboard item at a
 * given list index so unchanged rows can be reused without re-mutating actors.
 *
 * @param {object|null|undefined} item
 * @param {number} index
 * @returns {string}
 */
export function computeRowSignature(item, index) {
    if (!item || typeof item !== 'object')
        return '';

    const pinned = item.pinned ? '1' : '0';
    const kind = typeof item.kind === 'string' ? item.kind : 'text';
    const preview = typeof item.preview === 'string' && item.preview
        ? item.preview
        : (typeof item.text === 'string' ? item.text : '');
    const host = typeof item.host === 'string' ? item.host : '';
    const colorValue = typeof item.colorValue === 'string' ? item.colorValue : '';
    const byteSize = Number.isFinite(item.byteSize) ? item.byteSize : 0;
    const urisCount = Array.isArray(item.uris) ? item.uris.length : 0;
    const imageFile = typeof item.imageFile === 'string' ? item.imageFile : '';
    const imagePath = typeof item.imagePath === 'string' ? item.imagePath : '';
    const quickIndex = Number.isInteger(index) && index >= 0 && index < 9 ? index + 1 : 0;

    return [
        pinned,
        kind,
        quickIndex,
        byteSize,
        urisCount,
        host,
        colorValue,
        imageFile,
        imagePath,
        preview,
    ].join('\u001f');
}

/**
 * Computes a keyed (`item.id`) in-place reconciliation plan between currently
 * mounted row descriptors and the next ordered slice of clipboard items.
 *
 * @param {Array<{id: string, kind?: string, signature?: string}>} prevRows
 * @param {Array<object>} nextItems
 * @returns {{
 *   removedIds: string[],
 *   operations: Array<{
 *     id: string,
 *     index: number,
 *     action: 'create'|'reuse',
 *     changed: boolean,
 *     moved: boolean,
 *     kindChanged: boolean,
 *     signature: string,
 *     item: object,
 *   }>,
 * }}
 */
export function computeRowReconciliationPlan(prevRows = [], nextItems = []) {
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
    let reusedSeen = 0;
    for (let i = 0; i < nextList.length; i++) {
        const item = nextList[i];
        if (!item || typeof item.id !== 'string' || !item.id)
            continue;

        const signature = computeRowSignature(item, i);
        const existing = prevMap.get(item.id);
        const itemKind = typeof item.kind === 'string' ? item.kind : 'text';

        if (!existing) {
            operations.push({
                id: item.id,
                index: i,
                action: 'create',
                changed: true,
                moved: false,
                kindChanged: false,
                signature,
                item,
            });
            continue;
        }

        const prevKind = typeof existing.entry.kind === 'string' ? existing.entry.kind : 'text';
        const kindChanged = prevKind !== itemKind;
        const changed = kindChanged || existing.entry.signature !== signature;
        const expectedSurvivingIdx = survivingIndexMap.get(item.id);
        const moved = expectedSurvivingIdx !== reusedSeen || existing.prevIndex !== i;
        reusedSeen++;

        operations.push({
            id: item.id,
            index: i,
            action: kindChanged ? 'create' : 'reuse',
            changed,
            moved: !kindChanged && moved,
            kindChanged,
            signature,
            item,
        });
    }

    return {removedIds, operations};
}

/**
 * Determines whether the palette scroll view should reset to top (0).
 * Resets only on initial open or when the active tab or search query changes;
 * preserves scroll position across pin, delete, and new-capture refreshes.
 *
 * @param {{query?: string, tab?: string}|null|undefined} prevContext
 * @param {{query?: string, tab?: string}|null|undefined} nextContext
 * @returns {boolean}
 */
export function shouldResetScrollPosition(prevContext, nextContext) {
    if (!prevContext || typeof prevContext !== 'object')
        return true;

    const prevQuery = typeof prevContext.query === 'string' ? prevContext.query : '';
    const nextQuery = typeof nextContext?.query === 'string' ? nextContext.query : '';
    const prevTab = typeof prevContext.tab === 'string' ? prevContext.tab : 'all';
    const nextTab = typeof nextContext?.tab === 'string' ? nextContext.tab : 'all';

    return prevQuery !== nextQuery || prevTab !== nextTab;
}
