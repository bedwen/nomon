/**
 * extensions/command/logic/unitConverterLogic.js
 *
 * Pure, GI-free offline unit converter covering strictly universal, neutral
 * SI and imperial units across five dimensions ONLY:
 *   1. length
 *   2. mass
 *   3. temperature
 *   4. data (SI decimal and IEC binary)
 *   5. time
 *
 * Zero currency conversions, zero region/country presets, zero network access.
 */

export const SUPPORTED_DIMENSIONS = Object.freeze([
    'length',
    'mass',
    'temperature',
    'data',
    'time',
]);

// Base units:
// - length: meter (m)
// - mass: kilogram (kg)
// - temperature: kelvin (K) via affine conversion
// - data: byte (B)
// - time: second (s)

const LINEAR_UNITS = Object.freeze({
    // Length (base: m)
    mm: {dimension: 'length', symbol: 'mm', label: 'millimeters', factor: 0.001},
    cm: {dimension: 'length', symbol: 'cm', label: 'centimeters', factor: 0.01},
    m: {dimension: 'length', symbol: 'm', label: 'meters', factor: 1},
    km: {dimension: 'length', symbol: 'km', label: 'kilometers', factor: 1000},
    in: {dimension: 'length', symbol: 'in', label: 'inches', factor: 0.0254},
    ft: {dimension: 'length', symbol: 'ft', label: 'feet', factor: 0.3048},
    yd: {dimension: 'length', symbol: 'yd', label: 'yards', factor: 0.9144},
    mi: {dimension: 'length', symbol: 'mi', label: 'miles', factor: 1609.344},
    nmi: {dimension: 'length', symbol: 'nmi', label: 'nautical miles', factor: 1852},

    // Mass (base: kg)
    mg: {dimension: 'mass', symbol: 'mg', label: 'milligrams', factor: 1e-6},
    g: {dimension: 'mass', symbol: 'g', label: 'grams', factor: 0.001},
    kg: {dimension: 'mass', symbol: 'kg', label: 'kilograms', factor: 1},
    t: {dimension: 'mass', symbol: 't', label: 'metric tonnes', factor: 1000},
    oz: {dimension: 'mass', symbol: 'oz', label: 'ounces', factor: 0.028349523125},
    lb: {dimension: 'mass', symbol: 'lb', label: 'pounds', factor: 0.45359237},
    st: {dimension: 'mass', symbol: 'st', label: 'stones', factor: 6.35029318},

    // Data size (base: byte)
    bit: {dimension: 'data', symbol: 'bit', label: 'bits', factor: 0.125},
    byte: {dimension: 'data', symbol: 'B', label: 'bytes', factor: 1},
    kb: {dimension: 'data', symbol: 'KB', label: 'kilobytes', factor: 1e3},
    mb: {dimension: 'data', symbol: 'MB', label: 'megabytes', factor: 1e6},
    gb: {dimension: 'data', symbol: 'GB', label: 'gigabytes', factor: 1e9},
    tb: {dimension: 'data', symbol: 'TB', label: 'terabytes', factor: 1e12},
    kib: {dimension: 'data', symbol: 'KiB', label: 'kibibytes', factor: 1024},
    mib: {dimension: 'data', symbol: 'MiB', label: 'mebibytes', factor: 1024 ** 2},
    gib: {dimension: 'data', symbol: 'GiB', label: 'gibibytes', factor: 1024 ** 3},
    tib: {dimension: 'data', symbol: 'TiB', label: 'tebibytes', factor: 1024 ** 4},

    // Time (base: s)
    ms: {dimension: 'time', symbol: 'ms', label: 'milliseconds', factor: 0.001},
    s: {dimension: 'time', symbol: 's', label: 'seconds', factor: 1},
    min: {dimension: 'time', symbol: 'min', label: 'minutes', factor: 60},
    h: {dimension: 'time', symbol: 'h', label: 'hours', factor: 3600},
    d: {dimension: 'time', symbol: 'd', label: 'days', factor: 86400},
    wk: {dimension: 'time', symbol: 'wk', label: 'weeks', factor: 604800},
});

const TEMPERATURE_UNITS = Object.freeze({
    c: {
        dimension: 'temperature',
        symbol: '°C',
        label: 'Celsius',
        toKelvin: v => v + 273.15,
        fromKelvin: k => k - 273.15,
    },
    f: {
        dimension: 'temperature',
        symbol: '°F',
        label: 'Fahrenheit',
        toKelvin: v => (v - 32) * (5 / 9) + 273.15,
        fromKelvin: k => (k - 273.15) * (9 / 5) + 32,
    },
    k: {
        dimension: 'temperature',
        symbol: 'K',
        label: 'Kelvin',
        toKelvin: v => v,
        fromKelvin: k => k,
    },
});

const UNIT_ALIASES = Object.freeze({
    // Length
    mm: 'mm',
    millimeter: 'mm',
    millimeters: 'mm',
    millimetre: 'mm',
    millimetres: 'mm',
    cm: 'cm',
    centimeter: 'cm',
    centimeters: 'cm',
    centimetre: 'cm',
    centimetres: 'cm',
    m: 'm',
    meter: 'm',
    meters: 'm',
    metre: 'm',
    metres: 'm',
    km: 'km',
    kilometer: 'km',
    kilometers: 'km',
    kilometre: 'km',
    kilometres: 'km',
    in: 'in',
    inch: 'in',
    inches: 'in',
    ft: 'ft',
    foot: 'ft',
    feet: 'ft',
    yd: 'yd',
    yard: 'yd',
    yards: 'yd',
    mi: 'mi',
    mile: 'mi',
    miles: 'mi',
    nmi: 'nmi',
    'nautical-mile': 'nmi',

    // Mass
    mg: 'mg',
    milligram: 'mg',
    milligrams: 'mg',
    g: 'g',
    gram: 'g',
    grams: 'g',
    kg: 'kg',
    kilogram: 'kg',
    kilograms: 'kg',
    t: 't',
    tonne: 't',
    tonnes: 't',
    oz: 'oz',
    ounce: 'oz',
    ounces: 'oz',
    lb: 'lb',
    lbs: 'lb',
    pound: 'lb',
    pounds: 'lb',
    st: 'st',
    stone: 'st',
    stones: 'st',

    // Temperature
    c: 'c',
    '°c': 'c',
    degc: 'c',
    celsius: 'c',
    f: 'f',
    '°f': 'f',
    degf: 'f',
    fahrenheit: 'f',
    k: 'k',
    kelvin: 'k',

    // Data
    bit: 'bit',
    bits: 'bit',
    b: 'byte',
    byte: 'byte',
    bytes: 'byte',
    kb: 'kb',
    kilobyte: 'kb',
    kilobytes: 'kb',
    mb: 'mb',
    megabyte: 'mb',
    megabytes: 'mb',
    gb: 'gb',
    gigabyte: 'gb',
    gigabytes: 'gb',
    tb: 'tb',
    terabyte: 'tb',
    terabytes: 'tb',
    kib: 'kib',
    kibibyte: 'kib',
    kibibytes: 'kib',
    mib: 'mib',
    mebibyte: 'mib',
    mebibytes: 'mib',
    gib: 'gib',
    gibibyte: 'gib',
    gibibytes: 'gib',
    tib: 'tib',
    tebibyte: 'tib',
    tebibytes: 'tib',

    // Time
    ms: 'ms',
    millisecond: 'ms',
    milliseconds: 'ms',
    s: 's',
    sec: 's',
    secs: 's',
    second: 's',
    seconds: 's',
    min: 'min',
    mins: 'min',
    minute: 'min',
    minutes: 'min',
    h: 'h',
    hr: 'h',
    hrs: 'h',
    hour: 'h',
    hours: 'h',
    d: 'd',
    day: 'd',
    days: 'd',
    wk: 'wk',
    wks: 'wk',
    week: 'wk',
    weeks: 'wk',
});

/**
 * Resolves a raw unit token into its canonical unit descriptor, or `null`.
 *
 * @param {unknown} rawUnit
 * @returns {object|null}
 */
export function resolveUnit(rawUnit) {
    if (typeof rawUnit !== 'string')
        return null;
    const cleaned = rawUnit.trim().toLowerCase();
    if (!cleaned)
        return null;

    const canonical = UNIT_ALIASES[cleaned] ?? null;
    if (!canonical)
        return null;

    if (Object.prototype.hasOwnProperty.call(TEMPERATURE_UNITS, canonical))
        return {id: canonical, ...TEMPERATURE_UNITS[canonical]};
    if (Object.prototype.hasOwnProperty.call(LINEAR_UNITS, canonical))
        return {id: canonical, ...LINEAR_UNITS[canonical]};

    return null;
}

/**
 * Formats a converted unit numeric value with clean precision.
 *
 * @param {number} value
 * @returns {string}
 */
export function formatConvertedNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return '';

    const normalized = Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : value;
    if (normalized === 0)
        return '0';

    const abs = Math.abs(normalized);
    if (abs >= 1e12 || abs < 1e-6)
        return normalized.toExponential(4).replace(/\.?0+e/, 'e');

    if (Number.isInteger(normalized))
        return String(normalized);

    const rounded = Number(normalized.toPrecision(8));
    return String(rounded);
}

/**
 * Converts a numeric value from one supported unit to another within the same
 * physical dimension.
 *
 * @param {number} value
 * @param {string} fromRaw
 * @param {string} toRaw
 * @returns {{
 *   ok: boolean,
 *   dimension: string|null,
 *   inputValue: number|null,
 *   fromUnit: string|null,
 *   toUnit: string|null,
 *   value: number|null,
 *   formattedValue: string,
 *   formattedDisplay: string,
 *   error: string|null,
 * }}
 */
export function convertUnits(value, fromRaw, toRaw) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return {
            ok: false,
            dimension: null,
            inputValue: null,
            fromUnit: null,
            toUnit: null,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: 'Invalid numeric value',
        };
    }

    const from = resolveUnit(fromRaw);
    const to = resolveUnit(toRaw);
    if (!from || !to) {
        return {
            ok: false,
            dimension: null,
            inputValue: value,
            fromUnit: from?.symbol ?? null,
            toUnit: to?.symbol ?? null,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: 'Unsupported unit',
        };
    }

    if (from.dimension !== to.dimension) {
        return {
            ok: false,
            dimension: null,
            inputValue: value,
            fromUnit: from.symbol,
            toUnit: to.symbol,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: `Cannot convert ${from.dimension} to ${to.dimension}`,
        };
    }

    let converted;
    if (from.dimension === 'temperature') {
        const kelvin = from.toKelvin(value);
        converted = to.fromKelvin(kelvin);
    } else {
        converted = (value * from.factor) / to.factor;
    }

    if (!Number.isFinite(converted)) {
        return {
            ok: false,
            dimension: from.dimension,
            inputValue: value,
            fromUnit: from.symbol,
            toUnit: to.symbol,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: 'Conversion overflow',
        };
    }

    const formattedValue = formatConvertedNumber(converted);
    const formattedInput = formatConvertedNumber(value);
    return {
        ok: true,
        dimension: from.dimension,
        inputValue: value,
        fromUnit: from.symbol,
        toUnit: to.symbol,
        value: converted,
        formattedValue,
        formattedDisplay: `${formattedValue} ${to.symbol}`,
        summary: `${formattedInput} ${from.symbol} = ${formattedValue} ${to.symbol}`,
        error: null,
    };
}

/**
 * Parses and evaluates a natural unit conversion query such as:
 * - `"42 km to mi"`
 * - `"21 c to f"`
 * - `"21c -> f"`
 * - `"1024 mib in gib"`
 * - `"2.5 hours as min"`
 *
 * @param {unknown} rawQuery
 * @returns {ReturnType<typeof convertUnits>}
 */
export function parseAndConvertUnits(rawQuery) {
    const trimmed = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (!trimmed) {
        return {
            ok: false,
            dimension: null,
            inputValue: null,
            fromUnit: null,
            toUnit: null,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: 'Empty conversion query',
        };
    }

    const match = /^([+-]?\d+(?:\.\d+)?)\s*(°?[a-z][a-z-]*)\s+(?:to|in|as|->|=)\s*(°?[a-z][a-z-]*)$/i.exec(trimmed)
        ?? /^([+-]?\d+(?:\.\d+)?)\s*(°?[a-z][a-z-]*)\s*->\s*(°?[a-z][a-z-]*)$/i.exec(trimmed);

    if (!match) {
        return {
            ok: false,
            dimension: null,
            inputValue: null,
            fromUnit: null,
            toUnit: null,
            value: null,
            formattedValue: '',
            formattedDisplay: '',
            error: 'Unrecognized conversion syntax',
        };
    }

    const value = Number(match[1]);
    return convertUnits(value, match[2], match[3]);
}
