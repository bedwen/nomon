#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ -f "$SCRIPT_DIR/lib/common.sh" ]]; then
    # shellcheck source=lib/common.sh
    source "$SCRIPT_DIR/lib/common.sh"
else
    # Minimal inline fallback when build.sh is copied standalone into an isolated test fixture
    nomon_log_warn() { printf 'Warning: %s\n' "$*" >&2; }
    nomon_log_error() { printf 'Error: %s\n' "$*" >&2; }
    nomon_repo_root() { cd -- "$(dirname -- "$1")/.." && pwd -P; }
    nomon_install_base() {
        local b="${NOMON_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions}"
        [[ "$b" != "/" ]] && b="${b%/}"
        printf '%s\n' "$b"
    }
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
        nomon_has_cmd "$1" || { nomon_log_error "'$1' command not found. ${2:-}"; return 1; }
    }
    nomon_validate_slug() {
        local LC_ALL=C
        [[ -n "$1" && "$1" =~ ^[a-z][a-z0-9-]*$ ]] || { nomon_log_error "invalid extension slug: '$1'"; return 1; }
    }
    nomon_validate_uuid() {
        local LC_ALL=C
        [[ -n "$1" && "$1" != *".."* && "$1" != *"/"* && "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9._-]+$ ]] \
            || { nomon_log_error "invalid extension uuid in metadata.json: '$1'"; return 1; }
    }
    nomon_validate_nomon_uuid() {
        local LC_ALL=C
        [[ -n "$1" && "$1" != *".."* && "$1" != *"/"* && "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*@[Nn][Oo][Mm][Oo][Nn]\.[Ll][Oo][Cc][Aa][Ll]$ ]] \
            || { nomon_log_error "invalid @nomon.local extension uuid: '$1'"; return 1; }
    }
    nomon_split_csv_targets() {
        local raw="$1"
        [[ "$raw" != *$'\n'* && "$raw" != *$'\r'* && -n "$raw" && "$raw" != ,* && "$raw" != *, ]] || return 1
        local -a parts=()
        IFS=',' read -r -a parts <<< "$raw"
        local p
        for p in "${parts[@]}"; do
            p="${p#"${p%%[![:space:]]*}"}"
            p="${p%"${p##*[![:space:]]}"}"
            [[ -n "$p" ]] || return 1
            printf '%s\n' "$p"
        done
    }
    nomon_get_uuid() {
        sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' -- "$1/metadata.json" | head -n 1
    }
    nomon_json_get_string() {
        local json_file="$1"
        local field="$2"
        [[ -f "$json_file" ]] || return 1
        if command -v jq >/dev/null 2>&1; then
            jq -r --arg k "$field" '.[$k] // empty' -- "$json_file" 2>/dev/null || true
        else
            sed -nE "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"([^\"]+)\".*/\\1/p" -- "$json_file" | head -n 1
        fi
    }
    nomon_is_experimental() {
        local meta="$1/metadata.json"
        [[ -f "$meta" ]] || return 1
        grep -Eq '"experimental"[[:space:]]*:[[:space:]]*true\b' -- "$meta" \
            || grep -Eiq '"name"[[:space:]]*:[[:space:]]*"[^"]*\(Experimental\)[^"]*"' -- "$meta"
    }
fi

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
TOOLS_DIR="$ROOT_DIR/tools"
SHARED_DIR="$ROOT_DIR/shared"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
INSTALL_BASE="$(nomon_install_base)"
LOCALE_INSTALL_BASE="${NOMON_LOCALE_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/locale}"
[[ "$LOCALE_INSTALL_BASE" != "/" ]] && LOCALE_INSTALL_BASE="${LOCALE_INSTALL_BASE%/}"

MODE="build"
INCLUDE_ALL=0
if [[ "${STRICT_I18N:-0}" == "1" ]]; then
    STRICT_I18N=1
else
    STRICT_I18N=0
fi
WITH_TOOL_LOCALES=0
WARNED_MISSING_MSGFMT=0
RAW_TARGETS=()

usage() {
    cat <<EOF
Usage: $0 [--build|--install|--pack|--uninstall] [--all] [--strict-i18n] [--with-tool-locales] [extension-slug ...]
       $0 --install island inset
       $0 --install island,inset
       $0 --install all
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --build)             MODE="build"; shift ;;
        --install)           MODE="install"; shift ;;
        --pack)              MODE="pack"; shift ;;
        --uninstall)         MODE="uninstall"; shift ;;
        --all)               INCLUDE_ALL=1; shift ;;
        --strict-i18n)       STRICT_I18N=1; shift ;;
        --with-tool-locales) WITH_TOOL_LOCALES=1; shift ;;
        -h|--help)           usage; exit 0 ;;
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

if [[ "$MODE" == "pack" ]]; then
    STRICT_I18N=1
fi

sync_focus_app_launcher() {
    local action="$1"
    local helper="$SCRIPT_DIR/install-focus-app.sh"
    if [[ ! -x "$helper" ]]; then
        return 0
    fi
    if ! "$helper" "$action"; then
        nomon_log_warn "Failed to update Nomon Focus desktop launcher ($action)."
    fi
}

uninstall_uuid() {
    local uuid="$1"
    nomon_validate_nomon_uuid "$uuid" --compat || return 1

    local target_dir="$INSTALL_BASE/$uuid"
    if [[ "$INSTALL_BASE" == "/" || "$(dirname -- "$target_dir")" != "$INSTALL_BASE" || "$(basename -- "$target_dir")" != "$uuid" ]]; then
        nomon_log_error "refusing to remove path outside extensions directory: $uuid"
        return 1
    fi

    if [[ -e "$target_dir" || -L "$target_dir" ]]; then
        rm -rf -- "$target_dir"
        echo "Uninstalled: $uuid"
    else
        echo "Not installed: $uuid"
    fi

    if [[ "$uuid" == "focus@nomon.local" ]]; then
        sync_focus_app_launcher --uninstall
    fi
}

bundle_shared_modules() {
    local ext_dir="$1"
    local out_dir="$2"

    local -a queue=()
    local -A seen=()
    local ref

    # Discover direct lib/shared/*.js imports and static ../shared/*.js re-exports/imports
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
                | xargs -0 -r grep -hEo "from[[:space:]]+['\"][^'\"]*lib/shared/[A-Za-z0-9_./-]+\.js['\"]|import[[:space:]]*\([[:space:]]*['\"][^'\"]*lib/shared/[A-Za-z0-9_./-]+\.js['\"]|from[[:space:]]+['\"](\.\./)+shared/[A-Za-z0-9_./-]+\.js['\"]" 2>/dev/null \
                | sed -nE "s|.*lib/shared/([A-Za-z0-9_./-]+\.js).*|\1|p; t; s|.*(\.\./)+shared/([A-Za-z0-9_./-]+\.js).*|\2|p" \
                | sort -u
        } || true
    )

    # Rewrite static ../shared/*.js imports in copied extension JS files to bundled lib/shared/*.js
    local out_file
    while IFS= read -r -d '' out_file; do
        if grep -Eq "from[[:space:]]+['\"](\.\./)+shared/[A-Za-z0-9_./-]+\.js['\"]" "$out_file" 2>/dev/null; then
            local rel_file rel_file_dir lib_prefix
            rel_file="${out_file#"$out_dir"/}"
            rel_file_dir="$(dirname -- "$rel_file")"
            if [[ "$rel_file_dir" == "." ]]; then
                lib_prefix="./lib/shared/"
            else
                local slashes depth i
                slashes="${rel_file_dir//[^\/]/}"
                depth=$(( ${#slashes} + 1 ))
                lib_prefix=""
                for ((i = 0; i < depth; i++)); do
                    lib_prefix+="../"
                done
                lib_prefix+="lib/shared/"
            fi
            sed -i -E "s|(from[[:space:]]+['\"])(\.\./)+shared/([A-Za-z0-9_./-]+\.js['\"])|\1${lib_prefix}\3|g" -- "$out_file"
        fi
    done < <(find "$out_dir" -path "$out_dir/lib/shared" -prune -o -type f -name '*.js' -print0 2>/dev/null)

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
        if [[ ! -f "$src" ]]; then
            nomon_log_error "missing shared module imported by $(basename -- "$ext_dir"): lib/shared/$rel (expected $src)"
            return 1
        fi

        local dest="$out_dir/lib/shared/$rel"
        mkdir -p -- "$(dirname -- "$dest")"
        cp -a -- "$src" "$dest"

        # Follow relative imports within shared/ (./ or ../)
        local rel_dir
        rel_dir="$(dirname -- "$rel")"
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
            if [[ -z "$norm" || "$norm" == ../* || "$norm" == ".." || "$norm" == /* ]]; then
                echo "Error: refusing to bundle shared module outside shared/: $joined" >&2
                return 1
            fi
            if [[ -z "${seen[$norm]+x}" ]]; then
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

check_msgfmt_availability() {
    local context="$1"
    if nomon_has_cmd msgfmt; then
        return 0
    fi
    if [[ "$STRICT_I18N" -eq 1 ]]; then
        nomon_require_cmd "msgfmt" "Install GNU gettext to compile translations in ${context}." || return 1
    fi
    if [[ "$WARNED_MISSING_MSGFMT" -eq 0 ]]; then
        WARNED_MISSING_MSGFMT=1
        nomon_log_warn "msgfmt not found; skipping translation compilation (install GNU gettext to compile .mo catalogs)."
    fi
    return 2
}

compile_translations() {
    local ext_dir="$1"
    local out_dir="$2"
    local slug="$3"

    # Remove raw po/ sources from built output; only compiled locale/*.mo files are shipped.
    rm -rf -- "$out_dir/po"

    if [[ ! -d "$ext_dir/po" ]] || ! compgen -G "$ext_dir/po/*.po" > /dev/null; then
        return 0
    fi

    local domain
    domain="$(nomon_json_get_string "$ext_dir/metadata.json" "gettext-domain")"
    if [[ -z "$domain" ]]; then
        nomon_log_error "extensions/$slug has po/*.po files but metadata.json does not declare \"gettext-domain\"."
        return 1
    fi

    local LC_ALL=C
    if [[ "$domain" == *".."* || "$domain" == *"/"* || ! "$domain" =~ ^[A-Za-z0-9._-]+$ ]]; then
        nomon_log_error "invalid gettext-domain in $slug/metadata.json: '$domain'"
        return 1
    fi

    local -a po_files=()
    local po_file lang mo_dir
    for po_file in "$ext_dir/po"/*.po; do
        [[ -f "$po_file" ]] || continue
        lang="$(basename -- "$po_file" .po)"
        if [[ -z "$lang" || "$lang" == *".."* || "$lang" == *"/"* || ! "$lang" =~ ^[A-Za-z0-9_@.-]+$ ]]; then
            nomon_log_error "invalid locale filename in extensions/$slug/po/: $(basename -- "$po_file")"
            return 1
        fi
        po_files+=("$po_file")
    done
    if [[ "${#po_files[@]}" -eq 0 ]]; then
        return 0
    fi

    local msgfmt_status=0
    check_msgfmt_availability "extensions/$slug/po/" || msgfmt_status=$?
    if [[ "$msgfmt_status" -eq 1 ]]; then
        return 1
    elif [[ "$msgfmt_status" -eq 2 ]]; then
        return 0
    fi

    for po_file in "${po_files[@]}"; do
        lang="$(basename -- "$po_file" .po)"
        mo_dir="$out_dir/locale/$lang/LC_MESSAGES"
        mkdir -p -- "$mo_dir"
        msgfmt --output-file="$mo_dir/${domain}.mo" -- "$po_file"
    done
}

build_one() {
    local ext_dir="$1"
    local slug
    slug="$(basename -- "$ext_dir")"

    if [[ ! -f "$ext_dir/metadata.json" ]]; then
        echo "Skipping (missing metadata.json): $slug" >&2
        return 0
    fi

    local uuid
    uuid="$(nomon_get_uuid "$ext_dir")"
    if [[ -z "$uuid" ]]; then
        nomon_log_error "uuid not found in $slug/metadata.json."
        return 1
    fi
    nomon_validate_uuid "$uuid" || return 1

    if [[ "$MODE" == "uninstall" ]]; then
        local target_dir="$INSTALL_BASE/$uuid"
        if [[ -e "$target_dir" || -L "$target_dir" ]]; then
            rm -rf -- "$target_dir"
            echo "Uninstalled: $uuid"
        else
            echo "Not installed: $uuid"
        fi
        if [[ "$slug" == "focus" || "$uuid" == "focus@nomon.local" ]]; then
            sync_focus_app_launcher --uninstall
        fi
        return 0
    fi

    local out_dir="$DIST_DIR/$uuid"
    rm -rf -- "$out_dir"
    mkdir -p -- "$out_dir"

    cp -a -- "$ext_dir/." "$out_dir/"

    # Exclude development/test-only files from build and packaged artifacts
    rm -f -- "$out_dir/test-visual-scenario.sh"

    # Bundle only shared core modules referenced by this extension
    bundle_shared_modules "$ext_dir" "$out_dir"

    # Compile GSettings schemas if present
    if [[ -d "$out_dir/schemas" ]] && compgen -G "$out_dir/schemas/*.xml" > /dev/null; then
        glib-compile-schemas "$out_dir/schemas"
    fi

    # Compile gettext .po translation catalogs if present
    compile_translations "$ext_dir" "$out_dir" "$slug" || return 1

    echo "Built: $slug -> dist/$uuid"

    if [[ "$MODE" == "install" ]]; then
        mkdir -p -- "$INSTALL_BASE"
        rm -rf -- "${INSTALL_BASE:?}/${uuid:?}"
        cp -a -- "$out_dir" "$INSTALL_BASE/$uuid"
        echo "Installed: $INSTALL_BASE/$uuid"
        if [[ "$slug" == "focus" || "$uuid" == "focus@nomon.local" ]]; then
            sync_focus_app_launcher --install
        fi
    elif [[ "$MODE" == "pack" ]]; then
        local pack_dir pack_out
        pack_dir="$(cd -- "$DIST_DIR" && pwd -P)"
        pack_out="$pack_dir/${uuid}.shell-extension.zip"
        rm -f -- "$pack_out"
        (
            cd -- "$out_dir"
            LC_ALL=C find . -mindepth 1 \( -type f -o -type l \) \
                | sed 's|^\./||' \
                | LC_ALL=C sort \
                | zip -q -X -@ "$pack_out"
        )
        echo "Packaged: $DIST_DIR/${uuid}.shell-extension.zip"
    fi
}

TARGETS=()
UUID_UNINSTALL_TARGETS=()
declare -A SEEN_TARGETS=()
declare -A SEEN_UUID_TARGETS=()

for raw in "${RAW_TARGETS[@]}"; do
    parsed_parts="$(nomon_split_csv_targets "$raw")" || exit 1
    while IFS= read -r part; do
        [[ -n "$part" ]] || continue
        if [[ "$part" == "all" ]]; then
            INCLUDE_ALL=1
            continue
        fi
        if [[ "$MODE" == "uninstall" && "$part" == *@* ]]; then
            nomon_validate_nomon_uuid "$part" --compat || exit 1
            if [[ -z "${SEEN_UUID_TARGETS[$part]+x}" ]]; then
                SEEN_UUID_TARGETS["$part"]=1
                UUID_UNINSTALL_TARGETS+=("$part")
            fi
            continue
        fi
        nomon_validate_slug "$part" || exit 1
        if [[ ! -d "$EXTENSIONS_DIR/$part" ]]; then
            nomon_log_error "extensions/$part not found."
            exit 1
        fi
        if [[ -z "${SEEN_TARGETS[$part]+x}" ]]; then
            SEEN_TARGETS["$part"]=1
            TARGETS+=("$part")
        fi
    done <<< "$parsed_parts"
done

if [[ "$MODE" == "pack" ]]; then
    nomon_require_cmd "zip" "Install zip to package extensions." || exit 1
fi

compile_tool_translations() {
    local tool
    for tool in manager focus; do
        local po_dir="$TOOLS_DIR/$tool/po"
        if [[ ! -d "$po_dir" ]] || ! compgen -G "$po_dir/*.po" > /dev/null; then
            continue
        fi

        local domain="nomon-${tool}"
        local -a po_files=()
        local po_file lang dist_mo_dir install_mo_dir
        local LC_ALL=C
        for po_file in "$po_dir"/*.po; do
            [[ -f "$po_file" ]] || continue
            lang="$(basename -- "$po_file" .po)"
            if [[ -z "$lang" || "$lang" == *".."* || "$lang" == *"/"* || ! "$lang" =~ ^[A-Za-z0-9_@.-]+$ ]]; then
                nomon_log_error "invalid locale filename in tools/$tool/po/: $(basename -- "$po_file")"
                return 1
            fi
            po_files+=("$po_file")
        done
        if [[ "${#po_files[@]}" -eq 0 ]]; then
            continue
        fi

        local msgfmt_status=0
        check_msgfmt_availability "tools/$tool/po/" || msgfmt_status=$?
        if [[ "$msgfmt_status" -eq 1 ]]; then
            return 1
        elif [[ "$msgfmt_status" -eq 2 ]]; then
            continue
        fi

        for po_file in "${po_files[@]}"; do
            lang="$(basename -- "$po_file" .po)"
            dist_mo_dir="$DIST_DIR/locale/$lang/LC_MESSAGES"
            mkdir -p -- "$dist_mo_dir"
            msgfmt --output-file="$dist_mo_dir/${domain}.mo" -- "$po_file"
            echo "Built locale: dist/locale/$lang/LC_MESSAGES/${domain}.mo"

            if [[ "$MODE" == "install" ]]; then
                install_mo_dir="$LOCALE_INSTALL_BASE/$lang/LC_MESSAGES"
                mkdir -p -- "$install_mo_dir"
                cp -a -- "$dist_mo_dir/${domain}.mo" "$install_mo_dir/${domain}.mo"
                echo "Installed locale: $install_mo_dir/${domain}.mo"
            fi
        done
    done
}

if [[ "$INCLUDE_ALL" -eq 1 ]]; then
    if [[ ! -d "$EXTENSIONS_DIR" ]] || [[ -z "$(ls -A "$EXTENSIONS_DIR" 2>/dev/null)" ]]; then
        echo "No extensions found under extensions/. Run 'make new NAME=sample' to scaffold one."
        exit 0
    fi
    for dir in "$EXTENSIONS_DIR"/*; do
        [[ -d "$dir" ]] && build_one "$dir"
    done
    if [[ "$MODE" == "build" || "$MODE" == "install" ]]; then
        compile_tool_translations
    fi
elif [[ "${#TARGETS[@]}" -gt 0 || "${#UUID_UNINSTALL_TARGETS[@]}" -gt 0 ]]; then
    for slug in "${TARGETS[@]}"; do
        build_one "$EXTENSIONS_DIR/$slug"
    done
    for uuid in "${UUID_UNINSTALL_TARGETS[@]}"; do
        uninstall_uuid "$uuid"
    done
    if [[ "$WITH_TOOL_LOCALES" -eq 1 && ( "$MODE" == "build" || "$MODE" == "install" ) ]]; then
        compile_tool_translations
    fi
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
        if [[ "$MODE" == "install" ]] && nomon_is_experimental "$dir"; then
            slug="$(basename -- "$dir")"
            echo "Skipping experimental extension by default: $slug (opt in with EXT=$slug or EXTS=all)"
            continue
        fi
        build_one "$dir"
    done
    if [[ "$MODE" == "build" || "$MODE" == "install" ]]; then
        compile_tool_translations
    fi
fi
