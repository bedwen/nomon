/**
 * tests/managerCopyLint.test.js
 *
 * Static copy lint and unit-standardization guardrails for Nomon Manager
 * (`tools/manager/ui/`) and standalone Nomon Focus (`tools/focus/ui/`).
 *
 * Pure GLib/Gio file inspection — zero GTK/Adw/ATK dependencies.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {assert, describe, test} from './harness.js';

const ROOT_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();

const TARGET_UI_DIRS = [
    'tools/manager/ui',
    'tools/focus/ui',
];

const FORBIDDEN_PATTERNS = [
    {label: 'org.nomon.* service name', regex: /\borg\.nomon\.[A-Za-z0-9_.-]+/},
    {label: 'D-Bus', regex: /\bD-Bus\b/i},
    {label: 'Pure GJS', regex: /\bPure GJS\b/i},
    {label: 'udev', regex: /\budev\b/i},
    {label: 'CLI', regex: /\bCLI\b/},
    {label: 'JSON', regex: /\bJSON\b/},
    {label: 'hex value', regex: /\bhex values?\b/i},
    {label: 'Wayland', regex: /\bWayland\b/},
    {label: 'in pixels', regex: /\bin pixels\b/i},
    {label: '(Minutes)', regex: /\(Minutes\)/},
    {label: 'Minutes per', regex: /\bMinutes per\b/i},
    {label: 'nomon-touchpad group membership', regex: /\bnomon-touchpad group membership\b/i},
    {label: 'one-shot hardware probe', regex: /\bone-shot hardware probe\b/i},
];

// Technical allowlist for file chooser glob filters and MIME types
const ALLOWLISTED_LITERALS_BY_FILE = new Map([
    ['tools/manager/ui/dialogs.js', new Set([
        'JSON Files (*.json)',
        '*.json',
        'application/json',
    ])],
    ['tools/focus/ui/focusWindow.js', new Set([
        'JSON Files (*.json)',
        '*.json',
        'application/json',
    ])],
]);

function readRepoFile(relPath) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([ROOT_DIR, relPath]));
    const [, bytes] = file.load_contents(null);
    return new TextDecoder('utf-8').decode(bytes);
}

function collectJsFiles(relDir) {
    const results = [];
    const absDir = GLib.build_filenamev([ROOT_DIR, relDir]);
    const dir = Gio.File.new_for_path(absDir);
    if (!dir.query_exists(null))
        return results;

    const enumerator = dir.enumerate_children(
        'standard::name,standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null
    );
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        const childRel = `${relDir}/${name}`;
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
            results.push(...collectJsFiles(childRel));
        else if (name.endsWith('.js'))
            results.push(childRel);
    }
    enumerator.close(null);
    return results.sort();
}

/**
 * Extracts string literals (single-quoted, double-quoted, and template literal
 * static text segments) from JS source while skipping comments.
 *
 * @param {string} source
 * @returns {Array<{value: string, line: number}>}
 */
function extractStringLiterals(source) {
    const literals = [];
    const len = source.length;
    let i = 0;
    let line = 1;

    while (i < len) {
        const ch = source[i];
        const next = i + 1 < len ? source[i + 1] : '';

        if (ch === '\n') {
            line += 1;
            i += 1;
            continue;
        }

        // Single-line comment
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < len && source[i] !== '\n')
                i += 1;
            continue;
        }

        // Block comment
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < len) {
                if (source[i] === '\n')
                    line += 1;
                if (source[i] === '*' && source[i + 1] === '/') {
                    i += 2;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Single or double quoted string
        if (ch === '\'' || ch === '"') {
            const quote = ch;
            const startLine = line;
            i += 1;
            let buf = '';
            while (i < len && source[i] !== quote) {
                if (source[i] === '\\' && i + 1 < len) {
                    if (source[i + 1] === '\n')
                        line += 1;
                    buf += source[i] + source[i + 1];
                    i += 2;
                    continue;
                }
                if (source[i] === '\n')
                    line += 1;
                buf += source[i];
                i += 1;
            }
            if (i < len)
                i += 1;
            literals.push({value: buf, line: startLine});
            continue;
        }

        // Template literal (capture static text segments, skip ${...} expressions)
        if (ch === '`') {
            let segLine = line;
            i += 1;
            let buf = '';
            while (i < len && source[i] !== '`') {
                if (source[i] === '\\' && i + 1 < len) {
                    if (source[i + 1] === '\n')
                        line += 1;
                    buf += source[i] + source[i + 1];
                    i += 2;
                    continue;
                }
                if (source[i] === '$' && source[i + 1] === '{') {
                    if (buf.length > 0)
                        literals.push({value: buf, line: segLine});
                    buf = '';
                    i += 2;
                    let depth = 1;
                    while (i < len && depth > 0) {
                        if (source[i] === '\n')
                            line += 1;
                        else if (source[i] === '{')
                            depth += 1;
                        else if (source[i] === '}')
                            depth -= 1;
                        i += 1;
                    }
                    segLine = line;
                    continue;
                }
                if (source[i] === '\n')
                    line += 1;
                buf += source[i];
                i += 1;
            }
            if (buf.length > 0)
                literals.push({value: buf, line: segLine});
            if (i < len)
                i += 1;
            continue;
        }

        i += 1;
    }

    return literals;
}

describe('Nomon Manager & Focus UI Copy Lint', () => {
    test('UI files under tools/manager/ui/ and tools/focus/ui/ contain no raw developer jargon or inconsistent unit copy', () => {
        const files = TARGET_UI_DIRS.flatMap(dir => collectJsFiles(dir));
        assert(files.length > 0, 'Expected target UI files to be discovered');

        const violations = [];
        for (const relPath of files) {
            const source = readRepoFile(relPath);
            const allowlisted = ALLOWLISTED_LITERALS_BY_FILE.get(relPath);
            const literals = extractStringLiterals(source);

            for (const {value, line} of literals) {
                if (allowlisted?.has(value))
                    continue;
                for (const {label, regex} of FORBIDDEN_PATTERNS) {
                    if (regex.test(value))
                        violations.push(`${relPath}:${line} contains forbidden "${label}": ${JSON.stringify(value)}`);
                }
            }
        }

        assert(
            violations.length === 0,
            `Found ${violations.length} UI copy lint violation(s):\n  ${violations.join('\n  ')}`
        );
    });

    test('standardized (px) and (min) titles, technical allowlists, and Pango escaping are preserved', () => {
        const islandSrc = readRepoFile('tools/manager/ui/settings/islandSettingsPage.js');
        for (const expected of [
            "title: 'Top Margin (px)'",
            "title: 'Compact Width (px)'",
            "title: 'Compact Height (px)'",
            "title: 'Expanded Width (px)'",
        ])
            assert(islandSrc.includes(expected), `islandSettingsPage.js must include ${expected}`);

        const focusSettingsSrc = readRepoFile('tools/manager/ui/settings/focusSettingsPage.js');
        for (const expected of [
            "title: 'Focus Duration (min)'",
            "title: 'Short Break (min)'",
            "title: 'Long Break (min)'",
            "title: 'Prayer Buffer (min)'",
        ])
            assert(focusSettingsSrc.includes(expected), `focusSettingsPage.js must include ${expected}`);

        const hasTitle = (src, text) =>
            src.includes(`title: '${text}'`) || src.includes(`title: t('${text}')`);

        const salahSrc = readRepoFile('tools/manager/ui/settings/salahSettingsPage.js');
        for (const expected of [
            'Reminder Lead Time (min)',
            'Silent Mode Duration (min)',
            'Fine-Tuning Offsets (min)',
            'Reminders &amp; Notifications',
        ])
            assert(hasTitle(salahSrc, expected), `salahSettingsPage.js must include title '${expected}'`);

        const focusSetupSrc = readRepoFile('tools/focus/ui/focusSetupDialog.js');
        for (const expected of [
            'Focus Duration (min)',
            'Short Break (min)',
            'Long Break (min)',
            'Alerts &amp; Sound',
        ])
            assert(hasTitle(focusSetupSrc, expected), `focusSetupDialog.js must include title '${expected}'`);

        const depsSrc = readRepoFile('tools/manager/ui/dependencySection.js');
        assert(
            depsSrc.includes("title: 'Helper Tools &amp; Security Updates'"),
            'dependencySection.js must preserve &amp; escaping in Helper Tools &amp; Security Updates'
        );

        const fileSettingsSrc = readRepoFile('tools/manager/ui/settings/fileSettingsPage.js');
        assert(
            fileSettingsSrc.includes("title: 'Limits &amp; Updates'"),
            'fileSettingsPage.js must preserve &amp; escaping in Limits &amp; Updates'
        );

        const touchpadSrc = readRepoFile('tools/manager/ui/settings/touchpadSettingsPage.js');
        assert(
            touchpadSrc.includes('TOUCHPAD_UDEV_INSTALL_COMMAND'),
            'touchpadSettingsPage.js must keep copyable TOUCHPAD_UDEV_INSTALL_COMMAND intact'
        );

        const dialogsSrc = readRepoFile('tools/manager/ui/dialogs.js');
        assert(
            dialogsSrc.includes("jsonFilter.add_pattern('*.json')"),
            'dialogs.js must keep *.json file chooser filter intact'
        );

        const focusWindowSrc = readRepoFile('tools/focus/ui/focusWindow.js');
        assert(
            focusWindowSrc.includes("jsonFilter.add_pattern('*.json')"),
            'focusWindow.js must keep *.json file chooser filter intact'
        );
    });
});
