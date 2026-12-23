#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
SHARED_DIR="$ROOT_DIR/shared"
DIST_DIR="$ROOT_DIR/dist"
INSTALL_BASE="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"

MODE="build"
TARGET=""

usage() {
    cat <<EOF
Usage: $0 [--build|--install|--pack|--uninstall] [extension-slug]
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --build)     MODE="build"; shift ;;
        --install)   MODE="install"; shift ;;
        --pack)      MODE="pack"; shift ;;
        --uninstall) MODE="uninstall"; shift ;;
        -h|--help)   usage; exit 0 ;;
        --)
            shift
            if [[ $# -gt 1 ]]; then
                echo "Error: unexpected extra arguments." >&2
                exit 1
            fi
            if [[ $# -eq 1 ]]; then
                if [[ -n "$TARGET" ]]; then
                    echo "Error: multiple extension targets specified." >&2
                    exit 1
                fi
                TARGET="$1"
                shift
            fi
            ;;
        -*)
            echo "Error: unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
        *)
            if [[ -n "$TARGET" ]]; then
                echo "Error: multiple extension targets specified." >&2
                exit 1
            fi
            TARGET="$1"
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
    if [[ ! "$uuid" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]] || [[ "$uuid" == *".."* ]]; then
        echo "Error: invalid extension uuid in metadata.json: $uuid" >&2
        return 1
    fi
}

get_uuid() {
    local meta="$1/metadata.json"
    sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1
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
        [[ -n "$ref" ]] && queue+=("$ref")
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
        local rel="${queue[$idx]}"
        idx=$((idx + 1))

        rel="${rel#./}"
        [[ -z "$rel" || -n "${seen[$rel]+x}" ]] && continue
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
        if [[ -d "$INSTALL_BASE/$uuid" ]]; then
            rm -rf -- "$INSTALL_BASE/$uuid"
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

if [[ -n "$TARGET" ]]; then
    validate_slug "$TARGET" || exit 1
    if [[ ! -d "$EXTENSIONS_DIR/$TARGET" ]]; then
        echo "Error: extensions/$TARGET not found." >&2
        exit 1
    fi
    build_one "$EXTENSIONS_DIR/$TARGET"
else
    if [[ ! -d "$EXTENSIONS_DIR" ]] || [[ -z "$(ls -A "$EXTENSIONS_DIR" 2>/dev/null)" ]]; then
        echo "No extensions found under extensions/. Run 'make new NAME=sample' to scaffold one."
        exit 0
    fi
    for dir in "$EXTENSIONS_DIR"/*; do
        [[ -d "$dir" ]] && build_one "$dir"
    done
fi
