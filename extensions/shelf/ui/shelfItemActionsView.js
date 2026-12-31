/**
 * extensions/shelf/ui/shelfItemActionsView.js
 *
 * Pure UI helper building the per-item "Transform in Nomon File" action
 * button for Shelf items. Zero `../services/` imports.
 */

import St from 'gi://St';

export const TRANSFORM_IN_FILE_LABEL = 'Transform in Nomon File';

/**
 * Returns whether a shelf item can be transformed in Nomon File.
 *
 * @param {object|null} item
 * @param {object} [options]
 * @param {boolean} [options.synergyFileBridge=true]
 * @returns {boolean}
 */
export function canTransformShelfItem(item, {synergyFileBridge = true} = {}) {
    if (!synergyFileBridge || !item || item.missing)
        return false;
    const kind = item.kind ?? item.type;
    if (kind === 'file')
        return Boolean(item.uri || item.path);
    if (kind === 'image')
        return Boolean(item.imageFile || item.uri || item.path);
    return false;
}

/**
 * Creates a compact per-item "Transform in Nomon File" button that delegates
 * asynchronously to the injected `onTransformItem` callback.
 *
 * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
 * @param {object} item
 * @param {object} [options]
 * @param {(item: object, opts: {stageBackToShelf: boolean}) => (void|Promise<unknown>)} [options.onTransformItem]
 * @param {boolean} [options.synergyFileBridge=true]
 * @param {boolean} [options.stageBackToShelf=true]
 * @returns {St.Button|null}
 */
export function createTransformInFileButton(tracker, item, {
    onTransformItem = null,
    synergyFileBridge = true,
    stageBackToShelf = true,
} = {}) {
    if (!canTransformShelfItem(item, {synergyFileBridge}))
        return null;

    const btn = new St.Button({
        style_class: 'nomon-shelf-slot nomon-shelf-transform-btn',
        accessible_name: TRANSFORM_IN_FILE_LABEL,
        reactive: true,
        can_focus: true,
        child: new St.Icon({
            icon_name: 'applications-engineering-symbolic',
            icon_size: 14,
        }),
    });

    if (tracker && typeof onTransformItem === 'function') {
        tracker.connect(btn, 'clicked', () => {
            Promise.resolve(onTransformItem(item, {stageBackToShelf: Boolean(stageBackToShelf)}))
                .catch(() => {});
        });
    }

    return btn;
}
