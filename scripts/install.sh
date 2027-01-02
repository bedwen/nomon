#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
    SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
fi
if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/lib/common.sh" ]]; then
    # shellcheck source=lib/common.sh
    source "$SCRIPT_DIR/lib/common.sh"
else
    # Standalone fallback when install.sh is downloaded or piped without the repo
    nomon_log_info() { printf '==> %s\n' "$*"; }
    nomon_log_warn() { printf 'Warning: %s\n' "$*" >&2; }
    nomon_log_error() { printf 'Error: %s\n' "$*" >&2; }
    nomon_install_base() {
        local b="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"
        [[ "$b" != "/" ]] && b="${b%/}"
        printf '%s\n' "$b"
    }
    nomon_has_cmd() {
        [[ -n "$1" ]] || return 1
        if [[ "$1" == */* ]]; then [[ -x "$1" && ! -d "$1" ]]; else command -v -- "$1" >/dev/null 2>&1; fi
    }
    nomon_require_cmd() {
        nomon_has_cmd "$1" || { nomon_log_error "'$1' command not found. ${2:-}"; return 1; }
    }
    nomon_validate_slug() {
        local LC_ALL=C
        if [[ -z "$1" || "$1" == *$'\n'* || "$1" == *$'\r'* || "$1" == *".."* || "$1" == *"/"* || ! "$1" =~ ^[a-z][a-z0-9-]*$ ]]; then
            [[ "${2:-}" == "--quiet" ]] || nomon_log_error "invalid extension slug: '$1'"
            return 1
        fi
    }
    nomon_validate_nomon_uuid() {
        local LC_ALL=C
        if [[ -z "$1" || "$1" == *$'\n'* || "$1" == *$'\r'* || "$1" == *".."* || "$1" == *"/"* || ! "$1" =~ ^[a-z][a-z0-9-]*@nomon\.local$ ]]; then
            [[ "${2:-}" == "--quiet" ]] || nomon_log_error "invalid @nomon.local extension UUID: '$1'"
            return 1
        fi
    }
    nomon_split_csv_targets() {
        local raw="$1"
        if [[ "$raw" == *$'\n'* || "$raw" == *$'\r'* ]]; then
            nomon_log_error "invalid extension argument (embedded newline not allowed)."
            return 1
        fi
        if [[ -z "$raw" || "$raw" == ,* || "$raw" == *, ]]; then
            nomon_log_error "empty extension target in '$raw'."
            return 1
        fi
        local -a parts=()
        IFS=',' read -r -a parts <<< "$raw"
        local p
        for p in "${parts[@]}"; do
            p="${p#"${p%%[![:space:]]*}"}"
            p="${p%"${p##*[![:space:]]}"}"
            if [[ -z "$p" ]]; then
                nomon_log_error "empty extension target in '$raw'."
                return 1
            fi
            printf '%s\n' "$p"
        done
    }
    nomon_detect_installed_nomon_slugs() {
        local base="$1"
        [[ -d "$base" ]] || return 0
        local -a found=()
        local -A seen=()
        local entry uuid slug
        while IFS= read -r -d '' entry; do
            [[ -d "$entry" ]] || continue
            uuid="$(basename -- "$entry")"
            nomon_validate_nomon_uuid "$uuid" --quiet || continue
            slug="${uuid%@nomon.local}"
            if [[ -z "${seen[$slug]+x}" ]]; then
                seen["$slug"]=1
                found+=("$slug")
            fi
        done < <(find "$base" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)
        [[ "${#found[@]}" -gt 0 ]] && printf '%s\n' "${found[@]}"
    }
fi

REPO="${NOMON_REPO:-bedwen/nomon}"
INSTALL_BASE="$(nomon_install_base)"
RELEASE_DIR="${NOMON_RELEASE_DIR:-}"
GNOME_EXTENSIONS_BIN="${NOMON_GNOME_EXTENSIONS_BIN:-gnome-extensions}"
XDG_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
[[ "$XDG_DATA_DIR" != "/" ]] && XDG_DATA_DIR="${XDG_DATA_DIR%/}"
MANAGER_DATA_DIR="${XDG_DATA_DIR}/nomon"
BIN_DIR="${NOMON_BIN_DIR:-${HOME}/.local/bin}"
[[ "$BIN_DIR" != "/" ]] && BIN_DIR="${BIN_DIR%/}"
APP_DIR="${XDG_DATA_DIR}/applications"
ICON_DIR="${XDG_DATA_DIR}/icons/hicolor/scalable/apps"

CORE_SLUGS=(clip command file focus inset island shelf)
TAG_REGEX='^v[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$'
ZIP_NAME_REGEX='^[a-z][a-z0-9-]*@nomon\.local\.shell-extension\.zip$'
MANAGER_ARCHIVE_NAME='nomon-manager.tar.gz'
REPO_REGEX='^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'

MODE=""
REQUESTED_EXTS=()
PINNED_TAG=""
DRY_RUN=0
INSTALL_MANAGER=1
HAS_MANAGER_ARCHIVE=0

usage() {
    cat <<EOF
Usage: $0 [OPTIONS]

Install or update Nomon GNOME Shell extensions directly from GitHub Releases
with SHA-256 checksum verification (no git or make required).

Options:
  --update                 Update only currently installed @nomon.local extensions
  --ext <slug[,slug2...]>  Install or update specific extension(s) (repeatable)
  --core                   Install or update the 7 core extensions (${CORE_SLUGS[*]})
  --all                    Install or update all available extensions in the release
  --tag <vX.Y.Z>           Pin a specific GitHub Release tag (default: latest release)
  --no-manager             Skip installing or updating Nomon Manager (~/.local/bin/nomon-manager)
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

validate_zip_name() {
    local name="$1"
    if [[ ! "$name" =~ $ZIP_NAME_REGEX ]] || [[ "$name" == *".."* ]] || [[ "$name" == *"/"* ]]; then
        nomon_log_error "invalid release archive filename: '$name'"
        return 1
    fi
}

parse_ext_arg() {
    local raw="$1"
    local parsed
    parsed="$(nomon_split_csv_targets "$raw")" || exit 1

    local part slug
    while IFS= read -r part; do
        [[ -n "$part" ]] || continue
        if [[ "$part" == *@* ]]; then
            nomon_validate_nomon_uuid "$part" || exit 1
            slug="${part%@nomon.local}"
        else
            slug="$part"
        fi
        nomon_validate_slug "$slug" || exit 1
        REQUESTED_EXTS+=("$slug")
    done <<< "$parsed"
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
        --no-manager)
            INSTALL_MANAGER=0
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

nomon_require_cmd "sha256sum" "Cannot verify release checksums." || exit 1

if [[ "$DRY_RUN" -eq 0 ]]; then
    nomon_require_cmd "$GNOME_EXTENSIONS_BIN" "Install gnome-shell to install extensions." || exit 1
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

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nomon-install.XXXXXX")"
MANAGER_STAGE_DIR=""
MANAGER_WRAPPER_TMP=""
cleanup_install_tmp() {
    rm -rf -- "$TMP_DIR"
    if [[ -n "${MANAGER_STAGE_DIR:-}" && -e "$MANAGER_STAGE_DIR" ]]; then
        rm -rf -- "$MANAGER_STAGE_DIR"
    fi
    if [[ -n "${MANAGER_WRAPPER_TMP:-}" && -e "$MANAGER_WRAPPER_TMP" ]]; then
        rm -f -- "$MANAGER_WRAPPER_TMP"
    fi
}
trap cleanup_install_tmp EXIT

if [[ -n "$PINNED_TAG" ]]; then
    RELEASE_TAG="$PINNED_TAG"
else
    RELEASE_TAG="$(resolve_latest_tag)"
fi

nomon_log_info "Release: ${RELEASE_TAG} (${REPO})"

SUMS_PATH="$TMP_DIR/SHA256SUMS.txt"
fetch_release_asset "SHA256SUMS.txt" "$SUMS_PATH"

declare -A CHECKSUMS=()
AVAILABLE_SLUGS=()

while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line%$'\r'}"
    [[ -z "$line" ]] && continue
    if [[ ! "$line" =~ ^([0-9a-fA-F]{64})[[:space:]]+\*?([a-z][a-z0-9-]*@nomon\.local\.shell-extension\.zip|nomon-manager\.tar\.gz)$ ]]; then
        echo "Error: invalid or unsafe entry in SHA256SUMS.txt: $line" >&2
        exit 1
    fi
    hash="${BASH_REMATCH[1]}"
    asset_name="${BASH_REMATCH[2]}"
    if [[ -n "${CHECKSUMS[$asset_name]+x}" ]]; then
        echo "Error: duplicate entry in SHA256SUMS.txt for $asset_name" >&2
        exit 1
    fi
    if [[ "$asset_name" == "$MANAGER_ARCHIVE_NAME" ]]; then
        CHECKSUMS["$asset_name"]="$hash"
        HAS_MANAGER_ARCHIVE=1
    else
        validate_zip_name "$asset_name" || exit 1
        CHECKSUMS["$asset_name"]="$hash"
        slug="${asset_name%@nomon.local.shell-extension.zip}"
        AVAILABLE_SLUGS+=("$slug")
    fi
done < "$SUMS_PATH"

if [[ "${#AVAILABLE_SLUGS[@]}" -eq 0 ]]; then
    echo "Error: SHA256SUMS.txt contains no valid @nomon.local extension archives." >&2
    exit 1
fi

TARGET_SLUGS=()
declare -A SEEN_TARGETS=()

add_target_slug() {
    local slug="$1"
    nomon_validate_slug "$slug" || exit 1
    if [[ -z "${SEEN_TARGETS[$slug]+x}" ]]; then
        SEEN_TARGETS["$slug"]=1
        TARGET_SLUGS+=("$slug")
    fi
}

if [[ -z "$MODE" || "$MODE" == "update" ]]; then
    INSTALLED_SLUGS=()
    while IFS= read -r slug; do
        [[ -n "$slug" ]] && INSTALLED_SLUGS+=("$slug")
    done < <(nomon_detect_installed_nomon_slugs "$INSTALL_BASE")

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
    if [[ "$INSTALL_MANAGER" -eq 0 ]]; then
        echo "  - Nomon Manager: skipped (--no-manager)"
    elif [[ "$HAS_MANAGER_ARCHIVE" -eq 1 ]]; then
        echo "  - Nomon Manager (${MANAGER_ARCHIVE_NAME}, sha256=${CHECKSUMS[$MANAGER_ARCHIVE_NAME]}) -> ${MANAGER_DATA_DIR} and ${BIN_DIR}/nomon-manager"
    else
        nomon_log_warn "Release ${RELEASE_TAG} does not include ${MANAGER_ARCHIVE_NAME}; Nomon Manager would be skipped."
    fi
    echo "Dry run complete (no files were installed)."
    exit 0
fi

validate_manager_tarball() {
    local archive_path="$1"
    local entry_count=0
    local has_manager_entry=0
    local tar_list tar_verbose entry normalized line entry_type

    if ! tar_list="$(tar -tzf "$archive_path")"; then
        nomon_log_error "failed to inspect ${MANAGER_ARCHIVE_NAME}."
        return 1
    fi

    while IFS= read -r entry; do
        [[ -z "$entry" ]] && continue
        entry_count=$((entry_count + 1))
        if [[ "$entry" == /* || "$entry" == *".."* ]]; then
            nomon_log_error "unsafe path in ${MANAGER_ARCHIVE_NAME}: '$entry'"
            return 1
        fi
        normalized="${entry#./}"
        if [[ "$normalized" == "tools/manager.js" ]]; then
            has_manager_entry=1
        fi
    done <<< "$tar_list"

    if [[ "$entry_count" -eq 0 ]]; then
        nomon_log_error "${MANAGER_ARCHIVE_NAME} is empty."
        return 1
    fi

    if ! tar_verbose="$(LC_ALL=C tar -tvzf "$archive_path")"; then
        nomon_log_error "failed to inspect entries in ${MANAGER_ARCHIVE_NAME}."
        return 1
    fi

    while IFS= read -r line; do
        [[ -z "$line" ]] && continue
        entry_type="${line:0:1}"
        if [[ "$entry_type" != "-" && "$entry_type" != "d" ]]; then
            nomon_log_error "unsafe entry type '${entry_type}' in ${MANAGER_ARCHIVE_NAME}: ${line}"
            return 1
        fi
    done <<< "$tar_verbose"

    if [[ "$has_manager_entry" -ne 1 ]]; then
        nomon_log_error "${MANAGER_ARCHIVE_NAME} is missing required tools/manager.js entrypoint."
        return 1
    fi
}

install_manager_archive() {
    if [[ "$INSTALL_MANAGER" -eq 0 ]]; then
        return 0
    fi
    if [[ "$HAS_MANAGER_ARCHIVE" -eq 0 ]]; then
        nomon_log_warn "Release ${RELEASE_TAG} does not include ${MANAGER_ARCHIVE_NAME}; skipping Nomon Manager installation."
        return 0
    fi

    nomon_require_cmd "tar" "Cannot unpack ${MANAGER_ARCHIVE_NAME}." || return 1

    if [[ -z "$MANAGER_DATA_DIR" || "$MANAGER_DATA_DIR" == "/" ]]; then
        nomon_log_error "invalid Nomon Manager target directory: '$MANAGER_DATA_DIR'"
        return 1
    fi

    local expected_hash="${CHECKSUMS[$MANAGER_ARCHIVE_NAME]}"
    local archive_path="$TMP_DIR/$MANAGER_ARCHIVE_NAME"

    echo "==> Downloading ${MANAGER_ARCHIVE_NAME}..."
    fetch_release_asset "$MANAGER_ARCHIVE_NAME" "$archive_path"

    if ! (cd "$TMP_DIR" && printf '%s  %s\n' "$expected_hash" "$MANAGER_ARCHIVE_NAME" | sha256sum -c --status -); then
        echo "Error: SHA-256 checksum verification failed for ${MANAGER_ARCHIVE_NAME}. Aborting installation." >&2
        return 1
    fi
    echo "Verified SHA-256: ${MANAGER_ARCHIVE_NAME}"

    validate_manager_tarball "$archive_path" || return 1

    local parent_dir
    parent_dir="$(dirname -- "$MANAGER_DATA_DIR")"
    mkdir -p -- "$parent_dir"

    MANAGER_STAGE_DIR="$(mktemp -d "${parent_dir}/.nomon-manager-stage.XXXXXX")"
    tar --no-same-owner --no-same-permissions -xzf "$archive_path" -C "$MANAGER_STAGE_DIR"

    if [[ ! -f "$MANAGER_STAGE_DIR/tools/manager.js" || -L "$MANAGER_STAGE_DIR/tools/manager.js" ]]; then
        nomon_log_error "unpacked ${MANAGER_ARCHIVE_NAME} is missing a valid regular tools/manager.js file."
        return 1
    fi

    if [[ -e "$MANAGER_DATA_DIR" || -L "$MANAGER_DATA_DIR" ]]; then
        local backup_dir
        backup_dir="$(mktemp -d "${parent_dir}/.nomon-manager-backup.XXXXXX")"
        mv -T -- "$MANAGER_DATA_DIR" "$backup_dir/prev"
        if mv -T -- "$MANAGER_STAGE_DIR" "$MANAGER_DATA_DIR"; then
            MANAGER_STAGE_DIR=""
            rm -rf -- "$backup_dir"
        else
            mv -T -- "$backup_dir/prev" "$MANAGER_DATA_DIR" || true
            rm -rf -- "$backup_dir"
            return 1
        fi
    else
        mv -T -- "$MANAGER_STAGE_DIR" "$MANAGER_DATA_DIR"
        MANAGER_STAGE_DIR=""
    fi

    mkdir -p -- "$BIN_DIR"
    local manager_entry_escaped
    manager_entry_escaped="$(printf '%q' "$MANAGER_DATA_DIR/tools/manager.js")"
    MANAGER_WRAPPER_TMP="$(mktemp "$BIN_DIR/.nomon-manager.XXXXXX")"
    printf '#!/usr/bin/env bash\nexec gjs -m %s "$@"\n' "$manager_entry_escaped" > "$MANAGER_WRAPPER_TMP"
    chmod 0755 -- "$MANAGER_WRAPPER_TMP"
    mv -f -- "$MANAGER_WRAPPER_TMP" "$BIN_DIR/nomon-manager"
    MANAGER_WRAPPER_TMP=""

    local desktop_template="$MANAGER_DATA_DIR/assets/local.nomon.Manager.desktop.in"
    if [[ -f "$desktop_template" && ! -L "$desktop_template" ]]; then
        mkdir -p -- "$APP_DIR"
        awk -v rep="$BIN_DIR/nomon-manager" '{
            while ((i = index($0, "@EXEC@")) > 0) {
                $0 = substr($0, 1, i - 1) rep substr($0, i + 6)
            }
            print
        }' "$desktop_template" > "$APP_DIR/local.nomon.Manager.desktop"
        if nomon_has_cmd update-desktop-database; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
    fi

    local icon_src="$MANAGER_DATA_DIR/assets/icons/hicolor/scalable/apps/local.nomon.Manager.svg"
    if [[ -f "$icon_src" && ! -L "$icon_src" ]]; then
        mkdir -p -- "$ICON_DIR"
        cp -- "$icon_src" "$ICON_DIR/local.nomon.Manager.svg"
    fi

    echo "Installed Nomon Manager: ${MANAGER_DATA_DIR} (wrapper: ${BIN_DIR}/nomon-manager)"
}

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

install_manager_archive || exit 1

echo ""
echo "Installed/updated ${#TARGET_SLUGS[@]} Nomon extension(s) from release ${RELEASE_TAG}: ${TARGET_SLUGS[*]}."
echo "Note: On Wayland, log out and log back in for GNOME Shell to reload installed or updated extensions."
