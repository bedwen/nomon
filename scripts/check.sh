#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ERRORS=0

echo "==> Running static quality and compatibility checks..."

# 1. Scan JS files for forbidden synchronous APIs and raw prototype monkey-patching
while IFS= read -r -d '' file; do
    rel="${file#"$ROOT_DIR"/}"

    # Synchronous file/subprocess APIs block the GNOME Shell main thread
    if grep -nE '\b(spawn_command_line_sync|spawn_sync|load_contents|file_get_contents)\s*\(' "$file" \
        | grep -vE 'load_contents_async|load_contents_finish|//' > /tmp/nomon_lint.$$ 2>/dev/null; then
        echo "[ERROR] Synchronous I/O detected ($rel):"
        cat /tmp/nomon_lint.$$
        ERRORS=$((ERRORS + 1))
    fi

    # Direct prototype monkey-patching is forbidden (use InjectionManager instead)
    if grep -nE '\.prototype\.[A-Za-z0-9_]+[[:space:]]*=' "$file" \
        | grep -vE '//' > /tmp/nomon_lint.$$ 2>/dev/null; then
        echo "[ERROR] Direct prototype monkey-patch detected ($rel). Use InjectionManager:"
        cat /tmp/nomon_lint.$$
        ERRORS=$((ERRORS + 1))
    fi
done < <(find "$ROOT_DIR/extensions" "$ROOT_DIR/shared" -type f -name '*.js' -print0 2>/dev/null)
rm -f /tmp/nomon_lint.$$

# 2. Validate metadata.json files using built-in GJS JSON parser
while IFS= read -r -d '' meta; do
    rel="${meta#"$ROOT_DIR"/}"
    if ! gjs -c "const GLib = imports.gi.GLib; const [, bytes] = GLib.file_get_contents(ARGV[0]); const m = JSON.parse(new TextDecoder().decode(bytes)); if (!m.uuid || !m.name || !Array.isArray(m['shell-version'])) throw new Error('Missing required fields');" "$meta" 2>/dev/null; then
        echo "[ERROR] Invalid metadata.json: $rel"
        ERRORS=$((ERRORS + 1))
    fi
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'metadata.json' -print0 2>/dev/null)

# 3. Validate GSettings XML schemas
while IFS= read -r -d '' schema_dir; do
    if compgen -G "$schema_dir/*.xml" > /dev/null; then
        if ! glib-compile-schemas --strict --dry-run "$schema_dir" 2>/dev/null; then
            echo "[ERROR] Invalid GSettings schema: ${schema_dir#"$ROOT_DIR"/}"
            ERRORS=$((ERRORS + 1))
        fi
    fi
done < <(find "$ROOT_DIR/extensions" -type d -name 'schemas' -print0 2>/dev/null)

if [[ "$ERRORS" -gt 0 ]]; then
    echo "==> Found $ERRORS error(s)."
    exit 1
fi

echo "==> All checks passed!"
