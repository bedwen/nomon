/**
 * tools/manager/logic/previewRegistry.js
 *
 * Open/Closed Principle registry/factory for Nomon Manager vector previews.
 * Future @nomon.local extensions can register their own Cairo preview renderer
 * without modifying core UI classes.
 */

export class PreviewRegistry {
    /**
     * @param {(cr: any, width: number, height: number, context?: object) => void} fallbackRenderer
     */
    constructor(fallbackRenderer) {
        if (typeof fallbackRenderer !== 'function')
            throw new TypeError('PreviewRegistry requires a fallback renderer function');

        this._fallback = fallbackRenderer;
        this._renderers = new Map();
    }

    /**
     * Registers a vector preview renderer for a specific extension UUID.
     *
     * @param {string} uuid
     * @param {(cr: any, width: number, height: number, context?: object) => void} renderer
     * @returns {this}
     */
    register(uuid, renderer) {
        if (typeof uuid !== 'string' || !uuid.trim())
            throw new TypeError('Extension UUID must be a non-empty string');
        if (typeof renderer !== 'function')
            throw new TypeError(`Renderer for "${uuid}" must be a function`);

        this._renderers.set(uuid.trim(), renderer);
        return this;
    }

    /**
     * Removes a registered renderer for a UUID.
     *
     * @param {string} uuid
     * @returns {boolean}
     */
    unregister(uuid) {
        if (typeof uuid !== 'string')
            return false;
        return this._renderers.delete(uuid.trim());
    }

    /**
     * Returns true if a dedicated renderer is registered for the given UUID.
     *
     * @param {string} uuid
     * @returns {boolean}
     */
    has(uuid) {
        if (typeof uuid !== 'string')
            return false;
        return this._renderers.has(uuid.trim());
    }

    /**
     * Resolves the renderer for a UUID, falling back to the generic renderer
     * when no dedicated renderer is registered.
     *
     * @param {string|null|undefined} uuid
     * @returns {(cr: any, width: number, height: number, context?: object) => void}
     */
    resolve(uuid) {
        if (typeof uuid === 'string') {
            const found = this._renderers.get(uuid.trim());
            if (found)
                return found;
        }
        return this._fallback;
    }

    /**
     * Returns all registered extension UUIDs in insertion order.
     *
     * @returns {string[]}
     */
    listRegisteredUuids() {
        return Array.from(this._renderers.keys());
    }
}
