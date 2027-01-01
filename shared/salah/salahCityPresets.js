/**
 * shared/salah/salahCityPresets.js
 *
 * Lightweight, globally balanced offline catalog of major world cities and
 * pure lookup/matching helpers for Nomon Salah. Zero GI, GTK, UI, service,
 * or network dependencies.
 */

const N_ = s => s;
const identity = s => s;

export const CUSTOM_CITY_ID = 'custom';
export const CUSTOM_CITY_LABEL = N_('Custom Coordinates');
export const COORDINATE_MATCH_TOLERANCE = 0.01;

const RAW_CITY_PRESETS = [
    // Africa (8)
    {id: 'addis-ababa', name: 'Addis Ababa', country: 'Ethiopia', continent: 'Africa', latitude: 9.0320, longitude: 38.7469, elevationMeters: 2355},
    {id: 'cairo', name: 'Cairo', country: 'Egypt', continent: 'Africa', latitude: 30.0444, longitude: 31.2357, elevationMeters: 23},
    {id: 'cape-town', name: 'Cape Town', country: 'South Africa', continent: 'Africa', latitude: -33.9249, longitude: 18.4241, elevationMeters: 25},
    {id: 'casablanca', name: 'Casablanca', country: 'Morocco', continent: 'Africa', latitude: 33.5731, longitude: -7.5898, elevationMeters: 50},
    {id: 'dakar', name: 'Dakar', country: 'Senegal', continent: 'Africa', latitude: 14.7167, longitude: -17.4677, elevationMeters: 22},
    {id: 'johannesburg', name: 'Johannesburg', country: 'South Africa', continent: 'Africa', latitude: -26.2041, longitude: 28.0473, elevationMeters: 1753},
    {id: 'lagos', name: 'Lagos', country: 'Nigeria', continent: 'Africa', latitude: 6.5244, longitude: 3.3792, elevationMeters: 11},
    {id: 'nairobi', name: 'Nairobi', country: 'Kenya', continent: 'Africa', latitude: -1.2921, longitude: 36.8219, elevationMeters: 1795},

    // Asia (12)
    {id: 'amman', name: 'Amman', country: 'Jordan', continent: 'Asia', latitude: 31.9539, longitude: 35.9106, elevationMeters: 773},
    {id: 'dhaka', name: 'Dhaka', country: 'Bangladesh', continent: 'Asia', latitude: 23.8103, longitude: 90.4125, elevationMeters: 4},
    {id: 'dubai', name: 'Dubai', country: 'United Arab Emirates', continent: 'Asia', latitude: 25.2048, longitude: 55.2708, elevationMeters: 5},
    {id: 'jakarta', name: 'Jakarta', country: 'Indonesia', continent: 'Asia', latitude: -6.2088, longitude: 106.8456, elevationMeters: 8},
    {id: 'karachi', name: 'Karachi', country: 'Pakistan', continent: 'Asia', latitude: 24.8607, longitude: 67.0011, elevationMeters: 10},
    {id: 'kuala-lumpur', name: 'Kuala Lumpur', country: 'Malaysia', continent: 'Asia', latitude: 3.1390, longitude: 101.6869, elevationMeters: 66},
    {id: 'makkah', name: 'Makkah', country: 'Saudi Arabia', continent: 'Asia', latitude: 21.4225, longitude: 39.8262, elevationMeters: 277},
    {id: 'new-delhi', name: 'New Delhi', country: 'India', continent: 'Asia', latitude: 28.6139, longitude: 77.2090, elevationMeters: 216},
    {id: 'seoul', name: 'Seoul', country: 'South Korea', continent: 'Asia', latitude: 37.5665, longitude: 126.9780, elevationMeters: 38},
    {id: 'singapore', name: 'Singapore', country: 'Singapore', continent: 'Asia', latitude: 1.3521, longitude: 103.8198, elevationMeters: 15},
    {id: 'tashkent', name: 'Tashkent', country: 'Uzbekistan', continent: 'Asia', latitude: 41.2995, longitude: 69.2401, elevationMeters: 455},
    {id: 'tokyo', name: 'Tokyo', country: 'Japan', continent: 'Asia', latitude: 35.6762, longitude: 139.6503, elevationMeters: 40},

    // Europe (10)
    {id: 'amsterdam', name: 'Amsterdam', country: 'Netherlands', continent: 'Europe', latitude: 52.3676, longitude: 4.9041, elevationMeters: 2},
    {id: 'athens', name: 'Athens', country: 'Greece', continent: 'Europe', latitude: 37.9838, longitude: 23.7275, elevationMeters: 70},
    {id: 'berlin', name: 'Berlin', country: 'Germany', continent: 'Europe', latitude: 52.5200, longitude: 13.4050, elevationMeters: 34},
    {id: 'london', name: 'London', country: 'United Kingdom', continent: 'Europe', latitude: 51.5074, longitude: -0.1278, elevationMeters: 11},
    {id: 'madrid', name: 'Madrid', country: 'Spain', continent: 'Europe', latitude: 40.4168, longitude: -3.7038, elevationMeters: 667},
    {id: 'paris', name: 'Paris', country: 'France', continent: 'Europe', latitude: 48.8566, longitude: 2.3522, elevationMeters: 35},
    {id: 'rome', name: 'Rome', country: 'Italy', continent: 'Europe', latitude: 41.9028, longitude: 12.4964, elevationMeters: 21},
    {id: 'sarajevo', name: 'Sarajevo', country: 'Bosnia and Herzegovina', continent: 'Europe', latitude: 43.8563, longitude: 18.4131, elevationMeters: 518},
    {id: 'stockholm', name: 'Stockholm', country: 'Sweden', continent: 'Europe', latitude: 59.3293, longitude: 18.0686, elevationMeters: 28},
    {id: 'vienna', name: 'Vienna', country: 'Austria', continent: 'Europe', latitude: 48.2082, longitude: 16.3738, elevationMeters: 171},

    // North America (8)
    {id: 'chicago', name: 'Chicago', country: 'United States', continent: 'North America', latitude: 41.8781, longitude: -87.6298, elevationMeters: 181},
    {id: 'los-angeles', name: 'Los Angeles', country: 'United States', continent: 'North America', latitude: 34.0522, longitude: -118.2437, elevationMeters: 89},
    {id: 'mexico-city', name: 'Mexico City', country: 'Mexico', continent: 'North America', latitude: 19.4326, longitude: -99.1332, elevationMeters: 2240},
    {id: 'montreal', name: 'Montreal', country: 'Canada', continent: 'North America', latitude: 45.5017, longitude: -73.5673, elevationMeters: 36},
    {id: 'new-york', name: 'New York', country: 'United States', continent: 'North America', latitude: 40.7128, longitude: -74.0060, elevationMeters: 10},
    {id: 'panama-city', name: 'Panama City', country: 'Panama', continent: 'North America', latitude: 8.9824, longitude: -79.5199, elevationMeters: 2},
    {id: 'san-jose', name: 'San Jose', country: 'Costa Rica', continent: 'North America', latitude: 9.9281, longitude: -84.0907, elevationMeters: 1172},
    {id: 'toronto', name: 'Toronto', country: 'Canada', continent: 'North America', latitude: 43.6532, longitude: -79.3832, elevationMeters: 76},

    // South America (6)
    {id: 'bogota', name: 'Bogota', country: 'Colombia', continent: 'South America', latitude: 4.7110, longitude: -74.0721, elevationMeters: 2640},
    {id: 'buenos-aires', name: 'Buenos Aires', country: 'Argentina', continent: 'South America', latitude: -34.6037, longitude: -58.3816, elevationMeters: 25},
    {id: 'caracas', name: 'Caracas', country: 'Venezuela', continent: 'South America', latitude: 10.4806, longitude: -66.9036, elevationMeters: 900},
    {id: 'lima', name: 'Lima', country: 'Peru', continent: 'South America', latitude: -12.0464, longitude: -77.0428, elevationMeters: 154},
    {id: 'santiago', name: 'Santiago', country: 'Chile', continent: 'South America', latitude: -33.4489, longitude: -70.6693, elevationMeters: 570},
    {id: 'sao-paulo', name: 'Sao Paulo', country: 'Brazil', continent: 'South America', latitude: -23.5505, longitude: -46.6333, elevationMeters: 760},

    // Oceania (6)
    {id: 'auckland', name: 'Auckland', country: 'New Zealand', continent: 'Oceania', latitude: -36.8485, longitude: 174.7633, elevationMeters: 26},
    {id: 'melbourne', name: 'Melbourne', country: 'Australia', continent: 'Oceania', latitude: -37.8136, longitude: 144.9631, elevationMeters: 31},
    {id: 'perth', name: 'Perth', country: 'Australia', continent: 'Oceania', latitude: -31.9505, longitude: 115.8605, elevationMeters: 15},
    {id: 'suva', name: 'Suva', country: 'Fiji', continent: 'Oceania', latitude: -18.1416, longitude: 178.4419, elevationMeters: 10},
    {id: 'sydney', name: 'Sydney', country: 'Australia', continent: 'Oceania', latitude: -33.8688, longitude: 151.2093, elevationMeters: 19},
    {id: 'wellington', name: 'Wellington', country: 'New Zealand', continent: 'Oceania', latitude: -41.2865, longitude: 174.7762, elevationMeters: 13},
];

export const SALAH_CITY_PRESETS = Object.freeze(
    [...RAW_CITY_PRESETS]
        .sort((a, b) => a.name.localeCompare(b.name, 'en'))
        .map(city => Object.freeze({...city}))
);

const CITY_PRESET_BY_ID = new Map(SALAH_CITY_PRESETS.map(city => [city.id, city]));

/**
 * Formats a city preset as a user-facing label ("City, Country").
 *
 * @param {{name: string, country: string} | null | undefined} city
 * @param {(text: string) => string} [t]
 * @returns {string}
 */
export function formatCityPresetLabel(city, t = identity) {
    const translate = typeof t === 'function' ? t : identity;
    if (!city || !city.name)
        return translate(CUSTOM_CITY_LABEL);
    return city.country ? `${city.name}, ${city.country}` : city.name;
}

/**
 * Builds the ordered option list for the city selector ComboRow, starting with
 * the "Custom Coordinates" entry followed by all built-in global city presets.
 *
 * @param {(text: string) => string} [t]
 * @returns {Array<{id: string, label: string, city: object | null}>}
 */
export function buildCitySelectorOptions(t = identity) {
    const translate = typeof t === 'function' ? t : identity;
    return [
        {
            id: CUSTOM_CITY_ID,
            label: translate(CUSTOM_CITY_LABEL),
            city: null,
        },
        ...SALAH_CITY_PRESETS.map(city => ({
            id: city.id,
            label: formatCityPresetLabel(city, translate),
            city,
        })),
    ];
}

/**
 * Looks up a city preset by its stable identifier.
 *
 * @param {unknown} id
 * @returns {object | null}
 */
export function getCityPresetById(id) {
    if (typeof id !== 'string' || !id)
        return null;
    return CITY_PRESET_BY_ID.get(id) ?? null;
}

/**
 * Finds the closest built-in city preset matching the given coordinates within
 * `tolerance` decimal degrees on both axes. Returns null for invalid or `(0, 0)`
 * coordinates or when no preset falls within tolerance.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @param {number} [tolerance]
 * @returns {object | null}
 */
export function findCityPresetByCoordinates(
    latitude,
    longitude,
    tolerance = COORDINATE_MATCH_TOLERANCE
) {
    if (typeof latitude !== 'number' || !Number.isFinite(latitude))
        return null;
    if (typeof longitude !== 'number' || !Number.isFinite(longitude))
        return null;
    if (latitude === 0 && longitude === 0)
        return null;

    const tol = typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance >= 0
        ? tolerance
        : COORDINATE_MATCH_TOLERANCE;

    let bestCity = null;
    let bestDistSq = Infinity;

    for (const city of SALAH_CITY_PRESETS) {
        const dLat = Math.abs(latitude - city.latitude);
        const dLon = Math.abs(longitude - city.longitude);
        if (dLat <= tol && dLon <= tol) {
            const distSq = dLat * dLat + dLon * dLon;
            if (distSq < bestDistSq) {
                bestDistSq = distSq;
                bestCity = city;
            }
        }
    }

    return bestCity;
}

/**
 * Performs a pure, case-insensitive offline search across city names,
 * countries, and continents.
 *
 * @param {unknown} query
 * @returns {Array<object>}
 */
export function searchCityPresets(query) {
    if (typeof query !== 'string')
        return [...SALAH_CITY_PRESETS];
    const normalized = query.trim().toLowerCase();
    if (!normalized)
        return [...SALAH_CITY_PRESETS];

    const tokens = normalized.split(/\s+/).filter(Boolean);
    return SALAH_CITY_PRESETS.filter(city => {
        const haystack = `${city.name} ${city.country} ${city.continent}`.toLowerCase();
        return tokens.every(token => haystack.includes(token));
    });
}
