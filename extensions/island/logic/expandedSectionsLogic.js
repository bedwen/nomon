/**
 * logic/expandedSectionsLogic.js
 *
 * Single responsibility: pure, Clutter/St-free catalog, sanitization, toggling,
 * and contextual visibility rules for Nomon Island's configurable expanded
 * sections (`expanded-sections` GSettings key).
 */

export const EXPANDED_SECTION_DEFINITIONS = Object.freeze([
    Object.freeze({
        id: 'workspaces',
        label: 'Workspaces',
        description: 'Quick workspace switcher pills in the expanded island.',
    }),
    Object.freeze({
        id: 'quick-actions',
        label: 'Quick Actions',
        description: 'Do Not Disturb, Night Light, Screenshot, and Screen Lock shortcuts.',
    }),
    Object.freeze({
        id: 'volume',
        label: 'Volume Control',
        description: 'Inline audio volume slider and mute button.',
    }),
    Object.freeze({
        id: 'brightness',
        label: 'Brightness Control',
        description: 'Inline screen brightness slider (auto-hidden when unsupported).',
    }),
    Object.freeze({
        id: 'inset',
        label: 'Nomon Inset',
        description: 'Show Inset and Auto-Tile controls when Nomon Inset is installed.',
    }),
    Object.freeze({
        id: 'focus',
        label: 'Pin Nomon Focus',
        description: 'Keep the Focus timer bar visible even when idle. Active timers always appear automatically.',
    }),
    Object.freeze({
        id: 'salah',
        label: 'Nomon Salah',
        description: 'Show daily prayer times and Hijri calendar when Nomon Salah is installed.',
    }),
]);

const EXPANDED_SECTION_MAP = new Map(
    EXPANDED_SECTION_DEFINITIONS.map(def => [def.id, def])
);

export const DEFAULT_EXPANDED_SECTIONS = Object.freeze([
    'workspaces',
    'volume',
    'brightness',
    'inset',
]);

/**
 * Returns all registered optional expanded section definitions in canonical order.
 */
export function getAllExpandedSectionDefinitions() {
    return EXPANDED_SECTION_DEFINITIONS;
}

/**
 * Looks up an expanded section definition by ID. Returns null for unknown IDs.
 */
export function getExpandedSectionDefinition(id) {
    if (typeof id !== 'string')
        return null;
    return EXPANDED_SECTION_MAP.get(id) ?? null;
}

/**
 * Validates and sanitizes a raw GSettings `expanded-sections` array:
 * - Falls back to DEFAULT_EXPANDED_SECTIONS only when rawSections is not an array
 * - Drops unknown or non-string entries
 * - Deduplicates while preserving canonical definition order
 * - Allows an empty array when the user disables all optional sections
 */
export function sanitizeExpandedSections(rawSections) {
    if (!Array.isArray(rawSections))
        return [...DEFAULT_EXPANDED_SECTIONS];

    const validSet = new Set();
    for (const raw of rawSections) {
        if (typeof raw !== 'string')
            continue;
        const id = raw.trim();
        if (EXPANDED_SECTION_MAP.has(id))
            validSet.add(id);
    }

    return EXPANDED_SECTION_DEFINITIONS
        .map(def => def.id)
        .filter(id => validSet.has(id));
}

/**
 * Checks whether a given section ID is enabled in the sanitized list.
 */
export function isExpandedSectionEnabled(rawSections, sectionId) {
    if (typeof sectionId !== 'string' || !EXPANDED_SECTION_MAP.has(sectionId))
        return false;
    return sanitizeExpandedSections(rawSections).includes(sectionId);
}

/**
 * Toggles a section ID on or off in a raw `expanded-sections` list.
 */
export function toggleExpandedSection(rawSections, sectionId, enabled) {
    const current = sanitizeExpandedSections(rawSections);
    if (typeof sectionId !== 'string' || !EXPANDED_SECTION_MAP.has(sectionId))
        return {sections: current, changed: false};

    const nextSet = new Set(current);
    const wantEnabled = Boolean(enabled);
    const hasSection = nextSet.has(sectionId);
    if (hasSection === wantEnabled)
        return {sections: current, changed: false};

    if (wantEnabled)
        nextSet.add(sectionId);
    else
        nextSet.delete(sectionId);

    const next = EXPANDED_SECTION_DEFINITIONS
        .map(def => def.id)
        .filter(id => nextSet.has(id));

    return {sections: next, changed: true};
}

/**
 * Determines whether the Focus card should be visible in ExpandedView.
 * Shown whenever Focus is available AND either actively running/paused
 * or explicitly pinned by the user in `expanded-sections`.
 */
export function shouldShowFocusCard({available = false, status = 'idle', pinned = false} = {}) {
    if (!available)
        return false;
    return Boolean(pinned || status === 'running' || status === 'paused');
}

/**
 * Determines whether an opt-in companion card (e.g. Inset or Salah) should be
 * visible in ExpandedView.
 */
export function shouldShowCompanionCard({available = false, enabled = false} = {}) {
    return Boolean(available && enabled);
}

/**
 * Resolves the visibility and single/split layout of the inline quick controls
 * row (Volume and Brightness sliders). Brightness auto-hides when unsupported
 * by the active display hardware so desktops never render a dead slider.
 */
export function computeQuickControlsLayout({
    volumeEnabled = false,
    brightnessEnabled = false,
    brightnessAvailable = false,
} = {}) {
    const showVolume = Boolean(volumeEnabled);
    const showBrightness = Boolean(brightnessEnabled && brightnessAvailable);
    return {
        visible: showVolume || showBrightness,
        showVolume,
        showBrightness,
        split: showVolume && showBrightness,
    };
}
