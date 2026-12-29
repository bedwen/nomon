/**
 * tools/manager/logic/diagnosticsLogic.js
 *
 * Pure, GI-free diagnostics formatting and privacy redaction logic for Nomon Manager.
 * Produces clean, OPSEC-safe plain-text Markdown diagnostics reports with automatic
 * home directory path redaction so personal usernames are never leaked.
 */

const GENERIC_HOME_PATH_PATTERN = /(^|[\s='"(\[{:,;@]|file:\/\/)\/(?:var\/)?home\/[A-Za-z0-9._-]+(\/|(?=$|[\s:'",;)\]}<>|]))/g;

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Redacts personal home directory paths (`/home/<username>`, `/var/home/<username>`,
 * and an optional explicit `$HOME` path) to `~/` in any string.
 *
 * @param {string|null|undefined} text
 * @param {string|null|undefined} [homeDir=null]
 * @returns {string}
 */
export function redactHomePaths(text, homeDir = null) {
    if (text === null || text === undefined)
        return '';

    let result = String(text);
    if (!result)
        return '';

    if (typeof homeDir === 'string') {
        const normalizedHome = homeDir.trim().replace(/\/+$/, '');
        if (normalizedHome.length > 1 && normalizedHome.startsWith('/')) {
            const escaped = escapeRegExp(normalizedHome);
            const homePattern = new RegExp(
                `(^|[\\s='"(\\[{:,;@]|file:\\/\\/)${escaped}(\\/|(?=$|[\\s:'",;)\\]}<>|]))`,
                'g'
            );
            result = result.replace(homePattern, '$1~/');
        }
    }

    result = result.replace(GENERIC_HOME_PATH_PATTERN, '$1~/');
    return result;
}

function cleanScalar(value, fallback, homeDir) {
    if (value === null || value === undefined)
        return fallback;
    const text = redactHomePaths(String(value), homeDir)
        .replace(/\r?\n+/g, ' ')
        .trim();
    return text || fallback;
}

function resolveExtensionUuid(ext) {
    if (!ext || typeof ext !== 'object')
        return '';
    const raw = ext.uuid ?? ext.id ?? '';
    return typeof raw === 'string' ? raw.trim() : String(raw).trim();
}

function resolveExtensionName(ext) {
    if (!ext || typeof ext !== 'object')
        return '';
    const raw = ext.displayName ?? ext.name ?? '';
    return typeof raw === 'string' ? raw.trim() : String(raw).trim();
}

function resolveExtensionVersion(ext) {
    if (!ext || typeof ext !== 'object')
        return 'unknown';
    const raw = ext.versionLabel ?? ext.version ?? '';
    const text = typeof raw === 'string' ? raw.trim() : String(raw).trim();
    return text || 'unknown';
}

function resolveExtensionStatusLabel(ext) {
    if (!ext || typeof ext !== 'object')
        return 'Unknown';
    if (typeof ext.status === 'string' && ext.status.trim())
        return ext.status.trim();
    if (ext.status && typeof ext.status === 'object') {
        if (typeof ext.status.label === 'string' && ext.status.label.trim())
            return ext.status.label.trim();
        if (typeof ext.status.key === 'string' && ext.status.key.trim())
            return ext.status.key.trim();
    }
    if (typeof ext.state === 'string' && ext.state.trim())
        return ext.state.trim();
    if (ext.enabled === true)
        return 'Enabled';
    if (ext.enabled === false)
        return 'Disabled';
    return 'Unknown';
}

function resolveExtensionErrorText(ext) {
    if (!ext || typeof ext !== 'object')
        return '';
    const raw = ext.status?.errorText ?? ext.errorText ?? ext.error ?? '';
    return typeof raw === 'string' ? raw.trim() : String(raw).trim();
}

function formatExtensionSummaryLine(ext, homeDir) {
    const uuid = cleanScalar(resolveExtensionUuid(ext), 'unknown', homeDir);
    const version = cleanScalar(resolveExtensionVersion(ext), 'unknown', homeDir);
    const statusLabel = cleanScalar(resolveExtensionStatusLabel(ext), 'Unknown', homeDir);
    const errorText = resolveExtensionErrorText(ext);

    let line = `- \`${uuid}\` (${version}) — ${statusLabel}`;
    if (errorText) {
        const singleLineError = redactHomePaths(errorText, homeDir)
            .replace(/\r?\n+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (singleLineError)
            line += ` (${singleLineError})`;
    }
    return line;
}

function normalizeLogText(recentLogs, homeDir) {
    let raw = '';
    if (Array.isArray(recentLogs))
        raw = recentLogs.filter(line => line !== null && line !== undefined).join('\n');
    else if (typeof recentLogs === 'string')
        raw = recentLogs;

    const trimmed = redactHomePaths(raw, homeDir).trim();
    return trimmed;
}

function buildCodeFence(content) {
    let maxRun = 0;
    const matches = content.match(/`+/g);
    if (matches) {
        for (const run of matches) {
            if (run.length > maxRun)
                maxRun = run.length;
        }
    }
    return '`'.repeat(Math.max(3, maxRun + 1));
}

/**
 * Formats a clean, OPSEC-safe plain-text Markdown diagnostics report for Nomon Manager.
 * Automatically redacts home directory paths (`/home/<username>` or `homeDir`) to `~/`
 * across all metadata fields, error details, and log excerpts.
 *
 * @param {object} [params]
 * @param {string|null} [params.appVersion]
 * @param {string|null} [params.osName]
 * @param {string|null} [params.gnomeShellVersion]
 * @param {string|null} [params.sessionType]
 * @param {Array<object>|null} [params.extensions]
 * @param {object|null} [params.focusExtension]
 * @param {string|Array<string>|null} [params.recentLogs]
 * @param {string|null} [params.homeDir]
 * @returns {string}
 */
export function formatDiagnosticsReport({
    appVersion = null,
    osName = null,
    gnomeShellVersion = null,
    sessionType = null,
    extensions = null,
    focusExtension = null,
    recentLogs = null,
    homeDir = null,
} = {}) {
    const sections = [
        '## Nomon Manager Diagnostics',
        [
            '### System',
            `- **App Version:** ${cleanScalar(appVersion, 'Unknown', homeDir)}`,
            `- **OS:** ${cleanScalar(osName, 'Unknown', homeDir)}`,
            `- **GNOME Shell:** ${cleanScalar(gnomeShellVersion, 'Unavailable', homeDir)}`,
            `- **Session Type:** ${cleanScalar(sessionType, 'Unknown', homeDir)}`,
        ].join('\n'),
    ];

    if (focusExtension && typeof focusExtension === 'object') {
        const focusName = cleanScalar(
            resolveExtensionName(focusExtension) || resolveExtensionUuid(focusExtension),
            'Unknown',
            homeDir
        );
        const focusUuid = cleanScalar(resolveExtensionUuid(focusExtension), 'unknown', homeDir);
        const focusVersion = cleanScalar(resolveExtensionVersion(focusExtension), 'unknown', homeDir);
        const focusStatus = cleanScalar(resolveExtensionStatusLabel(focusExtension), 'Unknown', homeDir);
        const focusError = redactHomePaths(resolveExtensionErrorText(focusExtension), homeDir).trim();

        const focusLines = [
            '### Focused Extension',
            `- **Name:** ${focusName}`,
            `- **UUID:** \`${focusUuid}\``,
            `- **Version:** ${focusVersion}`,
            `- **Status:** ${focusStatus}`,
        ];
        if (focusError)
            focusLines.push(`- **Error:** ${focusError.replace(/\r?\n+/g, ' ')}`);
        sections.push(focusLines.join('\n'));
    }

    const extList = Array.isArray(extensions)
        ? extensions.filter(ext => ext && typeof ext === 'object')
        : [];
    const extLines = ['### Installed Nomon Extensions'];
    if (extList.length === 0) {
        extLines.push('- None detected.');
    } else {
        for (const ext of extList)
            extLines.push(formatExtensionSummaryLine(ext, homeDir));
    }
    sections.push(extLines.join('\n'));

    const logsText = normalizeLogText(recentLogs, homeDir);
    if (logsText) {
        const fence = buildCodeFence(logsText);
        sections.push([
            '### Recent Logs',
            `${fence}text`,
            logsText,
            fence,
        ].join('\n'));
    }

    return `${sections.join('\n\n')}\n`;
}
