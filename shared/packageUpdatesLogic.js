/**
 * shared/packageUpdatesLogic.js
 *
 * Pure, zero-dependency, offline-safe logic for evaluating local CLI tool
 * versions and distro cache-only package updates across Nomon extensions.
 * Zero GI/Shell/network dependencies.
 */

export const WEEKLY_CHECK_INTERVAL_SEC = 7 * 24 * 60 * 60;

/**
 * Declarative security & package metadata for external CLI tools used by
 * Nomon extensions.
 */
export const SECURITY_TOOL_SPECS = Object.freeze([
    Object.freeze({
        id: 'libreoffice',
        label: 'LibreOffice',
        binary: 'libreoffice',
        fallbackBinary: 'soffice',
        versionArgs: ['--version'],
        packages: ['libreoffice-core', 'libreoffice-common', 'libreoffice', 'libreoffice-fresh', 'libreoffice-still'],
        minSafeVersion: '7.5.0',
        securitySensitive: true,
        packageHint: 'libreoffice',
    }),
    Object.freeze({
        id: 'magick',
        label: 'ImageMagick',
        binary: 'magick',
        fallbackBinary: 'convert',
        versionArgs: ['--version'],
        packages: ['imagemagick', 'imagemagick-6.q16', 'imagemagick-7.q16', 'ImageMagick'],
        minSafeVersion: '6.9.12',
        securitySensitive: true,
        packageHint: 'imagemagick',
    }),
    Object.freeze({
        id: 'gs',
        label: 'Ghostscript',
        binary: 'gs',
        fallbackBinary: null,
        versionArgs: ['--version'],
        packages: ['ghostscript'],
        minSafeVersion: '10.0.0',
        securitySensitive: true,
        packageHint: 'ghostscript',
    }),
    Object.freeze({
        id: 'ffmpeg',
        label: 'FFmpeg',
        binary: 'ffmpeg',
        fallbackBinary: null,
        versionArgs: ['-version'],
        packages: ['ffmpeg'],
        minSafeVersion: '5.0.0',
        securitySensitive: true,
        packageHint: 'ffmpeg',
    }),
    Object.freeze({
        id: 'mat2',
        label: 'mat2',
        binary: 'mat2',
        fallbackBinary: null,
        versionArgs: ['--version'],
        packages: ['mat2'],
        minSafeVersion: '0.13.0',
        securitySensitive: true,
        packageHint: 'mat2',
    }),
    Object.freeze({
        id: 'exiftool',
        label: 'ExifTool',
        binary: 'exiftool',
        fallbackBinary: null,
        versionArgs: ['-ver'],
        packages: ['libimage-exiftool-perl', 'perl-image-exiftool', 'perl-Image-ExifTool', 'exiftool'],
        minSafeVersion: '12.40',
        securitySensitive: true,
        packageHint: 'libimage-exiftool-perl / perl-image-exiftool',
    }),
    Object.freeze({
        id: 'qpdf',
        label: 'qpdf',
        binary: 'qpdf',
        fallbackBinary: null,
        versionArgs: ['--version'],
        packages: ['qpdf'],
        minSafeVersion: '10.6.0',
        securitySensitive: true,
        packageHint: 'qpdf',
    }),
    Object.freeze({
        id: 'img2pdf',
        label: 'img2pdf',
        binary: 'img2pdf',
        fallbackBinary: null,
        versionArgs: ['--version'],
        packages: ['img2pdf', 'python3-img2pdf', 'python-img2pdf', 'python3-pil', 'python-pillow', 'python3-pillow'],
        minSafeVersion: '0.4.4',
        securitySensitive: true,
        packageHint: 'img2pdf',
    }),
    Object.freeze({
        id: 'zip',
        label: 'zip',
        binary: 'zip',
        fallbackBinary: null,
        versionArgs: ['-v'],
        packages: ['zip'],
        minSafeVersion: null,
        securitySensitive: false,
        packageHint: 'zip',
    }),
    Object.freeze({
        id: 'tar',
        label: 'tar + zstd',
        binary: 'tar',
        fallbackBinary: null,
        requiresBinary: 'zstd',
        versionArgs: ['--version'],
        packages: ['tar', 'zstd'],
        minSafeVersion: null,
        securitySensitive: false,
        packageHint: 'tar / zstd',
    }),
]);

const EXTENSION_DEPENDENCY_IDS = Object.freeze({
    'file@nomon.local': SECURITY_TOOL_SPECS.map(s => s.id),
});

/**
 * Returns the tool dependency specs declared for a given extension UUID.
 *
 * @param {string} uuid
 * @returns {Array<object>}
 */
export function getDependenciesForExtension(uuid) {
    const ids = EXTENSION_DEPENDENCY_IDS[uuid];
    if (!ids || ids.length === 0)
        return [];
    const idSet = new Set(ids);
    return SECURITY_TOOL_SPECS.filter(spec => idSet.has(spec.id));
}

/**
 * Extracts the first dotted numeric version string (e.g. `10.02.1`, `7.1.1`, `12.76`)
 * from CLI `--version` output or a package version string.
 *
 * @param {string|null|undefined} raw
 * @returns {string|null}
 */
export function parseVersionString(raw) {
    if (typeof raw !== 'string' || !raw.trim())
        return null;

    // Strip Debian/RPM epoch prefix like "1:" or "2:" when parsing package versions
    const cleaned = raw.replace(/\b\d+:/g, '');
    const match = cleaned.match(/\b(\d+\.\d+(?:\.\d+)*)\b/);
    return match ? match[1] : null;
}

/**
 * Compares two dotted numeric version strings.
 * Returns -1 if a < b, 0 if equal, 1 if a > b, or null if either is invalid.
 *
 * @param {string|null} a
 * @param {string|null} b
 * @returns {-1|0|1|null}
 */
export function compareVersions(a, b) {
    const va = parseVersionString(a);
    const vb = parseVersionString(b);
    if (!va || !vb)
        return null;

    const pa = va.split('.').map(n => parseInt(n, 10));
    const pb = vb.split('.').map(n => parseInt(n, 10));
    const len = Math.max(pa.length, pb.length);

    for (let i = 0; i < len; i++) {
        const na = pa[i] ?? 0;
        const nb = pb[i] ?? 0;
        if (na < nb)
            return -1;
        if (na > nb)
            return 1;
    }

    return 0;
}

/**
 * Parses `apt list --upgradable` stdout (local cache only, zero network).
 * Example: `imagemagick/noble-updates 8:6.9.12.98+dfsg1-5.2ubuntu0.1 amd64 [upgradable from: 8:6.9.12.98+dfsg1-5.2]`
 *
 * @param {string} stdout
 * @returns {Map<string, {name: string, availableVersion: string, installedVersion: string|null, source: string}>}
 */
export function parseAptUpgradable(stdout) {
    const map = new Map();
    if (typeof stdout !== 'string')
        return map;

    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('Listing'))
            continue;
        const match = trimmed.match(/^([^\s/]+)\/[^\s]+\s+([^\s]+)(?:.*\[[^:\]]+:\s*([^\]]+)\])?/);
        if (!match)
            continue;
        const name = match[1].toLowerCase();
        map.set(name, {
            name,
            availableVersion: match[2],
            installedVersion: match[3]?.trim() ?? null,
            source: 'apt',
        });
    }
    return map;
}

/**
 * Parses `dnf check-update --cacheonly -q` stdout (local cache only).
 * Example: `ImageMagick.x86_64   1:7.1.1.38-1.fc41   updates`
 *
 * @param {string} stdout
 * @returns {Map<string, {name: string, availableVersion: string, installedVersion: string|null, source: string}>}
 */
export function parseDnfCheckUpdate(stdout) {
    const map = new Map();
    if (typeof stdout !== 'string')
        return map;

    for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('Obsoleting') || trimmed.startsWith('Last metadata'))
            continue;
        const parts = trimmed.split(/\s+/);
        if (
            parts.length !== 3 ||
            !/^[a-zA-Z0-9._+-]+\.[a-zA-Z0-9_]+$/.test(parts[0]) ||
            !/\d/.test(parts[1])
        )
            continue;
        const pkgName = parts[0].replace(/\.[^.]+$/, '').toLowerCase();
        map.set(pkgName, {
            name: pkgName,
            availableVersion: parts[1],
            installedVersion: null,
            source: 'dnf',
        });
    }
    return map;
}

/**
 * Parses `pacman -Qu` stdout (local sync db only).
 * Example: `imagemagick 7.1.1.38-1 -> 7.1.1.39-1`
 *
 * @param {string} stdout
 * @returns {Map<string, {name: string, availableVersion: string, installedVersion: string|null, source: string}>}
 */
export function parsePacmanQu(stdout) {
    const map = new Map();
    if (typeof stdout !== 'string')
        return map;

    for (const line of stdout.split(/\r?\n/)) {
        const match = line.trim().match(/^([^\s]+)\s+([^\s]+)\s*->\s*([^\s]+)/);
        if (!match)
            continue;
        const name = match[1].toLowerCase();
        map.set(name, {
            name,
            installedVersion: match[2],
            availableVersion: match[3],
            source: 'pacman',
        });
    }
    return map;
}

/**
 * Parses `zypper --non-interactive --no-refresh list-updates` table output.
 * Example: `v | repo-oss | ghostscript | 10.02.0-1.1 | 10.03.1-1.1 | x86_64`
 *
 * @param {string} stdout
 * @returns {Map<string, {name: string, availableVersion: string, installedVersion: string|null, source: string}>}
 */
export function parseZypperUpdates(stdout) {
    const map = new Map();
    if (typeof stdout !== 'string')
        return map;

    for (const line of stdout.split(/\r?\n/)) {
        if (!line.includes('|'))
            continue;
        const cols = line.split('|').map(c => c.trim());
        if (cols.length < 5 || cols[0] !== 'v')
            continue;
        const name = cols[2].toLowerCase();
        map.set(name, {
            name,
            installedVersion: cols[3] || null,
            availableVersion: cols[4],
            source: 'zypper',
        });
    }
    return map;
}

/**
 * Parses PackageKit `Package` signal payloads (`package_id` = `name;version;arch;repo`).
 *
 * @param {Array<{packageId: string, summary?: string}>} entries
 * @returns {Map<string, {name: string, availableVersion: string, installedVersion: string|null, source: string}>}
 */
export function parsePackageKitUpdates(entries = []) {
    const map = new Map();
    if (!Array.isArray(entries))
        return map;

    for (const entry of entries) {
        const pkgId = typeof entry === 'string' ? entry : entry?.packageId;
        if (typeof pkgId !== 'string')
            continue;
        const parts = pkgId.split(';');
        if (parts.length < 2 || !parts[0])
            continue;
        const name = parts[0].toLowerCase();
        map.set(name, {
            name,
            availableVersion: parts[1],
            installedVersion: null,
            source: 'packagekit',
        });
    }
    return map;
}

/**
 * Evaluates each tool spec against detected binaries, local `--version` strings,
 * and pending cache-only package updates.
 *
 * @param {Array<object>} specs
 * @param {object} data
 * @param {Record<string, boolean>} [data.installedBinaries={}]
 * @param {Record<string, string|null>} [data.installedVersions={}]
 * @param {Map<string, object>} [data.pendingUpdates=new Map()]
 * @returns {Array<object>}
 */
export function evaluateToolUpdateStatus(
    specs = [],
    {installedBinaries = {}, installedVersions = {}, pendingUpdates = new Map(), t = null} = {}
) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));

    return specs.map(spec => {
        const primaryFound = Boolean(installedBinaries[spec.binary]);
        const fallbackFound = spec.fallbackBinary ? Boolean(installedBinaries[spec.fallbackBinary]) : false;
        const extraOk = spec.requiresBinary ? Boolean(installedBinaries[spec.requiresBinary]) : true;
        const installed = (primaryFound || fallbackFound) && extraOk;
        const binaryUsed = primaryFound ? spec.binary : (fallbackFound ? spec.fallbackBinary : null);

        if (!installed) {
            return {
                id: spec.id,
                label: spec.label,
                installed: false,
                binaryUsed: null,
                installedVersion: null,
                availableVersion: null,
                matchedPackage: null,
                status: 'missing',
                securitySensitive: Boolean(spec.securitySensitive),
                minSafeVersion: spec.minSafeVersion ?? null,
                packageHint: spec.packageHint,
                summary: translate('Optional — install {pkg}').replace('{pkg}', spec.packageHint),
            };
        }

        const localVersion = parseVersionString(installedVersions[spec.id] ?? null);
        let matchedUpdate = null;
        for (const pkg of spec.packages ?? []) {
            const hit = pendingUpdates.get(pkg.toLowerCase());
            if (hit) {
                matchedUpdate = hit;
                break;
            }
        }

        if (matchedUpdate) {
            const fromVer = localVersion || parseVersionString(matchedUpdate.installedVersion) || translate('installed');
            const toVer = parseVersionString(matchedUpdate.availableVersion) || matchedUpdate.availableVersion;
            return {
                id: spec.id,
                label: spec.label,
                installed: true,
                binaryUsed,
                installedVersion: fromVer,
                availableVersion: toVer,
                matchedPackage: matchedUpdate.name,
                status: 'update-available',
                securitySensitive: Boolean(spec.securitySensitive),
                minSafeVersion: spec.minSafeVersion ?? null,
                packageHint: spec.packageHint,
                summary: translate('Update available: {from} → {to} ({pkg})')
                    .replace('{from}', fromVer)
                    .replace('{to}', toVer)
                    .replace('{pkg}', matchedUpdate.name),
            };
        }

        if (spec.minSafeVersion && localVersion) {
            const cmp = compareVersions(localVersion, spec.minSafeVersion);
            if (cmp === -1) {
                return {
                    id: spec.id,
                    label: spec.label,
                    installed: true,
                    binaryUsed,
                    installedVersion: localVersion,
                    availableVersion: null,
                    matchedPackage: null,
                    status: 'outdated-floor',
                    securitySensitive: Boolean(spec.securitySensitive),
                    minSafeVersion: spec.minSafeVersion,
                    packageHint: spec.packageHint,
                    summary: translate('Version {version} is below recommended {min}+')
                        .replace('{version}', localVersion)
                        .replace('{min}', spec.minSafeVersion),
                };
            }
        }

        return {
            id: spec.id,
            label: spec.label,
            installed: true,
            binaryUsed,
            installedVersion: localVersion,
            availableVersion: null,
            matchedPackage: null,
            status: 'up-to-date',
            securitySensitive: Boolean(spec.securitySensitive),
            minSafeVersion: spec.minSafeVersion ?? null,
            packageHint: spec.packageHint,
            summary: localVersion
                ? translate('Up to date ({binary} {version})')
                    .replace('{binary}', binaryUsed)
                    .replace('{version}', localVersion)
                : translate('Available ({binary})').replace('{binary}', binaryUsed),
        };
    });
}

/**
 * Builds a concise desktop notification payload when installed tools have
 * pending cache updates or fall below their recommended security version floor.
 * Returns null when everything is up to date.
 *
 * @param {Array<object>} reports
 * @param {object} [options]
 * @param {boolean} [options.securityOnly=true]
 * @param {((text: string) => string)|{t?: (text: string) => string}|null} [options.t=null]
 * @returns {{title: string, body: string, count: number}|null}
 */
export function buildUpdateNotificationSummary(reports = [], {securityOnly = true, t = null} = {}) {
    const translate = typeof t === 'function'
        ? t
        : (typeof t?.t === 'function' ? t.t : (s => s));

    const actionable = reports.filter(r => {
        if (!r.installed)
            return false;
        if (securityOnly && !r.securitySensitive)
            return false;
        return r.status === 'update-available' || r.status === 'outdated-floor';
    });

    if (actionable.length === 0)
        return null;

    const names = actionable.map(r => r.label);
    const preview = names.length <= 3
        ? names.join(', ')
        : translate('{items} +{count} more')
            .replace('{items}', names.slice(0, 3).join(', '))
            .replace('{count}', String(names.length - 3));

    return {
        title: translate('Nomon File: CLI Updates Available'),
        body: translate('Update {tools} via Software Updates or your package manager to stay protected.')
            .replace('{tools}', preview),
        count: actionable.length,
    };
}

/**
 * Returns true if enough time has elapsed since the last periodic check.
 *
 * @param {number} lastCheckEpochSec
 * @param {number} nowEpochSec
 * @param {number} [intervalSec=WEEKLY_CHECK_INTERVAL_SEC]
 * @returns {boolean}
 */
export function shouldRunPeriodicCheck(
    lastCheckEpochSec,
    nowEpochSec,
    intervalSec = WEEKLY_CHECK_INTERVAL_SEC
) {
    if (!Number.isFinite(nowEpochSec) || nowEpochSec <= 0)
        return false;
    if (!Number.isFinite(lastCheckEpochSec) || lastCheckEpochSec <= 0)
        return true;
    return (nowEpochSec - lastCheckEpochSec) >= intervalSec;
}
