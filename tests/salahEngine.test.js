/**
 * tests/salahEngine.test.js
 *
 * Unit tests and real-world global benchmark for the zero-dependency
 * Meeus Ch. 15 offline prayer time engine in shared/salah/.
 */

import {describe, test, assert, assertEqual} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    formatPrayerTime,
    formatPrayerTimeParts,
    normalizeClockFormat,
} from '../extensions/salah/logic/prayerFormatter.js';
import {
    COORDINATE_MATCH_TOLERANCE,
    CUSTOM_CITY_ID,
    CUSTOM_CITY_LABEL,
    SALAH_CITY_PRESETS,
    buildCitySelectorOptions,
    findCityPresetByCoordinates,
    formatCityPresetLabel,
    getCityPresetById,
    searchCityPresets,
} from '../extensions/salah/logic/salahCityPresets.js';
import {
    buildScheduleCacheKey,
    evaluateEnableToggleState,
    formatCoordinateText,
    hasConfiguredCoordinates,
    hasValidNonZeroCoordinates,
    serializeIfChanged,
    validateCoordinateInput,
    validateCoordinatePair,
} from '../extensions/salah/logic/salahStateLogic.js';
import {SalahDbusService} from '../extensions/salah/services/salahDbusService.js';
import {
    interpolateAngles,
    julianDay,
    solarCoordinates,
    sunriseSunsetAltitude,
} from '../shared/salah/solarAstronomy.js';
import {
    HIGH_LATITUDE_RULE,
    ROUNDING,
} from '../shared/salah/salahMethods.js';
import {
    SALAH_NAMES,
    calculateSalahTimes,
    diffMinutes,
    formatTimeAtOffset,
} from '../shared/salah/salahCalculator.js';
import {
    addUtcDays as addCalendarDays,
    buildSlidingWindowCandidates,
    findNextPrayerFromCandidates,
    formatCountdown,
    getNextSalah,
} from '../shared/salah/salahSchedule.js';
import {
    formatGregorianDate,
    gregorianToHijri,
} from '../shared/salah/hijriCalendar.js';
import {
    FIVE_SALAH,
    evaluateSalahReminders,
} from '../shared/salah/salahReminderLogic.js';
import {
    TIMETABLE_COLUMNS,
    buildMonthlyTimetable,
    escapeCsvCell,
    escapeIcsText,
    foldIcsLine,
    getDaysInMonth,
    neutralizeCsvFormula,
    serializeTimetableCsv,
    serializeTimetableIcs,
} from '../shared/salah/timetableExportLogic.js';

function assertOrdered(times, label) {
    for (const name of SALAH_NAMES) {
        assert(
            typeof times[name] === 'number' && Number.isFinite(times[name]),
            `${label}: ${name} must be a finite timestamp, got ${times[name]}`
        );
    }
    assert(times.fajr < times.sunrise, `${label}: fajr < sunrise`);
    assert(times.sunrise < times.dhuhr, `${label}: sunrise < dhuhr`);
    assert(times.dhuhr < times.asr, `${label}: dhuhr < asr`);
    assert(times.asr < times.maghrib, `${label}: asr < maghrib`);
    assert(times.maghrib <= times.isha, `${label}: maghrib <= isha`);
}

function localToUtcMs(year, month, day, hh, mm, utcOffsetMinutes) {
    return Date.UTC(year, month - 1, day, hh, mm) - utcOffsetMinutes * 60_000;
}

const BENCHMARK_CASES = [
    // Europe & Turkey
    {
        city: 'Istanbul',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 41.0082, longitude: 28.9784,
        utcOffsetMinutes: 180,
        method: 'DIYANET',
        toleranceMin: 3,
        expected: {fajr: '06:45', sunrise: '08:18', dhuhr: '13:06', asr: '15:25', maghrib: '17:45', isha: '19:12'},
    },
    {
        city: 'Istanbul',
        date: '2026-06-01',
        year: 2026, month: 6, day: 1,
        latitude: 41.0082, longitude: 28.9784,
        utcOffsetMinutes: 180,
        method: 'DIYANET',
        toleranceMin: 3,
        expected: {fajr: '03:32', sunrise: '05:27', dhuhr: '13:07', asr: '17:06', maghrib: '20:36', isha: '22:23'},
    },
    {
        // Diyanet compresses twilight at high European latitudes (>45°N) in winter.
        city: 'London',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 51.5074, longitude: -0.1278,
        utcOffsetMinutes: 0,
        method: 'DIYANET',
        toleranceMin: 2,
        prayerTolerances: {fajr: 9, isha: 9},
        expected: {fajr: '05:59', sunrise: '07:56', dhuhr: '12:03', asr: '13:41', maghrib: '16:00', isha: '17:43'},
    },
    {
        // al-habib.info applies a systematic +3-4m Dhuhr ihtiyat safety buffer.
        city: 'London',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: 51.5074, longitude: -0.1278,
        utcOffsetMinutes: 60,
        method: 'MWL',
        highLatitudeRule: HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT,
        toleranceMin: 3,
        prayerTolerances: {dhuhr: 4},
        expected: {fajr: '03:41', sunrise: '04:43', dhuhr: '13:06', asr: '17:27', maghrib: '21:23', isha: '22:26'},
    },
    {
        // Diyanet compresses twilight at high European latitudes (>45°N) in winter.
        city: 'Stockholm',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 59.3293, longitude: 18.0686,
        utcOffsetMinutes: 60,
        method: 'DIYANET',
        toleranceMin: 2,
        prayerTolerances: {fajr: 9, isha: 9},
        expected: {fajr: '06:01', sunrise: '08:36', dhuhr: '11:50', asr: '12:45', maghrib: '14:55', isha: '17:13'},
    },
    {
        // al-habib.info applies a systematic +3-4m Dhuhr ihtiyat safety buffer.
        city: 'Stockholm',
        date: '2026-06-20',
        year: 2026, month: 6, day: 20,
        latitude: 59.3293, longitude: 18.0686,
        utcOffsetMinutes: 120,
        method: 'MWL',
        highLatitudeRule: HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT,
        toleranceMin: 3,
        prayerTolerances: {dhuhr: 4},
        expected: {fajr: '02:46', sunrise: '03:30', dhuhr: '12:53', asr: '17:31', maghrib: '22:09', isha: '22:55'},
    },
    {
        // Diyanet compresses twilight at high European latitudes (>45°N) in winter.
        city: 'Berlin',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 52.5200, longitude: 13.4050,
        utcOffsetMinutes: 60,
        method: 'DIYANET',
        toleranceMin: 2,
        prayerTolerances: {fajr: 9, isha: 9},
        expected: {fajr: '06:06', sunrise: '08:07', dhuhr: '12:09', asr: '13:42', maghrib: '16:00', isha: '17:47'},
    },
    {
        // Official Diyanet Paris; compresses twilight at high European latitudes (>45°N).
        city: 'Paris',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 48.8566, longitude: 2.3522,
        utcOffsetMinutes: 60,
        method: 'DIYANET',
        toleranceMin: 2,
        prayerTolerances: {fajr: 9, isha: 9},
        expected: {fajr: '06:44', sunrise: '08:34', dhuhr: '12:53', asr: '14:43', maghrib: '17:02', isha: '18:39'},
    },

    // Middle East & North Africa
    {
        city: 'Makkah',
        date: '2026-01-01',
        year: 2026, month: 1, day: 1,
        latitude: 21.4225, longitude: 39.8262,
        utcOffsetMinutes: 180,
        method: 'UMM_AL_QURA',
        toleranceMin: 2,
        expected: {fajr: '05:37', sunrise: '06:58', dhuhr: '12:24', asr: '15:29', maghrib: '17:50', isha: '19:20'},
    },
    {
        city: 'Makkah',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: 21.4225, longitude: 39.8262,
        utcOffsetMinutes: 180,
        method: 'UMM_AL_QURA',
        toleranceMin: 2,
        expected: {fajr: '04:11', sunrise: '05:39', dhuhr: '12:22', asr: '15:42', maghrib: '19:06', isha: '20:36'},
    },
    {
        city: 'Makkah',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 21.4225, longitude: 39.8262,
        utcOffsetMinutes: 180,
        method: 'UMM_AL_QURA',
        toleranceMin: 2,
        expected: {fajr: '05:32', sunrise: '06:53', dhuhr: '12:18', asr: '15:22', maghrib: '17:43', isha: '19:13'},
    },
    {
        city: 'Cairo',
        date: '2026-01-01',
        year: 2026, month: 1, day: 1,
        latitude: 30.0444, longitude: 31.2357,
        utcOffsetMinutes: 120,
        method: 'EGYPTIAN',
        toleranceMin: 3,
        expected: {fajr: '05:19', sunrise: '06:50', dhuhr: '12:01', asr: '14:48', maghrib: '17:07', isha: '18:30'},
    },
    {
        city: 'Cairo',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: 30.0444, longitude: 31.2357,
        utcOffsetMinutes: 180,
        method: 'EGYPTIAN',
        toleranceMin: 3,
        expected: {fajr: '04:10', sunrise: '05:54', dhuhr: '13:00', asr: '16:34', maghrib: '20:01', isha: '21:34'},
    },
    {
        city: 'Cairo',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 30.0444, longitude: 31.2357,
        utcOffsetMinutes: 120,
        method: 'EGYPTIAN',
        toleranceMin: 3,
        expected: {fajr: '05:13', sunrise: '06:46', dhuhr: '11:53', asr: '14:40', maghrib: '16:59', isha: '18:22'},
    },
    {
        // UAE 18.2° Fajr + 90m Isha convention (tests custom method objects).
        city: 'Dubai',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 25.2048, longitude: 55.2708,
        utcOffsetMinutes: 240,
        method: {id: 'UAE_90', fajrAngle: 18.2, ishaInterval: 90},
        toleranceMin: 2,
        expected: {fajr: '05:35', sunrise: '06:59', dhuhr: '12:16', asr: '15:14', maghrib: '17:34', isha: '19:04'},
    },

    // Americas
    {
        city: 'New York',
        date: '2025-01-01',
        year: 2025, month: 1, day: 1,
        latitude: 40.7128, longitude: -74.0060,
        utcOffsetMinutes: -300,
        method: 'ISNA',
        toleranceMin: 2,
        expected: {fajr: '05:58', sunrise: '07:20', dhuhr: '12:00', asr: '14:21', maghrib: '16:40', isha: '18:01'},
    },
    {
        city: 'New York',
        date: '2025-03-01',
        year: 2025, month: 3, day: 1,
        latitude: 40.7128, longitude: -74.0060,
        utcOffsetMinutes: -300,
        method: 'ISNA',
        toleranceMin: 2,
        expected: {fajr: '05:15', sunrise: '06:30', dhuhr: '12:08', asr: '15:17', maghrib: '17:48', isha: '19:03'},
    },
    {
        city: 'Toronto',
        date: '2025-03-01',
        year: 2025, month: 3, day: 1,
        latitude: 43.6532, longitude: -79.3832,
        utcOffsetMinutes: -300,
        method: 'ISNA',
        toleranceMin: 2,
        expected: {fajr: '05:35', sunrise: '06:54', dhuhr: '12:30', asr: '15:35', maghrib: '18:07', isha: '19:25'},
    },
    {
        city: 'Toronto',
        date: '2025-12-21',
        year: 2025, month: 12, day: 21,
        latitude: 43.6532, longitude: -79.3832,
        utcOffsetMinutes: -300,
        method: 'ISNA',
        toleranceMin: 2,
        expected: {fajr: '06:21', sunrise: '07:48', dhuhr: '12:16', asr: '14:26', maghrib: '16:44', isha: '18:11'},
    },
    {
        city: 'Sao Paulo',
        date: '2025-01-01',
        year: 2025, month: 1, day: 1,
        latitude: -23.5505, longitude: -46.6333,
        utcOffsetMinutes: -180,
        method: 'MWL',
        toleranceMin: 2,
        expected: {fajr: '03:57', sunrise: '05:23', dhuhr: '12:11', asr: '15:29', maghrib: '18:57', isha: '20:19'},
    },
    {
        city: 'Sao Paulo',
        date: '2025-03-01',
        year: 2025, month: 3, day: 1,
        latitude: -23.5505, longitude: -46.6333,
        utcOffsetMinutes: -180,
        method: 'MWL',
        toleranceMin: 2,
        expected: {fajr: '04:45', sunrise: '06:02', dhuhr: '12:19', asr: '15:46', maghrib: '18:35', isha: '19:48'},
    },
    {
        city: 'Buenos Aires',
        date: '2025-03-01',
        year: 2025, month: 3, day: 1,
        latitude: -34.6037, longitude: -58.3816,
        utcOffsetMinutes: -180,
        method: 'ISNA',
        toleranceMin: 2,
        expected: {fajr: '05:30', sunrise: '06:40', dhuhr: '13:06', asr: '16:42', maghrib: '19:31', isha: '20:41'},
    },

    // Asia-Pacific
    {
        // al-habib.info applies a systematic +3-4m Dhuhr ihtiyat safety buffer.
        city: 'Jakarta',
        date: '2026-01-01',
        year: 2026, month: 1, day: 1,
        latitude: -6.2088, longitude: 106.8456,
        utcOffsetMinutes: 420,
        method: 'JAKIM',
        toleranceMin: 3,
        prayerTolerances: {dhuhr: 4},
        expected: {fajr: '04:18', sunrise: '05:41', dhuhr: '12:00', asr: '15:24', maghrib: '18:12', isha: '19:28'},
    },
    {
        city: 'Jakarta',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: -6.2088, longitude: 106.8456,
        utcOffsetMinutes: 420,
        method: 'JAKIM',
        toleranceMin: 3,
        expected: {fajr: '04:12', sunrise: '05:35', dhuhr: '11:53', asr: '15:19', maghrib: '18:05', isha: '19:22'},
    },
    {
        city: 'Singapore',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: 1.3521, longitude: 103.8198,
        utcOffsetMinutes: 480,
        method: 'MUIS',
        toleranceMin: 2,
        expected: {fajr: '05:37', sunrise: '07:01', dhuhr: '13:08', asr: '16:33', maghrib: '19:13', isha: '20:28'},
    },
    {
        city: 'Singapore',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 1.3521, longitude: 103.8198,
        utcOffsetMinutes: 480,
        method: 'MUIS',
        toleranceMin: 2,
        expected: {fajr: '05:38', sunrise: '07:02', dhuhr: '13:04', asr: '16:28', maghrib: '19:05', isha: '20:20'},
    },
    {
        city: 'Karachi (Std)',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 24.8607, longitude: 67.0011,
        utcOffsetMinutes: 300,
        method: 'KARACHI',
        madhab: 'STANDARD',
        toleranceMin: 2,
        expected: {fajr: '05:50', sunrise: '07:12', dhuhr: '12:29', asr: '15:28', maghrib: '17:47', isha: '19:09'},
    },
    {
        city: 'Karachi (Hanafi)',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 24.8607, longitude: 67.0011,
        utcOffsetMinutes: 300,
        method: 'KARACHI',
        madhab: 'HANAFI',
        toleranceMin: 2,
        expected: {asr: '16:12'},
    },
    {
        // al-habib.info applies a systematic +3-4m Dhuhr ihtiyat safety buffer.
        city: 'Tokyo (Std)',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: 35.6762, longitude: 139.6503,
        utcOffsetMinutes: 540,
        method: 'MWL',
        madhab: 'STANDARD',
        toleranceMin: 2,
        prayerTolerances: {dhuhr: 4},
        expected: {fajr: '02:38', sunrise: '04:24', dhuhr: '11:47', asr: '15:34', maghrib: '19:02', isha: '20:44'},
    },
    {
        city: 'Tokyo (Std)',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 35.6762, longitude: 139.6503,
        utcOffsetMinutes: 540,
        method: 'MWL',
        madhab: 'STANDARD',
        toleranceMin: 2,
        expected: {fajr: '05:15', sunrise: '06:46', dhuhr: '11:40', asr: '14:13', maghrib: '16:32', isha: '17:57'},
    },
    {
        city: 'Tokyo (Hanafi)',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: 35.6762, longitude: 139.6503,
        utcOffsetMinutes: 540,
        method: 'MWL',
        madhab: 'HANAFI',
        toleranceMin: 2,
        expected: {asr: '14:52'},
    },
    {
        // al-habib.info applies a systematic +3-4m Dhuhr ihtiyat safety buffer.
        city: 'Sydney',
        date: '2026-06-21',
        year: 2026, month: 6, day: 21,
        latitude: -33.8688, longitude: 151.2093,
        utcOffsetMinutes: 600,
        method: 'MWL',
        toleranceMin: 3,
        prayerTolerances: {dhuhr: 4},
        expected: {fajr: '05:33', sunrise: '07:00', dhuhr: '12:01', asr: '14:37', maghrib: '16:54', isha: '18:21'},
    },
    {
        city: 'Sydney',
        date: '2026-12-20',
        year: 2026, month: 12, day: 20,
        latitude: -33.8688, longitude: 151.2093,
        utcOffsetMinutes: 660,
        method: 'MWL',
        toleranceMin: 2,
        expected: {fajr: '03:56', sunrise: '05:39', dhuhr: '12:54', asr: '16:37', maghrib: '20:06', isha: '21:42'},
    },
];

describe('Prayer Engine: Astronomical Core & Invariants', () => {
    test('interpolateAngles wraps cleanly across 0/360 degree vernal equinox boundary', () => {
        const result = interpolateAngles(359.5, 0.2, 1.1, 0.5);
        assert(
            Math.abs(result - 0.625) < 1e-6,
            `Expected ~0.625 across 0/360 wrap, got ${result}`
        );
    });

    test('julianDay and solarCoordinates match J2000.0 epoch values', () => {
        const jd = julianDay(2000, 1, 1, 12);
        assertEqual(jd, 2451545.0, 'J2000.0 Julian Day');

        const coords = solarCoordinates(jd);
        assert(
            Math.abs(coords.declination - (-23.0)) < 0.2,
            `Expected declination near -23.0° at J2000.0, got ${coords.declination}`
        );
        assert(
            Number.isFinite(coords.rightAscension) && Number.isFinite(coords.apparentSiderealTime),
            'Solar coordinates must be finite numbers'
        );
    });

    test('monotonic prayer ordering across 12 months and multiple latitudes', () => {
        const latitudes = [-34, 0, 21, 41, 59];
        for (const lat of latitudes) {
            for (let month = 1; month <= 12; month++) {
                const times = calculateSalahTimes({
                    year: 2026,
                    month,
                    day: 15,
                    latitude: lat,
                    longitude: 10,
                    method: 'MWL',
                });
                assertOrdered(times, `lat=${lat} month=${month}`);
            }
        }
    });

    test('Hanafi Asr is strictly later than Standard Asr', () => {
        const std = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 24.8607, longitude: 67.0011,
            method: 'KARACHI', madhab: 'STANDARD',
        });
        const hanafi = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 24.8607, longitude: 67.0011,
            method: 'KARACHI', madhab: 'HANAFI',
        });
        assert(hanafi.asr > std.asr, 'Hanafi Asr must be later than Standard Asr');
    });

    test('elevation dip shifts sunrise earlier and sunset later without moving Fajr/Isha', () => {
        const seaLevel = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 41.0, longitude: 29.0,
            elevationMeters: 0,
            method: 'MWL',
            rounding: ROUNDING.NONE,
        });
        const elevated = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 41.0, longitude: 29.0,
            elevationMeters: 1500,
            method: 'MWL',
            rounding: ROUNDING.NONE,
        });
        assert(sunriseSunsetAltitude(1500) < sunriseSunsetAltitude(0), 'Elevation lowers horizon altitude');
        assert(elevated.sunrise < seaLevel.sunrise, 'Sunrise must be earlier at higher elevation');
        assert(elevated.maghrib > seaLevel.maghrib, 'Sunset/Maghrib must be later at higher elevation');
        assert(Math.abs(elevated.fajr - seaLevel.fajr) < 1, 'Elevation must not shift Fajr');
        assert(Math.abs(elevated.isha - seaLevel.isha) < 1, 'Elevation must not shift Isha');
    });

    test('equator zenith Asr (latitude == declination) stays finite and ordered', () => {
        const times = calculateSalahTimes({
            year: 2026, month: 3, day: 20,
            latitude: 0, longitude: 103.8,
            method: 'MWL',
        });
        assertOrdered(times, 'equator equinox');
    });
});

describe('Prayer Engine: High-Latitude & Polar Safety', () => {
    test('Stockholm summer solstice produces finite ordered times across all high-latitude rules', () => {
        const rules = [
            HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT,
            HIGH_LATITUDE_RULE.MIDDLE_OF_THE_NIGHT,
            HIGH_LATITUDE_RULE.TWILIGHT_ANGLE,
            HIGH_LATITUDE_RULE.NEAREST_LATITUDE,
        ];
        for (const rule of rules) {
            const times = calculateSalahTimes({
                year: 2026, month: 6, day: 20,
                latitude: 59.3293, longitude: 18.0686,
                method: 'MWL',
                highLatitudeRule: rule,
            });
            assertOrdered(times, `Stockholm ${rule}`);
        }
    });

    test('Tromso polar day and polar night trigger safe polar fallback', () => {
        const summer = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 69.6492, longitude: 18.9553,
            method: 'MWL',
        });
        const winter = calculateSalahTimes({
            year: 2026, month: 12, day: 21,
            latitude: 69.6492, longitude: 18.9553,
            method: 'MWL',
        });
        assertEqual(summer.meta.polarFallbackApplied, true, 'Polar day fallback');
        assertEqual(winter.meta.polarFallbackApplied, true, 'Polar night fallback');
        assertOrdered(summer, 'Tromso summer');
        assertOrdered(winter, 'Tromso winter');
    });

    test('Southern Hemisphere high latitude (Ushuaia) December summer stays valid', () => {
        const times = calculateSalahTimes({
            year: 2026, month: 12, day: 21,
            latitude: -54.8019, longitude: -68.3030,
            method: 'MWL',
        });
        assertOrdered(times, 'Ushuaia Dec solstice');
    });
});

describe('Prayer Engine: Timezones, Extreme Longitude & Sliding Window', () => {
    test('non-integer UTC offsets format accurately', () => {
        const delhi = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 28.6139, longitude: 77.2090,
            method: 'KARACHI',
        });
        const kathmandu = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 27.7172, longitude: 85.3240,
            method: 'KARACHI',
        });
        const tehran = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 35.6892, longitude: 51.3890,
            method: 'TEHRAN',
        });
        assertOrdered(delhi, 'New Delhi');
        assertOrdered(kathmandu, 'Kathmandu');
        assertOrdered(tehran, 'Tehran');

        const delhiDhuhr = formatTimeAtOffset(delhi.dhuhr, 330);
        const ktmDhuhr = formatTimeAtOffset(kathmandu.dhuhr, 345);
        const tehranDhuhr = formatTimeAtOffset(tehran.dhuhr, 210);
        assert(delhiDhuhr.startsWith('12:'), `New Delhi Dhuhr should be ~12:xx IST, got ${delhiDhuhr}`);
        assert(ktmDhuhr.startsWith('12:'), `Kathmandu Dhuhr should be ~12:xx NPT, got ${ktmDhuhr}`);
        assert(tehranDhuhr.startsWith('12:'), `Tehran Dhuhr should be ~12:xx IRST, got ${tehranDhuhr}`);
    });

    test('Kashgar extreme longitude mismatch keeps late Isha after midnight as next prayer', () => {
        const juneTimes = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: 39.4677, longitude: 75.9898,
            method: 'MWL',
        });
        const dhuhrStr = formatTimeAtOffset(juneTimes.dhuhr, 480);
        assert(dhuhrStr > '14:30', `Kashgar Dhuhr should be > 14:30 UTC+8, got ${dhuhrStr}`);

        // At 00:10 local time on 2026-06-22, 2026-06-21's late Isha is still in the future
        const ishaStr = formatTimeAtOffset(juneTimes.isha, 480);
        const [ishaH, ishaM] = ishaStr.split(':').map(Number);
        assert(ishaH < 2, `Expected Kashgar summer Isha past midnight, got ${ishaStr}`);

        const nowMs = localToUtcMs(2026, 6, 22, 0, Math.max(0, ishaM - 10), 480);
        const next = getNextSalah(nowMs, {
            latitude: 39.4677,
            longitude: 75.9898,
            utcOffsetMinutes: 480,
            method: 'MWL',
        });
        assertEqual(next.name, 'isha', 'Should still point to yesterday late Isha');
        assertEqual(next.dayOffset, -1, 'Isha belongs to previous local calendar day');
        assert(next.remainingMs > 0, 'Remaining ms must be positive');
    });

    test('midnight rollover selects today Fajr before Fajr and tomorrow Fajr after Isha', () => {
        const cfg = {
            latitude: 41.0082,
            longitude: 28.9784,
            utcOffsetMinutes: 180,
            method: 'MWL',
        };
        const beforeFajr = getNextSalah(localToUtcMs(2026, 12, 20, 4, 0, 180), cfg);
        assertEqual(beforeFajr.name, 'fajr');
        assertEqual(beforeFajr.dayOffset, 0);

        const afterIsha = getNextSalah(localToUtcMs(2026, 12, 20, 22, 0, 180), cfg);
        assertEqual(afterIsha.name, 'fajr');
        assertEqual(afterIsha.dayOffset, 1);

        const cd = formatCountdown(afterIsha.remainingMs);
        assert(cd.hours >= 7 && cd.hours <= 10, `Unexpected overnight countdown: ${cd.label}`);
    });

    test('getNextSalah never returns null for Tokyo, Sydney, or far-west coordinates evaluated on a UTC host', () => {
        const cities = [
            {name: 'Tokyo (UTC+9)', latitude: 35.6762, longitude: 139.6503},
            {name: 'Sydney (UTC+11)', latitude: -33.8688, longitude: 151.2093},
            {name: 'Honolulu (UTC-10)', latitude: 21.3069, longitude: -157.8583},
        ];

        for (const city of cities) {
            for (let hour = 0; hour < 24; hour++) {
                const nowMs = Date.UTC(2026, 11, 20, hour, 30, 0);
                const next = getNextSalah(nowMs, {
                    latitude: city.latitude,
                    longitude: city.longitude,
                    utcOffsetMinutes: 0,
                    method: 'MWL',
                });
                assert(
                    next !== null,
                    `${city.name} at ${String(hour).padStart(2, '0')}:30 UTC returned null`
                );
                assert(
                    next.remainingMs > 0 && next.remainingMs < 24 * 3600_000,
                    `${city.name} at ${hour}:30 UTC had invalid remainingMs=${next.remainingMs}`
                );

                const nextNoSunrise = getNextSalah(nowMs, {
                    latitude: city.latitude,
                    longitude: city.longitude,
                    utcOffsetMinutes: 0,
                    method: 'MWL',
                    includeSunrise: false,
                });
                assert(nextNoSunrise !== null, `${city.name} includeSunrise=false returned null`);
                assert(
                    nextNoSunrise.name !== 'sunrise',
                    `${city.name} includeSunrise=false must skip sunrise`
                );
            }
        }
    });
});

describe('Prayer Engine: Real-World Global City Benchmark', () => {
    test('matches published schedules across 15+ cities on 4 continents', () => {
        const rows = [];
        const failures = [];
        let maxAbsDiff = 0;
        let totalChecks = 0;
        let sumAbsDiff = 0;

        for (const c of BENCHMARK_CASES) {
            const actual = calculateSalahTimes({
                year: c.year,
                month: c.month,
                day: c.day,
                latitude: c.latitude,
                longitude: c.longitude,
                method: c.method,
                madhab: c.madhab ?? 'STANDARD',
                highLatitudeRule: c.highLatitudeRule ?? HIGH_LATITUDE_RULE.AUTO,
            });

            for (const [prayer, expectedStr] of Object.entries(c.expected)) {
                const engineStr = formatTimeAtOffset(actual[prayer], c.utcOffsetMinutes);
                const diff = diffMinutes(
                    actual[prayer],
                    expectedStr,
                    c.year,
                    c.month,
                    c.day,
                    c.utcOffsetMinutes
                );
                const absDiff = Math.abs(diff);
                totalChecks += 1;
                sumAbsDiff += absDiff;
                if (absDiff > maxAbsDiff)
                    maxAbsDiff = absDiff;

                const methodLabel = typeof c.method === 'string' ? c.method : c.method.id;
                const signedDiff = `${diff >= 0 ? '+' : ''}${diff.toFixed(0)}m`;
                rows.push(
                    `${c.city.padEnd(16)} | ${c.date} | ${methodLabel.padEnd(11)} | ${prayer.padEnd(7)} | ${engineStr} | ${expectedStr} | ${signedDiff}`
                );

                const allowedTol = c.prayerTolerances?.[prayer] ?? c.toleranceMin;
                if (absDiff > allowedTol) {
                    failures.push(
                        `${c.city} ${c.date} ${methodLabel} ${prayer}: engine=${engineStr} real=${expectedStr} diff=${signedDiff} (tol ±${allowedTol}m)`
                    );
                }
            }
        }

        print('\n--- Global Prayer Engine Benchmark (Engine vs Real Published Times) ---');
        print('City             | Date       | Method      | Prayer  | Eng   | Real  | Diff');
        print('-----------------+------------+-------------+---------+-------+-------+-----');
        for (const row of rows)
            print(row);
        const mae = (sumAbsDiff / totalChecks).toFixed(2);
        print(`-----------------+------------+-------------+---------+-------+-------+-----`);
        print(`Summary: ${totalChecks} checks | MAE = ${mae} min | Max |diff| = ${maxAbsDiff.toFixed(0)} min\n`);

        assert(
            failures.length === 0,
            `Benchmark exceeded tolerance:\n  ${failures.join('\n  ')}`
        );
    });
});

describe('Prayer Engine: Hijri Calendar & Reminder Logic', () => {
    test('gregorianToHijri converts known dates and applies day adjustment', () => {
        const dec2026 = gregorianToHijri(2026, 12, 20, 0);
        assertEqual(dec2026.year, 1448, 'Hijri year for 2026-12-20');
        assertEqual(dec2026.month, 7, 'Hijri month (Rajab) for 2026-12-20');
        assert(dec2026.day >= 9 && dec2026.day <= 11, `Expected day ~10 Rajab, got ${dec2026.day}`);
        assert(dec2026.formatted.endsWith('1448 AH'), `Unexpected formatted Hijri: ${dec2026.formatted}`);

        const adjusted = gregorianToHijri(2026, 12, 20, 1);
        assertEqual(adjusted.day, dec2026.day + 1, 'Positive day adjustment shifts Hijri day by +1');

        const negAdjusted = gregorianToHijri(2026, 12, 20, -1);
        assertEqual(negAdjusted.day, dec2026.day - 1, 'Negative day adjustment shifts Hijri day by -1');

        const ramadan2026 = gregorianToHijri(2026, 2, 18, 0);
        assertEqual(ramadan2026.year, 1447, 'Hijri year for 2026-02-18');
        assertEqual(ramadan2026.month, 9, 'Hijri month (Ramadan) for 2026-02-18');
    });

    test('formatGregorianDate formats weekday, day, month, and year', () => {
        assertEqual(formatGregorianDate(2026, 12, 20), 'Sun, 20 Dec 2026');
        assertEqual(formatGregorianDate(2025, 1, 1), 'Wed, 1 Jan 2025');
    });

    test('evaluateSalahReminders handles 15m default, custom lead time, at-time, deduplication, and excludes sunrise', () => {
        const base = Date.UTC(2026, 11, 20, 12, 0);
        const prayerTimes = {
            fajr: base - 6 * 3600_000,
            sunrise: base - 4 * 3600_000,
            dhuhr: base + 15 * 60_000,
            asr: base + 3 * 3600_000,
            maghrib: base + 6 * 3600_000,
            isha: base + 8 * 3600_000,
        };
        const formatTime = ms => formatTimeAtOffset(ms, 0);
        const firedKeys = new Set();

        // Exactly 15 minutes before Dhuhr -> fires pre-prayer reminder
        const first = evaluateSalahReminders({
            nowMs: base,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(first.length, 1, 'Should emit 1 pre-prayer reminder');
        assertEqual(first[0].kind, 'pre');
        assertEqual(first[0].prayer, 'dhuhr');
        assertEqual(first[0].remainingMinutes, 15);
        assertEqual(first[0].title, 'Dhuhr in 15 min');
        for (const item of first)
            firedKeys.add(item.key);

        // Repeat tick 1 minute later -> deduplicated
        const second = evaluateSalahReminders({
            nowMs: base + 60_000,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(second.length, 0, 'Duplicate pre-prayer reminder must be suppressed');

        // Custom 30-minute lead time -> fires for Dhuhr at 25m before
        const customFired = new Set();
        const custom = evaluateSalahReminders({
            nowMs: prayerTimes.dhuhr - 25 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 30,
            notifyAtTime: false,
            firedKeys: customFired,
        });
        assertEqual(custom.length, 1);
        assertEqual(custom[0].remainingMinutes, 25);

        // Exact Dhuhr time -> fires at-time notification once
        const atTime = evaluateSalahReminders({
            nowMs: prayerTimes.dhuhr,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(atTime.length, 1);
        assertEqual(atTime[0].kind, 'at');
        assertEqual(atTime[0].prayer, 'dhuhr');
        for (const item of atTime)
            firedKeys.add(item.key);

        const atTimeRepeat = evaluateSalahReminders({
            nowMs: prayerTimes.dhuhr + 10_000,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(atTimeRepeat.length, 0, 'At-time notification must not fire twice');

        // Sunrise is excluded from the 5 daily prayer reminders
        const beforeSunrise = evaluateSalahReminders({
            nowMs: prayerTimes.sunrise - 10 * 60_000,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys: new Set(),
        });
        assertEqual(beforeSunrise.length, 0, 'Sunrise must not emit prayer reminder');
        assertEqual(FIVE_SALAH.includes('sunrise'), false);
    });

    test('salahExtensionService invokes dbusCall with options object as 5th argument', async () => {
        const src = await readTextFile('extensions/island/services/salahExtensionService.js');
        assert(
            !/dbusCall\([\s\S]*?'GetState'\s*,\s*null\s*,/.test(src),
            'GetState dbusCall must not pass an extra null 5th argument'
        );
        assert(
            !/dbusCall\([\s\S]*?'OpenPreferences'\s*,\s*null\s*,/.test(src),
            'OpenPreferences dbusCall must not pass an extra null 5th argument'
        );
    });

    test('salah visual scenario script exists and verifies D-Bus GetState and location configuration', async () => {
        const scenario = await readTextFile('extensions/salah/test-visual-scenario.sh');
        assert(scenario.includes('visual_harness_init'), 'Expected visual_harness_init in salah visual scenario');
        assert(scenario.includes('org.nomon.Salah.GetState'), 'Expected org.nomon.Salah.GetState check');
        assert(scenario.includes('location-configured'), 'Expected location-configured check');
    });

    test('salahSettingsPage.js updates coordinates explicitly inside syncingCoords try/finally guard', async () => {
        const prefsSrc = await readTextFile('tools/manager/ui/settings/salahSettingsPage.js');
        assert(
            prefsSrc.includes('syncingCoords') && prefsSrc.includes('finally'),
            'Expected syncingCoords try/finally guard in tools/manager/ui/settings/salahSettingsPage.js'
        );
    });
});

describe('Salah Extension: 12h/24h Clock Format Support', () => {
    test('normalizeClockFormat accepts 12h and falls back to 24h for unknown or missing values', () => {
        assertEqual(normalizeClockFormat('12h'), '12h');
        assertEqual(normalizeClockFormat('24h'), '24h');
        assertEqual(normalizeClockFormat(''), '24h');
        assertEqual(normalizeClockFormat(null), '24h');
        assertEqual(normalizeClockFormat(undefined), '24h');
        assertEqual(normalizeClockFormat('invalid'), '24h');
    });

    test('formatPrayerTimeParts formats 24h and 12h across midnight, morning, noon, and evening', () => {
        assertEqual(formatPrayerTimeParts(0, 0, '24h'), '00:00');
        assertEqual(formatPrayerTimeParts(0, 5, '12h'), '12:05 AM');
        assertEqual(formatPrayerTimeParts(5, 30, '24h'), '05:30');
        assertEqual(formatPrayerTimeParts(5, 30, '12h'), '5:30 AM');
        assertEqual(formatPrayerTimeParts(12, 0, '24h'), '12:00');
        assertEqual(formatPrayerTimeParts(12, 0, '12h'), '12:00 PM');
        assertEqual(formatPrayerTimeParts(13, 5, '24h'), '13:05');
        assertEqual(formatPrayerTimeParts(13, 5, '12h'), '1:05 PM');
        assertEqual(formatPrayerTimeParts(23, 59, '24h'), '23:59');
        assertEqual(formatPrayerTimeParts(23, 59, '12h'), '11:59 PM');
        assertEqual(formatPrayerTimeParts(NaN, 0, '12h'), '--:--');
        assertEqual(formatPrayerTimeParts(12, Infinity, '24h'), '--:--');
    });

    test('formatPrayerTime formats UTC timestamps at offset in both 24h and 12h modes', () => {
        const dhuhrUtc = Date.UTC(2026, 11, 20, 10, 6, 0);
        assertEqual(
            formatPrayerTime(dhuhrUtc, {clockFormat: '24h', utcOffsetMinutes: 180}),
            '13:06'
        );
        assertEqual(
            formatPrayerTime(dhuhrUtc, {clockFormat: '12h', utcOffsetMinutes: 180}),
            '1:06 PM'
        );

        const fajrUtc = Date.UTC(2026, 11, 20, 3, 45, 0);
        assertEqual(
            formatPrayerTime(fajrUtc, {clockFormat: '24h', utcOffsetMinutes: 180}),
            '06:45'
        );
        assertEqual(
            formatPrayerTime(fajrUtc, {clockFormat: '12h', utcOffsetMinutes: 180}),
            '6:45 AM'
        );

        assertEqual(formatPrayerTime(null, {clockFormat: '12h'}), '--:--');
        assertEqual(formatPrayerTime(NaN, {clockFormat: '24h'}), '--:--');
    });

    test('evaluateSalahReminders uses 12h clock-format in notification bodies when supplied', () => {
        const base = Date.UTC(2026, 11, 20, 12, 45);
        const prayerTimes = {
            fajr: base - 7 * 3600_000,
            sunrise: base - 5 * 3600_000,
            dhuhr: base + 15 * 60_000, // 13:00 UTC
            asr: base + 3 * 3600_000,
            maghrib: base + 5 * 3600_000,
            isha: base + 7 * 3600_000,
        };
        const format12h = ms => formatPrayerTime(ms, {clockFormat: '12h', utcOffsetMinutes: 0});
        const triggered = evaluateSalahReminders({
            nowMs: base,
            dateKey: '2026-12-20',
            prayerTimes,
            formatTime: format12h,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys: new Set(),
        });
        assertEqual(triggered.length, 1);
        assertEqual(triggered[0].body, 'Dhuhr prayer begins at 1:00 PM.');
    });
});

describe('Salah Extension: Battery Efficiency, Schedule Caching & Diffed D-Bus', () => {
    test('hasConfiguredCoordinates skips idle timer when unconfigured, (0, 0), or invalid', () => {
        assertEqual(hasConfiguredCoordinates(false, 41.0082, 28.9784), false);
        assertEqual(hasConfiguredCoordinates(true, 0, 0), false);
        assertEqual(hasConfiguredCoordinates(false, 0, 0), false);
        assertEqual(hasConfiguredCoordinates(true, 91, 28.9784), false);
        assertEqual(hasConfiguredCoordinates(true, 41.0082, -181), false);
        assertEqual(hasConfiguredCoordinates(true, NaN, 28.9784), false);
        assertEqual(hasConfiguredCoordinates(true, 41.0082, 28.9784), true);
        assertEqual(hasConfiguredCoordinates(true, 0, 103.8198), true);
        assertEqual(hasConfiguredCoordinates(true, 51.5074, 0), true);
    });

    test('buildScheduleCacheKey invalidates on date, coordinate, method, or offset changes', () => {
        const baseCfg = {
            latitude: 41.0082,
            longitude: 28.9784,
            elevationMeters: 0,
            method: 'DIYANET',
            madhab: 'STANDARD',
            highLatitudeRule: 'AUTO',
            rounding: 'NEAREST',
            adjustments: {fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0},
        };
        const k1 = buildScheduleCacheKey('2026-12-20', baseCfg);
        const k1Repeat = buildScheduleCacheKey('2026-12-20', {...baseCfg, adjustments: {...baseCfg.adjustments}});
        assertEqual(k1, k1Repeat, 'Identical date + config must produce identical cache key');

        const kNextDay = buildScheduleCacheKey('2026-12-21', baseCfg);
        assert(k1 !== kNextDay, 'Date change must invalidate schedule cache key');

        const kDiffMethod = buildScheduleCacheKey('2026-12-20', {...baseCfg, method: 'MWL'});
        assert(k1 !== kDiffMethod, 'Method change must invalidate schedule cache key');

        const kDiffOffset = buildScheduleCacheKey('2026-12-20', {
            ...baseCfg,
            adjustments: {...baseCfg.adjustments, fajr: 2},
        });
        assert(k1 !== kDiffOffset, 'Offset change must invalidate schedule cache key');
    });

    test('cached 3-day sliding window candidates match getNextSalah without recalculating', () => {
        const cfg = {
            latitude: 41.0082,
            longitude: 28.9784,
            method: 'DIYANET',
        };
        const prev = addCalendarDays(2026, 12, 20, -1);
        const next = addCalendarDays(2026, 12, 20, 1);
        const yTimes = calculateSalahTimes({...cfg, ...prev});
        const tTimes = calculateSalahTimes({...cfg, year: 2026, month: 12, day: 20});
        const tmTimes = calculateSalahTimes({...cfg, ...next});

        const candidates = buildSlidingWindowCandidates(yTimes, tTimes, tmTimes, {includeSunrise: false});
        assertEqual(candidates.some(c => c.name === 'sunrise'), false, 'Sunrise must be excluded');

        const nowMs = localToUtcMs(2026, 12, 20, 14, 0, 180);
        const fromCache = findNextPrayerFromCandidates(nowMs, candidates);
        const direct = getNextSalah(nowMs, {
            ...cfg,
            year: 2026,
            month: 12,
            day: 20,
            utcOffsetMinutes: 180,
            includeSunrise: false,
        });
        assertEqual(fromCache.name, direct.name);
        assertEqual(fromCache.timeMs, direct.timeMs);
        assertEqual(fromCache.dayOffset, direct.dayOffset);
    });

    test('SalahDbusService diffs StateChanged emissions and suppresses unchanged state', () => {
        const tracker = new ResourceTracker();
        const emitted = [];
        const mockExported = {
            emit_signal(name, variant) {
                emitted.push({name, payload: variant.deepUnpack()[0]});
            },
            unexport() {},
        };

        const sampleState = {
            available: true,
            configured: true,
            nextPrayer: 'asr',
            nextPrayerIn: '01:15',
            prayers: [{id: 'asr', label: 'Asr', time: '15:25', active: true}],
        };

        const service = new SalahDbusService(tracker, {
            getState: () => sampleState,
            onOpenPreferences: () => {},
            exported: mockExported,
            autoExport: false,
        });

        assertEqual(service.emitStateChanged(sampleState), true, 'First emission should broadcast');
        assertEqual(emitted.length, 1);

        // Deeply equal new object must not re-broadcast
        const identicalClone = JSON.parse(JSON.stringify(sampleState));
        assertEqual(service.emitStateChanged(identicalClone), false, 'Identical state must be suppressed');
        assertEqual(emitted.length, 1);

        // Changed countdown or formatted time must broadcast
        const updatedState = {...sampleState, nextPrayerIn: '01:14'};
        assertEqual(service.emitStateChanged(updatedState), true, 'Changed state must broadcast');
        assertEqual(emitted.length, 2);
        assertEqual(emitted[1].name, 'StateChanged');
        assertEqual(JSON.parse(emitted[1].payload).nextPrayerIn, '01:14');

        // After disposal, emissions are suppressed
        tracker.dispose();
        assertEqual(service.emitStateChanged({...sampleState, nextPrayerIn: '01:13'}), false);
        assertEqual(emitted.length, 2);

        const diffCheck = serializeIfChanged(emitted[1].payload, updatedState);
        assertEqual(diffCheck.changed, false);
    });

    test('salahStateService.js observes clock-format, caches settings/schedule, and gates 30s timer', async () => {
        const src = await readTextFile('extensions/salah/services/salahStateService.js');
        assert(src.includes('org.gnome.desktop.interface'), 'Must observe org.gnome.desktop.interface');
        assert(src.includes('clock-format'), 'Must observe clock-format key');
        assert(src.includes('hasConfiguredCoordinates'), 'Must check hasConfiguredCoordinates before scheduling timer');
        assert(src.includes('_syncPeriodicTimer'), 'Must dynamically start/stop periodic timer');
        assert(src.includes('buildScheduleCacheKey'), 'Must cache daily prayer schedule');
        assert(src.includes('_updateCachedSetting'), 'Must cache GSettings values in memory');
        assert(
            src.includes('this._scheduleCache = {key: cacheKey, todayTimes, tomorrowTimes, candidates};'),
            'Must cache tomorrowTimes alongside todayTimes'
        );
        assert(
            src.includes('{...todayTimes, fajr: tomorrowTimes.fajr}'),
            'Must include next-day Fajr in evaluateAndNotify() once today Fajr has passed'
        );
    });

    test('evaluateSalahReminders fires pre-prayer reminder before midnight for post-midnight next-day Fajr without duplicating', () => {
        // High-latitude summer case: today Fajr at 00:05, tomorrow Fajr at 00:05 next day
        const todayFajr = Date.UTC(2026, 5, 20, 0, 5, 0);
        const tomorrowFajr = Date.UTC(2026, 5, 21, 0, 5, 0);
        const todayTimes = {
            fajr: todayFajr,
            sunrise: Date.UTC(2026, 5, 20, 3, 30, 0),
            dhuhr: Date.UTC(2026, 5, 20, 12, 0, 0),
            asr: Date.UTC(2026, 5, 20, 16, 30, 0),
            maghrib: Date.UTC(2026, 5, 20, 21, 30, 0),
            isha: Date.UTC(2026, 5, 20, 22, 30, 0),
        };
        const nowMs = Date.UTC(2026, 5, 20, 23, 50, 0); // 15 minutes before tomorrow's 00:05 Fajr
        const formatTime = ms => formatTimeAtOffset(ms, 0);
        const firedKeys = new Set();

        const notificationPrayerTimes = nowMs > todayTimes.fajr + 60_000
            ? {...todayTimes, fajr: tomorrowFajr}
            : todayTimes;

        const first = evaluateSalahReminders({
            nowMs,
            dateKey: '2026-06-20',
            prayerTimes: notificationPrayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(first.length, 1, 'Must fire pre-prayer reminder for tomorrow post-midnight Fajr');
        assertEqual(first[0].prayer, 'fajr');
        assertEqual(first[0].kind, 'pre');
        assertEqual(first[0].remainingMinutes, 15);
        for (const item of first)
            firedKeys.add(item.key);

        // Next tick 30s later stays deduplicated under the same dateKey
        const second = evaluateSalahReminders({
            nowMs: nowMs + 30_000,
            dateKey: '2026-06-20',
            prayerTimes: notificationPrayerTimes,
            formatTime,
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            firedKeys,
        });
        assertEqual(second.length, 0, 'Must deduplicate next-day Fajr reminder across ticks before midnight');
    });
});

describe('Salah Extension: Coordinate Validation & Preferences Live Preview', () => {
    test('validateCoordinateInput rejects empty, partial mid-typing, non-numeric, and out-of-range values', () => {
        const bounds = {min: -90, max: 90, label: 'Latitude'};
        assertEqual(validateCoordinateInput('', bounds).valid, false);
        assertEqual(validateCoordinateInput('   ', bounds).valid, false);
        assertEqual(validateCoordinateInput('-', bounds).valid, false);
        assertEqual(validateCoordinateInput('41.', bounds).valid, false);
        assertEqual(validateCoordinateInput('41.00.82', bounds).valid, false);
        assertEqual(validateCoordinateInput('abc', bounds).valid, false);
        assertEqual(validateCoordinateInput('90.0001', bounds).valid, false);
        assertEqual(validateCoordinateInput('-90.0001', bounds).valid, false);

        const okPos = validateCoordinateInput(' 41.0082 ', bounds);
        assertEqual(okPos.valid, true);
        assertEqual(okPos.value, 41.0082);

        const okNeg = validateCoordinateInput('-33.8688', bounds);
        assertEqual(okNeg.valid, true);
        assertEqual(okNeg.value, -33.8688);

        const okBoundary = validateCoordinateInput('90', bounds);
        assertEqual(okBoundary.valid, true);
        assertEqual(okBoundary.value, 90);
    });

    test('validateCoordinatePair validates latitude [-90, 90] and longitude [-180, 180] together', () => {
        const valid = validateCoordinatePair('41.0082', '28.9784');
        assertEqual(valid.valid, true);
        assertEqual(valid.latitude, 41.0082);
        assertEqual(valid.longitude, 28.9784);
        assertEqual(valid.latError, '');
        assertEqual(valid.lonError, '');

        const badLon = validateCoordinatePair('41.0082', '185');
        assertEqual(badLon.valid, false);
        assertEqual(badLon.latError, '');
        assert(badLon.lonError.includes('-180') && badLon.lonError.includes('180'));

        const midTyping = validateCoordinatePair('41.', '-');
        assertEqual(midTyping.valid, false);
        assert(midTyping.latError.length > 0);
        assert(midTyping.lonError.length > 0);

        assertEqual(formatCoordinateText(41.0082), '41.0082');
        assertEqual(formatCoordinateText(NaN), '0.0000');
    });

    test('salahSettingsPage.js uses validated EntryRows with Apply button and renders live prayer preview', async () => {
        const prefsSrc = await readTextFile('tools/manager/ui/settings/salahSettingsPage.js');
        assert(prefsSrc.includes('new Adw.EntryRow'), 'Expected Adw.EntryRow for coordinate entry');
        assert(prefsSrc.includes('validateCoordinatePair'), 'Expected validateCoordinatePair in salahSettingsPage.js');
        assert(prefsSrc.includes('commitCoordinates'), 'Expected explicit coordinate commit handler');
        assert(prefsSrc.includes('calculateSalahTimes'), 'Expected live prayer calculation in salahSettingsPage.js');
        assert(prefsSrc.includes('org.gnome.desktop.interface'), 'Expected clock-format observation in salahSettingsPage.js');
    });
});

describe('Salah Extension: Adaptive Refresh Timer & Deduplicated Emissions', () => {
    test('computeNextSalahRefreshSec aligns to countdown minute boundaries, prayer transitions, reminders, and midnight', async () => {
        const {
            computeNextSalahRefreshSec,
            MIN_REFRESH_DELAY_SEC,
            MAX_REFRESH_DELAY_SEC,
        } = await import('../extensions/salah/services/salahStateService.js');

        const baseMs = Date.UTC(2026, 11, 20, 12, 0, 0);

        // 1. Countdown minute boundary: 95s remaining -> 35s until displayed minute changes (2m -> 1m)
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'dhuhr', timeMs: baseMs + 95_000, remainingMs: 95_000},
            prayerTimes: {dhuhr: baseMs + 95_000},
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 12 * 3600_000,
        }), 35);

        // 2. Exact minute multiple: 120s remaining -> 60s
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'dhuhr', timeMs: baseMs + 120_000, remainingMs: 120_000},
            prayerTimes: {dhuhr: baseMs + 120_000},
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 12 * 3600_000,
        }), 60);

        // 3. Sub-minute remaining: 20s until prayer transition -> 20s
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'dhuhr', timeMs: baseMs + 20_000, remainingMs: 20_000},
            prayerTimes: {dhuhr: baseMs + 20_000},
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 12 * 3600_000,
        }), 20);

        // 4. Pre-prayer reminder boundary sooner than minute tick
        // Next prayer in 15m 25s; reminder lead = 15m -> reminder threshold in 25s
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'dhuhr', timeMs: baseMs + 15 * 60_000 + 25_000, remainingMs: 15 * 60_000 + 25_000},
            prayerTimes: {dhuhr: baseMs + 15 * 60_000 + 25_000},
            reminderEnabled: true,
            reminderMinutes: 15,
            notifyAtTime: true,
            msUntilMidnight: 12 * 3600_000,
        }), 25);

        // 5. Midnight rollover sooner than next countdown minute tick
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'fajr', timeMs: baseMs + 5 * 3600_000, remainingMs: 5 * 3600_000},
            prayerTimes: {fajr: baseMs + 5 * 3600_000},
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 18_000,
        }), 18);

        // 6. Clamps within [MIN_REFRESH_DELAY_SEC, MAX_REFRESH_DELAY_SEC]
        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: {name: 'dhuhr', timeMs: baseMs + 200, remainingMs: 200},
            prayerTimes: {dhuhr: baseMs + 200},
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 12 * 3600_000,
        }), MIN_REFRESH_DELAY_SEC);

        assertEqual(computeNextSalahRefreshSec({
            nowMs: baseMs,
            nextPrayer: null,
            prayerTimes: null,
            reminderEnabled: false,
            reminderMinutes: 15,
            notifyAtTime: false,
            msUntilMidnight: 10 * 3600_000,
        }), MAX_REFRESH_DELAY_SEC);
    });

    test('SalahStateService schedules one-shot adaptive timers and suppresses duplicate unchanged emissions', async () => {
        const {SalahStateService} = await import('../extensions/salah/services/salahStateService.js');

        const values = {
            'location-configured': true,
            'latitude': 41.0082,
            'longitude': 28.9784,
            'elevation-meters': 0,
            'calculation-method': 'DIYANET',
            'madhab': 'STANDARD',
            'high-latitude-rule': 'AUTO',
            'rounding-mode': 'NEAREST',
            'hijri-adjustment': 0,
            'reminder-enabled': true,
            'reminder-minutes': 15,
            'notify-at-time': true,
            'sound-enabled': false,
            'location-name': 'Istanbul',
            'offset-fajr': 0,
            'offset-sunrise': 0,
            'offset-dhuhr': 0,
            'offset-asr': 0,
            'offset-maghrib': 0,
            'offset-isha': 0,
        };
        const mockSettings = {
            get_boolean: k => Boolean(values[k]),
            get_double: k => Number(values[k]),
            get_int: k => Number(values[k]),
            get_string: k => String(values[k] ?? ''),
            connect: () => 1,
            disconnect: () => {},
        };

        const scheduledTimers = [];
        let nextTimerId = 1;
        const mockTracker = {
            disposed: false,
            connect: () => 1,
            disconnect: () => {},
            removeSource: () => {},
            addCleanup: () => {},
            timeoutSeconds(sec, cb) {
                const id = nextTimerId++;
                scheduledTimers.push({id, sec, cb});
                return id;
            },
        };

        const GLib = (await import('gi://GLib')).default;
        let currentNowSec = Math.floor(Date.UTC(2026, 11, 20, 14, 0, 5) / 1000);
        const emittedStates = [];
        const mockNotificationService = {
            evaluateAndNotify() {},
            resetDeduplication() {},
        };
        const service = new SalahStateService(
            mockTracker,
            mockSettings,
            mockNotificationService,
            state => emittedStates.push(state),
            {
                getNow: () => GLib.DateTime.new_from_unix_local(currentNowSec),
                interfaceSettings: null,
                systemBus: null,
            }
        );

        // Constructor already performed initial compute, emitted once, and scheduled adaptive timer
        const initial = service.getState();
        assertEqual(initial.configured, true);
        assertEqual(emittedStates.length, 1, 'Initial compute must emit state once');
        assertEqual(scheduledTimers.length, 1, 'Configured service must schedule an adaptive timer');

        // Refreshing again 5 seconds later within the same displayed minute must NOT re-emit
        currentNowSec += 5;
        service.refresh();
        assertEqual(emittedStates.length, 1, 'Unchanged countdown minute must not emit redundant onChange');

        // Invoking the scheduled timer callback returns false (one-shot) and reschedules
        const latestTimer = scheduledTimers[scheduledTimers.length - 1];
        currentNowSec += 65;
        const repeat = latestTimer.cb();
        assertEqual(repeat, false, 'Adaptive timer callback must return false (one-shot)');
        assertEqual(emittedStates.length, 2, 'Advancing past the minute boundary must emit updated state');
        assert(scheduledTimers.length > 2, 'One-shot callback must schedule the next adaptive timer');
    });
});

describe('Salah Extension: Monthly Timetable & Offline ICS/CSV Export', () => {
    const baseCalcConfig = {
        latitude: 51.5074,
        longitude: -0.1278,
        elevationMeters: 0,
        method: 'MWL',
        madhab: 'STANDARD',
        highLatitudeRule: HIGH_LATITUDE_RULE.AUTO,
        rounding: ROUNDING.NEAREST,
        adjustments: {fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0},
    };

    test('buildMonthlyTimetable handles 28, 29 (leap year), 30, and 31-day months accurately', () => {
        const cases = [
            {year: 2025, month: 2, expectedDays: 28, label: 'Feb 2025 (non-leap)'},
            {year: 2024, month: 2, expectedDays: 29, label: 'Feb 2024 (leap)'},
            {year: 2028, month: 2, expectedDays: 29, label: 'Feb 2028 (leap)'},
            {year: 2026, month: 4, expectedDays: 30, label: 'Apr 2026 (30 days)'},
            {year: 2026, month: 12, expectedDays: 31, label: 'Dec 2026 (31 days)'},
        ];

        for (const c of cases) {
            assertEqual(getDaysInMonth(c.year, c.month), c.expectedDays, `getDaysInMonth ${c.label}`);
            const rows = buildMonthlyTimetable({
                year: c.year,
                month: c.month,
                calcConfig: baseCalcConfig,
                clockFormat: '24h',
                getTimezoneOffsetMinutes: () => 0,
            });
            assertEqual(rows.length, c.expectedDays, `row count for ${c.label}`);
            assertEqual(rows[0].day, 1);
            assertEqual(rows[rows.length - 1].day, c.expectedDays);
            const mm = String(c.month).padStart(2, '0');
            assertEqual(rows[0].isoDate, `${c.year}-${mm}-01`);
            assertEqual(rows[rows.length - 1].isoDate, `${c.year}-${mm}-${String(c.expectedDays).padStart(2, '0')}`);

            for (const row of rows) {
                assert(row.gregorianDate.length > 0, 'gregorianDate must be populated');
                assert(row.hijriDate.endsWith('AH'), `hijriDate must end with AH: ${row.hijriDate}`);
                assertOrdered(row.timestamps, `${c.label} day ${row.day}`);
                for (const id of SALAH_NAMES)
                    assert(/^\d{2}:\d{2}$/.test(row.times[id]), `Expected HH:MM for ${id}, got ${row.times[id]}`);
            }
        }
    });

    test('buildMonthlyTimetable supports high-latitude, polar configs, 12h clock format, and Hijri adjustment', () => {
        const polarRows = buildMonthlyTimetable({
            year: 2026,
            month: 6,
            calcConfig: {
                ...baseCalcConfig,
                latitude: 69.6492,
                longitude: 18.9553,
                highLatitudeRule: HIGH_LATITUDE_RULE.SEVENTH_OF_THE_NIGHT,
            },
            clockFormat: '12h',
            hijriAdjustment: 1,
            getTimezoneOffsetMinutes: () => 120,
        });

        assertEqual(polarRows.length, 30, 'June 2026 must have 30 rows');
        for (const row of polarRows) {
            assertOrdered(row.timestamps, `polar June day ${row.day}`);
            assertEqual(row.meta.polarFallbackApplied, true, 'Polar fallback should apply in Tromso June');
            for (const id of SALAH_NAMES)
                assert(/^\d{1,2}:\d{2} (AM|PM)$/.test(row.times[id]), `Expected 12h format, got ${row.times[id]}`);
        }

        const baseHijri = gregorianToHijri(2026, 6, 1, 0);
        const shiftedHijri = gregorianToHijri(2026, 6, 1, 1);
        assertEqual(polarRows[0].hijriDate, shiftedHijri.formatted);
        assert(polarRows[0].hijriDate !== baseHijri.formatted, 'Hijri adjustment must shift formatted Hijri date');
    });

    test('buildMonthlyTimetable applies per-day DST timezone offsets without shifting UTC instants', () => {
        // Simulate Europe/London spring-forward on 2026-03-29: UTC+0 before day 29, UTC+60 on/after day 29
        const rows = buildMonthlyTimetable({
            year: 2026,
            month: 3,
            calcConfig: {
                ...baseCalcConfig,
                latitude: 51.5074,
                longitude: -0.1278,
            },
            clockFormat: '24h',
            getTimezoneOffsetMinutes: (_y, _m, day) => (day < 29 ? 0 : 60),
        });

        assertEqual(rows.length, 31);
        const day28 = rows[27];
        const day29 = rows[28];
        assertEqual(day28.utcOffsetMinutes, 0);
        assertEqual(day29.utcOffsetMinutes, 60);

        const toMinutes = hhmm => {
            const [h, m] = hhmm.split(':').map(Number);
            return h * 60 + m;
        };
        // Dhuhr local display jumps by ~+60 min on DST spring-forward while UTC instant changes by < 2 min/day
        const localDiffMin = toMinutes(day29.times.dhuhr) - toMinutes(day28.times.dhuhr);
        assert(
            localDiffMin >= 55 && localDiffMin <= 65,
            `Expected ~+60m local Dhuhr shift across DST transition, got ${localDiffMin}m (${day28.times.dhuhr} -> ${day29.times.dhuhr})`
        );
        const utcDiffMin = (day29.timestamps.dhuhr - day28.timestamps.dhuhr - 86_400_000) / 60_000;
        assert(
            Math.abs(utcDiffMin) < 2,
            `Expected continuous UTC Dhuhr across DST transition, got ${utcDiffMin}m drift`
        );
    });

    test('serializeTimetableCsv escapes RFC 4180 characters and neutralizes spreadsheet formula injection', () => {
        const rows = buildMonthlyTimetable({
            year: 2026,
            month: 1,
            calcConfig: baseCalcConfig,
            clockFormat: '24h',
            getTimezoneOffsetMinutes: () => 0,
        });

        const csv = serializeTimetableCsv(rows);
        assert(csv.endsWith('\r\n'), 'CSV must end with CRLF');
        const lines = csv.slice(0, -2).split('\r\n');
        assertEqual(lines[0], TIMETABLE_COLUMNS.join(','), 'CSV header must match columns');
        assertEqual(lines.length, 32, 'January CSV must have 1 header + 31 data rows');

        // Normal dates and times must remain clean without formula prefixes
        const firstCols = lines[1].split(',');
        assertEqual(firstCols[0], '2026-01-01');
        assert(/^\d{2}:\d{2}$/.test(firstCols[2]), `Normal Fajr time must stay clean: ${firstCols[2]}`);

        // Formula-injection triggers must be neutralized
        assertEqual(neutralizeCsvFormula('=CMD()'), "'=CMD()");
        assertEqual(neutralizeCsvFormula('+1+2'), "'+1+2");
        assertEqual(neutralizeCsvFormula('-2+3'), "'-2+3");
        assertEqual(neutralizeCsvFormula('@SUM(A1:A2)'), "'@SUM(A1:A2)");
        assertEqual(neutralizeCsvFormula('\t=1'), "'\t=1");
        assertEqual(neutralizeCsvFormula('\r=1'), "'\r=1");

        // RFC 4180 quoting for commas, double-quotes, and newlines
        assertEqual(escapeCsvCell('Sun, 20 Dec 2026'), '"Sun, 20 Dec 2026"');
        assertEqual(escapeCsvCell('Say "Hello"'), '"Say ""Hello"""');
        assertEqual(escapeCsvCell('=1,2'), '"\'=1,2"');
        assertEqual(escapeCsvCell('line1\nline2'), '"line1\nline2"');

        // Custom malicious row in serializeTimetableCsv
        const maliciousCsv = serializeTimetableCsv([{
            isoDate: '=HYPERLINK("https://example.invalid")',
            hijriDate: '10, "Rajab" 1448 AH',
            times: {
                fajr: '+05:00',
                sunrise: '06:30',
                dhuhr: '-12:00',
                asr: '@15:00',
                maghrib: '\t17:30',
                isha: '19:00',
            },
        }]);
        const maliciousDataLine = maliciousCsv.split('\r\n')[1];
        assert(maliciousDataLine.startsWith('"\'=HYPERLINK(""https://example.invalid"")"'), `Unexpected escaped formula: ${maliciousDataLine}`);
        assert(maliciousDataLine.includes('"\''), 'Formula cells must be neutralized');
        assert(maliciousDataLine.includes("'+05:00"), 'Leading + must be neutralized');
        assert(maliciousDataLine.includes("'-12:00"), 'Leading - must be neutralized');
        assert(maliciousDataLine.includes("'@15:00"), 'Leading @ must be neutralized');
    });

    test('serializeTimetableIcs produces RFC 5545 VCALENDAR with deterministic UIDs, UTC timestamps, escaping, folding, and CRLF', () => {
        const rows = buildMonthlyTimetable({
            year: 2024,
            month: 2,
            calcConfig: baseCalcConfig,
            clockFormat: '24h',
            getTimezoneOffsetMinutes: () => 0,
        });

        const ics = serializeTimetableIcs(rows, {
            timeZone: 'Europe/London',
            prodId: '-//Nomon//Nomon Salah Test//EN',
            dtStamp: '20260101T000000Z',
        });

        // Strictly CRLF line endings (no bare LF)
        assert(!/(?<!\r)\n/.test(ics), 'ICS must use CRLF (\\r\\n) line endings only');
        assert(ics.startsWith('BEGIN:VCALENDAR\r\n'), 'ICS must start with BEGIN:VCALENDAR');
        assert(ics.endsWith('END:VCALENDAR\r\n'), 'ICS must end with END:VCALENDAR\\r\\n');
        assert(ics.includes('VERSION:2.0\r\n'), 'ICS must include VERSION:2.0');
        assert(ics.includes('PRODID:-//Nomon//Nomon Salah Test//EN\r\n'), 'ICS must include PRODID');
        assert(ics.includes('X-WR-TIMEZONE:Europe/London\r\n'), 'ICS must include X-WR-TIMEZONE when provided');

        const eventCount = (ics.match(/BEGIN:VEVENT\r\n/g) || []).length;
        const endEventCount = (ics.match(/END:VEVENT\r\n/g) || []).length;
        assertEqual(eventCount, 29 * 6, 'Leap-year Feb 2024 must emit 29 * 6 = 174 VEVENT blocks');
        assertEqual(endEventCount, eventCount, 'Every BEGIN:VEVENT must have a matching END:VEVENT');

        // Deterministic UIDs, DTSTAMP, DTSTART, DTEND
        assert(ics.includes('UID:nomon-salah-2024-02-01-fajr@nomon.local\r\n'), 'Deterministic UID for Feb 1 Fajr');
        assert(ics.includes('UID:nomon-salah-2024-02-29-isha@nomon.local\r\n'), 'Deterministic UID for Feb 29 Isha');
        assert(ics.includes('DTSTAMP:20260101T000000Z\r\n'), 'ICS must include provided DTSTAMP');
        assert(/DTSTART:\d{8}T\d{6}Z\r\n/.test(ics), 'ICS must include UTC DTSTART');
        assert(/DTEND:\d{8}T\d{6}Z\r\n/.test(ics), 'ICS must include UTC DTEND');

        // Re-running with same inputs yields byte-for-byte identical output
        const icsRepeat = serializeTimetableIcs(rows, {
            timeZone: 'Europe/London',
            prodId: '-//Nomon//Nomon Salah Test//EN',
            dtStamp: '20260101T000000Z',
        });
        assertEqual(icsRepeat, ics, 'ICS output with fixed dtStamp must be deterministic');

        // RFC 5545 text escaping & line folding
        assertEqual(escapeIcsText('a\\b;c,d\ne'), 'a\\\\b\\;c\\,d\\ne');
        const longLine = `DESCRIPTION:${'A'.repeat(120)}`;
        const folded = foldIcsLine(longLine);
        assert(folded.includes('\r\n '), 'Long ICS line must be folded with CRLF + space');
        for (const seg of folded.split('\r\n'))
            assert(seg.length <= 75, `Folded ICS line exceeded 75 octets: ${seg.length}`);
    });

    test('salahSettingsPage.js wires Monthly Timetable dialog and async Gtk.FileDialog ICS/CSV export', async () => {
        const src = await readTextFile('tools/manager/ui/settings/salahSettingsPage.js');
        assert(src.includes('buildMonthlyTimetable'), 'Expected buildMonthlyTimetable in salahSettingsPage.js');
        assert(src.includes('serializeTimetableCsv'), 'Expected serializeTimetableCsv in salahSettingsPage.js');
        assert(src.includes('serializeTimetableIcs'), 'Expected serializeTimetableIcs in salahSettingsPage.js');
        assert(src.includes('Monthly Timetable'), 'Expected Monthly Timetable row in salahSettingsPage.js');
        assert(src.includes('new Adw.Dialog'), 'Expected Adw.Dialog for monthly timetable preview');
        assert(src.includes('new Gtk.FileDialog'), 'Expected Gtk.FileDialog for offline export');
        assert(src.includes('replace_contents_bytes_async'), 'Expected async file writing via replace_contents_bytes_async');
        assert(!src.includes('replace_contents('), 'Must not use synchronous replace_contents');
    });
});

describe('Salah Extension: Offline Global City Presets & Consistent Onboarding', () => {
    const ORIGINAL_50_CITY_IDS = [
        'addis-ababa', 'cairo', 'cape-town', 'casablanca', 'dakar', 'johannesburg', 'lagos', 'nairobi',
        'amman', 'dhaka', 'dubai', 'jakarta', 'karachi', 'kuala-lumpur', 'makkah', 'new-delhi', 'seoul', 'singapore', 'tashkent', 'tokyo',
        'amsterdam', 'athens', 'berlin', 'london', 'madrid', 'paris', 'rome', 'sarajevo', 'stockholm', 'vienna',
        'chicago', 'los-angeles', 'mexico-city', 'montreal', 'new-york', 'panama-city', 'san-jose', 'toronto',
        'bogota', 'buenos-aires', 'caracas', 'lima', 'santiago', 'sao-paulo',
        'auckland', 'melbourne', 'perth', 'suva', 'sydney', 'wellington',
    ];

    test('SALAH_CITY_PRESETS is a balanced, globally neutral, immutable catalog across all 6 continents', () => {
        assert(Array.isArray(SALAH_CITY_PRESETS), 'SALAH_CITY_PRESETS must be an array');
        assert(
            SALAH_CITY_PRESETS.length >= 130 && SALAH_CITY_PRESETS.length <= 150,
            `Expected 130-150 global cities, got ${SALAH_CITY_PRESETS.length}`
        );
        assert(Object.isFrozen(SALAH_CITY_PRESETS), 'SALAH_CITY_PRESETS must be frozen');

        const ids = new Set();
        const continents = new Map();
        const countries = new Map();
        const slugRe = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
        const asciiRe = /^[\x20-\x7E]+$/;

        for (let i = 0; i < SALAH_CITY_PRESETS.length; i++) {
            const city = SALAH_CITY_PRESETS[i];
            assert(Object.isFrozen(city), `City preset ${city.id} must be frozen`);
            assert(typeof city.id === 'string' && slugRe.test(city.id), `City id must be kebab-case slug: ${city.id}`);
            assert(!ids.has(city.id), `Duplicate city id: ${city.id}`);
            ids.add(city.id);

            assert(typeof city.name === 'string' && city.name.length > 0 && asciiRe.test(city.name), `City ${city.id} needs ASCII-friendly name`);
            assert(typeof city.country === 'string' && city.country.length > 0 && asciiRe.test(city.country), `City ${city.id} needs ASCII-friendly country`);
            assert(typeof city.continent === 'string' && city.continent.length > 0, `City ${city.id} needs continent`);
            assert(
                hasValidNonZeroCoordinates(city.latitude, city.longitude),
                `City ${city.id} has invalid coordinates (${city.latitude}, ${city.longitude})`
            );
            assert(
                Math.abs(Math.round(city.latitude * 10000) / 10000 - city.latitude) < 1e-12 &&
                Math.abs(Math.round(city.longitude * 10000) / 10000 - city.longitude) < 1e-12,
                `City ${city.id} coordinates must have at most 4 decimal places (${city.latitude}, ${city.longitude})`
            );
            assert(
                typeof city.elevationMeters === 'number' &&
                Number.isInteger(city.elevationMeters) &&
                city.elevationMeters >= 0 &&
                city.elevationMeters <= 9000,
                `City ${city.id} has invalid elevation: ${city.elevationMeters}`
            );

            if (i > 0) {
                const prev = SALAH_CITY_PRESETS[i - 1];
                assert(
                    prev.name.localeCompare(city.name, 'en') <= 0,
                    `SALAH_CITY_PRESETS must be sorted alphabetically by name: ${prev.name} > ${city.name}`
                );
            }

            continents.set(city.continent, (continents.get(city.continent) ?? 0) + 1);
            countries.set(city.country, (countries.get(city.country) ?? 0) + 1);
        }

        // Preserve all 50 original stable city IDs for backward compatibility
        for (const originalId of ORIGINAL_50_CITY_IDS) {
            assert(ids.has(originalId), `Original city preset ID missing: ${originalId}`);
        }

        const expectedContinentRanges = {
            'Africa': [22, 26],
            'Asia': [30, 36],
            'Europe': [24, 30],
            'North America': [20, 24],
            'South America': [16, 20],
            'Oceania': [12, 16],
        };
        assertEqual(continents.size, 6, 'Catalog must cover exactly 6 continents');
        for (const [continent, [minCount, maxCount]] of Object.entries(expectedContinentRanges)) {
            const count = continents.get(continent) ?? 0;
            assert(
                count >= minCount && count <= maxCount,
                `Expected ${minCount}-${maxCount} cities in ${continent}, got ${count}`
            );
        }

        for (const [country, count] of countries.entries()) {
            assert(
                count <= 5,
                `Global catalog must stay balanced without single-country bias (${country} has ${count})`
            );
        }

        // Major countries including Turkey are treated neutrally with balanced representation
        assert(ids.has('istanbul'), 'Expected Istanbul, Turkey in global catalog');
        assert(ids.has('ankara'), 'Expected Ankara, Turkey in global catalog');
        const turkeyCount = countries.get('Turkey') ?? 0;
        assert(
            turkeyCount >= 1 && turkeyCount <= 2,
            `Expected Turkey to have balanced representation (1-2 cities), got ${turkeyCount}`
        );
    });

    test('every city preset has unique coordinates and round-trips through findCityPresetByCoordinates', () => {
        for (let i = 0; i < SALAH_CITY_PRESETS.length; i++) {
            const a = SALAH_CITY_PRESETS[i];
            assertEqual(getCityPresetById(a.id), a, `getCityPresetById(${a.id}) must return exact preset`);

            const matched = findCityPresetByCoordinates(a.latitude, a.longitude);
            assertEqual(
                matched?.id,
                a.id,
                `findCityPresetByCoordinates(${a.latitude}, ${a.longitude}) must round-trip to ${a.id}, got ${matched?.id}`
            );

            for (let j = i + 1; j < SALAH_CITY_PRESETS.length; j++) {
                const b = SALAH_CITY_PRESETS[j];
                const dLat = Math.abs(a.latitude - b.latitude);
                const dLon = Math.abs(a.longitude - b.longitude);
                assert(
                    dLat > COORDINATE_MATCH_TOLERANCE || dLon > COORDINATE_MATCH_TOLERANCE,
                    `Cities ${a.id} and ${b.id} collide within COORDINATE_MATCH_TOLERANCE (${dLat}, ${dLon})`
                );
            }
        }
    });

    test('calculateSalahTimes produces finite, ordered prayer times for every city preset across seasons', () => {
        const representativeDates = [
            {label: '2026-03-20 (equinox)', year: 2026, month: 3, day: 20},
            {label: '2026-06-21 (June solstice)', year: 2026, month: 6, day: 21},
            {label: '2026-12-21 (Dec solstice)', year: 2026, month: 12, day: 21},
        ];

        for (const city of SALAH_CITY_PRESETS) {
            for (const d of representativeDates) {
                const times = calculateSalahTimes({
                    year: d.year,
                    month: d.month,
                    day: d.day,
                    latitude: city.latitude,
                    longitude: city.longitude,
                    elevationMeters: city.elevationMeters,
                    method: 'MWL',
                    highLatitudeRule: HIGH_LATITUDE_RULE.AUTO,
                });
                assertOrdered(times, `${city.id} ${d.label}`);
            }
        }

        // Verify polar-circle preset triggers safe polar fallback at solstices
        const tromso = getCityPresetById('tromso');
        assert(tromso !== null, 'Expected tromso polar preset');
        const tromsoSummer = calculateSalahTimes({
            year: 2026, month: 6, day: 21,
            latitude: tromso.latitude,
            longitude: tromso.longitude,
            elevationMeters: tromso.elevationMeters,
            method: 'MWL',
        });
        assertEqual(tromsoSummer.meta.polarFallbackApplied, true, 'Tromso summer solstice must apply polar fallback');
    });

    test('city preset lookup, formatting, selector options, and offline search work accurately across expanded catalog', () => {
        const london = getCityPresetById('london');
        assert(london !== null, 'Expected london preset');
        assertEqual(formatCityPresetLabel(london), 'London, United Kingdom');
        assertEqual(formatCityPresetLabel(null), CUSTOM_CITY_LABEL);
        assertEqual(getCityPresetById('nonexistent-city'), null);
        assertEqual(getCityPresetById(''), null);

        const options = buildCitySelectorOptions();
        assertEqual(options.length, SALAH_CITY_PRESETS.length + 1);
        assertEqual(options[0].id, CUSTOM_CITY_ID);
        assertEqual(options[0].label, CUSTOM_CITY_LABEL);
        assertEqual(options[0].city, null);

        // Exact and near-tolerance coordinate matching
        assertEqual(findCityPresetByCoordinates(london.latitude, london.longitude)?.id, 'london');
        assertEqual(findCityPresetByCoordinates(london.latitude + 0.004, london.longitude - 0.004)?.id, 'london');
        assertEqual(findCityPresetByCoordinates(london.latitude + 0.5, london.longitude), null);

        // Origin (0, 0) and invalid values must never match a preset
        assertEqual(findCityPresetByCoordinates(0, 0), null);
        assertEqual(findCityPresetByCoordinates(NaN, 0), null);
        assertEqual(findCityPresetByCoordinates(51.5, Infinity), null);

        // Single-token city queries
        assert(searchCityPresets('tokyo').some(c => c.id === 'tokyo'), 'Search by city name (tokyo)');
        assert(searchCityPresets('istanbul').some(c => c.id === 'istanbul'), 'Search by city name (istanbul)');
        assert(searchCityPresets('ankara').some(c => c.id === 'ankara'), 'Search by city name (ankara)');
        assert(searchCityPresets('reykjavik').some(c => c.id === 'reykjavik'), 'Search by city name (reykjavik)');
        assert(searchCityPresets('ushuaia').some(c => c.id === 'ushuaia'), 'Search by city name (ushuaia)');

        // Multi-token queries across city, country, and continent
        assert(searchCityPresets('la paz').some(c => c.id === 'la-paz'), 'Multi-token city query (la paz)');
        assert(searchCityPresets('ho chi minh').some(c => c.id === 'ho-chi-minh-city'), 'Multi-token city query (ho chi minh)');
        assert(searchCityPresets('port of spain').some(c => c.id === 'port-of-spain'), 'Multi-token city query (port of spain)');
        assert(searchCityPresets('tromso norway').some(c => c.id === 'tromso'), 'Multi-token city + country query');
        assert(searchCityPresets('rio brazil').some(c => c.id === 'rio-de-janeiro'), 'Multi-token partial city + country query');
        assert(searchCityPresets('cairo africa').some(c => c.id === 'cairo'), 'Multi-token city + continent query');

        // Country queries
        assert(searchCityPresets('brazil').length >= 3, 'Search by country (brazil)');
        assertEqual(searchCityPresets('turkey').length, 2, 'Search by country (turkey) returns balanced 2 cities');
        assert(searchCityPresets('turkey').some(c => c.id === 'istanbul'), 'Search by country (turkey) includes istanbul');
        assert(searchCityPresets('turkey').some(c => c.id === 'ankara'), 'Search by country (turkey) includes ankara');
        assert(searchCityPresets('saudi arabia').some(c => c.id === 'madinah'), 'Search by country (saudi arabia)');
        assert(searchCityPresets('new zealand').some(c => c.id === 'christchurch'), 'Search by country (new zealand)');

        // Continent queries
        assert(searchCityPresets('africa').length >= 22, 'Search by continent (africa)');
        assert(searchCityPresets('asia').length >= 30, 'Search by continent (asia)');
        assert(searchCityPresets('europe').length >= 24, 'Search by continent (europe)');
        assert(searchCityPresets('north america').length >= 20, 'Search by continent (north america)');
        assert(searchCityPresets('south america').length >= 16, 'Search by continent (south america)');
        assert(searchCityPresets('oceania').length >= 12, 'Search by continent (oceania)');

        // Empty and non-matching queries
        assertEqual(searchCityPresets('   ').length, SALAH_CITY_PRESETS.length, 'Empty query returns all presets');
        assertEqual(searchCityPresets('zzzz-no-such-city').length, 0, 'Unmatched query returns empty list');
    });

    test('evaluateEnableToggleState prevents enabling calculation at (0, 0) or invalid coordinates', () => {
        assertEqual(hasValidNonZeroCoordinates(0, 0), false);
        assertEqual(hasValidNonZeroCoordinates(91, 0), false);
        assertEqual(hasValidNonZeroCoordinates(0, -181), false);
        assertEqual(hasValidNonZeroCoordinates(NaN, 10), false);
        assertEqual(hasValidNonZeroCoordinates(51.5074, -0.1278), true);

        const unconfiguredOrigin = evaluateEnableToggleState(false, 0, 0);
        assertEqual(unconfiguredOrigin.canEnable, false);
        assertEqual(unconfiguredOrigin.active, false);
        assertEqual(unconfiguredOrigin.sensitive, false);
        assert(unconfiguredOrigin.subtitle.toLowerCase().includes('city'), 'Guidance subtitle should mention city');
        assert(unconfiguredOrigin.subtitle.toLowerCase().includes('coordinates'), 'Guidance subtitle should mention coordinates');

        // Even if GSettings had location-configured=true with (0, 0), toggle remains disabled and off
        const staleOrigin = evaluateEnableToggleState(true, 0, 0);
        assertEqual(staleOrigin.canEnable, false);
        assertEqual(staleOrigin.active, false);
        assertEqual(staleOrigin.sensitive, false);

        const invalidCoords = evaluateEnableToggleState(true, 95, 10);
        assertEqual(invalidCoords.canEnable, false);
        assertEqual(invalidCoords.active, false);
        assertEqual(invalidCoords.sensitive, false);

        const validOff = evaluateEnableToggleState(false, 51.5074, -0.1278);
        assertEqual(validOff.canEnable, true);
        assertEqual(validOff.active, false);
        assertEqual(validOff.sensitive, true);

        const validOn = evaluateEnableToggleState(true, 51.5074, -0.1278);
        assertEqual(validOn.canEnable, true);
        assertEqual(validOn.active, true);
        assertEqual(validOn.sensitive, true);
    });

    test('salahCityPresets modules remain pure JS and salahSettingsPage.js wires searchable picker, guarded toggle, and plain-language UI', async () => {
        const [sharedPresetsSrc, extPresetsSrc, settingsSrc] = await Promise.all([
            readTextFile('shared/salah/salahCityPresets.js'),
            readTextFile('extensions/salah/logic/salahCityPresets.js'),
            readTextFile('tools/manager/ui/settings/salahSettingsPage.js'),
        ]);

        assert(!sharedPresetsSrc.includes('gi://'), 'shared/salah/salahCityPresets.js must not import GI');
        assert(!extPresetsSrc.includes('gi://'), 'extensions/salah/logic/salahCityPresets.js must not import GI');
        assert(settingsSrc.includes('buildCitySelectorOptions'), 'salahSettingsPage.js must use buildCitySelectorOptions');
        assert(settingsSrc.includes('findCityPresetByCoordinates'), 'salahSettingsPage.js must pre-select matching city preset');
        assert(settingsSrc.includes('enable_search: true'), 'City picker Adw.ComboRow must be searchable');
        assert(settingsSrc.includes('Gtk.StringObject.$gtype'), 'Gtk.PropertyExpression.new must pass Gtk.StringObject.$gtype GType');
        assert(settingsSrc.includes('evaluateEnableToggleState'), 'salahSettingsPage.js must guard Enable toggle with evaluateEnableToggleState');
        assert(
            !settingsSrc.includes("bindSwitchRow(tracker, enabledRow, settings, 'location-configured')"),
            'salahSettingsPage.js must not bind enabledRow directly without coordinate guard'
        );
        assert(settingsSrc.includes('new Adw.ExpanderRow'), 'salahSettingsPage.js must move technical details into a collapsible Adw.ExpanderRow');
        assert(!settingsSrc.includes('solar ephemeris math'), 'Primary notice must avoid raw ephemeris jargon');
        assert(!settingsSrc.includes('Auto (1/7 above 48 deg, else Midnight)'), 'Primary high-latitude option must use plain language');
    });

    test('salahSettingsPage.js GTK4/Adw searchable city selector loads all presets, filters cleanly, and updates settings', async () => {
        const [
            {default: Adw},
            {default: Gdk},
            {default: Gtk},
            {buildSalahSettingsPage},
        ] = await Promise.all([
            import('gi://Adw?version=1'),
            import('gi://Gdk?version=4.0'),
            import('gi://Gtk?version=4.0'),
            import('../tools/manager/ui/settings/salahSettingsPage.js'),
        ]);

        if (!Gtk.init_check() || !Gdk.Display.get_default())
            return;
        if (typeof Adw.init === 'function')
            Adw.init();

        const store = new Map(Object.entries({
            'location-configured': false,
            'latitude': 0,
            'longitude': 0,
            'elevation-meters': 0,
            'calculation-method': 'MWL',
            'madhab': 'STANDARD',
            'high-latitude-rule': 'AUTO',
            'rounding-mode': 'NEAREST',
            'hijri-adjustment': 0,
            'reminder-enabled': true,
            'reminder-minutes': 15,
            'notify-at-time': true,
            'sound-enabled': false,
            'silent-mode-enabled': false,
            'silent-mode-duration': 20,
            'offset-fajr': 0,
            'offset-sunrise': 0,
            'offset-dhuhr': 0,
            'offset-asr': 0,
            'offset-maghrib': 0,
            'offset-isha': 0,
        }));
        const listeners = new Map();
        let nextListenerId = 1;
        const emitKey = key => {
            for (const entry of listeners.values()) {
                if (entry.signal === `changed::${key}`)
                    entry.cb();
            }
        };
        const mockSettings = {
            settings_schema: {has_key: () => true},
            get_boolean: k => Boolean(store.get(k) ?? false),
            set_boolean: (k, v) => {
                store.set(k, Boolean(v));
                emitKey(k);
            },
            get_int: k => Number(store.get(k) ?? 0),
            set_int: (k, v) => {
                store.set(k, Math.round(Number(v)));
                emitKey(k);
            },
            get_double: k => Number(store.get(k) ?? 0),
            set_double: (k, v) => {
                store.set(k, Number(v));
                emitKey(k);
            },
            get_string: k => String(store.get(k) ?? ''),
            set_string: (k, v) => {
                store.set(k, String(v));
                emitKey(k);
            },
            connect: (signal, cb) => {
                const id = nextListenerId++;
                listeners.set(id, {signal, cb});
                return id;
            },
            disconnect: id => listeners.delete(id),
        };

        const tracker = new ResourceTracker();
        try {
            const {widget: page} = buildSalahSettingsPage({
                extension: {uuid: 'salah@nomon.local', name: 'Nomon Salah'},
                settings: mockSettings,
                tracker,
            });
            assert(page instanceof Adw.PreferencesPage, 'buildSalahSettingsPage must return an Adw.PreferencesPage');

            // Walk widget tree to locate City ComboRow and custom coordinate rows
            let cityRow = null;
            let latRow = null;
            let lonRow = null;
            const queue = [page];
            while (queue.length > 0) {
                const w = queue.shift();
                if (!w)
                    continue;
                if (w instanceof Adw.ComboRow && w.title === 'City')
                    cityRow = w;
                if (w instanceof Adw.EntryRow && typeof w.title === 'string' && w.title.startsWith('Latitude'))
                    latRow = w;
                if (w instanceof Adw.EntryRow && typeof w.title === 'string' && w.title.startsWith('Longitude'))
                    lonRow = w;
                let child = typeof w.get_first_child === 'function' ? w.get_first_child() : null;
                while (child) {
                    queue.push(child);
                    child = typeof child.get_next_sibling === 'function' ? child.get_next_sibling() : null;
                }
            }

            assert(cityRow !== null, 'Expected searchable City Adw.ComboRow in salahSettingsPage');
            assert(latRow !== null && lonRow !== null, 'Expected Latitude and Longitude Adw.EntryRows');
            assertEqual(cityRow.enable_search, true, 'City ComboRow must have enable_search=true');

            const model = cityRow.get_model();
            assert(model !== null, 'City ComboRow must have a model');
            assertEqual(
                model.get_n_items(),
                SALAH_CITY_PRESETS.length + 1,
                'City model must contain Custom Coordinates plus all built-in presets'
            );
            assertEqual(model.get_string(0), CUSTOM_CITY_LABEL, 'Index 0 must be Custom Coordinates');
            assertEqual(cityRow.get_selected(), 0, 'Unconfigured (0,0) must initially select Custom Coordinates');
            assertEqual(latRow.visible, true, 'Custom latitude row must be visible for Custom Coordinates');
            assertEqual(lonRow.visible, true, 'Custom longitude row must be visible for Custom Coordinates');

            // Verify GTK4 Gtk.StringFilter + ComboRow expression searches the expanded model cleanly
            const filter = new Gtk.StringFilter({
                expression: cityRow.get_expression(),
                ignore_case: true,
                match_mode: Gtk.StringFilterMatchMode.SUBSTRING,
            });
            const filteredModel = new Gtk.FilterListModel({model, filter});

            filter.set_search('Reykjavik');
            assertEqual(filteredModel.get_n_items(), 1, 'Filtering for Reykjavik must match 1 preset');
            assertEqual(filteredModel.get_item(0).get_string(), 'Reykjavik, Iceland');

            filter.set_search('La Paz');
            assertEqual(filteredModel.get_n_items(), 1, 'Filtering for La Paz must match 1 preset');
            assertEqual(filteredModel.get_item(0).get_string(), 'La Paz, Bolivia');

            filter.set_search('Istanbul');
            assertEqual(filteredModel.get_n_items(), 1, 'Filtering for Istanbul must match 1 preset');
            assertEqual(filteredModel.get_item(0).get_string(), 'Istanbul, Turkey');

            filter.set_search('Australia');
            assertEqual(filteredModel.get_n_items(), 5, 'Filtering for Australia must match 5 presets');

            // Select a newly added high-altitude city (La Paz) and verify settings update
            const options = buildCitySelectorOptions();
            const laPazIndex = options.findIndex(opt => opt.id === 'la-paz');
            assert(laPazIndex > 0, 'Expected la-paz in city selector options');
            cityRow.set_selected(laPazIndex);

            assertEqual(store.get('latitude'), -16.4897, 'Selecting La Paz must update latitude');
            assertEqual(store.get('longitude'), -68.1193, 'Selecting La Paz must update longitude');
            assertEqual(store.get('elevation-meters'), 3640, 'Selecting La Paz must update elevation-meters');
            assertEqual(store.get('location-configured'), true, 'Selecting La Paz must enable location-configured');
            assertEqual(latRow.visible, false, 'Selecting a built-in city must hide custom latitude row');
            assertEqual(lonRow.visible, false, 'Selecting a built-in city must hide custom longitude row');

            // Select a newly added polar city (Tromso) and verify settings update
            const tromsoIndex = options.findIndex(opt => opt.id === 'tromso');
            assert(tromsoIndex > 0, 'Expected tromso in city selector options');
            cityRow.set_selected(tromsoIndex);

            assertEqual(store.get('latitude'), 69.6492, 'Selecting Tromso must update latitude');
            assertEqual(store.get('longitude'), 18.9553, 'Selecting Tromso must update longitude');
            assertEqual(store.get('elevation-meters'), 6, 'Selecting Tromso must update elevation-meters');

            // Switch back to Custom Coordinates and confirm custom inputs reappear
            cityRow.set_selected(0);
            assertEqual(latRow.visible, true, 'Switching back to Custom Coordinates must show latitude row');
            assertEqual(lonRow.visible, true, 'Switching back to Custom Coordinates must show longitude row');
        } finally {
            tracker.dispose();
        }
    });
});

describe('Salah Extension: Runtime Timezone Offset & System D-Bus Sleep/Timezone Sync', () => {
    function createLondonMockSettings() {
        const values = {
            'location-configured': true,
            'latitude': 51.5074,
            'longitude': -0.1278,
            'elevation-meters': 11,
            'calculation-method': 'MWL',
            'madhab': 'STANDARD',
            'high-latitude-rule': 'AUTO',
            'rounding-mode': 'NEAREST',
            'hijri-adjustment': 0,
            'reminder-enabled': true,
            'reminder-minutes': 15,
            'notify-at-time': true,
            'sound-enabled': false,
            'offset-fajr': 0,
            'offset-sunrise': 0,
            'offset-dhuhr': 0,
            'offset-asr': 0,
            'offset-maghrib': 0,
            'offset-isha': 0,
        };
        return {
            get_boolean: k => Boolean(values[k]),
            get_double: k => Number(values[k]),
            get_int: k => Number(values[k]),
            get_string: k => String(values[k] ?? ''),
            connect: () => 1,
            disconnect: () => {},
        };
    }

    function createMockSystemBus() {
        let nextSubId = 100;
        const subscriptions = new Map();
        const unsubscribedIds = [];
        return {
            subscriptions,
            unsubscribedIds,
            signal_subscribe(sender, iface, member, path, arg0, flags, callback) {
                const id = nextSubId++;
                subscriptions.set(id, {id, sender, iface, member, path, arg0, flags, callback});
                return id;
            },
            signal_unsubscribe(id) {
                unsubscribedIds.push(id);
                subscriptions.delete(id);
            },
            findSubscription(member) {
                for (const sub of subscriptions.values()) {
                    if (sub.member === member)
                        return sub;
                }
                return null;
            },
        };
    }

    test('getLocalUtcOffsetMinutes handles invalid timestamps safely and returns finite offset for valid epochMs', async () => {
        const {getLocalUtcOffsetMinutes} = await import('../extensions/salah/services/salahStateService.js');
        assertEqual(getLocalUtcOffsetMinutes(null), null);
        assertEqual(getLocalUtcOffsetMinutes(undefined), null);
        assertEqual(getLocalUtcOffsetMinutes(Number.NaN), null);
        assertEqual(getLocalUtcOffsetMinutes(Infinity), null);
        assertEqual(getLocalUtcOffsetMinutes(-Infinity), null);

        const sampleOffset = getLocalUtcOffsetMinutes(Date.UTC(2026, 5, 1, 12, 0, 0));
        assert(
            typeof sampleOffset === 'number' &&
            Number.isInteger(sampleOffset) &&
            sampleOffset >= -720 &&
            sampleOffset <= 840,
            `Expected valid integer UTC offset in minutes, got ${sampleOffset}`
        );
    });

    test('SalahStateService reflects runtime timezone offset changes and per-timestamp DST transitions', async () => {
        const {SalahStateService} = await import('../extensions/salah/services/salahStateService.js');
        const GLib = (await import('gi://GLib')).default;

        const tracker = new ResourceTracker();
        try {
            let activeOffsetMin = 0;
            const nowSec = Math.floor(Date.UTC(2026, 2, 29, 10, 0, 0) / 1000);
            const emitted = [];
            const service = new SalahStateService(
                tracker,
                createLondonMockSettings(),
                {evaluateAndNotify() {}, resetDeduplication() {}},
                state => emitted.push(state),
                {
                    interfaceSettings: null,
                    systemBus: null,
                    getNow: () => GLib.DateTime.new_from_unix_utc(nowSec),
                    getUtcOffsetMinutes: () => activeOffsetMin,
                }
            );

            const utcTimes = calculateSalahTimes({
                year: 2026,
                month: 3,
                day: 29,
                latitude: 51.5074,
                longitude: -0.1278,
                elevationMeters: 11,
                method: 'MWL',
                madhab: 'STANDARD',
                highLatitudeRule: 'AUTO',
                rounding: 'NEAREST',
            });

            const dhuhrUtc0 = service.getState().prayers.find(p => p.id === 'dhuhr').time;
            assertEqual(dhuhrUtc0, formatPrayerTime(utcTimes.dhuhr, {clockFormat: '24h', utcOffsetMinutes: 0}));

            // Runtime timezone shift from UTC+0 to UTC+2 (e.g. moving to Athens)
            activeOffsetMin = 120;
            service.refresh();
            const dhuhrUtc2 = service.getState().prayers.find(p => p.id === 'dhuhr').time;
            assertEqual(dhuhrUtc2, formatPrayerTime(utcTimes.dhuhr, {clockFormat: '24h', utcOffsetMinutes: 120}));
            assert(dhuhrUtc2 !== dhuhrUtc0, 'Runtime timezone offset change must immediately update formatted prayer times');

            // Per-timestamp DST transition day: timestamps before 10:00 UTC use UTC+0, after use UTC+60
            const splitMs = Date.UTC(2026, 2, 29, 10, 0, 0);
            const dstTracker = new ResourceTracker();
            try {
                const dstService = new SalahStateService(
                    dstTracker,
                    createLondonMockSettings(),
                    {evaluateAndNotify() {}, resetDeduplication() {}},
                    () => {},
                    {
                        interfaceSettings: null,
                        systemBus: null,
                        getNow: () => GLib.DateTime.new_from_unix_utc(nowSec),
                        getUtcOffsetMinutes: ms => (ms < splitMs ? 0 : 60),
                    }
                );
                const fajrDst = dstService.getState().prayers.find(p => p.id === 'fajr').time;
                const dhuhrDst = dstService.getState().prayers.find(p => p.id === 'dhuhr').time;
                assertEqual(fajrDst, formatPrayerTime(utcTimes.fajr, {clockFormat: '24h', utcOffsetMinutes: 0}));
                assertEqual(dhuhrDst, formatPrayerTime(utcTimes.dhuhr, {clockFormat: '24h', utcOffsetMinutes: 60}));
            } finally {
                dstTracker.dispose();
            }
        } finally {
            tracker.dispose();
        }
    });

    test('SalahStateService refreshes immediately on PrepareForSleep(false) and timedate1 Timezone change, and unsubscribes on dispose', async () => {
        const {SalahStateService} = await import('../extensions/salah/services/salahStateService.js');
        const GLib = (await import('gi://GLib')).default;

        const tracker = new ResourceTracker();
        const mockBus = createMockSystemBus();
        let currentNowSec = Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 1000);
        let activeOffsetMin = 0;
        const emitted = [];

        const service = new SalahStateService(
            tracker,
            createLondonMockSettings(),
            {evaluateAndNotify() {}, resetDeduplication() {}},
            state => emitted.push(state),
            {
                interfaceSettings: null,
                systemBus: mockBus,
                getNow: () => GLib.DateTime.new_from_unix_utc(currentNowSec),
                getUtcOffsetMinutes: () => activeOffsetMin,
            }
        );

        const sleepSub = mockBus.findSubscription('PrepareForSleep');
        const tzSub = mockBus.findSubscription('PropertiesChanged');
        assert(sleepSub !== null, 'Expected org.freedesktop.login1 PrepareForSleep subscription');
        assertEqual(sleepSub.sender, 'org.freedesktop.login1');
        assertEqual(sleepSub.iface, 'org.freedesktop.login1.Manager');
        assertEqual(sleepSub.path, '/org/freedesktop/login1');
        assert(tzSub !== null, 'Expected org.freedesktop.timedate1 PropertiesChanged subscription');
        assertEqual(tzSub.sender, 'org.freedesktop.timedate1');
        assertEqual(tzSub.iface, 'org.freedesktop.DBus.Properties');
        assertEqual(tzSub.path, '/org/freedesktop/timedate1');
        assertEqual(emitted.length, 1, 'Initial refresh should emit once');

        // Going to sleep (true) must not refresh
        currentNowSec += 120;
        sleepSub.callback(
            mockBus,
            'org.freedesktop.login1',
            '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager',
            'PrepareForSleep',
            new GLib.Variant('(b)', [true])
        );
        assertEqual(emitted.length, 1, 'PrepareForSleep(true) must not trigger refresh');

        // Resuming from sleep (false) must refresh immediately
        sleepSub.callback(
            mockBus,
            'org.freedesktop.login1',
            '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager',
            'PrepareForSleep',
            new GLib.Variant('(b)', [false])
        );
        assertEqual(emitted.length, 2, 'PrepareForSleep(false) must trigger immediate refresh');

        // Unrelated timedate1 property change (NTP) must not invalidate cache or refresh
        const cacheBefore = service._scheduleCache;
        tzSub.callback(
            mockBus,
            'org.freedesktop.timedate1',
            '/org/freedesktop/timedate1',
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.timedate1',
                {NTP: new GLib.Variant('b', true)},
                [],
            ])
        );
        assertEqual(service._scheduleCache, cacheBefore, 'Non-Timezone PropertiesChanged must keep schedule cache');
        assertEqual(emitted.length, 2, 'Non-Timezone PropertiesChanged must not emit state');

        // Timezone property change must invalidate schedule cache and refresh immediately
        activeOffsetMin = 60;
        tzSub.callback(
            mockBus,
            'org.freedesktop.timedate1',
            '/org/freedesktop/timedate1',
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.timedate1',
                {Timezone: new GLib.Variant('s', 'Europe/Vienna')},
                [],
            ])
        );
        assert(service._scheduleCache !== cacheBefore, 'Timezone change must invalidate and rebuild schedule cache');
        assertEqual(emitted.length, 3, 'Timezone PropertiesChanged must trigger immediate refresh');

        // Invalidated Timezone property must also invalidate cache and refresh
        const cacheAfterFirstTz = service._scheduleCache;
        activeOffsetMin = 120;
        tzSub.callback(
            mockBus,
            'org.freedesktop.timedate1',
            '/org/freedesktop/timedate1',
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.timedate1',
                {},
                ['Timezone'],
            ])
        );
        assert(service._scheduleCache !== cacheAfterFirstTz, 'Invalidated Timezone must rebuild schedule cache');
        assertEqual(emitted.length, 4, 'Invalidated Timezone must trigger immediate refresh');

        // Disposal must unsubscribe both signal IDs
        const sleepId = sleepSub.id;
        const tzId = tzSub.id;
        tracker.dispose();
        assert(mockBus.unsubscribedIds.includes(sleepId), 'Dispose must unsubscribe PrepareForSleep');
        assert(mockBus.unsubscribedIds.includes(tzId), 'Dispose must unsubscribe timedate1 PropertiesChanged');
        assertEqual(mockBus.subscriptions.size, 0, 'All system D-Bus subscriptions must be cleaned up on dispose');

        // Late signals arriving after dispose must be ignored safely
        currentNowSec += 180;
        sleepSub.callback(
            mockBus,
            'org.freedesktop.login1',
            '/org/freedesktop/login1',
            'org.freedesktop.login1.Manager',
            'PrepareForSleep',
            new GLib.Variant('(b)', [false])
        );
        tzSub.callback(
            mockBus,
            'org.freedesktop.timedate1',
            '/org/freedesktop/timedate1',
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            new GLib.Variant('(sa{sv}as)', [
                'org.freedesktop.timedate1',
                {Timezone: new GLib.Variant('s', 'UTC')},
                [],
            ])
        );
        assertEqual(emitted.length, 4, 'Late signals after dispose must be ignored');
    });

    test('SalahStateService falls back gracefully when system D-Bus subscriptions fail', async () => {
        const {SalahStateService} = await import('../extensions/salah/services/salahStateService.js');
        const GLib = (await import('gi://GLib')).default;

        const tracker = new ResourceTracker();
        try {
            const failingBus = {
                signal_subscribe() {
                    throw new Error('System D-Bus unavailable');
                },
                signal_unsubscribe() {},
            };
            const service = new SalahStateService(
                tracker,
                createLondonMockSettings(),
                {evaluateAndNotify() {}, resetDeduplication() {}},
                () => {},
                {
                    interfaceSettings: null,
                    systemBus: failingBus,
                    getNow: () => GLib.DateTime.new_from_unix_utc(Math.floor(Date.UTC(2026, 5, 1, 10, 0, 0) / 1000)),
                    getUtcOffsetMinutes: () => 0,
                }
            );
            assertEqual(service.getState().configured, true, 'Service must stay operational when system D-Bus throws');
        } finally {
            tracker.dispose();
        }
    });
});
