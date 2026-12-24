#!/usr/bin/env node
/**
 * scripts/check-docs.mjs
 *
 * Zero-dependency static validator for docs/{index.html,app.js,styles.css,updates.json}.
 * Checks:
 *  - OPSEC rules (shared from scripts/updates-logic.mjs) and prohibited words
 *  - Static document.getElementById('...') references against docs/index.html IDs
 *  - Local ./ asset paths in docs/index.html and docs/styles.css
 *  - In-page #anchor links in docs/index.html
 *  - Security headers/links (CSP meta, referrer meta, target="_blank" noopener)
 *  - Offline web assets (no external http(s):// script/stylesheet/img/@import/fetch)
 *  - Dangerous DOM/JS sinks in docs/app.js (eval, new Function, document.write)
 *  - Parity between extension metadata.json files (shell-version + tracked UUIDs) and docs/index.html
 */

import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {fileURLToPath} from 'node:url';

import {OPSEC_RULES} from './updates-logic.mjs';

const PROHIBITED_WORD_PATTERN = /\b(?:g\x6fd|tanr[i\u0131])\b/i;

// Narrow, documented allowlist for legitimate public docs strings that would
// otherwise trigger generic email or home-path OPSEC patterns.
const DOCS_OPSEC_ALLOWLIST = [
    /\b[a-z0-9-]+@nomon\.local\b/g,
    /~\/\.local\/share\/nomon-focus\/sessions\.json/g,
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

export function validateDocs(rootDir) {
    const errors = [];
    const warnings = [];
    const stats = {
        domIdsChecked: 0,
        localAssetsChecked: 0,
        anchorsChecked: 0,
        extensionsChecked: 0,
    };

    const docsDir = path.join(rootDir, 'docs');
    const indexPath = path.join(docsDir, 'index.html');
    const appPath = path.join(docsDir, 'app.js');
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
    const appJs = fs.existsSync(appPath) ? fs.readFileSync(appPath, 'utf8') : '';
    const stylesCss = fs.existsSync(stylesPath) ? fs.readFileSync(stylesPath, 'utf8') : '';
    const htmlIds = collectHtmlIds(indexHtml);

    // 1. OPSEC and prohibited-word scan across docs/
    const docFiles = ['docs/index.html', 'docs/app.js', 'docs/styles.css', 'docs/updates.json'];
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
        const prohibited = PROHIBITED_WORD_PATTERN.exec(rawContent);
        if (prohibited)
            errors.push(`Prohibited word detected in ${relDoc}: ${prohibited[0].trim()}`);
    }

    // 2. Static DOM ID reference integrity (docs/app.js -> docs/index.html)
    if (appJs) {
        const getByIdRegex = /\bdocument\.getElementById\(\s*(['"])([^'"`]+)\1\s*\)/g;
        let match;
        while ((match = getByIdRegex.exec(appJs)) !== null) {
            const id = match[2];
            stats.domIdsChecked += 1;
            if (!htmlIds.has(id))
                errors.push(`Broken DOM reference in docs/app.js: document.getElementById('${id}') not found in docs/index.html.`);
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
    const hasCspMeta = metaTags.some(tag =>
        /\bhttp-equiv\s*=\s*(?:"Content-Security-Policy"|'Content-Security-Policy')/i.test(tag) &&
        /\bcontent\s*=\s*(?:"[^"]+"|'[^']+')/i.test(tag)
    );
    if (!hasCspMeta)
        errors.push('docs/index.html is missing a <meta http-equiv="Content-Security-Policy" content="..."> tag.');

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

    if (/\bfetch\s*\(\s*['"`](?:https?:)?\/\//i.test(appJs))
        errors.push('docs/app.js performs an external HTTP(S) or protocol-relative (//) fetch().');

    // 7. Dangerous DOM / code execution sinks and javascript: URLs in docs/
    const dangerousSinks = [
        {name: 'eval()', pattern: /\beval\s*\(/},
        {name: 'new Function()', pattern: /\bnew\s+Function\b/},
        {name: 'document.write()', pattern: /\bdocument\.write\s*\(/},
        {name: 'innerHTML', pattern: /\binnerHTML\b/},
        {name: 'insertAdjacentHTML', pattern: /\binsertAdjacentHTML\b/},
    ];
    for (const sink of dangerousSinks) {
        if (sink.pattern.test(appJs))
            errors.push(`Dangerous DOM/JS sink detected in docs/app.js: ${sink.name}`);
    }

    const javascriptUrlRegex = /\bjavascript\s*:/i;
    if (javascriptUrlRegex.test(indexHtml))
        errors.push('Dangerous javascript: URL detected in docs/index.html.');
    if (javascriptUrlRegex.test(appJs))
        errors.push('Dangerous javascript: URL detected in docs/app.js.');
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
    for (const metaPath of trackedMetaPaths) {
        try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            if (typeof meta.uuid === 'string' && meta.uuid.trim()) {
                stats.extensionsChecked += 1;
                if (!indexHtml.includes(meta.uuid.trim())) {
                    errors.push(
                        `Extension parity mismatch: tracked extension UUID "${meta.uuid.trim()}" ` +
                        `(${path.relative(rootDir, metaPath)}) is not listed in docs/index.html.`
                    );
                }
            }
        } catch {
            // Already reported above
        }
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
        `[OK] Validated docs/ (${result.stats.domIdsChecked} DOM IDs, ` +
        `${result.stats.localAssetsChecked} local assets, ` +
        `${result.stats.anchorsChecked} anchors, ` +
        `${result.stats.extensionsChecked} tracked extensions).`
    );
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint)
    main();
