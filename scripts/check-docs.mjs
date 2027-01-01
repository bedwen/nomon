#!/usr/bin/env node
/**
 * scripts/check-docs.mjs
 *
 * Zero-dependency static validator for docs/{index.html,app.js,js/*.js,styles.css,updates.json}.
 * Checks:
 *  - OPSEC rules (shared from scripts/updates-logic.mjs) and prohibited words
 *  - ESM syntax and local relative import integrity across docs/app.js and docs/js/
 *  - Static document.getElementById('...') references against docs/index.html IDs
 *  - Local ./ asset paths in docs/index.html and docs/styles.css
 *  - In-page #anchor links in docs/index.html
 *  - Security headers/links (CSP meta, referrer meta, target="_blank" noopener)
 *  - Offline web assets (no external http(s):// script/stylesheet/img/@import/fetch)
 *  - Dangerous DOM/JS sinks in docs/app.js and docs/js/ (eval, new Function, document.write, innerHTML, etc.)
 *  - Parity between extension metadata.json files (shell-version, tracked UUIDs,
 *    install-ext checkboxes, MANAGER_EXTS, CORE_INSTALL_EXTS, ALL_INSTALL_EXTS) and docs/
 */

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';

import {OPSEC_RULES} from './updates-logic.mjs';

// Narrow, documented allowlist for legitimate public docs strings that would
// otherwise trigger generic email or home-path OPSEC patterns.
const DOCS_OPSEC_ALLOWLIST = [
    /\b[a-z0-9-]+@nomon\.local\b/g,
    /~\/\.local\/share\/nomon-focus\/sessions\.json/g,
    // Legitimate GNOME Text Editor demo subtitle in docs/index.html (<span>~/Documents</span>)
    /<span>~\/Documents<\/span>/g,
];

function stripAllowlistedDocTokens(text) {
    let cleaned = String(text ?? '');
    for (const pattern of DOCS_OPSEC_ALLOWLIST)
        cleaned = cleaned.replace(pattern, '');
    return cleaned;
}

function collectHtmlIds(html) {
    const ids = new Set();
    const idRegex = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
    let match;
    while ((match = idRegex.exec(html)) !== null) {
        const id = (match[1] ?? match[2] ?? '').trim();
        if (id)
            ids.add(id);
    }
    return ids;
}

function listTrackedExtensionMetaPaths(rootDir) {
    try {
        const out = execFileSync('git', ['ls-files', 'extensions/*/metadata.json'], {
            cwd: rootDir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        const files = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (files.length > 0)
            return files.map(rel => path.join(rootDir, rel));
    } catch {
        // Fallback to filesystem scan when not inside a git worktree
    }

    const extRoot = path.join(rootDir, 'extensions');
    if (!fs.existsSync(extRoot))
        return [];
    const found = [];
    for (const entry of fs.readdirSync(extRoot, {withFileTypes: true})) {
        if (!entry.isDirectory())
            continue;
        const metaPath = path.join(extRoot, entry.name, 'metadata.json');
        if (fs.existsSync(metaPath))
            found.push(metaPath);
    }
    return found;
}

function listAllExtensionMetaPaths(rootDir) {
    const extRoot = path.join(rootDir, 'extensions');
    if (!fs.existsSync(extRoot))
        return [];
    const found = [];
    for (const entry of fs.readdirSync(extRoot, {withFileTypes: true})) {
        if (!entry.isDirectory())
            continue;
        const metaPath = path.join(extRoot, entry.name, 'metadata.json');
        if (fs.existsSync(metaPath))
            found.push(metaPath);
    }
    return found.sort();
}

function stripQueryAndHash(rawRef) {
    return String(rawRef ?? '').split(/[?#]/, 1)[0];
}

function parseInstallExtCheckboxes(html) {
    const entries = new Map();
    const duplicates = [];
    const inputTags = html.match(/<input\b[^>]*>/gi) || [];

    for (const tag of inputTags) {
        if (!/\bname\s*=\s*(?:"install-ext"|'install-ext')/i.test(tag))
            continue;
        const valueMatch = /\bvalue\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
        const slug = (valueMatch ? (valueMatch[1] ?? valueMatch[2] ?? '') : '').trim();
        if (!slug)
            continue;
        const checked = /\bchecked(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?(?=[\s/>])/i.test(tag);
        if (entries.has(slug))
            duplicates.push(slug);
        else
            entries.set(slug, {slug, checked});
    }

    return {entries, duplicates};
}

function extractConstArrayBody(source, name) {
    const declRegex = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*\\[`);
    const match = declRegex.exec(source);
    if (!match)
        return null;

    const start = match.index + match[0].length;
    let depth = 1;
    let inStr = '';
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = start; i < source.length; i++) {
        const ch = source[i];
        const next = source[i + 1] ?? '';

        if (inLineComment) {
            if (ch === '\n')
                inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inStr) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === inStr) {
                inStr = '';
            }
            continue;
        }

        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') {
            inStr = ch;
            continue;
        }
        if (ch === '[') {
            depth += 1;
        } else if (ch === ']') {
            depth -= 1;
            if (depth === 0)
                return source.slice(start, i);
        }
    }

    return null;
}

function stripJsCommentsOutsideStrings(code) {
    let out = '';
    let inStr = '';
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < code.length; i++) {
        const ch = code[i];
        const next = code[i + 1] ?? '';

        if (inLineComment) {
            if (ch === '\n') {
                inLineComment = false;
                out += ch;
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inStr) {
            out += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === inStr) {
                inStr = '';
            }
            continue;
        }

        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`')
            inStr = ch;
        out += ch;
    }

    return out;
}

function extractConstStringArray(source, name, visited = new Set()) {
    if (visited.has(name))
        return null;
    const body = extractConstArrayBody(source, name);
    if (body === null)
        return null;

    visited.add(name);
    const cleaned = stripJsCommentsOutsideStrings(body);
    const items = [];
    const unresolved = [];

    for (const rawToken of cleaned.split(',')) {
        const token = rawToken.trim();
        if (!token)
            continue;
        const strMatch = /^(['"])([^'"]+)\1$/.exec(token);
        if (strMatch) {
            items.push(strMatch[2].trim());
            continue;
        }
        const spreadMatch = /^\.\.\.([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(token);
        if (spreadMatch) {
            const ref = extractConstStringArray(source, spreadMatch[1], new Set(visited));
            if (ref === null) {
                unresolved.push(token);
            } else {
                items.push(...ref.items);
                unresolved.push(...ref.unresolved);
            }
            continue;
        }
        unresolved.push(token);
    }

    return {items, unresolved};
}

function parseManagerExts(source) {
    const body = extractConstArrayBody(source, 'MANAGER_EXTS');
    if (body === null)
        return null;

    const entries = new Map();
    const duplicates = [];
    let braceDepth = 0;
    let objStart = -1;
    let inStr = '';
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        const next = body[i + 1] ?? '';

        if (inLineComment) {
            if (ch === '\n')
                inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inStr) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === inStr) {
                inStr = '';
            }
            continue;
        }

        if (ch === '/' && next === '/') {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlockComment = true;
            i += 1;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') {
            inStr = ch;
            continue;
        }

        if (ch === '{') {
            if (braceDepth === 0)
                objStart = i;
            braceDepth += 1;
        } else if (ch === '}') {
            braceDepth -= 1;
            if (braceDepth === 0 && objStart !== -1) {
                const objLiteral = body.slice(objStart, i + 1);
                const idMatch = /\bid\s*:\s*(['"])([^'"]+)\1/.exec(objLiteral);
                const uuidMatch = /\buuid\s*:\s*(['"])([^'"]+)\1/.exec(objLiteral);
                const enabledMatch = /\benabled\s*:\s*(true|false)\b/.exec(objLiteral);
                if (idMatch) {
                    const id = idMatch[2].trim();
                    const entry = {
                        id,
                        uuid: uuidMatch ? uuidMatch[2].trim() : null,
                        enabled: enabledMatch ? enabledMatch[1] === 'true' : null,
                    };
                    if (entries.has(id))
                        duplicates.push(id);
                    else
                        entries.set(id, entry);
                }
                objStart = -1;
            }
        }
    }

    return {entries, duplicates};
}

function listDocsJsModules(rootDir, docsDir) {
    const modules = [];
    const walk = dir => {
        if (!fs.existsSync(dir))
            return;
        const entries = fs.readdirSync(dir, {withFileTypes: true})
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (entry.isFile() && entry.name.endsWith('.js')) {
                const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
                modules.push({
                    relPath,
                    fullPath,
                    content: fs.readFileSync(fullPath, 'utf8'),
                });
            }
        }
    };
    walk(docsDir);
    return modules;
}

function validateSlugListParity(errors, label, parsed, expectedSlugs, sourceLabel = 'docs/app.js') {
    if (parsed === null) {
        errors.push(`Extension parity mismatch: ${sourceLabel} is missing ${label} declaration.`);
        return;
    }
    if (parsed.unresolved.length > 0) {
        errors.push(
            `Extension parity mismatch: ${sourceLabel} ${label} contains unrecognized entries: ${parsed.unresolved.join(', ')}.`
        );
    }

    const seen = new Set();
    const expectedSet = new Set(expectedSlugs);
    for (const slug of parsed.items) {
        if (seen.has(slug))
            errors.push(`Extension parity mismatch: duplicate "${slug}" in ${sourceLabel} ${label}.`);
        seen.add(slug);
        if (!expectedSet.has(slug))
            errors.push(`Extension parity mismatch: unexpected "${slug}" in ${sourceLabel} ${label}.`);
    }

    for (const slug of expectedSlugs) {
        if (!seen.has(slug))
            errors.push(`Extension parity mismatch: missing "${slug}" in ${sourceLabel} ${label}.`);
    }
}

export function validateDocs(rootDir) {
    const errors = [];
    const warnings = [];
    const stats = {
        domIdsChecked: 0,
        localAssetsChecked: 0,
        anchorsChecked: 0,
        extensionsChecked: 0,
        jsModulesChecked: 0,
    };

    const docsDir = path.join(rootDir, 'docs');
    const indexPath = path.join(docsDir, 'index.html');
    const stylesPath = path.join(docsDir, 'styles.css');

    if (!fs.existsSync(indexPath)) {
        return {
            valid: false,
            errors: ['Missing docs/index.html'],
            warnings,
            stats,
        };
    }

    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    const jsModules = listDocsJsModules(rootDir, docsDir);
    stats.jsModulesChecked = jsModules.length;
    const stylesCss = fs.existsSync(stylesPath) ? fs.readFileSync(stylesPath, 'utf8') : '';
    const htmlIds = collectHtmlIds(indexHtml);

    // 1. OPSEC and prohibited-word scan across docs/
    const docFiles = [
        'docs/index.html',
        'docs/styles.css',
        'docs/updates.json',
        'docs/updates-archive.json',
        ...jsModules.map(mod => mod.relPath),
    ];
    for (const relDoc of docFiles) {
        const fullPath = path.join(rootDir, relDoc);
        if (!fs.existsSync(fullPath))
            continue;
        const rawContent = fs.readFileSync(fullPath, 'utf8');
        const sanitized = stripAllowlistedDocTokens(rawContent);
        for (const rule of OPSEC_RULES) {
            const match = rule.pattern.exec(sanitized);
            if (match)
                errors.push(`OPSEC violation (${rule.name}) in ${relDoc}: ${match[0].trim()}`);
        }
    }

    // 2. Static DOM ID reference integrity, ESM syntax, and local module imports (docs/**/*.js -> docs/index.html)
    const entryModuleMatch = /<script\b[^>]*\btype\s*=\s*(?:"module"|'module')[^>]*\bsrc\s*=\s*(?:"(\.\/app\.js(?:\?[^"]*)?)"|'(\.\/app\.js(?:\?[^']*)?)')|<script\b[^>]*\bsrc\s*=\s*(?:"(\.\/app\.js(?:\?[^"]*)?)"|'(\.\/app\.js(?:\?[^']*)?)')[^>]*\btype\s*=\s*(?:"module"|'module')/i.exec(indexHtml);
    const entryModuleSrc = entryModuleMatch
        ? (entryModuleMatch[1] ?? entryModuleMatch[2] ?? entryModuleMatch[3] ?? entryModuleMatch[4] ?? '')
        : '';
    const entryVersionMatch = /\?v=(\d+)$/.exec(entryModuleSrc);
    const expectedModuleVersion = entryVersionMatch ? entryVersionMatch[1] : null;

    const getByIdRegex = /\bdocument\.getElementById\(\s*(['"])([^'"`]+)\1\s*\)/g;
    const esmImportRegex = /\b(?:import|export)\b[^;'"]*?\bfrom\s*(['"])([^'"]+)\1|\bimport\s*\(\s*(['"])([^'"]+)\3\s*\)|\bimport\s+(['"])([^'"]+)\5/g;
    for (const mod of jsModules) {
        try {
            execFileSync(process.execPath, ['--input-type=module', '--check'], {
                input: mod.content,
                stdio: ['pipe', 'pipe', 'pipe'],
            });
        } catch (err) {
            const detail = err.stderr ? String(err.stderr).trim().split(/\r?\n/)[0] : err.message;
            errors.push(`JavaScript ESM syntax error in ${mod.relPath}: ${detail}`);
        }

        const codeWithoutComments = stripJsCommentsOutsideStrings(mod.content);
        let importMatch;
        esmImportRegex.lastIndex = 0;
        while ((importMatch = esmImportRegex.exec(codeWithoutComments)) !== null) {
            const spec = (importMatch[2] ?? importMatch[4] ?? importMatch[6] ?? '').trim();
            if (!spec)
                continue;
            const cleanSpec = stripQueryAndHash(spec);
            if (!cleanSpec.startsWith('./') && !cleanSpec.startsWith('../')) {
                errors.push(`Disallowed non-relative ES module import in ${mod.relPath}: "${spec}"`);
                continue;
            }
            const resolved = path.resolve(path.dirname(mod.fullPath), cleanSpec);
            const relFromDocs = path.relative(docsDir, resolved);
            if (relFromDocs.startsWith('..') || path.isAbsolute(relFromDocs)) {
                errors.push(`ES module import escapes docs/ in ${mod.relPath}: "${spec}"`);
                continue;
            }
            if (!fs.existsSync(resolved))
                errors.push(`Missing local ES module imported in ${mod.relPath}: "${spec}"`);

            const specVersionMatch = /\?v=(\d+)$/.exec(spec);
            const actualVersion = specVersionMatch ? specVersionMatch[1] : null;
            if (expectedModuleVersion !== null) {
                if (actualVersion !== expectedModuleVersion) {
                    errors.push(
                        `Cache-busting ?v= mismatch in ${mod.relPath}: "${spec}" must use "?v=${expectedModuleVersion}" to match docs/index.html (${entryModuleSrc}).`
                    );
                }
            } else if (actualVersion !== null) {
                errors.push(
                    `Inconsistent cache-busting ?v=${actualVersion} in ${mod.relPath}: "${spec}" has a version query param while docs/index.html loads ./app.js without ?v=.`
                );
            }
        }

        getByIdRegex.lastIndex = 0;
        let idMatch;
        while ((idMatch = getByIdRegex.exec(mod.content)) !== null) {
            const id = idMatch[2];
            stats.domIdsChecked += 1;
            if (!htmlIds.has(id))
                errors.push(`Broken DOM reference in ${mod.relPath}: document.getElementById('${id}') not found in docs/index.html.`);
        }
    }

    // 3. Local ./ asset existence in docs/index.html and docs/styles.css
    const checkedAssets = new Set();
    const htmlLocalAssetRegex = /\b(?:src|href)\s*=\s*(?:"(\.\/[^"]+)"|'(\.\/[^']+)')/gi;
    let match;
    while ((match = htmlLocalAssetRegex.exec(indexHtml)) !== null) {
        const ref = match[1] ?? match[2] ?? '';
        const clean = stripQueryAndHash(ref);
        if (!clean || checkedAssets.has(clean))
            continue;
        checkedAssets.add(clean);
        stats.localAssetsChecked += 1;
        const resolved = path.resolve(docsDir, clean);
        if (!fs.existsSync(resolved))
            errors.push(`Missing local asset referenced in docs/index.html: ${ref}`);
    }

    const cssLocalAssetRegex = /url\(\s*(?:"(\.\/[^"]+)"|'(\.\/[^']+)'|(\.\/[^)\s]+))\s*\)/gi;
    while ((match = cssLocalAssetRegex.exec(stylesCss)) !== null) {
        const ref = match[1] ?? match[2] ?? match[3] ?? '';
        const clean = stripQueryAndHash(ref);
        if (!clean || checkedAssets.has(clean))
            continue;
        checkedAssets.add(clean);
        stats.localAssetsChecked += 1;
        const resolved = path.resolve(docsDir, clean);
        if (!fs.existsSync(resolved))
            errors.push(`Missing local asset referenced in docs/styles.css: ${ref}`);
    }

    // 4. In-page #anchor links in docs/index.html
    const anchorRegex = /\bhref\s*=\s*(?:"(#[^"]+)"|'(#[^']+)')/gi;
    while ((match = anchorRegex.exec(indexHtml)) !== null) {
        const href = match[1] ?? match[2] ?? '';
        const targetId = href.slice(1);
        if (!targetId)
            continue;
        stats.anchorsChecked += 1;
        if (!htmlIds.has(targetId))
            errors.push(`Broken anchor link in docs/index.html: href="${href}" has no matching id="${targetId}".`);
    }

    // 5. Security headers (CSP, referrer) and target="_blank" rel="noopener"
    const metaTags = indexHtml.match(/<meta\b[^>]*>/gi) || [];
    const cspMeta = metaTags.find(tag =>
        /\bhttp-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(tag)
    );
    const cspContentMatch = cspMeta
        ? cspMeta.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
        : null;
    const cspContent = (cspContentMatch ? (cspContentMatch[1] ?? cspContentMatch[2] ?? '') : '').trim();
    if (!cspMeta || !cspContent) {
        errors.push('docs/index.html is missing a <meta http-equiv="Content-Security-Policy" content="..."> tag.');
    } else {
        if (/'unsafe-inline'/i.test(cspContent))
            errors.push("docs/index.html Content-Security-Policy must not allow 'unsafe-inline'.");
        if (/'unsafe-eval'/i.test(cspContent))
            errors.push("docs/index.html Content-Security-Policy must not allow 'unsafe-eval'.");
        const directives = cspContent.split(';').map(d => d.trim()).filter(Boolean);
        for (const directive of directives) {
            const tokens = directive.split(/\s+/).slice(1);
            if (tokens.some(token => token.includes('*'))) {
                errors.push(`docs/index.html Content-Security-Policy must not use wildcard (*) in directive: ${directive}`);
                break;
            }
        }
    }

    const referrerMeta = metaTags.find(tag =>
        /\bname\s*=\s*(?:"referrer"|'referrer')/i.test(tag)
    );
    if (!referrerMeta) {
        warnings.push('docs/index.html does not declare a <meta name="referrer" content="no-referrer"> tag.');
    } else if (/\bcontent\s*=\s*(?:"unsafe-url"|'unsafe-url')/i.test(referrerMeta)) {
        errors.push(`docs/index.html uses an unsafe referrer policy: ${referrerMeta}`);
    }

    const anchorTags = indexHtml.match(/<a\b[^>]*>/gi) || [];
    for (const tag of anchorTags) {
        if (/\btarget\s*=\s*(?:"_blank"|'_blank')/i.test(tag)) {
            const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
            const relTokens = (relMatch ? (relMatch[1] ?? relMatch[2] ?? '') : '')
                .toLowerCase()
                .split(/\s+/)
                .filter(Boolean);
            if (!relTokens.includes('noopener'))
                errors.push(`docs/index.html has target="_blank" link without rel="noopener": ${tag}`);
        }
    }

    // 6. Offline web resource guard (no external http(s):// or protocol-relative // script, stylesheet, img, @import, or fetch)
    const externalScriptRegex = /<script\b[^>]*\bsrc\s*=\s*(?:"https?:\/\/[^"]+"|'https?:\/\/[^']+')/i;
    if (externalScriptRegex.test(indexHtml))
        errors.push('docs/index.html loads an external HTTP(S) script resource.');

    const externalStylesheetRegex = /<link\b[^>]*\brel\s*=\s*(?:"[^"]*stylesheet[^"]*"|'[^']*stylesheet[^']*')[^>]*\bhref\s*=\s*(?:"https?:\/\/[^"]+"|'https?:\/\/[^']+')/i;
    const externalStylesheetRevRegex = /<link\b[^>]*\bhref\s*=\s*(?:"https?:\/\/[^"]+"|'https?:\/\/[^']+')[^>]*\brel\s*=\s*(?:"[^"]*stylesheet[^"]*"|'[^']*stylesheet[^']*')/i;
    if (externalStylesheetRegex.test(indexHtml) || externalStylesheetRevRegex.test(indexHtml))
        errors.push('docs/index.html loads an external HTTP(S) stylesheet.');

    const externalImgRegex = /<img\b[^>]*\bsrc\s*=\s*(?:"https?:\/\/[^"]+"|'https?:\/\/[^']+')/i;
    if (externalImgRegex.test(indexHtml))
        errors.push('docs/index.html loads an external HTTP(S) image resource.');

    const protocolRelativeHtmlRegex = /\b(?:src|href)\s*=\s*(?:"\/\/[^"]*"|'\/\/[^']*')/i;
    if (protocolRelativeHtmlRegex.test(indexHtml))
        errors.push('docs/index.html references a protocol-relative (//) external resource.');

    if (/@import\s+(?:url\s*\(\s*)?["']?(?:https?:)?\/\//i.test(stylesCss) || /url\(\s*["']?(?:https?:)?\/\//i.test(stylesCss))
        errors.push('docs/styles.css references an external HTTP(S) or protocol-relative (//) resource.');

    for (const mod of jsModules) {
        if (/\bfetch\s*\(\s*['"`](?:https?:)?\/\//i.test(mod.content))
            errors.push(`${mod.relPath} performs an external HTTP(S) or protocol-relative (//) fetch().`);
    }

    // 7. Dangerous DOM / code execution sinks and javascript: URLs in docs/
    const dangerousSinks = [
        {name: 'eval()', pattern: /\beval\s*\(/},
        {name: 'new Function()', pattern: /\bnew\s+Function\b/},
        {name: 'document.write()', pattern: /\bdocument\.write\s*\(/},
        {name: 'innerHTML', pattern: /\binnerHTML\b/},
        {name: 'outerHTML', pattern: /\bouterHTML\b/},
        {name: 'insertAdjacentHTML', pattern: /\binsertAdjacentHTML\b/},
        {name: 'srcdoc', pattern: /\bsrcdoc\b/},
        {name: 'createContextualFragment', pattern: /\bcreateContextualFragment\b/},
    ];
    for (const mod of jsModules) {
        for (const sink of dangerousSinks) {
            if (sink.pattern.test(mod.content))
                errors.push(`Dangerous DOM/JS sink detected in ${mod.relPath}: ${sink.name}`);
        }
    }

    const javascriptUrlRegex = /\bjavascript\s*:/i;
    if (javascriptUrlRegex.test(indexHtml))
        errors.push('Dangerous javascript: URL detected in docs/index.html.');
    for (const mod of jsModules) {
        if (javascriptUrlRegex.test(mod.content))
            errors.push(`Dangerous javascript: URL detected in ${mod.relPath}.`);
    }
    if (javascriptUrlRegex.test(stylesCss))
        errors.push('Dangerous javascript: URL detected in docs/styles.css.');

    // 8. Extension metadata.json shell-version and tracked UUID parity
    const allMetaPaths = listAllExtensionMetaPaths(rootDir);
    const declaredVersions = new Set();
    for (const metaPath of allMetaPaths) {
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (Array.isArray(meta['shell-version'])) {
                for (const v of meta['shell-version'])
                    declaredVersions.add(String(v));
            }
        } catch (err) {
            errors.push(`Failed to parse ${path.relative(rootDir, metaPath)}: ${err.message}`);
        }
    }

    if (declaredVersions.size > 0) {
        const sorted = Array.from(declaredVersions).sort((a, b) => Number(a) - Number(b));
        const minVer = sorted[0];
        const maxVer = sorted[sorted.length - 1];
        const rangePattern = sorted.length > 1
            ? new RegExp(`GNOME\\s+Shell\\s+${minVer}\\s*(?:[\u2013\u2014-]|or|and)\\s*${maxVer}`, 'i')
            : new RegExp(`GNOME\\s+Shell\\s+${minVer}\\b`, 'i');
        if (!rangePattern.test(indexHtml)) {
            errors.push(
                `Shell-version parity mismatch: extensions declare [${sorted.join(', ')}] ` +
                `but docs/index.html does not advertise GNOME Shell ${minVer}${sorted.length > 1 ? `\u2013${maxVer}` : ''}.`
            );
        }

        const shellMentions = indexHtml.matchAll(/GNOME\s+Shell\s+(\d+)(?:\s*(?:[\u2013\u2014-]|or|and)\s*(\d+))?/gi);
        for (const m of shellMentions) {
            if (m[1] && !declaredVersions.has(m[1]))
                errors.push(`Shell-version parity mismatch: docs/index.html mentions GNOME Shell ${m[1]}, not in extensions/*/metadata.json [${sorted.join(', ')}].`);
            if (m[2] && !declaredVersions.has(m[2]))
                errors.push(`Shell-version parity mismatch: docs/index.html mentions GNOME Shell ${m[2]}, not in extensions/*/metadata.json [${sorted.join(', ')}].`);
        }
    }

    const trackedMetaPaths = listTrackedExtensionMetaPaths(rootDir);
    const trackedExtensions = [];
    for (const metaPath of trackedMetaPaths) {
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            const slug = path.basename(path.dirname(metaPath));
            const uuid = typeof meta.uuid === 'string' ? meta.uuid.trim() : '';
            const experimental = meta.experimental === true;
            if (uuid) {
                stats.extensionsChecked += 1;
                trackedExtensions.push({
                    slug,
                    uuid,
                    experimental,
                    relPath: path.relative(rootDir, metaPath),
                });
                if (!indexHtml.includes(uuid)) {
                    errors.push(
                        `Extension parity mismatch: tracked extension UUID "${uuid}" ` +
                        `(${path.relative(rootDir, metaPath)}) is not listed in docs/index.html.`
                    );
                }
            }
        } catch {
            // Already reported above
        }
    }

    if (trackedExtensions.length > 0) {
        const trackedBySlug = new Map(trackedExtensions.map(ext => [ext.slug, ext]));

        // 8a. docs/index.html input[name="install-ext"] checkbox parity
        const {entries: checkboxes, duplicates: duplicateCheckboxes} = parseInstallExtCheckboxes(indexHtml);
        for (const dup of duplicateCheckboxes)
            errors.push(`Extension parity mismatch: duplicate install-ext checkbox for "${dup}" in docs/index.html.`);

        for (const ext of trackedExtensions) {
            const box = checkboxes.get(ext.slug);
            if (!box) {
                errors.push(
                    `Extension parity mismatch: missing install-ext checkbox for "${ext.slug}" ` +
                    `(${ext.relPath}) in docs/index.html.`
                );
                continue;
            }
            const expectedChecked = !ext.experimental;
            if (box.checked !== expectedChecked) {
                errors.push(
                    `Extension parity mismatch: install-ext checkbox for "${ext.slug}" in docs/index.html ` +
                    `should be ${expectedChecked ? 'checked (core)' : 'unchecked (experimental)'}.`
                );
            }
        }

        for (const slug of checkboxes.keys()) {
            if (!trackedBySlug.has(slug)) {
                errors.push(
                    `Extension parity mismatch: unknown install-ext checkbox "${slug}" in docs/index.html ` +
                    `has no matching tracked extensions/${slug}/metadata.json.`
                );
            }
        }

        // 8b. docs/**/*.js MANAGER_EXTS, CORE_INSTALL_EXTS, and ALL_INSTALL_EXTS parity
        let managerExts = null;
        let managerExtsSource = 'docs/app.js';
        for (const mod of jsModules) {
            const parsed = parseManagerExts(mod.content);
            if (parsed !== null) {
                managerExts = parsed;
                managerExtsSource = mod.relPath;
                break;
            }
        }
        if (managerExts === null) {
            errors.push(`Extension parity mismatch: ${managerExtsSource} is missing MANAGER_EXTS declaration.`);
        } else {
            for (const dup of managerExts.duplicates)
                errors.push(`Extension parity mismatch: duplicate MANAGER_EXTS entry "${dup}" in ${managerExtsSource}.`);

            for (const ext of trackedExtensions) {
                const entry = managerExts.entries.get(ext.slug);
                if (!entry) {
                    errors.push(
                        `Extension parity mismatch: missing "${ext.slug}" in ${managerExtsSource} MANAGER_EXTS.`
                    );
                    continue;
                }
                if (entry.uuid !== ext.uuid) {
                    errors.push(
                        `Extension parity mismatch: MANAGER_EXTS entry "${ext.slug}" has uuid "${entry.uuid}" ` +
                        `(expected "${ext.uuid}").`
                    );
                }
                const expectedEnabled = !ext.experimental;
                if (entry.enabled !== expectedEnabled) {
                    errors.push(
                        `Extension parity mismatch: MANAGER_EXTS entry "${ext.slug}" has enabled=${entry.enabled} ` +
                        `(expected ${expectedEnabled}).`
                    );
                }
            }

            for (const id of managerExts.entries.keys()) {
                if (!trackedBySlug.has(id)) {
                    errors.push(
                        `Extension parity mismatch: unknown MANAGER_EXTS entry "${id}" in ${managerExtsSource} ` +
                        `has no matching tracked extensions/${id}/metadata.json.`
                    );
                }
            }
        }

        const expectedCoreSlugs = trackedExtensions
            .filter(ext => !ext.experimental)
            .map(ext => ext.slug);
        const expectedAllSlugs = trackedExtensions.map(ext => ext.slug);

        const findSlugList = name => {
            for (const mod of jsModules) {
                const parsed = extractConstStringArray(mod.content, name);
                if (parsed !== null)
                    return {parsed, source: mod.relPath};
            }
            return {parsed: null, source: 'docs/app.js'};
        };

        const coreList = findSlugList('CORE_INSTALL_EXTS');
        const allList = findSlugList('ALL_INSTALL_EXTS');

        validateSlugListParity(
            errors,
            'CORE_INSTALL_EXTS',
            coreList.parsed,
            expectedCoreSlugs,
            coreList.source
        );
        validateSlugListParity(
            errors,
            'ALL_INSTALL_EXTS',
            allList.parsed,
            expectedAllSlugs,
            allList.source
        );

        // 8c. #suite showcase card presence for all tracked extensions
        const suiteMatch = /<section\b[^>]*\bid\s*=\s*(?:"suite"|'suite')[^>]*>([\s\S]*?)<\/section>/i.exec(indexHtml);
        if (suiteMatch) {
            const suiteHeadings = new Set();
            const h3Regex = /<h3\b[^>]*>([\s\S]*?)<\/h3>/gi;
            let h3Match;
            while ((h3Match = h3Regex.exec(suiteMatch[1])) !== null) {
                const plain = h3Match[1].replace(/<[^>]*>/g, ' ').trim();
                const firstWord = plain.split(/\s+/)[0]?.toLowerCase() || '';
                if (firstWord)
                    suiteHeadings.add(firstWord);
            }
            for (const ext of trackedExtensions) {
                if (!suiteHeadings.has(ext.slug)) {
                    errors.push(
                        `Extension parity mismatch: missing showcase card for "${ext.slug}" in docs/index.html #suite.`
                    );
                }
            }
        }

        // 8d. MANAGER_SETTINGS_DEFS coverage for all tracked extensions
        let settingsDefsBody = null;
        let settingsDefsSource = 'docs/js/presets.js';
        for (const mod of jsModules) {
            const defsMatch = /\bMANAGER_SETTINGS_DEFS\s*=\s*\{([\s\S]*?)\n\};/.exec(mod.content);
            if (defsMatch) {
                settingsDefsBody = defsMatch[1];
                settingsDefsSource = mod.relPath;
                break;
            }
        }
        if (settingsDefsBody !== null) {
            for (const ext of trackedExtensions) {
                const keyRe = new RegExp(`\\b${ext.slug}\\s*:\\s*\\[`);
                if (!keyRe.test(settingsDefsBody)) {
                    errors.push(
                        `Extension parity mismatch: missing MANAGER_SETTINGS_DEFS.${ext.slug} in ${settingsDefsSource}.`
                    );
                }
            }
        }

        // 8e. scripts/install.sh CORE_SLUGS parity with tracked core extensions
        const installShPath = path.join(rootDir, 'scripts', 'install.sh');
        if (fs.existsSync(installShPath)) {
            const installShSrc = fs.readFileSync(installShPath, 'utf8');
            const coreSlugsMatch = /\bCORE_SLUGS\s*=\s*\(([^)]*)\)/.exec(installShSrc);
            const parsedCoreSlugs = coreSlugsMatch
                ? {
                    items: coreSlugsMatch[1].trim().split(/\s+/).filter(Boolean),
                    unresolved: [],
                }
                : null;
            validateSlugListParity(
                errors,
                'CORE_SLUGS',
                parsedCoreSlugs,
                expectedCoreSlugs,
                'scripts/install.sh'
            );
        }
    }

    // 9. Standalone install block must not rely on a local ./scripts/install.sh path
    if (/\.\/scripts\/install\.sh\b/.test(indexHtml)) {
        errors.push(
            'Standalone install parity error: docs/index.html must not rely on a local ./scripts/install.sh path.'
        );
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
        stats,
    };
}

function main() {
    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const rootDir = path.resolve(process.argv[2] || path.join(scriptDir, '..'));
    const result = validateDocs(rootDir);

    for (const warn of result.warnings)
        console.warn(`[WARN] ${warn}`);

    if (!result.valid) {
        for (const err of result.errors)
            console.error(`[ERROR] ${err}`);
        process.exit(1);
    }

    console.log(
        `[OK] Validated docs/ (${result.stats.jsModulesChecked} JS modules, ` +
        `${result.stats.domIdsChecked} DOM IDs, ` +
        `${result.stats.localAssetsChecked} local assets, ` +
        `${result.stats.anchorsChecked} anchors, ` +
        `${result.stats.extensionsChecked} tracked extensions).`
    );
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint)
    main();
