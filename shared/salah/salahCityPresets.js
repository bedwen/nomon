/**
 * shared/salah/salahCityPresets.js
 *
 * Lightweight, globally balanced offline catalog of major world cities and
 * pure lookup/matching helpers for Nomon Salah. Zero GI, GTK, UI, service,
 * or network dependencies.
 */

import {normalizeTranslator} from './salahTranslator.js';

const N_ = s => s;

export const CUSTOM_CITY_ID = 'custom';
export const CUSTOM_CITY_LABEL = N_('Custom Coordinates');
export const COORDINATE_MATCH_TOLERANCE = 0.01;

const RAW_CITY_PRESETS = [
    // Africa (24)
    {id: 'abidjan', name: 'Abidjan', country: "Cote d'Ivoire", continent: 'Africa', latitude: 5.3600, longitude: -4.0083, elevationMeters: 18},
    {id: 'abuja', name: 'Abuja', country: 'Nigeria', continent: 'Africa', latitude: 9.0579, longitude: 7.4951, elevationMeters: 476},
    {id: 'accra', name: 'Accra', country: 'Ghana', continent: 'Africa', latitude: 5.6037, longitude: -0.1870, elevationMeters: 61},
    {id: 'addis-ababa', name: 'Addis Ababa', country: 'Ethiopia', continent: 'Africa', latitude: 9.0320, longitude: 38.7469, elevationMeters: 2355},
    {id: 'alexandria', name: 'Alexandria', country: 'Egypt', continent: 'Africa', latitude: 31.2001, longitude: 29.9187, elevationMeters: 5},
    {id: 'algiers', name: 'Algiers', country: 'Algeria', continent: 'Africa', latitude: 36.7538, longitude: 3.0588, elevationMeters: 25},
    {id: 'antananarivo', name: 'Antananarivo', country: 'Madagascar', continent: 'Africa', latitude: -18.8792, longitude: 47.5079, elevationMeters: 1276},
    {id: 'cairo', name: 'Cairo', country: 'Egypt', continent: 'Africa', latitude: 30.0444, longitude: 31.2357, elevationMeters: 23},
    {id: 'cape-town', name: 'Cape Town', country: 'South Africa', continent: 'Africa', latitude: -33.9249, longitude: 18.4241, elevationMeters: 25},
    {id: 'casablanca', name: 'Casablanca', country: 'Morocco', continent: 'Africa', latitude: 33.5731, longitude: -7.5898, elevationMeters: 50},
    {id: 'dakar', name: 'Dakar', country: 'Senegal', continent: 'Africa', latitude: 14.7167, longitude: -17.4677, elevationMeters: 22},
    {id: 'dar-es-salaam', name: 'Dar es Salaam', country: 'Tanzania', continent: 'Africa', latitude: -6.7924, longitude: 39.2083, elevationMeters: 15},
    {id: 'harare', name: 'Harare', country: 'Zimbabwe', continent: 'Africa', latitude: -17.8252, longitude: 31.0335, elevationMeters: 1490},
    {id: 'johannesburg', name: 'Johannesburg', country: 'South Africa', continent: 'Africa', latitude: -26.2041, longitude: 28.0473, elevationMeters: 1753},
    {id: 'kampala', name: 'Kampala', country: 'Uganda', continent: 'Africa', latitude: 0.3476, longitude: 32.5825, elevationMeters: 1190},
    {id: 'khartoum', name: 'Khartoum', country: 'Sudan', continent: 'Africa', latitude: 15.5007, longitude: 32.5599, elevationMeters: 381},
    {id: 'kigali', name: 'Kigali', country: 'Rwanda', continent: 'Africa', latitude: -1.9441, longitude: 30.0619, elevationMeters: 1567},
    {id: 'kinshasa', name: 'Kinshasa', country: 'Democratic Republic of the Congo', continent: 'Africa', latitude: -4.4419, longitude: 15.2663, elevationMeters: 240},
    {id: 'lagos', name: 'Lagos', country: 'Nigeria', continent: 'Africa', latitude: 6.5244, longitude: 3.3792, elevationMeters: 11},
    {id: 'luanda', name: 'Luanda', country: 'Angola', continent: 'Africa', latitude: -8.8390, longitude: 13.2894, elevationMeters: 6},
    {id: 'nairobi', name: 'Nairobi', country: 'Kenya', continent: 'Africa', latitude: -1.2921, longitude: 36.8219, elevationMeters: 1795},
    {id: 'rabat', name: 'Rabat', country: 'Morocco', continent: 'Africa', latitude: 34.0209, longitude: -6.8416, elevationMeters: 75},
    {id: 'tripoli', name: 'Tripoli', country: 'Libya', continent: 'Africa', latitude: 32.8872, longitude: 13.1913, elevationMeters: 81},
    {id: 'tunis', name: 'Tunis', country: 'Tunisia', continent: 'Africa', latitude: 36.8065, longitude: 10.1815, elevationMeters: 4},

    // Asia (35)
    {id: 'almaty', name: 'Almaty', country: 'Kazakhstan', continent: 'Asia', latitude: 43.2220, longitude: 76.8512, elevationMeters: 850},
    {id: 'amman', name: 'Amman', country: 'Jordan', continent: 'Asia', latitude: 31.9539, longitude: 35.9106, elevationMeters: 773},
    {id: 'ankara', name: 'Ankara', country: 'Turkey', continent: 'Asia', latitude: 39.9334, longitude: 32.8597, elevationMeters: 938},
    {id: 'baghdad', name: 'Baghdad', country: 'Iraq', continent: 'Asia', latitude: 33.3152, longitude: 44.3661, elevationMeters: 34},
    {id: 'baku', name: 'Baku', country: 'Azerbaijan', continent: 'Asia', latitude: 40.4093, longitude: 49.8671, elevationMeters: 0},
    {id: 'bangkok', name: 'Bangkok', country: 'Thailand', continent: 'Asia', latitude: 13.7563, longitude: 100.5018, elevationMeters: 2},
    {id: 'beijing', name: 'Beijing', country: 'China', continent: 'Asia', latitude: 39.9042, longitude: 116.4074, elevationMeters: 43},
    {id: 'bengaluru', name: 'Bengaluru', country: 'India', continent: 'Asia', latitude: 12.9716, longitude: 77.5946, elevationMeters: 920},
    {id: 'colombo', name: 'Colombo', country: 'Sri Lanka', continent: 'Asia', latitude: 6.9271, longitude: 79.8612, elevationMeters: 1},
    {id: 'dhaka', name: 'Dhaka', country: 'Bangladesh', continent: 'Asia', latitude: 23.8103, longitude: 90.4125, elevationMeters: 4},
    {id: 'doha', name: 'Doha', country: 'Qatar', continent: 'Asia', latitude: 25.2854, longitude: 51.5310, elevationMeters: 10},
    {id: 'dubai', name: 'Dubai', country: 'United Arab Emirates', continent: 'Asia', latitude: 25.2048, longitude: 55.2708, elevationMeters: 5},
    {id: 'ho-chi-minh-city', name: 'Ho Chi Minh City', country: 'Vietnam', continent: 'Asia', latitude: 10.8231, longitude: 106.6297, elevationMeters: 19},
    {id: 'islamabad', name: 'Islamabad', country: 'Pakistan', continent: 'Asia', latitude: 33.6844, longitude: 73.0479, elevationMeters: 540},
    {id: 'jakarta', name: 'Jakarta', country: 'Indonesia', continent: 'Asia', latitude: -6.2088, longitude: 106.8456, elevationMeters: 8},
    {id: 'kabul', name: 'Kabul', country: 'Afghanistan', continent: 'Asia', latitude: 34.5553, longitude: 69.2075, elevationMeters: 1791},
    {id: 'karachi', name: 'Karachi', country: 'Pakistan', continent: 'Asia', latitude: 24.8607, longitude: 67.0011, elevationMeters: 10},
    {id: 'kathmandu', name: 'Kathmandu', country: 'Nepal', continent: 'Asia', latitude: 27.7172, longitude: 85.3240, elevationMeters: 1400},
    {id: 'kolkata', name: 'Kolkata', country: 'India', continent: 'Asia', latitude: 22.5726, longitude: 88.3639, elevationMeters: 9},
    {id: 'kuala-lumpur', name: 'Kuala Lumpur', country: 'Malaysia', continent: 'Asia', latitude: 3.1390, longitude: 101.6869, elevationMeters: 66},
    {id: 'kuwait-city', name: 'Kuwait City', country: 'Kuwait', continent: 'Asia', latitude: 29.3759, longitude: 47.9774, elevationMeters: 16},
    {id: 'lahore', name: 'Lahore', country: 'Pakistan', continent: 'Asia', latitude: 31.5204, longitude: 74.3587, elevationMeters: 217},
    {id: 'madinah', name: 'Madinah', country: 'Saudi Arabia', continent: 'Asia', latitude: 24.5247, longitude: 39.5692, elevationMeters: 608},
    {id: 'makkah', name: 'Makkah', country: 'Saudi Arabia', continent: 'Asia', latitude: 21.4225, longitude: 39.8262, elevationMeters: 277},
    {id: 'manila', name: 'Manila', country: 'Philippines', continent: 'Asia', latitude: 14.5995, longitude: 120.9842, elevationMeters: 16},
    {id: 'mumbai', name: 'Mumbai', country: 'India', continent: 'Asia', latitude: 19.0760, longitude: 72.8777, elevationMeters: 14},
    {id: 'muscat', name: 'Muscat', country: 'Oman', continent: 'Asia', latitude: 23.5880, longitude: 58.3829, elevationMeters: 69},
    {id: 'new-delhi', name: 'New Delhi', country: 'India', continent: 'Asia', latitude: 28.6139, longitude: 77.2090, elevationMeters: 216},
    {id: 'riyadh', name: 'Riyadh', country: 'Saudi Arabia', continent: 'Asia', latitude: 24.7136, longitude: 46.6753, elevationMeters: 612},
    {id: 'seoul', name: 'Seoul', country: 'South Korea', continent: 'Asia', latitude: 37.5665, longitude: 126.9780, elevationMeters: 38},
    {id: 'shanghai', name: 'Shanghai', country: 'China', continent: 'Asia', latitude: 31.2304, longitude: 121.4737, elevationMeters: 4},
    {id: 'singapore', name: 'Singapore', country: 'Singapore', continent: 'Asia', latitude: 1.3521, longitude: 103.8198, elevationMeters: 15},
    {id: 'tashkent', name: 'Tashkent', country: 'Uzbekistan', continent: 'Asia', latitude: 41.2995, longitude: 69.2401, elevationMeters: 455},
    {id: 'tehran', name: 'Tehran', country: 'Iran', continent: 'Asia', latitude: 35.6892, longitude: 51.3890, elevationMeters: 1189},
    {id: 'tokyo', name: 'Tokyo', country: 'Japan', continent: 'Asia', latitude: 35.6762, longitude: 139.6503, elevationMeters: 40},

    // Europe (29)
    {id: 'amsterdam', name: 'Amsterdam', country: 'Netherlands', continent: 'Europe', latitude: 52.3676, longitude: 4.9041, elevationMeters: 2},
    {id: 'athens', name: 'Athens', country: 'Greece', continent: 'Europe', latitude: 37.9838, longitude: 23.7275, elevationMeters: 70},
    {id: 'barcelona', name: 'Barcelona', country: 'Spain', continent: 'Europe', latitude: 41.3874, longitude: 2.1686, elevationMeters: 12},
    {id: 'berlin', name: 'Berlin', country: 'Germany', continent: 'Europe', latitude: 52.5200, longitude: 13.4050, elevationMeters: 34},
    {id: 'brussels', name: 'Brussels', country: 'Belgium', continent: 'Europe', latitude: 50.8503, longitude: 4.3517, elevationMeters: 13},
    {id: 'bucharest', name: 'Bucharest', country: 'Romania', continent: 'Europe', latitude: 44.4268, longitude: 26.1025, elevationMeters: 85},
    {id: 'budapest', name: 'Budapest', country: 'Hungary', continent: 'Europe', latitude: 47.4979, longitude: 19.0402, elevationMeters: 102},
    {id: 'copenhagen', name: 'Copenhagen', country: 'Denmark', continent: 'Europe', latitude: 55.6761, longitude: 12.5683, elevationMeters: 14},
    {id: 'dublin', name: 'Dublin', country: 'Ireland', continent: 'Europe', latitude: 53.3498, longitude: -6.2603, elevationMeters: 20},
    {id: 'edinburgh', name: 'Edinburgh', country: 'United Kingdom', continent: 'Europe', latitude: 55.9533, longitude: -3.1883, elevationMeters: 47},
    {id: 'helsinki', name: 'Helsinki', country: 'Finland', continent: 'Europe', latitude: 60.1699, longitude: 24.9384, elevationMeters: 17},
    {id: 'istanbul', name: 'Istanbul', country: 'Turkey', continent: 'Europe', latitude: 41.0082, longitude: 28.9784, elevationMeters: 40},
    {id: 'lisbon', name: 'Lisbon', country: 'Portugal', continent: 'Europe', latitude: 38.7223, longitude: -9.1393, elevationMeters: 2},
    {id: 'london', name: 'London', country: 'United Kingdom', continent: 'Europe', latitude: 51.5074, longitude: -0.1278, elevationMeters: 11},
    {id: 'madrid', name: 'Madrid', country: 'Spain', continent: 'Europe', latitude: 40.4168, longitude: -3.7038, elevationMeters: 667},
    {id: 'manchester', name: 'Manchester', country: 'United Kingdom', continent: 'Europe', latitude: 53.4808, longitude: -2.2426, elevationMeters: 38},
    {id: 'milan', name: 'Milan', country: 'Italy', continent: 'Europe', latitude: 45.4642, longitude: 9.1900, elevationMeters: 122},
    {id: 'munich', name: 'Munich', country: 'Germany', continent: 'Europe', latitude: 48.1351, longitude: 11.5820, elevationMeters: 519},
    {id: 'oslo', name: 'Oslo', country: 'Norway', continent: 'Europe', latitude: 59.9139, longitude: 10.7522, elevationMeters: 23},
    {id: 'paris', name: 'Paris', country: 'France', continent: 'Europe', latitude: 48.8566, longitude: 2.3522, elevationMeters: 35},
    {id: 'prague', name: 'Prague', country: 'Czechia', continent: 'Europe', latitude: 50.0755, longitude: 14.4378, elevationMeters: 235},
    {id: 'reykjavik', name: 'Reykjavik', country: 'Iceland', continent: 'Europe', latitude: 64.1466, longitude: -21.9426, elevationMeters: 14},
    {id: 'rome', name: 'Rome', country: 'Italy', continent: 'Europe', latitude: 41.9028, longitude: 12.4964, elevationMeters: 21},
    {id: 'sarajevo', name: 'Sarajevo', country: 'Bosnia and Herzegovina', continent: 'Europe', latitude: 43.8563, longitude: 18.4131, elevationMeters: 518},
    {id: 'stockholm', name: 'Stockholm', country: 'Sweden', continent: 'Europe', latitude: 59.3293, longitude: 18.0686, elevationMeters: 28},
    {id: 'tromso', name: 'Tromso', country: 'Norway', continent: 'Europe', latitude: 69.6492, longitude: 18.9553, elevationMeters: 6},
    {id: 'vienna', name: 'Vienna', country: 'Austria', continent: 'Europe', latitude: 48.2082, longitude: 16.3738, elevationMeters: 171},
    {id: 'warsaw', name: 'Warsaw', country: 'Poland', continent: 'Europe', latitude: 52.2297, longitude: 21.0122, elevationMeters: 113},
    {id: 'zurich', name: 'Zurich', country: 'Switzerland', continent: 'Europe', latitude: 47.3769, longitude: 8.5417, elevationMeters: 408},

    // North America (22)
    {id: 'anchorage', name: 'Anchorage', country: 'United States', continent: 'North America', latitude: 61.2181, longitude: -149.9003, elevationMeters: 31},
    {id: 'calgary', name: 'Calgary', country: 'Canada', continent: 'North America', latitude: 51.0447, longitude: -114.0719, elevationMeters: 1045},
    {id: 'chicago', name: 'Chicago', country: 'United States', continent: 'North America', latitude: 41.8781, longitude: -87.6298, elevationMeters: 181},
    {id: 'guadalajara', name: 'Guadalajara', country: 'Mexico', continent: 'North America', latitude: 20.6597, longitude: -103.3496, elevationMeters: 1566},
    {id: 'guatemala-city', name: 'Guatemala City', country: 'Guatemala', continent: 'North America', latitude: 14.6349, longitude: -90.5069, elevationMeters: 1500},
    {id: 'havana', name: 'Havana', country: 'Cuba', continent: 'North America', latitude: 23.1136, longitude: -82.3666, elevationMeters: 59},
    {id: 'honolulu', name: 'Honolulu', country: 'United States', continent: 'North America', latitude: 21.3069, longitude: -157.8583, elevationMeters: 6},
    {id: 'kingston', name: 'Kingston', country: 'Jamaica', continent: 'North America', latitude: 17.9712, longitude: -76.7936, elevationMeters: 9},
    {id: 'los-angeles', name: 'Los Angeles', country: 'United States', continent: 'North America', latitude: 34.0522, longitude: -118.2437, elevationMeters: 89},
    {id: 'managua', name: 'Managua', country: 'Nicaragua', continent: 'North America', latitude: 12.1150, longitude: -86.2362, elevationMeters: 83},
    {id: 'mexico-city', name: 'Mexico City', country: 'Mexico', continent: 'North America', latitude: 19.4326, longitude: -99.1332, elevationMeters: 2240},
    {id: 'monterrey', name: 'Monterrey', country: 'Mexico', continent: 'North America', latitude: 25.6866, longitude: -100.3161, elevationMeters: 540},
    {id: 'montreal', name: 'Montreal', country: 'Canada', continent: 'North America', latitude: 45.5017, longitude: -73.5673, elevationMeters: 36},
    {id: 'new-york', name: 'New York', country: 'United States', continent: 'North America', latitude: 40.7128, longitude: -74.0060, elevationMeters: 10},
    {id: 'panama-city', name: 'Panama City', country: 'Panama', continent: 'North America', latitude: 8.9824, longitude: -79.5199, elevationMeters: 2},
    {id: 'port-of-spain', name: 'Port of Spain', country: 'Trinidad and Tobago', continent: 'North America', latitude: 10.6549, longitude: -61.5019, elevationMeters: 66},
    {id: 'san-jose', name: 'San Jose', country: 'Costa Rica', continent: 'North America', latitude: 9.9281, longitude: -84.0907, elevationMeters: 1172},
    {id: 'san-salvador', name: 'San Salvador', country: 'El Salvador', continent: 'North America', latitude: 13.6929, longitude: -89.2182, elevationMeters: 658},
    {id: 'santo-domingo', name: 'Santo Domingo', country: 'Dominican Republic', continent: 'North America', latitude: 18.4861, longitude: -69.9312, elevationMeters: 14},
    {id: 'tegucigalpa', name: 'Tegucigalpa', country: 'Honduras', continent: 'North America', latitude: 14.0723, longitude: -87.1921, elevationMeters: 990},
    {id: 'toronto', name: 'Toronto', country: 'Canada', continent: 'North America', latitude: 43.6532, longitude: -79.3832, elevationMeters: 76},
    {id: 'vancouver', name: 'Vancouver', country: 'Canada', continent: 'North America', latitude: 49.2827, longitude: -123.1207, elevationMeters: 2},

    // South America (18)
    {id: 'asuncion', name: 'Asuncion', country: 'Paraguay', continent: 'South America', latitude: -25.2637, longitude: -57.5759, elevationMeters: 43},
    {id: 'bogota', name: 'Bogota', country: 'Colombia', continent: 'South America', latitude: 4.7110, longitude: -74.0721, elevationMeters: 2640},
    {id: 'brasilia', name: 'Brasilia', country: 'Brazil', continent: 'South America', latitude: -15.7975, longitude: -47.8919, elevationMeters: 1172},
    {id: 'buenos-aires', name: 'Buenos Aires', country: 'Argentina', continent: 'South America', latitude: -34.6037, longitude: -58.3816, elevationMeters: 25},
    {id: 'caracas', name: 'Caracas', country: 'Venezuela', continent: 'South America', latitude: 10.4806, longitude: -66.9036, elevationMeters: 900},
    {id: 'cordoba', name: 'Cordoba', country: 'Argentina', continent: 'South America', latitude: -31.4201, longitude: -64.1888, elevationMeters: 390},
    {id: 'georgetown', name: 'Georgetown', country: 'Guyana', continent: 'South America', latitude: 6.8013, longitude: -58.1551, elevationMeters: 0},
    {id: 'guayaquil', name: 'Guayaquil', country: 'Ecuador', continent: 'South America', latitude: -2.1894, longitude: -79.8891, elevationMeters: 4},
    {id: 'la-paz', name: 'La Paz', country: 'Bolivia', continent: 'South America', latitude: -16.4897, longitude: -68.1193, elevationMeters: 3640},
    {id: 'lima', name: 'Lima', country: 'Peru', continent: 'South America', latitude: -12.0464, longitude: -77.0428, elevationMeters: 154},
    {id: 'manaus', name: 'Manaus', country: 'Brazil', continent: 'South America', latitude: -3.1190, longitude: -60.0217, elevationMeters: 92},
    {id: 'medellin', name: 'Medellin', country: 'Colombia', continent: 'South America', latitude: 6.2442, longitude: -75.5812, elevationMeters: 1495},
    {id: 'montevideo', name: 'Montevideo', country: 'Uruguay', continent: 'South America', latitude: -34.9011, longitude: -56.1645, elevationMeters: 43},
    {id: 'quito', name: 'Quito', country: 'Ecuador', continent: 'South America', latitude: -0.1807, longitude: -78.4678, elevationMeters: 2850},
    {id: 'rio-de-janeiro', name: 'Rio de Janeiro', country: 'Brazil', continent: 'South America', latitude: -22.9068, longitude: -43.1729, elevationMeters: 11},
    {id: 'santiago', name: 'Santiago', country: 'Chile', continent: 'South America', latitude: -33.4489, longitude: -70.6693, elevationMeters: 570},
    {id: 'sao-paulo', name: 'Sao Paulo', country: 'Brazil', continent: 'South America', latitude: -23.5505, longitude: -46.6333, elevationMeters: 760},
    {id: 'ushuaia', name: 'Ushuaia', country: 'Argentina', continent: 'South America', latitude: -54.8019, longitude: -68.3030, elevationMeters: 23},

    // Oceania (14)
    {id: 'adelaide', name: 'Adelaide', country: 'Australia', continent: 'Oceania', latitude: -34.9285, longitude: 138.6007, elevationMeters: 50},
    {id: 'apia', name: 'Apia', country: 'Samoa', continent: 'Oceania', latitude: -13.8333, longitude: -171.7667, elevationMeters: 2},
    {id: 'auckland', name: 'Auckland', country: 'New Zealand', continent: 'Oceania', latitude: -36.8485, longitude: 174.7633, elevationMeters: 26},
    {id: 'brisbane', name: 'Brisbane', country: 'Australia', continent: 'Oceania', latitude: -27.4698, longitude: 153.0251, elevationMeters: 27},
    {id: 'christchurch', name: 'Christchurch', country: 'New Zealand', continent: 'Oceania', latitude: -43.5321, longitude: 172.6362, elevationMeters: 20},
    {id: 'honiara', name: 'Honiara', country: 'Solomon Islands', continent: 'Oceania', latitude: -9.4456, longitude: 159.9729, elevationMeters: 29},
    {id: 'melbourne', name: 'Melbourne', country: 'Australia', continent: 'Oceania', latitude: -37.8136, longitude: 144.9631, elevationMeters: 31},
    {id: 'nukualofa', name: 'Nukualofa', country: 'Tonga', continent: 'Oceania', latitude: -21.1393, longitude: -175.2049, elevationMeters: 3},
    {id: 'perth', name: 'Perth', country: 'Australia', continent: 'Oceania', latitude: -31.9505, longitude: 115.8605, elevationMeters: 15},
    {id: 'port-moresby', name: 'Port Moresby', country: 'Papua New Guinea', continent: 'Oceania', latitude: -9.4438, longitude: 147.1803, elevationMeters: 35},
    {id: 'port-vila', name: 'Port Vila', country: 'Vanuatu', continent: 'Oceania', latitude: -17.7333, longitude: 168.3273, elevationMeters: 59},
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
export function formatCityPresetLabel(city, t) {
    const {t: translate} = normalizeTranslator(t);
    if (!city || !city.name)
        return translate(CUSTOM_CITY_LABEL);
    return city.country ? `${city.name}, ${city.country}` : city.name;
}

/**
 * Builds the ordered option list for the city selector ComboRow, starting with
 * the "Custom Coordinates" entry followed by all built-in global city presets.
 *
 * @param {((text: string) => string) | {t?: Function, tn?: Function, tp?: Function}} [t]
 * @returns {Array<{id: string, label: string, city: object | null}>}
 */
export function buildCitySelectorOptions(t) {
    const translator = normalizeTranslator(t);
    return [
        {
            id: CUSTOM_CITY_ID,
            label: translator.t(CUSTOM_CITY_LABEL),
            city: null,
        },
        ...SALAH_CITY_PRESETS.map(city => ({
            id: city.id,
            label: formatCityPresetLabel(city, translator),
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
