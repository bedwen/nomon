/**
 * extensions/command/logic/providerRegistryLogic.js
 *
 * Pure, GI-free modular provider registry for Nomon Command:
 * - Registration and unregistration of command providers
 * - Category-scoped query dispatch with per-provider error isolation
 * - Deterministic ranking, deduplication by stable result ID, and clamping
 */

import {parseCommandQuery} from './commandQueryLogic.js';

export const DEFAULT_MAX_RESULTS = 8;
export const MIN_MAX_RESULTS = 1;
export const MAX_MAX_RESULTS = 30;

/**
 * Clamps maxResults into `[MIN_MAX_RESULTS, MAX_MAX_RESULTS]`.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function clampMaxResults(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return DEFAULT_MAX_RESULTS;
    return Math.min(Math.max(Math.floor(value), MIN_MAX_RESULTS), MAX_MAX_RESULTS);
}

/**
 * Normalizes a provider result item into a safe, predictable shape.
 *
 * @param {object|null|undefined} item
 * @param {object} provider
 * @returns {object|null}
 */
function normalizeResult(item, provider) {
    if (!item || typeof item !== 'object')
        return null;

    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!id || !title)
        return null;

    const baseScore = typeof item.score === 'number' && Number.isFinite(item.score)
        ? item.score
        : 0;
    const priorityBoost = typeof provider.priority === 'number' && Number.isFinite(provider.priority)
        ? provider.priority
        : 0;

    return {
        id,
        providerId: provider.id,
        category: typeof item.category === 'string' ? item.category : provider.category,
        title,
        subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
        iconName: typeof item.iconName === 'string' && item.iconName.trim()
            ? item.iconName.trim()
            : 'system-run-symbolic',
        app: item.app ?? null,
        badge: typeof item.badge === 'string' ? item.badge : null,
        copyText: typeof item.copyText === 'string' ? item.copyText : null,
        actionHint: typeof item.actionHint === 'string' ? item.actionHint : 'Run',
        score: baseScore,
        rankScore: baseScore + priorityBoost,
        execute: typeof item.execute === 'function' ? item.execute : null,
    };
}

/**
 * Deduplicates normalized results by `id` (retaining the highest `rankScore`),
 * sorts deterministically, and slices to `maxResults`.
 *
 * @param {Array<object>} items
 * @param {number} [maxResults=DEFAULT_MAX_RESULTS]
 * @returns {Array<object>}
 */
export function rankAndDeduplicateResults(items = [], maxResults = DEFAULT_MAX_RESULTS) {
    if (!Array.isArray(items) || items.length === 0)
        return [];

    const limit = clampMaxResults(maxResults);
    const byId = new Map();

    for (const item of items) {
        if (!item || typeof item.id !== 'string' || !item.id)
            continue;
        const existing = byId.get(item.id);
        if (!existing || (item.rankScore ?? 0) > (existing.rankScore ?? 0))
            byId.set(item.id, item);
    }

    const unique = Array.from(byId.values());
    unique.sort((a, b) => {
        const diff = (b.rankScore ?? 0) - (a.rankScore ?? 0);
        if (diff !== 0)
            return diff;
        const titleCmp = String(a.title ?? '').localeCompare(String(b.title ?? ''));
        if (titleCmp !== 0)
            return titleCmp;
        return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });

    return unique.slice(0, limit);
}

/**
 * Normalizes a raw action execution return value into a structured feedback
 * object `{ok, message, keepOpen}`.
 *
 * - Structured `{ok: boolean, message?, keepOpen?}` objects are preserved.
 * - Explicit `false` indicates a failure and keeps the palette open.
 * - Truthy or `undefined` return values indicate a silent success that closes
 *   the palette immediately.
 *
 * @param {unknown} rawResult
 * @param {string} [fallbackErrorMessage='Action failed']
 * @returns {{ok: boolean, message: string, keepOpen: boolean}}
 */
export function normalizeExecutionResult(rawResult, fallbackErrorMessage = 'Action failed') {
    if (rawResult && typeof rawResult === 'object' && typeof rawResult.ok === 'boolean') {
        const message = typeof rawResult.message === 'string' ? rawResult.message.trim() : '';
        return {
            ok: rawResult.ok,
            message: rawResult.ok ? message : (message || fallbackErrorMessage),
            keepOpen: rawResult.ok ? Boolean(rawResult.keepOpen) : true,
        };
    }

    if (rawResult === false) {
        return {
            ok: false,
            message: fallbackErrorMessage,
            keepOpen: true,
        };
    }

    return {
        ok: true,
        message: '',
        keepOpen: false,
    };
}

export class ProviderRegistry {
    constructor() {
        this._providers = new Map();
    }

    /**
     * Registers a modular command provider.
     *
     * @param {object} provider
     * @param {string} provider.id Unique provider identifier
     * @param {string} provider.category Category identifier (see COMMAND_CATEGORIES)
     * @param {number} [provider.priority=0] Additive ranking weight
     * @param {() => boolean} [provider.isEnabled] Optional runtime enabled predicate
     * @param {(parsedQuery: object, context: object) => (Array<object>|Promise<Array<object>>)} provider.query
     * @returns {this}
     */
    register(provider) {
        if (!provider || typeof provider !== 'object')
            throw new TypeError('Provider must be an object');
        if (typeof provider.id !== 'string' || !provider.id.trim())
            throw new TypeError('Provider id must be a non-empty string');
        if (typeof provider.category !== 'string' || !provider.category.trim())
            throw new TypeError('Provider category must be a non-empty string');
        if (typeof provider.query !== 'function')
            throw new TypeError(`Provider "${provider.id}" must implement query()`);

        const normalized = {
            id: provider.id.trim(),
            category: provider.category.trim(),
            priority: typeof provider.priority === 'number' && Number.isFinite(provider.priority)
                ? provider.priority
                : 0,
            isEnabled: typeof provider.isEnabled === 'function' ? provider.isEnabled : () => true,
            query: provider.query,
        };

        this._providers.set(normalized.id, normalized);
        return this;
    }

    /**
     * Unregisters a provider by ID.
     *
     * @param {string} id
     * @returns {boolean}
     */
    unregister(id) {
        if (typeof id !== 'string')
            return false;
        return this._providers.delete(id.trim());
    }

    /**
     * Lists registered provider IDs in registration order.
     *
     * @returns {string[]}
     */
    listProviderIds() {
        return Array.from(this._providers.keys());
    }

    /**
     * Returns unique category identifiers for all providers that are currently
     * enabled and available, isolating any `isEnabled()` errors.
     *
     * @returns {string[]}
     */
    getActiveCategories() {
        const active = [];
        const seen = new Set();
        for (const provider of this._providers.values()) {
            let enabled = false;
            try {
                enabled = Boolean(provider.isEnabled());
            } catch {
                enabled = false;
            }
            if (!enabled || seen.has(provider.category))
                continue;
            seen.add(provider.category);
            active.push(provider.category);
        }
        return active;
    }

    /**
     * Queries all active providers matching the parsed query category,
     * isolating any provider failures and returning ranked, deduplicated results.
     *
     * @param {string} rawQuery
     * @param {object} [options]
     * @param {number} [options.maxResults=DEFAULT_MAX_RESULTS]
     * @param {object} [options.context={}]
     * @returns {Promise<{parsed: object, results: Array<object>}>}
     */
    async query(rawQuery, {maxResults = DEFAULT_MAX_RESULTS, context = {}} = {}) {
        const parsed = parseCommandQuery(rawQuery);
        const limit = clampMaxResults(maxResults);

        const activeProviders = [];
        for (const provider of this._providers.values()) {
            let enabled = false;
            try {
                enabled = Boolean(provider.isEnabled());
            } catch {
                enabled = false;
            }
            if (!enabled)
                continue;
            if (parsed.category && provider.category !== parsed.category)
                continue;
            activeProviders.push(provider);
        }

        const settled = await Promise.all(
            activeProviders.map(async provider => {
                try {
                    const rawItems = await provider.query(parsed, {...context, limit});
                    if (!Array.isArray(rawItems))
                        return [];
                    return rawItems
                        .map(item => normalizeResult(item, provider))
                        .filter(Boolean);
                } catch {
                    return [];
                }
            })
        );

        const combined = [];
        for (const list of settled) {
            for (const item of list)
                combined.push(item);
        }

        return {
            parsed,
            results: rankAndDeduplicateResults(combined, limit),
        };
    }
}
