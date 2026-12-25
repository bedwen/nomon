#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
SHARED_DIR="$ROOT_DIR/shared"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
INSTALL_BASE="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"

MODE="build"
INCLUDE_ALL=0
RAW_TARGETS=()

usage() {
    cat <<EOF
Usage: $0 [--build|--install|--pack|--uninstall] [--all] [extension-slug ...]
       $0 --install island inset
       $0 --install island,inset
       $0 --install all
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --build)     MODE="build"; shift ;;
        --install)   MODE="install"; shift ;;
        --pack)      MODE="pack"; shift ;;
        --uninstall) MODE="uninstall"; shift ;;
        --all)       INCLUDE_ALL=1; shift ;;
        -h|--help)   usage; exit 0 ;;
        --)
            shift
            while [[ $# -gt 0 ]]; do
                RAW_TARGETS+=("$1")
                shift
            done
            ;;
        -*)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
        *)
            RAW_TARGETS+=("$1")
            shift
            ;;
    esac
done

validate_slug() {
    local slug="$1"
    if [[ ! "$slug" =~ ^[a-z][a-z0-9-]*$ ]]; then
        echo "Error: invalid extension slug: $slug" >&2
        return 1
    fi
}

validate_uuid() {
    local uuid="$1"
    if [[ ! "$uuid" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9._-]+$ ]] || [[ "$uuid" == *".."* ]]; then
        echo "Error: invalid extension uuid in metadata.json: $uuid" >&2
        return 1
    fi
}

validate_nomon_uuid() {
    local uuid="$1"
    if [[ ! "$uuid" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*@[Nn][Oo][Mm][Oo][Nn]\.[Ll][Oo][Cc][Aa][Ll]$ ]] || [[ "$uuid" == *".."* ]] || [[ "$uuid" == *"/"* ]]; then
        echo "Error: invalid @nomon.local extension uuid: $uuid" >&2
        return 1
    fi
}

uninstall_uuid() {
    local uuid="$1"
    validate_nomon_uuid "$uuid" || return 1

    local target_dir="$INSTALL_BASE/$uuid"
    if [[ "$(dirname "$target_dir")" != "$INSTALL_BASE" || "$(basename "$target_dir")" != "$uuid" ]]; then
        echo "Error: refusing to remove path outside extensions directory: $uuid" >&2
        return 1
    fi

    if [[ -e "$target_dir" || -L "$target_dir" ]]; then
        rm -rf -- "$target_dir"
        echo "Uninstalled: $uuid"
    else
        echo "Not installed: $uuid"
    fi
}

get_uuid() {
    local meta="$1/metadata.json"
    sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1
}

is_experimental() {
    local meta="$1/metadata.json"
    [[ -f "$meta" ]] || return 1

    if command -v jq >/dev/null 2>&1; then
        jq -e '(.experimental == true) or ((.name // "") | test("\\(Experimental\\)"; "i"))' "$meta" >/dev/null 2>&1
        return $?
    elif command -v python3 >/dev/null 2>&1; then
        python3 -I -c '
import json, sys
try:
    m = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    sys.exit(1)
is_exp = (m.get("experimental") is True) or ("(experimental)" in str(m.get("name", "")).lower())
sys.exit(0 if is_exp else 1)
' "$meta" 2>/dev/null
        return $?
    else
        grep -Eq '"experimental"[[:space:]]*:[[:space:]]*true\b' "$meta" \
            || grep -Eiq '"name"[[:space:]]*:[[:space:]]*"[^"]*\(Experimental\)[^"]*"' "$meta"
        return $?
    fi
}

bundle_shared_modules() {
    local ext_dir="$1"
    local out_dir="$2"

    [[ -d "$SHARED_DIR" ]] || return 0

    local -a queue=()
    local -A seen=()
    local ref

    # Discover direct lib/shared/*.js imports from the extension's JS files
    while IFS= read -r ref; do
        [[ -n "$ref" ]] || continue
        local norm_ref
        norm_ref="$(realpath -m --relative-to="$SHARED_DIR" "$SHARED_DIR/$ref" 2>/dev/null || true)"
        if [[ -z "$norm_ref" || "$norm_ref" == ../* || "$norm_ref" == ".." || "$norm_ref" == /* ]]; then
            echo "Error: refusing to bundle shared module outside shared/: $ref" >&2
            return 1
        fi
        queue+=("$norm_ref")
    done < <(
        {
            find "$ext_dir" -type f -name '*.js' -print0 2>/dev/null \
                | xargs -0 -r grep -hEo "from[[:space:]]+['\"][^'\"]*lib/shared/[A-Za-z0-9_./-]+\.js['\"]|import[[:space:]]*\([[:space:]]*['\"][^'\"]*lib/shared/[A-Za-z0-9_./-]+\.js['\"]" 2>/dev/null \
                | sed -nE "s|.*lib/shared/([A-Za-z0-9_./-]+\.js).*|\1|p" \
                | sort -u
        } || true
    )

    local idx=0
    while [[ "$idx" -lt "${#queue[@]}" ]]; do
        local raw_rel="${queue[$idx]}"
        idx=$((idx + 1))

        local rel
        rel="$(realpath -m --relative-to="$SHARED_DIR" "$SHARED_DIR/$raw_rel" 2>/dev/null || true)"
        if [[ -z "$rel" || "$rel" == ../* || "$rel" == ".." || "$rel" == /* ]]; then
            echo "Error: refusing to bundle shared module outside shared/: $raw_rel" >&2
            return 1
        fi
        [[ -n "${seen[$rel]+x}" ]] && continue
        seen["$rel"]=1

        local src="$SHARED_DIR/$rel"
        [[ -f "$src" ]] || continue

        local dest="$out_dir/lib/shared/$rel"
        mkdir -p "$(dirname "$dest")"
        cp -a "$src" "$dest"

        # Follow relative imports within shared/ (./ or ../)
        local rel_dir
        rel_dir="$(dirname "$rel")"
        local dep_raw
        while IFS= read -r dep_raw; do
            [[ -z "$dep_raw" ]] && continue
            local joined
            if [[ "$rel_dir" == "." ]]; then
                joined="$dep_raw"
            else
                joined="$rel_dir/$dep_raw"
            fi
            local norm
            norm="$(realpath -m --relative-to="$SHARED_DIR" "$SHARED_DIR/$joined" 2>/dev/null || true)"
            if [[ -n "$norm" && "$norm" != ../* && "$norm" != ".." && -z "${seen[$norm]+x}" ]]; then
                queue+=("$norm")
            fi
        done < <(
            {
                grep -hEo "from[[:space:]]+['\"]\.\.?/[A-Za-z0-9_./-]+\.js['\"]|import[[:space:]]*\([[:space:]]*['\"]\.\.?/[A-Za-z0-9_./-]+\.js['\"]" "$src" 2>/dev/null \
                    | sed -nE "s|.*['\"](\.\.?/[A-Za-z0-9_./-]+\.js)['\"].*|\1|p"
            } || true
        )
    done
}

build_one() {
    local ext_dir="$1"
    local slug
    slug="$(basename "$ext_dir")"

    if [[ ! -f "$ext_dir/metadata.json" ]]; then
        echo "Skipping (missing metadata.json): $slug" >&2
        return 0
    fi

    local uuid
    uuid="$(get_uuid "$ext_dir")"
    if [[ -z "$uuid" ]]; then
        echo "Error: uuid not found in $slug/metadata.json." >&2
        return 1
    fi
    validate_uuid "$uuid" || return 1

    if [[ "$MODE" == "uninstall" ]]; then
        local target_dir="$INSTALL_BASE/$uuid"
        if [[ -e "$target_dir" || -L "$target_dir" ]]; then
            rm -rf -- "$target_dir"
            echo "Uninstalled: $uuid"
        else
            echo "Not installed: $uuid"
        fi
        return 0
    fi

    local out_dir="$DIST_DIR/$uuid"
    rm -rf -- "$out_dir"
    mkdir -p "$out_dir"

    cp -a "$ext_dir/." "$out_dir/"

    # Exclude development/test-only files from build and packaged artifacts
    rm -f -- "$out_dir/test-visual-scenario.sh"

    # Bundle only shared core modules referenced by this extension
    bundle_shared_modules "$ext_dir" "$out_dir"

    # Compile GSettings schemas if present
    if [[ -d "$out_dir/schemas" ]] && compgen -G "$out_dir/schemas/*.xml" > /dev/null; then
        glib-compile-schemas "$out_dir/schemas"
    fi

    echo "Built: $slug -> dist/$uuid"

    if [[ "$MODE" == "install" ]]; then
        mkdir -p "$INSTALL_BASE"
        rm -rf -- "$INSTALL_BASE/$uuid"
        cp -a "$out_dir" "$INSTALL_BASE/$uuid"
        echo "Installed: $INSTALL_BASE/$uuid"
    elif [[ "$MODE" == "pack" ]]; then
        local pack_out="$DIST_DIR/${uuid}.shell-extension.zip"
        rm -f -- "$pack_out"
        local extra_args=()
        for entry in "$out_dir"/*; do
            [[ -e "$entry" ]] || continue
            local entry_name
            entry_name="$(basename "$entry")"
            if [[ -d "$entry" ]]; then
                if [[ "$entry_name" != "schemas" && "$entry_name" != "po" && "$entry_name" != "locale" ]]; then
                    extra_args+=(--extra-source="$entry_name")
                fi
            elif [[ -f "$entry" && "$entry_name" == *.js && "$entry_name" != "extension.js" && "$entry_name" != "prefs.js" ]]; then
                extra_args+=(--extra-source="$entry_name")
            fi
        done
        gnome-extensions pack "$out_dir" \
            --force \
            --out-dir="$DIST_DIR" \
            "${extra_args[@]}"
        echo "Packaged: $pack_out"
    fi
}

TARGETS=()
UUID_UNINSTALL_TARGETS=()
declare -A SEEN_TARGETS=()
declare -A SEEN_UUID_TARGETS=()

for raw in "${RAW_TARGETS[@]}"; do
    if [[ "$raw" == *$'\n'* || "$raw" == *$'\r'* ]]; then
        echo "Error: invalid extension target (embedded newline not allowed)." >&2
        exit 1
    fi
    if [[ -z "$raw" || "$raw" == ,* || "$raw" == *, ]]; then
        echo "Error: empty extension target in \"$raw\"." >&2
        exit 1
    fi
    # Split comma-separated lists (e.g. island,inset) while rejecting empty tokens
    IFS=',' read -r -a parts <<< "$raw"
    if [[ "${#parts[@]}" -eq 0 ]]; then
        echo "Error: empty extension target." >&2
        exit 1
    fi
    for part in "${parts[@]}"; do
        # Trim leading/trailing whitespace
        part="${part#"${part%%[![:space:]]*}"}"
        part="${part%"${part##*[![:space:]]}"}"
        if [[ -z "$part" ]]; then
            echo "Error: empty extension target in \"$raw\"." >&2
            exit 1
        fi
        if [[ "$part" == "all" ]]; then
            INCLUDE_ALL=1
            continue
        fi
        if [[ "$MODE" == "uninstall" && "$part" == *@* ]]; then
            validate_nomon_uuid "$part" || exit 1
            if [[ -z "${SEEN_UUID_TARGETS[$part]+x}" ]]; then
                SEEN_UUID_TARGETS["$part"]=1
                UUID_UNINSTALL_TARGETS+=("$part")
            fi
            continue
        fi
        validate_slug "$part" || exit 1
        if [[ ! -d "$EXTENSIONS_DIR/$part" ]]; then
            echo "Error: extensions/$part not found." >&2
            exit 1
        fi
        if [[ -z "${SEEN_TARGETS[$part]+x}" ]]; then
            SEEN_TARGETS["$part"]=1
            TARGETS+=("$part")
        fi
    done
done

if [[ "$MODE" == "pack" ]] && ! command -v gnome-extensions >/dev/null 2>&1; then
    echo "Error: gnome-extensions command not found. Install gnome-shell to package extensions." >&2
    exit 1
fi

if [[ "$INCLUDE_ALL" -eq 1 ]]; then
    if [[ ! -d "$EXTENSIONS_DIR" ]] || [[ -z "$(ls -A "$EXTENSIONS_DIR" 2>/dev/null)" ]]; then
        echo "No extensions found under extensions/. Run 'make new NAME=sample' to scaffold one."
        exit 0
    fi
    for dir in "$EXTENSIONS_DIR"/*; do
        [[ -d "$dir" ]] && build_one "$dir"
    done
elif [[ "${#TARGETS[@]}" -gt 0 || "${#UUID_UNINSTALL_TARGETS[@]}" -gt 0 ]]; then
    for slug in "${TARGETS[@]}"; do
        build_one "$EXTENSIONS_DIR/$slug"
    done
    for uuid in "${UUID_UNINSTALL_TARGETS[@]}"; do
        uninstall_uuid "$uuid"
    done
elif [[ "$MODE" == "uninstall" ]]; then
    echo "Error: --uninstall requires explicit extension target(s) or --all." >&2
    usage >&2
    exit 1
else
    if [[ ! -d "$EXTENSIONS_DIR" ]] || [[ -z "$(ls -A "$EXTENSIONS_DIR" 2>/dev/null)" ]]; then
        echo "No extensions found under extensions/. Run 'make new NAME=sample' to scaffold one."
        exit 0
    fi
    for dir in "$EXTENSIONS_DIR"/*; do
        [[ -d "$dir" ]] || continue
        if [[ "$MODE" == "install" ]] && is_experimental "$dir"; then
            slug="$(basename "$dir")"
            echo "Skipping experimental extension by default: $slug (opt in with EXT=$slug or EXTS=all)"
            continue
        fi
        build_one "$dir"
    done
fi
