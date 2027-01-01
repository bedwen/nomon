/**
 * extensions/salah/logic/salahCityPresets.js
 *
 * Pure offline global city presets and coordinate-matching helpers for
 * Nomon Salah. Re-exports shared helpers from `shared/salah/salahCityPresets.js`.
 * Zero GI, GTK, UI, service, or network imports.
 */

export {
    CUSTOM_CITY_ID,
    CUSTOM_CITY_LABEL,
    COORDINATE_MATCH_TOLERANCE,
    SALAH_CITY_PRESETS,
    formatCityPresetLabel,
    buildCitySelectorOptions,
    getCityPresetById,
    findCityPresetByCoordinates,
    searchCityPresets,
} from '../../../shared/salah/salahCityPresets.js';
