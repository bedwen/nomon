#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ERRORS=0
WARNINGS=0
TMP_STRIPPED="$(mktemp /tmp/nomon_stripped.XXXXXX)"
TMP_MATCHES="$(mktemp /tmp/nomon_lint.XXXXXX)"
trap 'rm -f "$TMP_STRIPPED" "$TMP_MATCHES"' EXIT

# Strips // and /* ... */ comments from JS while preserving string literals and
# 1-based line numbers (output format: "<line>:<code-without-comments>").
strip_js_comments() {
    awk '
    BEGIN { in_block = 0 }
    {
        line = $0
        n = length(line)
        out = ""
        in_str = ""
        escaped = 0
        i = 1
        while (i <= n) {
            c = substr(line, i, 1)
            next_c = (i < n) ? substr(line, i + 1, 1) : ""

            if (in_block) {
                if (c == "*" && next_c == "/") {
                    in_block = 0
                    i += 2
                } else {
                    i += 1
                }
                continue
            }

            if (in_str != "") {
                out = out c
                if (escaped) {
                    escaped = 0
                } else if (c == "\\") {
                    escaped = 1
                } else if (c == in_str) {
                    in_str = ""
                }
                i += 1
                continue
            }

            if (c == "\"" || c == "\x27" || c == "`") {
                in_str = c
                out = out c
                i += 1
                continue
            }

            if (c == "/" && next_c == "/") {
                break
            }

            if (c == "/" && next_c == "*") {
                in_block = 1
                i += 2
                continue
            }

            out = out c
            i += 1
        }
        printf "%d:%s\n", NR, out
    }' "$1"
}

validate_metadata_json() {
    local meta="$1"
    local rel="$2"

    if command -v gjs >/dev/null 2>&1; then
        if ! gjs -c "const GLib = imports.gi.GLib; const [, bytes] = GLib.file_get_contents(ARGV[0]); const m = JSON.parse(new TextDecoder().decode(bytes)); if (typeof m.uuid !== 'string' || !m.uuid || typeof m.name !== 'string' || !m.name || !Array.isArray(m['shell-version']) || m['shell-version'].length === 0) throw new Error('Missing required fields');" "$meta" 2>/dev/null; then
            echo "[ERROR] Invalid metadata.json: $rel"
            ERRORS=$((ERRORS + 1))
        fi
    elif command -v jq >/dev/null 2>&1; then
        if ! jq -e '(.uuid | type == "string" and length > 0) and (.name | type == "string" and length > 0) and (."shell-version" | type == "array" and length > 0)' "$meta" >/dev/null 2>&1; then
            echo "[ERROR] Invalid metadata.json: $rel"
            ERRORS=$((ERRORS + 1))
        fi
    elif command -v python3 >/dev/null 2>&1; then
        if ! python3 -c "import json, sys; m = json.load(open(sys.argv[1], encoding='utf-8')); assert isinstance(m.get('uuid'), str) and m['uuid'] and isinstance(m.get('name'), str) and m['name'] and isinstance(m.get('shell-version'), list) and len(m['shell-version']) > 0" "$meta" 2>/dev/null; then
            echo "[ERROR] Invalid metadata.json: $rel"
            ERRORS=$((ERRORS + 1))
        fi
    else
        echo "[WARN] Skipping metadata.json validation (neither gjs, jq, nor python3 is installed): $rel"
        WARNINGS=$((WARNINGS + 1))
    fi
}

echo "==> Running static quality and compatibility checks..."

# 1. Scan JS files across extensions/, shared/, and tools/
SCAN_DIRS=()
for dir in "$ROOT_DIR/extensions" "$ROOT_DIR/shared" "$ROOT_DIR/tools"; do
    [[ -d "$dir" ]] && SCAN_DIRS+=("$dir")
done

if [[ "${#SCAN_DIRS[@]}" -gt 0 ]]; then
    while IFS= read -r -d '' file; do
        rel="${file#"$ROOT_DIR"/}"
        strip_js_comments "$file" > "$TMP_STRIPPED"

        # Synchronous file/subprocess APIs block the GNOME Shell / GTK main thread
        if grep -E '\b(spawn_command_line_sync|spawn_sync|load_contents|replace_contents|file_get_contents|file_set_contents|file_test|query_exists|query_info|enumerate_children|next_file|communicate_utf8)[[:space:]]*\(' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Synchronous file/subprocess I/O detected ($rel):"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Synchronous D-Bus APIs block the main loop if GNOME Shell or a service stalls
        if grep -E '\b(call_sync|call_with_unix_fd_list_sync|bus_get_sync|new_for_bus_sync|new_sync)[[:space:]]*\(' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Synchronous D-Bus call detected ($rel):"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Direct prototype monkey-patching is forbidden (use InjectionManager instead)
        if grep -E '\.prototype\.[A-Za-z0-9_]+[[:space:]]*=' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Direct prototype monkey-patch detected ($rel). Use InjectionManager:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Deprecated St.BoxLayout vertical: true (use orientation: Clutter.Orientation.VERTICAL)
        if grep -E '\bvertical[[:space:]]*:[[:space:]]*true\b' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[WARN] Deprecated St.BoxLayout 'vertical: true' detected ($rel). Use 'orientation: Clutter.Orientation.VERTICAL':"
            cat "$TMP_MATCHES"
            WARNINGS=$((WARNINGS + 1))
        fi

        # Enforce unidirectional layering: services/ must not import from ui/
        if [[ "$rel" == extensions/*/services/*.js ]]; then
            if grep -E "from[[:space:]]+['\"]\.\./ui/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: services/ must not import from ui/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce unidirectional layering: ui/ must not import from services/
        if [[ "$rel" == extensions/*/ui/*.js ]]; then
            if grep -E "from[[:space:]]+['\"]\.\./services/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: ui/ must not import from services/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce pure neutral logic/ layer: zero gi://, ui/, or services/ imports
        if [[ "$rel" == extensions/*/logic/*.js ]]; then
            if grep -E "from[[:space:]]+['\"](gi://|\.\./ui/|\.\./services/)" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: logic/ must remain pure (no gi://, ui/, or services/ imports) ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi
    done < <(find "${SCAN_DIRS[@]}" -type f -name '*.js' -print0 2>/dev/null)
fi

# 2. Validate metadata.json files (gjs -> jq -> python3 fallback)
while IFS= read -r -d '' meta; do
    rel="${meta#"$ROOT_DIR"/}"
    validate_metadata_json "$meta" "$rel"
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'metadata.json' -print0 2>/dev/null)

# 3. Validate GSettings XML schemas
while IFS= read -r -d '' schema_dir; do
    if compgen -G "$schema_dir/*.xml" > /dev/null; then
        if command -v glib-compile-schemas >/dev/null 2>&1; then
            if ! glib-compile-schemas --strict --dry-run "$schema_dir" 2>/dev/null; then
                echo "[ERROR] Invalid GSettings schema: ${schema_dir#"$ROOT_DIR"/}"
                ERRORS=$((ERRORS + 1))
            fi
        else
            echo "[WARN] Skipping GSettings schema validation (glib-compile-schemas not installed): ${schema_dir#"$ROOT_DIR"/}"
            WARNINGS=$((WARNINGS + 1))
        fi
    fi
done < <(find "$ROOT_DIR/extensions" -type d -name 'schemas' -print0 2>/dev/null)

if [[ "$ERRORS" -gt 0 ]]; then
    echo "==> Found $ERRORS error(s) and $WARNINGS warning(s)."
    exit 1
fi

if [[ "$WARNINGS" -gt 0 ]]; then
    echo "==> All checks passed with $WARNINGS warning(s)!"
else
    echo "==> All checks passed!"
fi
