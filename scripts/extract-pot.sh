#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
EXTENSIONS_DIR="$ROOT_DIR/extensions"
SHARED_DIR="$ROOT_DIR/shared"

RAW_TARGETS=()

usage() {
    cat <<EOF
Usage: $0 [extension-slug ...]
       $0 salah
       $0 salah,island
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help)
            usage
            exit 0
            ;;
        --)
            shift
            while [[ $# -gt 0 ]]; do
                RAW_TARGETS+=("$1")
                shift
            done
            ;;
        -*)
            nomon_log_error "unknown option: $1"
            usage >&2
            exit 1
            ;;
        *)
            RAW_TARGETS+=("$1")
            shift
            ;;
    esac
done

nomon_require_cmd "xgettext" "Install GNU gettext to extract translation templates." || exit 1

TARGETS=()
declare -A SEEN_TARGETS=()

if [[ "${#RAW_TARGETS[@]}" -gt 0 ]]; then
    for raw in "${RAW_TARGETS[@]}"; do
        parsed_parts="$(nomon_split_csv_targets "$raw")" || exit 1
        while IFS= read -r part; do
            [[ -n "$part" ]] || continue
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
else
    while IFS= read -r slug; do
        [[ -n "$slug" ]] || continue
        domain="$(nomon_json_get_string "$EXTENSIONS_DIR/$slug/metadata.json" "gettext-domain")"
        if [[ -n "$domain" ]]; then
            TARGETS+=("$slug")
        fi
    done < <(nomon_discover_extension_slugs "$EXTENSIONS_DIR")
fi

if [[ "${#TARGETS[@]}" -eq 0 ]]; then
    echo "No extensions with gettext-domain found. Pass EXT=<slug> or add gettext-domain to metadata.json."
    exit 0
fi

extract_one() {
    local slug="$1"
    local ext_dir="$EXTENSIONS_DIR/$slug"
    local meta="$ext_dir/metadata.json"

    if [[ ! -f "$meta" ]]; then
        nomon_log_error "missing metadata.json for $slug"
        return 1
    fi

    local domain
    domain="$(nomon_json_get_string "$meta" "gettext-domain")"
    if [[ -z "$domain" ]]; then
        domain="nomon-${slug}"
    fi

    local LC_ALL=C
    if [[ "$domain" == *".."* || "$domain" == *"/"* || ! "$domain" =~ ^[A-Za-z0-9._-]+$ ]]; then
        nomon_log_error "invalid gettext-domain '$domain' for $slug"
        return 1
    fi

    local -a js_files=()
    local f rel
    while IFS= read -r -d '' f; do
        rel="${f#"$ROOT_DIR"/}"
        js_files+=("$rel")
    done < <(find "$ext_dir" -type f -name '*.js' -print0 2>/dev/null | sort -z)

    if [[ -d "$SHARED_DIR/$slug" ]]; then
        while IFS= read -r -d '' f; do
            rel="${f#"$ROOT_DIR"/}"
            js_files+=("$rel")
        done < <(find "$SHARED_DIR/$slug" -type f -name '*.js' -print0 2>/dev/null | sort -z)
    fi

    # Automatically include top-level shared/*.js modules referenced by this extension (e.g. shared/prefsBridge.js)
    local -A seen_js=()
    for rel in "${js_files[@]}"; do
        seen_js["$rel"]=1
    done

    local ref norm_ref
    while IFS= read -r ref; do
        [[ -n "$ref" ]] || continue
        norm_ref="$(realpath -m --relative-to="$SHARED_DIR" "$SHARED_DIR/$ref" 2>/dev/null || true)"
        if [[ -z "$norm_ref" || "$norm_ref" == ../* || "$norm_ref" == ".." || "$norm_ref" == /* || "$norm_ref" == */* ]]; then
            continue
        fi
        if [[ -f "$SHARED_DIR/$norm_ref" ]]; then
            rel="shared/$norm_ref"
            if [[ -z "${seen_js[$rel]+x}" ]]; then
                seen_js["$rel"]=1
                js_files+=("$rel")
            fi
        fi
    done < <(
        {
            find "$ext_dir" -type f -name '*.js' -print0 2>/dev/null \
                | xargs -0 -r grep -hEo "from[[:space:]]+['\"][^'\"]*lib/shared/[A-Za-z0-9._-]+\.js['\"]|import[[:space:]]*\([[:space:]]*['\"][^'\"]*lib/shared/[A-Za-z0-9._-]+\.js['\"]|from[[:space:]]+['\"](\.\./)+shared/[A-Za-z0-9._-]+\.js['\"]" 2>/dev/null \
                | sed -nE "s|.*lib/shared/([A-Za-z0-9._-]+\.js).*|\1|p; t; s|.*(\.\./)+shared/([A-Za-z0-9._-]+\.js).*|\2|p" \
                | sort -u
        } || true
    )

    local -a schema_files=()
    if [[ -d "$ext_dir/schemas" ]]; then
        while IFS= read -r -d '' f; do
            rel="${f#"$ROOT_DIR"/}"
            schema_files+=("$rel")
        done < <(find "$ext_dir/schemas" -maxdepth 1 -type f -name '*.gschema.xml' -print0 2>/dev/null | sort -z)
    fi

    if [[ "${#js_files[@]}" -eq 0 && "${#schema_files[@]}" -eq 0 ]]; then
        nomon_log_warn "No JS or GSettings schema files found for $slug; skipping POT extraction."
        return 0
    fi

    local po_dir="$ext_dir/po"
    local pot_file="$po_dir/${domain}.pot"
    mkdir -p -- "$po_dir"

    local tmp_pot
    tmp_pot="$(mktemp "${po_dir}/.${domain}.pot.XXXXXX")"
    trap 'rm -f -- "${tmp_pot:-}"' RETURN

    local has_output=0

    if [[ "${#js_files[@]}" -gt 0 ]]; then
        (
            cd -- "$ROOT_DIR"
            xgettext \
                --language=JavaScript \
                --from-code=UTF-8 \
                --keyword=_ \
                --keyword=t \
                --keyword=_t \
                --keyword=translate \
                --keyword=N_ \
                --keyword=gettext \
                --keyword=ngettext:1,2 \
                --keyword=tn:1,2 \
                --keyword=C_:1c,2 \
                --keyword=pgettext:1c,2 \
                --keyword=tp:1c,2 \
                --add-comments=Translators \
                --package-name="$domain" \
                --msgid-bugs-address="https://github.com/bedwen/nomon/issues" \
                --output="$tmp_pot" \
                "${js_files[@]}"
        )
        if [[ -s "$tmp_pot" ]]; then
            has_output=1
        fi
    fi

    if [[ "${#schema_files[@]}" -gt 0 ]]; then
        local -a join_args=()
        if [[ "$has_output" -eq 1 ]]; then
            join_args+=(--join-existing)
        fi
        (
            cd -- "$ROOT_DIR"
            xgettext \
                --from-code=UTF-8 \
                --package-name="$domain" \
                --msgid-bugs-address="https://github.com/bedwen/nomon/issues" \
                "${join_args[@]}" \
                --output="$tmp_pot" \
                "${schema_files[@]}"
        )
        if [[ -s "$tmp_pot" ]]; then
            has_output=1
        fi
    fi

    if [[ "$has_output" -eq 0 ]]; then
        nomon_log_warn "No translatable strings found for $slug."
        return 0
    fi

    # Normalize CHARSET placeholder to UTF-8 so msgfmt/msgmerge work out of the box
    sed -i 's/charset=CHARSET/charset=UTF-8/' -- "$tmp_pot"
    mv -- "$tmp_pot" "$pot_file"
    tmp_pot=""
    echo "Extracted: extensions/$slug/po/${domain}.pot"
}

for slug in "${TARGETS[@]}"; do
    extract_one "$slug"
done
