/**
 * tests/gnome51Compat.test.js
 *
 * Regression tests for GNOME Shell 51.2 / GTK 4.24 / Libadwaita 1.10 compatibility:
 * 1. Globally unique Mutter keybinding names across all extensions (preventing
 *    simultaneous-enable collisions such as duplicate "toggle-shortcut" registrations).
 * 2. Properly escaped Pango markup ampersands (&amp;) in Adw.PreferencesGroup
 *    titles and descriptions across all extension prefs and GTK 4 tools.
 */

import {
    assert,
    assertEqual,
    describe,
    test,
} from './harness.js';

import {listDirectory, readTextFile} from '../shared/async.js';
import {AUTO_TILE_KEYBINDING_KEYS} from '../extensions/inset/logic/bspLayout.js';
import {TILE_KEYBINDING_KEYS} from '../extensions/inset/logic/insetGeometry.js';

const UNESCAPED_AMP_RE = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;

/**
 * Recursively collects all `.js` files under a directory using async I/O.
 *
 * @param {string} dirPath
 * @returns {Promise<string[]>}
 */
async function collectJsFiles(dirPath) {
    const entries = await listDirectory(dirPath);
    const files = [];
    for (const entry of entries) {
        const fullPath = `${dirPath}/${entry}`;
        if (entry.endsWith('.js')) {
            files.push(fullPath);
            continue;
        }
        if (!entry.includes('.')) {
            try {
                const nested = await collectJsFiles(fullPath);
                files.push(...nested);
            } catch {
                // Not a directory
            }
        }
    }
    return files;
}

/**
 * Extracts `new Adw.PreferencesGroup({ ... })` constructor option blocks with
 * balanced braces so nested expressions do not truncate or false-positive.
 *
 * @param {string} source
 * @returns {string[]}
 */
function extractPreferencesGroupOptionBlocks(source) {
    const blocks = [];
    const pattern = /new\s+Adw\.PreferencesGroup\s*\(\s*\{/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
        const startIdx = match.index + match[0].length - 1;
        let depth = 0;
        let inStr = '';
        let escaped = false;
        let endIdx = -1;

        for (let i = startIdx; i < source.length; i++) {
            const ch = source[i];
            if (inStr) {
                if (escaped)
                    escaped = false;
                else if (ch === '\\')
                    escaped = true;
                else if (ch === inStr)
                    inStr = '';
                continue;
            }
            if (ch === '\'' || ch === '"' || ch === '`') {
                inStr = ch;
                continue;
            }
            if (ch === '{') {
                depth += 1;
            } else if (ch === '}') {
                depth -= 1;
                if (depth === 0) {
                    endIdx = i;
                    break;
                }
            }
        }

        if (endIdx > startIdx)
            blocks.push(source.slice(startIdx, endIdx + 1));
    }
    return blocks;
}

/**
 * Resolves static string-constant bindings (`const NAME = 'value'`) in a JS file
 * and extracts the keybinding names passed to `Main.wm.addKeybinding(...)`.
 *
 * @param {string} source
 * @returns {string[]}
 */
function extractRegisteredKeybindingNames(source) {
    const stringConsts = new Map();
    for (const m of source.matchAll(/const\s+([A-Z0-9_]+)\s*=\s*['"]([^'"]+)['"]\s*;/g))
        stringConsts.set(m[1], m[2]);

    const keys = [];
    for (const m of source.matchAll(/Main\.wm\.addKeybinding\s*\(\s*([^,\s)]+)/g)) {
        const arg = m[1];
        if ((arg.startsWith('\'') && arg.endsWith('\'')) || (arg.startsWith('"') && arg.endsWith('"'))) {
            keys.push(arg.slice(1, -1));
        } else if (stringConsts.has(arg)) {
            keys.push(stringConsts.get(arg));
        }
    }
    return keys;
}

describe('GNOME Shell 51.2 / GTK 4.24 / Libadwaita 1.10 Compatibility', () => {
    test('all extensions register globally unique Mutter keybinding names backed by GSettings schemas', async () => {
        const extSlugs = (await listDirectory('extensions')).sort();
        const seenGlobalKeys = new Map();

        for (const slug of extSlugs) {
            let serviceFiles = [];
            try {
                serviceFiles = (await listDirectory(`extensions/${slug}/services`))
                    .filter(f => f.endsWith('.js'))
                    .sort();
            } catch {
                continue;
            }

            const extKeys = [];
            for (const file of serviceFiles) {
                const src = await readTextFile(`extensions/${slug}/services/${file}`);
                if (!src.includes('Main.wm.addKeybinding'))
                    continue;

                if (slug === 'inset' && file === 'insetKeybindingService.js') {
                    for (const entry of TILE_KEYBINDING_KEYS)
                        extKeys.push(entry.key);
                    for (const entry of AUTO_TILE_KEYBINDING_KEYS)
                        extKeys.push(entry.key);
                } else {
                    const extracted = extractRegisteredKeybindingNames(src);
                    assert(
                        extracted.length > 0,
                        `Could not statically resolve keybinding name(s) in extensions/${slug}/services/${file}`
                    );
                    extKeys.push(...extracted);
                }
            }

            if (extKeys.length === 0)
                continue;

            const schemaSrc = await readTextFile(
                `extensions/${slug}/schemas/org.gnome.shell.extensions.nomon-${slug}.gschema.xml`
            );

            for (const key of extKeys) {
                assert(
                    !seenGlobalKeys.has(key),
                    `Duplicate global Mutter keybinding "${key}" registered by both "${seenGlobalKeys.get(key)}" and "${slug}"`
                );
                seenGlobalKeys.set(key, slug);

                assert(
                    schemaSrc.includes(`<key name="${key}" type="as">`),
                    `Extension "${slug}" schema is missing <key name="${key}" type="as">`
                );
            }
        }

        // Verify expected globally unique toggle shortcuts for island, clip, and focus
        assertEqual(seenGlobalKeys.get('toggle-island-shortcut'), 'island');
        assertEqual(seenGlobalKeys.get('toggle-clip-shortcut'), 'clip');
        assertEqual(seenGlobalKeys.get('toggle-focus-shortcut'), 'focus');
        assert(!seenGlobalKeys.has('toggle-shortcut'), 'Bare "toggle-shortcut" must not be registered by any extension');
    });

    test('clip and focus preserve default accelerators and wire unique shortcut keys in prefs.js', async () => {
        const [clipSchema, clipPrefs, clipService, focusSchema, focusPrefs, focusService] = await Promise.all([
            readTextFile('extensions/clip/schemas/org.gnome.shell.extensions.nomon-clip.gschema.xml'),
            readTextFile('tools/manager/ui/settings/clipSettingsPage.js'),
            readTextFile('extensions/clip/services/clipKeybindingService.js'),
            readTextFile('extensions/focus/schemas/org.gnome.shell.extensions.nomon-focus.gschema.xml'),
            readTextFile('tools/manager/ui/settings/focusSettingsPage.js'),
            readTextFile('extensions/focus/services/focusKeybindingService.js'),
        ]);

        assert(
            /<key name="toggle-clip-shortcut" type="as">\s*<default>\['&lt;Super&gt;v'\]<\/default>/.test(clipSchema),
            'clip schema must declare toggle-clip-shortcut with default <Super>v'
        );
        assert(clipService.includes("'toggle-clip-shortcut'"), 'clipKeybindingService must use toggle-clip-shortcut');
        assert(clipPrefs.includes("'toggle-clip-shortcut'"), 'clip prefs.js must reference toggle-clip-shortcut');
        assert(!clipPrefs.includes("'toggle-shortcut'"), 'clip prefs.js must not reference bare toggle-shortcut');

        assert(
            /<key name="toggle-focus-shortcut" type="as">\s*<default>\['&lt;Super&gt;&lt;Alt&gt;f'\]<\/default>/.test(focusSchema),
            'focus schema must declare toggle-focus-shortcut with default <Super><Alt>f'
        );
        assert(focusService.includes("'toggle-focus-shortcut'"), 'focusKeybindingService must use toggle-focus-shortcut');
        assert(focusPrefs.includes("'toggle-focus-shortcut'"), 'focus prefs.js must reference toggle-focus-shortcut');
        assert(!focusPrefs.includes("'toggle-shortcut'"), 'focus prefs.js must not reference bare toggle-shortcut');
    });

    test('Adw.PreferencesGroup titles and descriptions escape ampersands for Pango markup', async () => {
        const extSlugs = (await listDirectory('extensions')).sort();
        const filesToCheck = [];

        for (const slug of extSlugs) {
            try {
                await readTextFile(`extensions/${slug}/prefs.js`);
                filesToCheck.push(`extensions/${slug}/prefs.js`);
            } catch {
                // Extension without prefs.js
            }
        }

        const [managerFiles, focusFiles] = await Promise.all([
            collectJsFiles('tools/manager'),
            collectJsFiles('tools/focus'),
        ]);
        filesToCheck.push(...managerFiles.sort(), ...focusFiles.sort());

        const violations = [];
        let checkedGroups = 0;

        for (const filePath of filesToCheck) {
            const src = await readTextFile(filePath);
            const blocks = extractPreferencesGroupOptionBlocks(src);
            for (const block of blocks) {
                checkedGroups += 1;
                for (const m of block.matchAll(/\b(title|description)\s*:\s*(['"`])((?:\\.|(?!\2)[\s\S])*?)\2/g)) {
                    const prop = m[1];
                    const value = m[3];
                    if (UNESCAPED_AMP_RE.test(value))
                        violations.push(`${filePath}: Adw.PreferencesGroup.${prop} has unescaped "&": ${value}`);
                }
            }
        }

        assert(checkedGroups > 0, 'Expected at least one Adw.PreferencesGroup declaration to be scanned');
        assertEqual(violations.length, 0, `Unescaped Pango ampersands found:\n${violations.join('\n')}`);
    });

    test('Adw.Toast instantiations with dynamic title text disable Pango markup (use_markup: false)', async () => {
        const extSlugs = (await listDirectory('extensions')).sort();
        const filesToCheck = [];

        for (const slug of extSlugs) {
            try {
                await readTextFile(`extensions/${slug}/prefs.js`);
                filesToCheck.push(`extensions/${slug}/prefs.js`);
            } catch {
                // Extension without prefs.js
            }
        }

        const [managerFiles, focusFiles] = await Promise.all([
            collectJsFiles('tools/manager'),
            collectJsFiles('tools/focus'),
        ]);
        filesToCheck.push('shared/prefsBridge.js', ...managerFiles.sort(), ...focusFiles.sort());

        const violations = [];
        let checkedDynamicToasts = 0;

        for (const filePath of filesToCheck) {
            const src = await readTextFile(filePath);
            for (const match of src.matchAll(/new\s+Adw\.Toast\s*\(\s*(\{[\s\S]*?\})\s*\)/g)) {
                const block = match[1];
                const titleMatch = block.match(/\btitle\s*:\s*([^,}\n]+)/);
                if (!titleMatch)
                    continue;

                const titleExpr = titleMatch[1].trim();
                const isStaticPlainLiteral =
                    (/^'[^']*'$/.test(titleExpr) || /^"[^"]*"$/.test(titleExpr)) &&
                    !titleExpr.includes('<') &&
                    !UNESCAPED_AMP_RE.test(titleExpr);

                if (!isStaticPlainLiteral) {
                    checkedDynamicToasts += 1;
                    if (!/\buse_markup\s*:\s*false\b/.test(block))
                        violations.push(`${filePath}: dynamic Adw.Toast missing use_markup: false -> ${block.trim()}`);
                }
            }
        }

        assert(checkedDynamicToasts >= 1, `Expected at least 1 dynamic Adw.Toast call, found ${checkedDynamicToasts}`);
        assertEqual(violations.length, 0, `Dynamic Adw.Toast calls missing use_markup: false:\n${violations.join('\n')}`);
    });

    test('no extension, shared module, or tool references removed Clutter geometry types (Point/Vertex/Rect/Size)', async () => {
        const [extFiles, sharedFiles, toolFiles] = await Promise.all([
            collectJsFiles('extensions'),
            collectJsFiles('shared'),
            collectJsFiles('tools'),
        ]);
        const allFiles = [...extFiles, ...sharedFiles, ...toolFiles].sort();
        const removedClutterRe = /\bClutter\.(?:Point|Vertex|Rect|Size)\b/;
        const violations = [];

        for (const filePath of allFiles) {
            const src = await readTextFile(filePath);
            // Strip line and block comments so explanatory comments do not false-positive
            const stripped = src
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/\/\/[^\n]*/g, '');
            const match = stripped.match(removedClutterRe);
            if (match)
                violations.push(`${filePath}: uses removed ${match[0]} (use actor.set_pivot_point(x, y) or Graphene types)`);
        }

        assert(allFiles.length > 0, 'Expected JavaScript source files under extensions/, shared/, and tools/');
        assertEqual(violations.length, 0, `Removed Clutter geometry types found:\n${violations.join('\n')}`);
    });
});
