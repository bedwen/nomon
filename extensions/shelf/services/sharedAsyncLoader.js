/**
 * extensions/shelf/services/sharedAsyncLoader.js
 *
 * Cached dynamic loader for `shared/async.js` supporting both bundled
 * extension builds (`../lib/shared/async.js`) and direct repository-tree
 * GJS unit tests (`../../../shared/async.js`).
 */

let asyncHelpers = null;
let asyncHelpersPromise = null;

/**
 * Lazily loads and caches `shared/async.js`.
 *
 * @returns {Promise<typeof import('../../../shared/async.js')>}
 */
export function ensureAsyncHelpers() {
    if (asyncHelpers)
        return Promise.resolve(asyncHelpers);
    if (!asyncHelpersPromise) {
        asyncHelpersPromise = import('../lib/shared/async.js')
            .catch(() => import('../../../shared/async.js'))
            .then(mod => {
                asyncHelpers = mod;
                return asyncHelpers;
            });
    }
    return asyncHelpersPromise;
}
