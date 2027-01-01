#!/usr/bin/env node
/**
 * scripts/update-changelog.mjs
 *
 * Deterministic CLI for validating and updating docs/updates.json from merged
 * pull request metadata. Zero third-party dependencies.
 *
 * Usage:
 *   node scripts/update-changelog.mjs --validate [--file] [docs/updates.json]
 *   node scripts/update-changelog.mjs --apply \
 *     --updates docs/updates.json \
 *     --date YYYY-MM-DD \
 *     --pr-title "PR title" \
 *     --pr-body-file /path/to/body.txt \
 *     --files-file /path/to/files.txt
 *   node scripts/update-changelog.mjs --apply-commit \
 *     --updates docs/updates.json \
 *     --date YYYY-MM-DD \
 *     --commit-sha <sha> \
 *     --commit-subject "feat(area): summary" \
 *     --commit-body-file /path/to/body.txt \
 *     --commit-author "author" \
 *     --files-file /path/to/files.txt
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
    DEFAULT_ARCHIVE_URL,
    isInternalOnlyChange,
    isValidIsoDate,
    mergeUpdatesPayload,
    normalizeCommitSha,
    parseCliArgs,
    parseDirectCommitNotes,
    parseReleaseNotes,
    splitUpdatesPayload,
    upsertUpdateEntries,
    validateUpdatesData,
} from './updates-logic.mjs';

function readJsonFile(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
}

function resolveArchivePath(updatesPath, summaryOrUrl = null) {
    const dir = path.dirname(updatesPath);
    const relUrl = typeof summaryOrUrl === 'string' && summaryOrUrl.trim()
        ? summaryOrUrl.trim()
        : (summaryOrUrl && typeof summaryOrUrl === 'object' && typeof summaryOrUrl.archiveUrl === 'string' && summaryOrUrl.archiveUrl.trim()
            ? summaryOrUrl.archiveUrl.trim()
            : DEFAULT_ARCHIVE_URL);
    return path.resolve(dir, relUrl);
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

    const validateOpts = {};
    let archiveCount = 0;
    if (data && typeof data === 'object' && !Array.isArray(data) && typeof data.archiveUrl === 'string' && data.archiveUrl.trim()) {
        const archivePath = resolveArchivePath(resolved, data.archiveUrl);
        if (!fs.existsSync(archivePath)) {
            console.error(`[ERROR] Referenced updates archive file not found: ${archivePath}`);
            process.exit(1);
        }
        try {
            validateOpts.archive = readJsonFile(archivePath);
            archiveCount = Array.isArray(validateOpts.archive) ? validateOpts.archive.length : 0;
        } catch (err) {
            console.error(`[ERROR] Failed to parse JSON in ${archivePath}: ${err.message}`);
            process.exit(1);
        }
    }

    const result = validateUpdatesData(data, validateOpts);
    if (!result.valid) {
        console.error(`[ERROR] Validation failed for ${targetPath}:`);
        for (const err of result.errors)
            console.error(`  - ${err}`);
        process.exit(1);
    }

    if (Array.isArray(data)) {
        console.log(`[OK] Validated ${data.length} update entries in ${targetPath}.`);
    } else {
        const recentCount = Array.isArray(data.entries) ? data.entries.length : 0;
        console.log(`[OK] Validated ${recentCount} recent + ${archiveCount} archived (${data.totalCount} total) update entries in ${targetPath}.`);
    }
}

function readChangedFilesArg(args) {
    if (typeof args['files-file'] === 'string') {
        const rawFiles = fs.readFileSync(args['files-file'], 'utf8');
        return rawFiles.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    }
    if (typeof args.files === 'string')
        return args.files.split(',').map(s => s.trim()).filter(Boolean);
    return [];
}

function applyEntriesToChangelog(updatesPath, incomingEntries) {
    const existingSummary = fs.existsSync(updatesPath) ? readJsonFile(updatesPath) : [];
    const archivePath = resolveArchivePath(updatesPath, existingSummary);
    const existingArchive = (!Array.isArray(existingSummary) && fs.existsSync(archivePath))
        ? readJsonFile(archivePath)
        : [];
    const existing = mergeUpdatesPayload(existingSummary, existingArchive);

    const {entries, changed, actions} = upsertUpdateEntries(existing, incomingEntries);

    const {summary, archive} = splitUpdatesPayload(entries);
    const validation = validateUpdatesData(summary, archive.length > 0 ? {archive} : {});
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

    fs.writeFileSync(updatesPath, `${JSON.stringify(summary)}\n`, 'utf8');
    if (archive.length > 0)
        fs.writeFileSync(archivePath, `${JSON.stringify(archive)}\n`, 'utf8');
    else if (fs.existsSync(archivePath))
        fs.unlinkSync(archivePath);

    for (const item of actions) {
        if (item.action !== 'unchanged')
            console.log(`[OK] Changelog ${item.action}: ${item.title} (${item.date}).`);
    }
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

    const changedFiles = readChangedFilesArg(args);

    if (isInternalOnlyChange(changedFiles)) {
        console.log('[SKIP] Pull request only modified internal paths (tests/, scripts/, .github/, docs/updates.json, or internal docs).');
        return;
    }

    let prBody = '';
    if (typeof args['pr-body-file'] === 'string')
        prBody = fs.readFileSync(args['pr-body-file'], 'utf8');
    else if (typeof args['pr-body'] === 'string')
        prBody = args['pr-body'];

    const prTitle = typeof args['pr-title'] === 'string'
        ? args['pr-title']
        : (typeof process.env.PR_TITLE === 'string' ? process.env.PR_TITLE : '');
    const rawPrNumber = typeof args['pr-number'] === 'string' ? Number.parseInt(args['pr-number'], 10) : NaN;
    const prNumber = Number.isInteger(rawPrNumber) && rawPrNumber > 0 ? rawPrNumber : undefined;
    const notes = parseReleaseNotes(prBody, {prTitle, changedFiles});
    if (notes.length === 0) {
        console.log('[SKIP] No non-empty ## Release Note section found in pull request description.');
        return;
    }

    applyEntriesToChangelog(
        updatesPath,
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
}

function runApplyCommit(args) {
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

    const changedFiles = readChangedFilesArg(args);
    if (isInternalOnlyChange(changedFiles)) {
        console.log('[SKIP] Direct commit only modified internal paths (tests/, scripts/, .github/, docs/updates.json, or internal docs).');
        return;
    }

    let commitBody = '';
    if (typeof args['commit-body-file'] === 'string' && args['commit-body-file'].trim())
        commitBody = fs.readFileSync(args['commit-body-file'], 'utf8');
    else if (typeof args['commit-body'] === 'string')
        commitBody = args['commit-body'];

    const commitSubject = typeof args['commit-subject'] === 'string'
        ? args['commit-subject']
        : (typeof process.env.COMMIT_SUBJECT === 'string' ? process.env.COMMIT_SUBJECT : '');
    const commitAuthor = typeof args['commit-author'] === 'string'
        ? args['commit-author']
        : (typeof process.env.COMMIT_AUTHOR === 'string' ? process.env.COMMIT_AUTHOR : '');
    const rawSha = typeof args['commit-sha'] === 'string'
        ? args['commit-sha']
        : (typeof process.env.COMMIT_SHA === 'string' ? process.env.COMMIT_SHA : '');
    const shortSha = normalizeCommitSha(rawSha)?.slice(0, 7);

    const notes = parseDirectCommitNotes({
        sha: shortSha,
        subject: commitSubject,
        body: commitBody,
        author: commitAuthor,
        changedFiles,
    });
    if (notes.length === 0) {
        console.log('[SKIP] Direct commit is not a user-facing feature commit or was filtered out.');
        return;
    }

    applyEntriesToChangelog(
        updatesPath,
        notes.map(note => {
            const entry = {
                date,
                title: note.title,
                description: note.description,
            };
            if (shortSha !== undefined)
                entry.commit = shortSha;
            return entry;
        })
    );
}

function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.validate) {
        const target = typeof args.file === 'string' && args.file.trim()
            ? args.file
            : (typeof args.validate === 'string'
                ? args.validate
                : (args._[0] || 'docs/updates.json'));
        runValidate(target);
        return;
    }

    if (args.apply) {
        runApply(args);
        return;
    }

    if (args['apply-commit']) {
        runApplyCommit(args);
        return;
    }

    console.error('Usage: update-changelog.mjs --validate [--file] [path] | --apply [options] | --apply-commit [options]');
    process.exit(2);
}

main();
