/**
 * shared/salah/solarAstronomy.js
 *
 * Pure, zero-dependency solar ephemeris and rising/transit/setting solver
 * based on Jean Meeus, "Astronomical Algorithms" (Ch. 3, 7, 12, 15, 22, 25).
 *
 * Longitude convention: East-positive degrees (standard GPS/GeoJSON).
 * All functions are stateless, synchronous, pure, and UTC-based.
 */

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const MS_PER_MINUTE = 60_000;
export const MS_PER_DAY = 86_400_000;

/**
 * Standard upper-limb sunrise/sunset solar altitude at sea level:
 * -(34' atmospheric refraction + 16' solar semi-diameter) = -50/60 deg.
 */
const STANDARD_HORIZON_DEPRESSION_DEG = 50 / 60;
const ELEVATION_DIP_COEFFICIENT = 0.0347;
const SIDEREAL_DEG_PER_SOLAR_DAY = 360.985647;

/**
 * Converts degrees to radians.
 */
export function toRadians(deg) {
    return deg * DEG_TO_RAD;
}

/**
 * Converts radians to degrees.
 */
export function toDegrees(rad) {
    return rad * RAD_TO_DEG;
}

/**
 * Normalizes an angle in degrees to [0, 360).
 */
export function normalizeDegrees(deg) {
    return ((deg % 360) + 360) % 360;
}

/**
 * Maps an angle difference in degrees into (-180, 180] to avoid
 * 0/360 degree wrap discontinuities during interpolation or hour-angle math.
 */
export function unwindAngleDiff(diff) {
    let d = diff % 360;
    if (d > 180)
        d -= 360;
    else if (d <= -180)
        d += 360;
    return d;
}

/**
 * Normalizes an angle in degrees to (-180, 180].
 */
export function normalizeSignedDegrees(deg) {
    return unwindAngleDiff(deg);
}

/**
 * Computes the Julian Day for a UTC Gregorian calendar date (Meeus Ch. 7).
 */
export function julianDay(year, month, day, hours = 0) {
    let y = year;
    let m = month;
    if (m <= 2) {
        y -= 1;
        m += 12;
    }
    const a = Math.floor(y / 100);
    const b = 2 - a + Math.floor(a / 4);
    return Math.floor(365.25 * (y + 4716))
        + Math.floor(30.6001 * (m + 1))
        + day
        + hours / 24
        + b
        - 1524.5;
}

/**
 * Computes Julian centuries elapsed since epoch J2000.0.
 */
export function julianCentury(jd) {
    return (jd - 2451545.0) / 36525.0;
}

/**
 * Computes apparent solar coordinates and apparent Greenwich sidereal time
 * for a given Julian Day (Meeus Ch. 12, 22, and 25).
 */
export function solarCoordinates(jd) {
    const d = jd - 2451545.0;
    const t = julianCentury(jd);
    const t2 = t * t;
    const t3 = t2 * t;

    // Mean geometric longitude of the Sun (deg)
    const l0 = normalizeDegrees(280.46645 + 36000.76983 * t + 0.0003032 * t2);

    // Mean anomaly of the Sun (deg)
    const m = normalizeDegrees(
        357.52910 + 35999.05030 * t - 0.0001559 * t2 - 0.00000048 * t3
    );
    const mRad = toRadians(m);

    // Equation of the center (deg)
    const c = (1.914602 - 0.004817 * t - 0.000014 * t2) * Math.sin(mRad)
        + (0.019993 - 0.000101 * t) * Math.sin(2 * mRad)
        + 0.000289 * Math.sin(3 * mRad);

    // Mean longitude of the Moon's ascending node (deg, Meeus Ch. 22)
    const omega = normalizeDegrees(
        125.04452 - 1934.136261 * t + 0.0020708 * t2 + t3 / 450000
    );
    const omegaRad = toRadians(omega);

    // Principal nutation in longitude (deg)
    const deltaPsi = -0.00478 * Math.sin(omegaRad);

    // Apparent ecliptic longitude of the Sun (deg, includes aberration + nutation)
    const lambda = l0 + c - 0.00569 + deltaPsi;
    const lambdaRad = toRadians(lambda);

    // Mean and apparent obliquity of the ecliptic (deg, Meeus Ch. 22 Eq. 22.2)
    const epsilon0 = 23 + 26 / 60 + 21.448 / 3600
        - (46.8150 * t + 0.00059 * t2 - 0.001813 * t3) / 3600;
    const epsilon = epsilon0 + 0.00256 * Math.cos(omegaRad);
    const epsilonRad = toRadians(epsilon);

    const rightAscension = normalizeDegrees(
        toDegrees(Math.atan2(
            Math.cos(epsilonRad) * Math.sin(lambdaRad),
            Math.cos(lambdaRad)
        ))
    );

    const sinDec = Math.max(-1, Math.min(1, Math.sin(epsilonRad) * Math.sin(lambdaRad)));
    const declination = toDegrees(Math.asin(sinDec));

    // Mean Greenwich sidereal time (deg, Meeus Ch. 12 Eq. 12.4)
    const meanSidereal = normalizeDegrees(
        280.46061837
        + 360.98564736629 * d
        + 0.000387933 * t2
        - t3 / 38710000
    );

    // Apparent Greenwich sidereal time corrected for principal nutation
    const apparentSiderealTime = normalizeDegrees(
        meanSidereal + deltaPsi * Math.cos(epsilonRad)
    );

    return {declination, rightAscension, apparentSiderealTime};
}

/**
 * 3-point quadratic interpolation (Meeus Ch. 3 Eq. 3.3) for scalar values
 * sampled at consecutive 0h UT instants (y1: day-1, y2: day, y3: day+1).
 */
export function interpolate(y1, y2, y3, n) {
    const a = y2 - y1;
    const b = y3 - y2;
    const c = b - a;
    return y2 + (n / 2) * (a + b + n * c);
}

/**
 * Wrap-safe 3-point quadratic interpolation for angles in degrees (e.g., RA)
 * so crossings over 0/360 degrees do not produce artificial discontinuities.
 */
export function interpolateAngles(y1, y2, y3, n) {
    const a = unwindAngleDiff(y2 - y1);
    const b = unwindAngleDiff(y3 - y2);
    const c = b - a;
    return y2 + (n / 2) * (a + b + n * c);
}

/**
 * Builds a 3-day solar ephemeris bracket centered on 0h UT of (year, month, day).
 */
export function createSolarDay(year, month, day) {
    const jd0 = julianDay(year, month, day, 0);
    return {
        prev: solarCoordinates(jd0 - 1),
        curr: solarCoordinates(jd0),
        next: solarCoordinates(jd0 + 1),
        utcMidnightMs: Date.UTC(year, month - 1, day),
    };
}

/**
 * Computes solar noon (transit) as a fractional day relative to 0h UT of the
 * solarDay's calendar date (Meeus Ch. 15). Never wrapped modulo 1 so locations
 * near the International Date Line remain on the exact local solar day.
 */
export function correctedTransit(solarDay, longitude) {
    const {prev, curr, next} = solarDay;
    const approx = 0.5 - longitude / 360;
    const rawM0 = (curr.rightAscension - longitude - curr.apparentSiderealTime) / 360;
    let m = approx + ((((rawM0 - approx + 0.5) % 1) + 1) % 1) - 0.5;

    for (let i = 0; i < 2; i++) {
        const theta = normalizeDegrees(
            curr.apparentSiderealTime + SIDEREAL_DEG_PER_SOLAR_DAY * m
        );
        const alpha = interpolateAngles(
            prev.rightAscension,
            curr.rightAscension,
            next.rightAscension,
            m
        );
        const h = normalizeSignedDegrees(theta + longitude - alpha);
        m += -h / 360;
    }

    return m;
}

/**
 * Iteratively solves for the fractional UT day (relative to 0h UT of solarDay)
 * when the Sun reaches `targetAltitudeDeg` before or after transit.
 *
 * Returns `null` when |cos(H0)| > 1 (the target altitude is never reached on
 * that day). Never wraps `m` modulo 1 so eastern Fajr (m < 0) and western Isha
 * (m > 1) land on the true UTC instant.
 */
export function correctedHourAngle(
    solarDay,
    transitM,
    latitude,
    longitude,
    targetAltitudeDeg,
    afterTransit
) {
    const {prev, curr, next} = solarDay;
    const latRad = toRadians(latitude);
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);

    const deltaTransit = interpolate(prev.declination, curr.declination, next.declination, transitM);
    const deltaTransitRad = toRadians(deltaTransit);
    const denomH0 = cosLat * Math.cos(deltaTransitRad);
    if (Math.abs(denomH0) < 1e-12)
        return null;

    const cosH0 = (Math.sin(toRadians(targetAltitudeDeg)) - sinLat * Math.sin(deltaTransitRad))
        / denomH0;
    if (!Number.isFinite(cosH0) || cosH0 < -1 || cosH0 > 1)
        return null;

    const h0Deg = toDegrees(Math.acos(cosH0));
    let m = afterTransit ? transitM + h0Deg / 360 : transitM - h0Deg / 360;

    for (let i = 0; i < 2; i++) {
        const theta = normalizeDegrees(
            curr.apparentSiderealTime + SIDEREAL_DEG_PER_SOLAR_DAY * m
        );
        const alpha = interpolateAngles(
            prev.rightAscension,
            curr.rightAscension,
            next.rightAscension,
            m
        );
        const delta = interpolate(prev.declination, curr.declination, next.declination, m);
        const deltaRad = toRadians(delta);
        const hDeg = normalizeSignedDegrees(theta + longitude - alpha);
        const hRad = toRadians(hDeg);

        const sinAlt = Math.max(
            -1,
            Math.min(1, sinLat * Math.sin(deltaRad) + cosLat * Math.cos(deltaRad) * Math.cos(hRad))
        );
        const altDeg = toDegrees(Math.asin(sinAlt));
        const denom = 360 * Math.cos(deltaRad) * cosLat * Math.sin(hRad);
        if (Math.abs(denom) < 1e-12)
            break;

        const dm = (altDeg - targetAltitudeDeg) / denom;
        m += dm;
        if (Math.abs(dm) < 1e-6)
            break;
    }

    return m;
}

/**
 * Computes apparent solar altitude at sunrise/sunset adjusted for atmospheric
 * refraction, solar semi-diameter, and observer elevation in meters.
 * Negative elevations (below sea level) are clamped to 0.
 */
export function sunriseSunsetAltitude(elevationMeters = 0) {
    const h = Math.max(0, Number(elevationMeters) || 0);
    return -(STANDARD_HORIZON_DEPRESSION_DEG + ELEVATION_DIP_COEFFICIENT * Math.sqrt(h));
}

/**
 * Computes the target solar altitude (degrees) for Asr prayer given the
 * observer latitude, solar declination at transit, and shadow factor
 * (1 for Standard/Shafi'i/Maliki/Hanbali, 2 for Hanafi).
 */
export function asrAltitude(latitude, declinationDeg, shadowFactor) {
    const zenithDist = Math.abs(latitude - declinationDeg);
    if (zenithDist >= 90)
        return null;
    return toDegrees(Math.atan(1 / (shadowFactor + Math.tan(toRadians(zenithDist)))));
}
