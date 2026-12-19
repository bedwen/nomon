#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

MODE="rolling"
DRY_RUN=0
UPLOAD_BUNDLE=0
WORKSPACE=""
EXPIRE_TIME=""
MAX_CHUNK_BYTES=85000
STATE_FILE="$ROOT_DIR/.stitch/sync-state.json"

usage() {
    cat <<'EOF'
Usage: scripts/stitch-sync.sh [OPTIONS]

Collects Git-tracked repository files (the files pushed to GitHub) and sends
them to the bound Stitch Loop workspace as structured context records.

Options:
  --mode <rolling|create>   rolling (default): refresh existing context IDs in
                            place via 'stitch edit context', creating new ones
                            if missing. create: always create new contexts.
  --dry-run                 Validate payloads with Stitch CLI without sending.
  --upload-bundle           Also write a single JSON snapshot under dist/stitch/
                            and upload it with 'stitch upload file'.
  -w, --workspace <id>      Override workspace ID (defaults to .stitch.json or
                            STITCH_WORKSPACE).
  --expire-time <rfc3339>   Optional RFC 3339 expiration timestamp for contexts.
  --max-chunk-bytes <n>     Max serialized JSON bytes per CLI payload (default: 85000).
  -h, --help                Show this help message.
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --mode)
            MODE="${2:-}"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        --upload-bundle)
            UPLOAD_BUNDLE=1
            shift
            ;;
        -w|--workspace)
            WORKSPACE="${2:-}"
            shift 2
            ;;
        --expire-time)
            EXPIRE_TIME="${2:-}"
            shift 2
            ;;
        --max-chunk-bytes)
            MAX_CHUNK_BYTES="${2:-}"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Error: Unknown option '$1'" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [[ "$MODE" != "rolling" && "$MODE" != "create" ]]; then
    echo "Error: --mode must be 'rolling' or 'create'." >&2
    exit 1
fi

if ! command -v stitch >/dev/null 2>&1; then
    echo "Error: 'stitch' CLI not found in PATH." >&2
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Error: 'node' (20+) is required to serialize payloads." >&2
    exit 1
fi

mkdir -p "$(dirname "$STATE_FILE")"

node - "$ROOT_DIR" "$MODE" "$DRY_RUN" "$UPLOAD_BUNDLE" "$WORKSPACE" "$EXPIRE_TIME" "$MAX_CHUNK_BYTES" "$STATE_FILE" <<'NODE_EOF'
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const [
    rootDir,
    mode,
    dryRunFlag,
    uploadBundleFlag,
    workspaceArg,
    expireTime,
    maxChunkBytesRaw,
    stateFile,
] = process.argv.slice(2);

const dryRun = dryRunFlag === '1';
const uploadBundle = uploadBundleFlag === '1';
const maxChunkBytes = Number.parseInt(maxChunkBytesRaw, 10) || 85000;

function git(args) {
    return execFileSync('git', args, {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
    });
}

function tryGit(args, fallback = '') {
    try {
        return git(args).trim();
    } catch {
        return fallback;
    }
}

function isBinaryBuffer(buf) {
    const sampleLen = Math.min(buf.length, 8192);
    for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0) return true;
    }
    return false;
}

function loadState() {
    try {
        if (fs.existsSync(stateFile)) {
            return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        }
    } catch {
        // Ignore corrupted local state and rebuild cleanly.
    }
    return { parts: {} };
}

function saveState(state) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function extractContextId(parsed) {
    if (!parsed || typeof parsed !== 'object') return null;
    const candidates = [
        parsed.id,
        parsed.contextId,
        parsed.data?.id,
        parsed.data?.contextId,
        parsed.context?.id,
        parsed.result?.id,
        parsed.name,
        parsed.data?.name,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.length > 0) {
            const parts = candidate.split('/');
            return parts[parts.length - 1];
        }
    }
    return null;
}

function runStitch(args) {
    const fullArgs = [...args];
    if (workspaceArg) {
        fullArgs.push('-w', workspaceArg);
    }
    const stdout = execFileSync('stitch', fullArgs, {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
}

const trackedRaw = execFileSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    maxBuffer: 32 * 1024 * 1024,
});
const trackedPaths = trackedRaw
    .toString('utf8')
    .split('\0')
    .filter((p) => p.length > 0);

const repoName = path.basename(rootDir);
const branch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD'], 'unknown');
const commit = tryGit(['rev-parse', 'HEAD'], 'uncommitted');
const shortCommit = tryGit(['rev-parse', '--short', 'HEAD'], 'uncommitted');
const remoteUrl = tryGit(['remote', 'get-url', 'origin'], '');
const dirty = tryGit(['status', '--porcelain'], '').length > 0;
const collectedAt = new Date().toISOString();

const recentCommitsRaw = tryGit(
    ['log', '-n', '10', '--format=%H%x1f%cI%x1f%s'],
    ''
);
const recentCommits = recentCommitsRaw
    ? recentCommitsRaw.split('\n').map((line) => {
          const [hash, date, subject] = line.split('\x1f');
          return { hash, date, subject };
      })
    : [];

const fileRecords = [];
let totalBytes = 0;

for (const relPath of trackedPaths) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) continue;

    const buf = fs.readFileSync(absPath);
    totalBytes += buf.length;
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const binary = isBinaryBuffer(buf);

    if (binary) {
        fileRecords.push({
            path: relPath,
            bytes: buf.length,
            sha256,
            binary: true,
        });
    } else {
        const content = buf.toString('utf8');
        const lines = content.length === 0 ? 0 : content.split('\n').length;
        fileRecords.push({
            path: relPath,
            bytes: buf.length,
            lines,
            sha256,
            binary: false,
            content,
        });
    }
}

const schemaText =
    'nomon.git-tracked-files.v1: { repository, branch, commit, shortCommit, remoteUrl, dirty, collectedAt, part, totalParts, totalTrackedFiles, totalBytes, recentCommits?: [{ hash, date, subject }], files: [{ path, bytes, lines?, sha256, binary, content? }] }';

function buildPayload(partIndex, totalParts, chunkFiles) {
    const data = {
        repository: repoName,
        branch,
        commit,
        shortCommit,
        remoteUrl,
        dirty,
        collectedAt,
        part: partIndex,
        totalParts,
        totalTrackedFiles: fileRecords.length,
        totalBytes,
        files: chunkFiles,
    };
    if (partIndex === 1) {
        data.recentCommits = recentCommits;
    }

    const body = {
        dataSource: 'github-tracked-files',
        description: `Git-tracked repository files for ${repoName} (branch ${branch}, commit ${shortCommit}, part ${partIndex}/${totalParts}, ${chunkFiles.length} files)`,
        schema: schemaText,
        annotations: {
            repository: repoName,
            branch,
            commit: shortCommit,
            part: `${partIndex}/${totalParts}`,
            source: 'git-ls-files',
        },
        data,
    };

    if (expireTime) {
        body.expireTime = expireTime;
    }

    return body;
}

// Partition files so each serialized JSON payload stays safely below Linux MAX_ARG_STRLEN (128 KB).
const chunks = [];
let currentChunk = [];

for (const record of fileRecords) {
    const candidate = [...currentChunk, record];
    const probeSize = Buffer.byteLength(
        JSON.stringify(buildPayload(chunks.length + 1, 99, candidate)),
        'utf8'
    );

    if (currentChunk.length > 0 && probeSize > maxChunkBytes) {
        chunks.push(currentChunk);
        currentChunk = [record];
    } else {
        currentChunk = candidate;
    }
}
if (currentChunk.length > 0) {
    chunks.push(currentChunk);
}

const totalParts = chunks.length;
const state = loadState();
if (!state.parts || typeof state.parts !== 'object') {
    state.parts = {};
}

console.log(
    `==> Collected ${fileRecords.length} git-tracked files (${totalBytes} bytes) from ${repoName}@${shortCommit} into ${totalParts} context part(s).`
);

for (let i = 0; i < totalParts; i++) {
    const partNumber = i + 1;
    const partKey = `part-${partNumber}`;
    const payload = buildPayload(partNumber, totalParts, chunks[i]);
    const payloadJson = JSON.stringify(payload);
    const payloadBytes = Buffer.byteLength(payloadJson, 'utf8');

    const existingId = mode === 'rolling' ? state.parts[partKey] : null;
    const action = existingId ? 'edit' : 'create';
    const cliArgs = existingId
        ? ['edit', 'context', existingId, '--json', payloadJson, '--format', 'json']
        : ['create', 'context', '--json', payloadJson, '--format', 'json'];

    if (dryRun) {
        cliArgs.push('--dry-run');
    }

    console.log(
        `==> [${partNumber}/${totalParts}] stitch ${action} context${existingId ? ` ${existingId}` : ''} (${chunks[i].length} files, ${payloadBytes} bytes)${dryRun ? ' [DRY RUN]' : ''}`
    );

    const output = runStitch(cliArgs);
    if (dryRun) {
        console.log(output.trim());
        continue;
    }

    let parsed = null;
    try {
        parsed = JSON.parse(output);
    } catch {
        // Non-JSON output fallback.
    }

    const returnedId = extractContextId(parsed) || existingId;
    if (returnedId) {
        state.parts[partKey] = returnedId;
        console.log(`    Saved context ID (${partKey}): ${returnedId}`);
    } else {
        console.log(`    Completed ${action} for ${partKey}.`);
    }
}

if (!dryRun) {
    state.lastSyncAt = collectedAt;
    state.commit = commit;
    state.totalParts = totalParts;
    saveState(state);
    console.log(`==> Updated rolling snapshot state: ${path.relative(rootDir, stateFile)}`);
}

if (uploadBundle) {
    const outDir = path.join(rootDir, 'dist', 'stitch');
    fs.mkdirSync(outDir, { recursive: true });
    const bundlePath = path.join(outDir, `${repoName}-git-tracked-files.json`);
    const bundleData = {
        repository: repoName,
        branch,
        commit,
        shortCommit,
        remoteUrl,
        dirty,
        collectedAt,
        totalTrackedFiles: fileRecords.length,
        totalBytes,
        recentCommits,
        files: fileRecords,
    };
    fs.writeFileSync(bundlePath, `${JSON.stringify(bundleData, null, 2)}\n`, 'utf8');

    const uploadArgs = [
        'upload',
        'file',
        bundlePath,
        '--name',
        `${repoName} Git-Tracked Snapshot (${shortCommit})`,
        '--description',
        `Complete JSON snapshot of ${fileRecords.length} git-tracked files for ${repoName} at commit ${shortCommit}.`,
        '--mime-type',
        'application/json',
        '--json',
    ];
    if (dryRun) {
        uploadArgs.push('--dry-run');
    }
    console.log(`==> Uploading full JSON bundle: ${path.relative(rootDir, bundlePath)}${dryRun ? ' [DRY RUN]' : ''}`);
    const uploadOut = runStitch(uploadArgs);
    console.log(uploadOut.trim());
}

console.log('==> Stitch sync finished successfully.');
NODE_EOF
