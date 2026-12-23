/**
 * services/companionRegistry.js
 *
 * Single responsibility: declarative registry for optional Nomon companion
 * extension integrations (Inset, Focus, Salah). Decouples service/view
 * lifecycle wiring from extension.js (OCP) while respecting strict
 * unidirectional layering (zero ../ui/ imports and zero static GNOME Shell
 * imports so the registry can be unit-tested in standalone GJS).
 */

/**
 * Builds the default companion integration descriptors using injected service
 * classes, view factories, and state hooks supplied by the composition root
 * (extension.js).
 */
export function createCompanionDescriptors({
    InsetServiceClass = null,
    FocusServiceClass = null,
    SalahServiceClass = null,
    ShelfServiceClass = null,
    createInsetView,
    createFocusView,
    createSalahView,
    createShelfView = null,
    onInsetState = null,
    onFocusState = null,
    onSalahState = null,
    onShelfState = null,
} = {}) {
    const descriptors = [
        {
            id: 'inset',
            sectionKey: 'inset',
            ServiceClass: InsetServiceClass,
            createView: createInsetView,
            onState: onInsetState,
        },
        {
            id: 'focus',
            sectionKey: 'focus',
            ServiceClass: FocusServiceClass,
            createView: createFocusView,
            onState: onFocusState,
        },
        {
            id: 'salah',
            sectionKey: 'salah',
            ServiceClass: SalahServiceClass,
            createView: createSalahView,
            onState: onSalahState,
        },
    ];

    if (ShelfServiceClass || createShelfView || onShelfState) {
        descriptors.push({
            id: 'shelf',
            sectionKey: null,
            ServiceClass: ShelfServiceClass,
            createView: createShelfView,
            onState: onShelfState,
        });
    }

    return descriptors;
}

export class CompanionRegistry {
    constructor(tracker, descriptors = []) {
        this._scope = tracker.createScope();
        this._entries = [];
        this._byId = new Map();

        for (const desc of descriptors) {
            if (!desc || typeof desc.id !== 'string' || !desc.id)
                continue;
            const entry = {
                id: desc.id,
                sectionKey: desc.sectionKey === undefined ? desc.id : desc.sectionKey,
                ServiceClass: desc.ServiceClass ?? null,
                createService: desc.createService ?? null,
                createView: desc.createView ?? null,
                onState: desc.onState ?? null,
                service: null,
                view: null,
            };
            this._entries.push(entry);
            this._byId.set(entry.id, entry);
        }
    }

    /**
     * Instantiates all companion views in registration order.
     */
    initViews() {
        const views = [];
        for (const entry of this._entries) {
            if (!entry.view && typeof entry.createView === 'function') {
                entry.view = entry.createView(this._scope, {
                    getService: () => entry.service,
                });
            }
            if (entry.view)
                views.push(entry.view);
        }
        return views;
    }

    /**
     * Starts all companion services in registration order and wires each
     * service's state updates to its view and optional hook.
     */
    startServices({onRelayout} = {}) {
        for (const entry of this._entries) {
            if (entry.service)
                continue;

            const handleState = state => {
                const viewChanged = Boolean(entry.view?.updateState?.(state));
                const hookChanged = Boolean(entry.onState?.(state, {
                    service: entry.service,
                    view: entry.view,
                }));
                if (viewChanged || hookChanged)
                    onRelayout?.();
            };

            if (typeof entry.createService === 'function')
                entry.service = entry.createService(this._scope, handleState);
            else if (typeof entry.ServiceClass === 'function')
                entry.service = new entry.ServiceClass(this._scope, handleState);
        }
    }

    /**
     * Applies the active `expanded-sections` set to every companion view.
     * Returns true if any companion view's visibility changed.
     */
    applyExpandedSections(enabledSectionSet) {
        let changed = false;
        for (const entry of this._entries) {
            if (!entry.sectionKey)
                continue;
            const enabled = Boolean(enabledSectionSet?.has?.(entry.sectionKey));
            if (entry.view?.setSectionEnabled?.(enabled))
                changed = true;
        }
        return changed;
    }

    getService(id) {
        return this._byId.get(id)?.service ?? null;
    }

    getView(id) {
        return this._byId.get(id)?.view ?? null;
    }

    getViews() {
        return this._entries
            .map(entry => entry.view)
            .filter(Boolean);
    }

    dispose() {
        this._scope.dispose();
        for (const entry of this._entries) {
            entry.service = null;
            entry.view = null;
        }
    }
}
