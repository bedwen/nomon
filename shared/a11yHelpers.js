/**
 * shared/a11yHelpers.js
 *
 * Zero-dependency, change-guarded GNOME Shell accessibility helpers for
 * Clutter/St actors (`Atk.Role`, `accessible_name`, and `can_focus`).
 *
 * Caches previously applied values per actor in a WeakMap so repeated sync
 * calls with unchanged values never trigger redundant actor mutations.
 * Designed for explicit dependency injection and headless GJS unit testing
 * with zero GTK 4 or GI imports.
 */

const _actorA11yCache = new WeakMap();

function _getCache(actor) {
    let entry = _actorA11yCache.get(actor);
    if (!entry) {
        entry = {
            name: undefined,
            role: undefined,
            canFocus: undefined,
        };
        _actorA11yCache.set(actor, entry);
    }
    return entry;
}

/**
 * Resolves an ATK role value from either a direct enum value or a role key
 * string using an injected `Atk` namespace.
 *
 * @param {number|string|null|undefined} role
 * @param {object|null|undefined} [Atk=null]
 * @returns {number|null}
 */
export function resolveAtkRole(role, Atk = null) {
    if (role === null || role === undefined)
        return null;
    if (typeof role === 'string') {
        const key = role.trim();
        if (!key || !Atk?.Role)
            return null;
        const resolved = Atk.Role[key];
        return resolved !== undefined && resolved !== null ? resolved : null;
    }
    return role;
}

/**
 * Normalizes and joins non-empty accessible name segments into a concise label.
 *
 * @param {Array<string|number|null|undefined>} parts
 * @param {string} [separator=', ']
 * @returns {string}
 */
export function formatAccessibleParts(parts, separator = ', ') {
    if (!Array.isArray(parts) || parts.length === 0)
        return '';
    const cleaned = [];
    for (const part of parts) {
        if (part === null || part === undefined)
            continue;
        const text = String(part).replace(/\s+/g, ' ').trim();
        if (text)
            cleaned.push(text);
    }
    return cleaned.join(separator);
}

/**
 * Sets `accessible_name` on a GNOME Shell actor only when the normalized value changed.
 *
 * @param {object|null|undefined} actor
 * @param {string|null|undefined} name
 * @returns {boolean} True if an update was applied.
 */
export function setActorAccessibleName(actor, name) {
    if (!actor || typeof name !== 'string')
        return false;
    const normalized = name.replace(/\s+/g, ' ').trim();
    if (!normalized)
        return false;
    const cache = _getCache(actor);
    if (cache.name === normalized)
        return false;
    cache.name = normalized;
    actor.accessible_name = normalized;
    return true;
}

/**
 * Sets `accessible_role` on a GNOME Shell actor only when the resolved role changed.
 *
 * @param {object|null|undefined} actor
 * @param {number|string|null|undefined} role
 * @param {object} [deps]
 * @param {object|null|undefined} [deps.Atk=null]
 * @returns {boolean} True if an update was applied.
 */
export function setActorAccessibleRole(actor, role, {Atk = null} = {}) {
    if (!actor)
        return false;
    const resolved = resolveAtkRole(role, Atk);
    if (resolved === null || resolved === undefined)
        return false;
    const cache = _getCache(actor);
    if (cache.role === resolved)
        return false;
    cache.role = resolved;
    actor.accessible_role = resolved;
    return true;
}

/**
 * Sets `can_focus` on a GNOME Shell actor only when the boolean value changed.
 *
 * @param {object|null|undefined} actor
 * @param {boolean} canFocus
 * @returns {boolean} True if an update was applied.
 */
export function setActorCanFocus(actor, canFocus) {
    if (!actor)
        return false;
    const next = Boolean(canFocus);
    const cache = _getCache(actor);
    if (cache.canFocus === next)
        return false;
    cache.canFocus = next;
    actor.can_focus = next;
    return true;
}

/**
 * Applies `accessible_role`, `accessible_name`, and/or `can_focus` to a GNOME
 * Shell actor using change-guarded updates.
 *
 * @param {object|null|undefined} actor
 * @param {object} [options]
 * @param {string|null|undefined} [options.name]
 * @param {number|string|null|undefined} [options.role]
 * @param {boolean|undefined} [options.canFocus]
 * @param {object} [deps]
 * @param {object|null|undefined} [deps.Atk=null]
 * @returns {boolean} True if at least one property was updated.
 */
export function applyActorA11y(actor, {name, role, canFocus} = {}, deps = {}) {
    if (!actor)
        return false;
    let updated = false;
    if (role !== undefined && setActorAccessibleRole(actor, role, deps))
        updated = true;
    if (name !== undefined && setActorAccessibleName(actor, name))
        updated = true;
    if (canFocus !== undefined && setActorCanFocus(actor, canFocus))
        updated = true;
    return updated;
}
