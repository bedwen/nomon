# shellcheck shell=bash
# Shared shell validation, path resolution, logging, and extension discovery
# helpers for Nomon repository scripts.
#
# Intended to be sourced by scripts/*.sh. Callers control their own shell
# options (for example, `set -euo pipefail` or `set -uo pipefail`).

if [[ -n "${_NOMON_COMMON_SH_LOADED:-}" ]]; then
    return 0
fi
_NOMON_COMMON_SH_LOADED=1

# ---------------------------------------------------------------------------
# Logging & optional TTY color helpers
# ---------------------------------------------------------------------------

_nomon_use_color() {
    local fd="$1"
    [[ -z "${NO_COLOR:-}" && "${TERM:-dumb}" != "dumb" && -t "$fd" ]]
}

nomon_log_info() {
    if _nomon_use_color 1; then
        printf '\033[1;34m==>\033[0m %s\n' "$*"
    else
        printf '==> %s\n' "$*"
    fi
}

nomon_log_warn() {
    if _nomon_use_color 2; then
        printf '\033[1;33mWarning:\033[0m %s\n' "$*" >&2
    else
        printf 'Warning: %s\n' "$*" >&2
    fi
}

nomon_log_error() {
    if _nomon_use_color 2; then
        printf '\033[1;31mError:\033[0m %s\n' "$*" >&2
    else
        printf 'Error: %s\n' "$*" >&2
    fi
}

# ---------------------------------------------------------------------------
# Path & directory resolution helpers
# ---------------------------------------------------------------------------

nomon_script_dir() {
    local source_path="$1"
    cd -- "$(dirname -- "$source_path")" && pwd -P
}

nomon_repo_root() {
    local source_path="$1"
    cd -- "$(dirname -- "$source_path")/.." && pwd -P
}

nomon_install_base() {
    local base="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"
    if [[ "$base" != "/" ]]; then
        base="${base%/}"
    fi
    printf '%s\n' "$base"
}

# ---------------------------------------------------------------------------
# Required-tool checks
# ---------------------------------------------------------------------------

nomon_has_cmd() {
    local cmd="$1"
    [[ -n "$cmd" ]] || return 1
    if [[ "$cmd" == */* ]]; then
        [[ -x "$cmd" && ! -d "$cmd" ]]
    else
        command -v -- "$cmd" >/dev/null 2>&1
    fi
}

nomon_require_cmd() {
    local cmd="$1"
    local hint="${2:-}"
    if nomon_has_cmd "$cmd"; then
        return 0
    fi
    if [[ -n "$hint" ]]; then
        nomon_log_error "'$cmd' command not found. $hint"
    else
        nomon_log_error "'$cmd' command not found."
    fi
    return 1
}

# ---------------------------------------------------------------------------
# Strict validation & target list parsing helpers
# ---------------------------------------------------------------------------

nomon_trim_whitespace() {
    local s="$1"
    s="${s#"${s%%[![:space:]]*}"}"
    s="${s%"${s##*[![:space:]]}"}"
    printf '%s' "$s"
}

nomon_validate_slug() {
    local slug="$1"
    local quiet=0
    if [[ "${2:-}" == "--quiet" ]]; then
        quiet=1
    fi

    local LC_ALL=C
    if [[ -z "$slug" || "$slug" == *$'\n'* || "$slug" == *$'\r'* || "$slug" == *".."* || "$slug" == *"/"* || ! "$slug" =~ ^[a-z][a-z0-9-]*$ ]]; then
        if [[ "$quiet" -eq 0 ]]; then
            nomon_log_error "invalid extension slug: '$slug'"
        fi
        return 1
    fi
    return 0
}

nomon_validate_uuid() {
    local uuid="$1"
    local quiet=0
    if [[ "${2:-}" == "--quiet" ]]; then
        quiet=1
    fi

    local LC_ALL=C
    if [[ -z "$uuid" || "$uuid" == *$'\n'* || "$uuid" == *$'\r'* || "$uuid" == *".."* || "$uuid" == *"/"* || ! "$uuid" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9._-]+$ ]]; then
        if [[ "$quiet" -eq 0 ]]; then
            nomon_log_error "invalid extension uuid in metadata.json: '$uuid'"
        fi
        return 1
    fi
    return 0
}

# Validates a @nomon.local extension UUID.
# Usage: nomon_validate_nomon_uuid <uuid> [--compat] [--quiet]
#   Default: strict lowercase ^[a-z][a-z0-9-]*@nomon\.local$
#   --compat: allows legacy mixed-case/dot/underscore @nomon.local UUIDs (for uninstall)
nomon_validate_nomon_uuid() {
    local uuid="$1"
    shift || true
    local compat=0
    local quiet=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --compat) compat=1 ;;
            --quiet)  quiet=1 ;;
        esac
        shift
    done

    local LC_ALL=C
    local pattern='^[a-z][a-z0-9-]*@nomon\.local$'
    if [[ "$compat" -eq 1 ]]; then
        pattern='^[A-Za-z0-9][A-Za-z0-9._-]*@[Nn][Oo][Mm][Oo][Nn]\.[Ll][Oo][Cc][Aa][Ll]$'
    fi

    if [[ -z "$uuid" || "$uuid" == *$'\n'* || "$uuid" == *$'\r'* || "$uuid" == *".."* || "$uuid" == *"/"* || ! "$uuid" =~ $pattern ]]; then
        if [[ "$quiet" -eq 0 ]]; then
            nomon_log_error "invalid @nomon.local extension uuid: '$uuid'"
        fi
        return 1
    fi
    return 0
}

# Splits a comma-separated extension target argument into newline-delimited
# trimmed tokens while rejecting embedded newlines, leading/trailing commas,
# and empty tokens.
nomon_split_csv_targets() {
    local raw="$1"
    if [[ "$raw" == *$'\n'* || "$raw" == *$'\r'* ]]; then
        nomon_log_error "invalid extension target (embedded newline not allowed)."
        return 1
    fi
    if [[ -z "$raw" || "$raw" == ,* || "$raw" == *, ]]; then
        nomon_log_error "empty extension target in '$raw'."
        return 1
    fi

    local -a parts=()
    IFS=',' read -r -a parts <<< "$raw"
    if [[ "${#parts[@]}" -eq 0 ]]; then
        nomon_log_error "empty extension target."
        return 1
    fi

    local -a trimmed=()
    local part
    for part in "${parts[@]}"; do
        part="$(nomon_trim_whitespace "$part")"
        if [[ -z "$part" ]]; then
            nomon_log_error "empty extension target in '$raw'."
            return 1
        fi
        trimmed+=("$part")
    done

    printf '%s\n' "${trimmed[@]}"
}

# ---------------------------------------------------------------------------
# Metadata & extension discovery / filtering helpers
# ---------------------------------------------------------------------------

nomon_json_get_string() {
    local json_file="$1"
    local field="$2"
    [[ -f "$json_file" ]] || return 1

    if nomon_has_cmd jq; then
        jq -r --arg k "$field" '.[$k] // empty' -- "$json_file" 2>/dev/null || true
    elif nomon_has_cmd python3; then
        python3 -I -c '
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        val = json.load(fh).get(sys.argv[2], "")
    if isinstance(val, str):
        print(val)
except Exception:
    pass
' "$json_file" "$field" 2>/dev/null || true
    else
        sed -nE "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"([^\"]+)\".*/\\1/p" -- "$json_file" | head -n 1
    fi
}

nomon_get_uuid() {
    local ext_dir="$1"
    nomon_json_get_string "$ext_dir/metadata.json" "uuid"
}

nomon_is_experimental() {
    local ext_dir="$1"
    local meta="$ext_dir/metadata.json"
    [[ -f "$meta" ]] || return 1

    if nomon_has_cmd jq; then
        jq -e '(.experimental == true) or ((.name // "") | test("\\(Experimental\\)"; "i"))' -- "$meta" >/dev/null 2>&1
        return $?
    elif nomon_has_cmd python3; then
        python3 -I -c '
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        m = json.load(fh)
except Exception:
    sys.exit(1)
is_exp = (m.get("experimental") is True) or ("(experimental)" in str(m.get("name", "")).lower())
sys.exit(0 if is_exp else 1)
' "$meta" 2>/dev/null
        return $?
    else
        grep -Eq '"experimental"[[:space:]]*:[[:space:]]*true\b' -- "$meta" \
            || grep -Eiq '"name"[[:space:]]*:[[:space:]]*"[^"]*\(Experimental\)[^"]*"' -- "$meta"
        return $?
    fi
}

# Discovers valid extension slugs under <extensions_dir> (directories containing
# metadata.json whose basename is a valid slug), sorted lexicographically.
# Usage: nomon_discover_extension_slugs <extensions_dir> [--core-only]
nomon_discover_extension_slugs() {
    local extensions_dir="$1"
    local core_only=0
    if [[ "${2:-}" == "--core-only" ]]; then
        core_only=1
    fi

    [[ -d "$extensions_dir" ]] || return 0

    local -a slugs=()
    local meta_path ext_dir slug
    while IFS= read -r -d '' meta_path; do
        ext_dir="$(dirname -- "$meta_path")"
        slug="$(basename -- "$ext_dir")"
        nomon_validate_slug "$slug" --quiet || continue
        if [[ "$core_only" -eq 1 ]] && nomon_is_experimental "$ext_dir"; then
            continue
        fi
        slugs+=("$slug")
    done < <(find "$extensions_dir" -mindepth 2 -maxdepth 2 -type f -name 'metadata.json' -print0 2>/dev/null | sort -z)

    if [[ "${#slugs[@]}" -gt 0 ]]; then
        printf '%s\n' "${slugs[@]}"
    fi
}

# Detects installed @nomon.local extension slugs under <install_base>,
# sorted lexicographically and deduplicated.
nomon_detect_installed_nomon_slugs() {
    local install_base="$1"
    [[ -d "$install_base" ]] || return 0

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
    done < <(find "$install_base" -mindepth 1 -maxdepth 1 -print0 2>/dev/null | sort -z)

    if [[ "${#found[@]}" -gt 0 ]]; then
        printf '%s\n' "${found[@]}"
    fi
}
