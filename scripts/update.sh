#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
GIT_REPO_DIR="${NOMON_GIT_DIR:-$ROOT_DIR}"
INSTALL_BASE="$(nomon_install_base)"
LOCALE_INSTALL_BASE="${NOMON_LOCALE_DIR:-}"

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
  NOMON_LOCALE_DIR    Override user locale directory for tool translations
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

if [[ "$SKIP_PULL" -eq 0 ]]; then
    nomon_require_cmd "git" "Install git or use scripts/install.sh to update from GitHub Releases." || exit 1

    if ! git -C "$GIT_REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        nomon_log_error "'$GIT_REPO_DIR' is not a git working tree."
        echo "If you installed from a release archive, use scripts/install.sh --update instead." >&2
        exit 1
    fi

    if [[ -n "$(git -C "$GIT_REPO_DIR" status --porcelain)" ]]; then
        nomon_log_error "git working tree has uncommitted changes."
        echo "Please commit, stash ('git stash'), or discard your local changes before running 'make update'." >&2
        exit 1
    fi

    nomon_log_info "Pulling latest changes (git pull --ff-only)..."
    if ! git -C "$GIT_REPO_DIR" pull --ff-only; then
        nomon_log_error "'git pull --ff-only' failed (your branch may have diverged or the remote is unreachable)."
        echo "Resolve the branch state manually (for example, 'git status' or 'git pull --rebase') and re-run 'make update'." >&2
        exit 1
    fi
fi

# Build map of valid @nomon.local UUIDs -> extension slugs from extensions/
declare -A UUID_TO_SLUG=()
while IFS= read -r slug; do
    [[ -n "$slug" ]] || continue
    uuid="$(nomon_get_uuid "$EXTENSIONS_DIR/$slug")"
    nomon_validate_nomon_uuid "$uuid" --quiet || continue
    UUID_TO_SLUG["$uuid"]="$slug"
done < <(nomon_discover_extension_slugs "$EXTENSIONS_DIR")

# Detect only currently installed @nomon.local extensions matching valid repo directories
INSTALLED_SLUGS=()
declare -A SEEN_SLUGS=()

while IFS= read -r detected_slug; do
    [[ -n "$detected_slug" ]] || continue
    uuid="${detected_slug}@nomon.local"
    slug="${UUID_TO_SLUG[$uuid]:-}"
    [[ -n "$slug" ]] || continue
    if [[ -z "${SEEN_SLUGS[$slug]+x}" ]]; then
        SEEN_SLUGS["$slug"]=1
        INSTALLED_SLUGS+=("$slug")
    fi
done < <(nomon_detect_installed_nomon_slugs "$INSTALL_BASE")

if [[ "${#INSTALLED_SLUGS[@]}" -eq 0 ]]; then
    echo "No installed @nomon.local extensions found in $INSTALL_BASE."
    echo "Run 'make install' (or 'make install EXT=<slug>') to install extensions first."
    exit 0
fi

nomon_log_info "Updating ${#INSTALLED_SLUGS[@]} installed Nomon extension(s): ${INSTALLED_SLUGS[*]}"
NOMON_INSTALL_DIR="$INSTALL_BASE" NOMON_LOCALE_DIR="$LOCALE_INSTALL_BASE" \
    "$ROOT_DIR/scripts/build.sh" --install --with-tool-locales -- "${INSTALLED_SLUGS[@]}"

echo ""
echo "Updated ${#INSTALLED_SLUGS[@]} Nomon extension(s): ${INSTALLED_SLUGS[*]}."
echo "Note: On Wayland, log out and log back in for GNOME Shell to reload updated extensions."
