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
        *)           TARGET="$1"; shift ;;
    esac
done

get_uuid() {
    local meta="$1/metadata.json"
    sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1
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

    if [[ "$MODE" == "uninstall" ]]; then
        if [[ -d "$INSTALL_BASE/$uuid" ]]; then
            rm -rf "$INSTALL_BASE/$uuid"
            echo "Uninstalled: $uuid"
        else
            echo "Not installed: $uuid"
        fi
        return 0
    fi

    local out_dir="$DIST_DIR/$uuid"
    rm -rf "$out_dir"
    mkdir -p "$out_dir"

    cp -a "$ext_dir/." "$out_dir/"

    # Exclude development/test-only files from build and packaged artifacts
    rm -f "$out_dir/test-visual-scenario.sh"

    # Bundle shared core modules independently into the extension
    if [[ -d "$SHARED_DIR" ]]; then
        mkdir -p "$out_dir/lib/shared"
        cp -a "$SHARED_DIR/." "$out_dir/lib/shared/"
    fi

    # Compile GSettings schemas if present
    if [[ -d "$out_dir/schemas" ]] && compgen -G "$out_dir/schemas/*.xml" > /dev/null; then
        glib-compile-schemas "$out_dir/schemas"
    fi

    echo "Built: $slug -> dist/$uuid"

    if [[ "$MODE" == "install" ]]; then
        mkdir -p "$INSTALL_BASE"
        rm -rf "$INSTALL_BASE/$uuid"
        cp -a "$out_dir" "$INSTALL_BASE/$uuid"
        echo "Installed: $INSTALL_BASE/$uuid"
    elif [[ "$MODE" == "pack" ]]; then
        local pack_out="$DIST_DIR/${uuid}.shell-extension.zip"
        rm -f "$pack_out"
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
