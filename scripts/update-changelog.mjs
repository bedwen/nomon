#!/usr/bin/env node
/**
 * scripts/update-changelog.mjs
 *
 * Deterministic CLI for validating and updating docs/updates.json from merged
 * pull request metadata. Zero third-party dependencies.
 *
 * Usage:
 *   node scripts/update-changelog.mjs --validate [docs/updates.json]
 *   node scripts/update-changelog.mjs --apply \
 *     --updates docs/updates.json \
 *     --date YYYY-MM-DD \
 *     --pr-title "PR title" \
 *     --pr-body-file /path/to/body.txt \
 *     --files-file /path/to/files.txt
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
    isInternalOnlyChange,
    isValidIsoDate,
    parseReleaseNotes,
    upsertUpdateEntries,
    validateUpdatesData,
} from './updates-logic.mjs';

function parseArgs(argv) {
    const args = {_: []};
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token.startsWith('--')) {
            const key = token.slice(2);
            const next = argv[i + 1];
            if (next !== undefined && !next.startsWith('--')) {
                args[key] = next;
                i += 1;
            } else {
                args[key] = true;
            }
        } else {
            args._.push(token);
        }
    }
    return args;
}

function readJsonFile(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
}

function runValidate(targetPath) {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
        console.error(`[ERROR] Updates file not found: ${resolved}`);
        process.exit(1);
    }

    let data;
    try {
        data = readJsonFile(resolved);
    } catch (err) {
        console.error(`[ERROR] Failed to parse JSON in ${resolved}: ${err.message}`);
        process.exit(1);
    }

    const result = validateUpdatesData(data);
    if (!result.valid) {
        console.error(`[ERROR] Validation failed for ${targetPath}:`);
        for (const err of result.errors)
            console.error(`  - ${err}`);
        process.exit(1);
    }

    console.log(`[OK] Validated ${data.length} update entries in ${targetPath}.`);
}

function runApply(args) {
    const updatesPath = path.resolve(
        typeof args.updates === 'string' ? args.updates : 'docs/updates.json'
    );
    const date = typeof args.date === 'string'
        ? args.date.trim()
        : new Date().toISOString().slice(0, 10);

    if (!isValidIsoDate(date)) {
        console.error(`[ERROR] Invalid --date value: ${date} (expected YYYY-MM-DD)`);
        process.exit(1);
    }

    let changedFiles = [];
    if (typeof args['files-file'] === 'string') {
        const rawFiles = fs.readFileSync(args['files-file'], 'utf8');
        changedFiles = rawFiles.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    } else if (typeof args.files === 'string') {
        changedFiles = args.files.split(',').map(s => s.trim()).filter(Boolean);
    }

    if (isInternalOnlyChange(changedFiles)) {
        console.log('[SKIP] Pull request only modified internal paths (tests/, scripts/, .github/, docs/).');
        return;
    }

    let prBody = '';
    if (typeof args['pr-body-file'] === 'string')
        prBody = fs.readFileSync(args['pr-body-file'], 'utf8');
    else if (typeof args['pr-body'] === 'string')
        prBody = args['pr-body'];

    const prTitle = typeof args['pr-title'] === 'string' ? args['pr-title'] : '';
    const rawPrNumber = typeof args['pr-number'] === 'string' ? Number.parseInt(args['pr-number'], 10) : NaN;
    const prNumber = Number.isInteger(rawPrNumber) && rawPrNumber > 0 ? rawPrNumber : undefined;
    const notes = parseReleaseNotes(prBody, {prTitle, changedFiles});
    if (notes.length === 0) {
        console.log('[SKIP] No non-empty ## Release Note section found in pull request description.');
        return;
    }

    const existing = fs.existsSync(updatesPath) ? readJsonFile(updatesPath) : [];
    const {entries, changed, actions} = upsertUpdateEntries(
        existing,
        notes.map(note => {
            const entry = {
                date,
                title: note.title,
                description: note.description,
            };
            if (prNumber !== undefined)
                entry.pr = prNumber;
            return entry;
        })
    );

    const validation = validateUpdatesData(entries);
    if (!validation.valid) {
        console.error('[ERROR] Refusing to update changelog due to validation/OPSEC errors:');
        for (const err of validation.errors)
            console.error(`  - ${err}`);
        process.exit(1);
    }

    if (!changed) {
        console.log('[SKIP] Identical release note(s) already present for this date and area.');
        return;
    }

    fs.writeFileSync(updatesPath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
    for (const item of actions) {
        if (item.action !== 'unchanged')
            console.log(`[OK] Changelog ${item.action}: ${item.title} (${item.date}).`);
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.validate) {
        const target = typeof args.validate === 'string'
            ? args.validate
            : (args._[0] || 'docs/updates.json');
        runValidate(target);
        return;
    }

    if (args.apply) {
        runApply(args);
        return;
    }

    console.error('Usage: update-changelog.mjs --validate [path] | --apply [options]');
    process.exit(2);
}

main();
