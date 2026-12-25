#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
GIT_REPO_DIR="${NOMON_GIT_DIR:-$ROOT_DIR}"
INSTALL_BASE="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"
if [[ "$INSTALL_BASE" != "/" ]]; then
    INSTALL_BASE="${INSTALL_BASE%/}"
fi

SKIP_PULL=0

usage() {
    cat <<EOF
Usage: $0 [--no-pull] [-h|--help]

Pull the latest fast-forward changes from git and rebuild/reinstall only the
currently installed @nomon.local extensions (including opt-in/beta extensions
if already installed).

Options:
  --no-pull    Skip git cleanliness check and git pull --ff-only
  -h, --help   Show this help message

Environment overrides (for isolated testing):
  NOMON_INSTALL_DIR   Override GNOME Shell extensions install directory
  NOMON_GIT_DIR       Override git repository directory for pull/status checks
  DIST_DIR            Override build output directory
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --no-pull) SKIP_PULL=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

validate_slug() {
    local slug="$1"
    [[ "$slug" =~ ^[a-z][a-z0-9-]*$ ]]
}

validate_nomon_uuid() {
    local uuid="$1"
    [[ "$uuid" =~ ^[a-z][a-z0-9-]*@nomon\.local$ ]] && [[ "$uuid" != *".."* ]] && [[ "$uuid" != *"/"* ]]
}

get_uuid() {
    local meta="$1/metadata.json"
    if command -v jq >/dev/null 2>&1; then
        jq -r '.uuid // empty' "$meta" 2>/dev/null || true
    elif command -v python3 >/dev/null 2>&1; then
        python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1], encoding="utf-8")).get("uuid", ""))' "$meta" 2>/dev/null || true
    else
        sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1
    fi
}

if [[ "$SKIP_PULL" -eq 0 ]]; then
    if ! command -v git >/dev/null 2>&1; then
        echo "Error: git command not found. Install git or use scripts/install.sh to update from GitHub Releases." >&2
        exit 1
    fi

    if ! git -C "$GIT_REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        echo "Error: '$GIT_REPO_DIR' is not a git working tree." >&2
        echo "If you installed from a release archive, use scripts/install.sh --update instead." >&2
        exit 1
    fi

    if [[ -n "$(git -C "$GIT_REPO_DIR" status --porcelain)" ]]; then
        echo "Error: git working tree has uncommitted changes." >&2
        echo "Please commit, stash ('git stash'), or discard your local changes before running 'make update'." >&2
        exit 1
    fi

    echo "==> Pulling latest changes (git pull --ff-only)..."
    if ! git -C "$GIT_REPO_DIR" pull --ff-only; then
        echo "Error: 'git pull --ff-only' failed (your branch may have diverged or the remote is unreachable)." >&2
        echo "Resolve the branch state manually (for example, 'git status' or 'git pull --rebase') and re-run 'make update'." >&2
        exit 1
    fi
fi

# Build map of valid @nomon.local UUIDs -> extension slugs from extensions/
declare -A UUID_TO_SLUG=()
if [[ -d "$EXTENSIONS_DIR" ]]; then
    for ext_dir in "$EXTENSIONS_DIR"/*; do
        [[ -d "$ext_dir" ]] || continue
        [[ -f "$ext_dir/metadata.json" ]] || continue
        slug="$(basename -- "$ext_dir")"
        validate_slug "$slug" || continue
        uuid="$(get_uuid "$ext_dir")"
        validate_nomon_uuid "$uuid" || continue
        UUID_TO_SLUG["$uuid"]="$slug"
    done
fi

# Detect only currently installed @nomon.local extensions matching valid repo directories
INSTALLED_SLUGS=()
declare -A SEEN_SLUGS=()

if [[ -d "$INSTALL_BASE" ]]; then
    while IFS= read -r -d '' entry; do
        [[ -d "$entry" ]] || continue
        uuid="$(basename -- "$entry")"
        validate_nomon_uuid "$uuid" || continue
        slug="${UUID_TO_SLUG[$uuid]:-}"
        [[ -n "$slug" ]] || continue
        if [[ -z "${SEEN_SLUGS[$slug]+x}" ]]; then
            SEEN_SLUGS["$slug"]=1
            INSTALLED_SLUGS+=("$slug")
        fi
    done < <(find "$INSTALL_BASE" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)
fi

if [[ "${#INSTALLED_SLUGS[@]}" -eq 0 ]]; then
    echo "No installed @nomon.local extensions found in $INSTALL_BASE."
    echo "Run 'make install' (or 'make install EXT=<slug>') to install extensions first."
    exit 0
fi

echo "==> Updating ${#INSTALLED_SLUGS[@]} installed Nomon extension(s): ${INSTALLED_SLUGS[*]}"
NOMON_INSTALL_DIR="$INSTALL_BASE" "$ROOT_DIR/scripts/build.sh" --install -- "${INSTALLED_SLUGS[@]}"

echo ""
echo "Updated ${#INSTALLED_SLUGS[@]} Nomon extension(s): ${INSTALLED_SLUGS[*]}."
echo "Note: On Wayland, log out and log back in for GNOME Shell to reload updated extensions."
