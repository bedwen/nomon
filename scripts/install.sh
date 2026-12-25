#!/usr/bin/env bash
set -euo pipefail

REPO="${NOMON_REPO:-bedwen/nomon}"
INSTALL_BASE="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"
if [[ "$INSTALL_BASE" != "/" ]]; then
    INSTALL_BASE="${INSTALL_BASE%/}"
fi
RELEASE_DIR="${NOMON_RELEASE_DIR:-}"
GNOME_EXTENSIONS_BIN="${NOMON_GNOME_EXTENSIONS_BIN:-gnome-extensions}"

CORE_SLUGS=(clip file focus inset island shelf)
TAG_REGEX='^v[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$'
SLUG_REGEX='^[a-z][a-z0-9-]*$'
UUID_REGEX='^[a-z][a-z0-9-]*@nomon\.local$'
ZIP_NAME_REGEX='^[a-z][a-z0-9-]*@nomon\.local\.shell-extension\.zip$'
REPO_REGEX='^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'

MODE=""
REQUESTED_EXTS=()
PINNED_TAG=""
DRY_RUN=0

usage() {
    cat <<EOF
Usage: $0 [OPTIONS]

Install or update Nomon GNOME Shell extensions directly from GitHub Releases
with SHA-256 checksum verification (no git or make required).

Options:
  --update                 Update only currently installed @nomon.local extensions
  --ext <slug[,slug2...]>  Install or update specific extension(s) (repeatable)
  --core                   Install or update the 6 core extensions (${CORE_SLUGS[*]})
  --all                    Install or update all available extensions in the release
  --tag <vX.Y.Z>           Pin a specific GitHub Release tag (default: latest release)
  --dry-run                Verify release manifest and print planned actions without installing
  -h, --help               Show this help message

Default behavior (no selection flag):
  If @nomon.local extensions are already installed, updates only those extensions.
  Otherwise prints guidance on choosing --core, --all, or --ext <slug>.

Examples:
  $0 --update
  $0 --ext island,inset
  $0 --ext island --ext salah --tag v1.0.0
  $0 --core
  $0 --all --dry-run
EOF
}

set_mode() {
    local new_mode="$1"
    if [[ -n "$MODE" && "$MODE" != "$new_mode" ]]; then
        echo "Error: cannot combine --$MODE with --$new_mode." >&2
        exit 1
    fi
    MODE="$new_mode"
}

validate_repo() {
    local repo="$1"
    if [[ ! "$repo" =~ $REPO_REGEX ]] || [[ "$repo" == *".."* ]]; then
        echo "Error: invalid GitHub repository identifier: $repo" >&2
        return 1
    fi
}

validate_tag() {
    local tag="$1"
    if [[ ! "$tag" =~ $TAG_REGEX ]] || [[ "$tag" == *".."* ]]; then
        echo "Error: invalid release tag format: '$tag' (expected vX.Y.Z or vX.Y.Z-prerelease)" >&2
        return 1
    fi
}

validate_slug() {
    local slug="$1"
    if [[ ! "$slug" =~ $SLUG_REGEX ]] || [[ "$slug" == *".."* ]] || [[ "$slug" == *"/"* ]]; then
        echo "Error: invalid extension slug: '$slug'" >&2
        return 1
    fi
}

validate_zip_name() {
    local name="$1"
    if [[ ! "$name" =~ $ZIP_NAME_REGEX ]] || [[ "$name" == *".."* ]] || [[ "$name" == *"/"* ]]; then
        echo "Error: invalid release archive filename: '$name'" >&2
        return 1
    fi
}

parse_ext_arg() {
    local raw="$1"
    if [[ "$raw" == *$'\n'* || "$raw" == *$'\r'* ]]; then
        echo "Error: invalid extension argument (embedded newline not allowed)." >&2
        exit 1
    fi
    if [[ -z "$raw" || "$raw" == ,* || "$raw" == *, ]]; then
        echo "Error: empty extension target in '$raw'." >&2
        exit 1
    fi

    local -a parts=()
    IFS=',' read -r -a parts <<< "$raw"
    if [[ "${#parts[@]}" -eq 0 ]]; then
        echo "Error: empty extension target." >&2
        exit 1
    fi

    local part slug
    for part in "${parts[@]}"; do
        part="${part#"${part%%[![:space:]]*}"}"
        part="${part%"${part##*[![:space:]]}"}"
        if [[ -z "$part" ]]; then
            echo "Error: empty extension target in '$raw'." >&2
            exit 1
        fi
        if [[ "$part" == *@* ]]; then
            if [[ ! "$part" =~ $UUID_REGEX ]] || [[ "$part" == *".."* ]] || [[ "$part" == *"/"* ]]; then
                echo "Error: invalid @nomon.local extension UUID: '$part'" >&2
                exit 1
            fi
            slug="${part%@nomon.local}"
        else
            slug="$part"
        fi
        validate_slug "$slug" || exit 1
        REQUESTED_EXTS+=("$slug")
    done
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --update)
            set_mode "update"
            shift
            ;;
        --core)
            set_mode "core"
            shift
            ;;
        --all)
            set_mode "all"
            shift
            ;;
        --ext)
            if [[ $# -lt 2 ]]; then
                echo "Error: --ext requires an argument." >&2
                exit 1
            fi
            set_mode "ext"
            parse_ext_arg "$2"
            shift 2
            ;;
        --ext=*)
            set_mode "ext"
            parse_ext_arg "${1#--ext=}"
            shift
            ;;
        --tag)
            if [[ $# -lt 2 ]]; then
                echo "Error: --tag requires an argument." >&2
                exit 1
            fi
            PINNED_TAG="$2"
            shift 2
            ;;
        --tag=*)
            PINNED_TAG="${1#--tag=}"
            shift
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

validate_repo "$REPO" || exit 1

if [[ -n "$PINNED_TAG" ]]; then
    validate_tag "$PINNED_TAG" || exit 1
fi

if [[ -n "$RELEASE_DIR" && ! -d "$RELEASE_DIR" ]]; then
    echo "Error: NOMON_RELEASE_DIR does not exist or is not a directory: $RELEASE_DIR" >&2
    exit 1
fi

if ! command -v sha256sum >/dev/null 2>&1; then
    echo "Error: sha256sum command not found. Cannot verify release checksums." >&2
    exit 1
fi

if [[ "$DRY_RUN" -eq 0 ]]; then
    if ! command -v "$GNOME_EXTENSIONS_BIN" >/dev/null 2>&1 && [[ ! -x "$GNOME_EXTENSIONS_BIN" ]]; then
        echo "Error: '$GNOME_EXTENSIONS_BIN' command not found. Install gnome-shell to install extensions." >&2
        exit 1
    fi
fi

download_file() {
    local url="$1"
    local dest="$2"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --proto '=https' --tlsv1.2 --retry 2 --connect-timeout 15 --max-time 120 -o "$dest" -- "$url"
    elif command -v wget >/dev/null 2>&1; then
        wget -q --https-only --secure-protocol=TLSv1_2 --timeout=15 -O "$dest" -- "$url"
    else
        echo "Error: neither curl nor wget is installed." >&2
        return 1
    fi
}

fetch_text() {
    local url="$1"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --proto '=https' --tlsv1.2 --retry 2 --connect-timeout 15 --max-time 30 \
            -H 'Accept: application/vnd.github+json' -- "$url"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO- --https-only --secure-protocol=TLSv1_2 --timeout=15 \
            --header='Accept: application/vnd.github+json' -- "$url"
    else
        echo "Error: neither curl nor wget is installed." >&2
        return 1
    fi
}

resolve_latest_tag() {
    if [[ -n "${NOMON_LATEST_TAG:-}" ]]; then
        validate_tag "$NOMON_LATEST_TAG" || return 1
        printf '%s\n' "$NOMON_LATEST_TAG"
        return 0
    fi

    if [[ -n "$RELEASE_DIR" ]]; then
        printf '%s\n' "local"
        return 0
    fi

    local api_url="https://api.github.com/repos/${REPO}/releases/latest"
    local json=""
    local tag=""

    if json="$(fetch_text "$api_url" 2>/dev/null)"; then
        if command -v jq >/dev/null 2>&1; then
            tag="$(jq -r '.tag_name // empty' <<< "$json" 2>/dev/null || true)"
        elif command -v python3 >/dev/null 2>&1; then
            tag="$(python3 -I -c 'import json, sys; print(json.load(sys.stdin).get("tag_name", ""))' <<< "$json" 2>/dev/null || true)"
        else
            tag="$(sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' <<< "$json" | head -n 1)"
        fi
    fi

    if [[ -z "$tag" ]] && command -v curl >/dev/null 2>&1; then
        local effective_url=""
        effective_url="$(curl -fsSLI --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 30 \
            -o /dev/null -w '%{url_effective}' -- "https://github.com/${REPO}/releases/latest" 2>/dev/null || true)"
        if [[ "$effective_url" == */releases/tag/* ]]; then
            tag="${effective_url##*/releases/tag/}"
            tag="${tag%%\?*}"
            tag="${tag%%#*}"
        fi
    fi

    if [[ -z "$tag" ]]; then
        echo "Error: failed to resolve latest release tag for ${REPO}. Pass --tag vX.Y.Z explicitly." >&2
        return 1
    fi

    validate_tag "$tag" || return 1
    printf '%s\n' "$tag"
}

fetch_release_asset() {
    local asset_name="$1"
    local dest="$2"

    if [[ -n "$RELEASE_DIR" ]]; then
        local src="$RELEASE_DIR/$asset_name"
        if [[ ! -f "$src" ]]; then
            echo "Error: release asset not found in NOMON_RELEASE_DIR: $asset_name" >&2
            return 1
        fi
        cp -- "$src" "$dest"
    else
        local url="https://github.com/${REPO}/releases/download/${RELEASE_TAG}/${asset_name}"
        download_file "$url" "$dest"
    fi
}

detect_installed_slugs() {
    local -a found=()
    local -A seen=()
    if [[ -d "$INSTALL_BASE" ]]; then
        while IFS= read -r -d '' entry; do
            [[ -d "$entry" ]] || continue
            local uuid
            uuid="$(basename -- "$entry")"
            [[ "$uuid" =~ $UUID_REGEX ]] || continue
            [[ "$uuid" != *".."* && "$uuid" != *"/"* ]] || continue
            local slug="${uuid%@nomon.local}"
            if [[ -z "${seen[$slug]+x}" ]]; then
                seen["$slug"]=1
                found+=("$slug")
            fi
        done < <(find "$INSTALL_BASE" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)
    fi
    if [[ "${#found[@]}" -gt 0 ]]; then
        printf '%s\n' "${found[@]}"
    fi
}

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nomon-install.XXXXXX")"
trap 'rm -rf -- "$TMP_DIR"' EXIT

if [[ -n "$PINNED_TAG" ]]; then
    RELEASE_TAG="$PINNED_TAG"
else
    RELEASE_TAG="$(resolve_latest_tag)"
fi

echo "==> Release: ${RELEASE_TAG} (${REPO})"

SUMS_PATH="$TMP_DIR/SHA256SUMS.txt"
fetch_release_asset "SHA256SUMS.txt" "$SUMS_PATH"

declare -A CHECKSUMS=()
AVAILABLE_SLUGS=()

while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line%$'\r'}"
    [[ -z "$line" ]] && continue
    if [[ ! "$line" =~ ^([0-9a-fA-F]{64})[[:space:]]+\*?([a-z][a-z0-9-]*@nomon\.local\.shell-extension\.zip)$ ]]; then
        echo "Error: invalid or unsafe entry in SHA256SUMS.txt: $line" >&2
        exit 1
    fi
    hash="${BASH_REMATCH[1]}"
    zip_name="${BASH_REMATCH[2]}"
    validate_zip_name "$zip_name" || exit 1
    if [[ -n "${CHECKSUMS[$zip_name]+x}" ]]; then
        echo "Error: duplicate entry in SHA256SUMS.txt for $zip_name" >&2
        exit 1
    fi
    CHECKSUMS["$zip_name"]="$hash"
    slug="${zip_name%@nomon.local.shell-extension.zip}"
    AVAILABLE_SLUGS+=("$slug")
done < "$SUMS_PATH"

if [[ "${#AVAILABLE_SLUGS[@]}" -eq 0 ]]; then
    echo "Error: SHA256SUMS.txt contains no valid @nomon.local extension archives." >&2
    exit 1
fi

TARGET_SLUGS=()
declare -A SEEN_TARGETS=()

add_target_slug() {
    local slug="$1"
    validate_slug "$slug" || exit 1
    if [[ -z "${SEEN_TARGETS[$slug]+x}" ]]; then
        SEEN_TARGETS["$slug"]=1
        TARGET_SLUGS+=("$slug")
    fi
}

if [[ -z "$MODE" || "$MODE" == "update" ]]; then
    INSTALLED_SLUGS=()
    while IFS= read -r slug; do
        [[ -n "$slug" ]] && INSTALLED_SLUGS+=("$slug")
    done < <(detect_installed_slugs)

    if [[ "${#INSTALLED_SLUGS[@]}" -eq 0 ]]; then
        echo "No installed @nomon.local extensions found in $INSTALL_BASE."
        echo "To install extensions, run with --core, --all, or --ext <slug> (for example: $0 --core)."
        exit 0
    fi

    for slug in "${INSTALLED_SLUGS[@]}"; do
        zip_name="${slug}@nomon.local.shell-extension.zip"
        if [[ -n "${CHECKSUMS[$zip_name]+x}" ]]; then
            add_target_slug "$slug"
        else
            echo "Skipping installed @nomon.local extension not present in release ${RELEASE_TAG}: ${slug}@nomon.local"
        fi
    done

    if [[ "${#TARGET_SLUGS[@]}" -eq 0 ]]; then
        echo "None of the installed @nomon.local extensions are present in release ${RELEASE_TAG}."
        echo "Run with --core, --all, or --ext <slug> to install available extensions."
        exit 0
    fi
elif [[ "$MODE" == "core" ]]; then
    for slug in "${CORE_SLUGS[@]}"; do
        zip_name="${slug}@nomon.local.shell-extension.zip"
        if [[ -z "${CHECKSUMS[$zip_name]+x}" ]]; then
            echo "Error: core archive '${zip_name}' not found in SHA256SUMS.txt for release ${RELEASE_TAG}." >&2
            exit 1
        fi
        add_target_slug "$slug"
    done
elif [[ "$MODE" == "all" ]]; then
    for slug in "${AVAILABLE_SLUGS[@]}"; do
        add_target_slug "$slug"
    done
elif [[ "$MODE" == "ext" ]]; then
    for slug in "${REQUESTED_EXTS[@]}"; do
        zip_name="${slug}@nomon.local.shell-extension.zip"
        if [[ -z "${CHECKSUMS[$zip_name]+x}" ]]; then
            echo "Error: requested extension '${slug}' (${zip_name}) not found in SHA256SUMS.txt for release ${RELEASE_TAG}." >&2
            exit 1
        fi
        add_target_slug "$slug"
    done
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "==> Dry run: would download, verify SHA-256, and install ${#TARGET_SLUGS[@]} extension(s):"
    for slug in "${TARGET_SLUGS[@]}"; do
        zip_name="${slug}@nomon.local.shell-extension.zip"
        echo "  - ${slug}@nomon.local (${zip_name}, sha256=${CHECKSUMS[$zip_name]})"
    done
    echo "Dry run complete (no files were installed)."
    exit 0
fi

for slug in "${TARGET_SLUGS[@]}"; do
    zip_name="${slug}@nomon.local.shell-extension.zip"
    validate_zip_name "$zip_name" || exit 1
    expected_hash="${CHECKSUMS[$zip_name]}"
    zip_path="$TMP_DIR/$zip_name"

    echo "==> Downloading ${zip_name}..."
    fetch_release_asset "$zip_name" "$zip_path"

    if ! (cd "$TMP_DIR" && printf '%s  %s\n' "$expected_hash" "$zip_name" | sha256sum -c --status -); then
        echo "Error: SHA-256 checksum verification failed for ${zip_name}. Aborting installation." >&2
        exit 1
    fi
    echo "Verified SHA-256: ${zip_name}"

    "$GNOME_EXTENSIONS_BIN" install --force -- "$zip_path"
    echo "Installed: ${slug}@nomon.local"
done

echo ""
echo "Installed/updated ${#TARGET_SLUGS[@]} Nomon extension(s) from release ${RELEASE_TAG}: ${TARGET_SLUGS[*]}."
echo "Note: On Wayland, log out and log back in for GNOME Shell to reload installed or updated extensions."
